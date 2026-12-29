/**
 * lib/db.mjs — قاعدة بيانات محلية موحّدة بصيغة JSON (database.json)
 * تخزّن جميع الإعدادات والحالة (القائمة، المراقبة، الروابط المسحوبة،
 * الرفع على Vidara، النشر على aflam.fun، تقدم المشاهدة، الإحصائيات)
 * في ملف واحد قابل للقراءة والنسخ الاحتياطي، مع:
 * - ترحيل تلقائي لملفات JSON القديمة بدون فقد أي بيانات
 * - حفظ ذري (Atomic Write) + نسخة احتياطية تلقائية (.bak)
 * - استرداد تلقائي من .bak عند أي تلف محتمل
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

export const SCHEMA_VERSION = 1;

export const LEGACY_FILES = {
  settings: '.settings.json',
  queue: '.queue.json',
  watchlist: '.watchlist.json',
  siteMonitor: '.site-monitor.json',
  pulledLinks: '.pulled-links.json',
  vidaraUploads: '.vidara-uploads.json',
  aflamPublished: '.aflam-published.json',
  watchProgress: '.watch-progress.json',
  stats: '.stats.json',
};

const KNOWN_DB_KEYS = [
  'settings',
  'queue',
  'watchlist',
  'siteMonitor',
  'pulledLinks',
  'vidaraUploads',
  'aflamPublished',
  'watchProgress',
  'stats',
  'autopilot',
];

function clone(val) {
  if (val === undefined) return undefined;
  return JSON.parse(JSON.stringify(val));
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function readJsonSafeSync(filePath) {
  if (!fs.existsSync(filePath)) return { found: false, value: null };
  const raw = fs.readFileSync(filePath, 'utf8');
  return { found: true, value: JSON.parse(raw) };
}

function normalizeDb(raw, defaults = {}) {
  const src = isPlainObject(raw) ? raw : {};
  const defSettings = isPlainObject(defaults.settings) ? clone(defaults.settings) : {};
  const defSubStyle = isPlainObject(defSettings.subStyle) ? defSettings.subStyle : {};
  const rawSettings = isPlainObject(src.settings) ? src.settings : {};

  const defMonitor = isPlainObject(defaults.siteMonitor) ? clone(defaults.siteMonitor) : {};
  const rawMonitor = isPlainObject(src.siteMonitor) ? src.siteMonitor : {};

  const defStats = {
    totalBytes: 0,
    totalFiles: 0,
    totalDurationSec: 0,
    servers: {},
    ...(isPlainObject(defaults.stats) ? clone(defaults.stats) : {}),
  };
  const rawStats = isPlainObject(src.stats) ? src.stats : {};

  const rawQueue = isPlainObject(src.queue) ? src.queue : {};
  const rawAutopilot = isPlainObject(src.autopilot) ? src.autopilot : {};
  const rawApArchive = isPlainObject(rawAutopilot.archive) ? rawAutopilot.archive : {};
  const rawApWatcher = isPlainObject(rawAutopilot.watcher) ? rawAutopilot.watcher : {};
  const isLegacyWatcher =
    rawApWatcher.monitorDeepDrama === undefined && rawApWatcher.monitorOscar === undefined;
  const rawApArabseed = isPlainObject(rawAutopilot.arabseed) ? rawAutopilot.arabseed : {};
  const rawApStats = isPlainObject(rawAutopilot.stats) ? rawAutopilot.stats : {};
  const now = Date.now();

  const normalizedSettings = {
    ...defSettings,
    ...rawSettings,
    subStyle: {
      ...defSubStyle,
      ...(isPlainObject(rawSettings.subStyle) ? rawSettings.subStyle : {}),
    },
  };
  delete normalizedSettings.autoClipEnabled;
  delete normalizedSettings.autoClipSeconds;
  delete normalizedSettings.autoClipDir;
  delete normalizedSettings.autoClipWatermark;

  return {
    schemaVersion: SCHEMA_VERSION,
    createdAt: Number(src.createdAt) || now,
    updatedAt: Number(src.updatedAt) || now,
    settings: normalizedSettings,
    queue: {
      paused: !!rawQueue.paused,
      items: Array.isArray(rawQueue.items) ? rawQueue.items : [],
    },
    watchlist: Array.isArray(src.watchlist) ? src.watchlist : [],
    siteMonitor: {
      ...defMonitor,
      ...rawMonitor,
      seenIds: Array.isArray(rawMonitor.seenIds) ? rawMonitor.seenIds : (defMonitor.seenIds || []),
      items: Array.isArray(rawMonitor.items) ? rawMonitor.items : (defMonitor.items || []),
      filterKeywords: Array.isArray(rawMonitor.filterKeywords)
        ? rawMonitor.filterKeywords
        : (defMonitor.filterKeywords || []),
      excludeKeywords: Array.isArray(rawMonitor.excludeKeywords)
        ? rawMonitor.excludeKeywords
        : (defMonitor.excludeKeywords || []),
    },
    pulledLinks: Array.isArray(src.pulledLinks) ? src.pulledLinks : [],
    vidaraUploads: Array.isArray(src.vidaraUploads) ? src.vidaraUploads : [],
    aflamPublished: Array.isArray(src.aflamPublished) ? src.aflamPublished : [],
    watchProgress: isPlainObject(src.watchProgress) ? src.watchProgress : {},
    stats: {
      ...defStats,
      ...rawStats,
      servers: isPlainObject(rawStats.servers) ? rawStats.servers : {},
    },
    autopilot: {
      archive: {
        category: 'all',
        limit: 0,
        skipProcessed: true,
        deleteLocalAfterVerify: true,
        quality: 'best',
        format: 'auto',
        subMode: 'soft',
        subLangs: 'ar,en',
        autoTranslateSubs: true,
        concurrency: 16,
        ...rawApArchive,
      },
      watcher: {
        enabled: false,
        intervalMinutes: 10,
        filterKeywords: [],
        excludeKeywords: [],
        deleteLocalAfterVerify: true,
        quality: 'best',
        format: 'auto',
        subMode: 'soft',
        subLangs: 'ar,en',
        autoTranslateSubs: true,
        concurrency: 16,
        lastChecked: 0,
        lastError: null,
        ...rawApWatcher,
        monitorDeepDrama: isLegacyWatcher ? true : (rawApWatcher.monitorDeepDrama !== false),
        monitorArabSeed: isLegacyWatcher ? true : (rawApWatcher.monitorArabSeed !== false),
        monitorOscar: isLegacyWatcher ? true : (rawApWatcher.monitorOscar !== false),
        skipCam: rawApWatcher.skipCam !== false,
        filterKeywords: Array.isArray(rawApWatcher.filterKeywords) ? rawApWatcher.filterKeywords : [],
        excludeKeywords: Array.isArray(rawApWatcher.excludeKeywords) ? rawApWatcher.excludeKeywords : [],
      },
      arabseed: {
        running: false,
        category: 'arabseed-movies-series',
        limit: 0,
        skipProcessed: true,
        deleteLocalAfterVerify: true,
        skipCam: true,
        quality: 'best',
        format: 'auto',
        subMode: 'soft',
        subLangs: 'ar,en',
        autoTranslateSubs: true,
        concurrency: 16,
        ...rawApArabseed,
      },
      oscar: {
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
        ...(isPlainObject(rawAutopilot.oscar) ? rawAutopilot.oscar : {}),
      },
      processedUrls: isPlainObject(rawAutopilot.processedUrls) ? rawAutopilot.processedUrls : {},
      processedEpisodes: isPlainObject(rawAutopilot.processedEpisodes) ? rawAutopilot.processedEpisodes : {},
      failedUrls: isPlainObject(rawAutopilot.failedUrls) ? rawAutopilot.failedUrls : {},
      vidaraMirrorQueue: Array.isArray(rawAutopilot.vidaraMirrorQueue) ? rawAutopilot.vidaraMirrorQueue : [],
      voeMirrorQueue: Array.isArray(rawAutopilot.voeMirrorQueue) ? rawAutopilot.voeMirrorQueue : [],
      dailyLimits: {
        maxUploadsPerDay: 400,
        maxEpisodesPerDay: 400,
        ...(isPlainObject(rawAutopilot.dailyLimits) ? rawAutopilot.dailyLimits : {}),
      },
      dailyUsage: {
        date: '',
        uploads: 0,
        voeUploads: 0,
        episodes: 0,
        vidaraCooldownUntil: 0,
        lastLimitReason: '',
        ...(isPlainObject(rawAutopilot.dailyUsage) ? rawAutopilot.dailyUsage : {}),
      },
      stats: {
        worksCompleted: 0,
        episodesUploaded: 0,
        episodesPublished: 0,
        worksSkipped: 0,
        worksFailed: 0,
        bytesFreed: 0,
        ...rawApStats,
      },
    },
  };
}

function renameWithFallbackSync(tmpPath, destPath) {
  try {
    fs.renameSync(tmpPath, destPath);
  } catch (err) {
    if (err && (err.code === 'EPERM' || err.code === 'EBUSY' || err.code === 'EEXIST')) {
      try {
        fs.copyFileSync(tmpPath, destPath);
        fs.rmSync(tmpPath, { force: true });
        return;
      } catch {}
    }
    throw err;
  }
}

async function renameWithFallback(tmpPath, destPath) {
  try {
    await fsp.rename(tmpPath, destPath);
  } catch (err) {
    if (err && (err.code === 'EPERM' || err.code === 'EBUSY' || err.code === 'EEXIST')) {
      try {
        await fsp.copyFile(tmpPath, destPath);
        await fsp.rm(tmpPath, { force: true });
        return;
      } catch {}
    }
    throw err;
  }
}

function archiveLegacyFilesSync(legacyDir, fileNames) {
  if (!fileNames.length) return;
  const backupDir = path.join(legacyDir, '.legacy-backup');
  try {
    fs.mkdirSync(backupDir, { recursive: true });
  } catch {
    return;
  }
  for (const name of fileNames) {
    const src = path.join(legacyDir, name);
    if (!fs.existsSync(src)) continue;
    const dest = path.join(backupDir, name);
    try {
      if (fs.existsSync(dest)) continue;
      fs.renameSync(src, dest);
    } catch {
      // لو تعذر النقل نترك الملف الأصلي كما هو بدون حذفه
    }
  }
}

export function createLocalDb({ dbPath, legacyDir, defaults = {} } = {}) {
  const resolvedLegacyDir = legacyDir ? path.resolve(legacyDir) : path.dirname(path.resolve(dbPath));
  const resolvedDbPath = dbPath
    ? path.resolve(dbPath)
    : path.join(resolvedLegacyDir, 'database.json');
  const bakPath = `${resolvedDbPath}.bak`;
  const tmpPath = `${resolvedDbPath}.tmp`;

  fs.mkdirSync(path.dirname(resolvedDbPath), { recursive: true });

  let data = null;
  let recoveredFromBackup = false;
  const migratedFrom = [];

  if (fs.existsSync(resolvedDbPath)) {
    try {
      const parsed = readJsonSafeSync(resolvedDbPath);
      data = normalizeDb(parsed.value, defaults);
    } catch {
      // محاولة الاسترداد من .bak
      if (fs.existsSync(bakPath)) {
        try {
          const bakParsed = readJsonSafeSync(bakPath);
          data = normalizeDb(bakParsed.value, defaults);
          recoveredFromBackup = true;
        } catch {}
      }
      if (!data) {
        data = normalizeDb({}, defaults);
      }
    }
  } else {
    // ترحيل تلقائي لمرة واحدة من الملفات القديمة المنفصلة
    const mergedLegacy = {};
    for (const [key, filename] of Object.entries(LEGACY_FILES)) {
      const fullPath = path.join(resolvedLegacyDir, filename);
      if (!fs.existsSync(fullPath)) continue;
      try {
        const res = readJsonSafeSync(fullPath);
        if (res.found) {
          mergedLegacy[key] = res.value;
          migratedFrom.push(filename);
        }
      } catch {
        // تجاهل أي ملف تالف بدون المساس به
      }
    }
    data = normalizeDb(mergedLegacy, defaults);
  }

  let debounceTimer = null;
  let writeSeq = 0;
  let dirty = false;
  let drainPromise = null;

  function serialize() {
    return JSON.stringify(data, null, 2);
  }

  function saveNowSync() {
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    data.updatedAt = Date.now();
    const jsonStr = serialize();
    if (fs.existsSync(resolvedDbPath)) {
      try {
        fs.copyFileSync(resolvedDbPath, bakPath);
      } catch {}
    }
    const localTmp = `${resolvedDbPath}.${process.pid}.sync.${++writeSeq}.tmp`;
    try {
      fs.writeFileSync(localTmp, jsonStr, 'utf8');
      renameWithFallbackSync(localTmp, resolvedDbPath);
    } catch (e) {
      try { if (fs.existsSync(localTmp)) fs.unlinkSync(localTmp); } catch {}
      throw e;
    }
  }

  async function writeOnce() {
    data.updatedAt = Date.now();
    const jsonStr = serialize();
    try {
      if (fs.existsSync(resolvedDbPath)) {
        await fsp.copyFile(resolvedDbPath, bakPath);
      }
    } catch {}
    const localTmp = `${resolvedDbPath}.${process.pid}.${++writeSeq}.tmp`;
    try {
      await fsp.writeFile(localTmp, jsonStr, 'utf8');
      await renameWithFallback(localTmp, resolvedDbPath);
    } catch (e) {
      await fsp.rm(localTmp, { force: true }).catch(() => {});
      throw e;
    }
  }

  function saveNow() {
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    dirty = true;
    if (!drainPromise) {
      drainPromise = (async () => {
        try {
          while (dirty) {
            dirty = false;
            await writeOnce();
          }
        } finally {
          drainPromise = null;
          if (dirty) {
            saveNow().catch(() => {});
          }
        }
      })();
    }
    return drainPromise;
  }

  function save(immediate = false) {
    if (immediate) return saveNow();
    if (debounceTimer) return;
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      saveNow().catch(() => {});
    }, 250);
  }

  // كتابة الملف لأول مرة (أو بعد استرداد من .bak) وأرشفة الملفات القديمة
  if (!fs.existsSync(resolvedDbPath) || recoveredFromBackup) {
    saveNowSync();
  }
  if (migratedFrom.length > 0) {
    archiveLegacyFilesSync(resolvedLegacyDir, migratedFrom);
  }

  function getMeta() {
    let sizeBytes = 0;
    try {
      sizeBytes = fs.statSync(resolvedDbPath).size;
    } catch {}
    return {
      path: resolvedDbPath,
      sizeBytes,
      updatedAt: data.updatedAt || 0,
      createdAt: data.createdAt || 0,
      schemaVersion: data.schemaVersion || SCHEMA_VERSION,
      migratedFrom: [...migratedFrom],
      recoveredFromBackup,
      counts: {
        pulledLinks: Array.isArray(data.pulledLinks) ? data.pulledLinks.length : 0,
        queue: data.queue && Array.isArray(data.queue.items) ? data.queue.items.length : 0,
        watchlist: Array.isArray(data.watchlist) ? data.watchlist.length : 0,
        vidaraUploads: Array.isArray(data.vidaraUploads) ? data.vidaraUploads.length : 0,
        aflamPublished: Array.isArray(data.aflamPublished) ? data.aflamPublished.length : 0,
        watchProgress: isPlainObject(data.watchProgress) ? Object.keys(data.watchProgress).length : 0,
        autopilotProcessed: data.autopilot && isPlainObject(data.autopilot.processedUrls)
          ? Object.keys(data.autopilot.processedUrls).length
          : 0,
      },
    };
  }

  function exportJson() {
    return serialize();
  }

  async function importJson(rawObjOrStr) {
    let parsed = rawObjOrStr;
    if (typeof rawObjOrStr === 'string') {
      try {
        parsed = JSON.parse(rawObjOrStr);
      } catch {
        throw new Error('ملف النسخة الاحتياطية ليس بصيغة JSON صالحة');
      }
    }
    if (!isPlainObject(parsed)) {
      throw new Error('بنية ملف قاعدة البيانات غير صالحة');
    }
    const hasKnownKey = KNOWN_DB_KEYS.some((k) => k in parsed);
    if (!hasKnownKey) {
      throw new Error('الملف لا يحتوي على بيانات قاعدة بيانات ديب دراما');
    }

    const mergedRaw = {
      ...clone(data),
      ...clone(parsed),
      settings: {
        ...(isPlainObject(data.settings) ? clone(data.settings) : {}),
        ...(isPlainObject(parsed.settings) ? clone(parsed.settings) : {}),
        subStyle: {
          ...(data.settings && isPlainObject(data.settings.subStyle) ? clone(data.settings.subStyle) : {}),
          ...(parsed.settings && isPlainObject(parsed.settings.subStyle) ? clone(parsed.settings.subStyle) : {}),
        },
      },
      siteMonitor: {
        ...(isPlainObject(data.siteMonitor) ? clone(data.siteMonitor) : {}),
        ...(isPlainObject(parsed.siteMonitor) ? clone(parsed.siteMonitor) : {}),
      },
      stats: {
        ...(isPlainObject(data.stats) ? clone(data.stats) : {}),
        ...(isPlainObject(parsed.stats) ? clone(parsed.stats) : {}),
      },
      autopilot: {
        ...(isPlainObject(data.autopilot) ? clone(data.autopilot) : {}),
        ...(isPlainObject(parsed.autopilot) ? clone(parsed.autopilot) : {}),
        archive: {
          ...(data.autopilot && isPlainObject(data.autopilot.archive) ? clone(data.autopilot.archive) : {}),
          ...(parsed.autopilot && isPlainObject(parsed.autopilot.archive) ? clone(parsed.autopilot.archive) : {}),
        },
        watcher: {
          ...(data.autopilot && isPlainObject(data.autopilot.watcher) ? clone(data.autopilot.watcher) : {}),
          ...(parsed.autopilot && isPlainObject(parsed.autopilot.watcher) ? clone(parsed.autopilot.watcher) : {}),
        },
        arabseed: {
          ...(data.autopilot && isPlainObject(data.autopilot.arabseed) ? clone(data.autopilot.arabseed) : {}),
          ...(parsed.autopilot && isPlainObject(parsed.autopilot.arabseed) ? clone(parsed.autopilot.arabseed) : {}),
        },
        processedUrls: {
          ...(data.autopilot && isPlainObject(data.autopilot.processedUrls) ? clone(data.autopilot.processedUrls) : {}),
          ...(parsed.autopilot && isPlainObject(parsed.autopilot.processedUrls) ? clone(parsed.autopilot.processedUrls) : {}),
        },
        processedEpisodes: {
          ...(data.autopilot && isPlainObject(data.autopilot.processedEpisodes) ? clone(data.autopilot.processedEpisodes) : {}),
          ...(parsed.autopilot && isPlainObject(parsed.autopilot.processedEpisodes) ? clone(parsed.autopilot.processedEpisodes) : {}),
        },
        failedUrls: {
          ...(data.autopilot && isPlainObject(data.autopilot.failedUrls) ? clone(data.autopilot.failedUrls) : {}),
          ...(parsed.autopilot && isPlainObject(parsed.autopilot.failedUrls) ? clone(parsed.autopilot.failedUrls) : {}),
        },
        vidaraMirrorQueue: (() => {
          const out = [];
          const seen = new Set();
          const curQ = data.autopilot && Array.isArray(data.autopilot.vidaraMirrorQueue) ? data.autopilot.vidaraMirrorQueue : [];
          const incQ = parsed.autopilot && Array.isArray(parsed.autopilot.vidaraMirrorQueue) ? parsed.autopilot.vidaraMirrorQueue : [];
          for (const item of [...curQ, ...incQ]) {
            if (!item || typeof item !== 'object') continue;
            const k = String(item.key || item.voeFilecode || '').trim();
            if (k && seen.has(k)) continue;
            if (k) seen.add(k);
            out.push(clone(item));
            if (out.length >= 5000) break;
          }
          return out;
        })(),
        voeMirrorQueue: (() => {
          const out = [];
          const seen = new Set();
          const curQ = data.autopilot && Array.isArray(data.autopilot.voeMirrorQueue) ? data.autopilot.voeMirrorQueue : [];
          const incQ = parsed.autopilot && Array.isArray(parsed.autopilot.voeMirrorQueue) ? parsed.autopilot.voeMirrorQueue : [];
          for (const item of [...curQ, ...incQ]) {
            if (!item || typeof item !== 'object') continue;
            const k = String(item.key || item.vidaraFilecode || '').trim();
            if (k && seen.has(k)) continue;
            if (k) seen.add(k);
            out.push(clone(item));
            if (out.length >= 5000) break;
          }
          return out;
        })(),
        dailyLimits: {
          maxUploadsPerDay: 400,
          maxEpisodesPerDay: 400,
          ...(data.autopilot && isPlainObject(data.autopilot.dailyLimits) ? clone(data.autopilot.dailyLimits) : {}),
          ...(parsed.autopilot && isPlainObject(parsed.autopilot.dailyLimits) ? clone(parsed.autopilot.dailyLimits) : {}),
        },
        dailyUsage: {
          date: '',
          uploads: 0,
          voeUploads: 0,
          episodes: 0,
          vidaraCooldownUntil: 0,
          lastLimitReason: '',
          ...(data.autopilot && isPlainObject(data.autopilot.dailyUsage) ? clone(data.autopilot.dailyUsage) : {}),
          ...(parsed.autopilot && isPlainObject(parsed.autopilot.dailyUsage) ? clone(parsed.autopilot.dailyUsage) : {}),
        },
        stats: {
          ...(data.autopilot && isPlainObject(data.autopilot.stats) ? clone(data.autopilot.stats) : {}),
          ...(parsed.autopilot && isPlainObject(parsed.autopilot.stats) ? clone(parsed.autopilot.stats) : {}),
        },
      },
    };

    const next = normalizeDb(mergedRaw, defaults);
    for (const k of Object.keys(data)) delete data[k];
    Object.assign(data, next);

    await saveNow();
    return { ok: true, meta: getMeta() };
  }

  return {
    data,
    path: resolvedDbPath,
    bakPath,
    migratedFrom,
    recoveredFromBackup,
    save,
    saveNow,
    saveNowSync,
    getMeta,
    exportJson,
    importJson,
  };
}
