'use strict';
(() => {
  const $ = (s, el = document) => el.querySelector(s);
  const app = $('#app');
  const STATUS = { found: 'مقترحة', saved: 'محفوظة', ready: 'جاهزة للتقديم', applied: 'تم التقديم', interview: 'مقابلة', offer: 'عرض وظيفي', rejected: 'مرفوضة' };
  let me = null;

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  async function api(path, opts = {}) {
    const res = await fetch('/api' + path, {
      method: opts.method || 'GET',
      headers: opts.body ? { 'content-type': 'application/json' } : {},
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      credentials: 'same-origin',
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { const e = new Error(data.error || 'حدث خطأ'); e.status = res.status; throw e; }
    return data;
  }

  function toast(msg) {
    const t = $('#toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('show'), 2200);
  }

  async function copy(text) {
    try { await navigator.clipboard.writeText(text); }
    catch { const ta = document.createElement('textarea'); ta.value = text; document.body.append(ta); ta.select(); document.execCommand('copy'); ta.remove(); }
    toast('تم النسخ ✓');
  }

  function busy(btn, on) { if (btn) { btn.disabled = on; if (on) { btn.dataset.t = btn.textContent; btn.textContent = '...'; } else if (btn.dataset.t) btn.textContent = btn.dataset.t; } }
  const scoreClass = (s) => (s >= 70 ? 'high' : s >= 40 ? 'mid' : '');

  function setNav() {
    $('#nav').classList.toggle('hidden', !me);
    document.querySelectorAll('#nav a').forEach((a) => a.classList.toggle('active', a.getAttribute('href') === location.hash));
  }

  // ---------- Views ----------
  function viewAuth(mode) {
    const reg = mode === 'register';
    app.innerHTML = `
      <div class="card auth">
        <h1>${reg ? 'إنشاء حساب' : 'تسجيل الدخول'}</h1>
        <p class="muted">سيوت يجهّز لك سيرة مخصصة وخطاب تقديم وإجابات أسئلة الفرز لكل وظيفة، وأنت تضغط «إرسال» بنفسك.</p>
        <form id="f">
          ${reg ? '<label for="name">الاسم</label><input id="name" required autocomplete="name">' : ''}
          <label for="email">البريد الإلكتروني</label><input id="email" type="email" required autocomplete="email" dir="ltr">
          <label for="password">كلمة المرور</label><input id="password" type="password" required minlength="${reg ? 8 : 1}" autocomplete="${reg ? 'new-password' : 'current-password'}" dir="ltr">
          <div class="err" id="err"></div>
          <button class="btn mt" type="submit">${reg ? 'إنشاء الحساب' : 'دخول'}</button>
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
        me = null; // route() reloads the user and AI status from /api/me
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
    app.innerHTML = `
      <div class="row spread"><h1>طلباتي</h1><a class="btn" href="#/jobs/new">+ وظيفة جديدة</a></div>
      <div class="stats">
        <div class="stat"><b>${jobs.length}</b><span class="muted">كل الوظائف</span></div>
        <div class="stat"><b>${stats.applied + stats.interview + stats.offer + stats.rejected}</b><span class="muted">قدّمت عليها</span></div>
        <div class="stat"><b>${stats.interview}</b><span class="muted">مقابلات</span></div>
        <div class="stat"><b>${stats.offer}</b><span class="muted">عروض</span></div>
      </div>
      <div class="tabs">
        <button class="tab ${filter === 'all' ? 'on' : ''}" data-f="all">الكل</button>
        ${Object.entries(STATUS).map(([k, v]) => `<button class="tab ${filter === k ? 'on' : ''}" data-f="${k}">${v} (${stats[k] || 0})</button>`).join('')}
      </div>
      ${list.length ? list.map((j) => `
        <a class="card job" href="#/jobs/${j.id}">
          <div>
            <h3>${esc(j.title)}<span class="badge">${STATUS[j.status]}</span></h3>
            <div class="muted">${esc(j.company || '—')}${j.city ? ` · ${esc(j.city)}` : ''}${j.posted_at ? ` · نُشرت ${esc(j.posted_at)}` : ''}${j.source ? ` · ${esc(sourceLabel(j.source))}` : ''}${j.closed ? ' · <b>مغلقة</b>' : ''}${j.follow_up_on ? ` · متابعة: ${esc(j.follow_up_on)}` : ''}${j.applied_at ? ` · قُدّم في ${esc(j.applied_at)}` : ''}</div>
          </div>
          <div class="score ${scoreClass(j.score)}" title="نسبة التطابق">${j.score}%</div>
        </a>`).join('') : `
        <div class="card empty">
          <h2>لا توجد وظائف بعد</h2>
          <ol class="steps">
            <li>أضف نص سيرتك الذاتية في <a href="#/profile">ملفي</a></li>
            <li>انسخ وصف الوظيفة من لينكدإن وألصقه في <a href="#/jobs/new">وظيفة جديدة</a></li>
            <li>اضغط «جهّز التقديم» ثم انسخ المحتوى وقدّم بنفسك</li>
          </ol>
        </div>`}`;
    app.querySelectorAll('.tab').forEach((b) => b.addEventListener('click', () => { filter = b.dataset.f; viewJobs(); }));
  }

  async function viewProfile() {
    const p = await api('/profile');
    const field = (id, label, opts = '') => `<div><label for="${id}">${label}</label><input id="${id}" value="${esc(p[id])}" ${opts}></div>`;
    app.innerHTML = `
      <h1>ملفي</h1>
      <form id="f">
        <div class="card">
          <h2>البيانات الأساسية</h2>
          <div class="grid2">
            ${field('full_name', 'الاسم الكامل')}
            ${field('headline', 'المسمى المهني', 'placeholder="مثال: محاسب أول"')}
            ${field('contact_email', 'البريد', 'type="email" dir="ltr"')}
            ${field('phone', 'الجوال', 'dir="ltr"')}
            ${field('linkedin_url', 'رابط لينكدإن', 'dir="ltr" placeholder="https://www.linkedin.com/in/..."')}
            ${field('city', 'المدينة')}
          </div>
        </div>
        <div class="card">
          <h2>إجابات جاهزة لأسئلة الفرز</h2>
          <p class="muted">تُستخدم تلقائياً للإجابة على الأسئلة المتكررة في نماذج التقديم.</p>
          <div class="grid2">
            ${field('years_experience', 'سنوات الخبرة', 'placeholder="مثال: 5 سنوات"')}
            ${field('expected_salary', 'الراتب المتوقع', 'placeholder="مثال: 12,000 ريال"')}
            ${field('notice_period', 'فترة الإشعار / موعد الالتحاق', 'placeholder="مثال: شهر واحد"')}
            ${field('work_authorization', 'الجنسية / الإقامة / نقل الكفالة', 'placeholder="مثال: سعودي"')}
          </div>
        </div>
        <div class="card">
          <h2>نص السيرة الذاتية</h2>
          <p class="muted">ارفع ملف سيرتك (PDF أو Word) ويُقرأ تلقائياً، أو الصق النص يدوياً. يُستخدم لحساب التطابق وكتابة المحتوى المخصص.</p>
          <label class="btn accent upload" for="cvfile">📄 رفع ملف السيرة الذاتية</label>
          <input id="cvfile" type="file" accept=".pdf,.docx,.txt,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain" class="hidden">
          <p class="muted" id="cvstatus"></p>
          <textarea id="cv_text" class="tall" dir="auto">${esc(p.cv_text)}</textarea>
        </div>
        <button class="btn" type="submit">حفظ</button>
        <div class="err" id="err"></div>
      </form>`;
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
      app.querySelectorAll('input:not([type=file]), textarea').forEach((el) => { body[el.id] = el.value; });
      busy(e.submitter, true);
      try { await api('/profile', { method: 'PUT', body }); toast('تم الحفظ ✓'); $('#err').textContent = ''; }
      catch (err) { $('#err').textContent = err.message; }
      busy(e.submitter, false);
    });
  }

  function viewNewJob() {
    app.innerHTML = `
      <h1>وظيفة جديدة</h1>
      <form id="f" class="card">
        <div class="grid2">
          <div><label for="title">المسمى الوظيفي *</label><input id="title" required></div>
          <div><label for="company">الشركة</label><input id="company"></div>
        </div>
        <label for="url">رابط الوظيفة (لينكدإن أو موقع الشركة)</label>
        <input id="url" type="url" dir="ltr" placeholder="https://www.linkedin.com/jobs/view/...">
        <label for="description">وصف الوظيفة</label>
        <textarea id="description" class="tall" placeholder="انسخ وصف الوظيفة كاملاً من صفحة الإعلان"></textarea>
        <label for="questions">أسئلة نموذج التقديم (اختياري — سؤال في كل سطر)</label>
        <textarea id="questions" placeholder="How many years of experience do you have with Excel?&#10;هل أنت مستعد للعمل في الرياض؟"></textarea>
        <div class="err" id="err"></div>
        <button class="btn mt" type="submit">حفظ وحساب التطابق</button>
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
    app.innerHTML = `
      <div class="row spread">
        <div><h1>${esc(j.title)}</h1><div class="muted">${esc(j.company || '')}${j.city ? ` · ${esc(j.city)}` : ''}${j.posted_at ? ` · نُشرت ${esc(j.posted_at)}` : ''}${j.source ? ` · المصدر: ${esc(sourceLabel(j.source))}` : ''}</div>
        ${j.closed ? '<p class="notice">هذه الوظيفة لم تعد منشورة في مصدرها — غالباً أُغلق التقديم.</p>' : ''}</div>
        <div class="score ${scoreClass(j.score)}" title="نسبة التطابق">${j.score}%</div>
      </div>

      <div class="card">
        <div class="row spread">
          <h2>الحالة</h2>
          <select id="status" aria-label="الحالة">${Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${j.status === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
        </div>
        <div class="grid2">
          <div><label for="follow_up_on">تاريخ المتابعة</label><input id="follow_up_on" type="date" value="${esc(j.follow_up_on)}"></div>
          <div><label for="notes">ملاحظات</label><input id="notes" value="${esc(j.notes)}"></div>
        </div>
        <button class="btn secondary small mt" id="saveMeta">حفظ</button>
      </div>

      <div class="card">
        <h2>التطابق مع سيرتك</h2>
        ${j.source && !j.description ? '<p class="notice">التنبيه لا يحتوي وصف الوظيفة، فالنسبة محسوبة من المسمى فقط. للدقة: افتح الوظيفة في لينكدإن وانسخ وصفها في «وصف الوظيفة والأسئلة» بالأسفل.</p>' : ''}
        ${j.matched.length ? `<p class="muted">موجود في سيرتك:</p><div class="chips">${j.matched.map((k) => `<span class="chip">${esc(k)}</span>`).join('')}</div>` : ''}
        ${j.missing.length ? `<p class="muted mt">كلمات مهمة غير موجودة في سيرتك (أضف ما ينطبق عليك فعلاً):</p><div class="chips">${j.missing.map((k) => `<span class="chip miss">${esc(k)}</span>`).join('')}</div>` : ''}
        ${!j.matched.length && !j.missing.length ? '<p class="muted">أضف وصف الوظيفة ونص سيرتك لحساب التطابق.</p>' : ''}
      </div>

      <div class="card">
        <div class="row spread">
          <h2>تجهيز التقديم</h2>
          <button class="btn accent" id="gen">${prepared ? 'أعد التجهيز' : 'جهّز التقديم'}</button>
        </div>
        ${me && !window.__ai ? '<p class="notice">يعمل حالياً بالقوالب الذكية. لتفعيل الكتابة بالذكاء الاصطناعي أضف مفتاح ANTHROPIC_API_KEY في إعدادات الخادم.</p>' : ''}
        ${prepared ? `
          <label>ملخص مهني مخصص</label>
          <div class="copybox"><button class="btn secondary small" data-copy="summary">نسخ</button><textarea id="summary">${esc(j.summary)}</textarea></div>
          <label>خطاب التقديم</label>
          <div class="copybox"><button class="btn secondary small" data-copy="cover_letter">نسخ</button><textarea id="cover_letter" class="tall">${esc(j.cover_letter)}</textarea></div>
          ${j.answers.length ? `<label>إجابات أسئلة الفرز</label>${j.answers.map((a, i) => `
            <div class="qa"><div class="muted">${esc(a.question)}</div>
            <div class="copybox"><button class="btn secondary small" data-copy="ans${i}">نسخ</button><textarea id="ans${i}" data-q="${esc(a.question)}">${esc(a.answer)}</textarea></div></div>`).join('')}` : ''}
          <button class="btn secondary small mt" id="saveText">حفظ التعديلات</button>` : '<p class="muted">اضغط «جهّز التقديم» لإنشاء ملخص مخصص وخطاب تقديم وإجابات للأسئلة.</p>'}
      </div>

      <div class="card">
        <h2>قدّم الآن</h2>
        <ol class="steps">
          <li>انسخ المحتوى الذي تحتاجه من الأعلى</li>
          <li>افتح الوظيفة وأكمل النموذج بنفسك</li>
          <li>بعد الإرسال اضغط «تم التقديم» ليُحفظ في متابعتك</li>
        </ol>
        <div class="row mt">
          ${j.url ? `<a class="btn" href="${esc(j.url)}" target="_blank" rel="noopener noreferrer">${j.source === 'linkedin' ? 'فتح الوظيفة في لينكدإن ↗' : 'فتح صفحة الوظيفة ↗'}</a>` : '<span class="muted">لا يوجد رابط للوظيفة</span>'}
          <button class="btn accent" id="applied" ${j.status === 'applied' ? 'disabled' : ''}>تم التقديم ✓</button>
        </div>
      </div>

      <details class="card"><summary>وصف الوظيفة والأسئلة (تعديل)</summary>
        <label for="description">الوصف</label><textarea id="description" class="tall">${esc(j.description)}</textarea>
        <label for="questions">الأسئلة (سؤال في كل سطر)</label><textarea id="questions">${esc(j.questions)}</textarea>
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
      try { const r = await api(`/jobs/${id}/generate`, { method: 'POST', body: {} }); toast(r.source === 'ai' ? 'تم التجهيز بالذكاء الاصطناعي ✓' : 'تم التجهيز ✓'); viewJob(id); }
      catch (err) { toast(err.message); busy(e.target, false); }
    });
    if ($('#saveText')) $('#saveText').addEventListener('click', (e) => patch({
      summary: $('#summary').value, cover_letter: $('#cover_letter').value,
      answers: [...app.querySelectorAll('textarea[data-q]')].map((t) => ({ question: t.dataset.q, answer: t.value })),
    }, e.target));
    $('#applied').addEventListener('click', async (e) => { if (await patch({ status: 'applied' }, e.target, 'تم تسجيل التقديم ✓')) viewJob(id); });
    $('#saveDesc').addEventListener('click', async (e) => { if (await patch({ description: $('#description').value, questions: $('#questions').value, url: $('#url').value }, e.target)) viewJob(id); });
    $('#del').addEventListener('click', async () => {
      if (!confirm('حذف هذه الوظيفة نهائياً؟')) return;
      await api('/jobs/' + id, { method: 'DELETE' }); toast('تم الحذف'); location.hash = '#/jobs';
    });
  }

  function sourceLabel(src) {
    return src === 'linkedin' ? 'LinkedIn' : String(src);
  }

  async function viewSearch() {
    const s = await api('/search/settings');
    const r = s.last_result;
    app.innerHTML = `
      <h1>وظائف لينكدإن التلقائية</h1>
      <p class="muted">سيوت يقرأ إيميلات «تنبيهات الوظائف» التي يرسلها لينكدإن إلى بريدك، ويضيف كل وظيفة إلى «طلباتي» بحالة «مقترحة» مع رابطها في لينكدإن. سيوت لا يدخل موقع لينكدإن ولا يقدّم نيابة عنك.</p>
      <div class="card">
        <h2>الخطوات (مرة واحدة)</h2>
        <ol class="steps">
          <li>في لينكدإن: ابحث عن الوظيفة (مثل IT Support في المدينة المنورة) وفعّل <b>«تنبيه الوظائف»</b> مع إرسال التنبيهات إلى <b>البريد الإلكتروني</b> يومياً.</li>
          <li>في حساب Google: فعّل التحقق بخطوتين، ثم أنشئ <b>كلمة مرور تطبيق</b> باسم SIUT من <a href="https://myaccount.google.com/apppasswords" target="_blank" rel="noopener noreferrer">صفحة كلمات مرور التطبيقات</a>.</li>
          <li>اكتب عنوان Gmail وكلمة مرور التطبيق بالأسفل، ثم اضغط «احفظ وابحث الآن».</li>
        </ol>
      </div>
      <form id="f">
        <div class="card">
          <h2>ربط Gmail ${s.gmail_connected ? '<span class="badge">✓ مربوط</span>' : ''}</h2>
          <label for="gmail_user">عنوان Gmail الذي تصله تنبيهات لينكدإن</label>
          <input id="gmail_user" type="email" dir="ltr" autocomplete="off" value="${esc(s.gmail_user)}" placeholder="name@gmail.com">
          <label for="gmail_pass">كلمة مرور التطبيق (16 حرفاً)</label>
          <input id="gmail_pass" type="password" dir="ltr" autocomplete="new-password" placeholder="${s.gmail_connected ? 'محفوظة — اتركها فارغة للإبقاء عليها' : 'abcd efgh ijkl mnop'}">
          <p class="muted">تُحفظ مشفّرة على الخادم، ويُستخدم الاتصال للقراءة فقط. تقدر تلغيها في أي وقت من حساب Google.</p>
          ${s.gmail_connected ? '<button class="btn danger small" type="button" id="disconnect">فصل Gmail</button>' : ''}
        </div>
        <div class="card">
          <h2>التصفية</h2>
          <label class="check"><input type="checkbox" id="enabled" ${s.enabled ? 'checked' : ''}> جلب الوظائف تلقائياً كل يوم</label>
          <label for="keywords">الكلمات المفتاحية (اختياري — كلمة في كل سطر أو بفواصل)</label>
          <textarea id="keywords" dir="auto" placeholder="IT Support&#10;Help Desk&#10;دعم فني">${esc(s.keywords)}</textarea>
          <p class="muted">إذا كتبت كلمات، تُضاف فقط الوظائف التي يحتوي مسماها على إحداها. فارغة = كل وظائف التنبيهات.</p>
          <label for="locations">المدن (اختياري)</label>
          <input id="locations" dir="auto" value="${esc(s.locations)}" placeholder="Madinah, Riyadh, Saudi Arabia">
          <label for="max_age_days">إخفاء الوظائف المقترحة بعد (يوم)</label>
          <input id="max_age_days" type="number" min="1" max="90" value="${esc(s.max_age_days)}">
          <p class="muted">تنبيهات لينكدإن لا تذكر متى تُغلق الوظيفة، لذلك تُعتبر الوظيفة المقترحة مغلقة بعد هذه المدة وتختفي من القائمة.</p>
        </div>
        <div class="row">
          <button class="btn accent" type="submit">احفظ وابحث الآن</button>
        </div>
        <div class="err" id="err"></div>
      </form>
      <div class="card mt" id="result">${r ? resultHtml(r) : '<p class="muted">لم يُشغَّل الجلب بعد.</p>'}</div>`;

    const body = () => ({
      enabled: $('#enabled').checked, keywords: $('#keywords').value, locations: $('#locations').value,
      max_age_days: $('#max_age_days').value, gmail_user: $('#gmail_user').value, gmail_pass: $('#gmail_pass').value,
    });
    $('#f').addEventListener('submit', async (e) => {
      e.preventDefault(); busy(e.submitter, true); $('#err').textContent = '';
      try {
        const saved = await api('/search/settings', { method: 'PUT', body: body() });
        $('#gmail_pass').value = '';
        if (!saved.gmail_connected) { toast('تم الحفظ ✓'); busy(e.submitter, false); return viewSearch(); }
        $('#result').innerHTML = '<p class="muted">جارٍ قراءة تنبيهات لينكدإن من بريدك...</p>';
        const res = await api('/search/run', { method: 'POST', body: {} });
        toast(res.added ? `أُضيفت ${res.added} وظيفة ✓` : (res.errors.length ? 'راجع الرسالة بالأسفل' : 'لا توجد وظائف جديدة'));
        busy(e.submitter, false);
        return viewSearch();
      } catch (err) { $('#err').textContent = err.message; }
      busy(e.submitter, false);
    });
    if ($('#disconnect')) $('#disconnect').addEventListener('click', async () => {
      await api('/search/settings', { method: 'PUT', body: { ...body(), gmail_pass: '', disconnect: true } });
      toast('تم فصل Gmail'); viewSearch();
    });
  }

  function resultHtml(r) {
    const when = new Date(r.at).toLocaleString('ar-SA', { dateStyle: 'medium', timeStyle: 'short' });
    return `<h2>آخر جلب</h2>
      <p class="muted">${esc(when)}</p>
      <p>إيميلات تنبيهات: ${r.emails} · وظائف جديدة: <b>${r.added}</b> · موجودة مسبقاً: ${r.refreshed}${r.filtered ? ` · استُبعدت بالتصفية: ${r.filtered}` : ''}${r.closed ? ` · أُخفيت لقدمها: ${r.closed}` : ''}</p>
      ${!r.errors.length && !r.emails ? '<p class="muted">لم أجد إيميلات تنبيهات من لينكدإن بعد — تأكد أن التنبيه مفعّل ويُرسل إلى نفس البريد.</p>' : ''}
      ${r.errors.length ? `<p class="err">${r.errors.map(esc).join('<br>')}</p>` : ''}
      ${r.added ? '<a class="btn small" href="#/jobs">عرض الوظائف المقترحة</a>' : ''}`;
  }

  // ---------- Router ----------
  let renderId = 0;
  async function route() {
    const id = ++renderId;
    const h = location.hash || '#/jobs';
    const isAuth = ['#/login', '#/register'].includes(h);
    if (!me && !isAuth) {
      try { const r = await api('/me'); me = r.user; window.__ai = r.ai; }
      catch { me = null; location.replace('#/login'); return; }
    }
    if (id !== renderId) return;
    if (me && isAuth) { location.replace('#/jobs'); return; }
    setNav();
    try {
      if (h === '#/login') return viewAuth('login');
      if (h === '#/register') return viewAuth('register');
      if (h === '#/profile') return await viewProfile();
      if (h === '#/jobs/new') return viewNewJob();
      if (h === '#/search') return await viewSearch();
      const m = h.match(/^#\/jobs\/(\d+)$/);
      if (m) return await viewJob(m[1]);
      return await viewJobs();
    } catch (err) {
      if (id !== renderId) return;
      if (err.status === 401) { me = null; location.replace('#/login'); return; }
      app.innerHTML = `<div class="card empty"><h2>تعذّر التحميل</h2><p class="muted">${esc(err.message)}</p><a class="btn" href="#/jobs">رجوع</a></div>`;
    }
  }

  $('#logout').addEventListener('click', async () => { await api('/logout', { method: 'POST', body: {} }).catch(() => {}); me = null; location.hash = '#/login'; });
  window.addEventListener('hashchange', route);
  route();
})();
