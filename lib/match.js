'use strict';
// Keyword matching between a job description and the user's CV (Arabic + English).
//
// Keywords come from three places, strongest first:
//   1. a dictionary of real skills (e.g. "Active Directory", "الدعم الفني") found in the job text,
//   2. technical / proper terms the ad writes with capitals mid-sentence (e.g. "Jira", "CompTIA"),
//   3. only when the ad yields too few of those, the most frequent meaningful words.

// Arabic letters and diacritics only (not Arabic punctuation such as ، ؛ ؟)
const AR = '\\u0621-\\u065F\\u0670-\\u06D3';

// [English label, Arabic label, spellings in either language]. One entry per skill, so an Arabic ad
// matches an English CV (and the reverse); the label is shown in the ad's language.
const SKILLS = [
  ['IT Support', 'دعم تقنية المعلومات', ['it support', 'information technology support', 'دعم تقنية المعلومات']],
  ['Technical Support', 'الدعم الفني', ['technical support', 'tech support', 'الدعم الفني', 'دعم فني', 'الدعم التقني', 'دعم تقني']],
  ['Help Desk', 'مكتب المساعدة', ['help desk', 'helpdesk', 'help-desk', 'service desk', 'مكتب المساعدة']],
  ['Desktop Support', '', ['desktop support']],
  ['Troubleshooting', 'حل المشكلات التقنية', ['troubleshooting', 'troubleshoot', 'troubleshot', 'حل المشكلات التقنية', 'استكشاف الأعطال']],
  ['Active Directory', '', ['active directory']],
  ['Group Policy', '', ['group policy', 'gpo']],
  ['Microsoft 365', '', ['microsoft 365', 'office 365', 'm365', 'o365']],
  ['Microsoft Office', 'مايكروسوفت أوفيس', ['microsoft office', 'ms office', 'مايكروسوفت أوفيس', 'برامج الأوفيس', 'الأوفيس']],
  ['Excel', 'إكسل', ['excel', 'إكسل', 'اكسل']],
  ['PowerPoint', '', ['powerpoint', 'بوربوينت']],
  ['Microsoft Word', '', ['microsoft word', 'ms word']],
  ['Outlook', '', ['outlook']],
  ['Exchange', '', ['exchange server', 'microsoft exchange']],
  ['SharePoint', '', ['sharepoint']],
  ['Microsoft Teams', '', ['microsoft teams', 'ms teams']],
  ['Windows', 'ويندوز', ['windows', 'ويندوز']],
  ['Windows Server', '', ['windows server']],
  ['Linux', 'لينكس', ['linux', 'لينكس']],
  ['macOS', '', ['macos', 'mac os']],
  ['Networking', 'الشبكات', ['networking', 'network', 'networks', 'الشبكات', 'شبكات']],
  ['TCP/IP', '', ['tcp/ip']],
  ['DNS', '', ['dns']],
  ['DHCP', '', ['dhcp']],
  ['VPN', '', ['vpn']],
  ['LAN/WAN', '', ['lan', 'wan']],
  ['Firewall', 'جدار الحماية', ['firewall', 'firewalls', 'جدار الحماية', 'جدران الحماية']],
  ['Cybersecurity', 'الأمن السيبراني', ['cybersecurity', 'cyber security', 'الأمن السيبراني']],
  ['Information Security', 'أمن المعلومات', ['information security', 'infosec', 'أمن المعلومات']],
  ['ITIL', '', ['itil']],
  ['ITSM', '', ['itsm']],
  ['ServiceNow', '', ['servicenow']],
  ['Jira', '', ['jira']],
  ['Ivanti', '', ['ivanti']],
  ['SCCM', '', ['sccm']],
  ['Intune', '', ['intune']],
  ['Azure', '', ['azure']],
  ['AWS', '', ['aws', 'amazon web services']],
  ['Google Workspace', '', ['google workspace', 'g suite']],
  ['VMware', '', ['vmware']],
  ['Hardware', 'العتاد والأجهزة', ['hardware', 'العتاد']],
  ['Printers', 'الطابعات', ['printer', 'printers', 'الطابعات', 'طابعات']],
  ['VoIP', '', ['voip']],
  ['Backup', 'النسخ الاحتياطي', ['backup', 'backups', 'النسخ الاحتياطي']],
  ['Ticketing', 'نظام التذاكر', ['ticketing', 'tickets', 'ticket', 'التذاكر', 'البلاغات']],
  ['Maintenance', 'الصيانة', ['maintenance', 'الصيانة', 'صيانة']],
  ['CompTIA A+', '', ['comptia a+', 'comptia', 'a+ certification']],
  ['CCNA', '', ['ccna']],
  ['Oracle', 'أوراكل', ['oracle', 'أوراكل', 'اوراكل']],
  ['SAP', '', ['sap']],
  ['ERP', '', ['erp']],
  ['CRM', '', ['crm']],
  ['SQL', '', ['sql', 'mysql', 'sql server']],
  ['Databases', 'قواعد البيانات', ['database', 'databases', 'قواعد البيانات', 'قاعدة البيانات']],
  ['Power BI', '', ['power bi']],
  ['Tableau', '', ['tableau']],
  ['Programming', 'البرمجة', ['programming', 'البرمجة', 'برمجة']],
  ['Python', '', ['python', 'بايثون']],
  ['JavaScript', '', ['javascript']],
  ['HTML', '', ['html']],
  ['CSS', '', ['css']],
  ['React', '', ['react']],
  ['Node.js', '', ['node.js', 'nodejs']],
  ['Java', '', ['java']],
  ['C#', '', ['c#']],
  ['.NET', '', ['.net', 'asp.net']],
  ['PHP', '', ['php']],
  ['APIs', '', ['api', 'apis', 'rest api']],
  ['Git', '', ['git', 'github']],
  ['Docker', '', ['docker']],
  ['Kubernetes', '', ['kubernetes']],
  ['Web Development', 'تطوير المواقع', ['web development', 'web developer', 'تطوير المواقع', 'تطوير مواقع']],
  ['UI/UX', 'تصميم واجهات المستخدم', ['ui/ux', 'ux/ui', 'user experience', 'user interface', 'واجهات المستخدم', 'تجربة المستخدم']],
  ['Systems Analysis', 'تحليل النظم', ['systems analysis', 'system analysis', 'systems analyst', 'تحليل النظم', 'تحليل الأنظمة', 'محلل نظم']],
  ['Requirements Analysis', 'تحليل المتطلبات', ['requirements analysis', 'requirements gathering', 'business requirements', 'تحليل المتطلبات']],
  ['Data Analysis', 'تحليل البيانات', ['data analysis', 'data analytics', 'تحليل البيانات']],
  ['Project Management', 'إدارة المشاريع', ['project management', 'إدارة المشاريع']],
  ['Agile', '', ['agile']],
  ['Scrum', '', ['scrum']],
  ['Customer Service', 'خدمة العملاء', ['customer service', 'customer support', 'customer experience', 'خدمة العملاء']],
  ['Communication', 'التواصل', ['communication skills', 'communication', 'مهارات التواصل', 'التواصل', 'مهارات الاتصال']],
  ['Teamwork', 'العمل الجماعي', ['teamwork', 'team player', 'العمل الجماعي', 'العمل ضمن فريق']],
  ['Documentation', 'التوثيق', ['documentation', 'التوثيق']],
  ['Access Control', 'أنظمة التحكم في الدخول', ['access control', 'access management', 'التحكم في الدخول', 'بوابات الدخول']],
  ['Biometric Systems', 'أنظمة البصمة', ['biometric', 'biometrics', 'fingerprint', 'البصمة', 'بصمة']],
  ['User Account Management', 'إدارة حسابات المستخدمين', ['user accounts', 'account management', 'user management', 'account creation', 'حسابات المستخدمين', 'إدارة الحسابات']],
  ['Information Technology', 'تقنية المعلومات', ['information technology', 'تقنية المعلومات', 'تكنولوجيا المعلومات']],
  ['Computer Skills', 'الحاسب الآلي', ['computer skills', 'الحاسب الآلي', 'حاسب آلي', 'الحاسوب']],
  ['Accounting', 'المحاسبة', ['accounting', 'المحاسبة']],
  ['Human Resources', 'الموارد البشرية', ['human resources', 'الموارد البشرية']],
  ['Arabic', 'اللغة العربية', ['arabic', 'اللغة العربية']],
  ['English', 'اللغة الإنجليزية', ['english', 'اللغة الإنجليزية', 'الإنجليزية', 'اللغة الانجليزية', 'الانجليزية']],
];

