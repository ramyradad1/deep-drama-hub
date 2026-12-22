# Deep Drama Media Hub v3.7

أداة متكاملة بدون أي مكتبات خارجية (Zero Dependencies — Node.js >= 20) لتنزيل، إدارة، رفع، ونشر أعمال ديب دراما تلقائياً على **Vidara** و**aflam.fun** مع محرك أتمتة كامل يعمل محلياً أو **24/7 على السيرفر (VPS)**.

## المميزات الأساسية
- **واجهة ويب محلية كاملة (`gui.mjs` + `gui.html`):**
  - 6 تبويبات: التنزيل والقائمة، البحث، مكتبتي والمشغل + بث LAN مع QR Code، المراقبة، **🤖 الأتمتة الكاملة (Workflow)**، الإحصائيات والإعدادات.
  - حفظ تلقائي فوري في قاعدة بيانات JSON محلية موحّدة (`database.json`) مع نسخة احتياطية تلقائية (`.bak`) وأزرار تصدير/استيراد (Backup / Restore).
  - دعم كامل لـ `window.ddEps` لتنزيل المسلسلات متعددة الحلقات تلقائياً (كل حلقة في مجلد منفصل باسمها) بـ `16` اتصال افتراضي، مع فك تشفير AES-128 ودعم GPU (NVENC/QSV/AMF) و`yt-dlp` احتياطي.
- **الرفع والنشر والتحقق التلقائي:**
  - رفع تلقائي streaming على **Vidara** (`lib/vidara-upload.mjs`).
  - نشر تلقائي على **aflam.fun** (`lib/aflam-publish.mjs`) بنفس **التصنيفات والبوستر والقصة** عبر `POST /api/ingest`.
  - **تحقق حي قبل الحذف:** يتأكد فعلياً من ظهور العمل والحلقة على `aflam.fun` (`GET /api/series/<slug>`) قبل حذف أي ملف أو مجلد محلي.
- **محرك المزامنة ومنع التكرار (`lib/sync-engine.mjs`):**
  - متاح في **كل من واجهة سطح المكتب (`hub-gui.py` — تبويب «المزامنة ومنع التكرار») وواجهة المتصفح (`gui.html`)**.
  - يقارن مكتبة **Vidara** كاملة مع **aflam.fun**، ويكتشف الأعمال والحلقات المكررة ويدمج أي حلقات ناقصة قبل حذف المكرر تلقائياً عبر `DELETE /api/ingest` و`GET /video/delete`.
  - ينشر أي فيديو موجود على Vidara وغير موجود على الموقع مباشرة بدون إعادة تنزيل، ويمنع التكرار أثناء الأتمتة عبر إعادة استخدام نفس الـ `slug`.
  - لو العمل غير متوفر على سيرفر Vidara يتحول تلقائياً لأفضل سيرفر بديل بأعلى جودة (`best`).
- **محرك الأتمتة الكاملة (`lib/autopilot.mjs`):**
  1. **📦 أتمتة الأرشيف (Backfill):** سحب ← تنزيل حلقة بحلقة ← رفع Vidara ← نشر `aflam.fun` ← تحقق حي ← حذف المحلي تلقائياً.
  2. **♾️ التشغيل الدائم 24/7 (Live Watcher):** مراقبة أي أعمال أو حلقات جديدة وتنفيذ نفس الدورة تلقائياً مع استكمال تلقائي عند إعادة تشغيل السيرفر.

## واجهة سطح المكتب الخفيفة بدون متصفح (`hub-gui.py` — مناسبة لـ 1GB RAM)
نسخة Python 3 + Tkinter أصلية (بدون أي مكتبات `pip` خارجية) توفّر ~400–600 MB من الرام مقارنة بفتح المتصفح، وتشغّل **الأتمتة الشاملة (الأرشيف)** و**المراقبة الحية 24/7** **معاً بالتوازي في نفس الوقت** مع أقفال منع تكرار مشتركة (`inFlightUrls` / `inFlightEpisodes`) ونفس قاعدة البيانات المحلية `database.json`:
- **التبويب 1 (`الأتمتة والمراقبة بالتوازي`):** بطاقتان مستقلتان جنباً إلى جنب، كل واحدة بأزرارها وشريط التقدم ومراحلها الـ 6، وزر **«🚀 تشغيل الأتمتة + المراقبة بالتوازي»** + **«⏹ إيقاف الكل»** + سجل موحّد قابل للتصفية حسب العامل أو الأخطاء.
- **التبويب 2 (`الإحصائيات والجاهزية`):** بطاقات KPI، فحص جاهزية كل السيرفرات (`deep-drama.net`, `Vidara`, `aflam.fun`, `ffmpeg`, `yt-dlp`)، جدول آخر المنشورات، وتصفير سجل الأتمتة.
- **التبويب 3 (`الإعدادات الكاملة`):** تعديل وحفظ كل إعدادات `database.json` مباشرة (مع إظهار/إخفاء المفاتيح السرية واختبار Vidara و`aflam.fun`).

