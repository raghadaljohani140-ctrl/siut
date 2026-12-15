'use strict';
// Parses LinkedIn job-alert e-mails (the ones LinkedIn sends to the member) into jobs.
// Nothing here contacts LinkedIn: it only reads messages already in the user's mailbox.

const ALERT_SENDERS = /(jobalerts-noreply|jobs-listings|jobs-noreply|jobalerts)@linkedin\.com/i;

// ---------- MIME ----------
function splitHeaders(raw) {
  const s = raw.toString('latin1');
  const i = s.search(/\r?\n\r?\n/);
  const head = i < 0 ? s : s.slice(0, i);
  const bodyStart = i < 0 ? s.length : i + s.slice(i).match(/^\r?\n\r?\n/)[0].length;
  const headers = {};
  for (const line of head.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const m = line.match(/^([\w-]+):\s*(.*)$/);
    if (m) headers[m[1].toLowerCase()] = m[2];
  }
  return { headers, body: raw.subarray(Buffer.byteLength(s.slice(0, bodyStart), 'latin1')) };
}

function decodeWords(s) {
  return String(s || '').replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g, (_, cs, enc, text) => {
    const buf = enc.toUpperCase() === 'B' ? Buffer.from(text, 'base64')
      : Buffer.from(text.replace(/_/g, ' ').replace(/=([0-9A-F]{2})/gi, (__, h) => String.fromCharCode(parseInt(h, 16))), 'latin1');
    return buf.toString(/utf-?8/i.test(cs) ? 'utf8' : 'latin1');
  }).replace(/\?=\s+=\?/g, '');
}

function decodeBody(body, encoding, charset) {
  let buf = body;
  const enc = String(encoding || '').toLowerCase();
  if (enc === 'base64') buf = Buffer.from(body.toString('latin1').replace(/\s+/g, ''), 'base64');
  else if (enc === 'quoted-printable') {
    buf = Buffer.from(body.toString('latin1').replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))), 'latin1');
  }
  return buf.toString(/iso-8859-1|latin1|us-ascii/i.test(charset || '') ? 'latin1' : 'utf8');
}

function parseMime(raw, out = { text: '', html: '' }, depth = 0) {
  const { headers, body } = splitHeaders(raw);
  if (depth === 0) {
    out.from = decodeWords(headers.from);
    out.subject = decodeWords(headers.subject);
    out.date = headers.date ? new Date(headers.date) : null;
  }
  const ct = headers['content-type'] || 'text/plain';
  const boundary = (ct.match(/boundary="?([^";]+)"?/i) || [])[1];
  if (/^multipart\//i.test(ct) && boundary && depth < 6) {
    const s = body.toString('latin1');
    const parts = s.split('--' + boundary);
    for (const p of parts.slice(1)) {
      if (p.startsWith('--')) break;
      parseMime(Buffer.from(p.replace(/^\r?\n/, ''), 'latin1'), out, depth + 1);
    }
  } else {
    const charset = (ct.match(/charset="?([^";]+)"?/i) || [])[1];
    const text = decodeBody(body, headers['content-transfer-encoding'], charset);
    if (/^text\/html/i.test(ct) && !out.html) out.html = text;
    else if (/^text\/plain/i.test(ct) && !out.text) out.text = text;
  }
  return out;
}

