'use strict';
const test = require('node:test');
const assert = require('node:assert');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
process.env.DB_FILE = path.join(os.tmpdir(), `siut-test-${process.pid}.db`); // secret.key goes to tmp
const { openDb } = require('../lib/db');
const js = require('../lib/jobsearch');
const { parseAlertEmail } = require('../lib/jobsearch/linkedin');

const qp = (s) => Buffer.from(s, 'utf8').toString('latin1').replace(/[^\x20-\x7e\n]|=/g, (c) => '=' + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')).replace(/\n/g, '\r\n');

function alertEmail({ date = 'Thu, 10 Dec 2026 06:00:00 +0000', from = 'LinkedIn Job Alerts <jobalerts-noreply@linkedin.com>', jobs }) {
  const text = jobs.map((j) => `${j.title}\n${j.company}\n${j.city}\n1 connection works here\nView job: https://www.linkedin.com/comm/jobs/view/${j.id}/?trackingId=abc%3D&refId=x\n\n---------------------------------------------------------\n`).join('\n');
  const html = jobs.map((j) => `<table><tr><td><a href="https://www.linkedin.com/comm/jobs/view/${j.id}/?trk=eml">${j.title}</a></td></tr><tr><td><p>${j.company} &middot; ${j.city}</p></td></tr></table>`).join('');
  return Buffer.from([
    `From: ${from}`, `To: raghad@gmail.com`, `Subject: =?UTF-8?B?${Buffer.from('“IT Support”: وظائف جديدة').toString('base64')}?=`, `Date: ${date}`,
    'MIME-Version: 1.0', 'Content-Type: multipart/alternative; boundary="BOUND"', '',
    '--BOUND', 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: quoted-printable', '', qp(text),
    '--BOUND', 'Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', Buffer.from(html).toString('base64'),
    '--BOUND--', '',
  ].join('\r\n'), 'latin1');
}

const JOBS = [
  { id: '4100000001', title: 'IT Support Specialist', company: 'Acme Arabia', city: 'Madinah, Saudi Arabia' },
  { id: '4100000002', title: 'أخصائي دعم فني', company: 'شركة الريادة', city: 'المدينة المنورة' },
  { id: '4100000003', title: 'Sales Executive', company: 'Beta', city: 'Riyadh, Saudi Arabia' },
];

test('parses LinkedIn alert e-mails (text part, Arabic, tracking links)', () => {
  const p = parseAlertEmail(alertEmail({ jobs: JOBS }));
  assert.equal(p.alert, true);
  assert.equal(p.jobs.length, 3);
  assert.deepEqual(p.jobs[0], { external_id: '4100000001', title: 'IT Support Specialist', company: 'Acme Arabia', city: 'Madinah, Saudi Arabia', url: 'https://www.linkedin.com/jobs/view/4100000001/' });
  assert.equal(p.jobs[1].title, 'أخصائي دعم فني');
  assert.equal(p.jobs[1].company, 'شركة الريادة');
  assert.equal(p.date.toISOString().slice(0, 10), '2026-12-10');
});

test('falls back to the HTML part and ignores non-alert mail', () => {
  const raw = alertEmail({ jobs: JOBS }).toString('latin1').replace(/Content-Type: text\/plain[\s\S]*?--BOUND\r\nContent-Type: text\/html/, 'Content-Type: text/html');
  const p = parseAlertEmail(Buffer.from(raw, 'latin1'));
  assert.equal(p.jobs.length, 3);
  assert.equal(p.jobs[0].company, 'Acme Arabia');
  assert.equal(p.jobs[0].city, 'Madinah, Saudi Arabia');
  assert.equal(parseAlertEmail(alertEmail({ from: 'Someone <friend@gmail.com>', jobs: JOBS })).alert, false);
  // Other LinkedIn job e-mails (e.g. recommended jobs) count too
  assert.equal(parseAlertEmail(alertEmail({ from: 'LinkedIn <jobs-recommendations@linkedin.com>', jobs: JOBS })).jobs.length, 3);
  // An alert forwarded from Hotmail: sender is the Hotmail address, the body quotes LinkedIn's sender
  const fwd = alertEmail({ from: 'Raghad <A777999h@hotmail.com>', jobs: JOBS }).toString('latin1')
    .replace('Content-Transfer-Encoding: quoted-printable\r\n\r\n', 'Content-Transfer-Encoding: quoted-printable\r\n\r\nFrom: LinkedIn Job Alerts <jobalerts-noreply@linkedin.com>\r\n\r\n');
  const pf = parseAlertEmail(Buffer.from(fwd, 'latin1'));
  assert.equal(pf.alert, true);
  assert.equal(pf.jobs.length, 3);
});

// A tiny fake IMAP server speaking just enough of the protocol.
function fakeImap(messages, { password = 'abcdefghijklmnop' } = {}) {
  const boxes = Array.isArray(messages) ? { all: messages } : messages;
  let current = [];
  const seen = [];
  const server = net.createServer((sock) => {
    sock.write('* OK IMAP ready\r\n');
    let buf = '';
    sock.on('data', (d) => {
      buf += d.toString('latin1');
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        const [tag, cmd, ...rest] = line.split(' ');
        seen.push(line.replace(/LOGIN .*/, 'LOGIN ***'));
        const C = cmd.toUpperCase();
        if (C === 'LOGIN') sock.write(rest.join(' ').includes(`"${password}"`) ? `${tag} OK logged in\r\n` : `${tag} NO [AUTHENTICATIONFAILED] Invalid credentials (Failure)\r\n`);
        else if (C === 'LIST') sock.write(`* LIST (\\HasNoChildren) "/" "INBOX"\r\n* LIST (\\All \\HasNoChildren) "/" "[Gmail]/All Mail"\r\n${boxes.junk ? '* LIST (\\HasNoChildren \\Junk) "/" "[Gmail]/Spam"\r\n' : ''}${tag} OK done\r\n`);
        else if (C === 'EXAMINE') { current = rest.join(' ').includes('Spam') ? boxes.junk : boxes.all; sock.write(`* ${current.length} EXISTS\r\n${tag} OK [READ-ONLY] selected\r\n`); }
        else if (C === 'SEARCH') sock.write(`* SEARCH ${current.map((_, k) => k + 1).join(' ')}\r\n${tag} OK done\r\n`);
        else if (C === 'FETCH') {
          for (const n of rest[0].split(',').map(Number)) {
            const m = current[n - 1];
            sock.write(Buffer.concat([Buffer.from(`* ${n} FETCH (BODY[] {${m.length}}\r\n`), m, Buffer.from(')\r\n')]));
          }
          sock.write(`${tag} OK done\r\n`);
        } else if (C === 'LOGOUT') { sock.write(`* BYE\r\n${tag} OK bye\r\n`); sock.end(); }
        else sock.write(`${tag} BAD unknown\r\n`);
      }
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, seen })));
}