التشغيل والاستكمال على نفس `database.json`:
- بتقرأ وتكمل **تلقائياً على نفس `database.json`** الموجود في مجلد المشروع (بنفس المفاتيح وسجل الأعمال والحلقات المنشورة بدون أي تكرار).
- **Windows (تشغيل دائم 24/7):** دبل كليك على **`تشغيل-دائم-ديسكتوب.vbs`** (يعيد تشغيل نفسه تلقائياً خلال 3 ثوانٍ لو حصل أي خطأ أو قفل مفاجئ، ويمنع نوم الجهاز أثناء الرفع) — وللإيقاف اليدوي النهائي: **`إيقاف-ديسكتوب.bat`** أو زر **«🛑 إغلاق نهائي»** داخل البرنامج.
- **Windows (تشغيل عادي):** دبل كليك على **`تشغيل-ديسكتوب.bat`** أو `hub-gui.pyw` أو `hub-gui.py`.
- **Ubuntu (تشغيل دائم 24/7 + إقلاع تلقائي):** `./start-desktop-ubuntu.sh` (أو دبل كليك على أيقونة **`Deep Drama Desktop (1GB RAM)`** بعد `./setup-ubuntu.sh`، ويشتغل تلقائياً مع فتح الجهاز ويعيد تشغيل نفسه خلال 3 ثوانٍ لو اتقتل بسبب الرام) — وللإيقاف اليدوي: `./stop-desktop-ubuntu.sh` أو زر **«🛑 إغلاق نهائي»**.
  - لو خادم الويب (`gui.mjs`) كان شغال في الخلفية، `start-desktop-ubuntu.sh` بيوقفه بأمان قبل فتح واجهة سطح المكتب عشان مايحصلش تعارض كتابة على `database.json` وتوفير الرام، وبيمرّر `--resume` تلقائياً (تقدر تمنعه بـ `--no-resume`).
  - للاستكمال من ملف `database.json` في مسار تاني: `./start-desktop-ubuntu.sh --db /path/to/database.json`، أو من تبويب **«الإعدادات الكاملة»** بأزرار **«فتح واستكمال من database.json آخر»** و**«دمج database.json مع الحالي»**.
  - لو `tkinter` غير مثبتة: `sudo apt-get update && sudo apt-get install -y python3-tk`.
  - **نصيحة لسيرفرات 1GB RAM:** اضبط عدد الاتصالات على `6–8` داخل الإعدادات.

## التشغيل المحلي (Windows — واجهة الويب)
1. شغّل **`تشغيل-الواجهة.bat`** (أو `تشغيل-صامت.vbs` أو `node gui.mjs`).
2. افتح `http://127.0.0.1:17321`.
3. من تبويب **«الإحصائيات والإعدادات»** أضف:
   - `Vidara API Key`
   - `INGEST_API_KEY` الخاص بـ `aflam.fun`
   - (سيتم حفظ كل الإعدادات تلقائياً في `database.json` محلياً — ملف `database.json` مستثنى من Git لحماية مفاتيحك).

## التشغيل الدائم 24/7 على أوبونتو بدبل كليك (Ubuntu Desktop & Server)
```bash
git clone https://github.com/ramyradad1/deep-drama-hub.git
cd deep-drama-hub
./setup-ubuntu.sh
```
بعد `./setup-ubuntu.sh`:
- **الخادم بيشتغل كخدمة دائمة (`deep-drama-hub.service` عبر `systemd`)**:
  - **إغلاق المتصفح أو التيرمينال أو تسجيل الخروج مش بيوقفه نهائياً!**
  - **بيشتغل تلقائياً أول ما الجهاز/السيرفر يفتح (Boot).**
  - **لو حصل أي خطأ أو كراش بيعيد تشغيل نفسه خلال 3 ثوانٍ ويستكمل الأتمتة والمراقب تلقائياً من `database.json`.**
