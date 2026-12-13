'use strict';
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const { openDb } = require('../lib/db');
const { createApp } = require('../server');
const { matchJob } = require('../lib/match');
const { templateContent } = require('../lib/generate');

test('matching finds shared and missing keywords (EN + AR)', () => {
  const m = matchJob('We need SQL, Excel and Power BI skills for reporting dashboards.', 'Analyst with Excel, SQL and reporting experience');
  assert.ok(m.matched.includes('SQL'));
  assert.ok(m.matched.includes('Excel'));
  assert.ok(m.missing.includes('Power BI'));
  assert.ok(m.score > 0 && m.score < 100);
  const ar = matchJob('مطلوب محاسب يجيد برنامج اكسل والتقارير المالية', 'محاسب لديه خبرة في اكسل وإعداد التقارير');
  assert.ok(ar.score > 0);
});

test('template answers screening questions from profile', () => {
  const g = templateContent(
    { title: 'Accountant', company: 'ACME', description: 'Accounting role', questions: 'How many years of experience do you have?\nWhat is your expected salary?' },
    { full_name: 'Ahmed', years_experience: '5 years', expected_salary: '12000 SAR' },
    { matched: ['excel'], missing: [] },
  );
  assert.equal(g.answers[0].answer, '5 years');
  assert.equal(g.answers[1].answer, '12000 SAR');
  assert.match(g.cover_letter, /ACME/);
});

test('API flow: register, profile, job, generate, apply', async () => {
  const db = openDb(':memory:');
  const server = http.createServer(createApp(db)).listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (path, method = 'GET', body) => {
    const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', cookie }, body: body && JSON.stringify(body) });
    const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    return { status: r.status, data: await r.json() };
  };
  try {
    assert.equal((await call('/api/me')).status, 401);
    assert.equal((await call('/api/register', 'POST', { email: 'a@b.co', name: 'Ahmed', password: 'short' })).status, 400);
    assert.equal((await call('/api/register', 'POST', { email: 'a@b.co', name: 'Ahmed', password: 'password123' })).status, 201);
    assert.equal((await call('/api/profile', 'PUT', { cv_text: 'Accountant with Excel and SQL', years_experience: '5 years', linkedin_url: 'javascript:alert(1)' })).data.linkedin_url, '');
    const job = (await call('/api/jobs', 'POST', { title: 'Accountant', company: 'ACME', url: 'https://www.linkedin.com/jobs/view/1', description: 'Excel SQL accounting reports', questions: 'Years of experience?' })).data;
    assert.ok(job.id && job.score > 0);
    const gen = (await call(`/api/jobs/${job.id}/generate`, 'POST', {})).data;
    assert.equal(gen.status, 'ready');
    assert.equal(gen.answers[0].answer, '5 years');
    const applied = (await call(`/api/jobs/${job.id}`, 'PATCH', { status: 'applied' })).data;
    assert.equal(applied.status, 'applied');
    assert.ok(applied.applied_at);
    assert.equal((await call('/api/stats')).data.applied, 1);
    // another user cannot read the job
    const own = cookie; cookie = '';
    await call('/api/register', 'POST', { email: 'c@d.co', name: 'Other', password: 'password123' });
    assert.equal((await call(`/api/jobs/${job.id}`)).status, 404);
    cookie = own;
    // logout invalidates the session
    await call('/api/logout', 'POST', {});
    assert.equal((await call('/api/jobs')).status, 401);
  } finally {
    server.close(); db.close();
  }
});

test('CV extraction: docx, txt, Arabic PDF cleanup', async () => {
  const { extractCv, cleanText } = require('../lib/extract');
  // Build a minimal stored (uncompressed) .docx zip
  const name = Buffer.from('word/document.xml');
  const xml = Buffer.from('<w:document><w:body><w:p><w:r><w:t>Raghad Aljohani</w:t></w:r></w:p><w:p><w:r><w:t>IT Support &amp; Active Directory specialist</w:t></w:r></w:p></w:body></w:document>');
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt32LE(xml.length, 18); local.writeUInt32LE(xml.length, 22); local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt32LE(xml.length, 20); central.writeUInt32LE(xml.length, 24); central.writeUInt16LE(name.length, 28); central.writeUInt32LE(0, 42);
  const cdOffset = local.length + name.length + xml.length;
  const eocd = Buffer.alloc(22); eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10); eocd.writeUInt32LE(central.length + name.length, 12); eocd.writeUInt32LE(cdOffset, 16);
  const docx = Buffer.concat([local, name, xml, central, name, eocd]);
  const text = await extractCv(docx, 'cv.docx');
  assert.match(text, /Raghad Aljohani\nIT Support & Active Directory specialist/);
  assert.match(await extractCv(Buffer.from('Plain text CV with enough characters to pass.'), 'cv.txt'), /Plain text CV/);
  await assert.rejects(extractCv(Buffer.from('x'), 'a.exe'));
  assert.equal(cleanText('‫في مجاالت األمن‬'), 'في مجالات الأمن');
});

test('login rate limit is per client behind the local proxy, and successful logins do not count', async () => {
  const db = openDb(':memory:');
  const server = http.createServer(createApp(db)).listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = (ip, password) => fetch(base + '/api/login', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': `9.9.9.9, ${ip}` },
    body: JSON.stringify({ email: 'x@y.co', password }),
  }).then((r) => r.status);
  try {
    await fetch(base + '/api/register', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '5.5.5.5' }, body: JSON.stringify({ email: 'x@y.co', name: 'X', password: 'password123' }) });
    for (let i = 0; i < 15; i++) assert.equal(await login('1.1.1.1', 'password123'), 200); // successes never lock you out
    for (let i = 0; i < 10; i++) assert.equal(await login('2.2.2.2', 'wrong-pass'), 401);
    assert.equal(await login('2.2.2.2', 'wrong-pass'), 429);
    assert.equal(await login('3.3.3.3', 'password123'), 200); // another client is not affected
  } finally { server.close(); db.close(); }
});
