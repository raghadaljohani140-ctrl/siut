'use strict';
// Daily automatic job discovery: pulls openings from allowed sources, filters by the user's
// keywords/locations, removes duplicates, closes jobs that disappeared, and adds new ones to the
// user's job list with status "found".
const { BOARDS, jooble, remotive } = require('./sources');
const { matchJob, normalize } = require('../match');

const DAY = 86400e3;

function migrate(db) {
  const cols = new Set(db.prepare('PRAGMA table_info(jobs)').all().map((c) => c.name));
  const add = (name, def) => { if (!cols.has(name)) db.exec(`ALTER TABLE jobs ADD COLUMN ${name} ${def}`); };
  add('source', "TEXT DEFAULT ''");
  add('external_key', "TEXT DEFAULT ''");
  add('dedupe_key', "TEXT DEFAULT ''");
  add('city', "TEXT DEFAULT ''");
  add('posted_at', "TEXT DEFAULT ''");
  add('closed', 'INTEGER DEFAULT 0');
  add('last_seen', "TEXT DEFAULT ''");
  db.exec(`
    CREATE INDEX IF NOT EXISTS jobs_ext ON jobs(user_id, external_key);
    CREATE INDEX IF NOT EXISTS jobs_dedupe ON jobs(user_id, dedupe_key);
    CREATE TABLE IF NOT EXISTS search_settings (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      enabled INTEGER NOT NULL DEFAULT 0,
      keywords TEXT DEFAULT '',
      locations TEXT DEFAULT '',
      boards TEXT DEFAULT '',
      remote INTEGER NOT NULL DEFAULT 0,
      max_age_days INTEGER NOT NULL DEFAULT 30,
      last_run TEXT DEFAULT '',
      last_result TEXT DEFAULT ''
    );
  `);
}

const list = (s) => String(s || '').split(/[\n,،]+/).map((x) => x.trim()).filter(Boolean);

function parseBoards(text) {
  const out = [];
  for (const line of String(text || '').split(/\n+/)) {
    const m = line.trim().match(/^([a-z]+)\s*:\s*([A-Za-z0-9._-]+)$/i);
    if (m && BOARDS[m[1].toLowerCase()]) out.push({ type: m[1].toLowerCase(), id: m[2] });
  }
  return out.slice(0, 40);
}

function getSettings(db, userId) {
  let s = db.prepare('SELECT * FROM search_settings WHERE user_id = ?').get(userId);
  if (!s) { db.prepare('INSERT INTO search_settings (user_id) VALUES (?)').run(userId); s = db.prepare('SELECT * FROM search_settings WHERE user_id = ?').get(userId); }
  return { ...s, last_result: s.last_result ? JSON.parse(s.last_result) : null };
}

function saveSettings(db, userId, b) {
  getSettings(db, userId);
  const clip = (v, n) => String(v ?? '').slice(0, n);
  const age = Math.min(90, Math.max(1, Number(b.max_age_days) || 30));
  const boardLines = String(b.boards || '').split(/\n+/).map((l) => l.trim()).filter(Boolean);
  const bad = boardLines.filter((l) => !parseBoards(l).length);
  if (bad.length) { const e = new Error(`سطر غير صحيح في قائمة الشركات: «${bad[0]}» — الصيغة: greenhouse:اسم_الشركة`); e.status = 400; throw e; }
  db.prepare(`UPDATE search_settings SET enabled = ?, keywords = ?, locations = ?, boards = ?, remote = ?, max_age_days = ? WHERE user_id = ?`)
    .run(b.enabled ? 1 : 0, clip(b.keywords, 2000), clip(b.locations, 1000), boardLines.join('\n').slice(0, 4000), b.remote ? 1 : 0, age, userId);
  return getSettings(db, userId);
}

const has = (hay, needle) => normalize(hay).includes(normalize(needle));
const titleMatches = (job, keywords) => keywords.some((k) => has(job.title, k));
const isRemote = (city) => /remote|anywhere|worldwide|عن بعد|عن بُعد/i.test(city || '');
function locationMatches(job, locations, remote) {
  if (remote && isRemote(job.city)) return true;
  if (!locations.length) return true;
  return locations.some((l) => has(job.city, l));
}
const dedupeKey = (j) => [j.company, j.title, (j.city || '').split(/[,،-]/)[0]].map((x) => normalize(x).replace(/[^a-z0-9؀-ۿ]+/g, '')).join('|');

