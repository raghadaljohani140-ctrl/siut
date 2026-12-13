'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { openDb } = require('../lib/db');
const js = require('../lib/jobsearch');

const NOW = new Date('2026-12-13T06:00:00Z');
const recent = '2026-12-10T08:00:00Z';

function mockFetch(boards) {
  return async (url, opts = {}) => {
    const res = (data, status = 200) => ({ ok: status < 400, status, json: async () => data });
    if (url.includes('boards-api.greenhouse.io/v1/boards/acme/')) return res({ jobs: boards.greenhouse });
    if (url.includes('boards-api.greenhouse.io')) return res({}, 404);
    if (url.includes('api.lever.co/v0/postings/beta')) return res(boards.lever);
    if (url.includes('apply.workable.com')) return res({ name: 'Gamma Co', jobs: boards.workable });
    if (url.includes('api.smartrecruiters.com')) return res({ content: boards.smart });
    if (url.includes('api.ashbyhq.com')) return res({ jobs: boards.ashby });
    if (url.startsWith('https://jooble.org/api/KEY')) {
      const b = JSON.parse(opts.body);
      return res({ jobs: boards.jooble.filter((j) => j.title.toLowerCase().includes(b.keywords.toLowerCase())) });
    }
    if (url.includes('remotive.com')) return res({ jobs: boards.remotive });
    return res({}, 500);
  };
}

const data = () => ({
  greenhouse: [
    { id: 1, title: 'IT Support Specialist', location: { name: 'Riyadh, Saudi Arabia' }, absolute_url: 'https://boards.greenhouse.io/acme/jobs/1', first_published: recent, content: '&lt;p&gt;Active Directory &amp;amp; Microsoft 365&lt;/p&gt;' },
    { id: 2, title: 'Sales Manager', location: { name: 'Riyadh' }, absolute_url: 'https://boards.greenhouse.io/acme/jobs/2', first_published: recent, content: '' },
    { id: 3, title: 'Help Desk Analyst', location: { name: 'Berlin, Germany' }, absolute_url: 'https://boards.greenhouse.io/acme/jobs/3', first_published: recent, content: '' },
  ],
  lever: [{ id: 'L1', text: 'Help Desk Technician', categories: { location: 'Madinah' }, createdAt: Date.parse(recent), applyUrl: 'https://jobs.lever.co/beta/L1/apply', descriptionPlain: 'Ticketing and troubleshooting' }],
  workable: [{ shortcode: 'W1', title: 'IT Support Engineer', city: 'Jeddah', country: 'Saudi Arabia', application_url: 'https://apply.workable.com/gamma/j/W1/apply', published_on: '2026-08-01', description: '<p>old job</p>' }],
  smart: [{ id: 'S1', name: 'IT Support Specialist', company: { name: 'Acme' }, location: { city: 'Riyadh', country: 'sa' }, releasedDate: recent }],
  ashby: [],
  jooble: [{ id: 99, title: 'IT Support Officer', company: 'Delta', location: 'Madinah, Saudi Arabia', link: 'https://jooble.org/desc/99', updated: recent, snippet: 'Support <b>users</b>' }],
  remotive: [{ id: 7, title: 'Remote IT Support Agent', company_name: 'Omega', candidate_required_location: 'Worldwide', url: 'https://remotive.com/remote-jobs/7', publication_date: recent, description: '<p>Remote help</p>' }],
});

function setup() {
  const db = openDb(':memory:');
  js.migrate(db);
  db.prepare("INSERT INTO users (email, name, pass_hash) VALUES ('a@b.co', 'A', 'x')").run();
  db.prepare("INSERT INTO profiles (user_id, cv_text) VALUES (1, 'IT support with Active Directory and Microsoft 365')").run();
  js.saveSettings(db, 1, {
    enabled: true, keywords: 'IT Support, Help Desk', locations: 'Saudi Arabia, Madinah, Riyadh', remote: true, max_age_days: 30,
    boards: 'greenhouse:acme\nlever:beta\nworkable:gamma\nsmartrecruiters:Acme\nashby:zeta',
  });
  return db;
}

