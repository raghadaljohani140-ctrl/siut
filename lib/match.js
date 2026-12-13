'use strict';
// Keyword matching between a job description and the user's CV (Arabic + English).

const SKILL_PHRASES = [
  'project management', 'product management', 'data analysis', 'data science', 'machine learning',
  'customer service', 'business development', 'digital marketing', 'social media', 'content creation',
  'supply chain', 'human resources', 'financial analysis', 'quality assurance', 'software development',
  'web development', 'ui/ux', 'power bi', 'google analytics', 'node.js', 'react native', 'next.js',
  'sql server', 'microsoft office', 'ms office', 'public relations', 'account management', 'sales management',
  'إدارة المشاريع', 'خدمة العملاء', 'تحليل البيانات', 'التسويق الرقمي', 'الموارد البشرية', 'التواصل الاجتماعي',
  'إدارة المبيعات', 'تطوير الأعمال', 'العلاقات العامة', 'سلاسل الإمداد', 'المحاسبة المالية',
];

const STOP = new Set((
  'the and for with you your our are will have has this that from into able work working team role job ' +
  'experience years year skills skill strong good excellent ability including within across about must ' +
  'should would can plus etc who what when where which their they them its not all any more other ' +
  'such well also using use new per day days time join company position candidate candidates looking ' +
  'responsibilities requirements qualifications preferred required responsible minimum least degree ' +
  'bachelor knowledge understanding environment opportunity apply applying business support help ' +
  'في من على إلى الى عن مع أو او و ثم هذا هذه ذلك التي الذي الذين كان يكون تكون لدى لدينا لديه ' +
  'خبرة سنوات سنة مهارات مهارة القدرة قدرة العمل عمل فريق الوظيفة وظيفة المتقدم المرشح ممتازة جيدة ' +
  'يجيد اجاده اعداد مطلوب نبحث تبحث شركه الشركه المسؤوليات المتطلبات المؤهلات مطلوب يفضل درجة بكالوريوس معرفة فهم بيئة فرصة كل بعض أكثر جميع'
).split(/\s+/).map((w) => normalize(w)));

const AR_PREFIX = /^(وال|بال|كال|فال|لل|ال)/;

function normalize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[ً-ٟـ]/g, '') // tashkeel + tatweel
    .replace(/[إأآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي');
}

function stem(w) {
  if (/[؀-ۿ]/.test(w)) {
    let s = w.replace(AR_PREFIX, '');
    if (s.length < 3) s = w;
    if (s === w && /^[وفبل]/.test(w) && w.length >= 5) s = w.slice(1).replace(AR_PREFIX, '');
    return s.length >= 3 ? s : w;
  }
  return w.length > 4 ? w.replace(/(ing|ies|es|s)$/, '') : w;
}

function tokens(text, raw = false) {
  const t = raw ? String(text || '').toLowerCase().replace(/[\u064B-\u065F\u0640]/g, '') : normalize(text);
  return t.match(/[a-z0-9+#.\/]{2,}|[؀-ۿ]{3,}/g) || [];
}

function phrasesIn(text) {
  const n = normalize(text);
  return SKILL_PHRASES.filter((p) => n.includes(normalize(p)));
}

function keywords(text, limit = 25) {
  const counts = new Map();
  const display = new Map();
  const phrases = phrasesIn(text).map((p) => ({ key: normalize(p), label: p, weight: 3, phrase: true }));
  const inPhrase = new Set(phrases.flatMap((p) => p.key.split(/\s+/)));
  for (const raw of tokens(text, true)) {
    const shown = raw.replace(/[.\/]+$/, '');
    const w = normalize(shown);
    if (w.length < 3 && !/^(c#|c\+\+|ai|ui|ux|go|r)$/.test(w)) continue;
    if (STOP.has(w) || /^\d+$/.test(w) || inPhrase.has(w)) continue;
    const s = stem(w);
    if (STOP.has(s)) continue;
    counts.set(s, (counts.get(s) || 0) + 1);
    if (!display.has(s)) display.set(s, shown);
  }
  const single = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)
    .slice(0, limit)
    .map(([s, c]) => ({ key: s, label: display.get(s), weight: c }));
  return [...phrases, ...single];
}

function matchJob(description, cvText) {
  const kws = keywords(description);
  if (!kws.length) return { score: 0, matched: [], missing: [] };
  const cvNorm = normalize(cvText);
  const cvStems = new Set(tokens(cvText).map((t) => stem(t.replace(/[.\/]+$/, ''))));
  let total = 0, hit = 0;
  const matched = [], missing = [];
  for (const k of kws) {
    total += k.weight;
    const found = k.phrase ? cvNorm.includes(k.key) : cvStems.has(k.key);
    if (found) { hit += k.weight; matched.push(k.label); } else missing.push(k.label);
  }
  return { score: Math.round((hit / total) * 100), matched: matched.slice(0, 20), missing: missing.slice(0, 15) };
}

const isArabic = (text) => (String(text).match(/[؀-ۿ]/g) || []).length > String(text).length * 0.15;

module.exports = { matchJob, keywords, normalize, isArabic };
