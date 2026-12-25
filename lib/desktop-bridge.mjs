/**
 * lib/desktop-bridge.mjs — جسر JSON-Lines خفيف بدون متصفح لواجهة سطح المكتب (Python Tkinter)
 * يستقبل أوامر JSON من stdin ويرسل استجابات وأحداث حية بصيغة JSON-Lines على stdout.
 * يتيح تشغيل الأتمتة الشاملة والمراقبة الحية 24/7 معاً بالتوازي بنفس المحرك الرسمي
 * وبنفس قاعدة البيانات المحلية database.json مع توفير مئات الميجابايت من الرام (مناسب لـ 1GB RAM).
 */
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createLocalDb } from './db.mjs';
import { createAutopilotEngine } from './autopilot.mjs';
import { createSyncEngine } from './sync-engine.mjs';
import { getVidaraUserInfo } from './vidara-upload.mjs';
import { getVoeAccountInfo } from './voe-upload.mjs';
import { getAflamHealth, testAflamConnection } from './aflam-publish.mjs';
import { cutViralClip } from './core.mjs';
import { sendTelegramMessage } from './tools-installer.mjs';

const rawStdoutWrite = process.stdout.write.bind(process.stdout);

// Ensure stdout stays strictly valid JSON-lines; redirect console noise to stderr.
const logToStderr = (...args) => {
  try {
    const msg = args
      .map((a) => (typeof a === 'string' ? a : (a && a.stack ? a.stack : JSON.stringify(a))))
      .join(' ');
    process.stderr.write(msg + '\n');
  } catch {}
};
console.log = logToStderr;
console.info = logToStderr;
console.warn = logToStderr;

function sendJson(obj) {
  try {
    rawStdoutWrite(JSON.stringify(obj) + '\n');
  } catch {}
}

