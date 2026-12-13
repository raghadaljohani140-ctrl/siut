'use strict';
// Job sources that publish openings through official, public APIs meant for re-use.
// LinkedIn is intentionally NOT a source: its User Agreement forbids scraping and automated access.
//
// Every fetcher returns normalized jobs:
//   { source, external_id, title, company, city, posted_at (YYYY-MM-DD or ''), url, description }

const UA = 'SIUT job assistant (+https://siut.duckdns.org)';

function decodeEntities(s) {
  return String(s || '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ').replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&amp;/g, '&');
}

function htmlToText(html) {
  return decodeEntities(decodeEntities(String(html || ''))
    .replace(/<(br|\/p|\/li|\/h\d|\/div)[^>]*>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, ''))
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n\s*\n+/g, '\n\n')
    .trim()
    .slice(0, 20000);
}

function isoDate(v) {
  if (v === undefined || v === null || v === '') return '';
  const d = typeof v === 'number' ? new Date(v) : new Date(String(v));
  return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
}

async function getJson(fetchImpl, url, opts = {}) {
  const res = await fetchImpl(url, {
    ...opts,
    headers: { 'user-agent': UA, accept: 'application/json', ...(opts.headers || {}) },
    signal: AbortSignal.timeout(20000),
  });
  if (res.status === 404) { const e = new Error('not found'); e.status = 404; throw e; }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

// ---------- Company career boards (complete list of current openings for one company) ----------

async function greenhouse(board, f) {
  const data = await getJson(f, `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(board)}/jobs?content=true`);
  return (data.jobs || []).map((j) => ({
    source: `greenhouse:${board}`, external_id: String(j.id), title: j.title || '',
    company: j.company_name || board, city: j.location?.name || '',
    posted_at: isoDate(j.first_published || j.updated_at), url: j.absolute_url || '', description: htmlToText(j.content),
  }));
}

async function lever(company, f) {
  const data = await getJson(f, `https://api.lever.co/v0/postings/${encodeURIComponent(company)}?mode=json`);
  return (Array.isArray(data) ? data : []).map((j) => ({
    source: `lever:${company}`, external_id: String(j.id), title: j.text || '',
    company, city: j.categories?.location || (j.categories?.allLocations || []).join(', ') || '',
    posted_at: isoDate(j.createdAt), url: j.applyUrl || j.hostedUrl || '',
    description: (j.descriptionPlain || htmlToText(j.description)) + '\n' + (j.lists || []).map((l) => `${l.text}\n${htmlToText(l.content)}`).join('\n'),
  }));
}

async function workable(account, f) {
  const data = await getJson(f, `https://apply.workable.com/api/v1/widget/accounts/${encodeURIComponent(account)}?details=true`);
  return (data.jobs || []).map((j) => ({
    source: `workable:${account}`, external_id: String(j.shortcode || j.id || j.url), title: j.title || '',
    company: data.name || account, city: [j.city, j.state, j.country].filter(Boolean).join(', ') || (j.telecommuting ? 'Remote' : ''),
    posted_at: isoDate(j.published_on || j.created_at), url: j.application_url || j.url || j.shortlink || '',
    description: htmlToText(j.description),
  }));
}

async function smartrecruiters(companyId, f) {
  const data = await getJson(f, `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(companyId)}/postings?limit=100`);
  return (data.content || []).map((j) => ({
    source: `smartrecruiters:${companyId}`, external_id: String(j.id), title: j.name || '',
    company: j.company?.name || companyId,
    city: [j.location?.city, j.location?.country?.toUpperCase?.()].filter(Boolean).join(', ') || (j.location?.remote ? 'Remote' : ''),
    posted_at: isoDate(j.releasedDate), url: `https://jobs.smartrecruiters.com/${encodeURIComponent(companyId)}/${j.id}`,
    description: [j.function?.label, j.experienceLevel?.label, j.typeOfEmployment?.label].filter(Boolean).join(' · '),
  }));
}

async function ashby(org, f) {
  const data = await getJson(f, `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(org)}`);
  return (data.jobs || []).filter((j) => j.isListed !== false).map((j) => ({
    source: `ashby:${org}`, external_id: String(j.id), title: j.title || '',
    company: org, city: j.location || (j.isRemote ? 'Remote' : ''),
    posted_at: isoDate(j.publishedAt), url: j.applyUrl || j.jobUrl || '',
    description: j.descriptionPlain || htmlToText(j.descriptionHtml),
  }));
}

const BOARDS = { greenhouse, lever, workable, smartrecruiters, ashby };

// ---------- Search sources (query by keyword) ----------

async function jooble(keyword, location, f, { apiKey, host = 'jooble.org' }) {
  const data = await getJson(f, `https://${host}/api/${encodeURIComponent(apiKey)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ keywords: keyword, location: location || '', page: 1 }),
  });
  return (data.jobs || []).map((j) => ({
    source: 'jooble', external_id: String(j.id || j.link), title: htmlToText(j.title),
    company: j.company || '', city: j.location || '', posted_at: isoDate(j.updated),
    url: j.link || '', description: htmlToText(j.snippet) + (j.source ? `\n(المصدر الأصلي: ${j.source})` : ''),
  }));
}

async function remotive(keyword, f) {
  const data = await getJson(f, `https://remotive.com/api/remote-jobs?search=${encodeURIComponent(keyword)}&limit=50`);
  return (data.jobs || []).map((j) => ({
    source: 'remotive', external_id: String(j.id), title: j.title || '',
    company: j.company_name || '', city: `Remote — ${j.candidate_required_location || 'Worldwide'}`,
    posted_at: isoDate(j.publication_date), url: j.url || '', description: htmlToText(j.description),
  }));
}

module.exports = { BOARDS, jooble, remotive, htmlToText, isoDate };
