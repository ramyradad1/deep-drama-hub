#!/usr/bin/env node
/**
 * gui.mjs — الخادم المحلي لمركز التنزيل والمشاهدة (Deep Drama Media Hub v3.0)
 * خادم HTTP محلي بدون أي مكتبات خارجية + بث LAN للموبايل/الشاشة الذكية مع QR Code.
 *
 * التشغيل: node gui.mjs   (أو انقر على «تشغيل-الواجهة.bat» أو «تشغيل-صامت.vbs»)
 */
import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  getPageInfo,
  fetchDdEpsData,
  ensureBilingualMetadata,
  resolveCandidate,
  getStreamInfo,
  runDownload,
  findFfmpeg,
  findFfprobe,
  findYtDlp,
  detectGpuEncoder,
  getFreeDiskSpace,
  runYtDlpFallback,
  fmtBytes,
  fmtDuration,
  orderCandidates,
  sanitizeName,
  SCRIPT_DIR,
} from './lib/core.mjs';
import {
  searchDeepDrama,
  scrapeSeriesPage,
  fetchSiteLatestReleases,
  fetchSiteCategories,
  crawlSiteLinks,
  DEFAULT_DOMAINS,
} from './lib/scraper.mjs';
import {
  scanLibrary,
  streamMediaFile,
  srtToVtt,
  shiftSubtitleTimestamps,
  cleanArabicSubtitle,
  generateM3uPlaylist,
  generateThumbnail,
  getLanAddresses,
} from './lib/library.mjs';
import { generateQrSvg } from './lib/qr.mjs';
import {
  installFfmpeg,
  installYtDlp,
  sendTelegramMessage,
  runPostQueueAction,
  readClipboardText,
} from './lib/tools-installer.mjs';
import {
  getVidaraUserInfo,
  listVidaraFolders,
  uploadFileToVidara,
  normalizeVidaraUrls,
} from './lib/vidara-upload.mjs';
import {
  getVoeAccountInfo,
  uploadFileToVoe,
} from './lib/voe-upload.mjs';
import {
  mapCategoriesForAflam,
  makeAflamSlug,
  testAflamConnection,
  publishToAflam,
  verifyAflamPublished,
} from './lib/aflam-publish.mjs';
import { createAutopilotEngine } from './lib/autopilot.mjs';
import { createSyncEngine } from './lib/sync-engine.mjs';
import { createLocalDb } from './lib/db.mjs';
import {
  oscarSearch,
  oscarDetail,
  pickOscarEpisodes,
  buildOscarQueueInputs,
} from './lib/oscar.mjs';

const HOST = process.env.HOST || '127.0.0.1';
const BASE_PORT = Number(process.env.PORT) || 17321;
const BUILD_ID = '3.10-oscar-tv';
const STARTED_AT = Date.now();
let PORT = BASE_PORT;
let triedReplaceStale = false;
const NO_OPEN = process.argv.includes('--no-open');
const GUI_HTML = path.join(SCRIPT_DIR, 'gui.html');
const TOOLS_DIR = path.join(SCRIPT_DIR, 'tools');
const UPLOADS_DIR = path.join(SCRIPT_DIR, '.uploads');

const DB_FILE = path.join(SCRIPT_DIR, 'database.json');
const PULLED_TXT_FILE = path.join(SCRIPT_DIR, 'pulled-links.txt');
const VIDARA_UPLOADS_TXT = path.join(SCRIPT_DIR, 'vidara-uploads.txt');
const AFLAM_PUB_TXT = path.join(SCRIPT_DIR, 'aflam-published.txt');

const jobs = new Map(); // legacy single-job SSE
const pageCache = new Map();

/* ---------------- قاعدة البيانات المحلية الموحّدة (database.json) ---------------- */

const DEFAULT_SETTINGS = {
  outDir: process.cwd(),
  maxConcurrentJobs: 1,
  concurrency: 16,
  maxSpeedKBps: 0,
  hwAccel: 'auto',
  nameTemplate: '',
  customDomains: [],
  telegramBotToken: '',
  telegramChatId: '',
  desktopNotify: true,
  soundNotify: true,
  cleanSubs: true,
  subLangs: 'ar,en', // 'ar,en' | 'ar' | 'en' | 'all'
  autoTranslateSubs: true,
  subStyle: { fontName: 'Arial', fontSize: 22, primaryColor: '#FFFFFF', outline: 2, shadow: 1, marginV: 20 },
  postQueueAction: 'none', // 'none' | 'sleep' | 'shutdown'
  scheduleAt: '', // ISO or datetime-local string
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
  theme: 'dark', // 'dark' | 'amoled' | 'light'
  lang: 'ar', // 'ar' | 'en'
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
  legacyDir: SCRIPT_DIR,
  defaults: {
    settings: DEFAULT_SETTINGS,
    siteMonitor: DEFAULT_SITE_MONITOR,
    stats: DEFAULT_STATS,
  },
});

if (db.migratedFrom.length > 0) {
  console.log(`🗄️ تم ترحيل ${db.migratedFrom.length} ملف قديم إلى database.json (النسخة الأصلية في .legacy-backup/)`);
}
if (db.recoveredFromBackup) {
  console.log('🗄️ تم استرداد database.json تلقائياً من النسخة الاحتياطية .bak');
}

/* -------------------------- الإعدادات والإحصائيات والمراقبة -------------------------- */

let settings = db.data.settings;
let watchlist = db.data.watchlist;
let watchProgress = db.data.watchProgress;
let vidaraUploads = db.data.vidaraUploads;
let aflamPublished = db.data.aflamPublished;
let stats = db.data.stats;
let siteMonitor = db.data.siteMonitor;