// ---------- Alert parsing ----------
const NOISE = /^(view job|apply( now)?|easy apply|promoted|new|actively recruiting|be an early applicant|this company is actively hiring|see all jobs|see more jobs|unsubscribe|manage.*alerts?|.*\b(connections?|alumni|applicants?|school alum)\b.*|.*work here.*|\$.*|sar .*|\d+ (days?|hours?|weeks?) ago|عرض الوظيفة|تقدّم|تقديم سهل|.*(جهة اتصال|خريج|متقدم).*)$/i;
const JOB_URL = /https?:\/\/(?:[a-z]+\.)?linkedin\.com\/(?:comm\/)?jobs\/view\/(?:[^/\s"'<>]*-)?(\d{6,})/i;

const clean = (s) => String(s || '').replace(/[​-‏‪-‮]/g, '').replace(/\s+/g, ' ').trim();

function fromCandidates(id, lines) {
  const c = lines.map(clean).filter((l) => l && !NOISE.test(l) && !/^https?:/i.test(l) && !/^-{3,}$/.test(l));
  if (!c.length) return null;
  let [title, company = '', city = ''] = c;
  if (!city && / · /.test(company)) [company, city] = company.split(' · ');
  return { external_id: id, title, company: clean(company), city: clean(city) };
}

function parseText(text) {
  const jobs = [];
  const lines = String(text).split(/\r?\n/);
  let block = [];
  for (const line of lines) {
    const m = line.match(JOB_URL);
    if (m) {
      const label = clean(line.replace(JOB_URL, '').replace(/\S*$/, ''));
      const j = fromCandidates(m[1], label && !NOISE.test(label.replace(/:$/, '')) ? [...block, label] : block);
      if (j) jobs.push(j);
      block = [];
    } else if (/^-{5,}\s*$/.test(line)) block = [];
    else block.push(line);
  }
  return jobs;
}

function parseHtml(html) {
  const marked = String(html)
    .replace(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (all, href, inner) => {
      const m = href.replace(/&amp;/g, '&').match(JOB_URL);
      const text = inner.replace(/<[^>]+>/g, ' ');
      return m ? `\n[[JOB:${m[1]}]] ${text}\n` : ` ${text} `;
    })
    .replace(/<(br|\/p|\/tr|\/td|\/div|\/h\d|\/li|\/table)[^>]*>/gi, '\n')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&middot;/g, '·').replace(/&#183;/g, '·').replace(/&amp;/g, '&')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
  const lines = marked.split('\n');
  const jobs = new Map();
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/\[\[JOB:(\d+)\]\](.*)/);
    if (!m) continue;
    const anchorText = clean(m[2]);
    if (!anchorText || NOISE.test(anchorText)) continue;
    if (jobs.has(m[1])) continue;
    const after = [];
    for (let k = i + 1; k < lines.length && after.length < 6; k++) {
      if (/\[\[JOB:/.test(lines[k])) break;
      if (clean(lines[k])) after.push(lines[k]);
    }
    const j = fromCandidates(m[1], [anchorText, ...after]);
    if (j) jobs.set(m[1], j);
  }
  return [...jobs.values()];
}

// Returns { alert: boolean, date, jobs: [{ external_id, title, company, city, url }] }
function parseAlertEmail(raw) {
  const msg = parseMime(Buffer.isBuffer(raw) ? raw : Buffer.from(raw));
  // Job alerts, other LinkedIn job e-mails (recommended jobs, "jobs you may be interested in"), or alerts
  // forwarded from another mailbox that quote LinkedIn's alert sender. Only e-mails that link to jobs count.
  const fromLinkedIn = /@([a-z0-9-]+\.)*linkedin\.com/i.test(msg.from || '');
  const forwarded = ALERT_SENDERS.test(msg.text || '') || ALERT_SENDERS.test(msg.html || '');
  if (!fromLinkedIn && !forwarded) return { alert: false, jobs: [] };
  let jobs = msg.text ? parseText(msg.text) : [];
  if (!jobs.length && msg.html) jobs = parseHtml(msg.html);
  if (!jobs.length) return { alert: false, jobs: [] };
  const seen = new Set();
  jobs = jobs.filter((j) => !seen.has(j.external_id) && seen.add(j.external_id))
    .map((j) => ({ ...j, url: `https://www.linkedin.com/jobs/view/${j.external_id}/` }));
  return { alert: true, date: msg.date, subject: msg.subject, jobs };
}

module.exports = { parseAlertEmail, parseMime, parseText, parseHtml };