async function runForUser(db, userId, opts = {}) {
  const f = opts.fetchImpl || fetch;
  const now = opts.now || new Date();
  const s = getSettings(db, userId);
  const keywords = list(s.keywords).slice(0, 15);
  const locations = list(s.locations).slice(0, 10);
  const result = { at: now.toISOString(), added: 0, refreshed: 0, closed: 0, skipped_old: 0, sources: {}, errors: [] };
  if (!keywords.length) { result.errors.push('أضف كلمة مفتاحية واحدة على الأقل'); return finish(); }

  const found = [];
  const completeBoards = new Map(); // source -> Set of external keys (full current listing)
  const note = (src, n) => { result.sources[src] = (result.sources[src] || 0) + n; };

  for (const b of parseBoards(s.boards)) {
    try {
      const jobs = await BOARDS[b.type](b.id, f);
      completeBoards.set(`${b.type}:${b.id}`, new Set(jobs.map((j) => `${j.source}#${j.external_id}`)));
      const keep = jobs.filter((j) => titleMatches(j, keywords) && locationMatches(j, locations, s.remote));
      note(`${b.type}:${b.id}`, keep.length);
      found.push(...keep);
    } catch (e) { result.errors.push(`${b.type}:${b.id} — ${e.status === 404 ? 'الشركة غير موجودة بهذا الاسم' : e.message}`); }
  }

  if (opts.joobleKey) {
    for (const k of keywords) {
      for (const loc of (locations.length ? locations.slice(0, 3) : [''])) {
        try {
          const jobs = (await jooble(k, loc, f, { apiKey: opts.joobleKey, host: opts.joobleHost })).filter((j) => titleMatches(j, keywords));
          note('jooble', jobs.length); found.push(...jobs);
        } catch (e) { result.errors.push(`Jooble (${k}) — ${e.message}`); }
      }
    }
  }

  if (s.remote) {
    for (const k of keywords.slice(0, 5)) {
      try {
        const jobs = (await remotive(k, f)).filter((j) => titleMatches(j, keywords));
        note('remotive', jobs.length); found.push(...jobs);
      } catch (e) { result.errors.push(`Remotive (${k}) — ${e.message}`); }
    }
  }

  const cv = (db.prepare('SELECT cv_text FROM profiles WHERE user_id = ?').get(userId) || {}).cv_text || '';
  const minDate = new Date(now.getTime() - s.max_age_days * DAY).toISOString().slice(0, 10);
  const today = now.toISOString().slice(0, 10);
  const seenKeys = new Set(), seenDedupe = new Set();
  const byExt = db.prepare('SELECT id FROM jobs WHERE user_id = ? AND external_key = ?');
  const byDedupe = db.prepare('SELECT id FROM jobs WHERE user_id = ? AND dedupe_key = ? AND closed = 0');
  const touch = db.prepare("UPDATE jobs SET last_seen = ?, closed = 0 WHERE id = ?");
  const insert = db.prepare(`INSERT INTO jobs (user_id, title, company, url, description, status, score, matched, missing,
      source, external_key, dedupe_key, city, posted_at, last_seen) VALUES (?, ?, ?, ?, ?, 'found', ?, ?, ?, ?, ?, ?, ?, ?, ?)`);

  for (const j of found) {
    if (!j.title || !/^https?:\/\//.test(j.url)) continue;
    const ext = `${j.source}#${j.external_id}`;
    const dk = dedupeKey(j);
    if (seenKeys.has(ext) || seenDedupe.has(dk)) continue;
    seenKeys.add(ext); seenDedupe.add(dk);
    if (j.posted_at && j.posted_at < minDate) { result.skipped_old++; continue; }
    const existing = byExt.get(userId, ext) || byDedupe.get(userId, dk);
    if (existing) { touch.run(today, existing.id); result.refreshed++; continue; }
    const m = matchJob(j.description, cv);
    insert.run(userId, j.title.slice(0, 300), (j.company || '').slice(0, 300), j.url.slice(0, 2000), j.description.slice(0, 20000),
      m.score, JSON.stringify(m.matched), JSON.stringify(m.missing), j.source,
      ext, dk, (j.city || '').slice(0, 200), j.posted_at, today);
    result.added++;
  }

  // Close jobs that disappeared from a company's full listing.
  for (const [src, keys] of completeBoards) {
    const rows = db.prepare('SELECT id, external_key FROM jobs WHERE user_id = ? AND source = ? AND closed = 0').all(userId, src);
    for (const r of rows) if (!keys.has(r.external_key)) { db.prepare('UPDATE jobs SET closed = 1 WHERE id = ?').run(r.id); result.closed++; }
  }
  // Search sources only return open jobs; one not seen for 21 days is treated as closed.
  const stale = new Date(now.getTime() - 21 * DAY).toISOString().slice(0, 10);
  result.closed += Number(db.prepare(`UPDATE jobs SET closed = 1 WHERE user_id = ? AND source IN ('jooble', 'remotive') AND closed = 0 AND last_seen != '' AND last_seen < ?`)
    .run(userId, stale).changes);

  return finish();

  function finish() {
    db.prepare('UPDATE search_settings SET last_run = ?, last_result = ? WHERE user_id = ?').run(now.toISOString(), JSON.stringify(result), userId);
    return result;
  }
}

// Runs every enabled user's search once a day.
function startScheduler(db, opts) {
  let busy = false;
  const tick = async () => {
    if (busy) return; busy = true;
    try {
      const due = db.prepare(`SELECT user_id FROM search_settings WHERE enabled = 1 AND (last_run = '' OR last_run < ?)`)
        .all(new Date(Date.now() - 23.5 * 3600e3).toISOString());
      for (const { user_id } of due) {
        try { const r = await runForUser(db, user_id, opts); console.log(`[jobsearch] user ${user_id}: +${r.added}, closed ${r.closed}, errors ${r.errors.length}`); }
        catch (e) { console.error('[jobsearch]', e); }
      }
    } finally { busy = false; }
  };
  setTimeout(tick, 60e3).unref();
  setInterval(tick, 30 * 60e3).unref();
}

module.exports = { migrate, getSettings, saveSettings, runForUser, startScheduler, parseBoards, dedupeKey };
