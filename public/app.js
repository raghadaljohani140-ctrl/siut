'use strict';
(() => {
  const $ = (s, el = document) => el.querySelector(s);
  const app = $('#app');
  const STATUS = { found: 'مقترحة', saved: 'محفوظة', ready: 'جاهزة للتقديم', applied: 'تم التقديم', interview: 'مقابلة', offer: 'عرض وظيفي', rejected: 'مرفوضة' };
  const APPLIED = ['applied', 'interview', 'offer', 'rejected'];
  let me = null;

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // Dates: Gregorian calendar, Arabic month names, Western digits (same digits as the rest of the app).
  const DATE_FMT = new Intl.DateTimeFormat('ar-SA-u-ca-gregory-nu-latn', { day: 'numeric', month: 'long', year: 'numeric' });
  const DATETIME_FMT = new Intl.DateTimeFormat('ar-SA-u-ca-gregory-nu-latn', { day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' });
  function parseDay(s) {
    const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
  }
  function fmtDay(s) {
    const d = parseDay(s);
    if (!d) return '';
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const diff = Math.round((today - d) / 86400e3);
    if (diff === 0) return 'اليوم';
    if (diff === 1) return 'أمس';
    return DATE_FMT.format(d);
  }
  const fmtDateTime = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : DATETIME_FMT.format(d); };

  async function api(path, opts = {}) {
    const res = await fetch('/api' + path, {
      method: opts.method || 'GET',
      headers: opts.body ? { 'content-type': 'application/json' } : {},
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      credentials: 'same-origin',
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { const e = new Error(data.error || 'حدث خطأ، حاول مرة أخرى'); e.status = res.status; throw e; }
    return data;
  }

  function toast(msg) {
    const t = $('#toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('show'), 2400);
  }

  async function copy(text) {
    try { await navigator.clipboard.writeText(text); }
    catch { const ta = document.createElement('textarea'); ta.value = text; document.body.append(ta); ta.select(); document.execCommand('copy'); ta.remove(); }
    toast('تم النسخ ✓');
  }

  function busy(btn, on) { if (btn) { btn.disabled = on; if (on) { btn.dataset.t = btn.textContent; btn.textContent = '...'; } else if (btn.dataset.t) btn.textContent = btn.dataset.t; } }
  const scoreClass = (s) => (s >= 70 ? 'high' : s >= 40 ? 'mid' : '');
  const sourceLabel = (src) => (src === 'linkedin' ? 'LinkedIn' : String(src || ''));

  // English text (cover letters, answers, ads) must read left-to-right inside the Arabic page.
  function autoDir() {
    app.querySelectorAll('textarea, input:not([type=checkbox]):not([type=file]):not([type=number]):not([type=date])')
      .forEach((el) => { if (!el.hasAttribute('dir')) el.setAttribute('dir', 'auto'); });
  }

  function setNav() {
    $('#nav').classList.toggle('hidden', !me);
    const h = location.hash || '#/jobs';
    document.querySelectorAll('#nav a').forEach((a) => {
      const href = a.getAttribute('href');
      a.classList.toggle('active', href === h || (href === '#/jobs' && /^#\/jobs\/\d+$/.test(h)));
    });
  }

  function meta(j, { full = false } = {}) {
    const parts = [];
    if (j.company) parts.push(`<span class="wrap"><bdi>${esc(j.company)}</bdi></span>`);
    if (j.city) parts.push(`<span class="wrap">📍 <bdi>${esc(j.city)}</bdi></span>`);
    if (j.posted_at) parts.push(`<span>${j.source ? 'وصلت' : 'أُضيفت'} ${esc(fmtDay(j.posted_at))}</span>`);
    if (j.source && full) parts.push(`<span>المصدر: ${esc(sourceLabel(j.source))}</span>`);
    if (j.applied_at) parts.push(`<span>قُدّم ${esc(fmtDay(j.applied_at))}</span>`);
    if (j.follow_up_on) parts.push(`<span>متابعة ${esc(fmtDay(j.follow_up_on))}</span>`);
    return `<div class="meta">${parts.join('')}</div>`;
  }

  function scoreHtml(j) {
    return j.description
      ? `<div class="score ${scoreClass(j.score)}" title="نسبة التطابق مع سيرتك">${j.score}%</div>`
      : '<div class="score none" title="أضف وصف الوظيفة لحساب التطابق">—</div>';
  }

  // ---------- Views ----------
  function viewAuth(mode) {
    const reg = mode === 'register';
    app.innerHTML = `
      <div class="card auth">
        <h1>${reg ? 'إنشاء حساب' : 'تسجيل الدخول'}</h1>
        <p class="muted">سيوت يجمع لك وظائف لينكدإن، ويجهّز لكل وظيفة خطاب تقديم وإجابات أسئلة الفرز، وأنت تضغط «إرسال» بنفسك.</p>
        <form id="f">
          ${reg ? '<label for="name">الاسم</label><input id="name" required autocomplete="name">' : ''}
          <label for="email">البريد الإلكتروني</label><input id="email" type="email" required autocomplete="email" dir="ltr">
          <label for="password">كلمة المرور${reg ? ' (8 أحرف على الأقل)' : ''}</label><input id="password" type="password" required minlength="${reg ? 8 : 1}" autocomplete="${reg ? 'new-password' : 'current-password'}" dir="ltr">
          <div class="err" id="err"></div>
          <button class="btn block" type="submit">${reg ? 'إنشاء الحساب' : 'دخول'}</button>
        </form>
        <p class="muted mt">${reg ? 'لديك حساب؟ <a href="#/login">سجّل الدخول</a>' : 'ليس لديك حساب؟ <a href="#/register">أنشئ حساباً</a>'}</p>
      </div>`;
    $('#f').addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = e.submitter; busy(btn, true);
      try {
        const body = { email: $('#email').value, password: $('#password').value };
        if (reg) body.name = $('#name').value;
        const r = await api(reg ? '/register' : '/login', { method: 'POST', body });
        me = null; // route() reloads the user from /api/me
        if (!r.user) throw new Error('حدث خطأ');
        location.hash = reg ? '#/profile' : '#/jobs';
      } catch (err) { $('#err').textContent = err.message; }
      busy(btn, false);
    });
  }

  let filter = 'all';
  async function viewJobs() {
    const [jobs, stats] = await Promise.all([api('/jobs'), api('/stats')]);
    const list = filter === 'all' ? jobs : jobs.filter((j) => j.status === filter);
    const applied = APPLIED.reduce((n, k) => n + (stats[k] || 0), 0);
    app.innerHTML = `
      <div class="row spread"><h1>طلباتي</h1><a class="btn small" href="#/jobs/new">+ وظيفة جديدة</a></div>
      <div class="stats">
        <div class="stat"><b>${stats.found || 0}</b><span class="muted">مقترحة</span></div>
        <div class="stat"><b>${applied}</b><span class="muted">قدّمت عليها</span></div>
        <div class="stat"><b>${stats.interview || 0}</b><span class="muted">مقابلات</span></div>
        <div class="stat"><b>${stats.offer || 0}</b><span class="muted">عروض</span></div>
      </div>
      <div class="tabs" role="tablist">
        <button class="tab ${filter === 'all' ? 'on' : ''}" data-f="all">الكل (${jobs.length})</button>
        ${Object.entries(STATUS).map(([k, v]) => `<button class="tab ${filter === k ? 'on' : ''}" data-f="${k}">${v} (${stats[k] || 0})</button>`).join('')}
      </div>
      ${list.length ? list.map((j) => `
        <a class="card job" href="#/jobs/${j.id}">
          <div>
            <h3><bdi>${esc(j.title)}</bdi></h3>
            <div class="badges"><span class="badge ${j.status === 'found' ? 'found' : ''}">${STATUS[j.status]}</span>${j.closed ? '<span class="badge closed">مغلقة</span>' : ''}</div>
            ${meta(j)}
          </div>
          ${scoreHtml(j)}
        </a>`).join('') : (jobs.length ? '<div class="card empty"><p class="muted">لا توجد وظائف بهذه الحالة.</p></div>' : `
        <div class="card empty">
          <h2>لا توجد وظائف بعد</h2>
          <ol class="steps">
            <li>ارفع سيرتك الذاتية في <a href="#/profile">ملفي</a></li>
            <li>اربط تنبيهات لينكدإن من <a href="#/search">وظائف لينكدإن</a> لتصلك الوظائف تلقائياً، أو أضف وظيفة من <a href="#/jobs/new">وظيفة جديدة</a></li>
            <li>افتح الوظيفة واضغط «جهّز التقديم»، ثم قدّم بنفسك</li>
          </ol>
        </div>`)}`;
    app.querySelectorAll('.tab').forEach((b) => b.addEventListener('click', () => { filter = b.dataset.f; viewJobs(); }));
    const on = app.querySelector('.tab.on'); if (on) on.scrollIntoView({ block: 'nearest', inline: 'center' });
  }

  async function viewProfile() {
    const p = await api('/profile');
    const field = (id, label, opts = '') => `<div><label for="${id}">${label}</label><input id="${id}" value="${esc(p[id])}" ${opts}></div>`;
    app.innerHTML = `
      <h1>ملفي</h1>
      <form id="f">
        <div class="card">
          <h2>السيرة الذاتية</h2>
          <p class="muted">ارفع ملف سيرتك (PDF أو Word) ويُقرأ تلقائياً، أو الصق النص يدوياً. تقدر ترفع نسخة عربية ونسخة إنجليزية.</p>
          <label class="btn accent upload" for="cvfile">📄 رفع ملف السيرة الذاتية</label>
          <input id="cvfile" type="file" accept=".pdf,.docx,.txt,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain" class="hidden">
          <p class="muted" id="cvstatus"></p>
          <textarea id="cv_text" class="tall" dir="auto" placeholder="نص السيرة الذاتية">${esc(p.cv_text)}</textarea>
        </div>
        <div class="card">
          <h2>البيانات الأساسية</h2>
          <div class="grid2">
            ${field('full_name', 'الاسم الكامل')}
            ${field('headline', 'المسمى المهني', 'placeholder="مثال: IT Support Specialist"')}
            ${field('contact_email', 'البريد', 'type="email" dir="ltr"')}
            ${field('phone', 'الجوال', 'dir="ltr" inputmode="tel"')}
            ${field('linkedin_url', 'رابط لينكدإن', 'dir="ltr" placeholder="https://www.linkedin.com/in/..."')}
            ${field('city', 'المدينة')}
          </div>
        </div>
        <div class="card">
          <h2>إجابات جاهزة لأسئلة الفرز</h2>
          <p class="muted">تُستخدم للإجابة على الأسئلة المتكررة في نماذج التقديم.</p>
          <div class="grid2">
            ${field('years_experience', 'سنوات الخبرة', 'placeholder="مثال: 2 أو حديثة تخرج"')}
            ${field('expected_salary', 'الراتب المتوقع', 'placeholder="مثال: 8,000 ريال"')}
            ${field('notice_period', 'موعد الالتحاق', 'placeholder="مثال: فوراً"')}
            ${field('work_authorization', 'الجنسية / الإقامة', 'placeholder="مثال: سعودية"')}
          </div>
        </div>
        <button class="btn block" type="submit">حفظ</button>
        <div class="err" id="err"></div>
      </form>
      <div class="logout"><button class="btn secondary small" id="logout" type="button">تسجيل الخروج</button></div>`;
    $('#cvfile').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const status = $('#cvstatus');
      if (file.size > 5 * 1024 * 1024) { status.textContent = 'حجم الملف أكبر من 5 ميجابايت'; return; }
      status.textContent = 'جارٍ قراءة الملف...';
      try {
        const data = await new Promise((resolve, reject) => {
          const r = new FileReader();
          r.onload = () => resolve(String(r.result).split(',')[1] || '');
          r.onerror = () => reject(new Error('تعذّرت قراءة الملف'));
          r.readAsDataURL(file);
        });
        const { text } = await api('/cv/extract', { method: 'POST', body: { filename: file.name, data } });
        // Keep an Arabic and an English CV side by side; a new file in the same language replaces the old one.
        const ar = (t) => (t.match(/[؀-ۿ]/g) || []).length > t.length * 0.15;
        const old = $('#cv_text').value.trim();
        const parts = old ? old.split('\n\n=====\n\n') : [];
        const kept = parts.filter((part) => ar(part) !== ar(text));
        $('#cv_text').value = [...kept.slice(0, 1), text].join('\n\n=====\n\n');
        $('#f').requestSubmit();
        status.textContent = '✓ تمت قراءة «' + file.name + '» وحفظها. راجع النص بالأسفل وعدّل أي سطر إذا احتجت.';
      } catch (err) { status.textContent = err.message; }
      e.target.value = '';
    });
    $('#f').addEventListener('submit', async (e) => {
      e.preventDefault();
      const body = {};
      app.querySelectorAll('#f input:not([type=file]), #f textarea').forEach((el) => { body[el.id] = el.value; });
      busy(e.submitter, true);
      try { await api('/profile', { method: 'PUT', body }); toast('تم الحفظ ✓'); $('#err').textContent = ''; }
      catch (err) { $('#err').textContent = err.message; }
      busy(e.submitter, false);
    });
    $('#logout').addEventListener('click', async () => {
      await api('/logout', { method: 'POST', body: {} }).catch(() => {});
      me = null; location.hash = '#/login';
    });
  }

  function viewNewJob() {
    app.innerHTML = `
      <h1>إضافة وظيفة</h1>
      <p class="muted">لوظيفة وجدتها بنفسك. وظائف تنبيهات لينكدإن تُضاف تلقائياً.</p>
      <form id="f" class="card">
        <div class="grid2">
          <div><label for="title">المسمى الوظيفي *</label><input id="title" required></div>
          <div><label for="company">الشركة</label><input id="company"></div>
        </div>
        <label for="url">رابط الوظيفة</label>
        <input id="url" type="url" dir="ltr" placeholder="https://www.linkedin.com/jobs/view/...">
        <label for="description">وصف الوظيفة</label>
        <textarea id="description" class="tall" placeholder="انسخ وصف الوظيفة كاملاً من صفحة الإعلان والصقه هنا"></textarea>
        <label for="questions">أسئلة نموذج التقديم (اختياري — سؤال في كل سطر)</label>
        <textarea id="questions" placeholder="مثال: كم سنة خبرتك في الدعم الفني؟"></textarea>
        <div class="err" id="err"></div>
        <button class="btn block mt" type="submit">حفظ وحساب التطابق</button>
      </form>`;
    $('#f').addEventListener('submit', async (e) => {
      e.preventDefault();
      busy(e.submitter, true);
      try {
        const body = Object.fromEntries(['title', 'company', 'url', 'description', 'questions'].map((k) => [k, $('#' + k).value]));
        const j = await api('/jobs', { method: 'POST', body });
        location.hash = '#/jobs/' + j.id;
      } catch (err) { $('#err').textContent = err.message; busy(e.submitter, false); }
    });
  }

  async function viewJob(id) {
    const j = await api('/jobs/' + id);
    const prepared = Boolean(j.cover_letter);
    const isApplied = APPLIED.includes(j.status);
    app.innerHTML = `
      <div class="jobhead">
        <div>
          <h1><bdi>${esc(j.title)}</bdi></h1>
          ${meta(j, { full: true })}
        </div>
        ${scoreHtml(j)}
      </div>
      ${j.closed ? '<p class="notice">هذه الوظيفة قديمة وغالباً أُغلق التقديم عليها.</p>' : ''}
      <div class="actions">
        ${j.url ? `<a class="btn" href="${esc(j.url)}" target="_blank" rel="noopener noreferrer">${j.source === 'linkedin' || /linkedin\.com/.test(j.url) ? 'فتح في لينكدإن ↗' : 'فتح صفحة الوظيفة ↗'}</a>` : ''}
        <button class="btn accent" id="applied" ${isApplied ? 'disabled' : ''}>${isApplied ? 'تم التقديم ✓' : 'قدّمت عليها ✓'}</button>
      </div>

      <div class="card">
        <h2>التطابق مع سيرتك</h2>
        ${j.description ? `
          ${j.matched.length ? `<p class="muted">موجود في سيرتك:</p><div class="chips">${j.matched.map((k) => `<span class="chip" dir="auto">${esc(k)}</span>`).join('')}</div>` : ''}
          ${j.missing.length ? `<p class="muted mt">مطلوب في الوظيفة وغير موجود في سيرتك (أضف ما ينطبق عليك فعلاً):</p><div class="chips">${j.missing.map((k) => `<span class="chip miss" dir="auto">${esc(k)}</span>`).join('')}</div>` : ''}
          ${!j.matched.length && !j.missing.length ? '<p class="muted">لم أجد كلمات مفتاحية واضحة في الوصف.</p>' : ''}` : `
          <p class="muted">${j.source ? 'تنبيه لينكدإن لا يحتوي وصف الوظيفة.' : ''} افتح الوظيفة وانسخ وصفها والصقه هنا لحساب التطابق وكتابة خطاب أدق:</p>
          <textarea id="quickdesc" placeholder="الصق وصف الوظيفة هنا"></textarea>
          <button class="btn mt" id="saveQuick">احسب التطابق</button>`}
      </div>

      <div class="card">
        <div class="row spread">
          <h2 class="flat">تجهيز التقديم</h2>
          <button class="btn accent" id="gen">${prepared ? 'أعد التجهيز' : 'جهّز التقديم'}</button>
        </div>
        ${prepared ? `
          <label>ملخص مهني مخصص</label>
          <div class="copybox"><button class="btn secondary small" data-copy="summary">نسخ</button><textarea id="summary">${esc(j.summary)}</textarea></div>
          <label>خطاب التقديم</label>
          <div class="copybox"><button class="btn secondary small" data-copy="cover_letter">نسخ</button><textarea id="cover_letter" class="tall">${esc(j.cover_letter)}</textarea></div>
          ${j.answers.length ? `<label>إجابات أسئلة الفرز</label>${j.answers.map((a, i) => `
            <div class="qa"><div class="muted" dir="auto">${esc(a.question)}</div>
            <div class="copybox"><button class="btn secondary small" data-copy="ans${i}">نسخ</button><textarea id="ans${i}" data-q="${esc(a.question)}" placeholder="اكتب إجابتك">${esc(a.answer)}</textarea></div></div>`).join('')}` : ''}
          <button class="btn secondary small mt" id="saveText">حفظ التعديلات</button>` : '<p class="muted flat">يكتب لك ملخصاً مهنياً وخطاب تقديم مخصصاً لهذه الوظيفة، وإجابات لأسئلة النموذج إن أضفتها.</p>'}
      </div>

      <div class="card">
        <h2>الحالة والمتابعة</h2>
        <select id="status" aria-label="الحالة">${Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${j.status === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
        <div class="grid2">
          <div><label for="follow_up_on">تاريخ المتابعة</label><input id="follow_up_on" type="date" value="${esc(j.follow_up_on)}"></div>
          <div><label for="notes">ملاحظات</label><input id="notes" value="${esc(j.notes)}"></div>
        </div>
        <button class="btn secondary small mt" id="saveMeta">حفظ</button>
      </div>

      <details class="card"><summary>تعديل الوصف والأسئلة والرابط</summary>
        <label for="description">وصف الوظيفة</label><textarea id="description" class="tall">${esc(j.description)}</textarea>
        <label for="questions">أسئلة النموذج (سؤال في كل سطر)</label><textarea id="questions">${esc(j.questions)}</textarea>
        <label for="url">الرابط</label><input id="url" dir="ltr" value="${esc(j.url)}">
        <div class="row mt"><button class="btn secondary small" id="saveDesc">حفظ وإعادة حساب التطابق</button>
        <button class="btn danger small" id="del">حذف الوظيفة</button></div>
      </details>`;

    const patch = async (body, btn, msg = 'تم الحفظ ✓') => {
      busy(btn, true);
      try { await api('/jobs/' + id, { method: 'PATCH', body }); toast(msg); return true; }
      catch (err) { toast(err.message); return false; }
      finally { busy(btn, false); }
    };

    app.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', () => copy($('#' + b.dataset.copy).value)));
    $('#saveMeta').addEventListener('click', (e) => patch({ status: $('#status').value, follow_up_on: $('#follow_up_on').value, notes: $('#notes').value }, e.target).then((ok) => ok && viewJob(id)));
    $('#gen').addEventListener('click', async (e) => {
      busy(e.target, true);
      try { const r = await api(`/jobs/${id}/generate`, { method: 'POST', body: {} }); toast(r.source === 'ai' ? 'تم التجهيز بالذكاء الاصطناعي ✓' : 'تم التجهيز ✓'); await viewJob(id); autoDir(); }
      catch (err) { toast(err.message); busy(e.target, false); }
    });
    if ($('#saveText')) $('#saveText').addEventListener('click', (e) => patch({
      summary: $('#summary').value, cover_letter: $('#cover_letter').value,
      answers: [...app.querySelectorAll('textarea[data-q]')].map((t) => ({ question: t.dataset.q, answer: t.value })),
    }, e.target));
    if ($('#saveQuick')) $('#saveQuick').addEventListener('click', async (e) => {
      if (!$('#quickdesc').value.trim()) { toast('الصق وصف الوظيفة أولاً'); return; }
      if (await patch({ description: $('#quickdesc').value }, e.target, 'تم حساب التطابق ✓')) { await viewJob(id); autoDir(); }
    });
    $('#applied').addEventListener('click', async (e) => { if (await patch({ status: 'applied' }, e.target, 'تم تسجيل التقديم ✓')) { await viewJob(id); autoDir(); } });
    $('#saveDesc').addEventListener('click', async (e) => { if (await patch({ description: $('#description').value, questions: $('#questions').value, url: $('#url').value }, e.target)) { await viewJob(id); autoDir(); } });
    $('#del').addEventListener('click', async () => {
      if (!confirm('حذف هذه الوظيفة نهائياً؟')) return;
      await api('/jobs/' + id, { method: 'DELETE' }); toast('تم الحذف'); location.hash = '#/jobs';
    });
  }

  async function viewSearch() {
    const s = await api('/search/settings');
    const r = s.last_result;
    const connected = s.gmail_connected;
    app.innerHTML = `
      <h1>وظائف لينكدإن</h1>
      ${connected ? `
        <div class="okbox">✓ مربوط بـ <b dir="ltr">${esc(s.gmail_user)}</b> — سيوت يقرأ تنبيهات لينكدإن من هذا البريد تلقائياً مرة كل يوم، ويضيف الوظائف إلى «طلباتي» بحالة «مقترحة».</div>
        <div class="card" id="result">${r ? resultHtml(r) : '<p class="muted">لم يُشغَّل الجلب بعد.</p>'}
          <button class="btn accent block mt" id="runNow">اجلب الآن</button>
        </div>` : `
        <p class="muted">سيوت يقرأ إيميلات «تنبيهات الوظائف» التي يرسلها لينكدإن إلى بريدك، ويضيف كل وظيفة إلى «طلباتي» مع رابطها. سيوت لا يدخل موقع لينكدإن ولا يقدّم نيابة عنك.</p>`}
      <details class="card" ${connected ? '' : 'open'}><summary>طريقة الربط (مرة واحدة)</summary>
        <ol class="steps">
          <li>في لينكدإن: ابحث عن الوظيفة (مثل IT Support) واختر المدينة، ثم فعّل <b>«تنبيه الوظائف»</b> 🔔 ليُرسل إلى البريد يومياً.</li>
          <li>في حساب Google نفسه: فعّل التحقق بخطوتين، ثم أنشئ <b>كلمة مرور تطبيق</b> من <a href="https://myaccount.google.com/apppasswords" target="_blank" rel="noopener noreferrer">صفحة كلمات مرور التطبيقات</a>.</li>
          <li>اكتب عنوان Gmail وكلمة مرور التطبيق بالأسفل واضغط «حفظ».</li>
        </ol>
      </details>
      <form id="f">
        <div class="card">
          <h2>حساب Gmail</h2>
          <label for="gmail_user">البريد الذي تصله تنبيهات لينكدإن</label>
          <input id="gmail_user" type="email" dir="ltr" autocomplete="off" value="${esc(s.gmail_user)}" placeholder="name@gmail.com">
          <label for="gmail_pass">كلمة مرور التطبيق (16 حرفاً)</label>
          <input id="gmail_pass" type="password" dir="ltr" autocomplete="new-password" placeholder="${connected ? 'محفوظة — اتركها فارغة للإبقاء عليها' : 'الصق كلمة مرور التطبيق هنا'}">
          <p class="muted">تُحفظ مشفّرة، ويُستخدم الاتصال لقراءة تنبيهات لينكدإن فقط. تقدر تلغيها في أي وقت من حساب Google.</p>
          ${connected ? '<button class="btn danger small" type="button" id="disconnect">فصل Gmail وإيقاف الجلب</button>' : ''}
        </div>
        <details class="card"><summary>تصفية الوظائف (اختياري)</summary>
          <label for="keywords">الكلمات المفتاحية — كلمة في كل سطر</label>
          <textarea id="keywords" placeholder="IT Support&#10;Help Desk&#10;دعم فني">${esc(s.keywords)}</textarea>
          <p class="muted">تُضاف فقط الوظائف التي يحتوي مسماها على إحدى الكلمات. فارغة = كل وظائف التنبيهات.</p>
          <label for="locations">المدن</label>
          <input id="locations" value="${esc(s.locations)}" placeholder="Madinah, Riyadh, Saudi Arabia">
          <label for="max_age_days">إخفاء الوظيفة المقترحة بعد (يوم)</label>
          <input id="max_age_days" type="number" min="1" max="90" value="${esc(s.max_age_days)}">
          <p class="muted">التنبيهات لا تذكر متى تُغلق الوظيفة، فتختفي المقترحة بعد هذه المدة.</p>
        </details>
        <button class="btn block" type="submit">${connected ? 'حفظ' : 'حفظ وربط Gmail'}</button>
        <div class="err" id="err"></div>
      </form>`;

    const body = () => ({
      keywords: $('#keywords').value, locations: $('#locations').value, max_age_days: $('#max_age_days').value,
      gmail_user: $('#gmail_user').value, gmail_pass: $('#gmail_pass').value,
    });
    const run = async (btn) => {
      busy(btn, true);
      const box = $('#result');
      if (box) box.insertAdjacentHTML('afterbegin', '<p class="muted" id="running">جارٍ قراءة تنبيهات لينكدإن من بريدك...</p>');
      try {
        const res = await api('/search/run', { method: 'POST', body: {} });
        toast(res.added ? `أُضيفت ${res.added} وظيفة ✓` : (res.errors.length ? 'راجع الرسالة' : 'لا توجد وظائف جديدة'));
      } catch (err) { toast(err.message); }
      busy(btn, false);
      await viewSearch(); autoDir();
    };
    $('#f').addEventListener('submit', async (e) => {
      e.preventDefault(); busy(e.submitter, true); $('#err').textContent = '';
      const newPass = Boolean($('#gmail_pass').value.trim());
      try {
        const saved = await api('/search/settings', { method: 'PUT', body: body() });
        busy(e.submitter, false);
        if (saved.gmail_connected && newPass) { await viewSearch(); autoDir(); return run($('#runNow')); }
        toast('تم الحفظ ✓'); await viewSearch(); autoDir();
      } catch (err) { $('#err').textContent = err.message; busy(e.submitter, false); }
    });
    if ($('#runNow')) $('#runNow').addEventListener('click', (e) => run(e.target));
    if ($('#disconnect')) $('#disconnect').addEventListener('click', async () => {
      if (!confirm('فصل Gmail؟ سيتوقف جلب وظائف لينكدإن.')) return;
      await api('/search/settings', { method: 'PUT', body: { ...body(), gmail_pass: '', disconnect: true } });
      toast('تم فصل Gmail'); await viewSearch(); autoDir();
    });
  }

  function resultHtml(r) {
    let hint = '';
    if (r.errors.length) hint = `<p class="err">${r.errors.map(esc).join('<br>')}</p>`;
    else if (!r.emails && r.linkedin_emails === undefined) hint = '<p class="muted">لا توجد إيميلات تنبيهات من لينكدإن في البريد حتى الآن.</p>';
    else if (!r.emails && !r.linkedin_emails) hint = '<p class="notice">لم يصل <b>أي إيميل</b> من لينكدإن إلى هذا البريد خلال الأيام الماضية. تأكد أن البريد الأساسي في حساب لينكدإن هو نفس هذا البريد، وأن إيميلات «تنبيهات الوظائف» مفعّلة في إعدادات الإشعارات.</p>';
    else if (!r.emails) hint = `<p class="notice">وصل ${r.linkedin_emails} إيميل من لينكدإن، لكن <b>ولا واحد منها تنبيه وظائف</b>. تأكد أن تنبيه الوظائف مفعّل وأن طريقة الإشعار تشمل «البريد الإلكتروني».</p>`;
    if (r.in_spam) hint += `<p class="notice">${r.in_spam} من التنبيهات كانت في مجلد <b>الرسائل غير المرغوب فيها</b>. سيوت قرأها، لكن افتح واحداً منها في Gmail واضغط «ليست رسالة غير مرغوب فيها» حتى تصل للوارد.</p>`;
    return `<div class="row spread"><h2 class="flat">آخر جلب</h2><span class="muted">${esc(fmtDateTime(r.at))}</span></div>
      <div class="minis">
        <div class="mini"><b>${r.added}</b><span>وظائف جديدة</span></div>
        <div class="mini"><b>${r.emails}</b><span>إيميلات تنبيهات</span></div>
        <div class="mini"><b>${r.refreshed}</b><span>مضافة سابقاً</span></div>
      </div>
      ${r.filtered ? `<p class="muted">استُبعدت ${r.filtered} وظيفة بسبب التصفية.</p>` : ''}
      ${hint}
      ${r.added ? '<a class="btn small" href="#/jobs">عرض الوظائف المقترحة</a>' : ''}`;
  }

  // ---------- Router ----------
  let renderId = 0;
  let lastHash = null;
  async function route() {
    const id = ++renderId;
    const h = location.hash || '#/jobs';
    const isAuth = ['#/login', '#/register'].includes(h);
    if (!me && !isAuth) {
      try { const r = await api('/me'); me = r.user; }
      catch { me = null; location.replace('#/login'); return; }
    }
    if (id !== renderId) return;
    if (me && isAuth) { location.replace('#/jobs'); return; }
    setNav();
    if (h !== lastHash) { window.scrollTo(0, 0); lastHash = h; }
    try {
      if (h === '#/login') viewAuth('login');
      else if (h === '#/register') viewAuth('register');
      else if (h === '#/profile') await viewProfile();
      else if (h === '#/jobs/new') viewNewJob();
      else if (h === '#/search') await viewSearch();
      else if (/^#\/jobs\/\d+$/.test(h)) await viewJob(h.split('/')[2]);
      else await viewJobs();
      if (id === renderId) autoDir();
    } catch (err) {
      if (id !== renderId) return;
      if (err.status === 401) { me = null; location.replace('#/login'); return; }
      app.innerHTML = `<div class="card empty"><h2>تعذّر التحميل</h2><p class="muted">${esc(err.message)}</p><a class="btn" href="#/jobs">رجوع</a></div>`;
    }
  }

  window.addEventListener('hashchange', route);
  route();
})();