function setup() {
  const db = openDb(':memory:');
  js.migrate(db);
  db.prepare("INSERT INTO users (email, name, pass_hash) VALUES ('a@b.co', 'A', 'x')").run();
  db.prepare("INSERT INTO profiles (user_id, cv_text) VALUES (1, 'IT support specialist, Active Directory')").run();
  return db;
}

test('end to end over IMAP: adds jobs, filters, dedupes, never stores the password in clear', async () => {
  const msgs = [
    alertEmail({ jobs: JOBS }),
    alertEmail({ date: 'Fri, 11 Dec 2026 06:00:00 +0000', jobs: [JOBS[0], { id: '4100000004', title: 'Help Desk Analyst', company: 'Gamma', city: 'Remote' }] }),
    alertEmail({ from: 'Friend <friend@gmail.com>', jobs: JOBS }),
  ];
  const { server, port, seen } = await fakeImap(msgs);
  const db = setup();
  try {
    js.saveSettings(db, 1, { enabled: true, gmail_user: 'Raghad@Gmail.com', gmail_pass: 'abcd efgh ijkl mnop', keywords: 'IT Support\nHelp Desk\nدعم فني', locations: 'Madinah, المدينة' });
    const stored = db.prepare('SELECT gmail_pass_enc, gmail_user FROM search_settings').get();
    assert.ok(!stored.gmail_pass_enc.includes('abcd'));
    assert.equal(stored.gmail_user, 'raghad@gmail.com');
    assert.equal(js.getSettings(db, 1).gmail_pass, undefined);

    const opts = { imap: { host: '127.0.0.1', port, secure: false }, now: new Date('2026-12-13T06:00:00Z') };
    const r = await js.runForUser(db, 1, opts);
    assert.deepEqual(r.errors, []);
    assert.equal(r.emails, 2);
    const rows = db.prepare('SELECT title, company, city, url, source, status, posted_at FROM jobs ORDER BY id').all().map((x) => ({ ...x }));
    assert.deepEqual(rows.map((x) => x.title), ['IT Support Specialist', 'أخصائي دعم فني', 'Help Desk Analyst']);
    assert.equal(rows[0].url, 'https://www.linkedin.com/jobs/view/4100000001/');
    assert.equal(rows[0].source, 'linkedin');
    assert.equal(rows[0].status, 'found');
    assert.equal(rows[0].posted_at, '2026-12-10');
    assert.equal(r.filtered, 1); // Sales Executive
    assert.ok(seen.some((l) => l.includes('EXAMINE "[Gmail]/All Mail"')));
    assert.ok(seen.some((l) => /SEARCH SINCE \d+-[A-Z][a-z]{2}-2026 OR FROM "linkedin.com" TEXT "jobalerts-noreply@linkedin.com"/.test(l)));

    const r2 = await js.runForUser(db, 1, { ...opts, now: new Date('2026-12-14T06:00:00Z') });
    assert.equal(r2.added, 0);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM jobs').get().n, 3);

    // Older than max age → closed (hidden)
    const r3 = await js.runForUser(db, 1, { ...opts, now: new Date('2027-01-20T06:00:00Z') });
    assert.equal(r3.closed, 3);
  } finally { server.close(); }
});