- بيتحط لك أيقونة **`Deep Drama Hub`** على **سطح المكتب** وفي **قائمة التطبيقات** — **دبل كليك عليها بيفتح لوحة التحكم مباشرة** (في الصامت بدون نافذة تيرمينال).
- للإيقاف اليدوي في أي وقت: `./stop-ubuntu.sh`.
- لمتابعة السجل المباشر: `tail -f server.log`.
- بديل `pm2` على السيرفر: `pm2 start ecosystem.config.cjs --only deep-drama-hub && pm2 save && pm2 startup`.
- (المشروع بيثبّت `ffmpeg` تلقائياً داخل `tools/` لو مش مثبت، وبيدعم `zenity`/`kdialog` لتصفح المجلدات و`wl-paste`/`xclip` للحافظة و`systemctl suspend`/`shutdown`).

## التثبيت والتشغيل الدائم 24/7 على سيرفر (VPS / Linux)
```bash
git clone https://github.com/ramyradad1/deep-drama-hub.git
cd deep-drama-hub

# تثبيت Node.js 20+ و ffmpeg (على Ubuntu/Debian)
sudo apt update && sudo apt install -y ffmpeg

# ضبط متغيرات البيئة (أو إنشاء database.json)
cp .env.example .env
# عدّل .env وأضف VIDARA_API_KEY و AFLAM_INGEST_KEY

# تصدير المتغيرات واختبار الجاهزية (لازم يرجّع كل علامات ✓ خضراء)
set -a; source .env; set +a
node dd-download.mjs --autopilot-test

# تجربة أول عمل فقط قبل التشغيل الكامل
node dd-download.mjs --autopilot-archive --limit 1

# تشغيل دائم 24/7 بـ pm2 (الأرشيف + المراقب معاً)
sudo npm i -g pm2
pm2 start dd-download.mjs --name deep-drama-autopilot -- --autopilot-all
pm2 save && pm2 startup
```

## أهم أوامر CLI (`dd-download.mjs`)
| الأمر | الوصف |
| --- | --- |
| `node dd-download.mjs --autopilot-test` | فحص جاهزية `deep-drama.net` و`Vidara` و`aflam.fun` و`ffmpeg` |
| `node dd-download.mjs --autopilot-archive` | أتمتة الأرشيف بالكامل (مع `--category` و`--limit`) |
| `node dd-download.mjs --autopilot-watch` | مراقب دائم 24/7 للأعمال الجديدة ونشرها تلقائياً |
| `node dd-download.mjs --autopilot-all` | تشغيل الأرشيف + المراقب الدائم معاً |
| `--keep-local` | الإبقاء على النسخة المحلية وعدم حذفها بعد النشر |
| `--install-ffmpeg` / `--install-ytdlp` | تثبيت تلقائي لـ ffmpeg / yt-dlp على Windows |
| `--pull-links` | سحب روابط الموقع وحفظها في `pulled-links.txt` |

## هيكلة المشروع
- `gui.mjs` / `gui.html` — خادم وواجهة الويب المحلية.
- `hub-gui.py` — واجهة سطح المكتب الخفيفة (Python 3 + Tkinter بدون متصفح ومناسبة لـ 1GB RAM).
- `lib/desktop-bridge.mjs` — جسر JSON-Lines خفيف يربط `hub-gui.py` بنفس محرك الأتمتة و`database.json`.
- `start-desktop-ubuntu.sh` / `start-desktop-windows.bat` — مشغّلات واجهة سطح المكتب على أوبونتو وويندوز.
- `dd-download.mjs` — واجهة سطر الأوامر وتشغيل السيرفر بدون واجهة.
- `lib/core.mjs` — محرك التحليل والتنزيل والدمج والتحويل (HLS/AES-128/GPU).
- `lib/scraper.mjs` — البحث وسحب الحلقات ومراقبة الموقع وزحف الروابط.
- `lib/vidara-upload.mjs` — عميل الرفع الرسمي على Vidara.
- `lib/aflam-publish.mjs` — عميل النشر والتحقق الحي على `aflam.fun`.
- `lib/autopilot.mjs` — محرك الـ 6 مراحل للأتمتة الكاملة (Backfill + 24/7 Watcher).
- `lib/db.mjs` — قاعدة البيانات المحلية الموحّدة (`database.json` + `.bak`).
- `lib/library.mjs` — المكتبة المحلية، البث (Range)، أدوات الترجمة، LAN.
- `lib/qr.mjs` — مولّد QR Code بصيغة SVG بدون مكتبات.
- `lib/tools-installer.mjs` — تثبيت ffmpeg/yt-dlp وTelegram وإجراءات ما بعد القائمة.
