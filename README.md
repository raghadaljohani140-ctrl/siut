# سيوت (SIUT) — مساعد التقديم على الوظائف

يجهّز لكل وظيفة: نسبة التطابق مع السيرة الذاتية، والكلمات الناقصة، وملخصاً مهنياً مخصصاً، وخطاب تقديم، وإجابات أسئلة الفرز. ويتابع الطلبات (محفوظة ← جاهزة ← تم التقديم ← مقابلة ← عرض).

**المستخدم يضغط «إرسال» في لينكدإن بنفسه.** التطبيق لا يسجّل الدخول في لينكدإن ولا يقدّم نيابة عن أحد، لأن اتفاقية لينكدإن تمنع أدوات الأتمتة وتعرّض الحساب للتقييد.

## التقنية

- Node.js 22 بدون أي مكتبات خارجية (`node:http` + `node:sqlite`)
- قاعدة بيانات SQLite في `/var/lib/siut/siut.db`
- واجهة عربية (RTL) بـ HTML/CSS/JS
- الكتابة بالذكاء الاصطناعي اختيارية عبر `ANTHROPIC_API_KEY`، وبدونه يعمل بقوالب ذكية

## التثبيت على السيرفر (Debian 12) — أمر واحد

```bash
curl -fsSL https://raw.githubusercontent.com/raghadaljohani140-ctrl/siut/main/deploy/install.sh | sudo bash -s -- --email you@example.com
```

يقوم الأمر بـ: تثبيت Node 22 وNginx وCertbot، إنشاء مستخدم للخدمة، تنزيل الكود واختباره، خدمة systemd تعمل تلقائياً بعد إعادة التشغيل، ربط `siut.duckdns.org` عبر Nginx، شهادة SSL مع تحويل HTTP إلى HTTPS، نسخ احتياطي يومي (يُحتفظ به 14 يوماً)، وحساب نشر خاص بـ GitHub Actions.

إعادة تشغيل الأمر نفسه آمنة: تحدّث التطبيق وتحافظ على البيانات والإعدادات.

خيارات إضافية: `--duckdns-token TOKEN` لتحديث عنوان IP في DuckDNS تلقائياً، و`--domain` و`--branch`.

## النشر التلقائي

كل `push` على `main` يشغّل الاختبارات، ثم يتصل بالسيرفر وينفّذ `siut-update` (يسحب الكود، يختبره، يعيد التشغيل، ويرجع للنسخة السابقة تلقائياً إذا فشل). أضف في GitHub ← Settings ← Secrets and variables ← Actions:

| السر | القيمة |
|---|---|
| `SSH_HOST` | عنوان IP للسيرفر |
| `SSH_USER` | `siut-deploy` |
| `SSH_KEY` | ناتج `sudo cat /root/siut-actions-key` |
| `SSH_PORT` | (اختياري) إذا لم يكن 22 |

المفتاح مقيّد على السيرفر بحيث لا يستطيع إلا تشغيل أمر التحديث.

## أوامر مفيدة على السيرفر

```bash
systemctl status siut        # الحالة
journalctl -u siut -f        # السجلات
sudo siut-update             # تحديث يدوي
sudo siut-backup             # نسخة احتياطية الآن
sudo nano /etc/siut/siut.env # الإعدادات (مفتاح الذكاء الاصطناعي، إيقاف التسجيل)
```

## التشغيل محلياً

```bash
cp .env.example .env
npm start      # http://localhost:3000
npm test
```