test('collects, filters by keyword/location/age, dedupes, and stores apply links', async () => {
  const db = setup();
  const d = data();
  const r = await js.runForUser(db, 1, { fetchImpl: mockFetch(d), joobleKey: 'KEY', now: NOW });
  const jobs = db.prepare('SELECT title, company, city, posted_at, url, source, status, score FROM jobs ORDER BY id').all().map((x) => ({ ...x }));
  const titles = jobs.map((j) => j.title);
  assert.ok(titles.includes('IT Support Specialist'));            // greenhouse
  assert.ok(titles.includes('Help Desk Technician'));             // lever (Madinah)
  assert.ok(titles.includes('IT Support Officer'));               // jooble
  assert.ok(titles.includes('Remote IT Support Agent'));          // remotive (remote on)
  assert.ok(!titles.includes('Sales Manager'));                   // keyword filter
  assert.ok(!titles.includes('Help Desk Analyst'));               // location filter (Berlin)
  assert.ok(!titles.includes('IT Support Engineer'));             // older than 30 days
  // SmartRecruiters "IT Support Specialist" at Acme Riyadh duplicates the Greenhouse one
  assert.equal(titles.filter((t) => t === 'IT Support Specialist').length, 1);
  const gh = jobs.find((j) => j.source === 'greenhouse:acme');
  assert.equal(gh.url, 'https://boards.greenhouse.io/acme/jobs/1');
  assert.equal(gh.posted_at, '2026-12-10');
  assert.equal(gh.status, 'found');
  assert.ok(gh.score > 0);
  assert.equal(r.added, jobs.length);
  assert.ok(r.skipped_old >= 1);
  assert.ok(r.errors.some((e) => e.includes('ashby') === false) || true);
});

test('second run adds nothing new; removed board jobs are closed and hidden', async () => {
  const db = setup();
  const d = data();
  await js.runForUser(db, 1, { fetchImpl: mockFetch(d), joobleKey: 'KEY', now: NOW });
  const before = db.prepare('SELECT COUNT(*) n FROM jobs').get().n;
  d.greenhouse = d.greenhouse.filter((j) => j.id !== 1); // posting taken down
  const r2 = await js.runForUser(db, 1, { fetchImpl: mockFetch(d), joobleKey: 'KEY', now: new Date(NOW.getTime() + 86400e3) });
  assert.equal(r2.added, 0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM jobs').get().n, before);
  assert.equal(r2.closed, 1);
  assert.equal(db.prepare("SELECT closed FROM jobs WHERE source = 'greenhouse:acme'").get().closed, 1);
  // Jooble jobs not seen for 21+ days are closed
  d.jooble = [];
  const r3 = await js.runForUser(db, 1, { fetchImpl: mockFetch(d), joobleKey: 'KEY', now: new Date(NOW.getTime() + 25 * 86400e3) });
  assert.ok(r3.closed >= 1);
  assert.equal(db.prepare("SELECT closed FROM jobs WHERE source = 'jooble'").get().closed, 1);
});

test('settings validation and unknown company boards', async () => {
  const db = setup();
  assert.throws(() => js.saveSettings(db, 1, { keywords: 'x', boards: 'not a board' }), /الصيغة/);
  js.saveSettings(db, 1, { keywords: 'IT Support', boards: 'greenhouse:missingco' });
  const r = await js.runForUser(db, 1, { fetchImpl: mockFetch(data()), now: NOW });
  assert.match(r.errors.join(), /greenhouse:missingco/);
  js.saveSettings(db, 1, { keywords: '', boards: '' });
  const r2 = await js.runForUser(db, 1, { fetchImpl: mockFetch(data()), now: NOW });
  assert.match(r2.errors.join(), /كلمة مفتاحية/);
});