// Capitalized words that are not skills (sentence words, places, job-title words).
const NOT_TERMS = new Set((
  'we our the you your this that these job role about responsibilities requirements qualifications preferred ' +
  'benefits saudi arabia ksa riyadh jeddah madinah medina dammam khobar makkah mecca uae dubai gcc middle east ' +
  'january february march april may june july august september october november december monday tuesday ' +
  'wednesday thursday friday saturday sunday bachelor bachelors degree diploma experience strong excellent ' +
  'ability knowledge must should will key location full time part apply company team join who what how why ' +
  'please minimum years plus proven good senior junior lead specialist technician analyst manager engineer ' +
  'officer coordinator assistant associate representative administrator executive director head support ' +
  'it information technology services service department ltd llc inc co group holding arabic english a an ' +
  'in on at for to of and or with as by is are be all any new main high level skills duties description ' +
  'summary overview position candidate candidates ideal required nice must-have equal opportunity employer ' +
  'i ii iii iv management administration development operations solutions system systems technologies ' +
  'technology software network networks security data digital cloud product products office microsoft ' +
  'google apple user users client clients customer customers project projects platform platforms tools ' +
  'remote onsite hybrid contract permanent salary benefits package vision mission'
).split(/\s+/));

const STOP = new Set((
  'the and for with you your our are will have has this that from into able work working team role job ' +
  'experience years year skills skill strong good excellent ability including within across about must ' +
  'should would can plus etc who what when where which their they them its not all any more other ' +
  'such well also using use new per day days time join company position candidate candidates looking ' +
  'responsibilities requirements qualifications preferred required responsible minimum least degree ' +
  'bachelor knowledge understanding environment opportunity apply applying business support help ' +
  'provide providing ensure ensuring manage managing assist assisting maintain maintaining perform ' +
  'related relevant various daily issues issue first line level high quality effective effectively ' +
  'في من على إلى الى عن مع أو او و ثم هذا هذه ذلك التي الذي الذين كان يكون تكون لدى لدينا لديه ' +
  'خبرة سنوات سنة مهارات مهارة القدرة قدرة العمل عمل فريق الوظيفة وظيفة المتقدم المرشح ممتازة جيدة ' +
  'يجيد اجاده اعداد مطلوب نبحث تبحث شركه الشركه المسؤوليات المتطلبات المؤهلات يفضل درجة بكالوريوس ' +
  'معرفة فهم بيئة فرصة كل بعض أكثر جميع اخصائي اخصائية مختص مسؤول موظف موظفة المدينة المنورة الرياض جدة ' +
  'الدمام مكة السعودية المملكة العربية للعمل اجادة اجاده'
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

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

// Whole-word pattern for a term; Arabic terms may carry a leading و/ب/ل/ف and an optional "ال".
function termPattern(term) {
  const t = normalize(term);
  if (new RegExp(`[${AR}]`).test(t)) {
    const core = t.replace(/^ال/, '');
    return new RegExp(`(?:^|[^${AR}])(?:[وبلفك])?(?:ال|ل)?${escapeRe(core)}(?=$|[^${AR}])`);
  }
  return new RegExp(`(?:^|[^a-z0-9+#])${escapeRe(t)}(?=$|[^a-z0-9+#])`);
}
const SKILL_PATTERNS = SKILLS.map(([en, ar, terms]) => ({ en, ar, terms, patterns: terms.map(termPattern) }));

// Skills found in a text, as entries ({ en, ar, terms }).
function skillEntries(text) {
  const n = normalize(text);
  return SKILL_PATTERNS.filter((s) => s.patterns.some((p) => p.test(n)));
}
const skillLabel = (entry, arabic) => (arabic ? entry.ar || entry.en : entry.en || entry.ar);
const skillsIn = (text) => skillEntries(text).map((e) => skillLabel(e, isArabic(text)));

// Terms written with a capital letter in the middle of a sentence, or acronyms (e.g. "Jira", "SAP", "CompTIA").
function capitalizedTerms(text, known) {
  const counts = new Map();
  const re = /[A-Za-z][A-Za-z0-9+#.]*[A-Za-z0-9+#]|[A-Z]/g;
  const src = String(text || '');
  let m;
  while ((m = re.exec(src))) {
    const w = m[0].replace(/\.$/, '');
    if (!/^[A-Z]/.test(w) || w.length < 2) continue;
    const before = src.slice(Math.max(0, m.index - 3), m.index);
    const sentenceStart = m.index === 0 || /(^|[.!?:;•\-–*\n])\s*$/.test(before) || /\n\s*$/.test(src.slice(Math.max(0, m.index - 6), m.index));
    const acronym = /^[A-Z0-9+#]{2,6}$/.test(w);
    if (sentenceStart && !acronym) continue;
    const lw = w.toLowerCase();
    if (NOT_TERMS.has(lw) || known.has(lw)) continue;
    counts.set(w, (counts.get(w) || 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([w]) => w);
}

function stem(w) {
  if (new RegExp(`[${AR}]`).test(w)) {
    let s = w.replace(AR_PREFIX, '');
    if (s.length < 3) s = w;
    if (s === w && /^[وفبل]/.test(w) && w.length >= 5) s = w.slice(1).replace(AR_PREFIX, '');
    return s.length >= 3 ? s : w;
  }
  return w.length > 4 ? w.replace(/(ing|ies|es|s)$/, '') : w;
}

function tokens(text, raw = false) {
  const t = raw ? String(text || '').toLowerCase().replace(/[ً-ٟـ]/g, '') : normalize(text);
  return t.match(new RegExp(`[a-z0-9+#./]{2,}|[${AR}]{3,}`, 'g')) || [];
}

function frequentWords(text, exclude, limit) {
  const counts = new Map();
  const display = new Map();
  for (const raw of tokens(text, true)) {
    const shown = raw.replace(/[./]+$/, '');
    const w = normalize(shown);
    if (w.length < 3 || STOP.has(w) || /^\d+$/.test(w) || exclude.has(w)) continue;
    const s = stem(w);
    if (STOP.has(s) || exclude.has(s)) continue;
    counts.set(s, (counts.get(s) || 0) + 1);
    if (!display.has(s)) display.set(s, shown);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)
    .slice(0, limit)
    .map(([s, c]) => ({ key: s, label: display.get(s), weight: Math.min(c, 3), kind: 'word' }));
}

function keywords(text, { exclude = '' } = {}) {
  const entries = skillEntries(text);
  const arabic = isArabic(text);
  const known = new Set(String(exclude).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
  for (const e of entries) {
    for (const t of [e.en, e.ar, ...e.terms].filter(Boolean)) {
      const lt = t.toLowerCase();
      known.add(lt); known.add(lt.replace(/[\s-]+/g, ''));
      for (const part of lt.split(/[\s-]+/)) known.add(part);
    }
  }
  const caps = capitalizedTerms(text, known);
  const out = [
    ...entries.map((e) => ({ label: skillLabel(e, arabic), entry: e, weight: 3, kind: 'skill' })),
    ...caps.map((label) => ({ label, weight: 2, kind: 'term', pattern: termPattern(label) })),
  ];
  if (out.length < 3) {
    const exclude = new Set([...known].map(normalize));
    out.push(...frequentWords(text, exclude, 12 - out.length));
  }
  return out;
}

function matchJob(description, cvText, { company = '' } = {}) {
  const kws = keywords(description, { exclude: company });
  if (!kws.length) return { score: 0, matched: [], missing: [] };
  const cvSkills = new Set(skillEntries(cvText));
  const cvNorm = normalize(cvText);
  const cvStems = new Set(tokens(cvText).map((t) => stem(t.replace(/[./]+$/, ''))));
  let total = 0, hit = 0;
  const matched = [], missing = [];
  for (const k of kws) {
    total += k.weight;
    const found = k.kind === 'skill' ? cvSkills.has(k.entry)
      : k.kind === 'term' ? k.pattern.test(cvNorm)
        : cvStems.has(k.key);
    if (found) { hit += k.weight; matched.push(k.label); } else missing.push(k.label);
  }
  return { score: Math.round((hit / total) * 100), matched: matched.slice(0, 20), missing: missing.slice(0, 15) };
}

const isArabic = (text) => (String(text).match(new RegExp(`[${AR}]`, 'g')) || []).length > String(text).length * 0.15;

module.exports = { matchJob, keywords, skillsIn, normalize, isArabic };