const SCRIPT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function parseArgValue(flag) {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && idx + 1 < process.argv.length) return process.argv[idx + 1];
  const prefix = `${flag}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : '';
}

const dbArg = parseArgValue('--db');
const DB_FILE = dbArg ? path.resolve(dbArg) : path.join(SCRIPT_DIR, 'database.json');
const SHOULD_RESUME = process.argv.includes('--resume');

const DEFAULT_SETTINGS = {
  outDir: SCRIPT_DIR,
  quality: 'best',
  format: 'auto',
  subMode: 'soft',
  maxConcurrentJobs: 1,
  concurrency: 16,
  maxSpeedKBps: 0,
  hwAccel: 'auto',
  nameTemplate: '',
  customDomains: [],
  telegramBotToken: '',
  telegramChatId: '',
  autoClipEnabled: false,
  autoClipSeconds: 50,
  autoClipDir: '',
  autoClipWatermark: 'aflam.fun',
  desktopNotify: true,
  soundNotify: true,
  cleanSubs: true,
  subLangs: 'ar,en',
  autoTranslateSubs: true,
  subStyle: { fontName: 'Arial', fontSize: 22, primaryColor: '#FFFFFF', outline: 2, shadow: 1, marginV: 20 },
  postQueueAction: 'none',
  scheduleAt: '',
  clipboardWatch: false,
  vidaraAutoUpload: false,
  vidaraApiKey: '',
  vidaraApiBase: 'https://api.vidara.so/v1',
  vidaraFolderId: '',
  vidaraDeleteAfterUpload: false,
  voeApiKey: '',
  voeApiBase: 'https://voe.sx/api',
  voeFolderId: '',
  uploadHostMode: 'auto',
  autoMirrorVoeToVidara: true,
  autoMirrorVidaraToVoe: true,
  aflamAutoPublish: false,
  aflamDeleteAfterPublish: false,
  aflamSiteUrl: 'https://aflam.fun',
  aflamIngestKey: '',
  aflamStatus: 'published',
  theme: 'dark',
  lang: 'ar',
  desktopLang: 'en',
};

const DEFAULT_SITE_MONITOR = {
  enabled: false,
  intervalMinutes: 10,
  autoDownload: false,
  filterKeywords: [],
  excludeKeywords: [],
  quality: 'best',
  format: 'auto',
  subMode: 'soft',
  outDir: '',
  source: '',
  lastChecked: 0,
  lastError: null,
  seenIds: [],
  items: [],
  unreadCount: 0,
};

const DEFAULT_STATS = {
  totalBytes: 0,
  totalFiles: 0,
  totalDurationSec: 0,
  servers: {},
};

const db = createLocalDb({
  dbPath: DB_FILE,
  legacyDir: path.dirname(DB_FILE),
  defaults: {
    settings: DEFAULT_SETTINGS,
    siteMonitor: DEFAULT_SITE_MONITOR,
    stats: DEFAULT_STATS,
  },
});

function getSettingsEffective() {
  const s = { ...(db.data.settings || {}) };
  if (process.env.VIDARA_API_KEY && !s.vidaraApiKey) s.vidaraApiKey = process.env.VIDARA_API_KEY.trim();
  if (process.env.VIDARA_API_BASE && !s.vidaraApiBase) s.vidaraApiBase = process.env.VIDARA_API_BASE.trim();
  if (process.env.VOE_API_KEY && !s.voeApiKey) s.voeApiKey = process.env.VOE_API_KEY.trim();
  if (process.env.VOE_API_BASE && !s.voeApiBase) s.voeApiBase = process.env.VOE_API_BASE.trim();
  if (process.env.AFLAM_INGEST_KEY && !s.aflamIngestKey) s.aflamIngestKey = process.env.AFLAM_INGEST_KEY.trim();
  if (process.env.AFLAM_SITE_URL && !s.aflamSiteUrl) s.aflamSiteUrl = process.env.AFLAM_SITE_URL.trim();
  if (process.env.OUT_DIR && !s.outDir) s.outDir = path.resolve(process.env.OUT_DIR.trim());
  return s;
}

const recordAflamHelper = async (rec) => {
  if (!Array.isArray(db.data.aflamPublished)) db.data.aflamPublished = [];
  db.data.aflamPublished.unshift(rec);
  if (db.data.aflamPublished.length > 2000) db.data.aflamPublished.length = 2000;
  await db.saveNow();
};

const syncEngine = createSyncEngine({
  db,
  getSettings: getSettingsEffective,
  onEvent: (event) => sendJson({ type: 'event', event }),
  onRecordAflam: recordAflamHelper,
});

const engine = createAutopilotEngine({
  db,
  getSettings: getSettingsEffective,
  syncEngine,
  workDir: SCRIPT_DIR,
  onEvent: (event) => sendJson({ type: 'event', event }),
  onRecordVidara: async (rec) => {
    if (!Array.isArray(db.data.vidaraUploads)) db.data.vidaraUploads = [];
    db.data.vidaraUploads.unshift(rec);
    if (db.data.vidaraUploads.length > 2000) db.data.vidaraUploads.length = 2000;
    await db.saveNow();
  },
  onRecordAflam: recordAflamHelper,
  onSendTelegram: async ({ botToken, chatId, text }) => {
    if (typeof sendTelegramMessage === 'function') {
      return sendTelegramMessage({ botToken, chatId, text });
    }
    const url = `https://api.telegram.org/bot${encodeURIComponent(botToken)}/sendMessage`;
    await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML', disable_web_page_preview: true }),
      signal: AbortSignal.timeout(10000),
    });
  },
});

syncEngine.setMirrorHooks({
  enqueueVoeMirror: engine.enqueueVoeMirror,
  enqueueVidaraMirror: engine.enqueueVidaraMirror,
  getQueueCounts: engine.getMirrorQueueCounts,
  triggerMirrors: () => {
    engine.runVoeMirrorNow();
    engine.runVidaraMirrorNow();
  },
});

if (SHOULD_RESUME) {
  engine.resumeOnBoot();
}

