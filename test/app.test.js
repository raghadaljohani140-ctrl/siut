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
  assert.ok(m.matched.includes('sql'));
  assert.ok(m.missing.some((k) => /power bi|dashboard/.test(k)));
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