test('wrong app password gives a clear message', async () => {
  const { server, port } = await fakeImap([], { password: 'right' });
  const db = setup();
  try {
    js.saveSettings(db, 1, { gmail_user: 'r@gmail.com', gmail_pass: 'wrong' });
    const r = await js.runForUser(db, 1, { imap: { host: '127.0.0.1', port, secure: false } });
    assert.match(r.errors[0], /كلمة مرور التطبيق/);
    const none = setup();
    assert.match((await js.runForUser(none, 1)).errors[0], /اربط Gmail/);
    assert.throws(() => js.saveSettings(db, 1, { gmail_user: 'not-an-email' }), /غير صحيح/);
  } finally { server.close(); }
});

test('reads alerts from Spam too and reports what reached the mailbox', async () => {
  const other = Buffer.from('From: LinkedIn <messages-noreply@linkedin.com>\r\nSubject: You appeared in searches\r\nDate: Thu, 10 Dec 2026 06:00:00 +0000\r\nContent-Type: text/plain\r\n\r\nHello\r\n');
  const { server, port } = await fakeImap({ all: [other], junk: [alertEmail({ jobs: [JOBS[0]] })] });
  const db = setup();
  try {
    js.saveSettings(db, 1, { gmail_user: 'r@gmail.com', gmail_pass: 'abcdefghijklmnop' });
    const r = await js.runForUser(db, 1, { imap: { host: '127.0.0.1', port, secure: false }, now: new Date('2026-12-13T06:00:00Z') });
    assert.deepEqual(r.errors, []);
    assert.equal(r.linkedin_emails, 2);
    assert.equal(r.emails, 1);
    assert.equal(r.in_spam, 1);
    assert.equal(r.added, 1);
  } finally { server.close(); }
});
