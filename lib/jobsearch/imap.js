'use strict';
// Minimal read-only IMAP client (no dependencies) — enough to search and fetch messages from Gmail.
const tls = require('node:tls');
const net = require('node:net');

const quote = (s) => '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';

class Imap {
  constructor({ host = 'imap.gmail.com', port = 993, secure = true, timeoutMs = 30000 } = {}) {
    Object.assign(this, { host, port, secure, timeoutMs });
    this.buf = Buffer.alloc(0);
    this.tag = 0;
    this.waiter = null;
  }

  connect() {
    return new Promise((resolve, reject) => {
      const opts = { host: this.host, port: this.port, servername: this.host };
      this.sock = this.secure ? tls.connect(opts) : net.connect(opts);
      this.sock.setTimeout(this.timeoutMs, () => this.sock.destroy(new Error('IMAP timeout')));
      this.sock.on('data', (d) => { this.buf = Buffer.concat([this.buf, d]); this._pump(); });
      this.sock.on('error', (e) => { if (this.waiter) { this.waiter.reject(e); this.waiter = null; } else reject(e); });
      this.sock.on('close', () => { if (this.waiter) { this.waiter.reject(new Error('IMAP connection closed')); this.waiter = null; } });
      this.waiter = { untagged: [], greeting: true, resolve: () => resolve(), reject };
    });
  }

  // Parses complete response lines (with literals) out of the buffer.
  _pump() {
    for (;;) {
      if (!this.waiter) return;
      const parsed = this._readResponse();
      if (!parsed) return;
      const w = this.waiter;
      if (w.greeting) {
        this.waiter = null;
        if (/^\* (OK|PREAUTH)/i.test(parsed.line)) w.resolve(); else w.reject(new Error('IMAP greeting: ' + parsed.line));
        continue;
      }
      if (parsed.line.startsWith(w.tag + ' ')) {
        this.waiter = null;
        const status = parsed.line.slice(w.tag.length + 1);
        if (/^OK/i.test(status)) w.resolve(w.untagged);
        else w.reject(Object.assign(new Error(status.replace(/^(NO|BAD)\s*/i, '')), { imapStatus: status }));
      } else if (!parsed.line.startsWith('+')) {
        w.untagged.push(parsed);
      }
    }
  }

  // One response = a line, possibly with {n} literals embedded. Returns null if incomplete.
  _readResponse() {
    let pos = 0;
    let line = '';
    const literals = [];
    for (;;) {
      const nl = this.buf.indexOf('\r\n', pos);
      if (nl < 0) return null;
      const part = this.buf.toString('latin1', pos, nl);
      const m = part.match(/\{(\d+)\}$/);
      if (!m) { line += part; pos = nl + 2; break; }
      const len = Number(m[1]);
      const start = nl + 2;
      if (this.buf.length < start + len) return null;
      line += part;
      literals.push(this.buf.subarray(start, start + len));
      pos = start + len;
    }
    this.buf = this.buf.subarray(pos);
    return { line, literals };
  }

  command(cmd) {
    return new Promise((resolve, reject) => {
      const tag = 'A' + (++this.tag);
      this.waiter = { tag, untagged: [], resolve, reject };
      this.sock.write(`${tag} ${cmd}\r\n`);
    });
  }

  login(user, pass) { return this.command(`LOGIN ${quote(user)} ${quote(pass)}`); }

  // Gmail's folders have localized names ("All Mail", "Spam"); find them by their special-use flags.
  async specialBoxes() {
    const rows = await this.command('LIST "" "*"');
    const out = {};
    for (const r of rows) {
      const flag = (r.line.match(/\\(All|Junk)\b/i) || [])[1];
      if (!flag) continue;
      const m = r.line.match(/"([^"]+)"\s*$/) || r.line.match(/\s(\S+)$/);
      if (m) out[flag.toLowerCase()] = m[1];
    }
    return { all: out.all || 'INBOX', junk: out.junk || '' };
  }

  select(box) { return this.command(`EXAMINE ${quote(box)}`); }

  async search(criteria) {
    const rows = await this.command(`SEARCH ${criteria}`);
    const ids = [];
    for (const r of rows) { const m = r.line.match(/^\* SEARCH\s*(.*)$/i); if (m) ids.push(...m[1].trim().split(/\s+/).filter(Boolean).map(Number)); }
    return ids;
  }

  async fetchRaw(ids) {
    if (!ids.length) return [];
    const rows = await this.command(`FETCH ${ids.join(',')} (BODY.PEEK[])`);
    return rows.filter((r) => /FETCH/i.test(r.line) && r.literals.length).map((r) => r.literals[0]);
  }

  async logout() {
    try { await this.command('LOGOUT'); } catch { /* ignore */ }
    this.sock.end();
  }
}

function imapDate(d) {
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()];
  return `${d.getUTCDate()}-${mon}-${d.getUTCFullYear()}`;
}

// Fetch raw messages from LinkedIn since a date: from "All Mail", and from Spam (Gmail sometimes files
// a new account's alerts there; "All Mail" does not include Spam). Returns [{ raw, junk }].
async function fetchLinkedInAlerts({ user, pass, since, host, port, secure, max = 40 }) {
  const c = new Imap({ host, port, secure });
  await c.connect();
  try {
    await c.login(user, pass);
    const boxes = await c.specialBoxes();
    const out = [];
    for (const [box, junk] of [[boxes.all, false], [boxes.junk, true]]) {
      if (!box) continue;
      await c.select(box);
      const ids = await c.search(`SINCE ${imapDate(since)} OR FROM "linkedin.com" TEXT "jobalerts-noreply@linkedin.com"`);
      for (const raw of await c.fetchRaw(ids.slice(-max))) out.push({ raw, junk });
    }
    return out;
  } finally {
    await c.logout();
  }
}

module.exports = { Imap, fetchLinkedInAlerts, imapDate };
