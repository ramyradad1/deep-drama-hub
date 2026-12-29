/**
 * lib/autopilot.mjs — محرك الأتمتة الكاملة (Parallel Workflow Engine)
 * يدعم تشغيل عاملَين مستقلَّين تماماً على التوازي في نفس الوقت:
 *   1) أتمتة الأرشيف الشاملة (Archive Worker)
 *   2) المراقبة الحية الدائمة 24/7 (Live Watcher Worker)
 * مع أقفال منع تكرار مشتركة (inFlightUrls / inFlightEpisodes) بحيث لا يتصادم العاملان أبداً
 * ولا يُرفع أو يُنشر نفس العمل أو الحلقة مرتين، مع عزل كامل لأزرار الإيقاف والاستئناف.
 *
 * مراحل كل عمل (6 مراحل آمنة):
 *   1) سحب بيانات العمل / الأرشيف (deep-drama.net)
 *   2) تنزيل الحلقة (أو المسلسل حلقة بحلقة لتقليل استهلاك المساحة)
 *   3) رفع على Vidara (streaming + progress)
 *   4) نشر على aflam.fun بنفس التصنيفات والبوستر والقصة
 *   5) التحقق الفعلي من ظهور العمل والحلقة على aflam.fun
 *   6) حذف المجلد والملف المحلي بأمان فقط بعد نجاح التحقق (والفيديو يبقى على Vidara)
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  getPageInfo,
  fetchDdEpsData,
  ensureBilingualMetadata,
  resolveVoe,
  runDownload,
  orderCandidates,
  runYtDlpFallback,
  findFfmpeg,
  findYtDlp,
  sanitizeName,
  SCRIPT_DIR,
} from './core.mjs';
import {
  crawlSiteLinks,
  fetchSiteLatestReleases,
  DEFAULT_DOMAINS,
} from './scraper.mjs';
import {
  isArabSeedUrl,
  parseArabSeedEpisodeTitle,
  fetchArabSeedLatestAll,
  fetchArabSeedLatestSmart,
} from './arabseed.mjs';
import {
  isOscarUrl,
  isOscarWorkUrl,
  crawlOscarCatalog,
  fetchOscarLatestReleases,
} from './oscar.mjs';
import {
  getVidaraUserInfo,
  uploadFileToVidara,
  remoteUploadUrlToVidara,
} from './vidara-upload.mjs';
import {
  getVoeAccountInfo,
  uploadFileToVoe,
} from './voe-upload.mjs';
import {
  cleanSeoArabicTitle,
  mapCategoriesForAflam,
  makeAflamSlug,
  normalizeArabicTitleKey,
  fetchAllAflamCatalog,
  getAflamHealth,
  checkAflamSeoHealth,
  testAflamConnection,
  publishToAflam,
  verifyAflamPublished,
} from './aflam-publish.mjs';

function isStrictlyInside(childPath, parentPath) {
  if (!childPath || !parentPath) return false;
  const rel = path.relative(path.resolve(parentPath), path.resolve(childPath));
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

const PROTECTED_DIR_NAMES = new Set([
  '.git',
  'lib',
  'public',
  'tools',
  'clips',
  'node_modules',
  'data',
  'docs',
  'tests',
  '__pycache__',
  '.venv',
  'venv',
  'scripts',
]);

const MEDIA_ARTIFACT_RE = /\.(mp4|ts|mkv|webm|m4a|mp3|part|ytdl|vtt|srt)$/i;
const STRAY_META_FILES = new Set(['metadata.json', 'info.txt', 'thumb.jpg', '.meta.json', '.DS_Store', 'Thumbs.db']);
const SOURCE_CODE_EXT_RE = /\.(mjs|cjs|js|py|html|css|sh|ps1|bat|cmd|md)$/i;

async function calcDirSize(dirPath, depth = 0) {
  if (depth > 4) return 0;
  let total = 0;
  try {
    const entries = await fsp.readdir(dirPath, { withFileTypes: true });
    for (const ent of entries) {
      const full = path.join(dirPath, ent.name);
      if (ent.isDirectory()) {
        total += await calcDirSize(full, depth + 1);
      } else if (ent.isFile()) {
        const st = await fsp.stat(full).catch(() => null);
        if (st) total += st.size;
      }
    }
  } catch {}
  return total;
}

function isProtectedPath(resolvedPath, baseCandidates, protectedRoots) {
  const lower = resolvedPath.toLowerCase();
  if (protectedRoots.has(lower)) return true;
  for (const base of baseCandidates) {
    if (isStrictlyInside(resolvedPath, base)) {
      const rel = path.relative(base, resolvedPath);
      const topSeg = rel.split(path.sep)[0];
      if (topSeg && PROTECTED_DIR_NAMES.has(topSeg.toLowerCase())) {
        return true;
      }
    }
  }
  return false;
}

async function isEmptyOrMetaOnly(dirPath) {
  try {
    const entries = await fsp.readdir(dirPath, { withFileTypes: true });
    if (entries.length === 0) return true;
    return entries.every((e) => e.isFile() && STRAY_META_FILES.has(e.name));
  } catch {
    return false;
  }
}

export async function cleanupLocalResult(result, protectedBaseDirs = []) {
  const deleted = { deletedFiles: 0, removedDirs: [], freedBytes: 0 };
  if (!result || typeof result !== 'object') return deleted;

  const baseCandidates = [...new Set(
    [...protectedBaseDirs, SCRIPT_DIR, process.cwd()]
      .filter(Boolean)
      .map((d) => path.resolve(d)),
  )];
  const protectedRoots = new Set(baseCandidates.map((p) => p.toLowerCase()));

  const files = Array.isArray(result.files) ? result.files : [];
  for (const fpRaw of files) {
    const fp = typeof fpRaw === 'string' ? fpRaw : (fpRaw && fpRaw.path ? fpRaw.path : '');
    if (!fp) continue;
    try {
      const st = await fsp.stat(fp).catch(() => null);
      if (st && st.isFile()) deleted.freedBytes += st.size;
      await fsp.rm(fp, { force: true });
      deleted.deletedFiles++;
    } catch {}
  }

  const targetDir = result.folder || result.dir || (files[0] ? path.dirname(typeof files[0] === 'string' ? files[0] : (files[0]?.path || '')) : '');
  if (!targetDir) return deleted;
  const resolvedDir = path.resolve(targetDir);
  if (isProtectedPath(resolvedDir, baseCandidates, protectedRoots)) return deleted;
  if (!baseCandidates.some((b) => isStrictlyInside(resolvedDir, b))) return deleted;

  try {
    const exists = fs.existsSync(resolvedDir);
    if (exists) {
      const remainingBytes = await calcDirSize(resolvedDir);
      deleted.freedBytes += remainingBytes;
      await fsp.rm(resolvedDir, { recursive: true, force: true });
      deleted.removedDirs.push(resolvedDir);
    }
  } catch {}

  // Remove empty / metadata-only parent series folder cleanly
  try {
    const parentDir = path.dirname(resolvedDir);
    if (
      !isProtectedPath(parentDir, baseCandidates, protectedRoots) &&
      baseCandidates.some((b) => isStrictlyInside(parentDir, b)) &&
      (await isEmptyOrMetaOnly(parentDir))
    ) {
      deleted.freedBytes += await calcDirSize(parentDir);
      await fsp.rm(parentDir, { recursive: true, force: true });
      deleted.removedDirs.push(parentDir);
    }
  } catch {}

  return deleted;
}

async function classifyOrphanDir(dirPath, depth = 0) {
  if (depth > 3) return { hasArtifact: false, hasSource: false, isEmpty: false };
  let entries = [];
  try {
    entries = await fsp.readdir(dirPath, { withFileTypes: true });
  } catch {
    return { hasArtifact: false, hasSource: false, isEmpty: false };
  }
  if (entries.length === 0) return { hasArtifact: false, hasSource: false, isEmpty: true };
  let hasArtifact = false;
  let hasSource = false;
  for (const ent of entries) {
    const name = ent.name;
    const lower = name.toLowerCase();
    if (PROTECTED_DIR_NAMES.has(lower)) return { hasArtifact: false, hasSource: true, isEmpty: false };
    if (ent.isDirectory()) {
      if (lower.endsWith('.parts')) {
        hasArtifact = true;
        continue;
      }
      const sub = await classifyOrphanDir(path.join(dirPath, name), depth + 1);
      if (sub.hasSource) return { hasArtifact: false, hasSource: true, isEmpty: false };
      if (sub.hasArtifact) hasArtifact = true;
    } else if (ent.isFile()) {
      if (SOURCE_CODE_EXT_RE.test(lower)) {
        hasSource = true;
      } else if (lower.endsWith('.json') && lower !== 'metadata.json' && lower !== '.meta.json') {
        hasSource = true;
      } else if (MEDIA_ARTIFACT_RE.test(lower) || STRAY_META_FILES.has(name)) {
        hasArtifact = true;
      }
    }
  }
  return { hasArtifact, hasSource, isEmpty: false };
}

export async function sweepOrphanDownloads({
  baseDirs = [],
  activeDirs = new Set(),
  force = false,
  log = () => {},
} = {}) {
  const uniqueBases = [...new Set(baseDirs.filter(Boolean).map((d) => path.resolve(d)))];
  const protectedRoots = new Set(uniqueBases.map((d) => d.toLowerCase()));
  const activeResolved = [...activeDirs].map((d) => path.resolve(d).toLowerCase());
  const isBusy = (dirPath) => {
    const lower = path.resolve(dirPath).toLowerCase();
    return activeResolved.some((a) => a === lower || a.startsWith(lower + path.sep) || lower.startsWith(a + path.sep));
  };

  let freedBytes = 0;
  let removedDirs = 0;
  let removedTmpDirs = 0;
  const now = Date.now();
  const minAgeMs = force ? 0 : 2 * 60 * 1000;

  // 1) Clean leftover temp mirror directories in os.tmpdir()
  try {
    const tmpRoot = os.tmpdir();
    const tmpEntries = await fsp.readdir(tmpRoot, { withFileTypes: true });
    for (const ent of tmpEntries) {
      if (!ent.isDirectory()) continue;
      if (!/^(vidara-mirror-|voe-mirror-)/i.test(ent.name)) continue;
      const full = path.join(tmpRoot, ent.name);
      if (isBusy(full)) continue;
      const st = await fsp.stat(full).catch(() => null);
      if (!force && st && now - st.mtimeMs < minAgeMs) continue;
      const sz = await calcDirSize(full);
      await fsp.rm(full, { recursive: true, force: true }).catch(() => {});
      freedBytes += sz;
      removedTmpDirs++;
    }
  } catch {}

  // 2) Clean orphan download folders (never touches source files, database.json, clips/, tools/, lib/, .git/)
  for (const base of uniqueBases) {
    let entries = [];
    try {
      entries = await fsp.readdir(base, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      if (PROTECTED_DIR_NAMES.has(ent.name.toLowerCase())) continue;
      const full = path.resolve(base, ent.name);
      if (protectedRoots.has(full.toLowerCase()) || isBusy(full)) continue;
      const st = await fsp.stat(full).catch(() => null);
      if (!force && st && now - st.mtimeMs < minAgeMs) continue;
      const info = await classifyOrphanDir(full);
      if (info.hasSource) continue;
      if (info.hasArtifact || info.isEmpty) {
        const sz = await calcDirSize(full);
        await fsp.rm(full, { recursive: true, force: true }).catch(() => {});
        freedBytes += sz;
        removedDirs++;
      }
    }
  }

  const freedMB = (freedBytes / (1024 * 1024)).toFixed(1);
  if (removedDirs > 0 || removedTmpDirs > 0) {
    log(`🧹 تنظيف تلقائي: تم مسح ${removedDirs} مجلد تحميل + ${removedTmpDirs} مجلد مؤقت (توفير ${freedMB} MB)`);
  }
  return { ok: true, freedBytes, freedMB: Number(freedMB), removedDirs, removedTmpDirs };
}

function normalizeUrl(u) {
  return String(u || '').split('#')[0].trim();
}

function normalizeKeywordList(input) {
  if (Array.isArray(input)) return input.map((s) => String(s || '').trim()).filter(Boolean);
  return String(input || '')
    .split(/[,،\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function matchesKeywords(item, filterKeywords = [], excludeKeywords = []) {
  const hay = `${item.title || ''} ${item.excerpt || ''}`.toLowerCase();
  const inc = normalizeKeywordList(filterKeywords).map((k) => k.toLowerCase());
  const exc = normalizeKeywordList(excludeKeywords).map((k) => k.toLowerCase());
  if (inc.length && !inc.some((k) => hay.includes(k))) return false;
  if (exc.length && exc.some((k) => hay.includes(k))) return false;
  return true;
}

const STAGE_INDEX = {
  idle: 0,
  crawl: 1,
  resolve: 1,
  quota: 1,
  download: 2,
  upload: 3,
  publish: 4,
  verify: 5,
  cleanup: 6,
  done: 6,
};

export const DEFAULT_DAILY_LIMITS = {
  maxUploadsPerDay: 400,
  maxEpisodesPerDay: 400,
};

function getUtcDateKey(ts = Date.now()) {
  const d = new Date(ts);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function getNextUtcMidnightMs(ts = Date.now()) {
  const d = new Date(ts);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 0, 10, 0);
}

export function parseVidara429Info(errMsg) {
  const msg = String(errMsg || '');
  const isLimit = /\b429\b|daily\s+upload\s+limit|limit\s+reached/i.test(msg);
  if (!isLimit) return { isLimit: false, cap: null, used: null, resetsAtUtc: false };
  const capMatch = msg.match(/can\s+upload\s+(\d+)\s+files?\s+per\s+day/i);
  const usedMatch = msg.match(/has\s+used\s+(\d+)/i);
  return {
    isLimit: true,
    cap: capMatch ? Number(capMatch[1]) : null,
    used: usedMatch ? Number(usedMatch[1]) : null,
    resetsAtUtc: /00:00\s*UTC/i.test(msg),
  };
}

export function isTransientNetError(errMsg) {
  const msg = String(errMsg || '');
  return /\b(429|500|502|503|504|520|521|522|523|524|525|526|530|1101|1102)\b|cloudflare|cf-ray|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|fetch\s+failed|socket\s+hang\s+up|network|timed?\s*out/i.test(msg);
}

export function getFreeDiskBytes(dirPath) {
  try {
    if (typeof fs.statfsSync !== 'function') return null;
    const target = dirPath && fs.existsSync(dirPath) ? dirPath : SCRIPT_DIR;
    const st = fs.statfsSync(target);
    if (!st || typeof st.bavail !== 'number' || typeof st.bsize !== 'number') return null;
    return st.bavail * st.bsize;
  } catch {
    return null;
  }
}

function formatCountdown(sec) {
  const total = Math.max(0, Math.round(Number(sec) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${String(h).padStart(2, '0')}h ${String(m).padStart(2, '0')}m`;
  if (m > 0) return `${String(m).padStart(2, '0')}m ${String(s).padStart(2, '0')}s`;
  return `${s}s`;
}

function clampDailyLimit(val, fallback) {
  const num = Number(val);
  if (!Number.isFinite(num) || num < 0) return fallback;
  return Math.min(100000, Math.round(num));
}

export function ensureDailyQuota(db) {
  if (!db.data.autopilot || typeof db.data.autopilot !== 'object') db.data.autopilot = {};
  const ap = db.data.autopilot;
  if (!ap.dailyLimits || typeof ap.dailyLimits !== 'object') {
    ap.dailyLimits = { ...DEFAULT_DAILY_LIMITS };
  }
  ap.dailyLimits.maxUploadsPerDay = clampDailyLimit(
    ap.dailyLimits.maxUploadsPerDay,
    DEFAULT_DAILY_LIMITS.maxUploadsPerDay,
  );
  ap.dailyLimits.maxEpisodesPerDay = clampDailyLimit(
    ap.dailyLimits.maxEpisodesPerDay,
    DEFAULT_DAILY_LIMITS.maxEpisodesPerDay,
  );
  const today = getUtcDateKey();
  const now = Date.now();
  if (!ap.dailyUsage || typeof ap.dailyUsage !== 'object' || ap.dailyUsage.date !== today) {
    ap.dailyUsage = {
      date: today,
      uploads: 0,
      voeUploads: 0,
      episodes: 0,
      vidaraCooldownUntil: 0,
      lastLimitReason: '',
    };
  }
  ap.dailyUsage.uploads = Math.max(0, Number(ap.dailyUsage.uploads) || 0);
  ap.dailyUsage.voeUploads = Math.max(0, Number(ap.dailyUsage.voeUploads) || 0);
  ap.dailyUsage.episodes = Math.max(0, Number(ap.dailyUsage.episodes) || 0);
  ap.dailyUsage.vidaraCooldownUntil = Math.max(0, Number(ap.dailyUsage.vidaraCooldownUntil) || 0);
  ap.dailyUsage.lastLimitReason = String(ap.dailyUsage.lastLimitReason || '');
  if (ap.dailyUsage.vidaraCooldownUntil > 0 && ap.dailyUsage.vidaraCooldownUntil <= now) {
    ap.dailyUsage.vidaraCooldownUntil = 0;
    ap.dailyUsage.lastLimitReason = '';
  }
  return { limits: ap.dailyLimits, usage: ap.dailyUsage };
}

const TRAILER_NOISE_RE = /\b(?:trailer|teaser|promo)\b|(?:^|\s)(?:إعلان|اعلان|تريلر|برومو)(?:\s|$)/i;
const CAM_RIP_RE = /\b(?:cam|hdcam|ts|telesync|camrip|hdts)\b|نسخة\s*كاميرا|تصوير\s*سينما/i;
const PERMANENT_FAIL_RE = /\b404\b|محذوف|غير\s+متاح|لا\s+توجد\s+سيرفرات|لم\s+يتم\s+العثور\s+على\s+أي\s+سيرفرات/i;

function isTrailerNoise(title) {
  return TRAILER_NOISE_RE.test(String(title || ''));
}

function extractYearSimple(raw) {
  const m = String(raw || '').match(/\b((?:19[7-9]|20[0-3])\d)\b/);
  return m ? Number(m[1]) : 0;
}

const BUCKET_TRAFFIC_BONUS = {
  'foreign-movies': 20,
  'arabic-movies': 18,
  'indian-movies': 14,
  'asian-movies': 14,
  'turkish-movies': 12,
  'cartoon-movies': 14,
  'dubbed-movies': 14,
  ramadan: 22,
  'turkish-series': 16,
  'arabic-series': 16,
  'foreign-series': 14,
  'asian-series': 14,
  'anime-series': 14,
  'indian-series': 12,
};

export function scoreWorkForTraffic(item) {
  const title = String(item?.title || '');
  const url = String(item?.url || '');
  const bucket = String(item?.bucket || '').toLowerCase();
  let score = 0;

  if (/\b2026\b/.test(title)) score += 45;
  else if (/\b2025\b/.test(title)) score += 30;
  else if (/\b2024\b/.test(title)) score += 12;
  else if (/\b(?:19[5-9]\d|20[01]\d)\b/.test(title)) score -= 25;

  if (bucket && BUCKET_TRAFFIC_BONUS[bucket]) score += BUCKET_TRAFFIC_BONUS[bucket];
  if (/رمضان|ramadan/i.test(title)) score += 35;
  if (isArabSeedUrl(url)) score += 25;
  if (/^\s*(?:فيلم|فلم)\b/i.test(title) && !/(?:الحلقة|حلقة)/i.test(title)) score += 15;
  if (/(?:الحلقة|حلقة)\s*0*1\b|الحلقة\s+الأولى|-eps1\/?$/i.test(`${title} ${url}`)) score += 12;
  if (/تركي|انمي|أنمي|هندي|أجنبي|اجنبي|عربي|مدبلج|مترجم/i.test(title)) score += 8;

  const pubAt = Number(item?.publishedAt || 0);
  if (pubAt > 0) {
    const ageMs = Date.now() - pubAt;
    if (ageMs >= 0 && ageMs <= 48 * 3600 * 1000) score += 20;
    else if (ageMs >= 0 && ageMs <= 7 * 24 * 3600 * 1000) score += 10;
  }

  if (CAM_RIP_RE.test(title)) score -= 50;
  return score;
}

export function scoreMirrorJob(job) {
  if (!job || typeof job !== 'object') return -9999;
  const title = String(job.seriesTitle || job.slug || '');
  const cat = String(job.category || '');
  const srcUrl = String(job.sourceUrl || '');
  let score = 0;

  const isCinema =
    Boolean(job.isArabSeed) ||
    isArabSeedUrl(srcUrl) ||
    /^(?:أفلام|مسلسلات\s+(?:رمضان|تركي|عربي|أجنبي|أنمي))/.test(cat);
  if (isCinema) score += 45;

  const year = Number(job.year) || extractYearSimple(title);
  if (year === 2026) score += 30;
  else if (year === 2025) score += 20;
  else if (year === 2024) score += 8;

  if (/رمضان|ramadan/i.test(`${title} ${cat}`)) score += 20;
  if (Number(job.epNum) === 1 || /فيلم/.test(cat)) score += 15;

  score -= 15 * (Number(job.retries) || 0);

  const queuedAt = Number(job.queuedAt || 0);
  if (queuedAt > 0 && Date.now() - queuedAt <= 72 * 3600 * 1000) score += 5;

  return score;
}

export function pickNextVidaraMirrorJob(queue) {
  if (!Array.isArray(queue) || queue.length === 0) return null;
  let bestIdx = 0;
  let bestScore = scoreMirrorJob(queue[0]);
  let bestQueuedAt = Number(queue[0]?.queuedAt) || Infinity;
  for (let i = 1; i < queue.length; i++) {
    const sc = scoreMirrorJob(queue[i]);
    const qt = Number(queue[i]?.queuedAt) || Infinity;
    if (sc > bestScore || (sc === bestScore && qt < bestQueuedAt)) {
      bestIdx = i;
      bestScore = sc;
      bestQueuedAt = qt;
    }
  }
  return queue.splice(bestIdx, 1)[0];
}

export function prioritizeWorkItems(items, { interleaveRatio = false, ratio = 2, preserveBuckets = false } = {}) {
  const filtered = (Array.isArray(items) ? items : []).filter((it) => it && it.url && !isTrailerNoise(it.title));
  const cmp = (a, b) => {
    const diff = scoreWorkForTraffic(b) - scoreWorkForTraffic(a);
    if (diff !== 0) return diff;
    return (Number(b.publishedAt) || 0) - (Number(a.publishedAt) || 0);
  };
  const balanceBuckets = (list) => {
    const hasBucket = preserveBuckets || list.some((it) => Boolean(it.bucket));
    if (!hasBucket) return [...list].sort(cmp);
    const groups = new Map();
    for (const it of list) {
      const k = String(it.bucket || '_other');
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(it);
    }
    const buckets = [...groups.values()].map((g) => g.sort(cmp));
    // Order buckets by their top item's score so highest-demand categories lead first
    buckets.sort((a, b) => cmp(a[0], b[0]));
    const balanced = [];
    const cursors = buckets.map(() => 0);
    while (true) {
      let progressed = false;
      for (let i = 0; i < buckets.length; i++) {
        if (cursors[i] < buckets[i].length) {
          balanced.push(buckets[i][cursors[i]++]);
          progressed = true;
        }
      }
      if (!progressed) break;
    }
    return balanced;
  };
  if (!interleaveRatio) {
    return balanceBuckets(filtered);
  }
  const step = Math.max(1, Math.min(6, Number(ratio) || 2));
  const asd = balanceBuckets(filtered.filter((it) => isArabSeedUrl(it.url)));
  const dd = filtered.filter((it) => !isArabSeedUrl(it.url)).sort(cmp);
  const out = [];
  let ai = 0;
  let di = 0;
  while (ai < asd.length || di < dd.length) {
    for (let k = 0; k < step && ai < asd.length; k++) out.push(asd[ai++]);
    if (di < dd.length) out.push(dd[di++]);
  }
  return out;
}

function isInFailureCooldown(ap, normUrl, now = Date.now()) {
  const rec = ap?.failedUrls?.[normUrl];
  return Boolean(rec && Number(rec.nextRetryAt) > now);
}

function recordWorkFailure(ap, normUrl, errMsg) {
  if (!ap.failedUrls || typeof ap.failedUrls !== 'object') ap.failedUrls = {};
  const now = Date.now();
  const prev = ap.failedUrls[normUrl];
  const attempts = (Number(prev?.attempts) || 0) + 1;
  const msg = String(errMsg || '').slice(0, 200);
  let cooldownMs;
  if (PERMANENT_FAIL_RE.test(msg)) {
    cooldownMs = 24 * 60 * 60 * 1000;
  } else if (attempts === 1) {
    cooldownMs = 30 * 60 * 1000;
  } else if (attempts === 2) {
    cooldownMs = 2 * 60 * 60 * 1000;
  } else if (attempts === 3) {
    cooldownMs = 12 * 60 * 60 * 1000;
  } else {
    cooldownMs = 24 * 60 * 60 * 1000;
  }
  ap.failedUrls[normUrl] = {
    attempts,
    lastFailedAt: now,
    nextRetryAt: now + cooldownMs,
    lastError: msg,
  };
}

function clearWorkFailure(ap, normUrl) {
  if (ap?.failedUrls && ap.failedUrls[normUrl]) {
    delete ap.failedUrls[normUrl];
  }
}

function isAlreadyLiveInCatalog(liveCatalog, item) {
  if (!liveCatalog || !item) return false;
  const url = String(item.url || '');
  const title = String(item.title || '');
  const hasStream = (ep) => Boolean(ep && (ep.hls_url || (Array.isArray(ep.servers) && ep.servers.some((sv) => sv && sv.url))));

  if (isArabSeedUrl(url)) {
    const epInfo = parseArabSeedEpisodeTitle(title);
    const parentTitle = epInfo.seriesTitle || title;
    const slug = makeAflamSlug(parentTitle);
    const titleKey = normalizeArabicTitleKey(parentTitle);
    let existing = liveCatalog.bySlug?.get(slug) || null;
    if (!existing && titleKey && liveCatalog.byTitleKey?.has(titleKey)) {
      const grp = liveCatalog.byTitleKey.get(titleKey);
      existing = [...grp].sort((a, b) => (b.episodes?.length || 0) - (a.episodes?.length || 0))[0] || null;
    }
    if (!existing || !Array.isArray(existing.episodes)) return false;
    if (epInfo.isSeriesEpisode && epInfo.episodeNumber) {
      return existing.episodes.some((ep) => Number(ep.episode_number) === Number(epInfo.episodeNumber) && hasStream(ep));
    }
    return existing.episodes.some(hasStream);
  }

  // Deep Drama: only pre-skip single-episode movies already streamed (multi-ep series may have new episodes)
  const slug = makeAflamSlug(title);
  const titleKey = normalizeArabicTitleKey(title);
  let existing = liveCatalog.bySlug?.get(slug) || null;
  if (!existing && titleKey && liveCatalog.byTitleKey?.has(titleKey)) {
    const grp = liveCatalog.byTitleKey.get(titleKey);
    existing = [...grp].sort((a, b) => (b.episodes?.length || 0) - (a.episodes?.length || 0))[0] || null;
  }
  if (!existing || !Array.isArray(existing.episodes)) return false;
  if (Number(existing.total_episodes) > 1) return false;
  return existing.episodes.some(hasStream);
}

function ensureAutopilotDb(db) {
  if (!db.data.autopilot || typeof db.data.autopilot !== 'object') {
    db.data.autopilot = {};
  }
  const ap = db.data.autopilot;
  if (!ap.archive || typeof ap.archive !== 'object') {
    ap.archive = {
      category: 'all',
      limit: 0,
      skipProcessed: true,
      deleteLocalAfterVerify: true,
      quality: 'best',
      format: 'auto',
      subMode: 'soft',
      concurrency: 16,
    };
  }
  if (!ap.watcher || typeof ap.watcher !== 'object') {
    ap.watcher = {
      enabled: false,
      intervalMinutes: 10,
      filterKeywords: [],
      excludeKeywords: [],
      deleteLocalAfterVerify: true,
      quality: 'best',
      format: 'auto',
      subMode: 'soft',
      concurrency: 16,
      monitorDeepDrama: true,
      monitorArabSeed: true,
      monitorOscar: true,
      skipCam: true,
      lastChecked: 0,
      lastError: null,
    };
  } else {
    if (ap.watcher.monitorDeepDrama === undefined && ap.watcher.monitorOscar === undefined) {
      ap.watcher.monitorDeepDrama = true;
      ap.watcher.monitorArabSeed = true;
      ap.watcher.monitorOscar = true;
    } else {
      if (ap.watcher.monitorDeepDrama === undefined) ap.watcher.monitorDeepDrama = true;
      if (ap.watcher.monitorArabSeed === undefined) ap.watcher.monitorArabSeed = true;
      if (ap.watcher.monitorOscar === undefined) ap.watcher.monitorOscar = true;
    }
    if (ap.watcher.skipCam === undefined) ap.watcher.skipCam = true;
  }
  if (!ap.arabseed || typeof ap.arabseed !== 'object') {
    ap.arabseed = {
      running: false,
      category: 'arabseed-movies-series',
      limit: 0,
      skipProcessed: true,
      deleteLocalAfterVerify: true,
      skipCam: true,
      quality: 'best',
      format: 'auto',
      subMode: 'soft',
      concurrency: 16,
    };
  }
  if (!ap.oscar || typeof ap.oscar !== 'object') {
    ap.oscar = {
      running: false,
      category: 'oscar-all',
      limit: 0,
      skipProcessed: true,
      deleteLocalAfterVerify: true,
      skipCam: true,
      quality: 'best',
      format: 'auto',
      subMode: 'none',
      concurrency: 6,
    };
  }
  if (!ap.processedUrls || typeof ap.processedUrls !== 'object') ap.processedUrls = {};
  if (!ap.processedEpisodes || typeof ap.processedEpisodes !== 'object') ap.processedEpisodes = {};
  if (!ap.failedUrls || typeof ap.failedUrls !== 'object') ap.failedUrls = {};
  if (!Array.isArray(ap.vidaraMirrorQueue)) ap.vidaraMirrorQueue = [];
  if (!Array.isArray(ap.voeMirrorQueue)) ap.voeMirrorQueue = [];
  if (!ap.stats || typeof ap.stats !== 'object') {
    ap.stats = {
      worksCompleted: 0,
      episodesUploaded: 0,
      episodesPublished: 0,
      worksSkipped: 0,
      worksFailed: 0,
      bytesFreed: 0,
    };
  }
  ensureDailyQuota(db);
  return ap;
}

export function createAutopilotEngine({
  db,
  getSettings,
  onEvent = () => {},
  onRecordVidara = async () => {},
  onRecordAflam = async () => {},
  onSendTelegram = null,
  syncEngine = null,
  workDir = SCRIPT_DIR,
} = {}) {
  ensureAutopilotDb(db);

  const logs = [];
  const activeEpDirs = new Set();
  let quotaWaiters = [];
  let utcResetTimer = null;
  let vidaraMirrorActive = false;
  let voeMirrorActive = false;
  let mirrorStopFlag = false;
  let mirrorAbort = null;
  let voeMirrorAbort = null;
  let mirrorTimer = null;

  function getUploadHostConfig() {
    const s = getSettings() || {};
    const vidaraKey = String(s.vidaraApiKey || '').trim();
    const voeKey = String(s.voeApiKey || '').trim();
    const mode = String(s.uploadHostMode || 'auto').trim().toLowerCase();
    return {
      vidaraKey,
      voeKey,
      mode: (mode === 'vidara' || mode === 'voe') ? mode : 'auto',
      canUseVidara: !!vidaraKey && mode !== 'voe',
      canUseVoe: !!voeKey && mode !== 'vidara',
    };
  }

  function getDailyStatus() {
    const now = Date.now();
    const { limits, usage } = ensureDailyQuota(db);
    const cooldownUntil = Math.max(0, Number(usage.vidaraCooldownUntil) || 0);
    const cooldownActive = cooldownUntil > now;
    const vidaraLimitReached = (limits.maxUploadsPerDay > 0 && usage.uploads >= limits.maxUploadsPerDay) || cooldownActive;
    const hc = getUploadHostConfig();
    const voeFallbackActive = Boolean(hc.canUseVoe && (hc.mode === 'voe' || !hc.canUseVidara || vidaraLimitReached));
    const activeUploadHost = voeFallbackActive ? 'voe' : (hc.canUseVidara ? 'vidara' : 'none');
    const uploadLimitReached = vidaraLimitReached && !voeFallbackActive;
    const episodeLimitReached = limits.maxEpisodesPerDay > 0 && usage.episodes >= limits.maxEpisodesPerDay;
    const resetAt = getNextUtcMidnightMs(now);
    const resumeAt = cooldownActive ? cooldownUntil : resetAt;
    const resumeInSec = Math.max(0, Math.ceil((resumeAt - now) / 1000));
    return {
      date: usage.date,
      uploads: usage.uploads,
      voeUploads: usage.voeUploads || 0,
      episodes: usage.episodes,
      maxUploadsPerDay: limits.maxUploadsPerDay,
      maxEpisodesPerDay: limits.maxEpisodesPerDay,
      cooldownUntil,
      cooldownActive,
      lastLimitReason: String(usage.lastLimitReason || ''),
      vidaraLimitReached,
      voeFallbackActive,
      activeUploadHost,
      uploadLimitReached,
      episodeLimitReached,
      limitReached: uploadLimitReached || episodeLimitReached,
      resetAt,
      resumeAt,
      resumeInSec,
    };
  }

  function releaseQuotaWaiters() {
    const list = quotaWaiters.splice(0);
    for (const fn of list) fn();
  }

  function sleepAbortable(ms, signal, ctx) {
    if (ms <= 0) return Promise.resolve();
    return new Promise((resolve) => {
      if (ctx && ctx.isStopped(signal)) return resolve();
      const onAbort = () => {
        clearTimeout(timer);
        const idx = quotaWaiters.indexOf(wake);
        if (idx >= 0) quotaWaiters.splice(idx, 1);
        resolve();
      };
      const wake = () => {
        clearTimeout(timer);
        if (signal && typeof signal.removeEventListener === 'function') {
          signal.removeEventListener('abort', onAbort);
        }
        resolve();
      };
      const timer = setTimeout(() => {
        const idx = quotaWaiters.indexOf(wake);
        if (idx >= 0) quotaWaiters.splice(idx, 1);
        if (signal && typeof signal.removeEventListener === 'function') {
          signal.removeEventListener('abort', onAbort);
        }
        resolve();
      }, ms);
      if (signal && typeof signal.addEventListener === 'function') {
        signal.addEventListener('abort', onAbort, { once: true });
      }
      quotaWaiters.push(wake);
    });
  }

  function applyDailyLimitOpts(opts = {}) {
    const ap = ensureAutopilotDb(db);
    const dl = (opts.dailyLimits && typeof opts.dailyLimits === 'object') ? opts.dailyLimits : opts;
    let changed = false;
    if (dl.maxUploadsPerDay !== undefined) {
      ap.dailyLimits.maxUploadsPerDay = clampDailyLimit(dl.maxUploadsPerDay, DEFAULT_DAILY_LIMITS.maxUploadsPerDay);
      changed = true;
    }
    if (dl.maxEpisodesPerDay !== undefined) {
      ap.dailyLimits.maxEpisodesPerDay = clampDailyLimit(dl.maxEpisodesPerDay, DEFAULT_DAILY_LIMITS.maxEpisodesPerDay);
      changed = true;
    }
    if (changed) releaseQuotaWaiters();
  }

  function scheduleUtcResetTimer() {
    if (utcResetTimer) {
      clearTimeout(utcResetTimer);
      utcResetTimer = null;
    }
    const targetMs = getNextUtcMidnightMs() + 10_000; // 00:00:20 UTC
    const delay = Math.max(1000, targetMs - Date.now());
    utcResetTimer = setTimeout(async () => {
      utcResetTimer = null;
      try {
        const q = ensureDailyQuota(db);
        if (q.usage.vidaraCooldownUntil > 0 && q.usage.vidaraCooldownUntil <= Date.now()) {
          q.usage.vidaraCooldownUntil = 0;
          q.usage.lastLimitReason = '';
        }
        await db.saveNow();
        releaseQuotaWaiters();
        pushLog('🌅 تم تصفير الحد اليومي تلقائياً (00:00 UTC) — جاري استكمال العمل والرفع فوراً!', 'info', 'system');
        emitState();
        const ap = ensureAutopilotDb(db);
        if (ap.watcher.enabled) {
          checkWatcherNow().catch(() => {});
        }
        maybeAutoSync();
        drainVidaraMirrorQueue().catch(() => {});
      } catch {}
      scheduleUtcResetTimer();
    }, delay);
    if (utcResetTimer.unref) utcResetTimer.unref();
  }

  async function waitForDailyQuota(ctx, signal, setStage) {
    let logged = false;
    let pausedReason = '';
    while (true) {
      if (ctx.isStopped(signal)) throw new Error('تم الإلغاء');
      const d = getDailyStatus();
      if (!d.limitReached) {
        if (logged) {
          pushLog(`${ctx.tag} ▶ تم فك الحظر/تصفير الحد اليومي — استكمال العمل تلقائياً الآن!`, 'info', ctx.source);
          emitState();
          const stNow = getSettings() || {};
          if (onSendTelegram && stNow.telegramBotToken && stNow.telegramChatId) {
            onSendTelegram({
              botToken: stNow.telegramBotToken,
              chatId: stNow.telegramChatId,
              text: `▶️ <b>تم استئناف العمل تلقائياً</b>\n${ctx.tag} — تم حل مشكلة الحد اليومي (${pausedReason || 'Vidara'}) وجاري استكمال الرفع والنشر.`,
            }).catch(() => {});
          }
        }
        return;
      }
      const capStr = d.maxUploadsPerDay > 0 ? d.maxUploadsPerDay : '∞';
      const reason = d.cooldownActive
        ? `حساب Vidara (${d.uploads}/${capStr})`
        : d.uploadLimitReached
          ? `رفع الفيديو (${d.uploads}/${capStr})`
          : `الحلقات (${d.episodes}/${d.maxEpisodesPerDay > 0 ? d.maxEpisodesPerDay : '∞'})`;
      pausedReason = reason;
      const cdStr = formatCountdown(d.resumeInSec);
      const targetTimeStr = new Date(d.resumeAt).toISOString().slice(11, 16) + ' UTC';
      if (!logged) {
        logged = true;
        pushLog(`${ctx.tag} ⏸ تم بلوغ الحد اليومي لـ ${reason} — سيتم الاستئناف تلقائياً خلال ${cdStr} (عند ${targetTimeStr}).`, 'warn', ctx.source);
        emitState();
        const stNow = getSettings() || {};
        if (onSendTelegram && stNow.telegramBotToken && stNow.telegramChatId) {
          onSendTelegram({
            botToken: stNow.telegramBotToken,
            chatId: stNow.telegramChatId,
            text: `⏸ <b>إيقاف مؤقت ذكي (بلوغ الحد اليومي)</b>\n${ctx.tag} — ${reason}\nسيتم الاستئناف تلقائياً خلال <b>${cdStr}</b> (${targetTimeStr}) أو فور تغيير مفتاح Vidara.`,
          }).catch(() => {});
        }
      }
      setStage('quota', `⏸ بلوغ الحد (${reason}) — استئناف تلقائي خلال ${cdStr} (${targetTimeStr})`);
      const waitMs = Math.min(15000, Math.max(1000, (d.resumeAt - Date.now())));
      await sleepAbortable(waitMs, signal, ctx);
    }
  }

  // Cached live aflam.fun catalog for anti-duplicate protection & canonical slug reuse (TTL: 5 min)
  let aflamLiveIndex = null;
  let aflamLiveIndexAt = 0;
  let aflamIndexPromise = null;

  async function refreshAflamLiveIndex(force = false, signal = null) {
    const s = getSettings() || {};
    const siteUrl = String(s.aflamSiteUrl || 'https://aflam.fun').trim();
    const ingestKey = String(s.aflamIngestKey || '').trim();
    const now = Date.now();
    if (!force && aflamLiveIndex && now - aflamLiveIndexAt < 15 * 60 * 1000) {
      return aflamLiveIndex;
    }
    if (aflamIndexPromise) return aflamIndexPromise;
    aflamIndexPromise = (async () => {
      try {
        const cat = await fetchAllAflamCatalog({ siteUrl, ingestKey, includeEpisodes: true, concurrency: 4, signal });
        aflamLiveIndex = cat;
        aflamLiveIndexAt = Date.now();
        return cat;
      } catch {
        return aflamLiveIndex;
      } finally {
        aflamIndexPromise = null;
      }
    })();
    return aflamIndexPromise;
  }

  function maybeAutoSync() {
    if (!syncEngine) return;
    try {
      const sState = syncEngine.getState();
      if (sState && sState.config && sState.config.autoSyncOnStart && !sState.running) {
        pushLog('🔄 تشغيل المزامنة التلقائية وتنظيف التكرار في الخلفية...', 'info', 'system');
        syncEngine.runSync({ dryRun: false }).catch(() => {});
      }
    } catch {}
  }

  // Shared deduplication locks so parallel Archive & Watcher NEVER collide on the same work/episode
  const inFlightUrls = new Set();
  const inFlightEpisodes = new Set();

  // ---- Independent Worker 1: Archive Autopilot ----
  let archiveRunning = false;
  let archivePaused = false;
  let archiveStopFlag = false;
  let archiveWorkerActive = false;
  let archiveAbort = null;
  let archiveActiveController = null;
  let archivePauseResolvers = [];
  const archiveQueue = []; // { url, title, opts }
  const archiveQueuedSet = new Set();
  let archiveCurrentWork = null;
  const archiveOverall = {
    totalWorks: 0,
    doneWorks: 0,
    skippedWorks: 0,
    failedWorks: 0,
    currentWorkIndex: 0,
    percent: 0,
  };

  // ---- Independent Worker 2: Live Site Monitor (24/7 Watcher) ----
  let watcherTimer = null;
  let watcherChecking = false;
  let watcherWorkerActive = false;
  let watcherStopFlag = false;
  let watcherActiveController = null;
  const watcherQueue = []; // { url, title, opts }
  const watcherQueuedSet = new Set();
  let watcherCurrentWork = null;
  let watcherNextCheckAt = 0;
  const watcherOverall = {
    totalWorks: 0,
    doneWorks: 0,
    skippedWorks: 0,
    failedWorks: 0,
    currentWorkIndex: 0,
    detectedCount: 0,
    percent: 0,
  };

  // ---- Independent Worker 3: ArabSeed / MySeed Movies & Series ----
  let arabseedRunning = false;
  let arabseedPaused = false;
  let arabseedStopFlag = false;
  let arabseedWorkerActive = false;
  let arabseedAbort = null;
  let arabseedActiveController = null;
  let arabseedPauseResolvers = [];
  const arabseedQueue = []; // { url, title, opts }
  const arabseedQueuedSet = new Set();
  let arabseedCurrentWork = null;
  const arabseedOverall = {
    totalWorks: 0,
    doneWorks: 0,
    skippedWorks: 0,
    failedWorks: 0,
    currentWorkIndex: 0,
    percent: 0,
  };

  // ---- Independent Worker 4: Oscar TV (ffzy API: Movies, Series, Anime, Variety) ----
  let oscarRunning = false;
  let oscarPaused = false;
  let oscarStopFlag = false;
  let oscarWorkerActive = false;
  let oscarAbort = null;
  let oscarActiveController = null;
  let oscarPauseResolvers = [];
  const oscarQueue = []; // { url, title, opts }
  const oscarQueuedSet = new Set();
  let oscarCurrentWork = null;
  const oscarOverall = {
    totalWorks: 0,
    doneWorks: 0,
    skippedWorks: 0,
    failedWorks: 0,
    currentWorkIndex: 0,
    percent: 0,
  };

  function emit(evt) {
    try { onEvent(evt); } catch {}
  }

  function pushLog(message, level = 'info', source = 'system') {
    const line = {
      t: Date.now(),
      level,
      source: source || 'system',
      message: String(message || ''),
    };
    logs.push(line);
    if (logs.length > 350) logs.splice(0, logs.length - 350);
    emit({ type: 'autopilotLog', entry: line });
  }

  function calcPercent(ov) {
    const total = Math.max(0, ov.totalWorks);
    const done = ov.doneWorks + ov.skippedWorks + ov.failedWorks;
    ov.percent = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
  }

  function computeMode() {
    const ap = ensureAutopilotDb(db);
    const aActive = archiveRunning || archiveWorkerActive;
    const wActive = !!ap.watcher.enabled || watcherWorkerActive;
    const sActive = arabseedRunning || arabseedWorkerActive;
    const oActive = oscarRunning || oscarWorkerActive;
    const activeCount = [aActive, wActive, sActive, oActive].filter(Boolean).length;
    if (activeCount >= 2) return 'both';
    if (aActive) return 'archive';
    if (sActive) return 'arabseed';
    if (oActive) return 'oscar';
    if (wActive) return 'watcher';
    return 'idle';
  }

  function buildCombinedOverall() {
    calcPercent(archiveOverall);
    calcPercent(watcherOverall);
    calcPercent(arabseedOverall);
    calcPercent(oscarOverall);
    const totalWorks = archiveOverall.totalWorks + watcherOverall.totalWorks + arabseedOverall.totalWorks + oscarOverall.totalWorks;
    const doneWorks = archiveOverall.doneWorks + watcherOverall.doneWorks + arabseedOverall.doneWorks + oscarOverall.doneWorks;
    const skippedWorks = archiveOverall.skippedWorks + watcherOverall.skippedWorks + arabseedOverall.skippedWorks + oscarOverall.skippedWorks;
    const failedWorks = archiveOverall.failedWorks + watcherOverall.failedWorks + arabseedOverall.failedWorks + oscarOverall.failedWorks;
    const currentWorkIndex = archiveOverall.currentWorkIndex + watcherOverall.currentWorkIndex + arabseedOverall.currentWorkIndex + oscarOverall.currentWorkIndex;
    const doneAll = doneWorks + skippedWorks + failedWorks;
    const percent = totalWorks > 0 ? Math.min(100, Math.round((doneAll / totalWorks) * 100)) : 0;
    return {
      mode: computeMode(),
      totalWorks,
      doneWorks,
      skippedWorks,
      failedWorks,
      currentWorkIndex,
      percent,
    };
  }

  function getState() {
    const ap = ensureAutopilotDb(db);
    const aActive = archiveRunning || archiveWorkerActive;
    const wActive = !!ap.watcher.enabled || watcherWorkerActive;
    const sActive = arabseedRunning || arabseedWorkerActive;
    const oActive = oscarRunning || oscarWorkerActive;
    return {
      archiveRunning,
      archivePaused,
      archiveWorkerActive,
      archiveQueuedCount: archiveQueue.length,
      archiveWork: archiveCurrentWork,
      archiveOverall: { ...archiveOverall },
      arabseedRunning,
      arabseedPaused,
      arabseedWorkerActive,
      arabseedQueuedCount: arabseedQueue.length,
      arabseedWork: arabseedCurrentWork,
      arabseedOverall: { ...arabseedOverall },
      oscarRunning,
      oscarPaused,
      oscarWorkerActive,
      oscarQueuedCount: oscarQueue.length,
      oscarWork: oscarCurrentWork,
      oscarOverall: { ...oscarOverall },
      watcherEnabled: !!ap.watcher.enabled,
      watcherChecking,
      watcherWorkerActive,
      watcherQueuedCount: watcherQueue.length,
      watcherWork: watcherCurrentWork,
      watcherOverall: { ...watcherOverall },
      watcherNextCheckAt,
      parallelActive: [aActive, wActive, sActive, oActive].filter(Boolean).length >= 2,
      inFlightCount: inFlightUrls.size,
      vidaraMirrorQueuedCount: Array.isArray(ap.vidaraMirrorQueue) ? ap.vidaraMirrorQueue.length : 0,
      vidaraMirrorActive,
      voeMirrorQueuedCount: Array.isArray(ap.voeMirrorQueue) ? ap.voeMirrorQueue.length : 0,
      voeMirrorActive,
      workerActive: archiveWorkerActive || watcherWorkerActive || arabseedWorkerActive || oscarWorkerActive,
      queuedCount: archiveQueue.length + watcherQueue.length + arabseedQueue.length + oscarQueue.length,
      currentWork: archiveCurrentWork || arabseedCurrentWork || oscarCurrentWork || watcherCurrentWork,
      overall: buildCombinedOverall(),
      logs: logs.slice(-200),
      config: {
        archive: { ...ap.archive },
        watcher: { ...ap.watcher },
        arabseed: { ...ap.arabseed },
        oscar: { ...ap.oscar },
      },
      daily: getDailyStatus(),
      stats: { ...ap.stats },
      processedCount: Object.keys(ap.processedUrls).length,
      processedEpisodesCount: Object.keys(ap.processedEpisodes).length,
    };
  }

  function emitState() {
    emit({ type: 'autopilotState', state: getState() });
  }

  function emitProgress() {
    emit({
      type: 'autopilotProgress',
      currentWork: archiveCurrentWork || arabseedCurrentWork || oscarCurrentWork || watcherCurrentWork,
      archiveWork: archiveCurrentWork,
      arabseedWork: arabseedCurrentWork,
      oscarWork: oscarCurrentWork,
      watcherWork: watcherCurrentWork,
      archiveOverall: { ...archiveOverall },
      arabseedOverall: { ...arabseedOverall },
      oscarOverall: { ...oscarOverall },
      watcherOverall: { ...watcherOverall },
      watcherNextCheckAt,
      overall: buildCombinedOverall(),
    });
  }

  function releaseArchivePauseWaiters() {
    const list = archivePauseResolvers.splice(0);
    for (const fn of list) fn();
  }

  function releaseArabseedPauseWaiters() {
    const list = arabseedPauseResolvers.splice(0);
    for (const fn of list) fn();
  }

  function releaseOscarPauseWaiters() {
    const list = oscarPauseResolvers.splice(0);
    for (const fn of list) fn();
  }

  function getLiveWorkerConcurrency(source, fallbackConcurrency) {
    const ap = ensureAutopilotDb(db);
    const s = getSettings() || {};
    const wCfg = source === 'arabseed'
      ? ap.arabseed
      : source === 'oscar'
        ? ap.oscar
        : source === 'watcher'
          ? ap.watcher
          : ap.archive;
    return Math.max(
      1,
      Math.min(32, Number(wCfg?.concurrency || fallbackConcurrency || s.concurrency) || 16),
    );
  }

  function makeOscarCtx() {
    return {
      source: 'oscar',
      tag: '[أوسكار]',
      getWork: () => oscarCurrentWork,
      setWork: (w) => { oscarCurrentWork = w; },
      emitProgress,
      isStopped: (signal) => oscarStopFlag || !!(signal && signal.aborted),
      waitIfPaused: async (signal) => {
        while (oscarPaused && !oscarStopFlag && !(signal && signal.aborted)) {
          await new Promise((resolve) => oscarPauseResolvers.push(resolve));
        }
        if (oscarStopFlag || (signal && signal.aborted)) throw new Error('تم الإلغاء');
      },
    };
  }

  function makeArabseedCtx() {
    return {
      source: 'arabseed',
      tag: '[عرب سيد]',
      getWork: () => arabseedCurrentWork,
      setWork: (w) => { arabseedCurrentWork = w; },
      emitProgress,
      isStopped: (signal) => arabseedStopFlag || !!(signal && signal.aborted),
      waitIfPaused: async (signal) => {
        while (arabseedPaused && !arabseedStopFlag && !(signal && signal.aborted)) {
          await new Promise((resolve) => arabseedPauseResolvers.push(resolve));
        }
        if (arabseedStopFlag || (signal && signal.aborted)) throw new Error('تم الإلغاء');
      },
    };
  }

  function makeArchiveCtx() {
    return {
      source: 'archive',
      tag: '[أتمتة]',
      getWork: () => archiveCurrentWork,
      setWork: (w) => { archiveCurrentWork = w; },
      emitProgress,
      isStopped: (signal) => archiveStopFlag || !!(signal && signal.aborted),
      waitIfPaused: async (signal) => {
        while (archivePaused && !archiveStopFlag && !(signal && signal.aborted)) {
          await new Promise((resolve) => archivePauseResolvers.push(resolve));
        }
        if (archiveStopFlag || (signal && signal.aborted)) throw new Error('تم الإلغاء');
      },
    };
  }

  function makeWatcherCtx() {
    return {
      source: 'watcher',
      tag: '[مراقبة]',
      getWork: () => watcherCurrentWork,
      setWork: (w) => { watcherCurrentWork = w; },
      emitProgress,
      isStopped: (signal) => watcherStopFlag || !!(signal && signal.aborted),
      waitIfPaused: async (signal) => {
        if (watcherStopFlag || (signal && signal.aborted)) throw new Error('تم الإلغاء');
      },
    };
  }

  async function checkReadiness() {
    const s = getSettings() || {};
    const domain = (s.customDomains && s.customDomains[0]) || DEFAULT_DOMAINS[0];
    const siteUrl = String(s.aflamSiteUrl || 'https://aflam.fun').trim();
    const ingestKey = String(s.aflamIngestKey || '').trim();
    const vidaraKey = String(s.vidaraApiKey || '').trim();
    const vidaraApiBase = String(s.vidaraApiBase || 'https://api.vidara.so/v1').trim();
    const voeKey = String(s.voeApiKey || '').trim();
    const voeApiBase = String(s.voeApiBase || 'https://voe.sx/api').trim();

    const [ddRes, vidRes, voeRes, afHealth, afKey, afSeo] = await Promise.all([
      (async () => {
        try {
          const r = await fetchSiteLatestReleases({ domain, limit: 1 });
          return { ok: true, domain, source: r.source || '', count: (r.items || []).length };
        } catch (e) {
          return { ok: false, domain, error: e.message || String(e) };
        }
      })(),
      (async () => {
        if (!vidaraKey) return { ok: false, error: 'مفتاح Vidara API Key غير مضبوط في الإعدادات' };
        try {
          const u = await getVidaraUserInfo(vidaraKey, {
            apiBase: vidaraApiBase,
            signal: AbortSignal.timeout(8000),
          });
          return {
            ok: true,
            username: u.username || '',
            videosTotal: u.videos_total ?? null,
            storageLeft: u.storage_left ?? null,
          };
        } catch (e) {
          const rawMsg = e.message || String(e);
          const isTimeout = /تم الإلغاء|timeout|abort/i.test(rawMsg);
          return {
            ok: false,
            error: isTimeout
              ? `انتهت مهلة الاتصال بـ ${vidaraApiBase} — على شبكتك المحلية قد يحتاج VPN/WARP، أما على VPS خارجي هيتصل مباشرة.`
              : rawMsg,
          };
        }
      })(),
      (async () => {
        if (!voeKey) return { ok: false, configured: false, info: 'غير مضبوط (اختياري للتحويل التلقائي)' };
        try {
          const u = await getVoeAccountInfo(voeKey, {
            apiBase: voeApiBase,
            signal: AbortSignal.timeout(8000),
          });
          return {
            ok: true,
            configured: true,
            email: u.email || u.username || '',
            storageUsed: u.storage_used ?? null,
          };
        } catch (e) {
          return { ok: false, configured: true, error: e.message || String(e) };
        }
      })(),
      getAflamHealth({ siteUrl }),
      testAflamConnection({ siteUrl, ingestKey }),
      checkAflamSeoHealth({ siteUrl }),
    ]);

    const ffmpegOk = !!findFfmpeg();
    const aflamOk = !!(afHealth.ok && afKey.ok);

    return {
      ok: !!(ddRes.ok && (vidRes.ok || voeRes.ok) && aflamOk),
      deepDrama: ddRes,
      vidara: vidRes,
      voe: voeRes,
      aflam: {
        ok: aflamOk,
        siteUrl,
        health: afHealth,
        auth: afKey,
        error: !afHealth.ok ? afHealth.error : (!afKey.ok ? afKey.error : null),
      },
      aflamSeo: afSeo,
      ffmpeg: ffmpegOk,
      ytdlp: !!findYtDlp(),
      checkedAt: Date.now(),
    };
  }

  async function runWorkPipeline(workUrl, opts = {}, signal = null, workerCtx = null) {
    const ctx = workerCtx || makeArchiveCtx();
    const s = getSettings() || {};
    const ap = ensureAutopilotDb(db);
    const normUrl = normalizeUrl(workUrl);

    if (!normUrl) {
      return { ok: false, error: 'رابط فارغ' };
    }
    if (inFlightUrls.has(normUrl)) {
      pushLog(`${ctx.tag} ⏭ تخطي (قيد المعالجة حالياً من العامل الآخر): ${opts.title || normUrl}`, 'warn', ctx.source);
      return { ok: true, skipped: true, reason: 'in-flight' };
    }

    inFlightUrls.add(normUrl);
    const deleteLocalAfterVerify = opts.deleteLocalAfterVerify !== false;
    const skipProcessed = opts.skipProcessed !== false;
    const baseOutDir = path.resolve(opts.outDir || s.outDir || workDir);
    const protectedDirs = [baseOutDir, s.outDir || '', workDir, SCRIPT_DIR].filter(Boolean);

    const setStage = (stage, stageLabel, extra = {}) => {
      const prev = ctx.getWork() || {};
      ctx.setWork({
        ...prev,
        stage,
        stageLabel,
        stageIndex: STAGE_INDEX[stage] ?? 0,
        ...extra,
      });
      ctx.emitProgress();
    };

    try {
      ctx.setWork({
        url: normUrl,
        title: opts.title || normUrl,
        seriesSlug: '',
        source: ctx.source,
        stage: 'resolve',
        stageLabel: '1. قراءة صفحة العمل والحلقات...',
        stageIndex: 1,
        episodeIndex: 0,
        episodeTotal: 0,
        progress: { percent: 0, speed: 0, eta: 0, bytes: 0, totalBytes: 0 },
        seriesUrl: '',
        error: null,
      });
      ctx.emitProgress();
      pushLog(`${ctx.tag} ▶ بدء معالجة: ${opts.title || normUrl}`, 'info', ctx.source);

      await ctx.waitIfPaused(signal);
      const pageInfo = await getPageInfo(normUrl, signal, { customDomains: s.customDomains });
      const isOscar = isOscarUrl(normUrl) || Boolean(pageInfo.isOscar);
      if (pageInfo.isAdult) {
        pushLog(`${ctx.tag} ⏭ تخطي محتوى غير مناسب (+18 / 伦理): ${pageInfo.title || opts.title || normUrl}`, 'warn', ctx.source);
        return { ok: true, skipped: true, reason: 'adult-filtered' };
      }

      const rawSeriesTitle = String(pageInfo.title || opts.title || 'مسلسل').trim();
      let bi = null;
      let seriesTitle = rawSeriesTitle;
      if (isOscar) {
        bi = await ensureBilingualMetadata(
          {
            title: rawSeriesTitle,
            title_ar: pageInfo.title_ar || rawSeriesTitle,
            title_en: pageInfo.title_en || '',
            synopsis: pageInfo.synopsis || '',
            synopsis_ar: pageInfo.synopsis_ar || pageInfo.synopsis || '',
            synopsis_en: pageInfo.synopsis_en || '',
          },
          signal,
        );
        seriesTitle = cleanSeoArabicTitle(bi.title_ar || rawSeriesTitle) || rawSeriesTitle;
      }

      const catOptsLower = String(opts.category || '').toLowerCase();
      const shouldSkipCam =
        opts.skipCam === true ||
        catOptsLower === 'smart-traffic' ||
        catOptsLower === 'arabseed-movies-series';
      if (shouldSkipCam && pageInfo.isCamQuality) {
        pushLog(`${ctx.tag} ⏭ تخطي نسخة كاميرا (${pageInfo.qualityBadge || 'CAM'}) في وضع ${catOptsLower || 'skipCam'}: ${seriesTitle}`, 'warn', ctx.source);
        return { ok: true, skipped: true, reason: 'cam-quality' };
      }

      // Anti-duplicate protection: check live aflam.fun catalog and reuse existing canonical slug
      const liveCatalog = await refreshAflamLiveIndex(false, signal);
      const titleKey = normalizeArabicTitleKey(seriesTitle);
      const defaultSlug = makeAflamSlug(seriesTitle);
      let existingSeries = null;
      if (liveCatalog) {
        existingSeries = liveCatalog.bySlug.get(defaultSlug) || null;
        if (!existingSeries && titleKey && liveCatalog.byTitleKey.has(titleKey)) {
          const grp = liveCatalog.byTitleKey.get(titleKey);
          existingSeries = [...grp].sort((a, b) => (b.episodes?.length || 0) - (a.episodes?.length || 0))[0] || null;
        }
      }
      const seriesSlug = existingSeries ? existingSeries.slug : defaultSlug;
      if (existingSeries && existingSeries.slug !== defaultSlug) {
        pushLog(`${ctx.tag} 🔗 تم ربط العمل بالنسخة الموجودة على aflam.fun (${seriesSlug}) لمنع التكرار.`, 'info', ctx.source);
      }
      const liveEpSet = new Set();
      if (existingSeries && Array.isArray(existingSeries.episodes)) {
        for (const le of existingSeries.episodes) {
          const hasStream = Boolean(le && (le.hls_url || (Array.isArray(le.servers) && le.servers.some((sv) => sv && sv.url))));
          if (hasStream) liveEpSet.add(Number(le.episode_number) || 1);
        }
      }

      const mapped = mapCategoriesForAflam(pageInfo.categories || [], seriesTitle, opts.bucket || '');
      pushLog(`${ctx.tag} 📂 التصنيف على aflam.fun: ${mapped.category} (${mapped.tags.join(', ')})`, 'info', ctx.source);
      if (!bi) {
        bi = await ensureBilingualMetadata(
          {
            title: seriesTitle,
            title_ar: pageInfo.title_ar || seriesTitle,
            title_en: pageInfo.title_en || '',
            synopsis: pageInfo.synopsis || '',
            synopsis_ar: pageInfo.synopsis_ar || pageInfo.synopsis || '',
            synopsis_en: pageInfo.synopsis_en || '',
          },
          signal,
        );
      }
      const titleEn = bi.title_en || '';
      const synopsisAr = bi.synopsis_ar || pageInfo.synopsis || '';
      const synopsisEn = bi.synopsis_en || '';
      const poster = pageInfo.poster || '';
      if (synopsisAr) pushLog(`${ctx.tag} 📝 الوصف العربي: ${synopsisAr.slice(0, 100)}${synopsisAr.length > 100 ? '...' : ''}`, 'info', ctx.source);
      if (synopsisEn) pushLog(`${ctx.tag} 📝 English synopsis: ${synopsisEn.slice(0, 100)}${synopsisEn.length > 100 ? '...' : ''}`, 'info', ctx.source);

      const curW = ctx.getWork();
      if (curW) {
        curW.title = seriesTitle;
        curW.seriesSlug = seriesSlug;
        ctx.emitProgress();
      }

      let episodes = [];
      if (pageInfo.ddEps && (pageInfo.ddEps.cloud || pageInfo.ddEps.url)) {
        try {
          const epsData = await fetchDdEpsData(pageInfo.ddEps, pageInfo.pageUrl, signal);
          if (Array.isArray(epsData.episodes) && epsData.episodes.length > 0) {
            if (epsData.episodes.length > 1) {
              pushLog(`${ctx.tag} 🎬 مسلسل متعدد الحلقات (${epsData.episodes.length} حلقة): ${seriesTitle}`, 'info', ctx.source);
            }
            episodes = epsData.episodes.map((ep, idx) => ({
              epNum: Number(ep.epNum) || idx + 1,
              title: ep.title || `${seriesTitle} - الحلقة ${idx + 1}`,
              epFolder: sanitizeName(ep.epFolder || `الحلقة ${String(idx + 1).padStart(2, '0')}`),
              src: ep.src,
              subUrl: ep.subUrl || null,
              preloadedPageInfo: null,
            }));
          }
        } catch (ddErr) {
          if (signal && signal.aborted) throw new Error('تم الإلغاء');
          pushLog(`${ctx.tag} ⚠ تعذّر قراءة قائمة الحلقات (${String(ddErr.message || ddErr).slice(0, 100)}) — التبديل إلى سيرفرات الصفحة البديلة.`, 'warn', ctx.source);
        }
      }
      if (!episodes.length && Array.isArray(pageInfo.siblingEpisodes) && pageInfo.siblingEpisodes.length > 1) {
        const sibs = [...pageInfo.siblingEpisodes].sort((a, b) => Number(a.epNum) - Number(b.epNum));
        const curEpNum = Number(pageInfo.episodeNumber) > 0 ? Math.floor(Number(pageInfo.episodeNumber)) : null;
        let chosenSibs = sibs;
        if (sibs.length > 60) {
          const tail = sibs.slice(-30);
          if (curEpNum && !tail.some((s) => Number(s.epNum) === curEpNum)) {
            const curMatch = sibs.find((s) => Number(s.epNum) === curEpNum);
            if (curMatch) tail.push(curMatch);
          }
          chosenSibs = tail.sort((a, b) => Number(a.epNum) - Number(b.epNum));
        }
        pushLog(`${ctx.tag} 🎬 اكتشاف موسم كامل من ${isOscar ? 'Oscar TV' : 'عرب سيد'} (${chosenSibs.length} حلقة${sibs.length > chosenSibs.length ? ` من أصل ${sibs.length}` : ''}): ${seriesTitle}`, 'info', ctx.source);
        episodes = chosenSibs.map((sib) => {
          const sibUrl = normalizeUrl(sib.url);
          return {
            epNum: Number(sib.epNum) || 1,
            title: `${seriesTitle} - الحلقة ${sib.epNum}`,
            epFolder: sanitizeName(`الحلقة ${String(sib.epNum).padStart(2, '0')}`),
            src: sibUrl,
            subUrl: null,
            preloadedPageInfo: sibUrl === normUrl ? pageInfo : null,
          };
        });
      }
      if (!episodes.length) {
        const detectedEpNum = Number(pageInfo.episodeNumber) > 0 ? Math.floor(Number(pageInfo.episodeNumber)) : null;
        if (detectedEpNum) {
          episodes = [{
            epNum: detectedEpNum,
            title: `${seriesTitle} - الحلقة ${detectedEpNum}`,
            epFolder: sanitizeName(`الحلقة ${String(detectedEpNum).padStart(2, '0')}`),
            src: normUrl,
            subUrl: null,
            preloadedPageInfo: pageInfo,
          }];
        } else {
          episodes = [{
            epNum: 1,
            title: seriesTitle,
            epFolder: sanitizeName(seriesTitle),
            src: normUrl,
            subUrl: null,
            preloadedPageInfo: pageInfo,
          }];
        }
      }

      const curAfterEps = ctx.getWork();
      if (curAfterEps) curAfterEps.episodeTotal = episodes.length;
      const isSeries = episodes.length > 1 || Boolean(pageInfo.isSeriesEpisode);
      const seriesOutDir = isSeries ? path.join(baseOutDir, sanitizeName(seriesTitle)) : baseOutDir;

      let epOkCount = 0;
      let epFailCount = 0;
      let lastSeriesUrl = '';
      const totalEps = episodes.length;

      for (let i = 0; i < totalEps; i++) {
        await ctx.waitIfPaused(signal);
        const ep = episodes[i];
        const epKey = `${normUrl}#ep=${ep.epNum}`;
        const wNow = ctx.getWork();
        if (wNow) wNow.episodeIndex = i + 1;

        const epSrcNorm = normalizeUrl(ep.src);
        if (skipProcessed && (ap.processedEpisodes[epKey] || liveEpSet.has(Number(ep.epNum)) || (epSrcNorm && epSrcNorm !== normUrl && ap.processedUrls[epSrcNorm]))) {
          const why = liveEpSet.has(Number(ep.epNum)) ? 'موجودة بالفعل على aflam.fun' : 'منشورة سابقاً';
          pushLog(`${ctx.tag} ⏭ تخطي الحلقة ${ep.epNum}/${totalEps} (${why}): ${seriesTitle}`, 'info', ctx.source);
          if (liveEpSet.has(Number(ep.epNum)) && !ap.processedEpisodes[epKey]) {
            ap.processedEpisodes[epKey] = {
              slug: seriesSlug,
              epNum: ep.epNum,
              seriesUrl: `${String(s.aflamSiteUrl || 'https://aflam.fun').replace(/\/+$/, '')}/watch/${encodeURIComponent(seriesSlug)}`,
              completedAt: Date.now(),
            };
          }
          epOkCount++;
          lastSeriesUrl = (ap.processedEpisodes[epKey] && ap.processedEpisodes[epKey].seriesUrl) || lastSeriesUrl;
          continue;
        }
        if (inFlightEpisodes.has(epKey)) {
          pushLog(`${ctx.tag} ⏭ تخطي الحلقة ${ep.epNum}/${totalEps} (قيد المعالجة حالياً): ${seriesTitle}`, 'warn', ctx.source);
          continue;
        }

        inFlightEpisodes.add(epKey);
        const expectedEpDir = path.resolve(seriesOutDir, ep.epFolder);
        activeEpDirs.add(expectedEpDir);
        let dlResult = null;
        let cleanedThisEp = false;
        let needRedownloadAfterQuota = false;
        try {
          await waitForDailyQuota(ctx, signal, setStage);
          // Pre-download low-disk guard: auto-sweep orphans below 2.5 GB, pause below 600 MB
          let lowDiskLogged = false;
          let autoSweptOnce = false;
          while (true) {
            await ctx.waitIfPaused(signal);
            let freeBytes = getFreeDiskBytes(baseOutDir);
            if (freeBytes !== null && freeBytes < 2.5 * 1024 * 1024 * 1024 && !autoSweptOnce) {
              autoSweptOnce = true;
              const sw = await sweepOrphanDownloads({
                baseDirs: protectedDirs,
                activeDirs: activeEpDirs,
                force: false,
                log: (m) => pushLog(`${ctx.tag} ${m}`, 'info', ctx.source),
              });
              if (sw.freedBytes > 0) {
                ap.stats.bytesFreed = (ap.stats.bytesFreed || 0) + sw.freedBytes;
                freeBytes = getFreeDiskBytes(baseOutDir);
              }
            }
            if (freeBytes === null || freeBytes >= 600 * 1024 * 1024) break;
            const mbFree = Math.round(freeBytes / (1024 * 1024));
            if (!lowDiskLogged) {
              lowDiskLogged = true;
              pushLog(`${ctx.tag} ⚠ المساحة الحرة على القرص أقل من 600 MB (${mbFree} MB) — تم الإيقاف المؤقت لحماية database.json.`, 'warn', ctx.source);
            }
            setStage('quota', `⚠ مساحة قرص منخفضة (${mbFree} MB) — انتظار تلقائي...`);
            await sleepAbortable(60000, signal, ctx);
          }

          // Stage 2: Download
          setStage('download', `2. تنزيل الحلقة ${ep.epNum}/${totalEps}...`, {
            progress: { percent: 0, speed: 0, eta: 0, bytes: 0, totalBytes: 0 },
          });
          const epPageInfo = ep.preloadedPageInfo
            || await getPageInfo(ep.src, signal, { customDomains: s.customDomains });
          const ordered = orderCandidates(epPageInfo.candidates, 'auto', true)
            .filter((c) => c.kind !== 'ddeps');
          if (totalEps === 1 && !ep.preloadedPageInfo && Array.isArray(pageInfo.candidates)) {
            const seenCand = new Set(ordered.map((c) => c.url || c.kind));
            for (const backup of orderCandidates(pageInfo.candidates, 'auto', true)) {
              if (!backup || backup.kind === 'ddeps') continue;
              const k = backup.url || backup.kind;
              if (seenCand.has(k)) continue;
              seenCand.add(k);
              ordered.push(backup);
            }
          }
          if (!ordered.length) throw new Error('لا توجد سيرفرات تحميل متاحة');
          const hasVidaraCand = ordered.some((c) => c.kind === 'vidara');
          const targetQuality = opts.quality || s.quality || 'best';
          if (!hasVidaraCand) {
            pushLog(`${ctx.tag} ℹ لا يوجد سيرفر Vidara — سيتم التحميل من أفضل سيرفر بديل (${ordered[0].label || ordered[0].kind}) بأعلى جودة (${targetQuality}).`, 'info', ctx.source);
          }

          let lastDlTick = 0;
          let lastErr = null;
          for (const cand of ordered) {
            try {
              dlResult = await runDownload({
                pageInfo: epPageInfo,
                candidate: cand,
                outDir: seriesOutDir,
                name: ep.epFolder,
                epNum: ep.epNum,
                format: opts.format || s.format || 'auto',
                quality: targetQuality,
                subMode: isOscar ? 'none' : (opts.subMode || s.subMode || 'soft'),
                subLangs: opts.subLangs || s.subLangs || 'ar,en',
                autoTranslateSubs: opts.autoTranslateSubs !== undefined ? !!opts.autoTranslateSubs : s.autoTranslateSubs !== false,
                cleanSubs: s.cleanSubs !== false,
                directSubUrl: ep.subUrl || null,
                synopsisAr,
                synopsisEn,
                titleEn,
                hwAccel: s.hwAccel || 'auto',
                concurrency: getLiveWorkerConcurrency(ctx.source, opts.concurrency),
                getConcurrency: () => getLiveWorkerConcurrency(ctx.source, opts.concurrency),
                fastRemux: deleteLocalAfterVerify,
                skipThumbnail: deleteLocalAfterVerify,
                signal,
                onEvent: (ev) => {
                  if (ev.type === 'log' && ev.message && /^[↪⚠ℹ]/.test(String(ev.message).trim())) {
                    pushLog(`${ctx.tag} ${ev.message}`, String(ev.message).trim().startsWith('⚠') ? 'warn' : 'info', ctx.source);
                  } else if (ev.type === 'status' && (ev.stage === 'resolve' || ev.stage === 'info' || ev.stage === 'download')) {
                    const w = ctx.getWork();
                    if (w && ev.message) {
                      w.stageLabel = `2. ${ev.message} (${ep.epNum}/${totalEps})`;
                      ctx.emitProgress();
                    }
                  } else if (ev.type === 'status' && (ev.stage === 'merge' || ev.stage === 'convert')) {
                    const w = ctx.getWork();
                    const lbl = ev.stage === 'merge'
                      ? `2. تجميع أجزاء الحلقة ${ep.epNum}/${totalEps}...`
                      : `2. تجهيز MP4 للحلقة ${ep.epNum}/${totalEps}...`;
                    if (w) {
                      w.stageLabel = lbl;
                      if (ev.stage === 'convert') {
                        w.progress = { percent: 0, speed: 0, eta: 0, bytes: 0, totalBytes: 0 };
                      }
                    }
                    pushLog(`${ctx.tag} 🔧 ${ev.message || lbl}`, 'info', ctx.source);
                    ctx.emitProgress();
                  } else if (ev.type === 'progress') {
                    const now = Date.now();
                    if (ev.percent >= 100 || now - lastDlTick >= 250) {
                      lastDlTick = now;
                      const w = ctx.getWork();
                      if (w) {
                        w.progress = {
                          percent: Number(ev.percent) || 0,
                          speed: Number(ev.speed) || 0,
                          eta: Number(ev.eta) || 0,
                          bytes: Number(ev.bytes || ev.done) || 0,
                          totalBytes: Number(ev.totalBytes || ev.total) || 0,
                        };
                      }
                      ctx.emitProgress();
                    }
                  }
                },
              });
              break;
            } catch (e) {
              if (signal && signal.aborted) throw new Error('تم الإلغاء');
              lastErr = e;
              // Wipe any partial download from the failed server before trying the next backup server
              await cleanupLocalResult({ folder: expectedEpDir }, protectedDirs).catch(() => {});
              if (ordered.length > 1) {
                const reason = String((e && e.message) || e || '').slice(0, 100);
                pushLog(`${ctx.tag} ↪ فشل سيرفر (${cand.label || cand.kind}): ${reason} — جاري تجربة السيرفر البديل...`, 'warn', ctx.source);
              }
            }
          }

          if (!dlResult && findYtDlp()) {
            const ytTargets = [
              ...ordered
                .filter((c) => {
                  if (c.kind === 'vidara' || !c.url) return false;
                  if (c.kind === 'oscar' && !/\.(?:m3u8|mp4)(\?|#|$)/i.test(String(c.url))) return false;
                  return true;
                })
                .map((c) => c.url),
              ...(isOscar ? [] : [epPageInfo.pageUrl || ep.src]),
            ];
            for (const ytUrl of [...new Set(ytTargets.filter(Boolean))]) {
              try {
                dlResult = await runYtDlpFallback({
                  url: ytUrl,
                  outDir: seriesOutDir,
                  title: ep.epFolder,
                  quality: targetQuality,
                  subMode: isOscar ? 'none' : (opts.subMode || s.subMode || 'soft'),
                  subLangs: opts.subLangs || s.subLangs || 'ar,en',
                  signal,
                });
                if (dlResult) break;
              } catch (e) {
                if (signal && signal.aborted) throw new Error('تم الإلغاء');
                lastErr = e;
              }
            }
          }
          if (!dlResult) throw lastErr || new Error('فشل تنزيل الحلقة من كل السيرفرات');

          const mainVideoFile = (dlResult.files || []).find((f) => /\.(mp4|ts|mkv|webm)$/i.test(f));
          if (!mainVideoFile || !fs.existsSync(mainVideoFile)) {
            throw new Error('ملف الفيديو المنزّل غير موجود');
          }
          const readyMB = ((dlResult.size || fs.statSync(mainVideoFile).size) / (1024 * 1024)).toFixed(1);
          pushLog(`${ctx.tag} 📦 اكتمل تجهيز الفيديو (${readyMB} MB) — جاري الانتقال للرفع...`, 'info', ctx.source);

          // Stage 3: Upload to Vidara (with automatic failover to VOE.sx when Vidara hits 400/day or fails)
          await ctx.waitIfPaused(signal);
          const initHc = getUploadHostConfig();
          if (!initHc.canUseVidara && !initHc.canUseVoe) {
            throw new Error('أدخل مفتاح Vidara أو VOE API Key في الإعدادات');
          }
          let lastUpTick = 0;
          let upRes = null;
          let consecutive429 = 0;
          let transientUpAttempts = 0;
          let transientVoeAttempts = 0;
          let skipVidaraForThisEp = false;
          let skipVoeForThisEp = false;

          const makeProgressCb = () => (p) => {
            const now = Date.now();
            if (p.percent >= 100 || now - lastUpTick >= 250) {
              lastUpTick = now;
              const w = ctx.getWork();
              if (w) {
                w.progress = {
                  percent: Number(p.percent) || 0,
                  speed: Number(p.speed) || 0,
                  eta: Number(p.eta) || 0,
                  bytes: Number(p.bytes) || 0,
                  totalBytes: Number(p.totalBytes) || 0,
                };
              }
              ctx.emitProgress();
            }
          };

          while (!upRes) {
            const curS = getSettings() || {};
            const hc = getUploadHostConfig();
            const dStatus = getDailyStatus();
            const useVoeNow =
              hc.canUseVoe &&
              !skipVoeForThisEp &&
              (hc.mode === 'voe' || !hc.canUseVidara || dStatus.vidaraLimitReached || skipVidaraForThisEp);

            if (useVoeNow) {
              setStage('upload', `3. رفع الحلقة ${ep.epNum}/${totalEps} على VOE.sx...`, {
                progress: { percent: 0, speed: 0, eta: 0, bytes: 0, totalBytes: dlResult.size || 0 },
              });
              try {
                upRes = await uploadFileToVoe({
                  apiKey: hc.voeKey,
                  apiBase: curS.voeApiBase || undefined,
                  filePath: mainVideoFile,
                  title: isSeries ? `${seriesTitle} - ${ep.epFolder}` : seriesTitle,
                  folderId: curS.voeFolderId || '',
                  signal,
                  onLog: (ln) => pushLog(`${ctx.tag} ${ln}`, 'info', ctx.source),
                  onProgress: makeProgressCb(),
                });
                upRes.provider = 'voe';
              } catch (voeErr) {
                if (ctx.isStopped(signal)) throw new Error('تم الإلغاء');
                const voeMsg = String((voeErr && voeErr.message) || voeErr || '');
                if (isTransientNetError(voeMsg) && transientVoeAttempts < 3) {
                  transientVoeAttempts++;
                  const delaySec = [5, 15, 45][transientVoeAttempts - 1];
                  pushLog(`${ctx.tag} ⚠ خطأ شبكة مؤقت أثناء الرفع على VOE (${transientVoeAttempts}/3) — إعادة المحاولة خلال ${delaySec} ثانية: ${voeMsg.slice(0, 120)}`, 'warn', ctx.source);
                  await sleepAbortable(delaySec * 1000, signal, ctx);
                  continue;
                }
                if (hc.canUseVidara && !dStatus.vidaraLimitReached && !skipVidaraForThisEp) {
                  skipVoeForThisEp = true;
                  pushLog(`${ctx.tag} ↪ تعذّر الرفع على VOE (${voeMsg.slice(0, 120)}) — التحويل التلقائي إلى Vidara...`, 'warn', ctx.source);
                  continue;
                }
                throw voeErr;
              }
              break;
            }

            if (!hc.canUseVidara) {
              throw new Error('لا يوجد سيرفر رفع متاح (تحقق من مفتاح Vidara أو VOE في الإعدادات)');
            }

            setStage('upload', `3. رفع الحلقة ${ep.epNum}/${totalEps} على Vidara...`, {
              progress: { percent: 0, speed: 0, eta: 0, bytes: 0, totalBytes: dlResult.size || 0 },
            });
            try {
              upRes = await uploadFileToVidara({
                apiKey: hc.vidaraKey,
                apiBase: curS.vidaraApiBase || undefined,
                filePath: mainVideoFile,
                title: isSeries ? `${seriesTitle} - ${ep.epFolder}` : seriesTitle,
                folderId: curS.vidaraFolderId || '',
                folderName: seriesTitle,
                signal,
                onLog: (ln) => pushLog(`${ctx.tag} ${ln}`, 'info', ctx.source),
                onProgress: makeProgressCb(),
              });
              upRes.provider = 'vidara';
            } catch (upErr) {
              if (ctx.isStopped(signal)) throw new Error('تم الإلغاء');
              const errMsg = String((upErr && upErr.message) || upErr || '');
              const p429 = parseVidara429Info(errMsg);
              if (p429.isLimit) {
                consecutive429++;
                transientUpAttempts = 0;
                const q429 = ensureDailyQuota(db);
                const detectedUsed = p429.used ?? p429.cap ?? (q429.limits.maxUploadsPerDay > 0 ? q429.limits.maxUploadsPerDay : 400);
                if (consecutive429 === 1) {
                  q429.usage.vidaraCooldownUntil = getNextUtcMidnightMs() + 10_000; // 00:00:20 UTC
                  q429.usage.uploads = Math.max(q429.usage.uploads, detectedUsed);
                } else {
                  const backoffsMin = [2, 5, 15, 30];
                  const waitMin = backoffsMin[Math.min(consecutive429 - 2, backoffsMin.length - 1)];
                  q429.usage.vidaraCooldownUntil = Date.now() + waitMin * 60 * 1000;
                  pushLog(`${ctx.tag} ↻ Vidara لا يزال يرجع 429 — إعادة المحاولة تلقائياً خلال ${waitMin} دقيقة...`, 'warn', ctx.source);
                }
                q429.usage.lastLimitReason = errMsg.slice(0, 220);
                await db.saveNow();
                emitState();

                // Instant smart failover to VOE.sx if configured!
                if (hc.canUseVoe && !skipVoeForThisEp) {
                  pushLog(`${ctx.tag} ⚡ وصل Vidara للحد اليومي (${detectedUsed}/day) — جاري التحويل التلقائي فوراً إلى VOE.sx لاستكمال الرفع بدون توقف!`, 'warn', ctx.source);
                  continue;
                }

                // Low-disk guard during long 429 wait (< 1.5 GB -> delete temp file & re-download after reset)
                const freeAfter429 = getFreeDiskBytes(path.dirname(mainVideoFile));
                if (freeAfter429 !== null && freeAfter429 < 1.5 * 1024 * 1024 * 1024) {
                  await cleanupLocalResult(dlResult, protectedDirs);
                  pushLog(`${ctx.tag} 🧹 تم حذف الملف المؤقت مؤقتاً لحماية مساحة السيرفر (< 1.5 GB) — ستُعاد تحميل الحلقة تلقائياً بعد فك الحد.`, 'warn', ctx.source);
                  needRedownloadAfterQuota = true;
                  await waitForDailyQuota(ctx, signal, setStage);
                  break;
                }

                await waitForDailyQuota(ctx, signal, setStage);
                setStage('upload', `3. إعادة رفع الحلقة ${ep.epNum}/${totalEps} على Vidara...`, {
                  progress: { percent: 0, speed: 0, eta: 0, bytes: 0, totalBytes: dlResult.size || 0 },
                });
                continue;
              }
              if (isTransientNetError(errMsg) && transientUpAttempts < 3) {
                transientUpAttempts++;
                const delaySec = [5, 15, 45][transientUpAttempts - 1];
                pushLog(`${ctx.tag} ⚠ خطأ شبكة/سيرفر مؤقت أثناء الرفع (${transientUpAttempts}/3) — إعادة المحاولة خلال ${delaySec} ثانية: ${errMsg.slice(0, 120)}`, 'warn', ctx.source);
                await sleepAbortable(delaySec * 1000, signal, ctx);
                continue;
              }
              if (hc.canUseVoe && !skipVoeForThisEp) {
                skipVidaraForThisEp = true;
                pushLog(`${ctx.tag} ↪ تعذّر الرفع على Vidara (${errMsg.slice(0, 120)}) — التحويل التلقائي إلى VOE.sx...`, 'warn', ctx.source);
                continue;
              }
              throw upErr;
            }
          }
          if (needRedownloadAfterQuota) {
            i--;
            continue;
          }
          const uploadProvider = upRes.provider === 'voe' ? 'voe' : 'vidara';
          const uploadServerName = uploadProvider === 'voe' ? 'VOE' : 'Vidara';
          await onRecordVidara({ ...upRes, provider: uploadProvider, localPath: mainVideoFile });
          ap.stats.episodesUploaded = (ap.stats.episodesUploaded || 0) + 1;
          const qUp = ensureDailyQuota(db);
          if (uploadProvider === 'voe') {
            qUp.usage.voeUploads = (qUp.usage.voeUploads || 0) + 1;
          } else {
            qUp.usage.uploads++;
            qUp.usage.vidaraCooldownUntil = 0;
            qUp.usage.lastLimitReason = '';
          }

          // Dual-Upload / Mirroring: VOE <-> Vidara so BOTH servers always have every episode!
          let vidMirrorRes = null;
          let voeMirrorRes = null;
          let shouldQueueVidaraMirror = false;
          let shouldQueueVoeMirror = false;
          const mirrorS = getSettings() || {};
          const wantMirror = mirrorS.autoMirrorVoeToVidara !== false;
          const wantMirrorToVoe = mirrorS.autoMirrorVidaraToVoe !== false;
          const hasVidaraKey = !!String(mirrorS.vidaraApiKey || '').trim();
          const hasVoeKey = !!String(mirrorS.voeApiKey || '').trim();
          if (uploadProvider === 'voe' && wantMirror && hasVidaraKey) {
            if (!getDailyStatus().vidaraLimitReached) {
              try {
                pushLog(`${ctx.tag} 🔁 جاري رفع نسخة مطابقة مباشرة إلى Vidara (بدون إعادة تنزيل)...`, 'info', ctx.source);
                vidMirrorRes = await uploadFileToVidara({
                  apiKey: String(mirrorS.vidaraApiKey).trim(),
                  apiBase: mirrorS.vidaraApiBase || undefined,
                  filePath: mainVideoFile,
                  title: isSeries ? `${seriesTitle} - ${ep.epFolder}` : seriesTitle,
                  folderId: mirrorS.vidaraFolderId || '',
                  folderName: seriesTitle,
                  signal,
                  onLog: (ln) => pushLog(`${ctx.tag} ${ln}`, 'info', ctx.source),
                });
                await onRecordVidara({ ...vidMirrorRes, provider: 'vidara', localPath: mainVideoFile });
                ap.stats.episodesUploaded = (ap.stats.episodesUploaded || 0) + 1;
                const qMir = ensureDailyQuota(db);
                qMir.usage.uploads++;
                qMir.usage.vidaraCooldownUntil = 0;
                qMir.usage.lastLimitReason = '';
                pushLog(`${ctx.tag} ✅ تم رفع النسخة المزدوجة على VOE + Vidara معاً!`, 'info', ctx.source);
              } catch (mirErr) {
                if (ctx.isStopped(signal)) throw new Error('تم الإلغاء');
                const mMsg = String((mirErr && mirErr.message) || mirErr || '');
                const mp429 = parseVidara429Info(mMsg);
                if (mp429.isLimit) {
                  const q429m = ensureDailyQuota(db);
                  q429m.usage.vidaraCooldownUntil = getNextUtcMidnightMs() + 10_000;
                  const detectedUsed = mp429.used ?? mp429.cap ?? (q429m.limits.maxUploadsPerDay > 0 ? q429m.limits.maxUploadsPerDay : 400);
                  q429m.usage.uploads = Math.max(q429m.usage.uploads, detectedUsed);
                  q429m.usage.lastLimitReason = mMsg.slice(0, 220);
                  await db.saveNow();
                } else {
                  pushLog(`${ctx.tag} ⚠ تعذّر النسخ المباشر إلى Vidara (${mMsg.slice(0, 100)}) — تمت إضافته لطابور النسخ التلقائي.`, 'warn', ctx.source);
                }
                shouldQueueVidaraMirror = true;
              }
            } else {
              shouldQueueVidaraMirror = true;
            }
          } else if (uploadProvider === 'vidara' && wantMirrorToVoe && hasVoeKey) {
            try {
              pushLog(`${ctx.tag} 🔁 جاري رفع نسخة مطابقة مباشرة إلى VOE.sx (بدون إعادة تنزيل)...`, 'info', ctx.source);
              voeMirrorRes = await uploadFileToVoe({
                apiKey: String(mirrorS.voeApiKey).trim(),
                apiBase: mirrorS.voeApiBase || undefined,
                filePath: mainVideoFile,
                title: isSeries ? `${seriesTitle} - ${ep.epFolder}` : seriesTitle,
                folderId: mirrorS.voeFolderId || '',
                signal,
                onLog: (ln) => pushLog(`${ctx.tag} ${ln}`, 'info', ctx.source),
              });
              await onRecordVidara({ ...voeMirrorRes, provider: 'voe', localPath: mainVideoFile });
              ap.stats.episodesUploaded = (ap.stats.episodesUploaded || 0) + 1;
              const qVoeMir = ensureDailyQuota(db);
              qVoeMir.usage.voeUploads = (qVoeMir.usage.voeUploads || 0) + 1;
              pushLog(`${ctx.tag} ✅ تم رفع النسخة المزدوجة على Vidara + VOE معاً!`, 'info', ctx.source);
            } catch (mirErr) {
              if (ctx.isStopped(signal)) throw new Error('تم الإلغاء');
              const mMsg = String((mirErr && mirErr.message) || mirErr || '');
              pushLog(`${ctx.tag} ⚠ تعذّر النسخ المباشر إلى VOE (${mMsg.slice(0, 100)}) — تمت إضافته لطابور نسخ VOE التلقائي.`, 'warn', ctx.source);
              shouldQueueVoeMirror = true;
            }
          }
          emitState();

          // Stage 4: Publish to aflam.fun
          await ctx.waitIfPaused(signal);
          const initPubSettings = getSettings() || {};
          if (!initPubSettings.aflamIngestKey) throw new Error('مفتاح INGEST_API_KEY الخاص بـ aflam.fun غير مضبوط');
          setStage('publish', `4. نشر الحلقة ${ep.epNum}/${totalEps} على aflam.fun...`, {
            progress: { percent: 100, speed: 0, eta: 0, bytes: 0, totalBytes: 0 },
          });
          const epTitleAr = isSeries ? `الحلقة ${String(ep.epNum).padStart(2, '0')}` : seriesTitle;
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
                  { name: uploadServerName, provider: uploadProvider, type: 'embed', url: upRes.embedUrl, priority: 1 },
                ];
          let pubRes = null;
          let transientPubAttempts = 0;
          while (!pubRes) {
            const curPubS = getSettings() || {};
            try {
              pubRes = await publishToAflam({
                siteUrl: curPubS.aflamSiteUrl || 'https://aflam.fun',
                ingestKey: curPubS.aflamIngestKey,
                status: curPubS.aflamStatus || 'published',
                signal,
                onLog: (ln) => pushLog(`${ctx.tag} ${ln}`, 'info', ctx.source),
                series: {
                  slug: seriesSlug,
                  title_ar: seriesTitle,
                  title_en: titleEn,
                  synopsis_ar: synopsisAr,
                  synopsis_en: synopsisEn,
                  poster_url: poster,
                  backdrop_url: poster,
                  category: mapped.category,
                  tags: mapped.tags,
                  audio_type: mapped.audio_type,
                  year: Number(pageInfo.year) || new Date().getFullYear(),
                  ...(pageInfo.rating ? { rating: pageInfo.rating } : {}),
                },
                episode: {
                  episode_number: ep.epNum,
                  title_ar: epTitleAr,
                  duration_sec: Math.max(1, Math.round(dlResult.duration || 180)),
                  hls_url: primaryEmbedUrl,
                  subtitle_ar_url: (dlResult.subtitleUrls && dlResult.subtitleUrls.ar) || '',
                  subtitle_en_url: (dlResult.subtitleUrls && dlResult.subtitleUrls.en) || '',
                  servers: episodeServers,
                },
              });
            } catch (pubErr) {
              if (ctx.isStopped(signal)) throw new Error('تم الإلغاء');
              const pubMsg = String((pubErr && pubErr.message) || pubErr || '');
              if (isTransientNetError(pubMsg) && transientPubAttempts < 3) {
                transientPubAttempts++;
                const delaySec = [5, 15, 45][transientPubAttempts - 1];
                pushLog(`${ctx.tag} ⚠ خطأ شبكة/سيرفر مؤقت أثناء النشر على aflam.fun (${transientPubAttempts}/3) — إعادة المحاولة خلال ${delaySec} ثانية...`, 'warn', ctx.source);
                await sleepAbortable(delaySec * 1000, signal, ctx);
                continue;
              }
              throw pubErr;
            }
          }
          lastSeriesUrl = pubRes.seriesUrl;
          const wPub = ctx.getWork();
          if (wPub) wPub.seriesUrl = pubRes.seriesUrl;
          await onRecordAflam({ ...pubRes, title: seriesTitle, epNum: ep.epNum, embedUrl: primaryEmbedUrl });

          // Stage 5: Verify live on aflam.fun BEFORE deleting anything local!
          setStage('verify', `5. التحقق من وجود الحلقة ${ep.epNum}/${totalEps} على aflam.fun...`);
          const ver = await verifyAflamPublished({
            siteUrl: s.aflamSiteUrl || 'https://aflam.fun',
            slug: pubRes.slug,
            epNum: ep.epNum,
            embedUrl: primaryEmbedUrl,
            status: s.aflamStatus || 'published',
            signal,
            onLog: (ln) => pushLog(`${ctx.tag} ${ln}`, 'info', ctx.source),
          });
          if (!ver.ok || !ver.verified) {
            throw new Error(`فشل التحقق على aflam.fun — لم يتم حذف الملف المحلي حفاظاً على البيانات: ${ver.error}`);
          }
          if (shouldQueueVidaraMirror) {
            enqueueVidaraMirror({
              key: `${pubRes.slug}#ep=${ep.epNum}`,
              slug: pubRes.slug,
              seriesTitle,
              titleEn,
              synopsisAr,
              synopsisEn,
              poster,
              category: mapped.category,
              tags: mapped.tags,
              audio_type: mapped.audio_type,
              epNum: ep.epNum,
              epTitleAr,
              epFolder: ep.epFolder,
              durationSec: Math.max(1, Math.round(dlResult.duration || 180)),
              voeFilecode: upRes.filecode,
              voeEmbedUrl: upRes.embedUrl,
              sourceUrl: ep.src || normUrl,
              year: Number(pageInfo.year) || new Date().getFullYear(),
              isArabSeed: isArabSeedUrl(normUrl),
              isOscar: isOscarUrl(normUrl),
              subtitleArUrl: (dlResult.subtitleUrls && dlResult.subtitleUrls.ar) || '',
              subtitleEnUrl: (dlResult.subtitleUrls && dlResult.subtitleUrls.en) || '',
              status: s.aflamStatus || 'published',
              queuedAt: Date.now(),
              retries: 0,
            });
            pushLog(`${ctx.tag} 🔁 تمت جدولة النسخ التلقائي إلى Vidara — سيُرفع تلقائياً فور توفر حد Vidara.`, 'info', ctx.source);
          }
          if (shouldQueueVoeMirror) {
            enqueueVoeMirror({
              key: `${pubRes.slug}#ep=${ep.epNum}`,
              slug: pubRes.slug,
              seriesTitle,
              titleEn,
              synopsisAr,
              synopsisEn,
              poster,
              category: mapped.category,
              tags: mapped.tags,
              audio_type: mapped.audio_type,
              epNum: ep.epNum,
              epTitleAr,
              epFolder: ep.epFolder,
              durationSec: Math.max(1, Math.round(dlResult.duration || 180)),
              vidaraFilecode: upRes.filecode,
              vidaraEmbedUrl: upRes.embedUrl,
              sourceUrl: ep.src || normUrl,
              year: Number(pageInfo.year) || new Date().getFullYear(),
              isArabSeed: isArabSeedUrl(normUrl),
              isOscar: isOscarUrl(normUrl),
              subtitleArUrl: (dlResult.subtitleUrls && dlResult.subtitleUrls.ar) || '',
              subtitleEnUrl: (dlResult.subtitleUrls && dlResult.subtitleUrls.en) || '',
              status: s.aflamStatus || 'published',
              queuedAt: Date.now(),
              retries: 0,
            });
            pushLog(`${ctx.tag} 🔁 تمت جدولة النسخ التلقائي إلى VOE.sx.`, 'info', ctx.source);
          }
          ap.stats.episodesPublished = (ap.stats.episodesPublished || 0) + 1;
          const qEp = ensureDailyQuota(db);
          qEp.usage.episodes++;
          emitState();

          // Stage 6: Safe Local Cleanup (wipes both dlResult folder and expectedEpDir)
          if (deleteLocalAfterVerify) {
            setStage('cleanup', `6. حذف الملف والمجلد المحلي للحلقة ${ep.epNum}/${totalEps}...`);
            const cleaned = await cleanupLocalResult(dlResult || { folder: expectedEpDir }, protectedDirs);
            let freedB = cleaned.freedBytes || 0;
            if (dlResult?.folder && path.resolve(dlResult.folder).toLowerCase() !== expectedEpDir.toLowerCase()) {
              const cleanedExtra = await cleanupLocalResult({ folder: expectedEpDir }, protectedDirs);
              freedB += cleanedExtra.freedBytes || 0;
            }
            cleanedThisEp = true;
            if (!freedB && dlResult?.size) freedB = dlResult.size;
            ap.stats.bytesFreed = (ap.stats.bytesFreed || 0) + freedB;
            pushLog(`${ctx.tag} 🧹 تم حذف مجلد الحلقة ${ep.epNum} بالكامل (توفير ${(freedB / (1024 * 1024)).toFixed(1)} MB) — محفوظ على ${uploadServerName} ومنشور على aflam.fun.`, 'info', ctx.source);
          }

          ap.processedEpisodes[epKey] = {
            slug: pubRes.slug,
            epNum: ep.epNum,
            seriesUrl: pubRes.seriesUrl,
            embedUrl: upRes.embedUrl,
            completedAt: Date.now(),
          };
          if (epSrcNorm && epSrcNorm !== normUrl) {
            ap.processedUrls[epSrcNorm] = {
              slug: pubRes.slug,
              seriesUrl: pubRes.seriesUrl,
              episodesCount: 1,
              completedAt: Date.now(),
            };
          }
          await db.saveNow();
          epOkCount++;
        } catch (e) {
          if (ctx.isStopped(signal)) throw new Error('تم الإلغاء');
          epFailCount++;
          pushLog(`${ctx.tag} ✖ فشل [${seriesTitle} - حلقة ${ep.epNum}]: ${e.message || e}`, 'err', ctx.source);
        } finally {
          activeEpDirs.delete(expectedEpDir);
          if (!cleanedThisEp && deleteLocalAfterVerify) {
            try {
              const targetClean = dlResult || { folder: expectedEpDir };
              const c1 = await cleanupLocalResult(targetClean, protectedDirs);
              let totalFreed = c1.freedBytes || 0;
              let totalRemoved = c1.removedDirs.length;
              if (dlResult?.folder && path.resolve(dlResult.folder).toLowerCase() !== expectedEpDir.toLowerCase()) {
                const c2 = await cleanupLocalResult({ folder: expectedEpDir }, protectedDirs);
                totalFreed += c2.freedBytes || 0;
                totalRemoved += c2.removedDirs.length;
              }
              if (totalFreed > 0 || totalRemoved > 0) {
                ap.stats.bytesFreed = (ap.stats.bytesFreed || 0) + totalFreed;
                pushLog(`${ctx.tag} 🧹 تم حذف الملفات المؤقتة للحلقة الفاشلة/الملغاة (توفير ${(totalFreed / (1024 * 1024)).toFixed(1)} MB).`, 'info', ctx.source);
              }
            } catch {}
          }
          inFlightEpisodes.delete(epKey);
        }
      }

      if (isSeries && deleteLocalAfterVerify) {
        try {
          const sRoots = new Set(protectedDirs.map((d) => path.resolve(d).toLowerCase()));
          const sResolved = path.resolve(seriesOutDir);
          if (
            !isProtectedPath(sResolved, protectedDirs.map((d) => path.resolve(d)), sRoots) &&
            (await isEmptyOrMetaOnly(sResolved))
          ) {
            await fsp.rm(sResolved, { recursive: true, force: true });
          }
        } catch {}
      }

      if (epFailCount === 0 && epOkCount > 0) {
        if (deleteLocalAfterVerify) {
          cleanupDisk({ force: false }).catch(() => {});
        }
        ap.processedUrls[normUrl] = {
          slug: seriesSlug,
          title: seriesTitle,
          seriesUrl: lastSeriesUrl,
          category: mapped.category,
          episodesCount: totalEps,
          completedAt: Date.now(),
        };
        clearWorkFailure(ap, normUrl);
        ap.stats.worksCompleted = (ap.stats.worksCompleted || 0) + 1;
        await db.saveNow();
        setStage('done', `✓ اكتمل نشر ${seriesTitle} بالكامل`, { seriesUrl: lastSeriesUrl });
        pushLog(`${ctx.tag} ✅ اكتمل العمل بالكامل: ${seriesTitle} (${epOkCount}/${totalEps} حلقة) → ${lastSeriesUrl}`, 'info', ctx.source);
        if (onSendTelegram && s.telegramBotToken && s.telegramChatId) {
          const hashCat = String(mapped.category || 'أفلام').replace(/\s+/g, '_').replace(/[^\w\u0600-\u06ff]+/g, '');
          const yr = Number(pageInfo.year) || new Date().getFullYear();
          onSendTelegram({
            botToken: s.telegramBotToken,
            chatId: s.telegramChatId,
            text: `🎬 <b>${seriesTitle}</b> (${yr})\n📂 التصنيف: ${mapped.category} | الحلقات: ${epOkCount}/${totalEps}\n▶️ شاهد الآن بجودة عالية:\n${lastSeriesUrl}\n\n#${hashCat} #أفلام #مسلسلات #aflam`,
          }).catch(() => {});
        }
        return { ok: true, slug: seriesSlug, seriesUrl: lastSeriesUrl, episodesCount: epOkCount };
      }

      ap.stats.worksFailed = (ap.stats.worksFailed || 0) + 1;
      await db.saveNow();
      const errMsg = `اكتمل ${epOkCount} وفشل ${epFailCount} من أصل ${totalEps} حلقة`;
      pushLog(`${ctx.tag} ⚠ ${seriesTitle}: ${errMsg}`, 'warn', ctx.source);
      return { ok: false, error: errMsg, slug: seriesSlug, seriesUrl: lastSeriesUrl };
    } finally {
      inFlightUrls.delete(normUrl);
    }
  }

  async function drainArchiveQueue() {
    if (archiveWorkerActive) return;
    archiveWorkerActive = true;
    archiveStopFlag = false;
    const ctx = makeArchiveCtx();
    emitState();
    try {
      while (archiveQueue.length > 0 && !archiveStopFlag) {
        const next = archiveQueue.shift();
        const norm = normalizeUrl(next.url);
        archiveQueuedSet.delete(norm);
        if (inFlightUrls.has(norm)) {
          archiveOverall.skippedWorks++;
          pushLog(`[أتمتة] ⏭ تخطي (بدأه المراقب الحي بالفعل): ${next.title || norm}`, 'warn', 'archive');
          calcPercent(archiveOverall);
          emitState();
          continue;
        }
        archiveOverall.currentWorkIndex++;
        const controller = new AbortController();
        archiveActiveController = controller;
        try {
          const res = await runWorkPipeline(next.url, { ...next.opts, title: next.title }, controller.signal, ctx);
          if (res.skipped) archiveOverall.skippedWorks++;
          else if (res.ok) archiveOverall.doneWorks++;
          else if (isTransientNetError(res.error) && (next._retryCount || 0) < 2 && !archiveStopFlag) {
            const rc = (next._retryCount || 0) + 1;
            archiveQueuedSet.add(norm);
            archiveQueue.push({ ...next, _retryCount: rc });
            archiveOverall.currentWorkIndex = Math.max(0, archiveOverall.currentWorkIndex - 1);
            pushLog(`[أتمتة] ↻ إعادة جدولة (${next.title || next.url}) تلقائياً بسبب خطأ مؤقت (${rc}/2).`, 'warn', 'archive');
          } else {
            archiveOverall.failedWorks++;
            recordWorkFailure(ensureAutopilotDb(db), norm, res.error);
            db.save();
          }
        } catch (e) {
          if (archiveStopFlag || /تم الإلغاء/.test(e.message || '')) {
            pushLog('[أتمتة] ⏹ تم إيقاف أتمتة الأرشيف (المراقب الحي يواصل عمله بشكل مستقل).', 'warn', 'archive');
            break;
          }
          if (isTransientNetError(e.message || '') && (next._retryCount || 0) < 2) {
            const rc = (next._retryCount || 0) + 1;
            archiveQueuedSet.add(norm);
            archiveQueue.push({ ...next, _retryCount: rc });
            archiveOverall.currentWorkIndex = Math.max(0, archiveOverall.currentWorkIndex - 1);
            pushLog(`[أتمتة] ↻ إعادة جدولة (${next.title || next.url}) تلقائياً بسبب خطأ مؤقت (${rc}/2).`, 'warn', 'archive');
          } else {
            archiveOverall.failedWorks++;
            recordWorkFailure(ensureAutopilotDb(db), norm, e.message || e);
            db.save();
            pushLog(`[أتمتة] ✖ خطأ في العمل (${next.title || next.url}): ${e.message || e}`, 'err', 'archive');
          }
        } finally {
          archiveActiveController = null;
          calcPercent(archiveOverall);
          emitState();
        }
      }
    } finally {
      archiveWorkerActive = false;
      archiveCurrentWork = null;
      if (archiveRunning && archiveQueue.length === 0) {
        archiveRunning = false;
        archivePaused = false;
        if (!archiveStopFlag) {
          const apDone = ensureAutopilotDb(db);
          apDone.archive.running = false;
          db.save();
        }
      }
      emitState();
    }
  }

  async function drainWatcherQueue() {
    if (watcherWorkerActive) return;
    watcherWorkerActive = true;
    watcherStopFlag = false;
    const ctx = makeWatcherCtx();
    emitState();
    try {
      while (watcherQueue.length > 0 && !watcherStopFlag) {
        const next = watcherQueue.shift();
        const norm = normalizeUrl(next.url);
        watcherQueuedSet.delete(norm);
        if (inFlightUrls.has(norm)) {
          watcherOverall.skippedWorks++;
          pushLog(`[مراقبة] ⏭ تخطي (قيد المعالجة بالفعل في الأتمتة): ${next.title || norm}`, 'warn', 'watcher');
          calcPercent(watcherOverall);
          emitState();
          continue;
        }
        watcherOverall.currentWorkIndex++;
        const controller = new AbortController();
        watcherActiveController = controller;
        try {
          const res = await runWorkPipeline(next.url, { ...next.opts, title: next.title }, controller.signal, ctx);
          if (res.skipped) watcherOverall.skippedWorks++;
          else if (res.ok) watcherOverall.doneWorks++;
          else {
            watcherOverall.failedWorks++;
            recordWorkFailure(ensureAutopilotDb(db), norm, res.error);
            db.save();
          }
        } catch (e) {
          if (watcherStopFlag || /تم الإلغاء/.test(e.message || '')) {
            pushLog('[مراقبة] ⏹ تم إيقاف معالجة المراقب الحي (أتمتة الأرشيف تواصل عملها بشكل مستقل).', 'warn', 'watcher');
            break;
          }
          watcherOverall.failedWorks++;
          recordWorkFailure(ensureAutopilotDb(db), norm, e.message || e);
          db.save();
          pushLog(`[مراقبة] ✖ خطأ في العمل (${next.title || next.url}): ${e.message || e}`, 'err', 'watcher');
        } finally {
          watcherActiveController = null;
          calcPercent(watcherOverall);
          emitState();
        }
      }
    } finally {
      watcherWorkerActive = false;
      watcherCurrentWork = null;
      emitState();
    }
  }

  async function startArchive(opts = {}) {
    if (archiveRunning) return { ok: false, error: 'أتمتة الأرشيف تعمل بالفعل' };
    const ap = ensureAutopilotDb(db);
    const s = getSettings() || {};

    ap.archive = {
      ...ap.archive,
      running: true,
      category: opts.category !== undefined ? String(opts.category) : ap.archive.category,
      limit: opts.limit !== undefined ? Math.max(0, Number(opts.limit) || 0) : ap.archive.limit,
      skipProcessed: opts.skipProcessed !== undefined ? !!opts.skipProcessed : ap.archive.skipProcessed,
      deleteLocalAfterVerify: opts.deleteLocalAfterVerify !== undefined
        ? !!opts.deleteLocalAfterVerify
        : ap.archive.deleteLocalAfterVerify,
      quality: opts.quality || ap.archive.quality || 'best',
      format: opts.format || ap.archive.format || 'auto',
      subMode: opts.subMode || ap.archive.subMode || 'soft',
      concurrency: Math.max(1, Math.min(32, Number(opts.concurrency || ap.archive.concurrency || s.concurrency) || 16)),
    };
    applyDailyLimitOpts(opts);
    await db.saveNow();

    archiveRunning = true;
    archivePaused = false;
    archiveStopFlag = false;
    archiveAbort = new AbortController();
    if (ap.archive.deleteLocalAfterVerify !== false) {
      cleanupDisk({ force: false }).catch(() => {});
    }
    maybeAutoSync();
    archiveOverall.totalWorks = 0;
    archiveOverall.doneWorks = 0;
    archiveOverall.skippedWorks = 0;
    archiveOverall.failedWorks = 0;
    archiveOverall.currentWorkIndex = 0;
    archiveOverall.percent = 0;
    archiveCurrentWork = {
      url: '',
      title: 'جاري سحب روابط الأرشيف من ديب دراما...',
      seriesSlug: '',
      source: 'archive',
      stage: 'crawl',
      stageLabel: '1. سحب روابط الأعمال من الموقع...',
      stageIndex: 1,
      episodeIndex: 0,
      episodeTotal: 0,
      progress: { percent: 0, speed: 0, eta: 0, bytes: 0, totalBytes: 0 },
      seriesUrl: '',
      error: null,
    };
    emitState();

    (async () => {
      try {
        const domain = (s.customDomains && s.customDomains[0]) || DEFAULT_DOMAINS[0];
        pushLog(`[أتمتة] 🧲 بدء سحب روابط الأرشيف (تصنيف: ${ap.archive.category} | الحد: ${ap.archive.limit || 'الكل'})...`, 'info', 'archive');
        const crawlRes = await crawlSiteLinks({
          domain,
          category: ap.archive.category,
          limit: ap.archive.limit,
          signal: archiveAbort.signal,
          onProgress: (p) => {
            if (archiveCurrentWork) {
              archiveCurrentWork.stageLabel = `1. سحب الروابط (صفحة ${p.page}/${p.totalPages || '?'}) — ${p.fetchedCount} رابط`;
              emitProgress();
            }
          },
        });
        if (archiveStopFlag) {
          archiveRunning = false;
          archiveCurrentWork = null;
          emitState();
          return;
        }
        const items = Array.isArray(crawlRes.items) ? crawlRes.items : [];
        const liveCatalog = await refreshAflamLiveIndex(false, archiveAbort.signal).catch(() => null);
        const catLower = String(ap.archive.category || '').toLowerCase();
        const prioritized = prioritizeWorkItems(items, {
          interleaveRatio: catLower === 'all+arabseed' || catLower === 'smart-traffic',
          ratio: catLower === 'smart-traffic' ? 4 : 2,
          preserveBuckets: catLower === 'smart-traffic' || catLower === 'arabseed-movies-series',
        });
        let skipped = 0;
        let skippedCooldown = 0;
        let skippedLive = 0;
        let queued = 0;
        for (const it of prioritized) {
          const norm = normalizeUrl(it.url);
          if (!norm) continue;
          if (isInFailureCooldown(ap, norm)) {
            skipped++;
            skippedCooldown++;
            continue;
          }
          if (ap.archive.skipProcessed && ap.processedUrls[norm]) {
            skipped++;
            ap.stats.worksSkipped = (ap.stats.worksSkipped || 0) + 1;
            continue;
          }
          if (ap.archive.skipProcessed && isAlreadyLiveInCatalog(liveCatalog, it)) {
            skipped++;
            skippedLive++;
            ap.stats.worksSkipped = (ap.stats.worksSkipped || 0) + 1;
            continue;
          }
          if (inFlightUrls.has(norm) || watcherQueuedSet.has(norm) || arabseedQueuedSet.has(norm)) {
            skipped++;
            continue;
          }
          if (!archiveQueuedSet.has(norm)) {
            archiveQueuedSet.add(norm);
            archiveQueue.push({ url: norm, title: it.title || norm, opts: { ...ap.archive, bucket: it.bucket || '' } });
            queued++;
          }
        }
        archiveOverall.totalWorks = skipped + queued;
        archiveOverall.skippedWorks = skipped;
        calcPercent(archiveOverall);
        const topTitle = archiveQueue[0]?.title ? ` | الأولوية الأولى: ${archiveQueue[0].title}` : '';
        pushLog(`[أتمتة] 📦 تم تجهيز الأرشيف الذكي: ${queued} عمل مرتّب بالأولوية | ${skipped} متخطّى (منها ${skippedLive} موجود حيّاً و${skippedCooldown} في فترة تهدئة)${topTitle}.`, 'info', 'archive');
        emitState();

        if (queued === 0) {
          archiveRunning = false;
          ap.archive.running = false;
          await db.saveNow();
          archiveCurrentWork = null;
          emitState();
          return;
        }
        await drainArchiveQueue();
      } catch (e) {
        archiveRunning = false;
        archiveCurrentWork = null;
        if (!archiveStopFlag) pushLog(`[أتمتة] ✖ خطأ في سحب الأرشيف: ${e.message || e}`, 'err', 'archive');
        emitState();
      } finally {
        archiveAbort = null;
      }
    })();

    return { ok: true, started: true };
  }

  function pauseArchive() {
    if (!archiveRunning && !archiveWorkerActive) {
      return { ok: false, error: 'أتمتة الأرشيف لا تعمل حالياً' };
    }
    archivePaused = true;
    pushLog('[أتمتة] ⏸ تم إيقاف أتمتة الأرشيف مؤقتاً (المراقب الحي يواصل عمله بشكل مستقل).', 'warn', 'archive');
    emitState();
    return { ok: true, paused: true };
  }

  function resumeArchive() {
    if (!archiveRunning && !archiveWorkerActive) {
      return { ok: false, error: 'أتمتة الأرشيف لا تعمل حالياً' };
    }
    archivePaused = false;
    releaseArchivePauseWaiters();
    pushLog('[أتمتة] ▶ تم استكمال أتمتة الأرشيف.', 'info', 'archive');
    emitState();
    return { ok: true, paused: false };
  }

  function stopArchive() {
    archiveStopFlag = true;
    archivePaused = false;
    archiveRunning = false;
    const ap = ensureAutopilotDb(db);
    ap.archive.running = false;
    db.save();
    releaseArchivePauseWaiters();
    releaseQuotaWaiters();
    if (archiveAbort) { try { archiveAbort.abort(); } catch {} }
    if (archiveActiveController) { try { archiveActiveController.abort(); } catch {} }
    archiveQueue.length = 0;
    archiveQueuedSet.clear();
    archiveCurrentWork = null;
    pushLog('[أتمتة] ⏹ تم إيقاف أتمتة الأرشيف فقط.', 'warn', 'archive');
    emitState();
    return { ok: true, stopped: true };
  }

  async function drainArabseedQueue() {
    if (arabseedWorkerActive) return;
    arabseedWorkerActive = true;
    arabseedStopFlag = false;
    const ctx = makeArabseedCtx();
    emitState();
    try {
      while (arabseedQueue.length > 0 && !arabseedStopFlag) {
        const next = arabseedQueue.shift();
        const norm = normalizeUrl(next.url);
        arabseedQueuedSet.delete(norm);
        if (inFlightUrls.has(norm)) {
          arabseedOverall.skippedWorks++;
          pushLog(`[عرب سيد] ⏭ تخطي (قيد المعالجة بالفعل في عامل آخر): ${next.title || norm}`, 'warn', 'arabseed');
          calcPercent(arabseedOverall);
          emitState();
          continue;
        }
        arabseedOverall.currentWorkIndex++;
        const controller = new AbortController();
        arabseedActiveController = controller;
        try {
          const res = await runWorkPipeline(next.url, { ...next.opts, title: next.title }, controller.signal, ctx);
          if (res.skipped) arabseedOverall.skippedWorks++;
          else if (res.ok) arabseedOverall.doneWorks++;
          else if (isTransientNetError(res.error) && (next._retryCount || 0) < 2 && !arabseedStopFlag) {
            const rc = (next._retryCount || 0) + 1;
            arabseedQueuedSet.add(norm);
            arabseedQueue.push({ ...next, _retryCount: rc });
            arabseedOverall.currentWorkIndex = Math.max(0, arabseedOverall.currentWorkIndex - 1);
            pushLog(`[عرب سيد] ↻ إعادة جدولة (${next.title || next.url}) تلقائياً بسبب خطأ مؤقت (${rc}/2).`, 'warn', 'arabseed');
          } else {
            arabseedOverall.failedWorks++;
            recordWorkFailure(ensureAutopilotDb(db), norm, res.error);
            db.save();
          }
        } catch (e) {
          if (arabseedStopFlag || /تم الإلغاء/.test(e.message || '')) {
            pushLog('[عرب سيد] ⏹ تم إيقاف أتمتة عرب سيد فقط (باقي العمال يواصلون عملهم).', 'warn', 'arabseed');
            break;
          }
          if (isTransientNetError(e.message || '') && (next._retryCount || 0) < 2) {
            const rc = (next._retryCount || 0) + 1;
            arabseedQueuedSet.add(norm);
            arabseedQueue.push({ ...next, _retryCount: rc });
            arabseedOverall.currentWorkIndex = Math.max(0, arabseedOverall.currentWorkIndex - 1);
            pushLog(`[عرب سيد] ↻ إعادة جدولة (${next.title || next.url}) تلقائياً بسبب خطأ مؤقت (${rc}/2).`, 'warn', 'arabseed');
          } else {
            arabseedOverall.failedWorks++;
            recordWorkFailure(ensureAutopilotDb(db), norm, e.message || e);
            db.save();
            pushLog(`[عرب سيد] ✖ خطأ في العمل (${next.title || next.url}): ${e.message || e}`, 'err', 'arabseed');
          }
        } finally {
          arabseedActiveController = null;
          calcPercent(arabseedOverall);
          emitState();
        }
      }
    } finally {
      arabseedWorkerActive = false;
      arabseedCurrentWork = null;
      if (arabseedRunning && arabseedQueue.length === 0) {
        arabseedRunning = false;
        arabseedPaused = false;
        if (!arabseedStopFlag) {
          const apDone = ensureAutopilotDb(db);
          apDone.arabseed.running = false;
          db.save();
        }
      }
      emitState();
    }
  }

  async function startArabseed(opts = {}) {
    if (arabseedRunning) return { ok: false, error: 'أتمتة عرب سيد تعمل بالفعل' };
    const ap = ensureAutopilotDb(db);
    const s = getSettings() || {};

    let rawCat = String(opts.category !== undefined ? opts.category : (ap.arabseed.category || 'arabseed-movies-series')).trim().toLowerCase();
    if (!rawCat || rawCat === 'all') rawCat = 'arabseed-movies-series';
    else if (!rawCat.startsWith('arabseed')) rawCat = `arabseed-${rawCat}`;

    ap.arabseed = {
      ...ap.arabseed,
      running: true,
      category: rawCat,
      limit: opts.limit !== undefined ? Math.max(0, Number(opts.limit) || 0) : ap.arabseed.limit,
      skipProcessed: opts.skipProcessed !== undefined ? !!opts.skipProcessed : ap.arabseed.skipProcessed,
      deleteLocalAfterVerify: opts.deleteLocalAfterVerify !== undefined
        ? !!opts.deleteLocalAfterVerify
        : ap.arabseed.deleteLocalAfterVerify,
      skipCam: opts.skipCam !== undefined ? !!opts.skipCam : (ap.arabseed.skipCam !== false),
      quality: opts.quality || ap.arabseed.quality || 'best',
      format: opts.format || ap.arabseed.format || 'auto',
      subMode: opts.subMode || ap.arabseed.subMode || 'soft',
      concurrency: Math.max(1, Math.min(32, Number(opts.concurrency || ap.arabseed.concurrency || s.concurrency) || 16)),
    };
    applyDailyLimitOpts(opts);
    await db.saveNow();

    arabseedRunning = true;
    arabseedPaused = false;
    arabseedStopFlag = false;
    arabseedAbort = new AbortController();
    if (ap.arabseed.deleteLocalAfterVerify !== false) {
      cleanupDisk({ force: false }).catch(() => {});
    }
    arabseedOverall.totalWorks = 0;
    arabseedOverall.doneWorks = 0;
    arabseedOverall.skippedWorks = 0;
    arabseedOverall.failedWorks = 0;
    arabseedOverall.currentWorkIndex = 0;
    arabseedOverall.percent = 0;
    arabseedCurrentWork = {
      url: '',
      title: 'جاري سحب أفلام ومسلسلات عرب سيد...',
      seriesSlug: '',
      source: 'arabseed',
      stage: 'crawl',
      stageLabel: '1. سحب روابط عرب سيد / ماي سيد...',
      stageIndex: 1,
      episodeIndex: 0,
      episodeTotal: 0,
      progress: { percent: 0, speed: 0, eta: 0, bytes: 0, totalBytes: 0 },
      seriesUrl: '',
      error: null,
    };
    emitState();

    (async () => {
      try {
        const domain = (s.customDomains && s.customDomains[0]) || DEFAULT_DOMAINS[0];
        pushLog(`[عرب سيد] 🎬 بدء سحب عرب سيد / ماي سيد (تصنيف: ${ap.arabseed.category} | الحد: ${ap.arabseed.limit || 'الكل'})...`, 'info', 'arabseed');
        const crawlRes = await crawlSiteLinks({
          domain,
          category: ap.arabseed.category,
          limit: ap.arabseed.limit,
          signal: arabseedAbort.signal,
          onProgress: (p) => {
            if (arabseedCurrentWork) {
              arabseedCurrentWork.stageLabel = `1. سحب روابط عرب سيد (${p.fetchedCount} عمل)...`;
              emitProgress();
            }
          },
        });
        if (arabseedStopFlag) {
          arabseedRunning = false;
          arabseedCurrentWork = null;
          emitState();
          return;
        }
        const items = Array.isArray(crawlRes.items) ? crawlRes.items : [];
        const liveCatalog = await refreshAflamLiveIndex(false, arabseedAbort.signal).catch(() => null);
        const prioritized = prioritizeWorkItems(items, { preserveBuckets: true });
        let skipped = 0;
        let skippedCooldown = 0;
        let skippedLive = 0;
        let queued = 0;
        for (const it of prioritized) {
          const norm = normalizeUrl(it.url);
          if (!norm) continue;
          if (isInFailureCooldown(ap, norm)) {
            skipped++;
            skippedCooldown++;
            continue;
          }
          if (ap.arabseed.skipProcessed && ap.processedUrls[norm]) {
            skipped++;
            ap.stats.worksSkipped = (ap.stats.worksSkipped || 0) + 1;
            continue;
          }
          if (ap.arabseed.skipProcessed && isAlreadyLiveInCatalog(liveCatalog, it)) {
            skipped++;
            skippedLive++;
            ap.stats.worksSkipped = (ap.stats.worksSkipped || 0) + 1;
            continue;
          }
          if (inFlightUrls.has(norm) || archiveQueuedSet.has(norm) || watcherQueuedSet.has(norm)) {
            skipped++;
            continue;
          }
          if (!arabseedQueuedSet.has(norm)) {
            arabseedQueuedSet.add(norm);
            arabseedQueue.push({ url: norm, title: it.title || norm, opts: { ...ap.arabseed, bucket: it.bucket || '' } });
            queued++;
          }
        }
        arabseedOverall.totalWorks = skipped + queued;
        arabseedOverall.skippedWorks = skipped;
        calcPercent(arabseedOverall);
        const topTitle = arabseedQueue[0]?.title ? ` | الأولوية الأولى: ${arabseedQueue[0].title}` : '';
        pushLog(`[عرب سيد] 🎬 تم تجهيز طابور عرب سيد: ${queued} فيلم/مسلسل | ${skipped} متخطّى (${skippedLive} موجود حيّاً و${skippedCooldown} تهدئة)${topTitle}.`, 'info', 'arabseed');
        emitState();

        if (queued === 0) {
          arabseedRunning = false;
          ap.arabseed.running = false;
          await db.saveNow();
          arabseedCurrentWork = null;
          emitState();
          return;
        }
        await drainArabseedQueue();
      } catch (e) {
        arabseedRunning = false;
        arabseedCurrentWork = null;
        if (!arabseedStopFlag) pushLog(`[عرب سيد] ✖ خطأ في سحب عرب سيد: ${e.message || e}`, 'err', 'arabseed');
        emitState();
      } finally {
        arabseedAbort = null;
      }
    })();

    return { ok: true, started: true };
  }

  function pauseArabseed() {
    if (!arabseedRunning && !arabseedWorkerActive) {
      return { ok: false, error: 'أتمتة عرب سيد لا تعمل حالياً' };
    }
    arabseedPaused = true;
    pushLog('[عرب سيد] ⏸ تم إيقاف أتمتة عرب سيد مؤقتاً (باقي العمال يواصلون عملهم).', 'warn', 'arabseed');
    emitState();
    return { ok: true, paused: true };
  }

  function resumeArabseed() {
    if (!arabseedRunning && !arabseedWorkerActive) {
      return { ok: false, error: 'أتمتة عرب سيد لا تعمل حالياً' };
    }
    arabseedPaused = false;
    releaseArabseedPauseWaiters();
    pushLog('[عرب سيد] ▶ تم استكمال أتمتة عرب سيد.', 'info', 'arabseed');
    emitState();
    return { ok: true, paused: false };
  }

  function stopArabseed() {
    arabseedStopFlag = true;
    arabseedPaused = false;
    arabseedRunning = false;
    const ap = ensureAutopilotDb(db);
    ap.arabseed.running = false;
    db.save();
    releaseArabseedPauseWaiters();
    releaseQuotaWaiters();
    if (arabseedAbort) { try { arabseedAbort.abort(); } catch {} }
    if (arabseedActiveController) { try { arabseedActiveController.abort(); } catch {} }
    if (oscarAbort) { try { oscarAbort.abort(); } catch {} }
    if (oscarActiveController) { try { oscarActiveController.abort(); } catch {} }
    arabseedQueue.length = 0;
    arabseedQueuedSet.clear();
    arabseedCurrentWork = null;
    pushLog('[عرب سيد] ⏹ تم إيقاف أتمتة عرب سيد فقط.', 'warn', 'arabseed');
    emitState();
    return { ok: true, stopped: true };
  }

  async function drainOscarQueue() {
    if (oscarWorkerActive) return;
    oscarWorkerActive = true;
    oscarStopFlag = false;
    const ctx = makeOscarCtx();
    emitState();
    try {
      while (oscarQueue.length > 0 && !oscarStopFlag) {
        const next = oscarQueue.shift();
        const norm = normalizeUrl(next.url);
        oscarQueuedSet.delete(norm);
        if (inFlightUrls.has(norm)) {
          oscarOverall.skippedWorks++;
          pushLog(`[أوسكار] ⏭ تخطي (قيد المعالجة بالفعل في عامل آخر): ${next.title || norm}`, 'warn', 'oscar');
          calcPercent(oscarOverall);
          emitState();
          continue;
        }
        oscarOverall.currentWorkIndex++;
        const controller = new AbortController();
        oscarActiveController = controller;
        try {
          const res = await runWorkPipeline(next.url, { ...next.opts, title: next.title }, controller.signal, ctx);
          if (res.skipped) oscarOverall.skippedWorks++;
          else if (res.ok) oscarOverall.doneWorks++;
          else if (isTransientNetError(res.error) && (next._retryCount || 0) < 2 && !oscarStopFlag) {
            const rc = (next._retryCount || 0) + 1;
            oscarQueuedSet.add(norm);
            oscarQueue.push({ ...next, _retryCount: rc });
            oscarOverall.currentWorkIndex = Math.max(0, oscarOverall.currentWorkIndex - 1);
            pushLog(`[أوسكار] ↻ إعادة جدولة (${next.title || next.url}) تلقائياً بسبب خطأ مؤقت (${rc}/2).`, 'warn', 'oscar');
          } else {
            oscarOverall.failedWorks++;
            recordWorkFailure(ensureAutopilotDb(db), norm, res.error);
            db.save();
          }
        } catch (e) {
          if (oscarStopFlag || /تم الإلغاء/.test(e.message || '')) {
            pushLog('[أوسكار] ⏹ تم إيقاف أتمتة أوسكار TV فقط (باقي العمال يواصلون عملهم).', 'warn', 'oscar');
            break;
          }
          if (isTransientNetError(e.message || '') && (next._retryCount || 0) < 2) {
            const rc = (next._retryCount || 0) + 1;
            oscarQueuedSet.add(norm);
            oscarQueue.push({ ...next, _retryCount: rc });
            oscarOverall.currentWorkIndex = Math.max(0, oscarOverall.currentWorkIndex - 1);
            pushLog(`[أوسكار] ↻ إعادة جدولة (${next.title || next.url}) تلقائياً بسبب خطأ مؤقت (${rc}/2).`, 'warn', 'oscar');
          } else {
            oscarOverall.failedWorks++;
            recordWorkFailure(ensureAutopilotDb(db), norm, e.message || e);
            db.save();
            pushLog(`[أوسكار] ✖ خطأ في العمل (${next.title || next.url}): ${e.message || e}`, 'err', 'oscar');
          }
        } finally {
          oscarActiveController = null;
          calcPercent(oscarOverall);
          emitState();
        }
      }
    } finally {
      oscarWorkerActive = false;
      oscarCurrentWork = null;
      if (oscarRunning && oscarQueue.length === 0) {
        oscarRunning = false;
        oscarPaused = false;
        if (!oscarStopFlag) {
          const apDone = ensureAutopilotDb(db);
          apDone.oscar.running = false;
          db.save();
        }
      }
      emitState();
    }
  }

  async function startOscar(opts = {}) {
    if (oscarRunning) return { ok: false, error: 'أتمتة أوسكار TV تعمل بالفعل' };
    const ap = ensureAutopilotDb(db);
    const s = getSettings() || {};

    let rawCat = String(opts.category !== undefined ? opts.category : (ap.oscar.category || 'oscar-all')).trim().toLowerCase();
    if (!rawCat || rawCat === 'all') rawCat = 'oscar-all';
    else if (!rawCat.startsWith('oscar-')) rawCat = `oscar-${rawCat}`;

    ap.oscar = {
      ...ap.oscar,
      running: true,
      category: rawCat,
      limit: opts.limit !== undefined ? Math.max(0, Number(opts.limit) || 0) : ap.oscar.limit,
      skipProcessed: opts.skipProcessed !== undefined ? !!opts.skipProcessed : ap.oscar.skipProcessed,
      deleteLocalAfterVerify: opts.deleteLocalAfterVerify !== undefined
        ? !!opts.deleteLocalAfterVerify
        : ap.oscar.deleteLocalAfterVerify,
      skipCam: opts.skipCam !== undefined ? !!opts.skipCam : (ap.oscar.skipCam !== false),
      quality: opts.quality || ap.oscar.quality || 'best',
      format: opts.format || ap.oscar.format || 'auto',
      subMode: 'none',
      concurrency: Math.max(1, Math.min(32, Number(opts.concurrency || ap.oscar.concurrency || 6) || 6)),
    };
    applyDailyLimitOpts(opts);
    await db.saveNow();

    oscarRunning = true;
    oscarPaused = false;
    oscarStopFlag = false;
    oscarAbort = new AbortController();
    if (ap.oscar.deleteLocalAfterVerify !== false) {
      cleanupDisk({ force: false }).catch(() => {});
    }
    oscarOverall.totalWorks = 0;
    oscarOverall.doneWorks = 0;
    oscarOverall.skippedWorks = 0;
    oscarOverall.failedWorks = 0;
    oscarOverall.currentWorkIndex = 0;
    oscarOverall.percent = 0;
    oscarCurrentWork = {
      url: '',
      title: 'جاري سحب أفلام ومسلسلات Oscar TV...',
      seriesSlug: '',
      source: 'oscar',
      stage: 'crawl',
      stageLabel: '1. سحب روابط Oscar TV (cj.ffzyapi.com)...',
      stageIndex: 1,
      episodeIndex: 0,
      episodeTotal: 0,
      progress: { percent: 0, speed: 0, eta: 0, bytes: 0, totalBytes: 0 },
      seriesUrl: '',
      error: null,
    };
    emitState();

    (async () => {
      try {
        pushLog(`[أوسكار] ★ بدء سحب Oscar TV (تصنيف: ${ap.oscar.category} | الحد: ${ap.oscar.limit || 'أحدث 50 صفحة'})...`, 'info', 'oscar');
        const crawlRes = await crawlOscarCatalog({
          category: ap.oscar.category,
          limit: ap.oscar.limit,
          skipCam: ap.oscar.skipCam !== false,
          signal: oscarAbort.signal,
          onProgress: (p) => {
            if (oscarCurrentWork) {
              oscarCurrentWork.stageLabel = `1. سحب روابط Oscar TV (${p.fetchedCount} عمل — صفحة ${p.page}/${p.pageCount})...`;
              emitProgress();
            }
          },
        });
        if (oscarStopFlag) {
          oscarRunning = false;
          oscarCurrentWork = null;
          emitState();
          return;
        }
        const items = Array.isArray(crawlRes.items) ? crawlRes.items : [];
        let skipped = 0;
        let skippedCooldown = 0;
        let queued = 0;
        for (const it of items) {
          const norm = normalizeUrl(it.url);
          if (!norm) continue;
          if (isInFailureCooldown(ap, norm)) {
            skipped++;
            skippedCooldown++;
            continue;
          }
          if (ap.oscar.skipProcessed && ap.processedUrls[norm]) {
            skipped++;
            ap.stats.worksSkipped = (ap.stats.worksSkipped || 0) + 1;
            continue;
          }
          if (inFlightUrls.has(norm) || archiveQueuedSet.has(norm) || arabseedQueuedSet.has(norm) || watcherQueuedSet.has(norm)) {
            skipped++;
            continue;
          }
          if (!oscarQueuedSet.has(norm)) {
            oscarQueuedSet.add(norm);
            oscarQueue.push({ url: norm, title: it.title || norm, opts: { ...ap.oscar, bucket: it.bucket || '' } });
            queued++;
          }
        }
        oscarOverall.totalWorks = skipped + queued;
        oscarOverall.skippedWorks = skipped;
        calcPercent(oscarOverall);
        pushLog(`[أوسكار] ★ تم تجهيز طابور Oscar TV: ${queued} عمل | ${skipped} متخطّى (${skippedCooldown} تهدئة).`, 'info', 'oscar');
        emitState();

        if (queued === 0) {
          oscarRunning = false;
          ap.oscar.running = false;
          await db.saveNow();
          oscarCurrentWork = null;
          emitState();
          return;
        }
        await drainOscarQueue();
      } catch (e) {
        oscarRunning = false;
        oscarCurrentWork = null;
        if (!oscarStopFlag) pushLog(`[أوسكار] ✖ خطأ في سحب Oscar TV: ${e.message || e}`, 'err', 'oscar');
        emitState();
      } finally {
        oscarAbort = null;
      }
    })();

    return { ok: true, started: true };
  }

  function pauseOscar() {
    if (!oscarRunning && !oscarWorkerActive) {
      return { ok: false, error: 'أتمتة أوسكار TV لا تعمل حالياً' };
    }
    oscarPaused = true;
    pushLog('[أوسكار] ⏸ تم إيقاف أتمتة أوسكار TV مؤقتاً (باقي العمال يواصلون عملهم).', 'warn', 'oscar');
    emitState();
    return { ok: true, paused: true };
  }

  function resumeOscar() {
    if (!oscarRunning && !oscarWorkerActive) {
      return { ok: false, error: 'أتمتة أوسكار TV لا تعمل حالياً' };
    }
    oscarPaused = false;
    releaseOscarPauseWaiters();
    pushLog('[أوسكار] ▶ تم استكمال أتمتة أوسكار TV.', 'info', 'oscar');
    emitState();
    return { ok: true, paused: false };
  }

  function stopOscar() {
    oscarStopFlag = true;
    oscarPaused = false;
    oscarRunning = false;
    const ap = ensureAutopilotDb(db);
    ap.oscar.running = false;
    db.save();
    releaseOscarPauseWaiters();
    releaseQuotaWaiters();
    if (oscarAbort) { try { oscarAbort.abort(); } catch {} }
    if (oscarActiveController) { try { oscarActiveController.abort(); } catch {} }
    oscarQueue.length = 0;
    oscarQueuedSet.clear();
    oscarCurrentWork = null;
    pushLog('[أوسكار] ⏹ تم إيقاف أتمتة أوسكار TV فقط.', 'warn', 'oscar');
    emitState();
    return { ok: true, stopped: true };
  }

  async function checkWatcherNow(opts = {}) {
    if (watcherChecking) return { ok: false, busy: true, error: 'الفحص جارٍ بالفعل' };
    watcherChecking = true;
    const ap = ensureAutopilotDb(db);
    const s = getSettings() || {};
    if (opts && typeof opts === 'object') {
      if (opts.monitorDeepDrama !== undefined) ap.watcher.monitorDeepDrama = !!opts.monitorDeepDrama;
      if (opts.monitorArabSeed !== undefined) ap.watcher.monitorArabSeed = !!opts.monitorArabSeed;
      if (opts.monitorOscar !== undefined) ap.watcher.monitorOscar = !!opts.monitorOscar;
      if (opts.skipCam !== undefined) ap.watcher.skipCam = !!opts.skipCam;
      if (opts.filterKeywords !== undefined) ap.watcher.filterKeywords = normalizeKeywordList(opts.filterKeywords);
      if (opts.excludeKeywords !== undefined) ap.watcher.excludeKeywords = normalizeKeywordList(opts.excludeKeywords);
      if (opts.deleteLocalAfterVerify !== undefined) ap.watcher.deleteLocalAfterVerify = !!opts.deleteLocalAfterVerify;
      if (opts.concurrency !== undefined) ap.watcher.concurrency = Math.max(1, Math.min(32, Number(opts.concurrency) || 16));
      if (opts.intervalMinutes !== undefined) ap.watcher.intervalMinutes = Math.max(1, Math.min(180, Number(opts.intervalMinutes) || 10));
    }
    emitState();
    try {
      const useDD = ap.watcher.monitorDeepDrama !== false;
      const useAsd = ap.watcher.monitorArabSeed !== false;
      const useOsc = ap.watcher.monitorOscar !== false;
      if (!useDD && !useAsd && !useOsc) {
        ap.watcher.lastChecked = Date.now();
        ap.watcher.lastError = 'لا يوجد مصدر مفعّل للمراقبة';
        if (ap.watcher.enabled) {
          const mins = Math.max(1, Math.min(180, Number(ap.watcher.intervalMinutes) || 10));
          watcherNextCheckAt = Date.now() + mins * 60 * 1000;
        }
        await db.saveNow();
        pushLog(`[مراقبة] ⚠ ${ap.watcher.lastError}`, 'warn', 'watcher');
        emitState();
        return { ok: false, error: ap.watcher.lastError };
      }

      const domain = (s.customDomains && s.customDomains[0]) || DEFAULT_DOMAINS[0];
      const skipCam = ap.watcher.skipCam !== false;
      const tasks = [];
      if (useDD) {
        tasks.push({
          key: 'deepdrama',
          label: 'ديب دراما',
          promise: fetchSiteLatestReleases({ domain, limit: 25 }),
        });
      }
      if (useAsd) {
        tasks.push({
          key: 'arabseed',
          label: 'عرب سيد',
          promise: fetchArabSeedLatestSmart({ limit: 25 }),
        });
      }
      if (useOsc) {
        tasks.push({
          key: 'oscar',
          label: 'أوسكار',
          promise: fetchOscarLatestReleases({ limit: 25, skipCam }),
        });
      }

      const settled = await Promise.allSettled(tasks.map((t) => t.promise));
      let ddItems = [];
      let asdItems = [];
      let oscItems = [];
      const errors = [];
      let successCount = 0;

      for (let i = 0; i < tasks.length; i++) {
        const t = tasks[i];
        const r = settled[i];
        if (r.status === 'fulfilled' && r.value) {
          successCount++;
          const list = Array.isArray(r.value.items)
            ? r.value.items.map((it) => ({ ...it, _source: t.key }))
            : [];
          if (t.key === 'deepdrama') ddItems = list;
          else if (t.key === 'arabseed') asdItems = list;
          else if (t.key === 'oscar') oscItems = list;
        } else {
          const msg = (r.reason && (r.reason.message || String(r.reason))) || 'فشل الجلب';
          errors.push(`${t.label}: ${msg}`);
        }
      }

      if (successCount === 0) {
        throw new Error(errors.join(' | ') || 'فشل فحص جميع المصادر');
      }
      if (errors.length > 0) {
        pushLog(`[مراقبة] ⚠ تعذّر فحص بعض المصادر (${errors.join(' | ')}) — متابعة المصادر الناجحة.`, 'warn', 'watcher');
      }

      const ddOrdered = prioritizeWorkItems(ddItems);
      // Round-robin interleave across enabled sources so no single site starves the others
      const buckets = [ddOrdered, asdItems, oscItems].filter((arr) => arr.length > 0);
      const fetched = [];
      const maxLen = buckets.reduce((m, b) => Math.max(m, b.length), 0);
      for (let i = 0; i < maxLen; i++) {
        for (const b of buckets) {
          if (i < b.length) fetched.push(b[i]);
        }
      }

      const liveCatalog = await refreshAflamLiveIndex(false).catch(() => null);
      ap.watcher.lastChecked = Date.now();
      ap.watcher.lastError = errors.length > 0 ? errors.join(' | ') : null;
      if (ap.watcher.enabled) {
        const mins = Math.max(1, Math.min(180, Number(ap.watcher.intervalMinutes) || 10));
        watcherNextCheckAt = Date.now() + mins * 60 * 1000;
      }

      let added = 0;
      const addedBySource = { deepdrama: 0, arabseed: 0, oscar: 0 };
      for (const it of fetched) {
        const norm = normalizeUrl(it.url);
        if (!norm) continue;
        if (ap.processedUrls[norm] || inFlightUrls.has(norm) || watcherQueuedSet.has(norm)) continue;
        if (isInFailureCooldown(ap, norm)) continue;
        if (isAlreadyLiveInCatalog(liveCatalog, it)) continue;
        if (!matchesKeywords(it, ap.watcher.filterKeywords, ap.watcher.excludeKeywords)) continue;

        // Priority handoff: if sitting unstarted in archive, arabseed, or oscar queue, pull it into watcher queue to run immediately
        if (archiveQueuedSet.has(norm)) {
          archiveQueuedSet.delete(norm);
          const idx = archiveQueue.findIndex((w) => normalizeUrl(w.url) === norm);
          if (idx >= 0) {
            archiveQueue.splice(idx, 1);
            archiveOverall.totalWorks = Math.max(0, archiveOverall.totalWorks - 1);
          }
        }
        if (arabseedQueuedSet.has(norm)) {
          arabseedQueuedSet.delete(norm);
          const idx = arabseedQueue.findIndex((w) => normalizeUrl(w.url) === norm);
          if (idx >= 0) {
            arabseedQueue.splice(idx, 1);
            arabseedOverall.totalWorks = Math.max(0, arabseedOverall.totalWorks - 1);
          }
        }
        if (oscarQueuedSet.has(norm)) {
          oscarQueuedSet.delete(norm);
          const idx = oscarQueue.findIndex((w) => normalizeUrl(w.url) === norm);
          if (idx >= 0) {
            oscarQueue.splice(idx, 1);
            oscarOverall.totalWorks = Math.max(0, oscarOverall.totalWorks - 1);
          }
        }

        watcherQueuedSet.add(norm);
        watcherQueue.push({
          url: norm,
          title: it.title || norm,
          opts: {
            ...ap.watcher,
            bucket: it.bucket || '',
            skipCam,
            subMode: isOscarUrl(norm) ? 'none' : (ap.watcher.subMode || 'soft'),
          },
        });
        watcherOverall.totalWorks++;
        watcherOverall.detectedCount++;
        added++;
        if (it._source && addedBySource[it._source] !== undefined) {
          addedBySource[it._source]++;
        }
      }
      await db.saveNow();

      const checkedParts = [];
      const addedParts = [];
      if (useDD) { checkedParts.push(`ديب دراما: ${ddItems.length}`); addedParts.push(`ديب دراما: ${addedBySource.deepdrama}`); }
      if (useAsd) { checkedParts.push(`عرب سيد: ${asdItems.length}`); addedParts.push(`عرب سيد: ${addedBySource.arabseed}`); }
      if (useOsc) { checkedParts.push(`أوسكار: ${oscItems.length}`); addedParts.push(`أوسكار: ${addedBySource.oscar}`); }

      if (added > 0) {
        pushLog(`[مراقبة] 🆕 اكتشف ${added} جديد (${addedParts.join(' | ')}) — فُحص: ${checkedParts.join(' | ')} — جاري المعالجة فوراً بالتوازي مع الأتمتة!`, 'info', 'watcher');
        drainWatcherQueue();
      } else {
        pushLog(`[مراقبة] 👁 فحص (${checkedParts.join(' | ')}): لا توجد أعمال جديدة غير منشورة.`, 'info', 'watcher');
      }
      emitState();
      return {
        ok: true,
        added,
        totalChecked: fetched.length,
        bySource: {
          checked: { deepdrama: ddItems.length, arabseed: asdItems.length, oscar: oscItems.length },
          added: addedBySource,
        },
        partialErrors: errors,
      };
    } catch (e) {
      ap.watcher.lastChecked = Date.now();
      ap.watcher.lastError = e.message || String(e);
      if (ap.watcher.enabled) {
        const mins = Math.max(1, Math.min(180, Number(ap.watcher.intervalMinutes) || 10));
        watcherNextCheckAt = Date.now() + mins * 60 * 1000;
      }
      await db.saveNow();
      pushLog(`[مراقبة] ⚠ خطأ في المراقب الدائم: ${ap.watcher.lastError}`, 'warn', 'watcher');
      emitState();
      return { ok: false, error: ap.watcher.lastError };
    } finally {
      watcherChecking = false;
      emitState();
    }
  }

  function scheduleWatcherTimer() {
    if (watcherTimer) {
      clearInterval(watcherTimer);
      watcherTimer = null;
    }
    const ap = ensureAutopilotDb(db);
    if (!ap.watcher.enabled) {
      watcherNextCheckAt = 0;
      return;
    }
    const mins = Math.max(1, Math.min(180, Number(ap.watcher.intervalMinutes) || 10));
    watcherNextCheckAt = Date.now() + mins * 60 * 1000;
    watcherTimer = setInterval(() => {
      watcherNextCheckAt = Date.now() + mins * 60 * 1000;
      checkWatcherNow().catch(() => {});
    }, mins * 60 * 1000);
    if (watcherTimer.unref) watcherTimer.unref();
  }

  async function startWatcher(opts = {}) {
    const ap = ensureAutopilotDb(db);
    const s = getSettings() || {};
    ap.watcher = {
      ...ap.watcher,
      enabled: true,
      intervalMinutes: Math.max(1, Math.min(180, Number(opts.intervalMinutes ?? ap.watcher.intervalMinutes) || 10)),
      filterKeywords: opts.filterKeywords !== undefined ? normalizeKeywordList(opts.filterKeywords) : ap.watcher.filterKeywords,
      excludeKeywords: opts.excludeKeywords !== undefined ? normalizeKeywordList(opts.excludeKeywords) : ap.watcher.excludeKeywords,
      deleteLocalAfterVerify: opts.deleteLocalAfterVerify !== undefined
        ? !!opts.deleteLocalAfterVerify
        : ap.watcher.deleteLocalAfterVerify,
      quality: opts.quality || ap.watcher.quality || 'best',
      format: opts.format || ap.watcher.format || 'auto',
      subMode: opts.subMode || ap.watcher.subMode || 'soft',
      concurrency: Math.max(1, Math.min(32, Number(opts.concurrency || ap.watcher.concurrency || s.concurrency) || 16)),
      monitorDeepDrama: opts.monitorDeepDrama !== undefined ? !!opts.monitorDeepDrama : (ap.watcher.monitorDeepDrama !== false),
      monitorArabSeed: opts.monitorArabSeed !== undefined ? !!opts.monitorArabSeed : (ap.watcher.monitorArabSeed !== false),
      monitorOscar: opts.monitorOscar !== undefined ? !!opts.monitorOscar : (ap.watcher.monitorOscar !== false),
      skipCam: opts.skipCam !== undefined ? !!opts.skipCam : (ap.watcher.skipCam !== false),
    };
    applyDailyLimitOpts(opts);
    await db.saveNow();
    watcherStopFlag = false;
    if (ap.watcher.deleteLocalAfterVerify !== false) {
      cleanupDisk({ force: false }).catch(() => {});
    }
    scheduleWatcherTimer();
    const activeLabels = [];
    if (ap.watcher.monitorDeepDrama !== false) activeLabels.push('ديب دراما');
    if (ap.watcher.monitorArabSeed !== false) activeLabels.push('عرب سيد');
    if (ap.watcher.monitorOscar !== false) activeLabels.push('أوسكار TV');
    pushLog(`[مراقبة] ♾️ تم تشغيل المراقبة الحية 24/7 كل ${ap.watcher.intervalMinutes} دقيقة [${activeLabels.join(' + ') || 'بدون مصادر'}] (بالتوازي مع الأتمتة).`, 'info', 'watcher');
    emitState();
    if (opts.checkImmediately !== false) {
      checkWatcherNow().catch(() => {});
    }
    return { ok: true, enabled: true, watcherNextCheckAt };
  }

  async function stopWatcher() {
    const ap = ensureAutopilotDb(db);
    ap.watcher.enabled = false;
    watcherStopFlag = true;
    await db.saveNow();
    if (watcherTimer) {
      clearInterval(watcherTimer);
      watcherTimer = null;
    }
    watcherNextCheckAt = 0;
    releaseQuotaWaiters();
    if (watcherActiveController) { try { watcherActiveController.abort(); } catch {} }
    watcherQueue.length = 0;
    watcherQueuedSet.clear();
    watcherCurrentWork = null;
    pushLog('[مراقبة] ⏹ تم إيقاف المراقبة الحية فقط.', 'warn', 'watcher');
    emitState();
    return { ok: true, enabled: false };
  }

  async function startBoth(archiveOpts = {}, watcherOpts = {}) {
    pushLog('🚀 تشغيل الأتمتة الشاملة والمراقبة الحية 24/7 معاً بالتوازي...', 'info', 'system');
    maybeAutoSync();
    const watcher = await startWatcher(watcherOpts);
    const archive = await startArchive(archiveOpts);
    emitState();
    return { ok: true, watcher, archive, parallelActive: true };
  }

  async function stopAll() {
    const archive = stopArchive();
    const arabseed = stopArabseed();
    const oscar = stopOscar();
    const watcher = await stopWatcher();
    pushLog('⏹ تم إيقاف الأتمتة وعرب سيد وأوسكار والمراقبة معاً.', 'warn', 'system');
    emitState();
    return { ok: true, archive, arabseed, oscar, watcher };
  }

  async function saveConfig(body = {}) {
    const ap = ensureAutopilotDb(db);
    if (body.archive && typeof body.archive === 'object') {
      const next = { ...ap.archive, ...body.archive };
      if (body.archive.concurrency !== undefined) {
        const conc = Math.max(1, Math.min(32, Number(body.archive.concurrency) || 16));
        next.concurrency = conc;
        for (const item of archiveQueue) {
          if (item && item.opts && typeof item.opts === 'object') item.opts.concurrency = conc;
        }
        pushLog(`[أتمتة] ⚙ تم حفظ اتصالات التنزيل: ${conc} (يُطبّق فوراً).`, 'info', 'archive');
      }
      ap.archive = next;
    }
    if (body.arabseed && typeof body.arabseed === 'object') {
      const next = { ...ap.arabseed, ...body.arabseed };
      if (body.arabseed.concurrency !== undefined) {
        const conc = Math.max(1, Math.min(32, Number(body.arabseed.concurrency) || 16));
        next.concurrency = conc;
        for (const item of arabseedQueue) {
          if (item && item.opts && typeof item.opts === 'object') item.opts.concurrency = conc;
        }
        pushLog(`[عرب سيد] ⚙ تم حفظ اتصالات التنزيل: ${conc} (يُطبّق فوراً).`, 'info', 'arabseed');
      }
      ap.arabseed = next;
    }
    if (body.oscar && typeof body.oscar === 'object') {
      const next = { ...ap.oscar, ...body.oscar };
      if (body.oscar.concurrency !== undefined) {
        const conc = Math.max(1, Math.min(32, Number(body.oscar.concurrency) || 16));
        next.concurrency = conc;
        for (const item of oscarQueue) {
          if (item && item.opts && typeof item.opts === 'object') item.opts.concurrency = conc;
        }
        pushLog(`[أوسكار] ⚙ تم حفظ اتصالات التنزيل: ${conc} (يُطبّق فوراً).`, 'info', 'oscar');
      }
      ap.oscar = next;
    }
    if (body.watcher && typeof body.watcher === 'object') {
      const next = { ...ap.watcher, ...body.watcher };
      if (body.watcher.monitorDeepDrama !== undefined) next.monitorDeepDrama = !!body.watcher.monitorDeepDrama;
      if (body.watcher.monitorArabSeed !== undefined) next.monitorArabSeed = !!body.watcher.monitorArabSeed;
      if (body.watcher.monitorOscar !== undefined) next.monitorOscar = !!body.watcher.monitorOscar;
      if (body.watcher.skipCam !== undefined) next.skipCam = !!body.watcher.skipCam;
      if (body.watcher.filterKeywords !== undefined) next.filterKeywords = normalizeKeywordList(body.watcher.filterKeywords);
      if (body.watcher.excludeKeywords !== undefined) next.excludeKeywords = normalizeKeywordList(body.watcher.excludeKeywords);
      if (body.watcher.concurrency !== undefined) {
        const conc = Math.max(1, Math.min(32, Number(body.watcher.concurrency) || 16));
        next.concurrency = conc;
        for (const item of watcherQueue) {
          if (item && item.opts && typeof item.opts === 'object') item.opts.concurrency = conc;
        }
        pushLog(`[مراقبة] ⚙ تم حفظ اتصالات التنزيل: ${conc} (يُطبّق فوراً).`, 'info', 'watcher');
      }
      ap.watcher = next;
      if (ap.watcher.enabled) scheduleWatcherTimer();
    }
    applyDailyLimitOpts(body);
    await db.saveNow();
    emitState();
    return {
      ok: true,
      config: { archive: ap.archive, watcher: ap.watcher, arabseed: ap.arabseed, oscar: ap.oscar },
      daily: getDailyStatus(),
    };
  }

  function enqueueVidaraMirror(job) {
    if (!job || typeof job !== 'object') return false;
    const ap = ensureAutopilotDb(db);
    if (!Array.isArray(ap.vidaraMirrorQueue)) ap.vidaraMirrorQueue = [];
    const jKey = String(job.key || '').trim();
    const vCode = String(job.voeFilecode || '').trim();
    const exists = ap.vidaraMirrorQueue.some(
      (x) => (jKey && x.key === jKey) || (vCode && x.voeFilecode === vCode),
    );
    if (exists) return false;
    if (ap.vidaraMirrorQueue.length >= 5000) ap.vidaraMirrorQueue.shift();
    ap.vidaraMirrorQueue.push(job);
    db.save();
    emitState();
    return true;
  }

  async function drainVidaraMirrorQueue() {
    if (vidaraMirrorActive) return { ok: true, busy: true };
    const ap = ensureAutopilotDb(db);
    if (!Array.isArray(ap.vidaraMirrorQueue) || ap.vidaraMirrorQueue.length === 0) {
      return { ok: true, processed: 0, queued: 0 };
    }
    const initS = getSettings() || {};
    if (!String(initS.vidaraApiKey || '').trim()) return { ok: false, error: 'Vidara API Key غير مضبوط' };
    if (getDailyStatus().vidaraLimitReached) {
      return { ok: true, deferred: true, queued: ap.vidaraMirrorQueue.length };
    }

    vidaraMirrorActive = true;
    mirrorStopFlag = false;
    mirrorAbort = new AbortController();
    const signal = mirrorAbort.signal;
    let processed = 0;
    emitState();

    try {
      while (ap.vidaraMirrorQueue.length > 0 && !mirrorStopFlag && !signal.aborted) {
        const curS = getSettings() || {};
        const vidKey = String(curS.vidaraApiKey || '').trim();
        if (!vidKey) break;
        if (getDailyStatus().vidaraLimitReached) {
          pushLog(`[نسخ Vidara] ⏸ وصل Vidara للحد اليومي — يتبقى ${ap.vidaraMirrorQueue.length} فيديو في طابور النسخ لـ 00:00 UTC.`, 'warn', 'system');
          break;
        }

        const job = pickNextVidaraMirrorJob(ap.vidaraMirrorQueue);
        await db.saveNow();
        emitState();

        let vidRes = null;
        let tmpDir = '';
        let hit429 = false;
        const vidTitle = job.epNum > 1 || job.epFolder
          ? `${job.seriesTitle || job.slug} - ${job.epFolder || `الحلقة ${String(job.epNum || 1).padStart(2, '0')}`}`
          : (job.seriesTitle || job.slug);

        try {
          // Step A: Try zero-bandwidth remote URL upload via Vidara /upload/url (supports VOE HLS fallbackDirectUrl)
          if (job.voeEmbedUrl) {
            try {
              const voeSrc = await resolveVoe(job.voeEmbedUrl, signal);
              const remoteMp4 = (voeSrc && (voeSrc.directUrl || voeSrc.fallbackDirectUrl)) || '';
              if (remoteMp4) {
                vidRes = await remoteUploadUrlToVidara({
                  apiKey: vidKey,
                  apiBase: curS.vidaraApiBase || undefined,
                  remoteUrl: remoteMp4,
                  title: vidTitle,
                  folderId: curS.vidaraFolderId || '',
                  folderName: job.seriesTitle || job.slug,
                  signal,
                  onLog: (ln) => pushLog(`[نسخ Vidara] ${ln}`, 'info', 'system'),
                });
              }
            } catch (remErr) {
              if (signal.aborted) throw new Error('تم الإلغاء');
              if (parseVidara429Info(remErr.message || remErr).isLimit) throw remErr;
              // Fall through to temp download + direct upload
            }
          }

          // Step B: Fallback — download temporarily to os.tmpdir() & direct upload to Vidara
          if (!vidRes) {
            tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'dd-mirror-'));
            const tryUrls = [job.voeEmbedUrl, job.sourceUrl].filter(Boolean);
            let dlRes = null;
            for (const u of tryUrls) {
              try {
                const pi = await getPageInfo(u, signal, { customDomains: curS.customDomains });
                const cands = orderCandidates(pi.candidates, 'auto', true).filter((c) => c.kind !== 'ddeps');
                if (!cands.length) continue;
                dlRes = await runDownload({
                  pageInfo: pi,
                  candidate: cands[0],
                  outDir: tmpDir,
                  name: sanitizeName(job.epFolder || job.seriesTitle || 'mirror'),
                  epNum: job.epNum || 1,
                  format: 'auto',
                  quality: 'best',
                  subMode: 'none',
                  concurrency: 8,
                  signal,
                });
                if (dlRes && Array.isArray(dlRes.files) && dlRes.files.some((f) => /\.(mp4|ts|mkv|webm)$/i.test(f))) {
                  break;
                }
              } catch (dlErr) {
                if (signal.aborted) throw new Error('تم الإلغاء');
                dlRes = null;
              }
            }
            const mainFile = dlRes && (dlRes.files || []).find((f) => /\.(mp4|ts|mkv|webm)$/i.test(f));
            if (!mainFile || !fs.existsSync(mainFile)) {
              throw new Error('تعذّر تحميل النسخة المؤقتة من VOE أو المصدر الأصلي');
            }
            vidRes = await uploadFileToVidara({
              apiKey: vidKey,
              apiBase: curS.vidaraApiBase || undefined,
              filePath: mainFile,
              title: vidTitle,
              folderId: curS.vidaraFolderId || '',
              folderName: job.seriesTitle || job.slug,
              signal,
              onLog: (ln) => pushLog(`[نسخ Vidara] ${ln}`, 'info', 'system'),
            });
          }

          await onRecordVidara({ ...vidRes, provider: 'vidara', mirroredFromVoe: job.voeFilecode || '' });
          ap.stats.episodesUploaded = (ap.stats.episodesUploaded || 0) + 1;
          const qMir = ensureDailyQuota(db);
          qMir.usage.uploads++;
          qMir.usage.vidaraCooldownUntil = 0;
          qMir.usage.lastLimitReason = '';

          // Update aflam.fun episode with BOTH servers (Vidara priority 1 + VOE priority 2)
          if (curS.aflamIngestKey && job.slug) {
            await publishToAflam({
              siteUrl: curS.aflamSiteUrl || 'https://aflam.fun',
              ingestKey: curS.aflamIngestKey,
              status: job.status || curS.aflamStatus || 'published',
              updateSeriesMetadata: false,
              signal,
              onLog: (ln) => pushLog(`[نسخ Vidara] ${ln}`, 'info', 'system'),
              series: {
                slug: job.slug,
                title_ar: job.seriesTitle || job.slug,
                title_en: job.titleEn || '',
                synopsis_ar: job.synopsisAr || '',
                synopsis_en: job.synopsisEn || '',
                poster_url: job.poster || '',
                category: job.category || 'مسلسل',
                tags: Array.isArray(job.tags) ? job.tags : [],
                audio_type: job.audio_type || 'subbed',
              },
              episode: {
                episode_number: Number(job.epNum) || 1,
                title_ar: job.epTitleAr || `الحلقة ${String(job.epNum || 1).padStart(2, '0')}`,
                duration_sec: Math.max(1, Number(job.durationSec) || 180),
                hls_url: vidRes.embedUrl,
                subtitle_ar_url: job.subtitleArUrl || '',
                subtitle_en_url: job.subtitleEnUrl || '',
                servers: [
                  { name: 'Vidara', provider: 'vidara', type: 'embed', url: vidRes.embedUrl, priority: 1 },
                  ...(job.voeEmbedUrl
                    ? [{ name: 'VOE', provider: 'voe', type: 'embed', url: job.voeEmbedUrl, priority: 2 }]
                    : []),
                ],
              },
            });
          }

          await db.saveNow();
          processed++;
          pushLog(`[نسخ Vidara] ✅ تم نسخ "${vidTitle}" إلى Vidara وتحديث aflam.fun بسيرفرين (Vidara + VOE)!`, 'info', 'system');
          emitState();
        } catch (err) {
          if (signal.aborted || mirrorStopFlag) {
            ap.vidaraMirrorQueue.unshift(job);
            await db.saveNow();
            break;
          }
          const eMsg = String((err && err.message) || err || '');
          const p429 = parseVidara429Info(eMsg);
          if (p429.isLimit) {
            hit429 = true;
            const q429 = ensureDailyQuota(db);
            q429.usage.vidaraCooldownUntil = getNextUtcMidnightMs() + 10_000;
            const detectedUsed = p429.used ?? p429.cap ?? (q429.limits.maxUploadsPerDay > 0 ? q429.limits.maxUploadsPerDay : 400);
            q429.usage.uploads = Math.max(q429.usage.uploads, detectedUsed);
            q429.usage.lastLimitReason = eMsg.slice(0, 220);
            ap.vidaraMirrorQueue.unshift(job);
            await db.saveNow();
            emitState();
            pushLog(`[نسخ Vidara] ⏸ Vidara وصل للحد اليومي (${detectedUsed}/day) — أُعيد "${vidTitle}" لبداية طابور النسخ (سيُستكمل عند 00:00 UTC).`, 'warn', 'system');
            break;
          }
          job.retries = (Number(job.retries) || 0) + 1;
          if (job.retries < 3) {
            ap.vidaraMirrorQueue.push(job);
            pushLog(`[نسخ Vidara] ⚠ تعذّر نسخ "${vidTitle}" (${job.retries}/3): ${eMsg.slice(0, 120)}`, 'warn', 'system');
          } else {
            pushLog(`[نسخ Vidara] ✖ تخطّي دائم لنسخ "${vidTitle}" بعد 3 محاولات: ${eMsg.slice(0, 120)}`, 'err', 'system');
          }
          await db.saveNow();
        } finally {
          if (tmpDir) {
            await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
          }
        }
        if (hit429) break;
      }
      return { ok: true, processed, queued: ap.vidaraMirrorQueue.length };
    } finally {
      vidaraMirrorActive = false;
      mirrorAbort = null;
      emitState();
    }
  }

  function runVidaraMirrorNow() {
    drainVidaraMirrorQueue().catch(() => {});
    const ap = ensureAutopilotDb(db);
    return { ok: true, queued: Array.isArray(ap.vidaraMirrorQueue) ? ap.vidaraMirrorQueue.length : 0 };
  }

  function enqueueVoeMirror(job) {
    if (!job || typeof job !== 'object') return false;
    const ap = ensureAutopilotDb(db);
    if (!Array.isArray(ap.voeMirrorQueue)) ap.voeMirrorQueue = [];
    const jKey = String(job.key || '').trim();
    const vCode = String(job.vidaraFilecode || '').trim();
    const exists = ap.voeMirrorQueue.some(
      (x) => (jKey && x.key === jKey) || (vCode && x.vidaraFilecode === vCode),
    );
    if (exists) return false;
    if (ap.voeMirrorQueue.length >= 5000) ap.voeMirrorQueue.shift();
    ap.voeMirrorQueue.push(job);
    db.save();
    emitState();
    return true;
  }

  async function drainVoeMirrorQueue() {
    if (voeMirrorActive) return { ok: true, busy: true };
    const ap = ensureAutopilotDb(db);
    if (!Array.isArray(ap.voeMirrorQueue) || ap.voeMirrorQueue.length === 0) {
      return { ok: true, processed: 0, queued: 0 };
    }
    const initS = getSettings() || {};
    if (!String(initS.voeApiKey || '').trim()) return { ok: false, error: 'VOE API Key غير مضبوط' };

    voeMirrorActive = true;
    mirrorStopFlag = false;
    voeMirrorAbort = new AbortController();
    const signal = voeMirrorAbort.signal;
    let processed = 0;
    pushLog(`[نسخ VOE] 🚀 بدء نسخ ${ap.voeMirrorQueue.length} فيديو من Vidara إلى VOE.sx في الخلفية (دون تعطيل الأتمتة)...`, 'info', 'system');
    emitState();

    try {
      while (ap.voeMirrorQueue.length > 0 && !mirrorStopFlag && !signal.aborted) {
        const curS = getSettings() || {};
        const voeKey = String(curS.voeApiKey || '').trim();
        if (!voeKey) break;

        const job = ap.voeMirrorQueue.shift();
        await db.saveNow();
        emitState();

        const freeBytes = getFreeDiskBytes(os.tmpdir());
        if (freeBytes !== null && freeBytes < 500 * 1024 * 1024) {
          ap.voeMirrorQueue.unshift(job);
          await db.saveNow();
          pushLog(`[نسخ VOE] ⚠ المساحة الحرة منخفضة (${Math.round(freeBytes / (1024 * 1024))} MB < 500 MB) — تأجيل النسخ إلى الدورة القادمة.`, 'warn', 'system');
          break;
        }

        let tmpDir = '';
        const voeTitle = job.epNum > 1 || job.epFolder
          ? `${job.seriesTitle || job.slug} - ${job.epFolder || `الحلقة ${String(job.epNum || 1).padStart(2, '0')}`}`
          : (job.seriesTitle || job.slug);

        try {
          pushLog(`[نسخ VOE] ⬇ جاري تحميل "${voeTitle}" من Vidara (${job.vidaraFilecode || ''}) لرفعه على VOE (المتبقي ${ap.voeMirrorQueue.length})...`, 'info', 'system');
          tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'dd-voemir-'));
          const tryUrls = [job.vidaraEmbedUrl, job.sourceUrl].filter(Boolean);
          let dlRes = null;
          let lastDlErr = '';
          for (const u of tryUrls) {
            try {
              const pi = await getPageInfo(u, signal, { customDomains: curS.customDomains });
              const cands = orderCandidates(pi.candidates, 'auto', true).filter((c) => c.kind !== 'ddeps');
              if (!cands.length) {
                lastDlErr = `لم يُعثر على سيرفر قابل للتنزيل في ${u}`;
                continue;
              }
              dlRes = await runDownload({
                pageInfo: pi,
                candidate: cands[0],
                outDir: tmpDir,
                name: sanitizeName(job.epFolder || job.seriesTitle || 'voemir'),
                epNum: job.epNum || 1,
                format: 'auto',
                quality: 'best',
                subMode: 'none',
                concurrency: 4,
                signal,
              });
              if (dlRes && Array.isArray(dlRes.files) && dlRes.files.some((f) => /\.(mp4|ts|mkv|webm)$/i.test(f))) {
                break;
              }
              lastDlErr = 'لم يُنتج التنزيل ملف فيديو صالح';
            } catch (dlErr) {
              if (signal.aborted) throw new Error('تم الإلغاء');
              lastDlErr = String((dlErr && dlErr.message) || dlErr || '').slice(0, 140);
              dlRes = null;
            }
          }
          const mainFile = dlRes && (dlRes.files || []).find((f) => /\.(mp4|ts|mkv|webm)$/i.test(f));
          if (!mainFile || !fs.existsSync(mainFile)) {
            throw new Error(`تعذّر تحميل النسخة المؤقتة من Vidara أو المصدر الأصلي${lastDlErr ? `: ${lastDlErr}` : ''}`);
          }

          const voeRes = await uploadFileToVoe({
            apiKey: voeKey,
            apiBase: curS.voeApiBase || undefined,
            filePath: mainFile,
            title: voeTitle,
            folderId: curS.voeFolderId || '',
            signal,
            onLog: (ln) => pushLog(`[نسخ VOE] ${ln}`, 'info', 'system'),
          });

          await onRecordVidara({ ...voeRes, provider: 'voe', mirroredFromVidara: job.vidaraFilecode || '' });
          ap.stats.episodesUploaded = (ap.stats.episodesUploaded || 0) + 1;
          const qMir = ensureDailyQuota(db);
          qMir.usage.voeUploads = (qMir.usage.voeUploads || 0) + 1;

          // Update aflam.fun episode with BOTH servers (Vidara priority 1 + VOE priority 2)
          if (curS.aflamIngestKey && job.slug) {
            const primaryUrl = job.vidaraEmbedUrl || voeRes.embedUrl;
            const servers = [];
            if (job.vidaraEmbedUrl) {
              servers.push({ name: 'Vidara', provider: 'vidara', type: 'embed', url: job.vidaraEmbedUrl, priority: 1 });
              servers.push({ name: 'VOE', provider: 'voe', type: 'embed', url: voeRes.embedUrl, priority: 2 });
            } else {
              servers.push({ name: 'VOE', provider: 'voe', type: 'embed', url: voeRes.embedUrl, priority: 1 });
            }
            await publishToAflam({
              siteUrl: curS.aflamSiteUrl || 'https://aflam.fun',
              ingestKey: curS.aflamIngestKey,
              status: job.status || curS.aflamStatus || 'published',
              updateSeriesMetadata: false,
              signal,
              onLog: (ln) => pushLog(`[نسخ VOE] ${ln}`, 'info', 'system'),
              series: {
                slug: job.slug,
                title_ar: job.seriesTitle || job.slug,
                title_en: job.titleEn || '',
                synopsis_ar: job.synopsisAr || '',
                synopsis_en: job.synopsisEn || '',
                poster_url: job.poster || '',
                category: job.category || 'مسلسل',
                tags: Array.isArray(job.tags) ? job.tags : [],
                audio_type: job.audio_type || 'subbed',
              },
              episode: {
                episode_number: Number(job.epNum) || 1,
                title_ar: job.epTitleAr || `الحلقة ${String(job.epNum || 1).padStart(2, '0')}`,
                duration_sec: Math.max(1, Number(job.durationSec) || 180),
                hls_url: primaryUrl,
                subtitle_ar_url: job.subtitleArUrl || '',
                subtitle_en_url: job.subtitleEnUrl || '',
                servers,
              },
            });
          }

          await db.saveNow();
          processed++;
          pushLog(`[نسخ VOE] ✅ تم نسخ "${voeTitle}" إلى VOE وتحديث aflam.fun بسيرفرين (Vidara + VOE)!`, 'info', 'system');
          emitState();
          await sleepAbortable(400, signal, { isStopped: () => mirrorStopFlag || signal.aborted });
        } catch (err) {
          if (signal.aborted || mirrorStopFlag) {
            ap.voeMirrorQueue.unshift(job);
            await db.saveNow();
            break;
          }
          const eMsg = String((err && err.message) || err || '');
          job.retries = (Number(job.retries) || 0) + 1;
          if (job.retries < 3) {
            ap.voeMirrorQueue.push(job);
            pushLog(`[نسخ VOE] ⚠ تعذّر نسخ "${voeTitle}" (${job.retries}/3): ${eMsg.slice(0, 120)}`, 'warn', 'system');
            if (/429|rate\s*limit|too many/i.test(eMsg)) {
              await sleepAbortable(5000, signal, { isStopped: () => mirrorStopFlag || signal.aborted });
            }
          } else {
            pushLog(`[نسخ VOE] ✖ تخطّي دائم لنسخ "${voeTitle}" بعد 3 محاولات: ${eMsg.slice(0, 120)}`, 'err', 'system');
          }
          await db.saveNow();
        } finally {
          if (tmpDir) {
            await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
          }
        }
      }
      if (processed > 0) {
        pushLog(`[نسخ VOE] ✅ انتهت دفعة النسخ إلى VOE: تم نسخ ${processed} فيديو (المتبقي في الطابور: ${ap.voeMirrorQueue.length}).`, 'info', 'system');
      }
      return { ok: true, processed, queued: ap.voeMirrorQueue.length };
    } finally {
      voeMirrorActive = false;
      voeMirrorAbort = null;
      emitState();
    }
  }

  function runVoeMirrorNow() {
    drainVoeMirrorQueue().catch(() => {});
    const ap = ensureAutopilotDb(db);
    return { ok: true, queued: Array.isArray(ap.voeMirrorQueue) ? ap.voeMirrorQueue.length : 0 };
  }

  async function resetDailyUsage() {
    const q = ensureDailyQuota(db);
    q.usage.uploads = 0;
    q.usage.voeUploads = 0;
    q.usage.episodes = 0;
    q.usage.vidaraCooldownUntil = 0;
    q.usage.lastLimitReason = '';
    await db.saveNow();
    releaseQuotaWaiters();
    pushLog('🔄 تم تصفير عداد الحد اليومي وفك أي انتظار مؤقت (الرفع والحلقات).', 'info', 'system');
    emitState();
    drainVidaraMirrorQueue().catch(() => {});
    return { ok: true, daily: getDailyStatus() };
  }

  async function onVidaraKeyChanged() {
    const q = ensureDailyQuota(db);
    q.usage.vidaraCooldownUntil = 0;
    q.usage.uploads = 0;
    q.usage.lastLimitReason = '';
    await db.saveNow();
    releaseQuotaWaiters();
    pushLog('🔑 تم تغيير مفتاح Vidara API — تم فك الانتظار وتصفير عداد الرفع لاستئناف العمل فوراً!', 'info', 'system');
    emitState();
    drainVidaraMirrorQueue().catch(() => {});
    return { ok: true, daily: getDailyStatus() };
  }

  function getMirrorQueueCounts() {
    const ap = ensureAutopilotDb(db);
    return {
      vidaraMirror: Array.isArray(ap.vidaraMirrorQueue) ? ap.vidaraMirrorQueue.length : 0,
      voeMirror: Array.isArray(ap.voeMirrorQueue) ? ap.voeMirrorQueue.length : 0,
    };
  }

  async function onVoeKeyChanged() {
    const ap = ensureAutopilotDb(db);
    if (ap.dailyLimits && Number(ap.dailyLimits.maxEpisodesPerDay) === 400) {
      ap.dailyLimits.maxEpisodesPerDay = 0;
    }
    await db.saveNow();
    releaseQuotaWaiters();
    pushLog('🔑 تم تفعيل مفتاح VOE.sx بنجاح — التحويل التلقائي جاهز (وحد الحلقات مفتوح للنشر 24/7)!', 'info', 'system');
    emitState();
    drainVoeMirrorQueue().catch(() => {});
    if (
      syncEngine &&
      !syncEngine.getState().running &&
      (getSettings() || {}).autoMirrorVidaraToVoe !== false &&
      (!Array.isArray(ap.voeMirrorQueue) || ap.voeMirrorQueue.length === 0)
    ) {
      pushLog('🔄 بدء مزامنة Vidara → VOE تلقائياً لاكتشاف الفيديوهات القديمة ورفعها على VOE.sx...', 'info', 'system');
      syncEngine.runSync({
        dryRun: false,
        dedupeAflam: false,
        dedupeVidara: false,
        publishMissingFromVidara: false,
        syncVidaraVoe: true,
      }).catch(() => {});
    }
    return { ok: true, daily: getDailyStatus() };
  }

  function refreshAfterSettings() {
    releaseQuotaWaiters();
    emitState();
    const ap = ensureAutopilotDb(db);
    if (
      String((getSettings() || {}).voeApiKey || '').trim() &&
      Array.isArray(ap.voeMirrorQueue) &&
      ap.voeMirrorQueue.length > 0
    ) {
      drainVoeMirrorQueue().catch(() => {});
    }
    return { ok: true, daily: getDailyStatus() };
  }

  async function resetProcessed() {
    const ap = ensureAutopilotDb(db);
    ap.processedUrls = {};
    ap.processedEpisodes = {};
    await db.saveNow();
    pushLog('🗑 تم تصفير سجل الأعمال المنشورة في الأتمتة.', 'warn', 'system');
    emitState();
    return { ok: true };
  }

  function shutdown() {
    archiveStopFlag = true;
    arabseedStopFlag = true;
    oscarStopFlag = true;
    watcherStopFlag = true;
    mirrorStopFlag = true;
    releaseArchivePauseWaiters();
    releaseArabseedPauseWaiters();
    releaseOscarPauseWaiters();
    releaseQuotaWaiters();
    if (utcResetTimer) { clearTimeout(utcResetTimer); utcResetTimer = null; }
    if (watcherTimer) { clearInterval(watcherTimer); watcherTimer = null; }
    if (mirrorTimer) { clearInterval(mirrorTimer); mirrorTimer = null; }
    if (autoCleanupTimer) { clearInterval(autoCleanupTimer); autoCleanupTimer = null; }
    watcherNextCheckAt = 0;
    if (archiveAbort) { try { archiveAbort.abort(); } catch {} }
    if (archiveActiveController) { try { archiveActiveController.abort(); } catch {} }
    if (arabseedAbort) { try { arabseedAbort.abort(); } catch {} }
    if (arabseedActiveController) { try { arabseedActiveController.abort(); } catch {} }
    if (oscarAbort) { try { oscarAbort.abort(); } catch {} }
    if (oscarActiveController) { try { oscarActiveController.abort(); } catch {} }
    if (watcherActiveController) { try { watcherActiveController.abort(); } catch {} }
    if (mirrorAbort) { try { mirrorAbort.abort(); } catch {} }
    if (voeMirrorAbort) { try { voeMirrorAbort.abort(); } catch {} }
  }

  let autoCleanupTimer = null;
  autoCleanupTimer = setInterval(() => {
    const apNow = ensureAutopilotDb(db);
    if (archiveRunning || arabseedRunning || oscarRunning || apNow.watcher.enabled) {
      cleanupDisk({ force: false }).catch(() => {});
    }
  }, 10 * 60 * 1000);
  if (autoCleanupTimer.unref) autoCleanupTimer.unref();

  scheduleUtcResetTimer();
  mirrorTimer = setInterval(() => {
    const apNow = ensureAutopilotDb(db);
    if (Array.isArray(apNow.vidaraMirrorQueue) && apNow.vidaraMirrorQueue.length > 0 && !getDailyStatus().vidaraLimitReached) {
      drainVidaraMirrorQueue().catch(() => {});
    }
    if (Array.isArray(apNow.voeMirrorQueue) && apNow.voeMirrorQueue.length > 0 && String((getSettings() || {}).voeApiKey || '').trim()) {
      drainVoeMirrorQueue().catch(() => {});
    }
  }, 5 * 60 * 1000);
  if (mirrorTimer.unref) mirrorTimer.unref();

  // استكمال المراقب الدائم والأرشيف تلقائياً بالتوازي عند إعادة تشغيل السيرفر لو كانوا مفعّلين في database.json
  function resumeOnBoot() {
    const ap = ensureAutopilotDb(db);
    if (ap.watcher.enabled) {
      scheduleWatcherTimer();
      pushLog(`[مراقبة] ♾️ تم استكمال المراقب الدائم تلقائياً كل ${ap.watcher.intervalMinutes} دقيقة.`, 'info', 'watcher');
      setTimeout(() => checkWatcherNow().catch(() => {}), 4000).unref?.();
    }
    if (ap.archive.running && !archiveRunning) {
      pushLog('[أتمتة] 📦 تم استكمال أتمتة الأرشيف المتوقفة تلقائياً (تخطي المنشور سابقاً)...', 'info', 'archive');
      setTimeout(() => {
        if (!archiveRunning && ensureAutopilotDb(db).archive.running) {
          startArchive({ ...ap.archive, skipProcessed: true }).catch(() => {});
        }
      }, 8000).unref?.();
    }
    if (ap.arabseed && ap.arabseed.running && !arabseedRunning) {
      pushLog('[عرب سيد] 🎬 تم استكمال أتمتة عرب سيد المتوقفة تلقائياً...', 'info', 'arabseed');
      setTimeout(() => {
        if (!arabseedRunning && ensureAutopilotDb(db).arabseed?.running) {
          startArabseed({ ...ap.arabseed, skipProcessed: true }).catch(() => {});
        }
      }, 14000).unref?.();
    }
    if (ap.oscar && ap.oscar.running && !oscarRunning) {
      pushLog('[أوسكار] ★ تم استكمال أتمتة أوسكار TV المتوقفة تلقائياً...', 'info', 'oscar');
      setTimeout(() => {
        if (!oscarRunning && ensureAutopilotDb(db).oscar?.running) {
          startOscar({ ...ap.oscar, skipProcessed: true }).catch(() => {});
        }
      }, 20000).unref?.();
    }
    if (Array.isArray(ap.vidaraMirrorQueue) && ap.vidaraMirrorQueue.length > 0) {
      setTimeout(() => {
        if (!getDailyStatus().vidaraLimitReached) {
          drainVidaraMirrorQueue().catch(() => {});
        }
      }, 26000).unref?.();
    }
    if (Array.isArray(ap.voeMirrorQueue) && ap.voeMirrorQueue.length > 0) {
      setTimeout(() => {
        if (String((getSettings() || {}).voeApiKey || '').trim()) {
          drainVoeMirrorQueue().catch(() => {});
        }
      }, 32000).unref?.();
    }
  }

  function resumeWatcherIfEnabled() {
    resumeOnBoot();
  }

  // Internal test hook (read-only snapshot of deduplication locks)
  function _getInternals() {
    return {
      inFlightUrlsSize: inFlightUrls.size,
      inFlightEpisodesSize: inFlightEpisodes.size,
      archiveQueued: archiveQueue.length,
      arabseedQueued: arabseedQueue.length,
      oscarQueued: oscarQueue.length,
      watcherQueued: watcherQueue.length,
    };
  }

  async function cleanupDisk({ force = false } = {}) {
    const s = getSettings() || {};
    const baseDirs = [s.outDir || '', workDir, SCRIPT_DIR].filter(Boolean);
    const res = await sweepOrphanDownloads({
      baseDirs,
      activeDirs: activeEpDirs,
      force,
      log: (m) => pushLog(m, 'info', 'system'),
    });
    if (res.freedBytes > 0) {
      const ap = ensureAutopilotDb(db);
      ap.stats.bytesFreed = (ap.stats.bytesFreed || 0) + res.freedBytes;
      await db.saveNow().catch(() => {});
      emitState();
    }
    return res;
  }

  return {
    getState,
    checkReadiness,
    cleanupDisk,
    runWorkPipeline,
    startArchive,
    pauseArchive,
    resumeArchive,
    stopArchive,
    startArabseed,
    pauseArabseed,
    resumeArabseed,
    stopArabseed,
    startOscar,
    pauseOscar,
    resumeOscar,
    stopOscar,
    startWatcher,
    stopWatcher,
    checkWatcherNow,
    startBoth,
    stopAll,
    saveConfig,
    resetProcessed,
    resetDailyUsage,
    onVidaraKeyChanged,
    onVoeKeyChanged,
    refreshAfterSettings,
    getMirrorQueueCounts,
    enqueueVidaraMirror,
    drainVidaraMirrorQueue,
    runVidaraMirrorNow,
    enqueueVoeMirror,
    drainVoeMirrorQueue,
    runVoeMirrorNow,
    resumeWatcherIfEnabled,
    resumeOnBoot,
    shutdown,
    _getInternals,
  };
}
