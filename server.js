'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { openDb } = require('./lib/db');
const auth = require('./lib/auth');
const { matchJob } = require('./lib/match');
const { generate } = require('./lib/generate');
const { extractCv } = require('./lib/extract');
const jobsearch = require('./lib/jobsearch');

loadEnv(path.join(__dirname, '.env'));

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '127.0.0.1';
const DB_FILE = process.env.DB_FILE || path.join(__dirname, 'data', 'siut.db');
const SECURE_COOKIE = process.env.COOKIE_SECURE !== 'false';
const ALLOW_SIGNUP = process.env.ALLOW_SIGNUP !== 'false';
const AI = { apiKey: process.env.ANTHROPIC_API_KEY || '', model: process.env.AI_MODEL || 'claude-sonnet-5-5' };
const PUBLIC_DIR = path.join(__dirname, 'public');
const STATUSES = ['found', 'saved', 'ready', 'applied', 'interview', 'offer', 'rejected'];
const SEARCH = {};
const MAX_BODY = 1024 * 1024;
const BUILD = Date.now().toString(36);

function loadEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8', '.png': 'image/png' };

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'content-security-policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
  ...(SECURE_COOKIE ? { 'strict-transport-security': 'max-age=31536000' } : {}),
};

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }

function send(res, status, body, headers = {}) {
  res.writeHead(status, { ...SECURITY_HEADERS, ...headers });
  res.end(body);
}
const json = (res, status, data, headers = {}) =>
  send(res, status, JSON.stringify(data), { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });

function readBody(req, limit = MAX_BODY) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new HttpError(413, 'الطلب كبير جداً')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(new HttpError(400, 'بيانات غير صالحة')); }
    });
    req.on('error', reject);
  });
}

function cookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
const sessionCookie = (token, maxAge) =>
  `sid=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${SECURE_COOKIE ? '; Secure' : ''}`;

const str = (v, max = 20000) => String(v ?? '').trim().slice(0, max);
// Behind Caddy/Nginx on this machine the socket address is 127.0.0.1; the proxy appends the real client
// address as the last X-Forwarded-For entry (anything earlier in that header is client-supplied).
function clientIp(req) {
  const remote = String(req.socket.remoteAddress || '');
  const local = /^(127\.|::1$|::ffff:127\.)/.test(remote);
  const xff = String(req.headers['x-forwarded-for'] || '').split(',').map((x) => x.trim()).filter(Boolean);
  return local && xff.length ? xff[xff.length - 1] : remote;
}

function cleanUrl(u) {
  const s = str(u, 2000);
  if (!s) return '';
  try { const p = new URL(s); return ['http:', 'https:'].includes(p.protocol) ? p.toString() : ''; } catch { return ''; }
}

function jobOut(row) {
  return { ...row, matched: JSON.parse(row.matched || '[]'), missing: JSON.parse(row.missing || '[]'), answers: JSON.parse(row.answers || '[]') };
}

const PROFILE_FIELDS = { full_name: 200, headline: 300, phone: 50, contact_email: 200, linkedin_url: 500, city: 100, years_experience: 100, expected_salary: 100, notice_period: 100, work_authorization: 300, cv_text: 30000 };

