'use strict';
// Daily LinkedIn job intake: reads the LinkedIn job-alert e-mails in the user's Gmail (via IMAP and
// a Gmail app password), and adds each job to the user's list with status "found".
// SIUT never visits or scrapes linkedin.com — the jobs come from alerts LinkedIn itself e-mails.
const { fetchLinkedInAlerts } = require('./imap');
const { parseAlertEmail } = require('./linkedin');
const { matchJob, normalize } = require('../match');
const secret = require('../secret');

const DAY = 86400e3;

function migrate(db) {
  const cols = new Set(db.prepare('PRAGMA table_info(jobs)').all().map((c) => c.name));
  const add = (table, set, name, def) => { if (!set.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${def}`); };
  add('jobs', cols, 'source', "TEXT DEFAULT ''");
  add('jobs', cols, 'external_key', "TEXT DEFAULT ''");
  add('jobs', cols, 'dedupe_key', "TEXT DEFAULT ''");
  add('jobs', cols, 'city', "TEXT DEFAULT ''");
  add('jobs', cols, 'posted_at', "TEXT DEFAULT ''");
  add('jobs', cols, 'closed', 'INTEGER DEFAULT 0');
  add('jobs', cols, 'last_seen', "TEXT DEFAULT ''");
  db.exec(`
    CREATE INDEX IF NOT EXISTS jobs_ext ON jobs(user_id, external_key);
    CREATE INDEX IF NOT EXISTS jobs_dedupe ON jobs(user_id, dedupe_key);
    CREATE TABLE IF NOT EXISTS search_settings (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      enabled INTEGER NOT NULL DEFAULT 0,
      keywords TEXT DEFAULT '',
      locations TEXT DEFAULT '',
      max_age_days INTEGER NOT NULL DEFAULT 30,
      last_run TEXT DEFAULT '',
      last_result TEXT DEFAULT ''
    );
  `);
  const sc = new Set(db.prepare('PRAGMA table_info(search_settings)').all().map((c) => c.name));
  add('search_settings', sc, 'gmail_user', "TEXT DEFAULT ''");
  add('search_settings', sc, 'gmail_pass_enc', "TEXT DEFAULT ''");
  // The daily fetch now runs whenever Gmail is connected (the separate on/off switch was confusing).
  db.exec("UPDATE search_settings SET enabled = 1 WHERE gmail_pass_enc != '' AND enabled = 0");
}

const list = (s) => String(s || '').split(/[\n,،]+/).map((x) => x.trim()).filter(Boolean);

function getSettings(db, userId, { withSecret = false } = {}) {
  let s = db.prepare('SELECT * FROM search_settings WHERE user_id = ?').get(userId);
  if (!s) { db.prepare('INSERT INTO search_settings (user_id) VALUES (?)').run(userId); s = db.prepare('SELECT * FROM search_settings WHERE user_id = ?').get(userId); }
  const out = {
    enabled: Boolean(s.gmail_pass_enc), keywords: s.keywords, locations: s.locations, max_age_days: s.max_age_days,
    gmail_user: s.gmail_user, gmail_connected: Boolean(s.gmail_pass_enc), last_run: s.last_run,
    last_result: s.last_result ? JSON.parse(s.last_result) : null,
  };
  if (withSecret) out.gmail_pass = secret.decrypt(s.gmail_pass_enc);
  return out;
}

function saveSettings(db, userId, b) {
  getSettings(db, userId);
  const clip = (v, n) => String(v ?? '').trim().slice(0, n);
  const user = clip(b.gmail_user, 200).toLowerCase();
  if (user && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(user)) { const e = new Error('عنوان Gmail غير صحيح'); e.status = 400; throw e; }
  const age = Math.min(90, Math.max(1, Number(b.max_age_days) || 30));
  db.prepare('UPDATE search_settings SET enabled = 1, keywords = ?, locations = ?, max_age_days = ?, gmail_user = ? WHERE user_id = ?')
    .run(clip(b.keywords, 2000), clip(b.locations, 1000), age, user, userId);
  // Google shows app passwords as "abcd efgh ijkl mnop"; the spaces are not part of it.
  const pass = String(b.gmail_pass || '').replace(/\s+/g, '');
  if (pass) db.prepare('UPDATE search_settings SET gmail_pass_enc = ? WHERE user_id = ?').run(secret.encrypt(pass), userId);
  if (b.disconnect) db.prepare("UPDATE search_settings SET gmail_pass_enc = '', enabled = 0 WHERE user_id = ?").run(userId);
  return getSettings(db, userId);
}

const has = (hay, needle) => normalize(hay).includes(normalize(needle));
const dedupeKey = (j) => [j.company, j.title, (j.city || '').split(/[,،-]/)[0]]
  .map((x) => normalize(x).replace(/[^a-z0-9؀-ۿ]+/g, '')).join('|');

function friendlyImapError(e) {
  const m = String(e.message || e);
  if (/AUTHENTICATIONFAILED|Invalid credentials|LOGIN failed|authentication failed|Application-specific password/i.test(m)) {
    return 'تعذّر الدخول إلى Gmail: تأكد من العنوان ومن «كلمة مرور التطبيق» (وليست كلمة مرور الإيميل)';
  }
  if (/ENOTFOUND|ECONNREFUSED|timeout|ETIMEDOUT|closed/i.test(m)) return 'تعذّر الاتصال بخادم Gmail، ستُعاد المحاولة لاحقاً';
  return 'خطأ في قراءة البريد: ' + m.slice(0, 160);
}

async function runForUser(db, userId, opts = {}) {
  const now = opts.now || new Date();
  const s = getSettings(db, userId, { withSecret: true });
  const result = { at: now.toISOString(), linkedin_emails: 0, emails: 0, in_spam: 0, added: 0, refreshed: 0, closed: 0, filtered: 0, errors: [] };
  const finish = () => {
    db.prepare('UPDATE search_settings SET last_run = ?, last_result = ? WHERE user_id = ?').run(now.toISOString(), JSON.stringify(result), userId);
    return result;
  };
  if (!s.gmail_user || !s.gmail_connected) { result.errors.push('اربط Gmail أولاً (العنوان وكلمة مرور التطبيق)'); return finish(); }
  if (!s.gmail_pass) { result.errors.push('أعد إدخال كلمة مرور التطبيق ثم اضغط «حفظ»'); return finish(); }

  // First (or failed) run looks back 14 days; later runs look back from the previous run with a 2-day overlap.
  const ok = s.last_run && s.last_result && !s.last_result.errors.length;
  const sinceMs = ok ? Date.parse(s.last_run) - 2 * DAY : now.getTime() - 14 * DAY;
  let raws = [];
  try {
    raws = await (opts.fetchAlerts || fetchLinkedInAlerts)({ user: s.gmail_user, pass: s.gmail_pass, since: new Date(sinceMs), ...(opts.imap || {}) });
  } catch (e) { result.errors.push(friendlyImapError(e)); return finish(); }

  const keywords = list(s.keywords);
  const locations = list(s.locations);
  const minDate = new Date(now.getTime() - s.max_age_days * DAY).toISOString().slice(0, 10);
  const today = now.toISOString().slice(0, 10);
  const cv = (db.prepare('SELECT cv_text FROM profiles WHERE user_id = ?').get(userId) || {}).cv_text || '';
  const byExt = db.prepare('SELECT id FROM jobs WHERE user_id = ? AND external_key = ?');
  const byDedupe = db.prepare('SELECT id FROM jobs WHERE user_id = ? AND dedupe_key = ? AND closed = 0');
  const touch = db.prepare('UPDATE jobs SET last_seen = ? WHERE id = ?');
  const insert = db.prepare(`INSERT INTO jobs (user_id, title, company, url, description, status, score, matched, missing,
      source, external_key, dedupe_key, city, posted_at, last_seen) VALUES (?, ?, ?, ?, '', 'found', ?, ?, ?, 'linkedin', ?, ?, ?, ?, ?)`);

  const seen = new Set();
  result.linkedin_emails = raws.length;
  for (const item of raws) {
    const raw = Buffer.isBuffer(item) ? item : item.raw;
    let parsed;
    try { parsed = parseAlertEmail(raw); } catch { continue; }
    if (!parsed.alert) continue;
    result.emails++;
    if (item.junk) result.in_spam++;
    const posted = parsed.date && !Number.isNaN(parsed.date.getTime()) ? parsed.date.toISOString().slice(0, 10) : today;
    if (posted < minDate) continue;
    for (const j of parsed.jobs) {
      const ext = `linkedin#${j.external_id}`;
      if (seen.has(ext)) continue;
      seen.add(ext);
      if (keywords.length && !keywords.some((k) => has(j.title, k))) { result.filtered++; continue; }
      if (locations.length && j.city && !locations.some((l) => has(j.city, l)) && !/remote|عن بعد|عن بُعد/i.test(j.city)) { result.filtered++; continue; }
      const dk = dedupeKey(j);
      const existing = byExt.get(userId, ext) || byDedupe.get(userId, dk);
      if (existing) { touch.run(today, existing.id); result.refreshed++; continue; }
      const m = matchJob(j.title, cv);
      insert.run(userId, j.title.slice(0, 300), (j.company || '').slice(0, 300), j.url, m.score, JSON.stringify(m.matched),
        JSON.stringify(m.missing), ext, dk, (j.city || '').slice(0, 200), posted, today);
      result.added++;
    }
  }

  // Alerts don't say when a posting closes: suggestions older than the chosen age are treated as closed and hidden.
  result.closed = Number(db.prepare(`UPDATE jobs SET closed = 1 WHERE user_id = ? AND source = 'linkedin' AND status = 'found'
      AND closed = 0 AND posted_at != '' AND posted_at < ?`).run(userId, minDate).changes);
  return finish();
}

// Runs every enabled user's intake once a day.
function startScheduler(db, opts = {}) {
  let busy = false;
  const tick = async () => {
    if (busy) return; busy = true;
    try {
      const due = db.prepare(`SELECT user_id FROM search_settings WHERE gmail_pass_enc != '' AND (last_run = '' OR last_run < ?)`)
        .all(new Date(Date.now() - 23.5 * 3600e3).toISOString());
      for (const { user_id } of due) {
        try { const r = await runForUser(db, user_id, opts); console.log(`[linkedin-alerts] user ${user_id}: emails ${r.emails}, +${r.added}, errors ${r.errors.length}`); }
        catch (e) { console.error('[linkedin-alerts]', e); }
      }
    } finally { busy = false; }
  };
  setTimeout(tick, 60e3).unref();
  setInterval(tick, 30 * 60e3).unref();
}

module.exports = { migrate, getSettings, saveSettings, runForUser, startScheduler, dedupeKey };