// إصلاح تلقائي لأي روابط Vidara مكرّرة البادئة في database.json (مثل https://vidaraa.cc/e/https://vidara.to/e/...)
(() => {
  let fixedCount = 0;
  const fixUrl = (u) => {
    const s = String(u || '').trim();
    if (!/^https?:\/\/[^/]+\/(?:e|v|embed)\/https?:\/\//i.test(s)) return s;
    const norm = normalizeVidaraUrls(s, s);
    return /\/v\//i.test(s.replace(/\/(e|v)\/https?:.*/i, '/$1/')) ? norm.watchUrl : norm.embedUrl;
  };
  for (const v of vidaraUploads) {
    if (!v) continue;
    const norm = normalizeVidaraUrls(v.filecode || v.embedUrl || v.url, v.url || v.embedUrl);
    if (norm.filecode && (v.filecode !== norm.filecode || v.embedUrl !== norm.embedUrl || v.url !== norm.watchUrl)) {
      v.filecode = norm.filecode;
      v.url = norm.watchUrl;
      v.embedUrl = norm.embedUrl;
      fixedCount++;
    }
  }
  for (const a of aflamPublished) {
    if (!a || !a.embedUrl) continue;
    const next = fixUrl(a.embedUrl);
    if (next && next !== a.embedUrl) { a.embedUrl = next; fixedCount++; }
  }
  if (db.data.queue && Array.isArray(db.data.queue.items)) {
    for (const q of db.data.queue.items) {
      if (q && q.result && q.result.vidara) {
        const vv = q.result.vidara;
        const norm = normalizeVidaraUrls(vv.filecode || vv.embedUrl || vv.url, vv.url || vv.embedUrl);
        if (norm.filecode && (vv.filecode !== norm.filecode || vv.embedUrl !== norm.embedUrl || vv.url !== norm.watchUrl)) {
          vv.filecode = norm.filecode;
          vv.url = norm.watchUrl;
          vv.embedUrl = norm.embedUrl;
          fixedCount++;
        }
      }
    }
  }
  if (fixedCount > 0) {
    try { db.saveNowSync(); } catch {}
    console.log(`🔧 تم إصلاح ${fixedCount} رابط Vidara مكرّر البادئة في database.json تلقائياً`);
  }
})();

function syncRefsFromDb() {
  settings = db.data.settings;
  watchlist = db.data.watchlist;
  watchProgress = db.data.watchProgress;
  vidaraUploads = db.data.vidaraUploads;
  aflamPublished = db.data.aflamPublished;
  stats = db.data.stats;
  siteMonitor = db.data.siteMonitor;
}

async function recordAflamPublish(entry) {
  const rec = {
    slug: entry.slug,
    seriesUrl: entry.seriesUrl,
    title: entry.title || '',
    category: entry.category || '',
    tags: Array.isArray(entry.tags) ? entry.tags : [],
    epNum: entry.epNum ?? null,
    embedUrl: entry.embedUrl || '',
    publishedAt: entry.publishedAt || Date.now(),
  };
  aflamPublished.unshift(rec);
  if (aflamPublished.length > 2000) aflamPublished.length = 2000;
  try {
    await db.saveNow();

    const lines = [
      '# الأعمال المنشورة تلقائياً على aflam.fun',
      `# آخر تحديث: ${new Date().toLocaleString('ar-EG')} | العدد: ${aflamPublished.length}`,
      '',
    ];
    for (const a of aflamPublished) {
      const dt = a.publishedAt ? new Date(a.publishedAt).toLocaleString('ar-EG') : '';
      const epStr = a.epNum ? ` (الحلقة ${a.epNum})` : '';
      lines.push(`# ${String(a.title || '').replace(/[\r\n]+/g, ' ')}${epStr} | [${a.category}] | ${dt}`);
      lines.push(`URL: ${a.seriesUrl}`);
      if (a.embedUrl) lines.push(`Embed: ${a.embedUrl}`);
      lines.push('');
    }
    const tmpTxt = AFLAM_PUB_TXT + '.tmp';
    await fsp.writeFile(tmpTxt, '\uFEFF' + lines.join('\n'), 'utf8');
    await fsp.rename(tmpTxt, AFLAM_PUB_TXT);
  } catch {}
  return rec;
}

async function recordVidaraUpload(entry) {
  const rec = {
    filecode: entry.filecode,
    videoId: entry.videoId ?? null,
    url: entry.url,
    embedUrl: entry.embedUrl,
    title: entry.title || '',
    localPath: entry.localPath || '',
    uploadedAt: entry.uploadedAt || Date.now(),
  };
  vidaraUploads.unshift(rec);
  if (vidaraUploads.length > 2000) vidaraUploads.length = 2000;
  try {
    await db.saveNow();

    const lines = [
      '# روابط الحلقات المرفوعة على Vidara',
      `# آخر تحديث: ${new Date().toLocaleString('ar-EG')} | العدد: ${vidaraUploads.length}`,
      '',
    ];
    for (const u of vidaraUploads) {
      const dt = u.uploadedAt ? new Date(u.uploadedAt).toLocaleString('ar-EG') : '';
      lines.push(`# ${String(u.title || '').replace(/[\r\n]+/g, ' ')} | ${dt}`);
      lines.push(`Watch: ${u.url}`);
      lines.push(`Embed: ${u.embedUrl}`);
      lines.push('');
    }
    const tmpTxt = VIDARA_UPLOADS_TXT + '.tmp';
    await fsp.writeFile(tmpTxt, '\uFEFF' + lines.join('\n'), 'utf8');
    await fsp.rename(tmpTxt, VIDARA_UPLOADS_TXT);
  } catch {}
  return rec;
}

const toolStatus = { ffmpeg: null, ytdlp: null };

function recordServerStat(kind, ok) {
  const k = kind || 'unknown';
  if (!stats.servers[k]) stats.servers[k] = { ok: 0, fail: 0 };
  if (ok) stats.servers[k].ok++;
  else stats.servers[k].fail++;
  db.save();
}

/* -------------------------- إدارة قائمة الانتظار المتعددة -------------------------- */

const queueState = {
  paused: false,
  items: [],
  activeJobs: new Map(), // itemId -> { controller, pauseRequested }
  subscribers: new Set(),
  hadActiveWork: false,
};

function sanitizeItemForWire(item) {
  return {
    id: item.id,
    url: item.url,
    title: item.title || '',
    title_en: item.title_en || '',
    seriesTitle: item.seriesTitle || '',
    synopsis: item.synopsis || '',
    synopsis_ar: item.synopsis_ar || item.synopsis || '',
    synopsis_en: item.synopsis_en || '',
    categories: Array.isArray(item.categories) ? item.categories : [],
    poster: item.poster || '',
    epNum: item.epNum ?? null,
    serverId: item.serverId || 'auto',
    serverLabel: item.serverLabel || '',
    outDir: item.outDir || settings.outDir || process.cwd(),
    name: item.name || '',
    nameTemplate: item.nameTemplate || '',
    format: item.format || 'auto',
    videoPreset: item.videoPreset || 'original',
    hwAccel: item.hwAccel || settings.hwAccel || 'auto',
    quality: item.quality || 'best',
    subMode: item.subMode || 'soft',
    subLangs: item.subLangs || settings.subLangs || 'ar,en',
    autoTranslateSubs: item.autoTranslateSubs !== undefined ? !!item.autoTranslateSubs : settings.autoTranslateSubs !== false,
    cleanSubs: item.cleanSubs !== undefined ? !!item.cleanSubs : !!settings.cleanSubs,
    subOffsetMs: Number(item.subOffsetMs) || 0,
    customSubPath: item.customSubPath || '',
    directSubUrl: item.directSubUrl || '',
    subStyle: item.subStyle || settings.subStyle,
    clipStart: item.clipStart || '',
    clipEnd: item.clipEnd || '',
    maxSpeedKBps: Number(item.maxSpeedKBps) || 0,
    concurrency: item.concurrency || Number(settings.concurrency) || 16,
    autoFailover: item.autoFailover !== false,
    vidaraAutoUpload: item.vidaraAutoUpload !== undefined ? !!item.vidaraAutoUpload : !!settings.vidaraAutoUpload,
    aflamAutoPublish: item.aflamAutoPublish !== undefined ? !!item.aflamAutoPublish : !!settings.aflamAutoPublish,
    aflamDeleteAfterPublish: item.aflamDeleteAfterPublish !== undefined ? !!item.aflamDeleteAfterPublish : !!settings.aflamDeleteAfterPublish,
    fresh: !!item.fresh,
    status: item.status,
    stage: item.stage || '',
    stageText: item.stageText || '',
    progress: item.progress || null,
    logs: (item.logs || []).slice(-120),
    result: item.result || null,
    error: item.error || null,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
}

function saveQueue() {
  db.data.queue = {
    paused: queueState.paused,
    items: queueState.items.map((it) => ({
      ...sanitizeItemForWire(it),
      logs: (it.logs || []).slice(-30),
    })),
  };
  db.save();
}

function loadQueue() {
  const data = db.data.queue;
  if (!data) return;
  queueState.paused = !!data.paused;
  if (Array.isArray(data.items)) {
    queueState.items = data.items
      .filter((it) => it && it.id && it.url)
      .map((it) => ({
        ...it,
        status: it.status === 'running' ? 'paused' : it.status,
        stageText: it.status === 'running' ? 'توقّف بسبب إغلاق البرنامج — اضغط استكمال' : it.stageText || '',
        logs: Array.isArray(it.logs) ? it.logs : [],
      }));
  } else {
    queueState.items = [];
  }
}

function broadcastQueue(evt) {
  const line = `data: ${JSON.stringify(evt)}\n\n`;
  for (const res of queueState.subscribers) {
    try { res.write(line); } catch {}
  }
}

function broadcastQueueSnapshot() {
  broadcastQueue({
    type: 'snapshot',
    paused: queueState.paused,
    activeCount: queueState.activeJobs.size,
    items: queueState.items.map(sanitizeItemForWire),
  });
}

function makeQueueItem(input = {}) {
  const url = String(input.url || '').trim();
  if (!url) throw new Error('الرابط فارغ');
  const validSubModes = ['soft', 'hard', 'external', 'none'];
  const subMode = validSubModes.includes(input.subMode)
    ? input.subMode
    : input.subs === false
      ? 'none'
      : 'soft';
  const validFormats = ['auto', 'ts', 'mp4', 'mp3', 'm4a'];
  const format = validFormats.includes(input.format) ? input.format : 'auto';
  const validPresets = ['original', 'h265', 'mobile720'];
  const videoPreset = validPresets.includes(input.videoPreset) ? input.videoPreset : 'original';
  const validSubLangs = ['ar,en', 'ar', 'en', 'all'];
  const subLangs = validSubLangs.includes(String(input.subLangs || '').trim().toLowerCase())
    ? String(input.subLangs).trim().toLowerCase()
    : (validSubLangs.includes(String(settings.subLangs || '').trim().toLowerCase()) ? String(settings.subLangs).trim().toLowerCase() : 'ar,en');
  const autoTranslateSubs = input.autoTranslateSubs !== undefined ? !!input.autoTranslateSubs : settings.autoTranslateSubs !== false;
  const now = Date.now();
  return {
    id: randomUUID(),
    url,
    title: String(input.title || '').trim(),
    title_en: String(input.title_en || '').trim(),
    seriesTitle: String(input.seriesTitle || '').trim(),
    synopsis: String(input.synopsis || '').trim(),
    synopsis_ar: String(input.synopsis_ar || input.synopsis || '').trim(),
    synopsis_en: String(input.synopsis_en || '').trim(),
    categories: Array.isArray(input.categories) ? input.categories.map((c) => String(c || '').trim()).filter(Boolean) : [],
    poster: String(input.poster || '').trim(),
    epNum: input.epNum !== undefined && input.epNum !== null && input.epNum !== '' ? Number(input.epNum) : null,
    serverId: String(input.serverId || 'auto').trim() || 'auto',
    serverLabel: String(input.serverLabel || '').trim(),
    outDir: input.outDir && String(input.outDir).trim() ? path.resolve(String(input.outDir).trim()) : settings.outDir || process.cwd(),
    name: String(input.name || '').trim(),
    nameTemplate: input.nameTemplate !== undefined ? String(input.nameTemplate).trim() : settings.nameTemplate || '',
    format,
    videoPreset,
    hwAccel: input.hwAccel || settings.hwAccel || 'auto',
    quality: String(input.quality || 'best').trim() || 'best',
    subMode,
    subLangs,
    autoTranslateSubs,
    cleanSubs: input.cleanSubs !== undefined ? !!input.cleanSubs : !!settings.cleanSubs,
    subOffsetMs: Number(input.subOffsetMs) || 0,
    customSubPath: String(input.customSubPath || '').trim(),
    directSubUrl: String(input.directSubUrl || '').trim(),
    subStyle: input.subStyle || settings.subStyle,
    clipStart: String(input.clipStart || '').trim(),
    clipEnd: String(input.clipEnd || '').trim(),
    maxSpeedKBps: input.maxSpeedKBps !== undefined ? Number(input.maxSpeedKBps) || 0 : Number(settings.maxSpeedKBps) || 0,
    concurrency: Math.max(1, Math.min(32, parseInt(input.concurrency, 10) || Number(settings.concurrency) || 16)),
    autoFailover: input.autoFailover !== false,
    vidaraAutoUpload: input.vidaraAutoUpload !== undefined ? !!input.vidaraAutoUpload : !!settings.vidaraAutoUpload,
    aflamAutoPublish: input.aflamAutoPublish !== undefined ? !!input.aflamAutoPublish : !!settings.aflamAutoPublish,
    aflamDeleteAfterPublish: input.aflamDeleteAfterPublish !== undefined ? !!input.aflamDeleteAfterPublish : !!settings.aflamDeleteAfterPublish,
    fresh: !!input.fresh,
    status: 'queued',
    stage: '',
    stageText: 'في الانتظار',
    progress: null,
    logs: [],
    result: null,
    error: null,
    createdAt: now,
    updatedAt: now,
  };
}

function pushItemLog(item, message) {
  item.logs.push(String(message));
  if (item.logs.length > 250) item.logs.splice(0, item.logs.length - 250);
  item.updatedAt = Date.now();
  broadcastQueue({ type: 'log', id: item.id, message: String(message) });
}

function isStrictlyInside(childPath, parentPath) {
  if (!childPath || !parentPath) return false;
  const rel = path.relative(path.resolve(parentPath), path.resolve(childPath));
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

async function cleanupDownloadedLocalFiles(result, baseOutDir = '') {
  const deleted = { deletedFiles: 0, removedDirs: [] };
  if (!result || typeof result !== 'object') return deleted;

  const baseCandidates = [
    baseOutDir ? path.resolve(baseOutDir) : '',
    settings.outDir ? path.resolve(settings.outDir) : '',
    path.resolve(SCRIPT_DIR),
    path.resolve(process.cwd()),
  ].filter(Boolean);
  const protectedRoots = new Set(baseCandidates.map((p) => p.toLowerCase()));

  const files = Array.isArray(result.files) ? result.files : [];
  for (const fp of files) {
    if (!fp) continue;
    try {
      await fsp.rm(fp, { force: true });
      deleted.deletedFiles++;
    } catch {}
  }

  const targetDir = result.folder || result.dir || (files[0] ? path.dirname(files[0]) : '');
  if (!targetDir) return deleted;
  const resolvedDir = path.resolve(targetDir);
  if (protectedRoots.has(resolvedDir.toLowerCase())) return deleted;
  if (!baseCandidates.some((b) => isStrictlyInside(resolvedDir, b))) return deleted;

  try {
    await fsp.rm(path.join(resolvedDir, 'thumb.jpg'), { force: true });
  } catch {}
  try {
    const entries = await fsp.readdir(resolvedDir);
    if (entries.length === 0) {
      await fsp.rmdir(resolvedDir);
      deleted.removedDirs.push(resolvedDir);
      const parentDir = path.dirname(resolvedDir);
      if (
        !protectedRoots.has(parentDir.toLowerCase()) &&
        baseCandidates.some((b) => isStrictlyInside(parentDir, b))
      ) {
        const parentEntries = await fsp.readdir(parentDir);
        if (parentEntries.length === 0) {
          await fsp.rmdir(parentDir);
          deleted.removedDirs.push(parentDir);
        }
      }
    }
  } catch {}
  return deleted;
}

async function runSingleQueueItem(item) {
  const controller = new AbortController();
  const entry = { controller, pauseRequested: false };
  queueState.activeJobs.set(item.id, entry);
  queueState.hadActiveWork = true;

  item.status = 'running';
  item.error = null;
  item.stage = 'resolve';
  item.stageText = 'جاري قراءة الرابط...';
  item.updatedAt = Date.now();
  saveQueue();
  broadcastQueue({ type: 'item', item: sanitizeItemForWire(item) });

  try {
    // فحص المساحة الفاضية على القرص قبل البدء
    const disk = await getFreeDiskSpace(item.outDir);
    if (disk && disk.freeBytes < 500 * 1024 * 1024) {
      pushItemLog(item, `⚠ تحذير: المساحة المتبقية على القرص قليلة جداً (${fmtBytes(disk.freeBytes)})`);
    }

    const pageInfo = await getPageInfo(item.url, controller.signal, { customDomains: settings.customDomains });
    if (pageInfo.title && !item.title) item.title = pageInfo.title;
    if (pageInfo.poster && !item.poster) item.poster = pageInfo.poster;
    if (pageInfo.synopsis && !item.synopsis) item.synopsis = pageInfo.synopsis;
    if (pageInfo.synopsis_ar && !item.synopsis_ar) item.synopsis_ar = pageInfo.synopsis_ar;
    if (pageInfo.synopsis_en && !item.synopsis_en) item.synopsis_en = pageInfo.synopsis_en;
    if (pageInfo.title_en && !item.title_en) item.title_en = pageInfo.title_en;
    if (Array.isArray(pageInfo.categories) && pageInfo.categories.length && (!item.categories || !item.categories.length)) {
      item.categories = pageInfo.categories;
    }

    // تفكيك المسلسل متعدد الحلقات تلقائياً — كل حلقة في مجلد منفصل باسمها
    const shouldExpandDdEps =
      pageInfo.ddEps &&
      (Number(pageInfo.ddEps.count) > 1 || (pageInfo.ddEps.cloud || pageInfo.ddEps.url)) &&
      (item.serverId === 'auto' || item.serverId === 'ddeps' || !pageInfo.candidates.some((c) => c.kind !== 'ddeps'));

    if (shouldExpandDdEps) {
      pushItemLog(item, '🎬 تم اكتشاف مسلسل متعدد الحلقات — جاري جلب قائمة الحلقات...');
      const epsData = await fetchDdEpsData(pageInfo.ddEps, pageInfo.pageUrl, controller.signal);
      if (epsData.episodes.length > 1) {
        const seriesName = sanitizeName(item.name || epsData.title || pageInfo.title || 'مسلسل');
        const seriesFolder = path.join(item.outDir, seriesName);
        const parentIdx = queueState.items.findIndex((x) => x.id === item.id);
        const children = [];
        for (const ep of epsData.episodes) {
          if (queueState.items.some((x) => x.url === ep.src && (x.status === 'queued' || x.status === 'running'))) continue;
          const epFolderName = sanitizeName(ep.epFolder || `الحلقة ${String(ep.epNum).padStart(2, '0')}`);
          children.push(
            makeQueueItem({
              url: ep.src,
              title: ep.title,
              title_en: item.title_en || pageInfo.title_en || '',
              seriesTitle: seriesName,
              synopsis: item.synopsis || pageInfo.synopsis || '',
              synopsis_ar: item.synopsis_ar || pageInfo.synopsis_ar || item.synopsis || pageInfo.synopsis || '',
              synopsis_en: item.synopsis_en || pageInfo.synopsis_en || '',
              categories: (item.categories && item.categories.length) ? item.categories : (pageInfo.categories || []),
              name: epFolderName,
              epNum: ep.epNum,
              poster: item.poster || pageInfo.poster || '',
              serverId: 'auto',
              outDir: seriesFolder,
              nameTemplate: '',
              format: item.format,
              videoPreset: item.videoPreset,
              hwAccel: item.hwAccel,
              quality: item.quality,
              subMode: item.subMode,
              subLangs: item.subLangs,
              autoTranslateSubs: item.autoTranslateSubs,
              cleanSubs: item.cleanSubs,
              subOffsetMs: item.subOffsetMs,
              subStyle: item.subStyle,
              directSubUrl: ep.subUrl || '',
              maxSpeedKBps: item.maxSpeedKBps,
              concurrency: item.concurrency,
              autoFailover: item.autoFailover,
              vidaraAutoUpload: item.vidaraAutoUpload,
              aflamAutoPublish: item.aflamAutoPublish,
              fresh: item.fresh,
            }),
          );
        }
        if (parentIdx >= 0) queueState.items.splice(parentIdx + 1, 0, ...children);
        else queueState.items.push(...children);

        item.status = 'done';
        item.stage = 'done';
        item.title = seriesName;
        item.stageText = `تم تفكيك المسلسل إلى ${children.length} حلقة (كل حلقة في مجلد باسمها) ✓`;
        item.result = { folder: seriesFolder, title: seriesName, files: [], size: 0, quality: `${children.length} حلقة` };
        item.progress = { percent: 100 };
        item.updatedAt = Date.now();
        pushItemLog(item, `✓ تمت إضافة ${children.length} حلقة داخل: ${seriesFolder}`);
        return;
      }
    }

    const ordered = orderCandidates(pageInfo.candidates, item.serverId, item.autoFailover).filter((c) => c.kind !== 'ddeps');

    let lastErr = null;
    let completedResult = null;
    let lastProgressBroadcast = 0;

    for (let i = 0; i < ordered.length; i++) {
      const cand = ordered[i];
      if (controller.signal.aborted) throw new Error('تم الإلغاء');
      item.serverLabel = cand.label;
      pushItemLog(item, `▶ تجربة السيرفر: ${cand.label} [${cand.id}]`);
      broadcastQueue({ type: 'item', item: sanitizeItemForWire(item) });

      try {
        completedResult = await runDownload({
          pageInfo,
          candidate: cand,
          outDir: item.outDir,
          name: item.name || null,
          nameTemplate: item.nameTemplate || '',
          epNum: item.epNum,
          format: item.format,
          videoPreset: item.videoPreset,
          hwAccel: item.hwAccel || settings.hwAccel || 'auto',
          quality: item.quality,
          subMode: item.subMode,
          subLangs: item.subLangs || settings.subLangs || 'ar,en',
          autoTranslateSubs: item.autoTranslateSubs !== undefined ? !!item.autoTranslateSubs : settings.autoTranslateSubs !== false,
          subStyle: item.subStyle || settings.subStyle,
          cleanSubs: item.cleanSubs,
          subOffsetMs: item.subOffsetMs,
          customSubPath: item.customSubPath,
          directSubUrl: item.directSubUrl,
          synopsisAr: item.synopsis_ar || pageInfo.synopsis_ar || item.synopsis || pageInfo.synopsis || '',
          synopsisEn: item.synopsis_en || pageInfo.synopsis_en || '',
          titleEn: item.title_en || pageInfo.title_en || '',
          clipStart: item.clipStart,
          clipEnd: item.clipEnd,
          maxSpeedKBps: item.maxSpeedKBps || settings.maxSpeedKBps || 0,
          concurrency: item.concurrency,
          fresh: item.fresh,
          signal: controller.signal,
          onEvent: (ev) => {
            if (ev.type === 'log') {
              pushItemLog(item, ev.message);
            } else if (ev.type === 'status') {
              item.stage = ev.stage || item.stage;
              item.stageText = ev.message || item.stageText;
              if (ev.title && !item.title) item.title = ev.title;
              if (ev.stage === 'info' && ev.quality) item.stageText = `${ev.message} — ${ev.quality}`;
              item.updatedAt = Date.now();
              broadcastQueue({
                type: 'status',
                id: item.id,
                stage: item.stage,
                stageText: item.stageText,
                title: item.title,
                serverLabel: item.serverLabel,
              });
            } else if (ev.type === 'progress') {
              item.progress = ev;
              item.stage = ev.stage || item.stage;
              if (ev.stage === 'download' && ev.doneDuration !== undefined && ev.duration) {
                item.stageText = `جاري التنزيل — ${fmtDuration(ev.doneDuration)} من ${fmtDuration(ev.duration)}`;
              } else if (ev.stage === 'convert') {
                item.stageText = `جاري المعالجة — ${(ev.percent || 0).toFixed(1)}%`;
              }
              const now = Date.now();
              if (ev.percent >= 100 || now - lastProgressBroadcast >= 250) {
                lastProgressBroadcast = now;
                item.updatedAt = now;
                broadcastQueue({ type: 'progress', id: item.id, progress: ev, stageText: item.stageText });
              }
            }
          },
        });
        recordServerStat(cand.kind, true);
        item.fresh = false;
        break;
      } catch (e) {
        if (controller.signal.aborted || /تم الإلغاء/.test(e.message || '')) throw e;
        recordServerStat(cand.kind, false);
        lastErr = e;
        pushItemLog(item, `✖ فشل (${cand.label}): ${e.message}`);
        if (i + 1 < ordered.length && item.autoFailover) {
          pushItemLog(item, `↻ انتقال تلقائي إلى السيرفر التالي: ${ordered[i + 1].label}`);
        }
      }
    }

    // حل احتياطي بـ yt-dlp إن فشل كل شيء
    if (!completedResult && findYtDlp() && item.autoFailover) {
      try {
        completedResult = await runYtDlpFallback({
          url: item.url,
          outDir: item.outDir,
          title: item.name || item.title || pageInfo.title,
          quality: item.quality,
          subMode: item.subMode || 'soft',
          subLangs: item.subLangs || settings.subLangs || 'ar,en',
          signal: controller.signal,
          onLog: (ln) => pushItemLog(item, ln),
        });
        recordServerStat('yt-dlp', true);
      } catch (e) {
        if (controller.signal.aborted || /تم الإلغاء/.test(e.message || '')) throw e;
        recordServerStat('yt-dlp', false);
        lastErr = e;
      }
    }

    if (!completedResult) throw lastErr || new Error('فشلت كل السيرفرات المتاحة');

    // الرفع التلقائي على Vidara / VOE.sx فور انتهاء التنزيل (مع تحويل تلقائي ونسخ مزدوج)
    const vidaraKey = String(settings.vidaraApiKey || '').trim();
    const voeKey = String(settings.voeApiKey || '').trim();
    const hostMode = String(settings.uploadHostMode || 'auto').trim().toLowerCase();
    const canUseVidara = !!vidaraKey && hostMode !== 'voe';
    const canUseVoe = !!voeKey && hostMode !== 'vidara';
    const shouldAutoUpload = (item.vidaraAutoUpload || settings.vidaraAutoUpload) && (canUseVidara || canUseVoe);
    const mainVideoFile = (completedResult.files || []).find((f) => /\.(mp4|ts|mkv|webm)$/i.test(f));
    if (shouldAutoUpload && mainVideoFile && fs.existsSync(mainVideoFile)) {
      item.stage = 'upload';
      item.stageText = 'جاري الرفع التلقائي (Vidara / VOE)...';
      item.progress = { stage: 'upload', bytes: 0, totalBytes: completedResult.size || 0, percent: 0, speed: 0, eta: 0 };
      broadcastQueue({ type: 'status', id: item.id, stage: 'upload', stageText: item.stageText, title: item.title, serverLabel: item.serverLabel });
      try {
        const epDir = path.dirname(mainVideoFile);
        const parentDir = path.dirname(epDir);
        const folderName =
          path.resolve(parentDir) !== path.resolve(settings.outDir || '') && path.basename(parentDir)
            ? path.basename(parentDir)
            : completedResult.title || item.title || '';
        const uploadTitle = item.title || completedResult.title || path.basename(mainVideoFile, path.extname(mainVideoFile));
        const makeProg = (label) => {
          let lastTick = 0;
          return (p) => {
            item.progress = p;
            item.stageText = `جاري الرفع على ${label} — ${(p.percent || 0).toFixed(1)}%`;
            const now = Date.now();
            if (p.percent >= 100 || now - lastTick >= 250) {
              lastTick = now;
              broadcastQueue({ type: 'progress', id: item.id, progress: p, stageText: item.stageText });
            }
          };
        };

        let upRes = null;
        let vidMirrorRes = null;
        let voeMirrorRes = null;
        let vidaraHitLimit = false;
        let shouldQueueVidaraMirror = false;

        if (canUseVidara) {
          try {
            upRes = await uploadFileToVidara({
              apiKey: vidaraKey,
              apiBase: settings.vidaraApiBase || undefined,
              filePath: mainVideoFile,
              title: uploadTitle,
              folderId: settings.vidaraFolderId || '',
              folderName,
              signal: controller.signal,
              onLog: (ln) => pushItemLog(item, ln),
              onProgress: makeProg('Vidara'),
            });
            upRes.provider = 'vidara';
            completedResult.vidara = upRes;
            await recordVidaraUpload({ ...upRes, provider: 'vidara', localPath: mainVideoFile });
            pushItemLog(item, `🔗 Vidara Embed: ${upRes.embedUrl}`);
          } catch (ve) {
            if (controller.signal.aborted || /تم الإلغاء/.test(ve.message || '')) throw ve;
            const vMsg = String(ve.message || ve);
            if (/429|limit|quota/i.test(vMsg)) vidaraHitLimit = true;
            if (!canUseVoe) throw ve;
            pushItemLog(item, `↪ تعذّر الرفع على Vidara (${vMsg.slice(0, 100)}) — التحويل التلقائي إلى VOE.sx...`);
          }
        }

        if (!upRes && canUseVoe) {
          upRes = await uploadFileToVoe({
            apiKey: voeKey,
            apiBase: settings.voeApiBase || undefined,
            filePath: mainVideoFile,
            title: uploadTitle,
            folderId: settings.voeFolderId || '',
            signal: controller.signal,
            onLog: (ln) => pushItemLog(item, ln),
            onProgress: makeProg('VOE.sx'),
          });
          upRes.provider = 'voe';
          completedResult.voe = upRes;
          await recordVidaraUpload({ ...upRes, provider: 'voe', localPath: mainVideoFile });
          pushItemLog(item, `🔗 VOE Embed: ${upRes.embedUrl}`);
          if (settings.autoMirrorVoeToVidara !== false && canUseVidara) {
            shouldQueueVidaraMirror = true;
          }
        } else if (upRes && upRes.provider === 'vidara' && settings.autoMirrorVidaraToVoe !== false && voeKey) {
          try {
            pushItemLog(item, '🔁 جاري رفع نسخة مطابقة على VOE.sx...');
            voeMirrorRes = await uploadFileToVoe({
              apiKey: voeKey,
              apiBase: settings.voeApiBase || undefined,
              filePath: mainVideoFile,
              title: uploadTitle,
              folderId: settings.voeFolderId || '',
              signal: controller.signal,
              onLog: (ln) => pushItemLog(item, ln),
            });
            voeMirrorRes.provider = 'voe';
            completedResult.voe = voeMirrorRes;
            await recordVidaraUpload({ ...voeMirrorRes, provider: 'voe', localPath: mainVideoFile });
            pushItemLog(item, `✅ تم الرفع المزدوج على Vidara + VOE.sx!`);
          } catch (me) {
            if (controller.signal.aborted || /تم الإلغاء/.test(me.message || '')) throw me;
            pushItemLog(item, `⚠ تعذّر النسخ على VOE.sx: ${String(me.message || me).slice(0, 100)}`);
          }
        }

        const primaryProvider = upRes.provider === 'voe' ? 'voe' : 'vidara';
        const primaryServerName = primaryProvider === 'voe' ? 'VOE' : 'Vidara';
        const primaryEmbedUrl = vidMirrorRes ? vidMirrorRes.embedUrl : upRes.embedUrl;
        const episodeServers = vidMirrorRes
          ? [
              { name: 'Vidara', provider: 'vidara', type: 'embed', url: vidMirrorRes.embedUrl, priority: 1 },
              { name: 'VOE', provider: 'voe', type: 'embed', url: upRes.embedUrl, priority: 2 },
            ]
          : voeMirrorRes
            ? [
                { name: 'Vidara', provider: 'vidara', type: 'embed', url: upRes.embedUrl, priority: 1 },
                { name: 'VOE', provider: 'voe', type: 'embed', url: voeMirrorRes.embedUrl, priority: 2 },
              ]
            : [
                { name: primaryServerName, provider: primaryProvider, type: 'embed', url: upRes.embedUrl, priority: 1 },
              ];

        // النشر التلقائي على aflam.fun فور نجاح الرفع على Vidara أو VOE
        const shouldPublishAflam = (item.aflamAutoPublish || settings.aflamAutoPublish) && settings.aflamIngestKey && settings.aflamSiteUrl;
        const wantDeleteAfterPublish = !!(item.aflamDeleteAfterPublish || settings.aflamDeleteAfterPublish);
        const wantDeleteAfterUpload = !!settings.vidaraDeleteAfterUpload;

        if (wantDeleteAfterUpload && (!wantDeleteAfterPublish || !shouldPublishAflam)) {
          await cleanupDownloadedLocalFiles(completedResult, item.outDir);
          completedResult.localDeleted = true;
          pushItemLog(item, `🧹 تم حذف النسخة المحلية بعد نجاح الرفع على ${primaryServerName}.`);
        }

        if (shouldPublishAflam) {
          try {
            const rawSeriesTitle = item.seriesTitle || completedResult.title || item.title || 'مسلسل';
            const bi = await ensureBilingualMetadata(
              {
                title: rawSeriesTitle,
                title_ar: item.title_ar || pageInfo.title_ar || rawSeriesTitle,
                title_en: item.title_en || pageInfo.title_en || completedResult.title_en || '',
                synopsis: item.synopsis || pageInfo.synopsis || '',
                synopsis_ar: item.synopsis_ar || pageInfo.synopsis_ar || item.synopsis || pageInfo.synopsis || completedResult.synopsis_ar || '',
                synopsis_en: item.synopsis_en || pageInfo.synopsis_en || completedResult.synopsis_en || '',
              },
              controller.signal,
            );
            const seriesTitle = bi.title_ar || rawSeriesTitle;
            const mapped = mapCategoriesForAflam(item.categories || pageInfo.categories || [], seriesTitle);
            const epNum = item.epNum || 1;
            const epTitle = item.epNum ? `الحلقة ${String(epNum).padStart(2, '0')}` : seriesTitle;
            const pubRes = await publishToAflam({
              siteUrl: settings.aflamSiteUrl,
              ingestKey: settings.aflamIngestKey,
              status: settings.aflamStatus || 'published',
              signal: controller.signal,
              onLog: (ln) => pushItemLog(item, ln),
              series: {
                slug: makeAflamSlug(seriesTitle),
                title_ar: seriesTitle,
                title_en: bi.title_en || '',
                synopsis_ar: bi.synopsis_ar || '',
                synopsis_en: bi.synopsis_en || '',
                poster_url: item.poster || pageInfo.poster || '',
                backdrop_url: item.poster || pageInfo.poster || '',
                category: mapped.category,
                tags: mapped.tags,
                audio_type: mapped.audio_type,
                ...(pageInfo.year ? { year: Number(pageInfo.year) } : {}),
                ...(pageInfo.rating ? { rating: Number(pageInfo.rating) } : {}),
              },
              episode: {
                episode_number: epNum,
                title_ar: epTitle,
                duration_sec: Math.max(1, Math.round(completedResult.duration || 180)),
                hls_url: primaryEmbedUrl,
                subtitle_ar_url: (completedResult.subtitleUrls && completedResult.subtitleUrls.ar) || '',
                subtitle_en_url: (completedResult.subtitleUrls && completedResult.subtitleUrls.en) || '',
                servers: episodeServers,
              },
            });
            completedResult.aflam = pubRes;
            await recordAflamPublish({ ...pubRes, title: seriesTitle, epNum, embedUrl: primaryEmbedUrl });
            if (shouldQueueVidaraMirror && !vidaraHitLimit) {
              autopilot.enqueueVidaraMirror({
                key: `${pubRes.slug}#ep=${epNum}`,
                slug: pubRes.slug,
                seriesTitle,
                titleEn: bi.title_en || '',
                synopsisAr: bi.synopsis_ar || '',
                synopsisEn: bi.synopsis_en || '',
                poster: item.poster || pageInfo.poster || '',
                category: mapped.category,
                tags: mapped.tags,
                audio_type: mapped.audio_type,
                epNum,
                epTitleAr: epTitle,
                epFolder: epTitle,
                durationSec: Math.max(1, Math.round(completedResult.duration || 180)),
                voeFilecode: upRes.filecode,
                voeEmbedUrl: upRes.embedUrl,
                sourceUrl: item.url,
                year: Number(pageInfo.year) || new Date().getFullYear(),
                subtitleArUrl: (completedResult.subtitleUrls && completedResult.subtitleUrls.ar) || '',
                subtitleEnUrl: (completedResult.subtitleUrls && completedResult.subtitleUrls.en) || '',
                status: settings.aflamStatus || 'published',
                queuedAt: Date.now(),
                retries: 0,
              });
              pushItemLog(item, '🔁 تمت جدولة النسخ التلقائي إلى Vidara.');
            }
            if ((wantDeleteAfterPublish || wantDeleteAfterUpload) && !completedResult.localDeleted) {
              const ver = await verifyAflamPublished({
                siteUrl: settings.aflamSiteUrl,
                slug: pubRes.slug,
                epNum,
                embedUrl: primaryEmbedUrl,
                status: settings.aflamStatus || 'published',
                signal: controller.signal,
                onLog: (ln) => pushItemLog(item, ln),
              });
              if (ver.ok && ver.verified) {
                await cleanupDownloadedLocalFiles(completedResult, item.outDir);
                completedResult.localDeleted = true;
                pushItemLog(item, `🧹 تم حذف النسخة المحلية تلقائياً بعد نجاح الرفع والنشر والتحقق على aflam.fun (محفوظ على ${primaryServerName}).`);
              } else {
                completedResult.aflamVerifyError = ver.error || 'تعذّر التحقق';
                pushItemLog(item, `⚠ لم يتم حذف الملف المحلي لأن التحقق على aflam.fun لم ينجح: ${completedResult.aflamVerifyError}`);
              }
            }
          } catch (pe) {
            if (controller.signal.aborted || /تم الإلغاء/.test(pe.message || '')) throw pe;
            completedResult.aflamError = pe.message || String(pe);
            pushItemLog(item, `⚠ فشل النشر على aflam.fun (النسخة المحلية محفوظة): ${completedResult.aflamError}`);
          }
        }
      } catch (e) {
        if (controller.signal.aborted || /تم الإلغاء/.test(e.message || '')) throw e;
        completedResult.vidaraError = e.message || String(e);
        pushItemLog(item, `⚠ فشل الرفع (الملف محفوظ محلياً): ${completedResult.vidaraError}`);
      }
    }

    item.status = 'done';
    item.stage = 'done';
    item.stageText = completedResult.aflam
      ? `اكتمل التنزيل والرفع والنشر على aflam.fun ✓${completedResult.localDeleted ? ' (تم تنظيف النسخة المحلية)' : ''}`
      : (completedResult.vidara || completedResult.voe)
        ? `اكتمل التنزيل والرفع (${completedResult.vidara && completedResult.voe ? 'Vidara + VOE' : completedResult.vidara ? 'Vidara' : 'VOE'}) ✓${completedResult.localDeleted ? ' (تم تنظيف النسخة المحلية)' : ''}`
        : 'اكتمل التنزيل بنجاح ✓';
    item.result = completedResult;
    if (completedResult.title && !item.title) item.title = completedResult.title;
    item.progress = { ...(item.progress || {}), percent: 100 };
    item.updatedAt = Date.now();

    if (!completedResult.skipped) {
      stats.totalFiles++;
      stats.totalBytes += Number(completedResult.size) || 0;
      stats.totalDurationSec += Number(completedResult.duration) || 0;
      db.save();
    }

    if (settings.telegramBotToken && settings.telegramChatId) {
      const vidaraText = completedResult.vidara
        ? `\n☁️ Vidara: ${completedResult.vidara.url}\nEmbed: ${completedResult.vidara.embedUrl}`
        : '';
      const aflamText = completedResult.aflam ? `\n🚀 aflam.fun: ${completedResult.aflam.seriesUrl}` : '';
      sendTelegramMessage({
        botToken: settings.telegramBotToken,
        chatId: settings.telegramChatId,
        text: `✅ <b>اكتمل التنزيل</b>\n${item.title || item.url}\nالحجم: ${fmtBytes(completedResult.size || 0)}\nالجودة: ${completedResult.quality || '—'}${vidaraText}${aflamText}`,
      }).catch(() => {});
    }
  } catch (e) {
    const isAbort = controller.signal.aborted || /تم الإلغاء/.test(e.message || '');
    if (isAbort && entry.pauseRequested) {
      item.status = 'paused';
      item.stage = 'paused';
      item.stageText = 'متوقف مؤقتاً (الأجزاء محفوظة)';
      pushItemLog(item, '⏸ تم إيقاف المهمة مؤقتاً — يمكنك الاستكمال في أي وقت.');
    } else if (isAbort) {
      item.status = 'cancelled';
      item.stage = 'cancelled';
      item.stageText = 'تم الإلغاء';
      pushItemLog(item, 'تم إلغاء المهمة — الأجزاء المحمّلة محفوظة.');
    } else {
      item.status = 'failed';
      item.stage = 'failed';
      item.error = e.message || String(e);
      item.stageText = 'فشل التنزيل';
      pushItemLog(item, '✖ ' + item.error);
      if (settings.telegramBotToken && settings.telegramChatId) {
        sendTelegramMessage({
          botToken: settings.telegramBotToken,
          chatId: settings.telegramChatId,
          text: `❌ <b>فشل التنزيل</b>\n${item.title || item.url}\nالسبب: ${item.error}`,
        }).catch(() => {});
      }
    }
    item.updatedAt = Date.now();
  } finally {
    queueState.activeJobs.delete(item.id);
    saveQueue();
    broadcastQueue({ type: 'item', item: sanitizeItemForWire(item) });

    if (!queueState.paused) {
      setImmediate(() => processQueue());
    }
    // فحص اكتمال القائمة بالكامل لتنفيذ إجراء ما بعد التنزيل
    if (queueState.hadActiveWork && queueState.activeJobs.size === 0 && !queueState.items.some((x) => x.status === 'queued')) {
      queueState.hadActiveWork = false;
      const doneCount = queueState.items.filter((x) => x.status === 'done').length;
      const failCount = queueState.items.filter((x) => x.status === 'failed').length;
      broadcastQueue({ type: 'queueFinished', doneCount, failCount });
      if (settings.telegramBotToken && settings.telegramChatId) {
        sendTelegramMessage({
          botToken: settings.telegramBotToken,
          chatId: settings.telegramChatId,
          text: `🏁 <b>انتهت قائمة التنزيل</b>\nمكتمل: ${doneCount} | فشل: ${failCount}`,
        }).catch(() => {});
      }
      if (settings.postQueueAction === 'sleep' || settings.postQueueAction === 'shutdown') {
        const act = settings.postQueueAction;
        settings.postQueueAction = 'none';
        db.save();
        runPostQueueAction(act);
      }
    }
  }
}

function processQueue() {
  if (queueState.paused) return;
  const maxConc = Math.max(1, Math.min(3, Number(settings.maxConcurrentJobs) || 1));
  while (queueState.activeJobs.size < maxConc) {
    const next = queueState.items.find((x) => x.status === 'queued');
    if (!next) break;
    runSingleQueueItem(next);
  }
}

loadQueue();

/* -------------------------- الجدولة وفحص قائمة المراقبة -------------------------- */

setInterval(() => {
  if (!settings.scheduleAt) return;
  const target = new Date(settings.scheduleAt).getTime();
  if (Number.isFinite(target) && Date.now() >= target) {
    settings.scheduleAt = '';
    db.save();
    queueState.paused = false;
    saveQueue();
    broadcastQueue({ type: 'queueState', paused: false });
    processQueue();
  }
}, 10000).unref();

async function checkWatchlist() {
  const newlyFound = [];
  for (const entry of watchlist) {
    try {
      const info = await scrapeSeriesPage(entry.url);
      const seen = new Set(entry.seenUrls || []);
      const fresh = info.episodes.filter((ep) => !seen.has(ep.url));
      entry.title = info.title || entry.title;
      entry.poster = info.poster || entry.poster;
      entry.totalEpisodes = info.episodes.length;
      entry.lastChecked = Date.now();
      if (fresh.length) {
        entry.seenUrls = [...new Set([...(entry.seenUrls || []), ...fresh.map((e) => e.url)])];
        newlyFound.push({ series: entry.title, count: fresh.length });
        if (entry.autoDownload) {
          for (const ep of fresh) {
            queueState.items.push(
              makeQueueItem({
                url: ep.url,
                title: ep.title,
                poster: entry.poster,
                epNum: ep.epNum,
                outDir: entry.outDir || settings.outDir,
                quality: entry.quality || 'best',
                format: entry.format || 'auto',
                subMode: entry.subMode || 'soft',
              }),
            );
          }
          saveQueue();
          broadcastQueueSnapshot();
          processQueue();
        }
        if (settings.telegramBotToken && settings.telegramChatId) {
          sendTelegramMessage({
            botToken: settings.telegramBotToken,
            chatId: settings.telegramChatId,
            text: `🔔 <b>حلقات جديدة متاحة</b>\n${entry.title}: ${fresh.length} حلقة جديدة`,
          }).catch(() => {});
        }
      }
    } catch {}
  }
  db.save();
  return newlyFound;
}

setInterval(() => {
  if (watchlist.length) checkWatchlist().catch(() => {});
}, 30 * 60 * 1000).unref();

/* -------------------------- مراقبة الموقع نفسه (أحدث الإضافات) -------------------------- */

let siteMonitorTimer = null;
let siteMonitorChecking = false;

function normalizeKeywordList(input) {
  if (Array.isArray(input)) return input.map((s) => String(s || '').trim()).filter(Boolean);
  return String(input || '')
    .split(/[,،\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function matchesMonitorFilters(item, filterKeywords = [], excludeKeywords = []) {
  const hay = `${item.title || ''} ${item.excerpt || ''}`.toLowerCase();
  const inc = normalizeKeywordList(filterKeywords).map((k) => k.toLowerCase());
  const exc = normalizeKeywordList(excludeKeywords).map((k) => k.toLowerCase());
  if (inc.length && !inc.some((k) => hay.includes(k))) return false;
  if (exc.length && exc.some((k) => hay.includes(k))) return false;
  return true;
}

async function checkSiteMonitor({ isManual = false } = {}) {
  if (siteMonitorChecking) return { ok: false, busy: true, error: 'الفحص جارٍ بالفعل' };
  siteMonitorChecking = true;
  try {
    const domain = (settings.customDomains && settings.customDomains[0]) || DEFAULT_DOMAINS[0];
    const data = await fetchSiteLatestReleases({ domain, limit: 25 });
    const fetched = Array.isArray(data.items) ? data.items : [];
    siteMonitor.source = data.source || '';
    siteMonitor.lastChecked = Date.now();
    siteMonitor.lastError = null;

    const seenSet = new Set(siteMonitor.seenIds || []);
    const isBaseline = seenSet.size === 0;

    if (isBaseline) {
      siteMonitor.seenIds = [...new Set(fetched.flatMap((it) => [it.id, it.url].filter(Boolean)))].slice(-1000);
      siteMonitor.items = fetched.map((it) => ({ ...it, isNew: false, discoveredAt: Date.now() })).slice(0, 80);
      db.save();
      return { ok: true, isBaseline: true, source: data.source, newItems: [], total: fetched.length };
    }

    const brandNew = [];
    const notifiedNew = [];
    for (const it of fetched) {
      if (seenSet.has(it.id) || seenSet.has(it.url)) continue;
      seenSet.add(it.id);
      seenSet.add(it.url);
      const matched = matchesMonitorFilters(it, siteMonitor.filterKeywords, siteMonitor.excludeKeywords);
      const rec = { ...it, isNew: matched, matched, discoveredAt: Date.now(), autoQueued: false };
      brandNew.push(rec);
      if (matched) {
        notifiedNew.push(rec);
        if (siteMonitor.autoDownload) {
          const exists = queueState.items.some((x) => x.url === it.url && (x.status === 'queued' || x.status === 'running'));
          if (!exists) {
            queueState.items.push(
              makeQueueItem({
                url: it.url,
                title: it.title,
                poster: it.poster || '',
                outDir: siteMonitor.outDir || settings.outDir,
                quality: siteMonitor.quality || 'best',
                format: siteMonitor.format || 'auto',
                subMode: siteMonitor.subMode || 'soft',
              }),
            );
            rec.autoQueued = true;
          }
        }
      }
    }

    if (brandNew.length) {
      siteMonitor.seenIds = [...seenSet].slice(-1000);
      siteMonitor.items = [...brandNew, ...(siteMonitor.items || [])].slice(0, 80);
      if (notifiedNew.some((x) => x.autoQueued)) {
        saveQueue();
        broadcastQueueSnapshot();
        processQueue();
      }
    }

    if (notifiedNew.length) {
      siteMonitor.unreadCount = (siteMonitor.unreadCount || 0) + notifiedNew.length;
      broadcastQueue({
        type: 'siteNew',
        newItems: notifiedNew,
        unreadCount: siteMonitor.unreadCount,
        source: data.source,
      });
      if (settings.telegramBotToken && settings.telegramChatId) {
        const lines = notifiedNew
          .slice(0, 8)
          .map((x) => `• ${x.title}${x.autoQueued ? ' (تمت إضافته للقائمة)' : ''}\n${x.url}`)
          .join('\n\n');
        sendTelegramMessage({
          botToken: settings.telegramBotToken,
          chatId: settings.telegramChatId,
          text: `🆕 <b>أعمال جديدة على ديب دراما (${notifiedNew.length})</b>\n\n${lines}`,
        }).catch(() => {});
      }
    }

    db.save();
    return { ok: true, isBaseline: false, source: data.source, newItems: notifiedNew, total: fetched.length, isManual };
  } catch (e) {
    siteMonitor.lastChecked = Date.now();
    siteMonitor.lastError = e.message || String(e);
    db.save();
    return { ok: false, error: siteMonitor.lastError };
  } finally {
    siteMonitorChecking = false;
  }
}

function restartSiteMonitorTimer() {
  if (siteMonitorTimer) {
    clearInterval(siteMonitorTimer);
    siteMonitorTimer = null;
  }
  if (!siteMonitor.enabled) return;
  const mins = Math.max(1, Math.min(180, Number(siteMonitor.intervalMinutes) || 10));
  siteMonitorTimer = setInterval(() => {
    checkSiteMonitor().catch(() => {});
  }, mins * 60 * 1000);
  siteMonitorTimer.unref();
}

restartSiteMonitorTimer();
if (siteMonitor.enabled && (!siteMonitor.items || !siteMonitor.items.length)) {
  setTimeout(() => checkSiteMonitor().catch(() => {}), 3000).unref();
}

/* --------------------- سجل الروابط المسحوبة + ملف .txt --------------------- */

let pulledLinksMap = new Map(); // normalized url -> { id, url, title, pulledAt }
let pulledIdsSet = new Set();
let categoriesCache = null;

const crawlState = {
  running: false,
  controller: null,
  progress: null,
  lastResult: null,
  error: null,
};

function loadPulledLinks() {
  pulledLinksMap = new Map();
  pulledIdsSet = new Set();
  const data = db.data.pulledLinks;
  if (Array.isArray(data)) {
    for (const entry of data) {
      if (!entry || !entry.url) continue;
      const norm = String(entry.url).split('#')[0].trim();
      pulledLinksMap.set(norm, {
        id: entry.id || norm,
        url: norm,
        title: String(entry.title || ''),
        pulledAt: Number(entry.pulledAt) || Date.now(),
      });
      if (entry.id) pulledIdsSet.add(entry.id);
      pulledIdsSet.add(norm);
    }
  }
}

async function writePulledTxtFile(filePath, entries, headerTitle = 'Deep Drama Pulled Links') {
  const nowStr = new Date().toLocaleString('ar-EG');
  const lines = [
    `# ${headerTitle}`,
    `# آخر تحديث: ${nowStr} | العدد: ${entries.length}`,
    `# هذا الملف متوافق مباشرة مع وضع «روابط متعددة (Batch)» وخيار --batch`,
    '',
  ];
  for (const e of entries) {
    const dt = e.pulledAt ? new Date(e.pulledAt).toLocaleString('ar-EG') : nowStr;
    const cleanT = String(e.title || '').replace(/[\r\n]+/g, ' ').trim();
    if (cleanT) lines.push(`# ${cleanT} | ${dt}`);
    lines.push(e.url);
  }
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  const tmp = filePath + '.tmp';
  await fsp.writeFile(tmp, '\uFEFF' + lines.join('\n') + '\n', 'utf8');
  await fsp.rename(tmp, filePath);
}

async function persistPulledRegistry(newEntries = [], { saveNewTxt = false, outDir = '' } = {}) {
  const addedActual = [];
  const now = Date.now();
  for (const e of newEntries) {
    const norm = String(e.url || '').split('#')[0].trim();
    if (!norm) continue;
    if (!pulledLinksMap.has(norm) && !(e.id && pulledIdsSet.has(e.id))) {
      const rec = { id: e.id || norm, url: norm, title: String(e.title || ''), pulledAt: now };
      pulledLinksMap.set(norm, rec);
      pulledIdsSet.add(rec.id);
      pulledIdsSet.add(norm);
      addedActual.push(rec);
    }
  }
  const allEntries = [...pulledLinksMap.values()].sort((a, b) => (b.pulledAt || 0) - (a.pulledAt || 0));
  db.data.pulledLinks = allEntries;
  await db.saveNow();
  await writePulledTxtFile(PULLED_TXT_FILE, allEntries, 'جميع لينكات المسلسلات والأفلام المسحوبة من ديب دراما');

  let batchTxtPath = '';
  if (saveNewTxt && addedActual.length) {
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
    const dir = outDir && fs.existsSync(outDir) ? outDir : SCRIPT_DIR;
    batchTxtPath = path.join(dir, `pulled-new-${stamp}.txt`);
    await writePulledTxtFile(batchTxtPath, addedActual, `روابط جديدة مسحوبة (${addedActual.length})`);
  }
  return { addedCount: addedActual.length, totalCount: allEntries.length, batchTxtPath };
}

loadPulledLinks();

/* ---------------- محرك الأتمتة الكاملة (Autopilot Workflow) ---------------- */

const syncEngine = createSyncEngine({
  db,
  getSettings: () => settings,
  onEvent: (evt) => broadcastQueue(evt),
  onRecordAflam: (rec) => recordAflamPublish(rec),
});

const autopilot = createAutopilotEngine({
  db,
  getSettings: () => settings,
  syncEngine,
  workDir: SCRIPT_DIR,
  onEvent: (evt) => broadcastQueue(evt),
  onRecordVidara: (rec) => recordVidaraUpload(rec),
  onRecordAflam: (rec) => recordAflamPublish(rec),
  onSendTelegram: sendTelegramMessage,
});
syncEngine.setMirrorHooks({
  enqueueVoeMirror: autopilot.enqueueVoeMirror,
  enqueueVidaraMirror: autopilot.enqueueVidaraMirror,
  triggerMirrors: () => {
    autopilot.runVoeMirrorNow();
    autopilot.runVidaraMirrorNow();
  },
});
autopilot.resumeOnBoot();

// حماية ضد الإغلاق بسبب قفل التيرمينال (SIGHUP) أو أي خطأ غير متوقع
process.on('SIGHUP', () => {});
process.on('uncaughtException', (err) => {
  try { console.error(`[${new Date().toISOString()}] ⚠ uncaughtException (تم احتواؤه لاستمرار الخادم):`, err && err.stack ? err.stack : err); } catch {}
  try { db.saveNowSync(); } catch {}
});
process.on('unhandledRejection', (reason) => {
  try { console.error(`[${new Date().toISOString()}] ⚠ unhandledRejection (تم احتواؤه لاستمرار الخادم):`, reason && reason.stack ? reason.stack : reason); } catch {}
  try { db.saveNowSync(); } catch {}
});

/* -------------------------- خادم البث على الشبكة المحلية (LAN) -------------------------- */

const lanState = {
  server: null,
  port: 0,
  pin: '',
  outDir: '',
  url: '',
  qrSvg: '',
};

function buildLanHtml(pinRequired, pinQuery) {
  return `<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>بث ديب دراما المنزلي</title>
<style>
  body{margin:0;background:#0b0d14;color:#eef1f7;font-family:"Segoe UI",Tahoma,sans-serif;padding:16px}
  h1{font-size:20px;margin:0 0 12px}
  .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:12px}
  .card{background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.12);border-radius:14px;overflow:hidden;cursor:pointer}
  .card img{width:100%;height:130px;object-fit:cover;display:block;background:#111}
  .card .t{padding:10px;font-size:13.5px;font-weight:700}
  .card .m{padding:0 10px 10px;font-size:11.5px;color:#97a0b5}
  video{width:100%;max-height:70vh;background:#000;border-radius:12px;margin-bottom:14px}
  .hidden{display:none}
</style></head><body>
<h1>📺 مكتبة ديب دراما — بث محلي</h1>
<div id="playerWrap" class="hidden"><video id="vid" controls autoplay playsinline></video><div id="nowTitle" style="font-weight:700;margin-bottom:14px"></div></div>
<div class="grid" id="grid">جاري التحميل...</div>
<script>
const pq = ${JSON.stringify(pinQuery)};
async function load(){
  const r = await fetch('/lan/list' + pq);
  const d = await r.json();
  const g = document.getElementById('grid');
  if(!d.items || !d.items.length){ g.textContent = 'لا توجد ملفات فيديو في المكتبة'; return; }
  g.innerHTML = '';
  for(const it of d.items){
    const c = document.createElement('div');
    c.className = 'card';
    c.innerHTML = (it.thumb ? '<img src="/lan/thumb?path='+encodeURIComponent(it.path)+(pq?'&'+pq.slice(1):'')+'" />' : '') +
      '<div class="t"></div><div class="m">'+Math.round(it.size/1048576)+' MB</div>';
    c.querySelector('.t').textContent = it.title;
    c.onclick = () => play(it);
    g.appendChild(c);
  }
}
function play(it){
  const v = document.getElementById('vid');
  const q = pq ? '&' + pq.slice(1) : '';
  v.innerHTML = '';
  v.src = '/lan/stream?path=' + encodeURIComponent(it.path) + q;
  if(it.subtitles && it.subtitles.length){
    it.subtitles.forEach((sb, idx) => {
      const tr = document.createElement('track');
      const nm = String(sb.name || sb.path || '').toLowerCase();
      const isEnSub = /\.en\.(vtt|srt)$/i.test(nm) || /english/i.test(nm);
      tr.kind = 'subtitles';
      tr.srclang = isEnSub ? 'en' : 'ar';
      tr.label = isEnSub ? 'English' : 'العربية';
      tr.default = isEnSub ? (it.subtitles.length === 1) : (idx === 0 || !it.subtitles.some(x => /\.ar\./i.test(String(x.name || x.path || ''))));
      tr.src = '/lan/sub?path=' + encodeURIComponent(sb.path) + q;
      v.appendChild(tr);
    });
  }
  document.getElementById('nowTitle').textContent = it.title;
  document.getElementById('playerWrap').classList.remove('hidden');
  window.scrollTo({top:0,behavior:'smooth'});
}
load();
</script></body></html>`;
}

async function stopLanServer() {
  if (lanState.server) {
    await new Promise((r) => lanState.server.close(() => r()));
    lanState.server = null;
  }
  lanState.url = '';
  lanState.qrSvg = '';
  lanState.port = 0;
}

async function startLanServer(outDir, pin = '') {
  await stopLanServer();
  lanState.outDir = path.resolve(outDir || settings.outDir || process.cwd());
  lanState.pin = String(pin || '').trim();
  lanState.port = PORT + 100;

  const checkPin = (reqUrl) => !lanState.pin || reqUrl.searchParams.get('pin') === lanState.pin;
  const isInsideOutDir = (p) => {
    try {
      const resolved = path.resolve(p);
      return resolved.toLowerCase().startsWith(lanState.outDir.toLowerCase());
    } catch {
      return false;
    }
  };

  const lanSrv = http.createServer(async (req, res) => {
    try {
      const u = new URL(req.url, `http://127.0.0.1:${lanState.port}`);
      if (!checkPin(u)) {
        res.writeHead(401, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('PIN required');
        return;
      }
      if (u.pathname === '/' || u.pathname === '/lan') {
        const pq = lanState.pin ? `?pin=${encodeURIComponent(lanState.pin)}` : '';
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(buildLanHtml(!!lanState.pin, pq));
        return;
      }
      if (u.pathname === '/lan/list') {
        const lib = await scanLibrary(lanState.outDir, { watchProgress });
        return json(res, 200, { ok: true, items: lib.items });
      }
      if (u.pathname === '/lan/stream') {
        const target = u.searchParams.get('path') || '';
        if (!target || !isInsideOutDir(target)) { res.writeHead(403); res.end(); return; }
        return await streamMediaFile(req, res, target);
      }
      if (u.pathname === '/lan/sub') {
        const target = u.searchParams.get('path') || '';
        if (!target || !isInsideOutDir(target)) { res.writeHead(403); res.end(); return; }
        const raw = await fsp.readFile(target, 'utf8');
        res.writeHead(200, { 'content-type': 'text/vtt; charset=utf-8' });
        res.end(srtToVtt(raw));
        return;
      }
      if (u.pathname === '/lan/thumb') {
        const target = u.searchParams.get('path') || '';
        if (!target || !isInsideOutDir(target)) { res.writeHead(403); res.end(); return; }
        const tp = path.join(path.dirname(target), 'thumb.jpg');
        if (!fs.existsSync(tp)) { res.writeHead(404); res.end(); return; }
        res.writeHead(200, { 'content-type': 'image/jpeg' });
        fs.createReadStream(tp).pipe(res);
        return;
      }
      res.writeHead(404);
      res.end('404');
    } catch {
      res.writeHead(500);
      res.end('error');
    }
  });

  await new Promise((resolve, reject) => {
    lanSrv.once('error', reject);
    lanSrv.listen(lanState.port, '0.0.0.0', resolve);
  });

  lanState.server = lanSrv;
  const ips = getLanAddresses();
  const host = ips[0] || '127.0.0.1';
  const pq = lanState.pin ? `?pin=${encodeURIComponent(lanState.pin)}` : '';
  lanState.url = `http://${host}:${lanState.port}/${pq}`;
  lanState.qrSvg = generateQrSvg(lanState.url, 220);
  return { running: true, url: lanState.url, port: lanState.port, pin: lanState.pin, qrSvg: lanState.qrSvg, ips };
}

/* -------------------------- أدوات HTTP -------------------------- */

function readCpuTotals() {
  const list = os.cpus() || [];
  let idle = 0;
  let total = 0;
  for (const c of list) {
    const t = c.times || {};
    idle += t.idle || 0;
    total += (t.user || 0) + (t.nice || 0) + (t.sys || 0) + (t.irq || 0) + (t.idle || 0);
  }
  return { idle, total, cores: list.length || 1 };
}

let prevCpuSnap = readCpuTotals();
let lastCpuPercent = 0;

function sampleCpuUsage() {
  const cur = readCpuTotals();
  const dTotal = cur.total - prevCpuSnap.total;
  const dIdle = cur.idle - prevCpuSnap.idle;
  if (dTotal > 0) {
    lastCpuPercent = Math.max(0, Math.min(100, Math.round(((dTotal - dIdle) / dTotal) * 1000) / 10));
    prevCpuSnap = cur;
  }
  const load = os.loadavg ? os.loadavg() : [0, 0, 0];
  return {
    percent: lastCpuPercent,
    cores: cur.cores,
    load1: Math.round((load[0] || 0) * 100) / 100,
    load5: Math.round((load[1] || 0) * 100) / 100,
    load15: Math.round((load[2] || 0) * 100) / 100,
  };
}

function logServer(msg) {
  console.log(msg);
}

function json(res, status, obj, extraHeaders = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extraHeaders });
  res.end(body);
}

function readBody(req, limit = 4 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('JSON غير صالح'));
      }
    });
    req.on('error', reject);
  });
}

