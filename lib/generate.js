'use strict';
// Builds a tailored summary, cover letter and screening answers.
// Uses the Anthropic API when ANTHROPIC_API_KEY is set; otherwise falls back to templates.

const { isArabic, normalize } = require('./match');

function splitQuestions(text) {
  return String(text || '')
    .split(/\n+/)
    .map((q) => q.replace(/^\s*(\d+[.)-]|[-*•])\s*/, '').trim())
    .filter((q) => q.length > 2)
    .slice(0, 30);
}

function ruleAnswer(q, p) {
  const n = normalize(q);
  const has = (...words) => words.some((w) => n.includes(normalize(w)));
  if (has('how many years', 'years of experience', 'سنوات', 'عدد سنوات')) return p.years_experience || '';
  if (has('salary', 'compensation', 'راتب', 'الراتب')) return p.expected_salary || '';
  if (has('notice', 'start date', 'join', 'فتره الاشعار', 'الالتحاق', 'متي يمكنك')) return p.notice_period || '';
  if (has('authorized', 'authorization', 'visa', 'sponsorship', 'iqama', 'اقامه', 'تاشيره', 'نقل كفاله', 'تصريح')) return p.work_authorization || '';
  if (has('phone', 'mobile', 'جوال', 'هاتف')) return p.phone || '';
  if (has('email', 'البريد')) return p.contact_email || '';
  if (has('linkedin')) return p.linkedin_url || '';
  if (has('city', 'located', 'location', 'relocate', 'مدينه', 'تقيم', 'الانتقال')) return p.city || '';
  return '';
}

function templateContent(job, profile, match) {
  const ar = isArabic(job.description || job.title);
  const name = profile.full_name || '';
  const strengths = match.matched.slice(0, 5);
  const company = job.company || (ar ? 'شركتكم' : 'your company');
  let summary, cover;
  if (ar) {
    summary = `${profile.headline || 'محترف'}${profile.years_experience ? ` بخبرة ${profile.years_experience}` : ''}` +
      (strengths.length ? `، متمكن في ${strengths.join('، ')}` : '') +
      `، أبحث عن فرصة ${job.title} للمساهمة في نجاح ${company}.`;
    cover = `السادة ${company} المحترمين،\n\nأتقدم بطلبي لوظيفة «${job.title}». ` +
      (strengths.length ? `تتوافق خبرتي مع متطلبات الوظيفة، خصوصاً في ${strengths.join('، ')}. ` : '') +
      `${profile.years_experience ? `ولدي خبرة ${profile.years_experience} ` : ''}أحرص خلالها على تقديم نتائج ملموسة والعمل بروح الفريق.\n\n` +
      `أتطلع لفرصة مناقشة كيف يمكنني الإضافة لفريقكم.\n\nمع خالص التحية،\n${name}`;
  } else {
    summary = `${profile.headline || 'Professional'}${profile.years_experience ? ` with ${profile.years_experience} of experience` : ''}` +
      (strengths.length ? `, skilled in ${strengths.join(', ')}` : '') +
      `, seeking a ${job.title} role to contribute to ${company}.`;
    cover = `Dear Hiring Team at ${company},\n\nI am applying for the ${job.title} position. ` +
      (strengths.length ? `My background aligns closely with your needs, particularly in ${strengths.join(', ')}. ` : '') +
      `${profile.years_experience ? `Over ${profile.years_experience} I have ` : 'I have '}focused on delivering measurable results and working well with cross-functional teams.\n\n` +
      `I would welcome the chance to discuss how I can contribute to your team.\n\nBest regards,\n${name}`;
  }
  const answers = splitQuestions(job.questions).map((q) => ({ question: q, answer: ruleAnswer(q, profile) }));
  return { summary, cover_letter: cover, answers, source: 'template' };
}

async function aiContent(job, profile, match, { apiKey, model, fetchImpl = fetch }) {
  const questions = splitQuestions(job.questions);
  const prompt = `You help a job seeker prepare a manual application. Never invent experience, employers, degrees or numbers that are not in the CV or profile.
Write in the same language as the job description (Arabic or English).

PROFILE:
${JSON.stringify({
    name: profile.full_name, headline: profile.headline, city: profile.city, years_experience: profile.years_experience,
    expected_salary: profile.expected_salary, notice_period: profile.notice_period, work_authorization: profile.work_authorization,
  })}

CV:
${String(profile.cv_text).slice(0, 12000)}

JOB: ${job.title} at ${job.company || '(unknown)'}
${String(job.description).slice(0, 10000)}

Keywords already in CV: ${match.matched.join(', ')}
Keywords missing from CV: ${match.missing.join(', ')}

SCREENING QUESTIONS:
${questions.map((q, i) => `${i + 1}. ${q}`).join('\n') || '(none)'}

Return ONLY a JSON object: {"summary": "3-sentence tailored professional summary", "cover_letter": "under 220 words, signed with the candidate name", "answers": [{"question": "...", "answer": "short answer grounded in the profile; empty string if unknown"}]} with one answer per screening question in the same order.`;

  const res = await fetchImpl('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model, max_tokens: 2000, messages: [{ role: 'user', content: prompt }] }),
    signal: AbortSignal.timeout(60000),
  });
  if (!res.ok) throw new Error(`AI request failed: ${res.status}`);
  const data = await res.json();
  const text = (data.content || []).map((c) => c.text || '').join('');
  const json = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
  return {
    summary: String(json.summary || ''),
    cover_letter: String(json.cover_letter || ''),
    answers: Array.isArray(json.answers) ? json.answers.map((a) => ({ question: String(a.question || ''), answer: String(a.answer || '') })) : [],
    source: 'ai',
  };
}

async function generate(job, profile, match, opts = {}) {
  if (opts.apiKey) {
    try { return await aiContent(job, profile, match, opts); }
    catch (err) { console.error('[ai]', err.message); }
  }
  return templateContent(job, profile, match);
}

module.exports = { generate, templateContent, splitQuestions, ruleAnswer };
