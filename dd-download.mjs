#!/usr/bin/env node
/**
 * dd-download.mjs — واجهة سطر الأوامر لـ Deep Drama Media Hub v3.0
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  getPageInfo,
  fetchDdEpsData,
  resolveCandidate,
  getStreamInfo,
  runDownload,
  orderCandidates,
  runYtDlpFallback,
  findYtDlp,
  sanitizeName,
  fmtBytes,
  fmtDuration,
  SCRIPT_DIR,
} from './lib/core.mjs';
import {
  searchDeepDrama,
  scrapeSeriesPage,
  fetchSiteLatestReleases,
  crawlSiteLinks,
} from './lib/scraper.mjs';
import { installFfmpeg, installYtDlp } from './lib/tools-installer.mjs';
import { uploadFileToVidara } from './lib/vidara-upload.mjs';
import { createLocalDb } from './lib/db.mjs';
import { createAutopilotEngine } from './lib/autopilot.mjs';

const TOOLS_DIR = path.join(SCRIPT_DIR, 'tools');

function log(msg = '') {
  process.stdout.write(msg + '\n');
}

function usage() {
  log(`الاستخدام: node dd-download.mjs "<الرابط>" ["<رابط 2>" ...] [خيارات]
  --batch <file>                    قراءة روابط متعددة من ملف نصي
  --series                          سحب كل حلقات صفحة المسلسل وتنزيلها
  --search "<كلمة البحث>"           البحث داخل ديب دراما بدون متصفح
  --watch-site                      مراقبة موقع ديب دراما لأي أعمال جديدة
  --interval <min>                  فترة الفحص بالدقائق مع --watch-site (الافتراضي 10)
  --auto-download                   تنزيل الأعمال الجديدة تلقائياً مع --watch-site
  --filter "<kw1,kw2>"              كلمات مطلوبة لفلترة الإضافات الجديدة
  --exclude "<kw1,kw2>"             كلمات مستبعدة من الإضافات الجديدة
  --autopilot-test                  فحص جاهزية كل السيرفرات والمفاتيح (deep-drama / Vidara / aflam.fun / ffmpeg)
  --autopilot-archive               أتمتة كاملة للأرشيف: سحب ← تنزيل ← رفع Vidara ← نشر aflam.fun ← تحقق ← حذف
  --autopilot-watch                 تشغيل دائم 24/7 للسيرفر لمراقبة الجديد ونشره تلقائياً
  --autopilot-all                   تشغيل الاثنين معاً (الأرشيف + المراقب الدائم 24/7)
  --keep-local                      الإبقاء على النسخة المحلية وعدم حذفها في وضع الأتمتة
  --pull-links                      سحب كل لينكات المسلسلات/الأفلام مع كشف التكرار وحفظها في .txt
  --category smart-traffic|arabseed-movies-series|all+arabseed|arabseed-all|all|series|movies|<id> التصنيف المطلوب مع --pull-links (الافتراضي all)
  --limit <n>                       عدد الروابط مع --pull-links (الافتراضي 100، 0=الكل)
  --out-txt <file>                  مسار ملف .txt للروابط المسحوبة (pulled-links.txt)
  --stop-on-seen                    التوقف عند أول صفحة مسحوبة سابقاً مع --pull-links
  --server auto|vidara|hd|voe|<id>  اختيار السيرفر (الافتراضي auto)
  --quality best|1080p|720p|480p|lowest|WxH  اختيار الجودة
  --format auto|ts|mp4|mp3|m4a      صيغة الناتج (mp3/m4a للصوت فقط)
  --audio-only mp3|m4a              اختصار لاستخراج الصوت فقط
  --compress original|h265|mobile720  ضغط ذكي للفيديو
  --hwaccel auto|cpu|nvenc|qsv|amf  تسريع كارت الشاشة (GPU)
  --sub-mode soft|hard|external|none  وضع الترجمة
  --sub-langs ar,en|ar|en|all       لغات الترجمة المطلوبة (الافتراضي ar,en)
  --no-auto-translate-subs          إيقاف الترجمة التلقائية للغة الناقصة
  --no-subs                         عدم تنزيل الترجمة
  --clean-subs                      إزالة إعلانات الترجمة وإصلاح اتجاه العربية (RTL)
  --sub-offset <sec>                إزاحة توقيت الترجمة بالثواني (مثال: 1.5 أو -0.8)
  --clip <start-end>                قص مشهد فقط (مثال: 02:30-05:00)
  --max-speed <KBps>                تحديد سرعة التنزيل بالكيلوبايت/ث
  --name-template <tpl>             قالب التسمية (مثال: "{title}/E{ep} - {quality}")
  --no-failover                     إيقاف الانتقال التلقائي للسيرفر التالي
  --out <dir>                       مجلد الحفظ
  --name <name>                     اسم المجلد/الملف (لرابط واحد)
  --concurrency <n>                 عدد الاتصالات المتوازية (الافتراضي 16)
  --info                            عرض الجودات والأحجام التقديرية بدون تنزيل
  --fresh                           إعادة التنزيل من الصفر
  --keep-parts                      الإبقاء على الأجزاء المؤقتة
  --install-ffmpeg                  تثبيت ffmpeg.exe و ffprobe.exe تلقائياً في tools/
  --install-ytdlp                   تثبيت yt-dlp.exe تلقائياً في tools/
  --vidara-upload                   رفع كل حلقة تلقائياً على Vidara بعد تنزيلها
  --vidara-key <key>                مفتاح Vidara API Key (أو متغير VIDARA_API_KEY)
  --vidara-folder <id|auto>         مجلد الرفع على Vidara (auto = مجلد باسم المسلسل)
  --vidara-delete-local             حذف الملف المحلي بعد نجاح الرفع على Vidara

للواجهة الرسومية: node gui.mjs  (أو تشغيل-صامت.vbs بدون نافذة سوداء)`);
}

function parseArgs(argv) {
  const args = {
    urls: [],
    batch: null,
    series: false,
    search: null,
    watchSite: false,
    interval: 10,
    autoDownload: false,
    filter: [],
    exclude: [],
    pullLinks: false,
    category: 'all',
    limit: 100,
    outTxt: path.join(SCRIPT_DIR, 'pulled-links.txt'),
    stopOnSeen: false,
    installFfmpeg: false,
    installYtdlp: false,
    vidaraUpload: false,
    vidaraKey: process.env.VIDARA_API_KEY || '',
    vidaraFolder: '',
    vidaraDeleteLocal: false,
    autopilotArchive: false,
    autopilotWatch: false,
    autopilotAll: false,
    autopilotTest: false,
    keepLocal: false,
    server: 'auto',
    quality: 'best',
    format: 'auto',
    videoPreset: 'original',
    hwAccel: 'auto',
    subMode: 'soft',
    subLangs: 'ar,en',
    autoTranslateSubs: true,
    cleanSubs: false,
    subOffsetMs: 0,
    clipStart: '',
    clipEnd: '',
    maxSpeedKBps: 0,
    nameTemplate: '',
    autoFailover: true,
    out: process.cwd(),
    name: null,
    concurrency: 16,
    info: false,
    fresh: false,
    keepParts: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) {
      args.urls.push(a);
      continue;
    }
    const key = a.slice(2);
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`الخيار --${key} يحتاج قيمة`);
      return v;
    };
    switch (key) {
      case 'server': args.server = next(); break;
      case 'quality': args.quality = next(); break;
      case 'format': args.format = next().toLowerCase(); break;
      case 'audio-only': args.format = next().toLowerCase(); break;
      case 'compress': args.videoPreset = next().toLowerCase(); break;
      case 'hwaccel': args.hwAccel = next().toLowerCase(); break;
      case 'sub-mode': args.subMode = next().toLowerCase(); break;
      case 'sub-langs': args.subLangs = next().toLowerCase(); break;
      case 'no-auto-translate-subs': args.autoTranslateSubs = false; break;
      case 'no-subs': args.subMode = 'none'; break;
      case 'clean-subs': args.cleanSubs = true; break;
      case 'sub-offset': args.subOffsetMs = Math.round((Number(next()) || 0) * 1000); break;
      case 'clip': {
        const parts = String(next()).split('-');
        args.clipStart = (parts[0] || '').trim();
        args.clipEnd = (parts[1] || '').trim();
        break;
      }
      case 'max-speed': args.maxSpeedKBps = Math.max(0, Number(next()) || 0); break;
      case 'name-template': args.nameTemplate = next(); break;
      case 'no-failover': args.autoFailover = false; break;
      case 'batch': args.batch = path.resolve(next()); break;
      case 'series': args.series = true; break;
      case 'search': args.search = next(); break;
      case 'watch-site': args.watchSite = true; break;
      case 'interval': args.interval = Math.max(1, Number(next()) || 10); break;
      case 'auto-download': args.autoDownload = true; break;
      case 'filter': args.filter = String(next()).split(/[,،]+/).map((s) => s.trim()).filter(Boolean); break;
      case 'exclude': args.exclude = String(next()).split(/[,،]+/).map((s) => s.trim()).filter(Boolean); break;
      case 'pull-links': args.pullLinks = true; break;
      case 'category': args.category = next(); break;
      case 'limit': args.limit = Math.max(0, Number(next()) || 0); break;
      case 'out-txt': args.outTxt = path.resolve(next()); break;
      case 'stop-on-seen': args.stopOnSeen = true; break;
      case 'install-ffmpeg': args.installFfmpeg = true; break;
      case 'install-ytdlp': args.installYtdlp = true; break;
      case 'vidara-upload': args.vidaraUpload = true; break;
      case 'vidara-key': args.vidaraKey = next(); break;
      case 'vidara-folder': args.vidaraFolder = next(); break;
      case 'vidara-delete-local': args.vidaraDeleteLocal = true; break;
      case 'autopilot-archive': args.autopilotArchive = true; break;
      case 'autopilot-watch': args.autopilotWatch = true; break;
      case 'autopilot-all': args.autopilotAll = true; break;
      case 'autopilot-test': args.autopilotTest = true; break;
      case 'keep-local': args.keepLocal = true; break;
      case 'out': args.out = path.resolve(next()); break;
      case 'name': args.name = next(); break;
      case 'concurrency': args.concurrency = Math.max(1, Math.min(32, parseInt(next(), 10) || 16)); break;
      case 'info': args.info = true; break;
      case 'fresh': args.fresh = true; break;
      case 'keep-parts': args.keepParts = true; break;
      case 'help': case 'h': args.help = true; break;
      default: throw new Error(`خيار غير معروف: ${a}`);
    }
  }
  return args;
}

async function processOneUrl(url, args, index, totalCount, epNum = null, directSubUrl = null, outDirOverride = null, nameOverride = null) {
  const targetOutDir = outDirOverride || args.out;
  if (totalCount > 1) {
    log(`\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`);
    log(`[${index + 1}/${totalCount}] ${nameOverride || url}`);
    log(`━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`);
  }
  log('جاري قراءة الرابط...');
  const pageInfo = await getPageInfo(url);
  if (pageInfo.title) log(`العنوان: ${pageInfo.title}`);
  log('السيرفرات المتاحة: ' + pageInfo.candidates.map((c) => `${c.id} (${c.kind})`).join(' | '));

  // تفكيك المسلسل متعدد الحلقات تلقائياً (كل حلقة في مجلد منفصل باسمها)
  if (
    !args.info &&
    pageInfo.ddEps &&
    Number(pageInfo.ddEps.count) > 1 &&
    (args.server === 'auto' || args.server === 'ddeps')
  ) {
    log(`🎬 تم اكتشاف مسلسل متعدد الحلقات (${pageInfo.ddEps.count} حلقة) — جاري تنزيل كل حلقة في مجلد باسمها...`);
    const epsData = await fetchDdEpsData(pageInfo.ddEps, pageInfo.pageUrl);
    const seriesFolder = path.join(targetOutDir, sanitizeName(args.name || epsData.title || pageInfo.title || 'مسلسل'));
    let okEp = 0;
    let failEp = 0;
    for (let i = 0; i < epsData.episodes.length; i++) {
      const ep = epsData.episodes[i];
      const epFolder = sanitizeName(ep.epFolder || ep.title);
      try {
        const r = await processOneUrl(ep.src, args, i, epsData.episodes.length, ep.epNum, ep.subUrl, seriesFolder, epFolder);
        if (r.ok) okEp++;
        else failEp++;
      } catch (e) {
        failEp++;
        log(`✖ فشلت ${epFolder}: ${e.message}`);
      }
    }
    log(`\n📊 ملخص المسلسل (${epsData.title}): نجح ${okEp} / فشل ${failEp} من إجمالي ${epsData.episodes.length}`);
    return { ok: failEp === 0, error: failEp ? `فشل ${failEp} حلقة` : null };
  }

  const ordered = orderCandidates(pageInfo.candidates, args.server, args.autoFailover).filter((c) => c.kind !== 'ddeps');
  if (!ordered.length) throw new Error(`لا يوجد سيرفر مطابق: ${args.server}`);

  if (args.info) {
    if (pageInfo.ddEps && Number(pageInfo.ddEps.count) > 0) {
      log(`\n▶ سيرفر الحلقات [ddeps]: ${pageInfo.ddEps.count} حلقة`);
    }
    for (const cand of ordered) {
      log(`\n▶ ${cand.label} [${cand.id}]`);
      try {
        const src = await resolveCandidate(pageInfo, cand);
        const info = await getStreamInfo(src, null, args.quality);
        if (info.kind === 'direct') {
          log('  ملف مباشر MP4');
          continue;
        }
        const list = info.variants
          .map((v) => {
            const est = v.estSizeBytes ? `  ~${fmtBytes(v.estSizeBytes)}` : '';
            const mark = info.chosen && v.index === info.chosen.index ? '★' : ' ';
            return `  ${mark} ${v.resolution || '?'}  ${Math.round(v.bandwidth / 1000)} kbps${est}`;
          })
          .join('\n');
        log(list || '  (جودة افتراضية)');
        log(`  المدة: ${fmtDuration(info.media.duration)} — الأجزاء: ${info.media.segments.length}${info.media.hasAes128 ? ' — AES-128' : ''}`);
        if (info.subtitles && info.subtitles.length) log(`  الترجمة: ${info.subtitles.map((s) => s.lang).join(', ')}`);
      } catch (e) {
        log('  ✖ ' + e.message);
      }
    }
    return { ok: true };
  }

  let lastErr = null;
  for (let i = 0; i < ordered.length; i++) {
    const cand = ordered[i];
    log(`\n▶ تجربة: ${cand.label} [${cand.id}]`);
    let lastLineLen = 0;
    try {
      const dlResult = await runDownload({
        pageInfo,
        candidate: cand,
        outDir: targetOutDir,
        name: nameOverride || (totalCount === 1 ? args.name : null),
        nameTemplate: nameOverride ? '' : args.nameTemplate,
        epNum,
        format: args.format,
        videoPreset: args.videoPreset,
        hwAccel: args.hwAccel,
        quality: args.quality,
        subMode: args.subMode,
        subLangs: args.subLangs,
        autoTranslateSubs: args.autoTranslateSubs,
        cleanSubs: args.cleanSubs,
        subOffsetMs: args.subOffsetMs,
        directSubUrl,
        synopsisAr: pageInfo.synopsis_ar || pageInfo.synopsis || '',
        synopsisEn: pageInfo.synopsis_en || '',
        titleEn: pageInfo.title_en || '',
        clipStart: args.clipStart,
        clipEnd: args.clipEnd,
        maxSpeedKBps: args.maxSpeedKBps,
        concurrency: args.concurrency,
        fresh: args.fresh,
        keepParts: args.keepParts,
        onEvent: (ev) => {
          if (ev.type === 'log') {
            if (lastLineLen) { process.stdout.write('\n'); lastLineLen = 0; }
            log(ev.message);
          } else if (ev.type === 'progress') {
            const pct = ev.percent || 0;
            const barLen = 24;
            const filled = Math.round((Math.min(100, pct) / 100) * barLen);
            const bar = '█'.repeat(filled) + '░'.repeat(barLen - filled);
            let line;
            if (ev.stage === 'convert') {
              line = `  [تحويل] [${bar}] ${pct.toFixed(1).padStart(5)}% | ${fmtDuration(ev.doneDuration)}/${fmtDuration(ev.duration)}`;
            } else if (ev.stage === 'download') {
              const est = ev.totalBytes ? `~${fmtBytes(ev.totalBytes)}` : '?';
              line = `  [${bar}] ${String(ev.done).padStart(4)}/${ev.total} ${pct.toFixed(1).padStart(5)}% | ${fmtBytes(ev.bytes).padStart(10)}/${est.padStart(10)} | ${fmtBytes(ev.speed)}/s | متبقي ${fmtDuration(ev.eta)}`;
            } else return;
            process.stdout.write('\r' + line + ' '.repeat(Math.max(0, lastLineLen - line.length)));
            lastLineLen = line.length;
          } else if (ev.type === 'done') {
            if (lastLineLen) { process.stdout.write('\n'); lastLineLen = 0; }
            log('\n✔ اكتمل التنزيل:');
            for (const f of ev.files) log('  - ' + f);
          }
        },
      });
      if (args.vidaraUpload && args.vidaraKey) {
        const videoFile = (dlResult.files || []).find((f) => /\.(mp4|ts|mkv|webm)$/i.test(f));
        if (videoFile && fs.existsSync(videoFile)) {
          let upLen = 0;
          const upRes = await uploadFileToVidara({
            apiKey: args.vidaraKey,
            filePath: videoFile,
            title: dlResult.title || path.basename(videoFile, path.extname(videoFile)),
            folderId: args.vidaraFolder,
            folderName: path.basename(path.dirname(path.dirname(videoFile))),
            onLog: (ln) => { if (upLen) { process.stdout.write('\n'); upLen = 0; } log(ln); },
            onProgress: (p) => {
              const line = `  [رفع Vidara] ${(p.percent || 0).toFixed(1).padStart(5)}% | ${fmtBytes(p.bytes)}/${fmtBytes(p.totalBytes)} | ${fmtBytes(p.speed)}/s | متبقي ${fmtDuration(p.eta)}`;
              process.stdout.write('\r' + line + ' '.repeat(Math.max(0, upLen - line.length)));
              upLen = line.length;
            },
          });
          if (upLen) process.stdout.write('\n');
          log(`  🔗 Watch: ${upRes.url}`);
          log(`  🔗 Embed: ${upRes.embedUrl}`);
          if (args.vidaraDeleteLocal) {
            fs.rmSync(videoFile, { force: true });
            log('  🧹 تم حذف النسخة المحلية بعد نجاح الرفع.');
          }
        }
      }
      return { ok: true };
    } catch (e) {
      if (lastLineLen) process.stdout.write('\n');
      lastErr = e;
      log('✖ فشل: ' + e.message);
      if (args.autoFailover && i + 1 < ordered.length) log('↻ الانتقال تلقائياً للسيرفر التالي...');
      else break;
    }
  }

  if (args.autoFailover && findYtDlp()) {
    try {
      await runYtDlpFallback({ url, outDir: args.out, title: pageInfo.title, quality: args.quality, onLog: log });
      return { ok: true };
    } catch (e) {
      lastErr = e;
    }
  }
  return { ok: false, error: lastErr ? lastErr.message : 'خطأ غير معروف' };
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (e) {
    log('خطأ: ' + e.message);
    usage();
    process.exit(2);
  }

  if (args.help) {
    usage();
    process.exit(0);
  }

  if (args.installFfmpeg) {
    await installFfmpeg({
      toolsDir: TOOLS_DIR,
      onProgress: (p) => process.stdout.write(`\r${p.message} ${Math.round(p.percent || 0)}%   `),
    });
    log('\n✔ تم تثبيت ffmpeg في tools/');
    return;
  }

  if (args.installYtdlp) {
    await installYtDlp({
      toolsDir: TOOLS_DIR,
      onProgress: (p) => process.stdout.write(`\r${p.message} ${Math.round(p.percent || 0)}%   `),
    });
    log('\n✔ تم تثبيت yt-dlp في tools/');
    return;
  }

  if (args.autopilotTest || args.autopilotArchive || args.autopilotWatch || args.autopilotAll) {
    const db = createLocalDb({ dbPath: path.join(SCRIPT_DIR, 'database.json'), legacyDir: SCRIPT_DIR });
    const getSettings = () => {
      const s = { ...(db.data.settings || {}) };
      if (process.env.VIDARA_API_KEY) s.vidaraApiKey = process.env.VIDARA_API_KEY.trim();
      if (process.env.VIDARA_API_BASE) s.vidaraApiBase = process.env.VIDARA_API_BASE.trim();
      if (process.env.AFLAM_INGEST_KEY) s.aflamIngestKey = process.env.AFLAM_INGEST_KEY.trim();
      if (process.env.AFLAM_SITE_URL) s.aflamSiteUrl = process.env.AFLAM_SITE_URL.trim();
      if (process.env.OUT_DIR) s.outDir = path.resolve(process.env.OUT_DIR.trim());
      if (args.vidaraKey) s.vidaraApiKey = args.vidaraKey.trim();
      if (args.vidaraFolder) s.vidaraFolderId = args.vidaraFolder.trim();
      return s;
    };

    let lastLineLen = 0;
    const clearProgLine = () => {
      if (lastLineLen) { process.stdout.write('\n'); lastLineLen = 0; }
    };
    const engine = createAutopilotEngine({
      db,
      getSettings,
      workDir: SCRIPT_DIR,
      onEvent: (ev) => {
        if (ev.type === 'autopilotLog' && ev.entry) {
          clearProgLine();
          const t = new Date(ev.entry.t || Date.now()).toLocaleTimeString('ar-EG');
          log(`[${t}] ${ev.entry.message}`);
        } else if (ev.type === 'autopilotProgress' && (ev.archiveWork || ev.watcherWork || ev.currentWork)) {
          const fmtPart = (label, w, ovPart) => {
            if (!w) return '';
            const p = w.progress || {};
            const pct = Math.max(0, Math.min(100, Number(p.percent) || 0));
            const barLen = 10;
            const filled = Math.round((pct / 100) * barLen);
            const bar = '█'.repeat(filled) + '░'.repeat(barLen - filled);
            const cnt = ovPart ? `${ovPart.doneWorks || 0}/${ovPart.totalWorks || '?'}` : '';
            return `${label}[${cnt}] [${bar}] ${pct.toFixed(0).padStart(3)}% ${w.stageLabel || ''}`;
          };
          let line = '';
          if (ev.archiveWork && ev.watcherWork) {
            line = `  ${fmtPart('أرشيف:', ev.archiveWork, ev.archiveOverall)}  |  ${fmtPart('مراقبة:', ev.watcherWork, ev.watcherOverall)}`;
          } else {
            const cur = ev.archiveWork || ev.watcherWork || ev.currentWork;
            const ov = ev.overall || {};
            const p = cur.progress || {};
            const pct = Math.max(0, Math.min(100, Number(p.percent) || 0));
            const barLen = 18;
            const filled = Math.round((pct / 100) * barLen);
            const bar = '█'.repeat(filled) + '░'.repeat(barLen - filled);
            const tag = cur.source === 'watcher' ? 'مراقبة' : 'أتمتة';
            line = `  [${tag} ${ov.doneWorks || 0}/${ov.totalWorks || '?'}] [${bar}] ${pct.toFixed(1).padStart(5)}% | ${cur.stageLabel || ''}`;
          }
          process.stdout.write('\r' + line + ' '.repeat(Math.max(0, lastLineLen - line.length)));
          lastLineLen = line.length;
        }
      },
      onRecordVidara: async (rec) => {
        if (!Array.isArray(db.data.vidaraUploads)) db.data.vidaraUploads = [];
        db.data.vidaraUploads.unshift(rec);
        if (db.data.vidaraUploads.length > 2000) db.data.vidaraUploads.length = 2000;
        await db.saveNow();
      },
      onRecordAflam: async (rec) => {
        if (!Array.isArray(db.data.aflamPublished)) db.data.aflamPublished = [];
        db.data.aflamPublished.unshift(rec);
        if (db.data.aflamPublished.length > 2000) db.data.aflamPublished.length = 2000;
        await db.saveNow();
      },
    });

    for (const sig of ['SIGINT', 'SIGTERM']) {
      process.on(sig, () => {
        clearProgLine();
        log('\n⏹ إيقاف آمن وحفظ database.json...');
        try { engine.shutdown(); } catch {}
        try { db.saveNowSync(); } catch {}
        process.exit(0);
      });
    }
    process.on('SIGHUP', () => {});
    process.on('uncaughtException', (err) => {
      clearProgLine();
      log(`⚠ uncaughtException (مستمر): ${err && err.message ? err.message : err}`);
      try { db.saveNowSync(); } catch {}
    });
    process.on('unhandledRejection', (reason) => {
      clearProgLine();
      log(`⚠ unhandledRejection (مستمر): ${reason && reason.message ? reason.message : reason}`);
      try { db.saveNowSync(); } catch {}
    });

    if (args.autopilotTest) {
      log('🔍 فحص جاهزية كل السيرفرات والمفاتيح...');
      const r = await engine.checkReadiness();
      log(`  deep-drama.net : ${r.deepDrama.ok ? '✓ متصل (' + r.deepDrama.source + ')' : '✖ ' + r.deepDrama.error}`);
      log(`  Vidara API     : ${r.vidara.ok ? '✓ متصل (' + (r.vidara.username || 'ok') + ')' : '✖ ' + r.vidara.error}`);
      log(`  aflam.fun      : ${r.aflam.ok ? '✓ متصل + المفتاح صحيح (' + (r.aflam.health.storageMode || '') + ')' : '✖ ' + r.aflam.error}`);
      if (r.aflamSeo) {
        log(`  SEO / Sitemaps : ${r.aflamSeo.ok ? '✓ سليم (' + r.aflamSeo.sitemapCount + ' خرائط + robots + meta)' : '⚠ ' + (r.aflamSeo.issues || []).join(' | ')}`);
      }
      log(`  ffmpeg         : ${r.ffmpeg ? '✓ جاهز' : '⚠ غير مثبت (قم بالتثبيت بـ --install-ffmpeg)'}`);
      log(`  database.json  : ✓ ${db.path}`);
      log(r.ok ? '\n✅ كل السيرفرات جاهزة 100% للتشغيل التلقائي!' : '\n⚠ يوجد سيرفر غير جاهز — راجع السطور أعلاه قبل الرفع على السيرفر.');
      process.exit(r.ok ? 0 : 1);
    }

    const commonOpts = {
      deleteLocalAfterVerify: !args.keepLocal,
      quality: args.quality,
      format: args.format,
      subMode: args.subMode,
      concurrency: args.concurrency,
      outDir: process.env.OUT_DIR ? path.resolve(process.env.OUT_DIR.trim()) : undefined,
    };

    const runArch = args.autopilotArchive || args.autopilotAll;
    const runWatch = args.autopilotWatch || args.autopilotAll;

    if (runWatch) {
      await engine.startWatcher({
        ...commonOpts,
        intervalMinutes: args.interval,
        filterKeywords: args.filter,
        excludeKeywords: args.exclude,
      });
    }
    if (runArch) {
      await engine.startArchive({
        ...commonOpts,
        category: args.category,
        limit: process.argv.includes('--limit') ? args.limit : 0,
        skipProcessed: true,
      });
    }

    if (runWatch) {
      log('♾️ المراقب الدائم 24/7 يعمل الآن — اضغط Ctrl+C للإيقاف الآمن.');
      await new Promise(() => {});
    }
    while (true) {
      const st = engine.getState();
      if (!st.archiveRunning && !st.workerActive) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    clearProgLine();
    const fin = engine.getState();
    log(`\n🏁 اكتملت أتمتة الأرشيف — مكتمل: ${fin.overall.doneWorks} | متخطّى: ${fin.overall.skippedWorks} | فشل: ${fin.overall.failedWorks}`);
    db.saveNowSync();
    process.exit(fin.overall.failedWorks > 0 ? 1 : 0);
  }

  if (args.search) {
    const res = await searchDeepDrama(args.search);
    log(`نتائج البحث عن "${args.search}" (${res.results.length}):`);
    res.results.forEach((r, i) => log(`  ${i + 1}. ${r.title}\n     ${r.url}`));
    return;
  }

  if (args.pullLinks) {
    const db = createLocalDb({ dbPath: path.join(SCRIPT_DIR, 'database.json'), legacyDir: SCRIPT_DIR });
    const txtFile = args.outTxt;
    const existing = Array.isArray(db.data.pulledLinks) ? db.data.pulledLinks : [];
    const map = new Map();
    const seenSet = new Set();
    for (const e of existing) {
      if (!e || !e.url) continue;
      map.set(e.url, e);
      seenSet.add(e.url);
      if (e.id) seenSet.add(e.id);
    }
    log(`🧲 بدء سحب لينكات ديب دراما (التصنيف: ${args.category} | الحد: ${args.limit || 'الكل'})...`);
    const res = await crawlSiteLinks({
      category: args.category,
      limit: args.limit,
      stopOnSeen: args.stopOnSeen,
      seenSet,
      onProgress: (p) => {
        process.stdout.write(`\r  صفحة ${p.page}/${p.totalPages || '?'} | تم جلب ${p.fetchedCount} (جديد: ${p.newCount} | اتسحب قبل كده: ${p.seenCount})   `);
      },
    });
    log('');
    const now = Date.now();
    const newOnes = [];
    for (const it of res.items) {
      if (it.alreadyPulled || map.has(it.url)) continue;
      const rec = { id: it.id, url: it.url, title: it.title, pulledAt: now };
      map.set(it.url, rec);
      newOnes.push(rec);
    }
    const all = [...map.values()].sort((a, b) => (b.pulledAt || 0) - (a.pulledAt || 0));
    db.data.pulledLinks = all;
    db.saveNowSync();
    const lines = [
      '# جميع لينكات المسلسلات والأفلام المسحوبة من ديب دراما',
      `# آخر تحديث: ${new Date().toLocaleString('ar-EG')} | الإجمالي: ${all.length}`,
      '',
      ...all.flatMap((e) => [`# ${e.title} | ${new Date(e.pulledAt).toLocaleString('ar-EG')}`, e.url]),
    ];
    fs.writeFileSync(txtFile, '\uFEFF' + lines.join('\n') + '\n', 'utf8');
    log(`✔ تم السحب: إجمالي ${res.items.length} | جديد: ${newOnes.length} | اتسحب قبل كده: ${res.seenCount}`);
    log(`📄 ملف اللينكات: ${txtFile} (إجمالي مسجّل: ${all.length})`);
    return;
  }

  if (args.watchSite) {
    const seen = new Set();
    let baseline = true;
    const matchFilter = (it) => {
      const hay = `${it.title || ''} ${it.excerpt || ''}`.toLowerCase();
      if (args.filter.length && !args.filter.some((k) => hay.includes(k.toLowerCase()))) return false;
      if (args.exclude.length && args.exclude.some((k) => hay.includes(k.toLowerCase()))) return false;
      return true;
    };
    log(`🌐 بدء مراقبة موقع ديب دراما كل ${args.interval} دقيقة (تنزيل تلقائي: ${args.autoDownload ? 'نعم' : 'لا'})...`);
    const tick = async () => {
      try {
        const res = await fetchSiteLatestReleases({ limit: 25 });
        const stamp = new Date().toLocaleTimeString('ar');
        if (baseline) {
          res.items.forEach((it) => { seen.add(it.id); seen.add(it.url); });
          baseline = false;
          log(`[${stamp}] تم تسجيل ${res.items.length} عمل حالي كنقطة بداية (${res.source}).`);
          return;
        }
        const fresh = res.items.filter((it) => !seen.has(it.id) && !seen.has(it.url));
        for (const it of fresh) {
          seen.add(it.id); seen.add(it.url);
          if (!matchFilter(it)) continue;
          log(`\n🆕 [${stamp}] عمل جديد: ${it.title}\n   ${it.url}`);
          if (args.autoDownload) {
            await processOneUrl(it.url, args, 0, 1).catch((e) => log('✖ ' + e.message));
          }
        }
        if (!fresh.length) log(`[${stamp}] لا توجد إضافات جديدة.`);
      } catch (e) {
        log(`⚠ خطأ أثناء الفحص: ${e.message}`);
      }
    };
    await tick();
    setInterval(tick, args.interval * 60 * 1000);
    await new Promise(() => {}); // إبقاء العملية تعمل
  }

  if (args.batch) {
    const content = fs.readFileSync(args.batch, 'utf8');
    args.urls.push(...content.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#')));
  }

  if (!args.urls.length) {
    usage();
    process.exit(2);
  }

  let targets = args.urls.map((u) => ({ url: u, epNum: null, subUrl: null, outDir: null, name: null }));
  if (args.series && args.urls.length === 1) {
    log('جاري استخراج قائمة حلقات المسلسل...');
    const s = await scrapeSeriesPage(args.urls[0]);
    const seriesFolder = path.join(args.out, sanitizeName(args.name || s.title || 'مسلسل'));
    log(`المسلسل: ${s.title} — تم العثور على ${s.episodes.length} حلقة (كل حلقة في مجلد منفصل داخل: ${seriesFolder})`);
    targets = s.episodes.map((ep) => ({
      url: ep.url,
      epNum: ep.epNum,
      subUrl: ep.subUrl || null,
      outDir: seriesFolder,
      name: sanitizeName(ep.epName || ep.title),
    }));
  }

  let okCount = 0;
  let failCount = 0;
  for (let i = 0; i < targets.length; i++) {
    try {
      const t = targets[i];
      const res = await processOneUrl(t.url, args, i, targets.length, t.epNum, t.subUrl, t.outDir, t.name);
      if (res.ok) okCount++;
      else {
        failCount++;
        if (targets.length === 1) { log('\nفشلت كل المحاولات: ' + res.error); process.exit(1); }
      }
    } catch (e) {
      failCount++;
      log(`\n✖ فشل الرابط (${targets[i].url}): ${e.message}`);
      if (targets.length === 1) process.exit(1);
    }
  }

  if (targets.length > 1) {
    log(`\n📊 ملخص الدفعة: نجح ${okCount} / فشل ${failCount} من إجمالي ${targets.length}`);
    if (failCount > 0) process.exit(1);
  }
}

main().catch((e) => {
  log('\n✖ خطأ: ' + (e && e.stack ? e.stack : e));
  process.exit(1);
});