const ALLOWED_SETTING_KEYS = [
  'outDir',
  'quality',
  'format',
  'subMode',
  'subLangs',
  'autoTranslateSubs',
  'cleanSubs',
  'concurrency',
  'maxSpeedKBps',
  'hwAccel',
  'nameTemplate',
  'customDomains',
  'vidaraApiKey',
  'vidaraApiBase',
  'vidaraFolderId',
  'vidaraAutoUpload',
  'vidaraDeleteAfterUpload',
  'voeApiKey',
  'voeApiBase',
  'voeFolderId',
  'uploadHostMode',
  'autoMirrorVoeToVidara',
  'autoMirrorVidaraToVoe',
  'aflamSiteUrl',
  'aflamIngestKey',
  'aflamStatus',
  'aflamAutoPublish',
  'aflamDeleteAfterPublish',
  'telegramBotToken',
  'telegramChatId',
  'autoClipEnabled',
  'autoClipSeconds',
  'autoClipDir',
  'autoClipWatermark',
  'desktopNotify',
  'soundNotify',
  'theme',
  'lang',
  'desktopLang',
];

function sanitizeSettingsUpdate(params = {}) {
  if (!params || typeof params !== 'object') return {};
  const next = {};
  for (const key of ALLOWED_SETTING_KEYS) {
    if (!(key in params)) continue;
    const val = params[key];
    if (key === 'concurrency') {
      next[key] = Math.max(1, Math.min(32, Number(val) || 16));
    } else if (key === 'autoClipSeconds') {
      next[key] = Math.max(15, Math.min(120, Math.round(Number(val) || 50)));
    } else if (key === 'maxSpeedKBps') {
      next[key] = Math.max(0, Number(val) || 0);
    } else if (key === 'customDomains') {
      if (Array.isArray(val)) {
        next[key] = val.map((d) => String(d || '').trim()).filter(Boolean);
      } else {
        next[key] = String(val || '')
          .split(/[,،\n]+/)
          .map((d) => d.trim())
          .filter(Boolean);
      }
    } else if (
      key === 'autoTranslateSubs' ||
      key === 'cleanSubs' ||
      key === 'vidaraAutoUpload' ||
      key === 'vidaraDeleteAfterUpload' ||
      key === 'autoMirrorVoeToVidara' ||
      key === 'autoMirrorVidaraToVoe' ||
      key === 'aflamAutoPublish' ||
      key === 'aflamDeleteAfterPublish' ||
      key === 'autoClipEnabled' ||
      key === 'desktopNotify' ||
      key === 'soundNotify'
    ) {
      next[key] = !!val;
    } else {
      next[key] = val === null || val === undefined ? '' : String(val).trim();
    }
  }
  return next;
}

function getRecentHistory() {
  const ap = db.data.autopilot || {};
  const processedMap = ap.processedUrls && typeof ap.processedUrls === 'object' ? ap.processedUrls : {};
  const processedList = Object.entries(processedMap)
    .map(([url, rec]) => ({ url, ...(rec && typeof rec === 'object' ? rec : {}) }))
    .sort((a, b) => (Number(b.completedAt) || 0) - (Number(a.completedAt) || 0))
    .slice(0, 50);

  return {
    aflamPublished: Array.isArray(db.data.aflamPublished) ? db.data.aflamPublished.slice(0, 50) : [],
    vidaraUploads: Array.isArray(db.data.vidaraUploads) ? db.data.vidaraUploads.slice(0, 50) : [],
    processedUrls: processedList,
    pulledLinksCount: Array.isArray(db.data.pulledLinks) ? db.data.pulledLinks.length : 0,
    stats: db.data.stats || {},
    autopilotStats: ap.stats || {},
    processedCount: Object.keys(processedMap).length,
    processedEpisodesCount: ap.processedEpisodes && typeof ap.processedEpisodes === 'object'
      ? Object.keys(ap.processedEpisodes).length
      : 0,
    dbMeta: db.getMeta(),
  };
}

let shuttingDown = false;
function gracefulExit(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  try { engine.shutdown(); } catch {}
  try { db.saveNowSync(); } catch {}
  setTimeout(() => process.exit(code), 30).unref?.();
}

