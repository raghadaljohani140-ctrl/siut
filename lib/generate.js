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

const SOFT = new Set(['Arabic', 'English', 'Communication', 'Teamwork', 'Documentation', 'اللغة العربية', 'اللغة الإنجليزية', 'التواصل', 'العمل الجماعي', 'التوثيق']);

function yearsPhrase(v, ar) {
  const n = parseInt(v, 10);
  const plus = v.endsWith('+') ? '+' : '';
  if (!ar) return `${n}${plus} ${n === 1 && !plus ? 'year' : 'years'}`;
  if (n === 1 && !plus) return 'سنة واحدة';
  if (n === 2 && !plus) return 'سنتين';
  return `${n}${plus} ${n >= 3 && n <= 10 ? 'سنوات' : 'سنة'}`;
}

function listJoin(items, ar) {
  if (items.length <= 1) return items.join('');
  return ar ? `${items.slice(0, -1).join('، ')} و${items[items.length - 1]}` : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

function templateContent(job, profile, match) {
  const ar = isArabic(job.description || job.title);
  const sameLang = (v) => Boolean(v) && isArabic(v) === ar;
  const name = String(profile.full_name || '').trim();
  const title = String(job.title || '').trim();
  const company = String(job.company || '').trim();
  // Years only when it is a real number of years, in the letter's language (no "Over حديثة تخرج").
  const yearsRaw = String(profile.years_experience || '').trim();
  const years = /\d/.test(yearsRaw) && (sameLang(yearsRaw) || /^\d+\+?$/.test(yearsRaw))
    ? (/^\d+\+?$/.test(yearsRaw) ? yearsPhrase(yearsRaw, ar) : yearsRaw) : '';
  const headline = sameLang(profile.headline) ? String(profile.headline).trim() : '';
  const strengths = match.matched.filter((k) => !SOFT.has(k) && (ar || !isArabic(k))).slice(0, 4);
  const list = listJoin(strengths, ar);
  let summary, cover;
  if (ar) {
    summary = (headline ? `${headline}. ` : '') +
      (years || list ? `لدي ${years ? `خبرة ${years}` : ''}${years && list ? ' و' : ''}${list ? `معرفة عملية في ${list}` : ''}، ` : '') +
      `وأتطلع للانضمام إلى ${company || 'فريقكم'} في وظيفة «${title}».`;
    cover = `السادة فريق التوظيف${company ? ` في ${company}` : ''} المحترمين،\n\n` +
      `أتقدم بطلبي لوظيفة «${title}». ` +
      (list ? `تتوافق خبرتي مع المتطلبات الأساسية للوظيفة، خاصة في ${list}.` : 'أرى أن خلفيتي تتناسب مع متطلبات الوظيفة.') + '\n\n' +
      `${years ? `خلال ${years} من العمل ` : ''}حرصت على حل المشكلات بدقة وتوثيق العمل ودعم الزملاء، وأثق بقدرتي على الإضافة لفريقكم من اليوم الأول.\n\n` +
      'شكراً لوقتكم، ويسعدني ترتيب مقابلة لمناقشة كيف يمكنني المساهمة.\n\nمع خالص التحية،' + (name ? `\n${name}` : '');
  } else {
    summary = `${headline || 'Motivated professional'}${years ? ` with ${years} of experience` : ''}` +
      (list ? `, skilled in ${list}` : '') +
      `. Looking to bring this experience to the ${title} role${company ? ` at ${company}` : ''}.`;
    cover = `Dear Hiring Team${company ? ` at ${company}` : ''},\n\n` +
      `I am writing to apply for the ${title} position. ` +
      (list ? `My hands-on experience with ${list} matches the core requirements of this role.` : 'I believe my background is a strong fit for this role.') + '\n\n' +
      `${years ? `Over ${years}, I have` : 'I have'} learned to solve problems carefully, document my work and support the people around me. I am confident I can contribute from day one and keep growing with your team.\n\n` +
      'Thank you for your consideration. I would welcome the chance to discuss how I can help.\n\nBest regards,' + (name ? `\n${name}` : '');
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