async function cachedPageInfo(inputUrl) {
  const key = String(inputUrl).trim();
  const hit = pageCache.get(key);
  if (hit && Date.now() - hit.t < 120000) return hit.pageInfo;
  const pageInfo = await getPageInfo(key, null, { customDomains: settings.customDomains });
  pageCache.set(key, { t: Date.now(), pageInfo });
  return pageInfo;
}

function pickCandidate(pageInfo, serverId) {
  if (serverId) {
    const c = pageInfo.candidates.find((x) => x.id === serverId);
    if (c) return c;
  }
  return orderCandidates(pageInfo.candidates, 'auto', true)[0];
}

function emitLegacy(job, evt) {
  job.events.push(evt);
  if (job.events.length > 2000) job.events.splice(0, job.events.length - 2000);
  for (const res of job.subscribers) {
    try { res.write(`data: ${JSON.stringify(evt)}\n\n`); } catch {}
  }
}

/* -------------------------- مسارات API -------------------------- */

async function handleApi(req, res, url) {
  const p = url.pathname;

  if (req.method === 'GET' && p === '/api/config') {
    const ffmpegPath = findFfmpeg();
    const disk = await getFreeDiskSpace(settings.outDir || process.cwd());
    return json(res, 200, {
      defaultOutDir: settings.outDir || process.cwd(),
      ffmpeg: !!ffmpegPath,
      ffprobe: !!findFfprobe(),
      ytdlp: !!findYtDlp(),
      gpu: detectGpuEncoder(ffmpegPath),
      lanIps: getLanAddresses(),
      defaultDomains: DEFAULT_DOMAINS,
      settings,
      disk,
      port: PORT,
      scriptDir: SCRIPT_DIR,
      dbPath: db.path,
      platform: process.platform,
      version: '3.7',
      buildId: BUILD_ID,
      startedAt: STARTED_AT,
      pid: process.pid,
    });
  }

  /* ---------------- إدارة قاعدة البيانات المحلية (database.json) ---------------- */

  if (req.method === 'GET' && p === '/api/db/info') {
    return json(res, 200, { ok: true, ...db.getMeta() });
  }

  if (req.method === 'GET' && p === '/api/db/export') {
    const payload = db.exportJson();
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'content-disposition': 'attachment; filename="deep-drama-database-backup.json"',
      'cache-control': 'no-store',
    });
    res.end(payload);
    return;
  }

  if (req.method === 'POST' && p === '/api/db/import') {
    if (queueState.activeJobs.size > 0) {
      return json(res, 200, { ok: false, error: 'أوقف التنزيلات النشطة أولاً قبل استيراد قاعدة البيانات' });
    }
    const body = await readBody(req);
    try {
      const imp = await db.importJson(body && body.data !== undefined ? body.data : body);
      syncRefsFromDb();
      loadQueue();
      loadPulledLinks();
      restartSiteMonitorTimer();
      syncEngine.setMirrorHooks({
  enqueueVoeMirror: autopilot.enqueueVoeMirror,
  enqueueVidaraMirror: autopilot.enqueueVidaraMirror,
  triggerMirrors: () => {
    autopilot.runVoeMirrorNow();
    autopilot.runVidaraMirrorNow();
  },
});
autopilot.resumeOnBoot();
      broadcastQueueSnapshot();
      return json(res, 200, { ok: true, settings, ...imp.meta });
    } catch (e) {
      return json(res, 200, { ok: false, error: e.message || String(e) });
    }
  }

  if (req.method === 'GET' && p === '/api/settings') {
    return json(res, 200, { ok: true, settings });
  }

  if (req.method === 'POST' && p === '/api/settings') {
    const prevVidaraKey = String((settings && settings.vidaraApiKey) || '').trim();
    const prevVoeKey = String((settings && settings.voeApiKey) || '').trim();
    const body = await readBody(req);
    settings = {
      ...settings,
      ...body,
      concurrency: Math.max(1, Math.min(32, Number(body.concurrency ?? settings.concurrency) || 16)),
      maxConcurrentJobs: Math.max(1, Math.min(3, Number(body.maxConcurrentJobs ?? settings.maxConcurrentJobs) || 1)),
      maxSpeedKBps: Math.max(0, Number(body.maxSpeedKBps ?? settings.maxSpeedKBps) || 0),
      subStyle: { ...settings.subStyle, ...(body.subStyle || {}) },
    };
    db.data.settings = settings;
    await db.saveNow();
    const nextVidaraKey = String((settings && settings.vidaraApiKey) || '').trim();
    const nextVoeKey = String((settings && settings.voeApiKey) || '').trim();
    if (nextVidaraKey && nextVidaraKey !== prevVidaraKey) {
      await autopilot.onVidaraKeyChanged();
    }
    if (nextVoeKey && nextVoeKey !== prevVoeKey) {
      await autopilot.onVoeKeyChanged();
    }
    if (body.scheduleAt) {
      const targetMs = new Date(body.scheduleAt).getTime();
      if (Number.isFinite(targetMs) && targetMs > Date.now() && !queueState.paused) {
        queueState.paused = true;
        saveQueue();
        broadcastQueue({ type: 'queueState', paused: true });
      }
    }
    processQueue();
    return json(res, 200, { ok: true, settings });
  }

  if (req.method === 'GET' && p === '/api/system/disk') {
    const dir = url.searchParams.get('dir') || settings.outDir || process.cwd();
    const disk = await getFreeDiskSpace(dir);
    return json(res, 200, { ok: true, disk });
  }

  if (req.method === 'GET' && p === '/api/system/resources') {
    const dir = url.searchParams.get('dir') || settings.outDir || process.cwd();
    const cpu = sampleCpuUsage();
    const totalBytes = os.totalmem();
    const freeBytes = os.freemem();
    const usedBytes = Math.max(0, totalBytes - freeBytes);
    const ramPercent = totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 1000) / 10 : 0;
    const disk = await getFreeDiskSpace(dir);
    const processRssMb = Math.round(process.memoryUsage().rss / (1024 * 1024));
    return json(res, 200, {
      ok: true,
      cpu,
      ram: {
        usedBytes,
        totalBytes,
        freeBytes,
        usedMb: Math.round(usedBytes / 1048576),
        totalMb: Math.round(totalBytes / 1048576),
        percent: ramPercent,
      },
      disk,
      processRssMb,
      uptimeSec: Math.round(os.uptime()),
    });
  }

  if (req.method === 'POST' && p === '/api/system/cancel-shutdown') {
    return json(res, 200, runPostQueueAction('cancel_shutdown'));
  }

  if (req.method === 'GET' && p === '/api/stats') {
    return json(res, 200, { ok: true, stats });
  }

  if (req.method === 'POST' && p === '/api/stats/reset') {
    stats = { totalBytes: 0, totalFiles: 0, totalDurationSec: 0, servers: {} };
    db.data.stats = stats;
    await db.saveNow();
    return json(res, 200, { ok: true, stats });
  }

  /* ---------------- Bookmarklet / Quick Add ---------------- */

  if (req.method === 'GET' && p === '/api/quick-add') {
    const targetUrl = String(url.searchParams.get('url') || '').trim();
    if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) {
      return json(res, 400, { ok: false, error: 'رابط غير صالح' }, { 'access-control-allow-origin': '*' });
    }
    const item = makeQueueItem({ url: targetUrl, title: url.searchParams.get('title') || '' });
    queueState.items.push(item);
    saveQueue();
    broadcastQueueSnapshot();
    processQueue();
    if (url.searchParams.get('json') === '1') {
      return json(res, 200, { ok: true, id: item.id }, { 'access-control-allow-origin': '*' });
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'access-control-allow-origin': '*' });
    res.end(`<!DOCTYPE html><html lang="ar" dir="rtl"><meta charset="utf-8"><body style="background:#0b0d14;color:#eef1f7;font-family:sans-serif;text-align:center;padding:60px"><h2>✅ تمت إضافة الرابط إلى قائمة تنزيل ديب دراما</h2><p style="color:#97a0b5">${targetUrl.replace(/[<>&]/g, '')}</p><script>setTimeout(()=>window.close(),1500)</script></body></html>`);
    return;
  }

  /* ---------------- البحث وسحب المسلسلات ---------------- */

  if (req.method === 'POST' && p === '/api/search') {
    const body = await readBody(req);
    try {
      const domain = body.domain || (settings.customDomains && settings.customDomains[0]) || DEFAULT_DOMAINS[0];
      const data = await searchDeepDrama(body.query, { domain });
      return json(res, 200, data);
    } catch (e) {
      return json(res, 200, { ok: false, error: e.message });
    }
  }

  if (req.method === 'POST' && p === '/api/scrape-series') {
    const body = await readBody(req);
    try {
      const data = await scrapeSeriesPage(body.url);
      return json(res, 200, { ok: true, ...data });
    } catch (e) {
      return json(res, 200, { ok: false, error: e.message });
    }
  }

  /* ---------------- Oscar TV (ffzy API) ---------------- */

  if (req.method === 'GET' && p === '/api/oscar/search') {
    try {
      const data = await oscarSearch({
        wd: url.searchParams.get('wd') || '',
        type: url.searchParams.get('type') || '',
        area: url.searchParams.get('area') || '',
        page: Number(url.searchParams.get('pg')) || 1,
      });
      return json(res, 200, { ok: true, ...data });
    } catch (e) {
      return json(res, 200, { ok: false, error: e.message });
    }
  }

  if (req.method === 'GET' && p === '/api/oscar/detail') {
    try {
      const id = Number(url.searchParams.get('id'));
      if (!id) return json(res, 400, { ok: false, error: 'معرّف غير صالح' });
      const item = await oscarDetail(id);
      return json(res, 200, { ok: true, item });
    } catch (e) {
      return json(res, 200, { ok: false, error: e.message });
    }
  }

  if (req.method === 'POST' && p === '/api/oscar/add') {
    const body = await readBody(req);
    try {
      const item = await oscarDetail(body.vodId);
      const picks = pickOscarEpisodes(item, { sources: body.sources, episodes: body.episodes });
      if (!picks.length) return json(res, 400, { ok: false, error: 'لم يتم اختيار أي حلقة أو سيرفر' });
      const baseOut = String(body.outDir || settings.outDir || '').trim() || settings.outDir || process.cwd();
      const options = body.options && typeof body.options === 'object' ? body.options : {};
      const inputs = buildOscarQueueInputs(item, picks, { baseOutDir: baseOut, options });
      const added = [];
      let skippedDuplicates = 0;
      for (const raw of inputs) {
        if (queueState.items.some((x) => x.url === raw.url && (x.status === 'queued' || x.status === 'running'))) {
          skippedDuplicates++;
          continue;
        }
        added.push(makeQueueItem(raw));
      }
      if (!added.length) {
        return json(res, 200, {
          ok: true,
          added: [],
          skippedDuplicates,
          message: 'كل الحلقات المختارة موجودة بالفعل في قائمة الانتظار',
        });
      }
      queueState.items.push(...added);
      saveQueue();
      broadcastQueueSnapshot();
      processQueue();
      return json(res, 200, {
        ok: true,
        added: added.map(sanitizeItemForWire),
        skippedDuplicates,
        totalPicked: inputs.length,
        folder: added[0].outDir,
      });
    } catch (e) {
      return json(res, 200, { ok: false, error: e.message });
    }
  }

  /* ---------------- قائمة المراقبة (Watchlist) ---------------- */

  if (req.method === 'GET' && p === '/api/watchlist') {
    return json(res, 200, { ok: true, items: watchlist });
  }

  if (req.method === 'POST' && p === '/api/watchlist/add') {
    const body = await readBody(req);
    const targetUrl = String(body.url || '').trim();
    if (!targetUrl) return json(res, 400, { ok: false, error: 'أدخل رابط المسلسل' });
    if (watchlist.some((w) => w.url === targetUrl)) return json(res, 200, { ok: false, error: 'المسلسل موجود بالفعل في المراقبة' });
    let title = String(body.title || '').trim();
    let poster = '';
    let seenUrls = [];
    try {
      const info = await scrapeSeriesPage(targetUrl);
      title = title || info.title;
      poster = info.poster;
      seenUrls = info.episodes.map((e) => e.url);
    } catch {}
    const entry = {
      id: randomUUID(),
      url: targetUrl,
      title: title || targetUrl,
      poster,
      seenUrls,
      totalEpisodes: seenUrls.length,
      lastChecked: Date.now(),
      autoDownload: body.autoDownload !== false,
      quality: body.quality || 'best',
      format: body.format || 'auto',
      subMode: body.subMode || 'soft',
      outDir: body.outDir || settings.outDir,
    };
    watchlist.push(entry);
    await db.saveNow();
    return json(res, 200, { ok: true, item: entry });
  }

  if (req.method === 'POST' && p === '/api/watchlist/check') {
    const found = await checkWatchlist();
    return json(res, 200, { ok: true, newlyFound: found, items: watchlist });
  }

  if (req.method === 'POST' && p.startsWith('/api/watchlist/') && p.endsWith('/remove')) {
    const id = decodeURIComponent(p.slice('/api/watchlist/'.length, -'/remove'.length));
    watchlist = watchlist.filter((w) => w.id !== id);
    db.data.watchlist = watchlist;
    await db.saveNow();
    return json(res, 200, { ok: true });
  }

  /* ---------------- مراقبة الموقع نفسه (Site Monitor API) ---------------- */

  if (req.method === 'GET' && p === '/api/site-monitor') {
    return json(res, 200, { ok: true, state: { ...siteMonitor, seenIds: undefined, seenCount: (siteMonitor.seenIds || []).length } });
  }

  if (req.method === 'POST' && p === '/api/site-monitor/config') {
    const body = await readBody(req);
    siteMonitor.enabled = !!body.enabled;
    siteMonitor.intervalMinutes = Math.max(1, Math.min(180, Number(body.intervalMinutes) || 10));
    siteMonitor.autoDownload = !!body.autoDownload;
    if (body.filterKeywords !== undefined) siteMonitor.filterKeywords = normalizeKeywordList(body.filterKeywords);
    if (body.excludeKeywords !== undefined) siteMonitor.excludeKeywords = normalizeKeywordList(body.excludeKeywords);
    if (body.quality) siteMonitor.quality = String(body.quality);
    if (body.format) siteMonitor.format = String(body.format);
    if (body.subMode) siteMonitor.subMode = String(body.subMode);
    if (body.outDir !== undefined) siteMonitor.outDir = String(body.outDir || '').trim();
    await db.saveNow();
    restartSiteMonitorTimer();
    return json(res, 200, { ok: true, state: { ...siteMonitor, seenIds: undefined, seenCount: (siteMonitor.seenIds || []).length } });
  }

  if (req.method === 'POST' && p === '/api/site-monitor/check') {
    const result = await checkSiteMonitor({ isManual: true });
    return json(res, 200, { ...result, state: { ...siteMonitor, seenIds: undefined, seenCount: (siteMonitor.seenIds || []).length } });
  }

  if (req.method === 'POST' && p === '/api/site-monitor/mark-read') {
    siteMonitor.unreadCount = 0;
    siteMonitor.items = (siteMonitor.items || []).map((it) => ({ ...it, isNew: false }));
    db.save();
    broadcastQueue({ type: 'siteRead' });
    return json(res, 200, { ok: true });
  }

  /* ---------------- سحب كل لينكات الموقع (Site Link Crawler API) ---------------- */

  if (req.method === 'GET' && p === '/api/crawler/categories') {
    try {
      const domain = (settings.customDomains && settings.customDomains[0]) || DEFAULT_DOMAINS[0];
      if (!categoriesCache || categoriesCache.domain !== domain || Date.now() - categoriesCache.t > 10 * 60 * 1000) {
        const data = await fetchSiteCategories({ domain });
        categoriesCache = { domain, t: Date.now(), data };
      }
      return json(res, 200, categoriesCache.data);
    } catch (e) {
      return json(res, 200, { ok: false, error: e.message, categories: [] });
    }
  }

  if (req.method === 'GET' && p === '/api/crawler/history') {
    const recent = [...pulledLinksMap.values()]
      .sort((a, b) => (b.pulledAt || 0) - (a.pulledAt || 0))
      .slice(0, 200);
    return json(res, 200, {
      ok: true,
      count: pulledLinksMap.size,
      txtPath: PULLED_TXT_FILE,
      recent,
      running: crawlState.running,
      lastResult: crawlState.lastResult,
    });
  }

  if (req.method === 'GET' && p === '/api/crawler/status') {
    return json(res, 200, {
      ok: true,
      running: crawlState.running,
      progress: crawlState.progress,
      error: crawlState.error,
      lastResult: crawlState.lastResult,
      totalInHistory: pulledLinksMap.size,
      txtPath: PULLED_TXT_FILE,
    });
  }

  if (req.method === 'POST' && p === '/api/crawler/check-urls') {
    const body = await readBody(req);
    const urls = Array.isArray(body.urls) ? body.urls : [];
    const results = urls.map((u) => {
      const norm = String(u || '').split('#')[0].trim();
      const hit = pulledLinksMap.get(norm);
      return {
        url: norm,
        alreadyPulled: !!hit,
        pulledAt: hit ? hit.pulledAt : null,
        title: hit ? hit.title : '',
      };
    });
    return json(res, 200, { ok: true, results });
  }

  if (req.method === 'POST' && p === '/api/crawler/start') {
    if (crawlState.running) return json(res, 200, { ok: false, error: 'السحب جارٍ بالفعل' });
    const body = await readBody(req);
    const domain = (settings.customDomains && settings.customDomains[0]) || DEFAULT_DOMAINS[0];
    const controller = new AbortController();
    crawlState.running = true;
    crawlState.controller = controller;
    crawlState.error = null;
    crawlState.progress = { page: 0, totalPages: 0, totalOnSite: 0, fetchedCount: 0, newCount: 0, seenCount: 0 };

    const seenSnapshot = new Set(pulledIdsSet);
    const saveNewTxt = body.saveNewTxt !== false;
    const outDir = body.outDir && String(body.outDir).trim() ? path.resolve(String(body.outDir).trim()) : SCRIPT_DIR;

    (async () => {
      try {
        const resCrawl = await crawlSiteLinks({
          domain,
          category: body.category || 'all',
          search: body.search || '',
          limit: body.limit !== undefined ? Number(body.limit) : 100,
          stopOnSeen: !!body.stopOnSeen,
          seenSet: seenSnapshot,
          signal: controller.signal,
          onProgress: (prog) => {
            crawlState.progress = prog;
            broadcastQueue({ type: 'crawlProgress', progress: prog });
          },
        });

        const tagged = resCrawl.items.map((it) => {
          const hit = pulledLinksMap.get(it.url);
          return {
            ...it,
            alreadyPulled: !!hit || !!it.alreadyPulled,
            pulledAt: hit ? hit.pulledAt : null,
          };
        });
        const newItems = tagged.filter((x) => !x.alreadyPulled);
        const alreadyPulledCount = tagged.length - newItems.length;
        const saved = await persistPulledRegistry(newItems, { saveNewTxt, outDir });

        const summary = {
          ok: true,
          domain,
          category: resCrawl.category,
          totalFetched: tagged.length,
          totalOnSite: resCrawl.totalOnSite,
          pagesFetched: resCrawl.pagesFetched,
          newCount: newItems.length,
          alreadyPulledCount,
          totalInHistory: saved.totalCount,
          txtPath: PULLED_TXT_FILE,
          batchTxtPath: saved.batchTxtPath || '',
          aborted: resCrawl.aborted,
          items: tagged.slice(0, 1000), // حد أقصى للعرض في الواجهة بينما الملف يحتوي الكل
        };
        crawlState.lastResult = summary;
        broadcastQueue({ type: 'crawlDone', result: summary });
      } catch (e) {
        crawlState.error = e.message || String(e);
        broadcastQueue({ type: 'crawlError', error: crawlState.error });
      } finally {
        crawlState.running = false;
        crawlState.controller = null;
      }
    })();

    return json(res, 200, { ok: true, started: true });
  }

  if (req.method === 'POST' && p === '/api/crawler/stop') {
    if (crawlState.controller) {
      try { crawlState.controller.abort(); } catch {}
    }
    return json(res, 200, { ok: true });
  }

  if (req.method === 'POST' && p === '/api/crawler/clear-history') {
    pulledLinksMap.clear();
    pulledIdsSet.clear();
    crawlState.lastResult = null;
    db.data.pulledLinks = [];
    await db.saveNow();
    await fsp.rm(PULLED_TXT_FILE, { force: true }).catch(() => {});
    return json(res, 200, { ok: true });
  }

  /* ---------------- قائمة الانتظار (Queue API) ---------------- */

  if (req.method === 'GET' && p === '/api/queue') {
    return json(res, 200, {
      ok: true,
      paused: queueState.paused,
      activeCount: queueState.activeJobs.size,
      items: queueState.items.map(sanitizeItemForWire),
    });
  }

  if (req.method === 'GET' && p === '/api/queue/events') {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res.write('retry: 2000\n\n');
    res.write(
      `data: ${JSON.stringify({
        type: 'snapshot',
        paused: queueState.paused,
        activeCount: queueState.activeJobs.size,
        items: queueState.items.map(sanitizeItemForWire),
      })}\n\n`,
    );
    queueState.subscribers.add(res);
    const ping = setInterval(() => {
      try { res.write(': ping\n\n'); } catch {}
    }, 15000);
    req.on('close', () => {
      clearInterval(ping);
      queueState.subscribers.delete(res);
    });
    return;
  }

  if (req.method === 'POST' && p === '/api/queue/add') {
    const body = await readBody(req);
    const rawList = Array.isArray(body.items) ? body.items : [body];
    const allowDuplicate = !!body.allowDuplicate;
    const added = [];
    const errors = [];
    let skippedDuplicates = 0;

    for (const raw of rawList) {
      try {
        const u = String(raw.url || '').trim();
        const isClip = !!(raw.clipStart || raw.clipEnd);
        if (!allowDuplicate && !isClip && queueState.items.some((x) => x.url === u && (x.status === 'queued' || x.status === 'running'))) {
          skippedDuplicates++;
          continue;
        }
        added.push(makeQueueItem(raw));
      } catch (e) {
        errors.push(e.message);
      }
    }
    if (!added.length && skippedDuplicates > 0) {
      return json(res, 200, { ok: true, added: [], skippedDuplicates, message: 'الرابط موجود بالفعل في القائمة' });
    }
    if (!added.length) return json(res, 400, { ok: false, error: errors[0] || 'لا توجد روابط صالحة' });

    if (body.priority) {
      const insertAt = queueState.items.findIndex((x) => x.status === 'queued');
      if (insertAt >= 0) queueState.items.splice(insertAt, 0, ...added);
      else queueState.items.push(...added);
    } else {
      queueState.items.push(...added);
    }
    saveQueue();
    broadcastQueueSnapshot();
    if (body.priority && queueState.paused) {
      queueState.paused = false;
      broadcastQueue({ type: 'queueState', paused: false });
    }
    processQueue();
    return json(res, 200, { ok: true, added: added.map(sanitizeItemForWire), skippedDuplicates, errors });
  }

  if (req.method === 'POST' && p === '/api/queue/pause') {
    const body = await readBody(req).catch(() => ({}));
    queueState.paused = true;
    if (body.pauseActive) {
      for (const entry of queueState.activeJobs.values()) {
        entry.pauseRequested = true;
        try { entry.controller.abort(); } catch {}
      }
    }
    saveQueue();
    broadcastQueue({ type: 'queueState', paused: true });
    return json(res, 200, { ok: true, paused: true });
  }

  if (req.method === 'POST' && p === '/api/queue/resume') {
    queueState.paused = false;
    saveQueue();
    broadcastQueue({ type: 'queueState', paused: false });
    processQueue();
    return json(res, 200, { ok: true, paused: false });
  }

  if (req.method === 'POST' && p === '/api/queue/clear') {
    const body = await readBody(req).catch(() => ({}));
    const scope = body.scope === 'all' ? 'all' : 'finished';
    if (scope === 'all') queueState.items = queueState.items.filter((x) => x.status === 'running');
    else queueState.items = queueState.items.filter((x) => x.status !== 'done' && x.status !== 'cancelled');
    saveQueue();
    broadcastQueueSnapshot();
    return json(res, 200, { ok: true });
  }

  if (req.method === 'POST' && p.startsWith('/api/queue/item/')) {
    const rest = p.slice('/api/queue/item/'.length).split('/');
    const itemId = decodeURIComponent(rest[0] || '');
    const action = rest[1] || '';
    const idx = queueState.items.findIndex((x) => x.id === itemId);
    if (idx < 0) return json(res, 404, { ok: false, error: 'العنصر غير موجود' });
    const item = queueState.items[idx];
    const activeEntry = queueState.activeJobs.get(item.id);

    if (action === 'cancel') {
      if (item.status === 'running' && activeEntry) {
        activeEntry.pauseRequested = false;
        activeEntry.controller.abort();
      } else if (item.status === 'queued' || item.status === 'paused') {
        item.status = 'cancelled';
        item.stage = 'cancelled';
        item.stageText = 'تم الإلغاء';
        item.updatedAt = Date.now();
        saveQueue();
        broadcastQueue({ type: 'item', item: sanitizeItemForWire(item) });
      }
      return json(res, 200, { ok: true });
    }
    if (action === 'pause') {
      if (item.status === 'running' && activeEntry) {
        activeEntry.pauseRequested = true;
        activeEntry.controller.abort();
      } else if (item.status === 'queued') {
        item.status = 'paused';
        item.stage = 'paused';
        item.stageText = 'متوقف مؤقتاً';
        item.updatedAt = Date.now();
        saveQueue();
        broadcastQueue({ type: 'item', item: sanitizeItemForWire(item) });
      }
      return json(res, 200, { ok: true });
    }
    if (action === 'retry') {
      if (item.status === 'failed' || item.status === 'cancelled' || item.status === 'paused') {
        item.status = 'queued';
        item.error = null;
        item.fresh = false;
        item.stage = '';
        item.stageText = 'في الانتظار (استكمال)';
        item.updatedAt = Date.now();
        saveQueue();
        broadcastQueue({ type: 'item', item: sanitizeItemForWire(item) });
        if (!queueState.paused) processQueue();
      }
      return json(res, 200, { ok: true });
    }
    if (action === 'remove') {
      if (item.status === 'running') return json(res, 400, { ok: false, error: 'أوقف المهمة أو ألغِها أولاً' });
      queueState.items.splice(idx, 1);
      saveQueue();
      broadcastQueueSnapshot();
      return json(res, 200, { ok: true });
    }
    if (action === 'move') {
      const body = await readBody(req).catch(() => ({}));
      let target = idx + (body.dir === 'up' ? -1 : 1);
      if (typeof body.toIndex === 'number' && Number.isFinite(body.toIndex)) {
        target = Math.max(0, Math.min(queueState.items.length - 1, Math.round(body.toIndex)));
      }
      if (target >= 0 && target < queueState.items.length && target !== idx) {
        const [moved] = queueState.items.splice(idx, 1);
        queueState.items.splice(target, 0, moved);
        saveQueue();
        broadcastQueueSnapshot();
      }
      return json(res, 200, { ok: true });
    }
    return json(res, 400, { ok: false, error: 'إجراء غير معروف' });
  }

  /* ---------------- المكتبة المحلية والمشغل وأدوات الترجمة ---------------- */

  if (req.method === 'GET' && p === '/api/library') {
    const dir = url.searchParams.get('dir') || settings.outDir || process.cwd();
    const lib = await scanLibrary(dir, { watchProgress });
    return json(res, 200, { ok: true, ...lib });
  }

  if (req.method === 'GET' && p === '/api/media/stream') {
    const target = url.searchParams.get('path') || '';
    if (!target || !path.isAbsolute(target) || !fs.existsSync(target)) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    return await streamMediaFile(req, res, target);
  }

  if (req.method === 'GET' && p === '/api/media/sub') {
    const target = url.searchParams.get('path') || '';
    if (!target || !path.isAbsolute(target) || !fs.existsSync(target)) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    const raw = await fsp.readFile(target, 'utf8');
    res.writeHead(200, { 'content-type': 'text/vtt; charset=utf-8' });
    res.end(srtToVtt(raw));
    return;
  }

  if (req.method === 'GET' && p === '/api/media/thumb') {
    const target = url.searchParams.get('path') || '';
    if (!target || !path.isAbsolute(target) || !fs.existsSync(target)) {
      res.writeHead(404);
      res.end();
      return;
    }
    let tp = target.toLowerCase().endsWith('.jpg') ? target : path.join(path.dirname(target), 'thumb.jpg');
    if (!fs.existsSync(tp) && /\.(mp4|ts|mkv|webm)$/i.test(target)) {
      const ffmpeg = findFfmpeg();
      if (ffmpeg) await generateThumbnail(ffmpeg, target, tp);
    }
    if (!fs.existsSync(tp)) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'max-age=3600' });
    fs.createReadStream(tp).pipe(res);
    return;
  }

  if (req.method === 'POST' && p === '/api/library/progress') {
    const body = await readBody(req);
    if (body.path) {
      watchProgress[String(body.path)] = {
        time: Math.max(0, Number(body.time) || 0),
        duration: Math.max(0, Number(body.duration) || 0),
        updatedAt: Date.now(),
      };
      db.save();
    }
    return json(res, 200, { ok: true });
  }

  if (req.method === 'POST' && p === '/api/library/m3u') {
    const body = await readBody(req);
    try {
      const out = await generateM3uPlaylist(String(body.folder || ''));
      return json(res, 200, { ok: true, ...out });
    } catch (e) {
      return json(res, 200, { ok: false, error: e.message });
    }
  }

  if (req.method === 'POST' && p === '/api/subtitle/upload') {
    const body = await readBody(req);
    const name = sanitizeName(body.filename || 'subtitle.srt');
    const content = String(body.content || '');
    if (!content.trim()) return json(res, 400, { ok: false, error: 'الملف فارغ' });
    await fsp.mkdir(UPLOADS_DIR, { recursive: true });
    const dest = path.join(UPLOADS_DIR, `${Date.now()}_${name}`);
    await fsp.writeFile(dest, content, 'utf8');
    return json(res, 200, { ok: true, path: dest, name });
  }

  if (req.method === 'POST' && p === '/api/subtitle/process') {
    const body = await readBody(req);
    const target = String(body.path || '').trim();
    try {
      if (!target || !fs.existsSync(target)) throw new Error('الملف غير موجود');
      let txt = await fsp.readFile(target, 'utf8');
      if (body.offsetMs) txt = shiftSubtitleTimestamps(txt, Number(body.offsetMs));
      if (body.clean !== false || body.fixRtl !== false) {
        txt = cleanArabicSubtitle(txt, { removeAds: body.clean !== false, fixRtl: body.fixRtl !== false });
      }
      const ext = path.extname(target) || '.srt';
      const outPath = body.overwrite
        ? target
        : target.replace(/(\.(?:srt|vtt))$/i, '.fixed$1') || target + '.fixed' + ext;
      await fsp.writeFile(outPath, txt, 'utf8');
      return json(res, 200, { ok: true, path: outPath });
    } catch (e) {
      return json(res, 200, { ok: false, error: e.message });
    }
  }

  /* ---------------- بث LAN مع QR Code ---------------- */

  if (req.method === 'GET' && p === '/api/lan/status') {
    return json(res, 200, {
      ok: true,
      running: !!lanState.server,
      url: lanState.url,
      port: lanState.port,
      pin: lanState.pin,
      qrSvg: lanState.qrSvg,
      ips: getLanAddresses(),
    });
  }

  if (req.method === 'POST' && p === '/api/lan/toggle') {
    const body = await readBody(req).catch(() => ({}));
    if (body.enable === false) {
      await stopLanServer();
      return json(res, 200, { ok: true, running: false });
    }
    try {
      const info = await startLanServer(body.outDir || settings.outDir, body.pin || '');
      return json(res, 200, { ok: true, ...info });
    } catch (e) {
      return json(res, 200, { ok: false, error: e.message });
    }
  }

  /* ---------------- تثبيت الأدوات و Telegram والحافظة ---------------- */

  if (req.method === 'GET' && p === '/api/tools/status') {
    return json(res, 200, {
      ok: true,
      ffmpeg: !!findFfmpeg(),
      ffprobe: !!findFfprobe(),
      ytdlp: !!findYtDlp(),
      progress: toolStatus,
    });
  }

  if (req.method === 'POST' && p === '/api/tools/install-ffmpeg') {
    if (toolStatus.ffmpeg && toolStatus.ffmpeg.busy) return json(res, 200, { ok: false, error: 'التنزيل جارٍ بالفعل' });
    toolStatus.ffmpeg = { busy: true, message: 'جاري البدء...', percent: 0 };
    installFfmpeg({
      toolsDir: TOOLS_DIR,
      onProgress: (st) => { toolStatus.ffmpeg = { busy: true, ...st }; },
    })
      .then(() => { toolStatus.ffmpeg = { busy: false, done: true, message: 'تم تثبيت ffmpeg ✓', percent: 100 }; })
      .catch((e) => { toolStatus.ffmpeg = { busy: false, error: e.message, message: 'فشل التثبيت' }; });
    return json(res, 200, { ok: true, started: true });
  }

  if (req.method === 'POST' && p === '/api/tools/install-ytdlp') {
    if (toolStatus.ytdlp && toolStatus.ytdlp.busy) return json(res, 200, { ok: false, error: 'التنزيل جارٍ بالفعل' });
    toolStatus.ytdlp = { busy: true, message: 'جاري البدء...', percent: 0 };
    installYtDlp({
      toolsDir: TOOLS_DIR,
      onProgress: (st) => { toolStatus.ytdlp = { busy: true, ...st }; },
    })
      .then(() => { toolStatus.ytdlp = { busy: false, done: true, message: 'تم تثبيت yt-dlp ✓', percent: 100 }; })
      .catch((e) => { toolStatus.ytdlp = { busy: false, error: e.message, message: 'فشل التثبيت' }; });
    return json(res, 200, { ok: true, started: true });
  }

  if (req.method === 'POST' && p === '/api/telegram/test') {
    const body = await readBody(req);
    const out = await sendTelegramMessage({
      botToken: body.botToken || settings.telegramBotToken,
      chatId: body.chatId || settings.telegramChatId,
      text: '✅ اختبار إشعارات <b>Deep Drama Media Hub v3.0</b> — الإعداد يعمل بنجاح!',
    });
    return json(res, 200, out);
  }

  /* ---------------- الرفع على Vidara (vidaraa.cc / api.vidara.so) ---------------- */

  if (req.method === 'POST' && p === '/api/vidara/test') {
    const body = await readBody(req).catch(() => ({}));
    const apiKey = String(body.apiKey || settings.vidaraApiKey || '').trim();
    const apiBase = String(body.apiBase || settings.vidaraApiBase || '').trim() || undefined;
    if (!apiKey) return json(res, 200, { ok: false, error: 'أدخل مفتاح Vidara API Key أولاً' });
    try {
      const user = await getVidaraUserInfo(apiKey, { apiBase });
      const folders = await listVidaraFolders(apiKey, { apiBase }).catch(() => []);
      return json(res, 200, { ok: true, user, folders });
    } catch (e) {
      return json(res, 200, { ok: false, error: e.message });
    }
  }

  if (req.method === 'POST' && p === '/api/voe/test') {
    const body = await readBody(req).catch(() => ({}));
    const apiKey = String(body.apiKey || settings.voeApiKey || '').trim();
    const apiBase = String(body.apiBase || settings.voeApiBase || '').trim() || undefined;
    if (!apiKey) return json(res, 200, { ok: false, error: 'أدخل مفتاح VOE API Key أولاً' });
    try {
      const user = await getVoeAccountInfo(apiKey, { apiBase });
      return json(res, 200, { ok: true, user });
    } catch (e) {
      return json(res, 200, { ok: false, error: e.message });
    }
  }

  if (req.method === 'GET' && p === '/api/vidara/folders') {
    if (!settings.vidaraApiKey) return json(res, 200, { ok: false, error: 'لا يوجد API Key', folders: [] });
    try {
      const folders = await listVidaraFolders(settings.vidaraApiKey, { apiBase: settings.vidaraApiBase || undefined });
      return json(res, 200, { ok: true, folders });
    } catch (e) {
      return json(res, 200, { ok: false, error: e.message, folders: [] });
    }
  }

  if (req.method === 'GET' && p === '/api/vidara/uploads') {
    return json(res, 200, { ok: true, items: vidaraUploads.slice(0, 200), total: vidaraUploads.length, txtPath: VIDARA_UPLOADS_TXT });
  }

  if (req.method === 'POST' && p === '/api/vidara/upload-file') {
    const body = await readBody(req);
    const filePath = String(body.path || '').trim();
    const apiKey = String(body.apiKey || settings.vidaraApiKey || '').trim();
    if (!apiKey) return json(res, 200, { ok: false, error: 'أضف مفتاح Vidara API Key في تبويب الإعدادات أولاً' });
    if (!filePath || !fs.existsSync(filePath)) return json(res, 200, { ok: false, error: 'ملف الفيديو غير موجود' });

    const uploadId = randomUUID();
    const title = String(body.title || path.basename(filePath, path.extname(filePath))).trim();
    const folderId = body.folderId !== undefined ? body.folderId : settings.vidaraFolderId || '';
    const folderName = String(body.folderName || path.basename(path.dirname(filePath)) || '').trim();

    (async () => {
      try {
        const upRes = await uploadFileToVidara({
          apiKey,
          apiBase: settings.vidaraApiBase || undefined,
          filePath,
          title,
          folderId,
          folderName,
          onProgress: (pr) => broadcastQueue({ type: 'vidaraUploadProgress', id: uploadId, title, progress: pr }),
        });
        await recordVidaraUpload({ ...upRes, localPath: filePath });
        // حدّث عنصر القائمة لو موجود بنفس الملف
        const qItem = queueState.items.find((x) => x.result && (x.result.files || []).includes(filePath));
        if (qItem) {
          qItem.result.vidara = upRes;
          saveQueue();
          broadcastQueue({ type: 'item', item: sanitizeItemForWire(qItem) });
        }
        broadcastQueue({ type: 'vidaraUploadDone', id: uploadId, result: upRes });
      } catch (e) {
        broadcastQueue({ type: 'vidaraUploadError', id: uploadId, title, error: e.message || String(e) });
      }
    })();

    return json(res, 200, { ok: true, started: true, id: uploadId });
  }

  /* ---------------- النشر على aflam.fun (deep-drama-clone /api/ingest) ---------------- */

  if (req.method === 'POST' && p === '/api/aflam/test') {
    const body = await readBody(req).catch(() => ({}));
    const siteUrl = String(body.siteUrl || settings.aflamSiteUrl || 'https://aflam.fun').trim();
    const ingestKey = String(body.ingestKey || settings.aflamIngestKey || '').trim();
    const out = await testAflamConnection({ siteUrl, ingestKey });
    return json(res, 200, out);
  }

  if (req.method === 'GET' && p === '/api/aflam/published') {
    return json(res, 200, {
      ok: true,
      items: aflamPublished.slice(0, 200),
      total: aflamPublished.length,
      txtPath: AFLAM_PUB_TXT,
    });
  }

  if (req.method === 'POST' && p === '/api/aflam/publish-item') {
    const body = await readBody(req);
    const item = queueState.items.find((x) => x.id === body.itemId);
    if (!item || !item.result || !item.result.vidara) {
      return json(res, 200, { ok: false, error: 'يجب رفع الحلقة على Vidara أولاً قبل النشر على aflam.fun' });
    }
    const siteUrl = String(body.siteUrl || settings.aflamSiteUrl || 'https://aflam.fun').trim();
    const ingestKey = String(body.ingestKey || settings.aflamIngestKey || '').trim();
    if (!ingestKey) return json(res, 200, { ok: false, error: 'أدخل مفتاح INGEST_API_KEY في تبويب الإعدادات أولاً' });
    try {
      const seriesTitle = item.seriesTitle || item.result.title || item.title || 'مسلسل';
      const mapped = mapCategoriesForAflam(item.categories || [], seriesTitle);
      const epNum = item.epNum || 1;
      const pubRes = await publishToAflam({
        siteUrl,
        ingestKey,
        status: settings.aflamStatus || 'published',
        series: {
          slug: makeAflamSlug(seriesTitle),
          title_ar: seriesTitle,
          title_en: item.title_en || item.result.title_en || '',
          synopsis_ar: item.synopsis_ar || item.synopsis || item.result.synopsis_ar || '',
          synopsis_en: item.synopsis_en || item.result.synopsis_en || '',
          poster_url: item.poster || '',
          backdrop_url: item.poster || '',
          category: mapped.category,
          tags: mapped.tags,
          audio_type: mapped.audio_type,
        },
        episode: {
          episode_number: epNum,
          title_ar: item.epNum ? `الحلقة ${String(epNum).padStart(2, '0')}` : seriesTitle,
          duration_sec: Math.max(1, Math.round(item.result.duration || 180)),
          hls_url: item.result.vidara.embedUrl,
          subtitle_ar_url: (item.result.subtitleUrls && item.result.subtitleUrls.ar) || '',
          subtitle_en_url: (item.result.subtitleUrls && item.result.subtitleUrls.en) || '',
          servers: [{ name: 'Vidara', provider: 'vidara', type: 'embed', url: item.result.vidara.embedUrl, priority: 1 }],
        },
      });
      item.result.aflam = pubRes;
      delete item.result.aflamError;
      await recordAflamPublish({ ...pubRes, title: seriesTitle, epNum, embedUrl: item.result.vidara.embedUrl });
      if ((item.aflamDeleteAfterPublish || settings.aflamDeleteAfterPublish) && !item.result.localDeleted) {
        const ver = await verifyAflamPublished({
          siteUrl,
          slug: pubRes.slug,
          epNum,
          embedUrl: item.result.vidara.embedUrl,
          status: settings.aflamStatus || 'published',
        });
        if (ver.ok && ver.verified) {
          await cleanupDownloadedLocalFiles(item.result, item.outDir);
          item.result.localDeleted = true;
          pushItemLog(item, '🧹 تم حذف النسخة المحلية تلقائياً بعد نجاح النشر والتحقق على aflam.fun (الفيديو محفوظ على Vidara).');
        } else {
          pushItemLog(item, `⚠ لم يتم حذف الملف المحلي لأن التحقق على aflam.fun لم ينجح: ${ver.error || 'غير معروف'}`);
        }
      }
      saveQueue();
      broadcastQueue({ type: 'item', item: sanitizeItemForWire(item) });
      return json(res, 200, { ok: true, result: pubRes, localDeleted: !!item.result.localDeleted });
    } catch (e) {
      return json(res, 200, { ok: false, error: e.message });
    }
  }

  /* ---------------- الأتمتة الكاملة (Autopilot Workflow API) ---------------- */

  if (req.method === 'GET' && p === '/api/autopilot/state') {
    return json(res, 200, { ok: true, state: autopilot.getState() });
  }

  if (req.method === 'POST' && p === '/api/autopilot/check') {
    const resCheck = await autopilot.checkReadiness();
    return json(res, 200, resCheck);
  }

  if (req.method === 'POST' && p === '/api/autopilot/config') {
    const body = await readBody(req).catch(() => ({}));
    const out = await autopilot.saveConfig(body);
    return json(res, 200, out);
  }

  if (req.method === 'POST' && p === '/api/autopilot/archive/start') {
    const body = await readBody(req).catch(() => ({}));
    const out = await autopilot.startArchive(body);
    return json(res, 200, out);
  }

  if (req.method === 'POST' && p === '/api/autopilot/archive/pause') {
    return json(res, 200, autopilot.pauseArchive());
  }

  if (req.method === 'POST' && p === '/api/autopilot/archive/resume') {
    return json(res, 200, autopilot.resumeArchive());
  }

  if (req.method === 'POST' && p === '/api/autopilot/archive/stop') {
    return json(res, 200, autopilot.stopArchive());
  }

  if (req.method === 'POST' && p === '/api/autopilot/arabseed/start') {
    const body = await readBody(req).catch(() => ({}));
    const out = await autopilot.startArabseed(body);
    return json(res, 200, out);
  }

  if (req.method === 'POST' && p === '/api/autopilot/arabseed/pause') {
    return json(res, 200, autopilot.pauseArabseed());
  }

  if (req.method === 'POST' && p === '/api/autopilot/arabseed/resume') {
    return json(res, 200, autopilot.resumeArabseed());
  }

  if (req.method === 'POST' && p === '/api/autopilot/arabseed/stop') {
    return json(res, 200, autopilot.stopArabseed());
  }

  if (req.method === 'POST' && p === '/api/autopilot/oscar/start') {
    const body = await readBody(req).catch(() => ({}));
    const out = await autopilot.startOscar(body);
    return json(res, 200, out);
  }

  if (req.method === 'POST' && p === '/api/autopilot/oscar/pause') {
    return json(res, 200, autopilot.pauseOscar());
  }

  if (req.method === 'POST' && p === '/api/autopilot/oscar/resume') {
    return json(res, 200, autopilot.resumeOscar());
  }

  if (req.method === 'POST' && p === '/api/autopilot/oscar/stop') {
    return json(res, 200, autopilot.stopOscar());
  }

  if (req.method === 'POST' && p === '/api/autopilot/watcher/start') {
    const body = await readBody(req).catch(() => ({}));
    const out = await autopilot.startWatcher(body);
    return json(res, 200, out);
  }

  if (req.method === 'POST' && p === '/api/autopilot/watcher/stop') {
    const out = await autopilot.stopWatcher();
    return json(res, 200, out);
  }

  if (req.method === 'POST' && p === '/api/autopilot/watcher/check-now') {
    const body = await readBody(req).catch(() => ({}));
    const out = await autopilot.checkWatcherNow(body);
    return json(res, 200, out);
  }

  if (req.method === 'POST' && p === '/api/autopilot/reset-processed') {
    const out = await autopilot.resetProcessed();
    return json(res, 200, out);
  }

  if (req.method === 'POST' && p === '/api/autopilot/reset-daily') {
    const out = await autopilot.resetDailyUsage();
    return json(res, 200, out);
  }

  if (req.method === 'POST' && p === '/api/autopilot/mirror-now') {
    const out = autopilot.runVidaraMirrorNow();
    return json(res, 200, out);
  }

  if (req.method === 'POST' && p === '/api/autopilot/mirror-voe-now') {
    const out = autopilot.runVoeMirrorNow();
    return json(res, 200, out);
  }

  if (req.method === 'POST' && p === '/api/autopilot/start-both') {
    const body = await readBody(req).catch(() => ({}));
    const out = await autopilot.startBoth(body.archive || {}, body.watcher || {});
    return json(res, 200, out);
  }

  if (req.method === 'POST' && p === '/api/autopilot/stop-all') {
    const out = await autopilot.stopAll();
    return json(res, 200, out);
  }

  /* ---------------- المزامنة ومنع التكرار (Vidara ↔ aflam.fun Sync API) ---------------- */

  if (req.method === 'GET' && p === '/api/sync/state') {
    return json(res, 200, { ok: true, state: syncEngine.getState() });
  }

  if (req.method === 'POST' && p === '/api/sync/config') {
    const body = await readBody(req).catch(() => ({}));
    const out = await syncEngine.saveConfig(body);
    return json(res, 200, out);
  }

  if (req.method === 'POST' && p === '/api/sync/run') {
    const body = await readBody(req).catch(() => ({}));
    const out = await syncEngine.runSync(body);
    return json(res, 200, out);
  }

  if (req.method === 'POST' && p === '/api/sync/stop') {
    return json(res, 200, syncEngine.stopSync());
  }

  if (req.method === 'GET' && p === '/api/clipboard') {
    const text = await readClipboardText();
    return json(res, 200, { ok: true, text });
  }

  /* ---------------- تصفح المجلد الأصلي (Windows Folder Picker) ---------------- */

  if (req.method === 'POST' && p === '/api/browse-folder') {
    const body = await readBody(req).catch(() => ({}));
    const initialDir = body.initialDir && fs.existsSync(String(body.initialDir)) ? String(body.initialDir) : '';
    if (process.platform === 'win32') {
      const escapedInit = initialDir.replace(/'/g, "''");
      const psScript = [
        '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
        'Add-Type -AssemblyName System.Windows.Forms',
        '$f = New-Object System.Windows.Forms.FolderBrowserDialog',
        "$f.Description = 'اختر مجلد الحفظ'",
        '$f.ShowNewFolderButton = $true',
        escapedInit ? `$f.SelectedPath = '${escapedInit}'` : '',
        'if ($f.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $f.SelectedPath }',
      ]
        .filter(Boolean)
        .join('; ');
      return new Promise((resolve) => {
        const child = spawn('powershell.exe', ['-NoProfile', '-STA', '-Command', psScript], { windowsHide: false });
        let out = '';
        child.stdout.on('data', (c) => { out += c.toString('utf8'); });
        child.on('error', (err) => { json(res, 200, { ok: false, error: err.message }); resolve(); });
        child.on('close', () => {
          const picked = out.trim();
          if (picked) json(res, 200, { ok: true, path: picked });
          else json(res, 200, { ok: false, cancelled: true });
          resolve();
        });
      });
    }
    if (process.platform === 'linux') {
      if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
        return json(res, 200, { ok: false, error: 'السيرفر يعمل بدون واجهة رسومية — اكتب مسار المجلد مباشرة' });
      }
      const tryPicker = (cmd, args) =>
        new Promise((resolve) => {
          const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'ignore'] });
          let out = '';
          let failedEnoent = false;
          child.stdout.on('data', (c) => { out += c.toString('utf8'); });
          child.on('error', (err) => { failedEnoent = err && err.code === 'ENOENT'; resolve({ enoent: failedEnoent, out: '' }); });
          child.on('close', (code) => { resolve({ enoent: failedEnoent, code, out: out.trim() }); });
        });
      const zArgs = ['--file-selection', '--directory', '--title=اختر مجلد الحفظ'];
      if (initialDir) zArgs.push(`--filename=${initialDir.replace(/\/+$/, '')}/`);
      let pickedRes = await tryPicker('zenity', zArgs);
      if (pickedRes.enoent) {
        pickedRes = await tryPicker('kdialog', ['--getexistingdirectory', initialDir || process.cwd()]);
      }
      if (pickedRes.enoent) {
        return json(res, 200, { ok: false, error: 'ثبّت zenity (sudo apt install zenity) أو اكتب مسار المجلد مباشرة' });
      }
      if (pickedRes.out) return json(res, 200, { ok: true, path: pickedRes.out });
      return json(res, 200, { ok: false, cancelled: true });
    }
    return json(res, 200, { ok: false, error: 'مدعوم حالياً على Windows وUbuntu/Linux فقط' });
  }

  /* ---------------- جلب وفحص السيرفرات ---------------- */

  if (req.method === 'POST' && p === '/api/resolve') {
    const body = await readBody(req);
    try {
      const pageInfo = await cachedPageInfo(body.url);
      return json(res, 200, {
        ok: true,
        title: pageInfo.title,
        poster: pageInfo.poster || '',
        pageUrl: pageInfo.pageUrl,
        ddEps: pageInfo.ddEps ? { count: Number(pageInfo.ddEps.count) || 0, key: pageInfo.ddEps.key || '' } : null,
        candidates: pageInfo.candidates.map((c) => ({ id: c.id, label: c.label, kind: c.kind, url: c.url, count: c.count || 0 })),
      });
    } catch (e) {
      return json(res, 200, { ok: false, error: e.message });
    }
  }

  if (req.method === 'POST' && p === '/api/probe') {
    const body = await readBody(req);
    try {
      const pageInfo = await cachedPageInfo(body.url);
      const cand = pickCandidate(pageInfo, body.serverId);
      if (!cand) throw new Error('لا يوجد سيرفر');
      const src = await resolveCandidate(pageInfo, cand);
      const info = await getStreamInfo(src, null, body.quality || 'best');
      return json(res, 200, {
        ok: true,
        kind: info.kind,
        source: info.source,
        title: info.title,
        quality: info.chosen ? `${info.chosen.resolution} @ ${Math.round(info.chosen.bandwidth / 1000)} kbps` : 'ملف مباشر',
        resolution: info.chosen ? info.chosen.resolution : '',
        bandwidth: info.chosen ? info.chosen.bandwidth : 0,
        variants: (info.variants || []).map((v) => ({
          index: v.index,
          resolution: v.resolution,
          height: v.height || v.h || 0,
          bandwidth: v.bandwidth,
          estSizeBytes: v.estSizeBytes || 0,
          label: v.label || v.resolution || '',
        })),
        duration: info.kind === 'hls' ? info.media.duration : 0,
        durationText: info.kind === 'hls' ? fmtDuration(info.media.duration) : '',
        segments: info.kind === 'hls' ? info.media.segments.length : 0,
        hasAes128: info.kind === 'hls' ? !!info.media.hasAes128 : false,
        subtitles: (info.subtitles || []).map((s) => s.lang),
      });
    } catch (e) {
      return json(res, 200, { ok: false, error: e.message });
    }
  }

  /* ---------------- المسارات الكلاسيكية (توافق خلفي) ---------------- */

  if (req.method === 'POST' && p === '/api/download') {
    const body = await readBody(req);
    let pageInfo;
    try { pageInfo = await cachedPageInfo(body.url); } catch (e) { return json(res, 400, { ok: false, error: e.message }); }
    const cand = pickCandidate(pageInfo, body.serverId);
    if (!cand) return json(res, 400, { ok: false, error: 'لا يوجد سيرفر محدد' });

    const jobId = randomUUID();
    const controller = new AbortController();
    const job = { id: jobId, controller, subscribers: new Set(), events: [], done: false, cancelled: false, createdAt: Date.now() };
    jobs.set(jobId, job);

    const outDir = body.outDir && String(body.outDir).trim() ? path.resolve(String(body.outDir).trim()) : process.cwd();
    (async () => {
      try {
        const result = await runDownload({
          pageInfo,
          candidate: cand,
          outDir,
          name: body.name || null,
          format: body.format || 'auto',
          quality: body.quality || 'best',
          subs: body.subs !== false,
          subMode: body.subMode || null,
          concurrency: Math.max(1, Math.min(32, parseInt(body.concurrency, 10) || Number(settings.concurrency) || 16)),
          fresh: !!body.fresh,
          keepParts: !!body.keepParts,
          signal: controller.signal,
          onEvent: (ev) => emitLegacy(job, ev),
        });
        job.done = true;
        emitLegacy(job, { type: 'finished', result });
      } catch (e) {
        job.done = true;
        const cancelled = controller.signal.aborted || /الإلغاء/.test(e.message || '');
        emitLegacy(job, { type: 'failed', error: e.message || String(e), cancelled });
      }
    })();
    return json(res, 200, { ok: true, jobId });
  }

  if (req.method === 'GET' && p.startsWith('/api/events/')) {
    const jobId = decodeURIComponent(p.slice('/api/events/'.length));
    const job = jobs.get(jobId);
    if (!job) return json(res, 404, { ok: false, error: 'المهمة غير موجودة' });
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive' });
    res.write('retry: 2000\n\n');
    for (const evt of job.events) res.write(`data: ${JSON.stringify(evt)}\n\n`);
    job.subscribers.add(res);
    const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch {} }, 15000);
    req.on('close', () => { clearInterval(ping); job.subscribers.delete(res); });
    return;
  }

  if (req.method === 'POST' && p.startsWith('/api/cancel/')) {
    const jobId = decodeURIComponent(p.slice('/api/cancel/'.length));
    const job = jobs.get(jobId);
    if (!job) return json(res, 404, { ok: false, error: 'المهمة غير موجودة' });
    job.cancelled = true;
    try { job.controller.abort(); } catch {}
    return json(res, 200, { ok: true });
  }

  if (req.method === 'POST' && p === '/api/open') {
    const body = await readBody(req);
    const target = String(body.path || '').trim();
    try {
      if (!target || !path.isAbsolute(target)) throw new Error('مسار غير صالح');
      const st = await fsp.stat(target);
      if (process.platform === 'win32') {
        if (st.isDirectory()) spawn('explorer.exe', [target], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
        else spawn('explorer.exe', ['/select,', target], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
      } else if (process.platform === 'darwin') {
        spawn('open', [st.isDirectory() ? target : path.dirname(target)], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
      } else {
        if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
          return json(res, 200, { ok: false, error: 'لا توجد واجهة رسومية على السيرفر — المسار: ' + target });
        }
        spawn('xdg-open', [st.isDirectory() ? target : path.dirname(target)], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
      }
      return json(res, 200, { ok: true });
    } catch (e) {
      return json(res, 200, { ok: false, error: e.message });
    }
  }

  if (req.method === 'POST' && p === '/api/shutdown') {
    autopilot.shutdown();
    db.saveNowSync();
    await stopLanServer();
    json(res, 200, { ok: true });
    setTimeout(() => process.exit(0), 200);
    return;
  }

  return json(res, 404, { ok: false, error: 'not found' });
}

/* -------------------------- الخادم الرئيسي + PWA -------------------------- */

const ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7c5cff"/><stop offset="1" stop-color="#22d3ee"/></linearGradient></defs><rect width="128" height="128" rx="28" fill="url(#g)"/><path d="M48 38l44 26-44 26V38z" fill="#fff"/></svg>`;

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${HOST}:${PORT}`);
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    if (req.method === 'GET' && url.pathname === '/manifest.json') {
      return json(res, 200, {
        name: 'Deep Drama Media Hub',
        short_name: 'DeepDrama',
        start_url: '/',
        display: 'standalone',
        background_color: '#0b0d14',
        theme_color: '#7c5cff',
        icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml' }],
      });
    }
    if (req.method === 'GET' && url.pathname === '/icon.svg') {
      res.writeHead(200, { 'content-type': 'image/svg+xml', 'cache-control': 'max-age=86400' });
      res.end(ICON_SVG);
      return;
    }
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      const html = await fsp.readFile(GUI_HTML);
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(html);
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('404');
  } catch (e) {
    logServer('خطأ في الخادم: ' + (e && e.stack ? e.stack : e));
    try { json(res, 500, { ok: false, error: e.message }); } catch {}
  }
});

server.on('error', async (e) => {
  if (e.code === 'EADDRINUSE' && PORT === BASE_PORT && !triedReplaceStale) {
    triedReplaceStale = true;
    try {
      const cfg = await (await fetch(`http://${HOST}:${PORT}/api/config`, { signal: AbortSignal.timeout(1500) })).json();
      const q = await (await fetch(`http://${HOST}:${PORT}/api/queue`, { signal: AbortSignal.timeout(1500) })).json().catch(() => ({}));
      const active = Number(q.activeCount || 0) || (Array.isArray(q.items) ? q.items.filter((x) => x.status === 'running').length : 0);
      if (cfg && cfg.buildId !== BUILD_ID && active === 0) {
        logServer(`↻ تم العثور على نسخة قديمة على المنفذ ${PORT} — جاري استبدالها بالنسخة الأحدث...`);
        await fetch(`http://${HOST}:${PORT}/api/shutdown`, { method: 'POST', signal: AbortSignal.timeout(1500) }).catch(() => {});
        await new Promise((r) => setTimeout(r, 450));
        server.listen(PORT, HOST);
        return;
      }
    } catch {}
  }
  if (e.code === 'EADDRINUSE' && PORT < BASE_PORT + 20) {
    PORT++;
    server.listen(PORT, HOST);
    return;
  }
  logServer('خطأ في الخادم: ' + (e && e.message ? e.message : e));
  process.exit(1);
});