function buildDbInfo() {
  const ap = db.data.autopilot || {};
  const s = db.data.settings || {};
  return {
    dbPath: db.path,
    dbMeta: db.getMeta(),
    hasVidaraKey: !!(s.vidaraApiKey && String(s.vidaraApiKey).trim()),
    hasVoeKey: !!(s.voeApiKey && String(s.voeApiKey).trim()),
    hasAflamKey: !!(s.aflamIngestKey && String(s.aflamIngestKey).trim()),
    processedCount: ap.processedUrls && typeof ap.processedUrls === 'object'
      ? Object.keys(ap.processedUrls).length
      : 0,
    processedEpisodesCount: ap.processedEpisodes && typeof ap.processedEpisodes === 'object'
      ? Object.keys(ap.processedEpisodes).length
      : 0,
    archiveWasRunning: !!(ap.archive && ap.archive.running),
    arabseedWasRunning: !!(ap.arabseed && ap.arabseed.running),
    watcherWasEnabled: !!(ap.watcher && ap.watcher.enabled),
  };
}

function mergeArrayUnique(existing = [], incoming = [], keyFn) {
  const out = [];
  const seen = new Set();
  for (const item of [...(Array.isArray(incoming) ? incoming : []), ...(Array.isArray(existing) ? existing : [])]) {
    if (!item || typeof item !== 'object') continue;
    const k = keyFn(item);
    if (k && seen.has(k)) continue;
    if (k) seen.add(k);
    out.push(item);
    if (out.length >= 2000) break;
  }
  return out;
}