function createApp(db) {
  jobsearch.migrate(db);
  function getProfile(userId) {
    let p = db.prepare('SELECT * FROM profiles WHERE user_id = ?').get(userId);
    if (!p) { db.prepare('INSERT INTO profiles (user_id) VALUES (?)').run(userId); p = db.prepare('SELECT * FROM profiles WHERE user_id = ?').get(userId); }
    return { ...p };
  }
  function getJob(userId, id) {
    const row = db.prepare('SELECT * FROM jobs WHERE id = ? AND user_id = ?').get(Number(id), userId);
    if (!row) throw new HttpError(404, 'الوظيفة غير موجودة');
    return { ...row };
  }

  async function api(req, res, url) {
    const method = req.method;
    const p = url.pathname;

    if (p === '/api/health') return json(res, 200, { ok: true, ai: Boolean(AI.apiKey) });

    // Mutating requests must be same-origin JSON (CSRF protection on top of SameSite cookies).
    if (method !== 'GET') {
      if (!String(req.headers['content-type'] || '').startsWith('application/json')) throw new HttpError(415, 'نوع المحتوى غير مدعوم');
      const origin = req.headers.origin;
      if (origin && new URL(origin).host !== req.headers.host) throw new HttpError(403, 'مصدر غير مسموح');
    }

    if (p === '/api/register' && method === 'POST') {
      if (!ALLOW_SIGNUP) throw new HttpError(403, 'التسجيل مغلق حالياً');
      if (auth.rateLimited('reg:' + clientIp(req), 5)) throw new HttpError(429, 'محاولات كثيرة، حاول لاحقاً');
      const b = await readBody(req);
      const email = str(b.email, 200).toLowerCase(), name = str(b.name, 100), password = String(b.password || '');
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpError(400, 'البريد الإلكتروني غير صحيح');
      if (!name) throw new HttpError(400, 'الاسم مطلوب');
      if (password.length < 8) throw new HttpError(400, 'كلمة المرور يجب أن تكون 8 أحرف على الأقل');
      if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) throw new HttpError(409, 'البريد مسجل مسبقاً');
      const r = db.prepare('INSERT INTO users (email, name, pass_hash) VALUES (?, ?, ?)').run(email, name, auth.hashPassword(password));
      const id = Number(r.lastInsertRowid);
      db.prepare('INSERT INTO profiles (user_id, full_name, contact_email) VALUES (?, ?, ?)').run(id, name, email);
      const s = auth.createSession(db, id);
      return json(res, 201, { user: { id, email, name } }, { 'set-cookie': sessionCookie(s.token, s.maxAge) });
    }

    if (p === '/api/login' && method === 'POST') {
      if (auth.rateLimited('login:' + clientIp(req))) throw new HttpError(429, 'محاولات كثيرة، حاول بعد 15 دقيقة');
      const b = await readBody(req);
      const u = db.prepare('SELECT * FROM users WHERE email = ?').get(str(b.email, 200).toLowerCase());
      if (!u || !auth.verifyPassword(String(b.password || ''), u.pass_hash)) throw new HttpError(401, 'البريد أو كلمة المرور غير صحيحة');
      auth.clearLimit('login:' + clientIp(req)); // only failed attempts count towards the limit
      const s = auth.createSession(db, u.id);
      return json(res, 200, { user: { id: u.id, email: u.email, name: u.name } }, { 'set-cookie': sessionCookie(s.token, s.maxAge) });
    }

    const token = cookies(req).sid;
    if (p === '/api/logout' && method === 'POST') {
      auth.destroySession(db, token);
      return json(res, 200, { ok: true }, { 'set-cookie': sessionCookie('', 0) });
    }

    const user = auth.getSessionUser(db, token);
    if (!user) throw new HttpError(401, 'يلزم تسجيل الدخول');

    if (p === '/api/me' && method === 'GET') return json(res, 200, { user, ai: Boolean(AI.apiKey) });

    if (p === '/api/profile') {
      if (method === 'GET') return json(res, 200, getProfile(user.id));
      if (method === 'PUT') {
        const b = await readBody(req);
        getProfile(user.id);
        const fields = Object.keys(PROFILE_FIELDS);
        const vals = fields.map((f) => (f === 'linkedin_url' ? cleanUrl(b[f]) : str(b[f], PROFILE_FIELDS[f])));
        db.prepare(`UPDATE profiles SET ${fields.map((f) => `${f} = ?`).join(', ')}, updated_at = datetime('now') WHERE user_id = ?`).run(...vals, user.id);
        return json(res, 200, getProfile(user.id));
      }
    }

    if (p === '/api/cv/extract' && method === 'POST') {
      const b = await readBody(req, 8 * 1024 * 1024);
      const buf = Buffer.from(String(b.data || ''), 'base64');
      if (buf.length > 5 * 1024 * 1024) throw new HttpError(413, 'حجم الملف أكبر من 5 ميجابايت');
      const text = await extractCv(buf, str(b.filename, 200));
      return json(res, 200, { text });
    }

    if (p === '/api/jobs') {
      if (method === 'GET') {
        const rows = db.prepare("SELECT * FROM jobs WHERE user_id = ? AND NOT (status = 'found' AND closed = 1) ORDER BY updated_at DESC, id DESC").all(user.id);
        return json(res, 200, rows.map((r) => jobOut({ ...r })));
      }
      if (method === 'POST') {
        const b = await readBody(req);
        const title = str(b.title, 300);
        if (!title) throw new HttpError(400, 'المسمى الوظيفي مطلوب');
        const description = str(b.description, 20000);
        const m = matchJob(description, getProfile(user.id).cv_text, { company: str(b.company, 300) });
        const r = db.prepare(`INSERT INTO jobs (user_id, title, company, url, description, questions, score, matched, missing)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(user.id, title, str(b.company, 300), cleanUrl(b.url), description, str(b.questions, 8000), m.score, JSON.stringify(m.matched), JSON.stringify(m.missing));
        return json(res, 201, jobOut(getJob(user.id, r.lastInsertRowid)));
      }
    }

    if (p === '/api/search/settings') {
      if (method === 'GET') return json(res, 200, jobsearch.getSettings(db, user.id));
      if (method === 'PUT') {
        const b = await readBody(req);
        try { return json(res, 200, jobsearch.saveSettings(db, user.id, b)); }
        catch (e) { throw new HttpError(e.status || 500, e.message); }
      }
    }
    if (p === '/api/search/run' && method === 'POST') {
      if (auth.rateLimited('search:' + user.id, 3, 10 * 60e3)) throw new HttpError(429, 'انتظر قليلاً قبل تشغيل البحث مرة أخرى');
      return json(res, 200, await jobsearch.runForUser(db, user.id, SEARCH));
    }

    if (p === '/api/stats' && method === 'GET') {
      const rows = db.prepare("SELECT status, COUNT(*) AS n FROM jobs WHERE user_id = ? AND NOT (status = 'found' AND closed = 1) GROUP BY status").all(user.id);
      const out = Object.fromEntries(STATUSES.map((s) => [s, 0]));
      for (const r of rows) out[r.status] = r.n;
      return json(res, 200, out);
    }

    const m = p.match(/^\/api\/jobs\/(\d+)(\/generate)?$/);
    if (m) {
      const job = getJob(user.id, m[1]);
      if (m[2] && method === 'POST') {
        const profile = getProfile(user.id);
        if (!profile.cv_text) throw new HttpError(400, 'أضف نص سيرتك الذاتية في الملف الشخصي أولاً');
        const match = matchJob(job.description, profile.cv_text, { company: job.company });
        const g = await generate(job, profile, match, AI);
        db.prepare(`UPDATE jobs SET score = ?, matched = ?, missing = ?, summary = ?, cover_letter = ?, answers = ?,
          status = CASE WHEN status IN ('saved', 'found') THEN 'ready' ELSE status END, updated_at = datetime('now') WHERE id = ?`)
          .run(match.score, JSON.stringify(match.matched), JSON.stringify(match.missing), g.summary, g.cover_letter, JSON.stringify(g.answers), job.id);
        return json(res, 200, { ...jobOut(getJob(user.id, job.id)), source: g.source });
      }
      if (!m[2] && method === 'GET') return json(res, 200, jobOut(job));
      if (!m[2] && method === 'PATCH') {
        const b = await readBody(req);
        const next = { ...job };
        for (const f of ['title', 'company', 'description', 'questions', 'summary', 'cover_letter', 'notes']) if (b[f] !== undefined) next[f] = str(b[f], 20000);
        if (b.url !== undefined) next.url = cleanUrl(b.url);
        if (b.follow_up_on !== undefined) next.follow_up_on = /^\d{4}-\d{2}-\d{2}$/.test(b.follow_up_on) ? b.follow_up_on : '';
        if (Array.isArray(b.answers)) next.answers = JSON.stringify(b.answers.slice(0, 30).map((a) => ({ question: str(a.question, 1000), answer: str(a.answer, 3000) })));
        if (b.status !== undefined) {
          if (!STATUSES.includes(b.status)) throw new HttpError(400, 'حالة غير صحيحة');
          if (b.status === 'applied' && !job.applied_at) next.applied_at = new Date().toISOString().slice(0, 10);
          next.status = b.status;
        }
        if (!next.title) throw new HttpError(400, 'المسمى الوظيفي مطلوب');
        if (b.description !== undefined) {
          const mm = matchJob(next.description, getProfile(user.id).cv_text, { company: next.company });
          next.score = mm.score; next.matched = JSON.stringify(mm.matched); next.missing = JSON.stringify(mm.missing);
        }
        db.prepare(`UPDATE jobs SET title=?, company=?, url=?, description=?, questions=?, summary=?, cover_letter=?, notes=?, follow_up_on=?, answers=?, status=?, applied_at=?, score=?, matched=?, missing=?, updated_at=datetime('now') WHERE id=?`)
          .run(next.title, next.company, next.url, next.description, next.questions, next.summary, next.cover_letter, next.notes, next.follow_up_on, next.answers, next.status, next.applied_at, next.score, next.matched, next.missing, job.id);
        return json(res, 200, jobOut(getJob(user.id, job.id)));
      }
      if (!m[2] && method === 'DELETE') {
        db.prepare('DELETE FROM jobs WHERE id = ?').run(job.id);
        return json(res, 200, { ok: true });
      }
    }

    throw new HttpError(404, 'غير موجود');
  }

  function serveStatic(req, res, url) {
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/' || !path.extname(rel)) rel = '/index.html';
    const file = path.normalize(path.join(PUBLIC_DIR, rel));
    if (!file.startsWith(PUBLIC_DIR + path.sep)) return send(res, 403, 'Forbidden');
    fs.readFile(file, (err, data) => {
      if (err) return send(res, 404, 'Not found', { 'content-type': 'text/plain; charset=utf-8' });
      const ext = path.extname(file);
      // Version asset URLs so phones always load the latest JS/CSS after a deploy.
      if (ext === '.html') data = data.toString('utf8').replace(/\/(app\.js|style\.css)"/g, `/$1?v=${BUILD}"`);
      send(res, 200, req.method === 'HEAD' ? '' : data, {
        'content-type': TYPES[ext] || 'application/octet-stream',
        'cache-control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
      });
    });
  }

  return async function handler(req, res) {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname.startsWith('/api/')) await api(req, res, url);
      else if (req.method === 'GET' || req.method === 'HEAD') serveStatic(req, res, url);
      else send(res, 405, 'Method not allowed');
    } catch (err) {
      const status = err.status || 500;
      if (status === 500) console.error(err);
      if (!res.headersSent) json(res, status, { error: status === 500 ? 'حدث خطأ في الخادم' : err.message });
    }
  };
}

if (require.main === module) {
  const db = openDb(DB_FILE);
  auth.purgeExpired(db);
  jobsearch.migrate(db);
  jobsearch.startScheduler(db, SEARCH);
  setInterval(() => auth.purgeExpired(db), 6 * 3600e3).unref();
  const server = http.createServer(createApp(db));
  server.listen(PORT, HOST, () => console.log(`SIUT listening on http://${HOST}:${PORT} (AI: ${AI.apiKey ? 'on' : 'off'})`));
  const stop = () => server.close(() => { db.close(); process.exit(0); });
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

module.exports = { createApp };