server.on('listening', () => {
  const openHost = HOST === '0.0.0.0' ? '127.0.0.1' : HOST;
  const addr = `http://${openHost}:${PORT}`;
  const runHint = process.platform === 'win32'
    ? 'اترك هذه النافذة مفتوحة أو استخدم «تشغيل-صامت.vbs»'
    : 'اترك هذه النافذة مفتوحة أو استخدم ./start-ubuntu.sh';
  logServer('');
  logServer('  🎬  Deep Drama Media Hub v3.7 يعمل الآن');
  logServer(`  الرابط: ${addr}`);
  if (HOST === '0.0.0.0') {
    const lan = getLanAddresses()[0];
    if (lan) logServer(`  رابط الشبكة: http://${lan}:${PORT}`);
  }
  logServer(`  (${runHint})`);
  logServer('');
  const canOpenBrowser = !NO_OPEN && (process.platform !== 'linux' || !!(process.env.DISPLAY || process.env.WAYLAND_DISPLAY));
  if (canOpenBrowser) {
    try {
      let child;
      if (process.platform === 'win32') child = spawn('cmd', ['/c', 'start', '', addr], { detached: true, stdio: 'ignore' });
      else if (process.platform === 'darwin') child = spawn('open', [addr], { detached: true, stdio: 'ignore' });
      else child = spawn('xdg-open', [addr], { detached: true, stdio: 'ignore' });
      child.on('error', () => {});
      child.unref();
    } catch {}
  }
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    try { autopilot.shutdown(); } catch {}
    try { db.saveNowSync(); } catch {}
    process.exit(0);
  });
}

server.listen(PORT, HOST);