async function handleCommand(msg) {
  const id = msg && msg.id;
  const cmd = msg && msg.cmd;
  const params = (msg && msg.params && typeof msg.params === 'object') ? msg.params : {};

  try {
    let data = null;
    switch (cmd) {
      case 'ping':
        data = { pong: true, time: Date.now(), pid: process.pid };
        break;

      case 'getDbInfo':
        data = buildDbInfo();
        break;

      case 'importDb': {
        let rawText = '';
        if (params.filePath) {
          const targetPath = path.resolve(String(params.filePath));
          if (!fs.existsSync(targetPath)) {
            throw new Error(`ملف JSON غير موجود: ${targetPath}`);
          }
          rawText = fs.readFileSync(targetPath, 'utf8');
        } else if (typeof params.jsonText === 'string' && params.jsonText.trim()) {
          rawText = params.jsonText;
        } else {
          throw new Error('لم يتم تحديد ملف أو محتوى JSON للاستيراد والدمج');
        }

        let parsed;
        try {
          parsed = JSON.parse(rawText);
        } catch {
          throw new Error('ملف النسخة الاحتياطية ليس بصيغة JSON صالحة');
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('بنية ملف قاعدة البيانات غير صالحة');
        }

        // Preserve & merge vidaraUploads and aflamPublished instead of overwriting them
        if (Array.isArray(parsed.vidaraUploads)) {
          parsed.vidaraUploads = mergeArrayUnique(
            db.data.vidaraUploads,
            parsed.vidaraUploads,
            (x) => x.filecode || x.embedUrl || x.url || x.localPath || '',
          );
        }
        if (Array.isArray(parsed.aflamPublished)) {
          parsed.aflamPublished = mergeArrayUnique(
            db.data.aflamPublished,
            parsed.aflamPublished,
            (x) => `${x.slug || x.title || ''}#${x.epNum || ''}|${x.embedUrl || ''}`,
          );
        }

        const resImp = await db.importJson(parsed);
        data = {
          ok: !!resImp.ok,
          ...buildDbInfo(),
          state: engine.getState(),
          settings: db.data.settings || {},
        };
        break;
      }

      case 'getState':
        data = {
          state: engine.getState(),
          stats: db.data.stats || {},
          dbMeta: db.getMeta(),
        };
        break;

      case 'getSettings':
        data = { settings: db.data.settings || {}, dbMeta: db.getMeta() };
        break;

      case 'saveSettings': {
        const prevVidaraKey = String((db.data.settings && db.data.settings.vidaraApiKey) || '').trim();
        const prevVoeKey = String((db.data.settings && db.data.settings.voeApiKey) || '').trim();
        const patch = sanitizeSettingsUpdate(params);
        db.data.settings = {
          ...DEFAULT_SETTINGS,
          ...(db.data.settings || {}),
          ...patch,
          subStyle: {
            ...DEFAULT_SETTINGS.subStyle,
            ...((db.data.settings && db.data.settings.subStyle) || {}),
          },
        };
        await db.saveNow();
        const nextVidaraKey = String((db.data.settings && db.data.settings.vidaraApiKey) || '').trim();
        const nextVoeKey = String((db.data.settings && db.data.settings.voeApiKey) || '').trim();
        if (nextVidaraKey && nextVidaraKey !== prevVidaraKey) {
          await engine.onVidaraKeyChanged();
        }
        if (nextVoeKey && nextVoeKey !== prevVoeKey) {
          await engine.onVoeKeyChanged();
        } else {
          engine.refreshAfterSettings();
        }
        data = {
          ok: true,
          settings: db.data.settings,
          state: engine.getState(),
          dbMeta: db.getMeta(),
        };
        break;
      }

      case 'saveAutopilotConfig':
        data = await engine.saveConfig(params);
        break;

      case 'checkReadiness':
        data = await engine.checkReadiness();
        break;

      case 'testVidara': {
        const s = getSettingsEffective();
        const apiKey = String(params.apiKey !== undefined ? params.apiKey : s.vidaraApiKey || '').trim();
        const apiBase = String(params.apiBase !== undefined ? params.apiBase : (s.vidaraApiBase || 'https://api.vidara.so/v1')).trim();
        const u = await getVidaraUserInfo(apiKey, { apiBase, signal: AbortSignal.timeout(12000) });
        data = {
          ok: true,
          username: u.username || '',
          videosTotal: u.videos_total ?? null,
          storageLeft: u.storage_left ?? null,
        };
        break;
      }

      case 'testVoe': {
        const s = getSettingsEffective();
        const apiKey = String(params.apiKey !== undefined ? params.apiKey : s.voeApiKey || '').trim();
        const apiBase = String(params.apiBase !== undefined ? params.apiBase : (s.voeApiBase || 'https://voe.sx/api')).trim();
        const u = await getVoeAccountInfo(apiKey, { apiBase, signal: AbortSignal.timeout(12000) });
        data = {
          ok: true,
          email: u.email || u.username || '',
          storageUsed: u.storage_used ?? null,
        };
        break;
      }

      case 'testAflam': {
        const s = getSettingsEffective();
        const siteUrl = String(params.siteUrl !== undefined ? params.siteUrl : (s.aflamSiteUrl || 'https://aflam.fun')).trim();
        const ingestKey = String(params.ingestKey !== undefined ? params.ingestKey : (s.aflamIngestKey || '')).trim();
        const [health, auth] = await Promise.all([
          getAflamHealth({ siteUrl }),
          testAflamConnection({ siteUrl, ingestKey }),
        ]);
        data = {
          ok: !!(health.ok && auth.ok),
          siteUrl,
          health,
          auth,
          error: !health.ok ? health.error : (!auth.ok ? auth.error : null),
        };
        break;
      }

      case 'startArchive':
        data = await engine.startArchive(params);
        break;

      case 'cleanupDisk':
        data = await engine.cleanupDisk({ force: true });
        break;

      case 'cutClip': {
        const s = getSettingsEffective();
        data = await cutViralClip({
          inputPath: params.inputPath,
          outDir: params.outDir || s.autoClipDir || path.join(s.outDir || SCRIPT_DIR, 'clips'),
          title: params.title || '',
          slug: params.slug || '',
          durationSec: params.durationSec ?? s.autoClipSeconds ?? 50,
          watermarkText: params.watermarkText ?? s.autoClipWatermark ?? 'aflam.fun',
        });
        break;
      }

      case 'pauseArchive':
        data = engine.pauseArchive();
        break;

      case 'resumeArchive':
        data = engine.resumeArchive();
        break;

      case 'stopArchive':
        data = engine.stopArchive();
        break;

      case 'startArabseed':
        data = await engine.startArabseed(params);
        break;

      case 'pauseArabseed':
        data = engine.pauseArabseed();
        break;

      case 'resumeArabseed':
        data = engine.resumeArabseed();
        break;

      case 'stopArabseed':
        data = engine.stopArabseed();
        break;

      case 'startWatcher':
        data = await engine.startWatcher(params);
        break;

      case 'stopWatcher':
        data = await engine.stopWatcher();
        break;

      case 'checkWatcherNow':
        data = await engine.checkWatcherNow();
        break;

      case 'startBoth': {
        const archiveOpts = (params.archive && typeof params.archive === 'object') ? params.archive : {};
        const watcherOpts = (params.watcher && typeof params.watcher === 'object') ? params.watcher : {};
        data = await engine.startBoth(archiveOpts, watcherOpts);
        break;
      }

      case 'stopAll':
        data = await engine.stopAll();
        break;

      case 'resetProcessed':
        data = await engine.resetProcessed();
        break;

      case 'resetDailyUsage':
        data = await engine.resetDailyUsage();
        break;

      case 'runVidaraMirrorNow':
        data = engine.runVidaraMirrorNow();
        break;

      case 'runVoeMirrorNow':
        data = engine.runVoeMirrorNow();
        break;

      case 'getRecentHistory':
        data = getRecentHistory();
        break;

      case 'getSyncState':
        data = { state: syncEngine.getState() };
        break;

      case 'saveSyncConfig':
        data = await syncEngine.saveConfig(params);
        break;

      case 'runSync':
        data = await syncEngine.runSync(params);
        break;

      case 'stopSync':
        data = syncEngine.stopSync();
        break;

      case 'shutdown':
        sendJson({ type: 'response', id, ok: true, data: { shuttingDown: true } });
        gracefulExit(0);
        return;

      default:
        throw new Error(`أمر غير معروف: ${String(cmd)}`);
    }

    sendJson({ type: 'response', id, ok: true, data });
  } catch (e) {
    sendJson({
      type: 'response',
      id,
      ok: false,
      error: e && e.message ? e.message : String(e),
    });
  }
}

process.on('uncaughtException', (err) => {
  logToStderr('[bridge uncaughtException]', err && err.stack ? err.stack : err);
  try { db.saveNowSync(); } catch {}
});
process.on('unhandledRejection', (reason) => {
  logToStderr('[bridge unhandledRejection]', reason && reason.stack ? reason.stack : reason);
  try { db.saveNowSync(); } catch {}
});
process.on('SIGHUP', () => {});
process.on('SIGINT', () => gracefulExit(0));
process.on('SIGTERM', () => gracefulExit(0));

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = String(line || '').trim();
  if (!trimmed) return;
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    sendJson({ type: 'response', id: null, ok: false, error: 'Invalid JSON line' });
    return;
  }
  handleCommand(parsed);
});
rl.on('close', () => gracefulExit(0));

sendJson({
  type: 'ready',
  pid: process.pid,
  nodeVersion: process.version,
  dbPath: db.path,
  resumedOnBoot: SHOULD_RESUME,
  hasVidaraKey: !!(db.data.settings && db.data.settings.vidaraApiKey && String(db.data.settings.vidaraApiKey).trim()),
  hasAflamKey: !!(db.data.settings && db.data.settings.aflamIngestKey && String(db.data.settings.aflamIngestKey).trim()),
  processedCount: db.data.autopilot && db.data.autopilot.processedUrls
    ? Object.keys(db.data.autopilot.processedUrls).length
    : 0,
  processedEpisodesCount: db.data.autopilot && db.data.autopilot.processedEpisodes
    ? Object.keys(db.data.autopilot.processedEpisodes).length
    : 0,
  state: engine.getState(),
  syncState: syncEngine.getState(),
  stats: db.data.stats || {},
  dbMeta: db.getMeta(),
});
