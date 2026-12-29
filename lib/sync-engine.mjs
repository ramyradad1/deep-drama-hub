/**
 * lib/sync-engine.mjs — محرك المزامنة ومنع التكرار بين Vidara و aflam.fun
 * المهام:
 *   1) فحص كل الأعمال والحلقات المنشورة على aflam.fun واكتشاف أي تكرار (مسلسلات مكررة أو حلقات مكررة)
 *   2) فحص كل الفيديوهات المرفوعة على Vidara واكتشاف أي تكرار
 *   3) مقارنة عدد ومحتوى Vidara مع aflam.fun واكتشاف كل فيديو/حلقة/فيلم مرفوع على Vidara وغير منشور على الموقع
 *   4) دمج وحذف المكررات بأمان (يدمج أي حلقات ناقصة من المكرر في العمل الفائز قبل الحذف!)
 *   5) نشر الناقص من Vidara على aflam.fun مباشرة بنفس الرابط (بدون إعادة تنزيل أو رفع!)
 */
import {
  getPageInfo,
  ensureBilingualMetadata,
} from './core.mjs';
import {
  searchDeepDrama,
  DEFAULT_DOMAINS,
} from './scraper.mjs';
import {
  listVidaraVideos,
  deleteVidaraVideo,
  normalizeVidaraUrls,
} from './vidara-upload.mjs';
import {
  listVoeVideos,
  normalizeVoeUrls,
} from './voe-upload.mjs';
import {
  normalizeArabicTitleKey,
  extractVidaraCodeFromUrl,
  extractVoeCodeFromUrl,
  makeAflamSlug,
  mapCategoriesForAflam,
  fetchAllAflamCatalog,
  publishToAflam,
  verifyAflamPublished,
  deleteFromAflam,
  refreshAflamKvCache,
} from './aflam-publish.mjs';

const WIN1252_TO_BYTE = new Map([
  [0x20ac, 0x80], [0x201a, 0x82], [0x0192, 0x83], [0x201e, 0x84], [0x2026, 0x85], [0x2020, 0x86], [0x2021, 0x87],
  [0x02c6, 0x88], [0x2030, 0x89], [0x0160, 0x8a], [0x2039, 0x8b], [0x0152, 0x8c], [0x017d, 0x8e],
  [0x2018, 0x91], [0x2019, 0x92], [0x201c, 0x93], [0x201d, 0x94], [0x2022, 0x95], [0x2013, 0x96], [0x2014, 0x97],
  [0x02dc, 0x98], [0x2122, 0x99], [0x0161, 0x9a], [0x203a, 0x9b], [0x0153, 0x9c], [0x017e, 0x9e], [0x0178, 0x9f],
]);
const MOJIBAKE_PAIR_RE = /(?:[\u00D8\u00D9\u00C3\u00C2][\u0080-\u00BF\u20AC\u201A\u0192\u201E\u2026\u2020\u2021\u02C6\u2030\u0160\u2039\u0152\u017D\u2018\u2019\u201C\u201D\u2022\u2013\u2014\u02DC\u2122\u0161\u203A\u0153\u017E\u0178]){2,}/;

export function hasMojibake(raw = '') {
  const t = String(raw || '').trim();
  if (!t) return false;
  return MOJIBAKE_PAIR_RE.test(t) || /[\u0080-\u009F\uFFFD]/.test(t);
}

export function tryRepairMojibake(raw = '') {
  const t = String(raw || '').trim();
  if (!t || !hasMojibake(t)) return t;
  try {
    const bytes = [];
    for (const ch of t) {
      const cp = ch.codePointAt(0);
      if (WIN1252_TO_BYTE.has(cp)) {
        bytes.push(WIN1252_TO_BYTE.get(cp));
      } else if (cp <= 0xff) {
        bytes.push(cp);
      } else {
        return t;
      }
    }
    const repaired = Buffer.from(bytes).toString('utf8').trim();
    if (repaired && /[\u0600-\u06FF]/.test(repaired) && !repaired.includes('\uFFFD')) {
      return repaired;
    }
  } catch {}
  return t;
}

export function isGarbageFilecodeTitle(raw = '') {
  const t = String(raw || '').trim();
  if (!t) return false;
  if (hasMojibake(t)) return true;
  const base = t.replace(/\.(?:mp4|mkv|ts|webm|avi)$/i, '').trim();
  if (!base) return false;
  if (/^(?:الحلقة|حلقة|حلقه|الحلقه|episode|ep\.?)\s*\d+\s*$/i.test(base) || /^\d+$/.test(base)) return true;
  if (/^(?:video|clip|file|upload|movie|drama)[_\s-]*\d*$/i.test(base)) return true;
  if (/[\u0600-\u06FF]/.test(t)) return false;
  if (/^[a-z0-9]{8,18}[\s._-]+(?:n|h|l|o|x|sd|hd|mp4|ts|mkv)$/i.test(base)) return true;
  if (/^[0-9a-f]{10,}$/i.test(base)) return true;
  if (/^[a-z0-9]{10,18}$/i.test(base) && /[a-z]/i.test(base) && /\d/.test(base)) return true;
  return false;
}

export function extractVoeCodeFromRawTitle(raw = '') {
  const t = String(raw || '').trim();
  const m = t.match(/^([a-z0-9]{10,16})(?:[\s._-]+(?:n|h|l|o|x|sd|hd))?(?:\.(?:mp4|mkv|ts|webm|avi))?$/i);
  return m ? m[1].toLowerCase() : '';
}

export function parseVidaraTitle(rawTitle = '') {
  const original = tryRepairMojibake(String(rawTitle || '').trim());
  let cleaned = original
    .replace(/\.(?:mp4|mkv|ts|webm|avi)$/i, '')
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  let epNum = 1;
  let isSeries = false;
  let seriesTitle = cleaned;

  const epPatterns = [
    /[\s\-–—|:]+(?:الحلقة|حلقة|حلقه|الحلقه)\s*0*(\d{1,4})\b.*$/i,
    /\s+(?:الحلقة|حلقة|حلقه|الحلقه)\s*0*(\d{1,4})\b.*$/i,
    /[\s\-–—|:]+(?:episode|ep\.?)\s*0*(\d{1,4})\b.*$/i,
    /[\s\-–—|:]+\bE0*(\d{1,4})\b.*$/i,
    /\s+S\d{1,2}E0*(\d{1,4})\b.*$/i,
  ];

  for (const re of epPatterns) {
    const m = cleaned.match(re);
    if (m) {
      epNum = Math.max(1, parseInt(m[1], 10) || 1);
      isSeries = true;
      seriesTitle = cleaned.slice(0, m.index).replace(/[\s\-–—|:]+$/g, '').trim() || cleaned;
      break;
    }
  }

  const titleKey = normalizeArabicTitleKey(seriesTitle);
  return {
    original,
    seriesTitle: seriesTitle || original,
    titleKey: titleKey || normalizeArabicTitleKey(original),
    epNum,
    isSeries,
  };
}

function sleepSignal(ms, signal) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(new Error('تم الإلغاء'));
    const onAbort = () => {
      clearTimeout(t);
      reject(new Error('تم الإلغاء'));
    };
    const t = setTimeout(() => {
      if (signal && typeof signal.removeEventListener === 'function') {
        signal.removeEventListener('abort', onAbort);
      }
      resolve();
    }, ms);
    if (signal && typeof signal.addEventListener === 'function') {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

function ensureSyncDb(db) {
  if (!db.data.autopilot || typeof db.data.autopilot !== 'object') {
    db.data.autopilot = {};
  }
  const ap = db.data.autopilot;
  if (!ap.sync || typeof ap.sync !== 'object') {
    ap.sync = {
      autoSyncOnStart: true,
      dedupeAflam: true,
      dedupeVidara: false,
      publishMissingFromVidara: true,
      syncVidaraVoe: true,
      lastReport: null,
    };
  }
  return ap.sync;
}

function scoreSeriesForWinner(series) {
  const eps = Array.isArray(series.episodes) ? series.episodes : [];
  const validEps = eps.filter((e) => e && (e.hls_url || (Array.isArray(e.servers) && e.servers.some((sv) => sv && sv.url)))).length;
  const detail = series.detailSeries || series;
  const metaScore =
    (detail.poster_url ? 2 : 0) +
    (detail.synopsis_ar && detail.synopsis_ar.length > 20 ? 2 : 0) +
    (detail.synopsis_en && detail.synopsis_en.length > 20 ? 1 : 0) +
    (Array.isArray(detail.tags) && detail.tags.length > 1 ? 1 : 0);
  const hasPrefixNoise = /^(?:مسلسل|فيلم)-/.test(String(series.slug || '')) ? 0 : 1;
  return {
    validEps,
    totalEps: eps.length,
    metaScore,
    hasPrefixNoise,
    id: Number(series.id) || 0,
  };
}

function pickWinnerSeries(group) {
  return [...group].sort((a, b) => {
    const sa = scoreSeriesForWinner(a);
    const sb = scoreSeriesForWinner(b);
    if (sb.validEps !== sa.validEps) return sb.validEps - sa.validEps;
    if (sb.totalEps !== sa.totalEps) return sb.totalEps - sa.totalEps;
    if (sb.metaScore !== sa.metaScore) return sb.metaScore - sa.metaScore;
    if (sb.hasPrefixNoise !== sa.hasPrefixNoise) return sb.hasPrefixNoise - sa.hasPrefixNoise;
    return sb.id - sa.id;
  })[0];
}

function pickWinnerVidara(group, publishedFilecodes) {
  return [...group].sort((a, b) => {
    const aLinked = publishedFilecodes.has(a.filecode) ? 1 : 0;
    const bLinked = publishedFilecodes.has(b.filecode) ? 1 : 0;
    if (bLinked !== aLinked) return bLinked - aLinked;
    const aReady = /ready|active|ok|completed/.test(a.status || 'ready') ? 1 : 0;
    const bReady = /ready|active|ok|completed/.test(b.status || 'ready') ? 1 : 0;
    if (bReady !== aReady) return bReady - aReady;
    if ((b.size || 0) !== (a.size || 0)) return (b.size || 0) - (a.size || 0);
    return String(b.uploadedAt || '').localeCompare(String(a.uploadedAt || ''));
  })[0];
}

export function createSyncEngine({
  db,
  getSettings,
  onEvent = () => {},
  onRecordAflam = async () => {},
  onEnqueueVoeMirror = null,
  onEnqueueVidaraMirror = null,
  onTriggerMirrors = null,
} = {}) {
  ensureSyncDb(db);

  let mirrorHooks = {
    enqueueVoeMirror: onEnqueueVoeMirror,
    enqueueVidaraMirror: onEnqueueVidaraMirror,
    triggerMirrors: onTriggerMirrors,
  };

  function setMirrorHooks(hooks = {}) {
    if (hooks && typeof hooks === 'object') {
      mirrorHooks = { ...mirrorHooks, ...hooks };
    }
  }

  let running = false;
  let activeAbort = null;
  let lastProgress = { stage: 'idle', label: 'في انتظار التشغيل', percent: 0 };
  let lastProgressEmitAt = 0;
  let lastProgressStage = '';
  const logs = [];

  function emit(evt) {
    try { onEvent(evt); } catch {}
  }

  function pushLog(message, level = 'info') {
    const entry = { t: Date.now(), level, source: 'sync', message: String(message || '') };
    logs.push(entry);
    if (logs.length > 200) logs.splice(0, logs.length - 200);
    emit({ type: 'syncLog', entry });
  }

  function setProgress(stage, label, percent) {
    const nextPct = Math.max(0, Math.min(100, Number(percent) || 0));
    lastProgress = {
      stage,
      label: String(label || ''),
      percent: nextPct,
    };
    const now = Date.now();
    if (
      stage !== lastProgressStage ||
      nextPct >= 100 ||
      nextPct <= 0 ||
      (now - lastProgressEmitAt) >= 250
    ) {
      lastProgressEmitAt = now;
      lastProgressStage = stage;
      emit({ type: 'syncProgress', progress: { ...lastProgress } });
    }
  }

  function getState() {
    const cfg = ensureSyncDb(db);
    return {
      running,
      config: {
        autoSyncOnStart: cfg.autoSyncOnStart !== false,
        dedupeAflam: cfg.dedupeAflam !== false,
        dedupeVidara: cfg.dedupeVidara !== false,
        publishMissingFromVidara: cfg.publishMissingFromVidara !== false,
        syncVidaraVoe: cfg.syncVidaraVoe !== false,
      },
      progress: { ...lastProgress },
      lastReport: cfg.lastReport || null,
      logs: logs.slice(-120),
    };
  }

  function emitState() {
    emit({ type: 'syncState', state: getState() });
  }

  async function saveConfig(patch = {}) {
    const cfg = ensureSyncDb(db);
    for (const k of ['autoSyncOnStart', 'dedupeAflam', 'dedupeVidara', 'publishMissingFromVidara', 'syncVidaraVoe']) {
      if (k in patch) cfg[k] = !!patch[k];
    }
    await db.saveNow();
    emitState();
    return { ok: true, config: getState().config };
  }

  function stopSync() {
    if (activeAbort) {
      try { activeAbort.abort(); } catch {}
    }
    pushLog('⏹ تم إيقاف المزامنة.', 'warn');
    emitState();
    return { ok: true, stopped: true };
  }

  async function runSync(opts = {}) {
    if (running) return { ok: false, busy: true, error: 'المزامنة تعمل بالفعل' };
    running = true;
    activeAbort = new AbortController();
    const signal = activeAbort.signal;

    const cfg = ensureSyncDb(db);
    const s = getSettings() || {};
    const dryRun = !!opts.dryRun;
    const dedupeAflam = opts.dedupeAflam !== undefined ? !!opts.dedupeAflam : cfg.dedupeAflam !== false;
    const dedupeVidara = opts.dedupeVidara !== undefined ? !!opts.dedupeVidara : cfg.dedupeVidara !== false;
    const publishMissingFromVidara = opts.publishMissingFromVidara !== undefined
      ? !!opts.publishMissingFromVidara
      : cfg.publishMissingFromVidara !== false;
    const syncVidaraVoe = opts.syncVidaraVoe !== undefined
      ? !!opts.syncVidaraVoe
      : cfg.syncVidaraVoe !== false;

    const siteUrl = String(s.aflamSiteUrl || 'https://aflam.fun').trim();
    const ingestKey = String(s.aflamIngestKey || '').trim();
    const vidaraKey = String(s.vidaraApiKey || '').trim();
    const vidaraApiBase = String(s.vidaraApiBase || 'https://api.vidara.so/v1').trim();
    const voeKey = String(s.voeApiKey || '').trim();
    const voeApiBase = String(s.voeApiBase || 'https://voe.sx/api').trim();
    const domain = (s.customDomains && s.customDomains[0]) || DEFAULT_DOMAINS[0];

    const summary = {
      vidaraVideos: 0,
      vidaraReachable: false,
      voeVideos: 0,
      voeReachable: false,
      aflamSeries: 0,
      aflamEpisodes: 0,
      aflamDuplicatesFound: 0,
      aflamDuplicatesDeleted: 0,
      vidaraDuplicatesFound: 0,
      vidaraDuplicatesDeleted: 0,
      missingOnAflamFound: 0,
      missingPublished: 0,
      missingOnVoeFound: 0,
      voeMirrorQueued: 0,
      voeMirrorAlreadyQueued: 0,
      voeMirrorQueueTotal: 0,
      voeLinkedOnAflam: 0,
      vidaraMirrorQueued: 0,
      errors: 0,
    };
    const items = [];
    const metaCache = new Map();

    emitState();
    pushLog(dryRun ? '🔍 بدء الفحص والمقارنة (بدون حذف أو نشر)...' : '⚡ بدء المزامنة التلقائية وتنظيف التكرار ونشر الناقص...');

    try {
      // 1) Fetch live aflam.fun catalog
      setProgress('aflam', '1. جاري جلب كل المسلسلات والحلقات من aflam.fun...', 10);
      const catalog = await fetchAllAflamCatalog({
        siteUrl,
        ingestKey,
        includeEpisodes: true,
        concurrency: 4,
        signal,
        onProgress: (p) => {
          if (p.stage === 'series') {
            setProgress('aflam', `1. جلب أعمال aflam.fun (${p.fetched}/${p.total})...`, 15);
          } else {
            const pct = 15 + Math.round((p.done / Math.max(1, p.total)) * 25);
            setProgress('aflam', `1. فحص حلقات aflam.fun (${p.done}/${p.total})...`, pct);
          }
        },
      });
      summary.aflamSeries = catalog.totalSeries;
      summary.aflamEpisodes = catalog.totalEpisodes;
      pushLog(`🌐 aflam.fun: ${summary.aflamSeries} عمل | ${summary.aflamEpisodes} حلقة`);

      // 2) Fetch live Vidara library (graceful fallback if unreachable on local ISP)
      let vidaraVideos = [];
      if (vidaraKey) {
        setProgress('vidara', '2. جاري جلب كل الفيديوهات من حساب Vidara...', 45);
        try {
          const vRes = await listVidaraVideos(vidaraKey, {
            apiBase: vidaraApiBase,
            signal,
            onProgress: (p) => {
              setProgress('vidara', `2. جلب مكتبة Vidara (صفحة ${p.page} — ${p.fetched} فيديو)...`, 50);
            },
          });
          vidaraVideos = vRes.videos || [];
          summary.vidaraVideos = vidaraVideos.length;
          summary.vidaraReachable = true;
          pushLog(`☁️ Vidara (${vRes.endpointUsed}): ${summary.vidaraVideos} فيديو`);
        } catch (e) {
          if (signal.aborted) throw new Error('تم الإلغاء');
          summary.errors++;
          pushLog(`⚠ تعذّر جلب مكتبة Vidara حالياً: ${e.message} (سيستمر فحص وتنظيف تكرار aflam.fun)`, 'warn');
        }
      } else {
        pushLog('⚠ مفتاح Vidara API Key غير مضبوط — سيتم فحص تكرار aflam.fun فقط.', 'warn');
      }

      // 2B) Fetch live VOE.sx library (when VOE key is configured)
      let voeVideos = [];
      const voeByKey = new Map();
      if (voeKey) {
        setProgress('voe', '2.5. جاري جلب مكتبة VOE.sx...', 55);
        try {
          const voeRes = await listVoeVideos(voeKey, {
            apiBase: voeApiBase,
            signal,
            onProgress: (p) => {
              setProgress('voe', `2.5. جلب مكتبة VOE.sx (صفحة ${p.page} — ${p.fetched} فيديو)...`, 57);
            },
          });
          voeVideos = voeRes.videos || [];
          summary.voeVideos = voeVideos.length;
          summary.voeReachable = true;
          for (const vv of voeVideos) {
            const pv = parseVidaraTitle(vv.title);
            vv._parsed = pv;
            if (pv.titleKey) {
              const k = `${pv.titleKey}#ep=${pv.epNum}`;
              if (!voeByKey.has(k)) voeByKey.set(k, vv);
            }
          }
          pushLog(`⚡ VOE.sx: ${summary.voeVideos} فيديو`);
        } catch (e) {
          if (signal.aborted) throw new Error('تم الإلغاء');
          summary.errors++;
          pushLog(`⚠ تعذّر جلب مكتبة VOE حالياً: ${e.message}`, 'warn');
        }
      }

      // 3) Detect & Clean duplicate series + episodes on aflam.fun
      setProgress('dedupe-aflam', '3. فحص التكرار داخل aflam.fun...', 60);
      if (dedupeAflam) {
        for (const [titleKey, group] of catalog.byTitleKey.entries()) {
          if (signal.aborted) throw new Error('تم الإلغاء');
          if (!titleKey || group.length <= 1) continue;
          const winner = pickWinnerSeries(group);
          const losers = group.filter((g) => g.slug !== winner.slug);
          for (const loser of losers) {
            summary.aflamDuplicatesFound++;
            const winnerEpNums = new Set((winner.episodes || []).map((e) => Number(e.episode_number)));
            const missingFromWinner = (loser.episodes || []).filter((e) => !winnerEpNums.has(Number(e.episode_number)));

            if (dryRun) {
              items.push({
                kind: 'aflam-dup',
                title: loser.title_ar || loser.slug,
                detail: `مكرر مع ${winner.slug} (نقل ${missingFromWinner.length} حلقة ثم حذف)`,
                action: 'سيُحذف عند المزامنة',
                status: 'pending',
              });
              pushLog(`🔁 مكرر على aflam.fun: "${loser.slug}" ← الإبقاء على "${winner.slug}"`, 'warn');
              continue;
            }

            if (!ingestKey) {
              summary.errors++;
              items.push({
                kind: 'aflam-dup',
                title: loser.title_ar || loser.slug,
                detail: `مكرر مع ${winner.slug}`,
                action: 'INGEST_API_KEY غير مضبوط',
                status: 'error',
              });
              continue;
            }

            try {
              // Merge any unique episodes from loser into winner BEFORE deleting loser
              if (missingFromWinner.length > 0) {
                const detail = winner.detailSeries || winner;
                await publishToAflam({
                  siteUrl,
                  ingestKey,
                  updateSeriesMetadata: false,
                  status: detail.status || 'published',
                  signal,
                  series: {
                    slug: winner.slug,
                    title_ar: detail.title_ar || winner.title_ar,
                    title_en: detail.title_en || '',
                    synopsis_ar: detail.synopsis_ar || '',
                    synopsis_en: detail.synopsis_en || '',
                    poster_url: detail.poster_url || '',
                    category: detail.category || 'مسلسل',
                    tags: Array.isArray(detail.tags) ? detail.tags : [],
                    audio_type: detail.audio_type || 'subbed',
                  },
                  episodes: missingFromWinner.map((ep) => ({
                    episode_number: Number(ep.episode_number) || 1,
                    title_ar: ep.title_ar || `الحلقة ${ep.episode_number}`,
                    duration_sec: Math.max(1, Number(ep.duration_sec) || 180),
                    hls_url: ep.hls_url,
                    subtitle_ar_url: ep.subtitle_ar_url || '',
                    subtitle_en_url: ep.subtitle_en_url || '',
                    servers: Array.isArray(ep.servers) ? ep.servers : [],
                  })),
                });
                winner.episodes = [...(winner.episodes || []), ...missingFromWinner];
                pushLog(`🔀 تم دمج ${missingFromWinner.length} حلقة من "${loser.slug}" داخل "${winner.slug}"`);
              }

              await deleteFromAflam({ siteUrl, ingestKey, slug: loser.slug, seriesId: loser.id, signal, onLog: pushLog });
              summary.aflamDuplicatesDeleted++;
              items.push({
                kind: 'aflam-dup',
                title: loser.title_ar || loser.slug,
                detail: `تم دمج ${missingFromWinner.length} حلقة وحذف المكرر (بقي ${winner.slug})`,
                action: 'تم الحذف ✓',
                status: 'ok',
              });
            } catch (e) {
              summary.errors++;
              items.push({
                kind: 'aflam-dup',
                title: loser.title_ar || loser.slug,
                detail: e.message,
                action: 'فشل الحذف',
                status: 'error',
              });
              pushLog(`✖ فشل حذف المكرر "${loser.slug}": ${e.message}`, 'err');
            }
          }
        }

        // Duplicate episode numbers within the same series
        for (const sItem of catalog.seriesList) {
          const epMap = new Map();
          for (const ep of (sItem.episodes || [])) {
            const num = Number(ep.episode_number) || 1;
            if (!epMap.has(num)) epMap.set(num, []);
            epMap.get(num).push(ep);
          }
          for (const [epNum, eps] of epMap.entries()) {
            if (eps.length <= 1) continue;
            const keep = [...eps].sort((a, b) => (Number(b.id) || 0) - (Number(a.id) || 0))[0];
            for (const extra of eps) {
              if (extra.id === keep.id) continue;
              summary.aflamDuplicatesFound++;
              if (dryRun) {
                items.push({
                  kind: 'aflam-ep-dup',
                  title: `${sItem.title_ar} — ح${epNum}`,
                  detail: `حلقة مكررة (ID ${extra.id})`,
                  action: 'ستُحذف عند المزامنة',
                  status: 'pending',
                });
              } else if (ingestKey && extra.id) {
                try {
                  await deleteFromAflam({ siteUrl, ingestKey, episodeId: extra.id, signal, onLog: pushLog });
                  summary.aflamDuplicatesDeleted++;
                  items.push({
                    kind: 'aflam-ep-dup',
                    title: `${sItem.title_ar} — ح${epNum}`,
                    detail: `حُذفت النسخة المكررة ID ${extra.id}`,
                    action: 'تم الحذف ✓',
                    status: 'ok',
                  });
                } catch (e) {
                  summary.errors++;
                  pushLog(`✖ فشل حذف الحلقة المكررة ${extra.id}: ${e.message}`, 'err');
                }
              }
            }
          }
        }
      }

      // 4) Detect & Clean duplicate videos on Vidara
      const activeVidaraVideos = [];
      let vidaraDeleteDisabled = false;
      let vidaraDeleteCalls = 0;
      let consecutiveDeleteErrs = 0;
      if (summary.vidaraReachable && vidaraVideos.length > 0) {
        setProgress('dedupe-vidara', '4. فحص التكرار داخل Vidara...', 72);
        const vGroups = new Map();
        for (const v of vidaraVideos) {
          const parsed = parseVidaraTitle(v.title);
          v._parsed = parsed;
          const gKey = parsed.titleKey ? `${parsed.titleKey}#ep=${parsed.epNum}` : v.filecode;
          if (!vGroups.has(gKey)) vGroups.set(gKey, []);
          vGroups.get(gKey).push(v);
        }

        for (const [, group] of vGroups.entries()) {
          if (signal.aborted) throw new Error('تم الإلغاء');
          if (group.length <= 1) {
            activeVidaraVideos.push(group[0]);
            continue;
          }
          const winner = pickWinnerVidara(group, catalog.publishedFilecodes);
          activeVidaraVideos.push(winner);
          for (const dup of group) {
            if (dup.filecode === winner.filecode) continue;
            summary.vidaraDuplicatesFound++;
            if (!dedupeVidara) continue;
            if (dryRun) {
              items.push({
                kind: 'vidara-dup',
                title: dup.title,
                detail: `مكرر على Vidara (${dup.filecode}) — الإبقاء على ${winner.filecode}`,
                action: 'سيُحذف عند المزامنة',
                status: 'pending',
              });
            } else {
              if (vidaraDeleteDisabled) {
                items.push({
                  kind: 'vidara-dup',
                  title: dup.title,
                  detail: `مكرر على Vidara (${dup.filecode}) — الإبقاء على ${winner.filecode}`,
                  action: 'تخطّي (حماية API)',
                  status: 'skipped',
                });
                continue;
              }
              try {
                if (vidaraDeleteCalls > 0) await sleepSignal(400, signal);
                vidaraDeleteCalls++;
                await deleteVidaraVideo(vidaraKey, dup.filecode, { apiBase: vidaraApiBase, signal });
                consecutiveDeleteErrs = 0;
                summary.vidaraDuplicatesDeleted++;
                items.push({
                  kind: 'vidara-dup',
                  title: dup.title,
                  detail: `حُذف من Vidara (${dup.filecode})`,
                  action: 'تم الحذف ✓',
                  status: 'ok',
                });
                pushLog(`🗑 تم حذف فيديو مكرر من Vidara: ${dup.title} (${dup.filecode})`);
              } catch (e) {
                if (signal.aborted) throw new Error('تم الإلغاء');
                summary.errors++;
                const errStr = String((e && e.message) || e || '');
                const tripNow =
                  Boolean(e && (e.endpointUnsupported || e.statusCode === 404)) ||
                  /404|page not found|429|rate\s*limit|too many/i.test(errStr) ||
                  ++consecutiveDeleteErrs >= 2;
                if (tripNow) {
                  vidaraDeleteDisabled = true;
                  pushLog(`⚠ تم إيقاف حذف المكررات من Vidara تلقائياً لحماية مفتاح الـ API (${errStr}) — سيستمر فحص aflam.fun ونشر الفيديوهات الناقصة بأمان.`, 'warn');
                }
                items.push({
                  kind: 'vidara-dup',
                  title: dup.title,
                  detail: errStr,
                  action: 'فشل الحذف',
                  status: 'error',
                });
                pushLog(`✖ فشل حذف الفيديو المكرر من Vidara (${dup.filecode}): ${errStr}`, 'err');
              }
            }
          }
        }
      }

      // 5) Compare Vidara vs aflam.fun and publish missing videos
      if (summary.vidaraReachable && activeVidaraVideos.length > 0) {
        setProgress('compare', '5. مقارنة مكتبة Vidara مع المنشور على aflam.fun...', 82);
        const missing = [];
        for (const v of activeVidaraVideos) {
          const p = v._parsed || parseVidaraTitle(v.title);
          if (catalog.publishedFilecodes.has(v.filecode)) continue;
          if (p.titleKey && catalog.publishedEpisodeKeys.has(`${p.titleKey}#ep=${p.epNum}`)) continue;
          missing.push({ video: v, parsed: p });
        }
        summary.missingOnAflamFound = missing.length;
        if (missing.length > 0) {
          pushLog(`📦 وُجد ${missing.length} فيديو على Vidara غير منشور على aflam.fun!`);
        } else {
          pushLog('✅ كل فيديوهات Vidara منشورة ومتطابقة تماماً مع aflam.fun.');
        }

        // Map VOE filecodes -> existing aflam.fun episodes so mirrored raw filecodes link instead of creating fake series
        const voeCodeToEpisode = new Map();
        for (const sItem of (catalog.seriesList || [])) {
          for (const ep of (sItem.episodes || [])) {
            const urls = [];
            if (ep && ep.hls_url) urls.push(ep.hls_url);
            if (ep && Array.isArray(ep.servers)) {
              for (const sv of ep.servers) {
                if (sv && sv.url) urls.push(sv.url);
              }
            }
            for (const u of urls) {
              const vc = extractVoeCodeFromUrl(u);
              if (vc) {
                voeCodeToEpisode.set(String(vc).toLowerCase(), {
                  seriesItem: sItem,
                  detail: sItem.detailSeries || sItem,
                  ep,
                });
              }
            }
          }
        }

        let skippedAlreadyLinked = 0;
        let skippedGarbageVidara = 0;
        for (let i = 0; i < missing.length; i++) {
          if (signal.aborted) throw new Error('تم الإلغاء');
          if (i % 40 === 39) await new Promise((r) => setImmediate(r));
          const { video, parsed } = missing[i];
          const pct = 82 + Math.round(((i + 1) / Math.max(1, missing.length)) * 16);
          setProgress('publish', `5. نشر الناقص (${i + 1}/${missing.length}): ${parsed.seriesTitle}...`, pct);

          // Never publish raw VOE/Vidara filecodes, mojibake, or bare-episode titles as brand-new series
          if (isGarbageFilecodeTitle(parsed.seriesTitle) || (!/[\u0600-\u06FF]/.test(parsed.seriesTitle) && isGarbageFilecodeTitle(video.title))) {
            const rawVoeCode = extractVoeCodeFromRawTitle(video.title) || extractVoeCodeFromRawTitle(parsed.seriesTitle);
            const matched = rawVoeCode ? voeCodeToEpisode.get(rawVoeCode) : null;
            if (matched) {
              const ep = matched.ep;
              const detail = matched.detail || matched.seriesItem;
              const epNum = Number(ep.episode_number) || 1;
              const existingUrls = [];
              if (ep.hls_url) existingUrls.push(ep.hls_url);
              if (Array.isArray(ep.servers)) {
                for (const sv of ep.servers) {
                  if (sv && sv.url) existingUrls.push(sv.url);
                }
              }
              const alreadyHasVidara = existingUrls.some((u) => !!extractVidaraCodeFromUrl(u));
              if (alreadyHasVidara) {
                catalog.publishedFilecodes.set(video.filecode, {
                  slug: matched.seriesItem.slug,
                  epNum,
                  title_ar: detail.title_ar || matched.seriesItem.title_ar,
                });
                skippedAlreadyLinked++;
                if (skippedAlreadyLinked <= 3) {
                  pushLog(`⏭ تخطي كود ملف (${video.title || video.filecode}): الحلقة "${detail.title_ar || matched.seriesItem.slug}" ح${epNum} مرتبطة بـ Vidara بالفعل.`);
                }
                continue;
              }
              if (dryRun || !publishMissingFromVidara) {
                items.push({
                  kind: 'missing-link',
                  title: `${detail.title_ar || matched.seriesItem.title_ar} — ح${epNum}`,
                  detail: `ربط كود Vidara (${video.filecode}) بحلقة VOE المطابقة (${rawVoeCode})`,
                  action: 'سيُربط عند المزامنة',
                  status: 'pending',
                });
                continue;
              }
              if (ingestKey) {
                try {
                  const normUrls = normalizeVidaraUrls(video.filecode, video.embedUrl || video.watchUrl);
                  const embedUrl = normUrls.embedUrl || video.embedUrl;
                  const existingServers = Array.isArray(ep.servers)
                    ? ep.servers.filter((sv) => sv && sv.url && !extractVidaraCodeFromUrl(sv.url))
                    : [];
                  const mergedServers = [
                    { name: 'Vidara', provider: 'vidara', type: 'embed', url: embedUrl, priority: 1 },
                    ...existingServers.map((sv, idx) => ({ ...sv, priority: idx + 2 })),
                  ];
                  await publishToAflam({
                    siteUrl,
                    ingestKey,
                    status: detail.status || s.aflamStatus || 'published',
                    updateSeriesMetadata: false,
                    signal,
                    series: {
                      slug: matched.seriesItem.slug,
                      title_ar: detail.title_ar || matched.seriesItem.title_ar,
                      title_en: detail.title_en || '',
                      synopsis_ar: detail.synopsis_ar || '',
                      synopsis_en: detail.synopsis_en || '',
                      poster_url: detail.poster_url || '',
                      category: detail.category || 'مسلسل',
                      tags: Array.isArray(detail.tags) ? detail.tags : [],
                      audio_type: detail.audio_type || 'subbed',
                    },
                    episode: {
                      episode_number: epNum,
                      title_ar: ep.title_ar || `الحلقة ${String(epNum).padStart(2, '0')}`,
                      duration_sec: Math.max(1, Number(ep.duration_sec) || Math.round(video.length || 180)),
                      hls_url: embedUrl,
                      subtitle_ar_url: ep.subtitle_ar_url || '',
                      subtitle_en_url: ep.subtitle_en_url || '',
                      servers: mergedServers,
                    },
                  });
                  ep.hls_url = embedUrl;
                  ep.servers = mergedServers;
                  catalog.publishedFilecodes.set(video.filecode, {
                    slug: matched.seriesItem.slug,
                    epNum,
                    title_ar: detail.title_ar || matched.seriesItem.title_ar,
                  });
                  pushLog(`🔗 تم ربط كود Vidara (${video.filecode}) بحلقته الحقيقية: ${detail.title_ar || matched.seriesItem.slug} — ح${epNum}`);
                  items.push({
                    kind: 'missing-link',
                    title: `${detail.title_ar || matched.seriesItem.title_ar} — ح${epNum}`,
                    detail: `تم ربط Vidara (${video.filecode}) بـ VOE (${rawVoeCode})`,
                    action: 'تم الربط ✓',
                    status: 'ok',
                  });
                } catch (e) {
                  summary.errors++;
                  pushLog(`✖ فشل ربط كود Vidara (${video.filecode}) بـ "${matched.seriesItem.slug}" ح${epNum}: ${e.message}`, 'err');
                }
              }
              continue;
            }
            skippedGarbageVidara++;
            if (skippedGarbageVidara <= 3) {
              pushLog(`⏭ تخطي فيديو بكود ملف بدون عنوان حقيقي (${video.title || video.filecode}) — لن يُنشر كمسلسل وهمي.`);
            }
            items.push({
              kind: 'skipped-garbage',
              title: video.title || video.filecode,
              detail: 'اسم ملف خام من VOE بدون عنوان حقيقي أو حلقة مطابقة',
              action: 'تم التخطي',
              status: 'skipped',
            });
            continue;
          }

          // Respect daily episode quota when publishing missing videos
          if (!dryRun && publishMissingFromVidara) {
            const apRoot = db.data.autopilot || {};
            const todayKey = (() => {
              const d = new Date();
              return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
            })();
            if (!apRoot.dailyLimits) apRoot.dailyLimits = { maxUploadsPerDay: 400, maxEpisodesPerDay: 400 };
            if (!apRoot.dailyUsage || apRoot.dailyUsage.date !== todayKey) {
              apRoot.dailyUsage = { date: todayKey, uploads: 0, episodes: 0 };
            }
            const maxEps = Number(apRoot.dailyLimits.maxEpisodesPerDay) || 0;
            if (maxEps > 0 && Number(apRoot.dailyUsage.episodes) >= maxEps) {
              pushLog(`⏸ تم الوصول للحد اليومي للحلقات (${apRoot.dailyUsage.episodes}/${maxEps}) — سيُستكمل الباقي تلقائياً غداً.`, 'warn');
              break;
            }
          }

          if (dryRun || !publishMissingFromVidara) {
            items.push({
              kind: 'missing',
              title: parsed.seriesTitle,
              detail: `حلقة ${parsed.epNum} موجودة على Vidara (${video.filecode}) وغير موجودة على الموقع`,
              action: 'سيُنشر عند المزامنة',
              status: 'pending',
            });
            continue;
          }

          if (!ingestKey) {
            summary.errors++;
            items.push({
              kind: 'missing',
              title: parsed.seriesTitle,
              detail: `حلقة ${parsed.epNum} (${video.filecode})`,
              action: 'INGEST_API_KEY غير مضبوط',
              status: 'error',
            });
            continue;
          }

          try {
            const normUrls = normalizeVidaraUrls(video.filecode, video.embedUrl || video.watchUrl);
            const embedUrl = normUrls.embedUrl || video.embedUrl;

            // Reuse existing canonical slug if this series already exists on aflam.fun
            const existingGroup = parsed.titleKey ? catalog.byTitleKey.get(parsed.titleKey) : null;
            const existingSeries = existingGroup && existingGroup.length ? pickWinnerSeries(existingGroup) : null;

            let meta = metaCache.get(parsed.titleKey || parsed.seriesTitle);
            if (!meta) {
              if (existingSeries) {
                const d = existingSeries.detailSeries || existingSeries;
                meta = {
                  slug: existingSeries.slug,
                  title_ar: d.title_ar || parsed.seriesTitle,
                  title_en: d.title_en || '',
                  synopsis_ar: d.synopsis_ar || '',
                  synopsis_en: d.synopsis_en || '',
                  poster_url: d.poster_url || video.thumb || '',
                  category: d.category || 'مسلسل',
                  tags: Array.isArray(d.tags) ? d.tags : [d.category || 'مسلسل'],
                  audio_type: d.audio_type || 'subbed',
                };
              } else {
                // Best-effort lookup on deep-drama.net for poster, categories & bilingual synopsis
                let scraped = null;
                try {
                  const sRes = await searchDeepDrama(parsed.seriesTitle, { domain, signal });
                  const bestHit = (sRes && Array.isArray(sRes.results) && sRes.results[0]) || null;
                  if (bestHit && bestHit.url) {
                    const pInfo = await getPageInfo(bestHit.url, signal, { customDomains: s.customDomains });
                    const bi = await ensureBilingualMetadata(
                      {
                        title: pInfo.title || parsed.seriesTitle,
                        title_ar: pInfo.title_ar || parsed.seriesTitle,
                        title_en: pInfo.title_en || '',
                        synopsis: pInfo.synopsis || '',
                        synopsis_ar: pInfo.synopsis_ar || pInfo.synopsis || '',
                        synopsis_en: pInfo.synopsis_en || '',
                      },
                      signal,
                    );
                    const mapped = mapCategoriesForAflam(pInfo.categories || [], parsed.seriesTitle);
                    scraped = {
                      slug: makeAflamSlug(pInfo.title || parsed.seriesTitle),
                      title_ar: pInfo.title || parsed.seriesTitle,
                      title_en: bi.title_en || '',
                      synopsis_ar: bi.synopsis_ar || '',
                      synopsis_en: bi.synopsis_en || '',
                      poster_url: pInfo.poster || video.thumb || '',
                      category: mapped.category,
                      tags: mapped.tags,
                      audio_type: mapped.audio_type,
                    };
                  }
                } catch {}
                const fallbackMapped = mapCategoriesForAflam(
                  [parsed.isSeries ? 'مسلسل' : 'فيلم'],
                  parsed.seriesTitle,
                );
                meta = scraped || {
                  slug: makeAflamSlug(parsed.seriesTitle),
                  title_ar: parsed.seriesTitle,
                  title_en: '',
                  synopsis_ar: '',
                  synopsis_en: '',
                  poster_url: video.thumb || '',
                  category: fallbackMapped.category,
                  tags: fallbackMapped.tags,
                  audio_type: fallbackMapped.audio_type,
                };
              }
              metaCache.set(parsed.titleKey || parsed.seriesTitle, meta);
            }

            const pubRes = await publishToAflam({
              siteUrl,
              ingestKey,
              status: s.aflamStatus || 'published',
              updateSeriesMetadata: !existingSeries,
              signal,
              onLog: pushLog,
              series: meta,
              episode: {
                episode_number: parsed.epNum,
                title_ar: parsed.isSeries ? `الحلقة ${String(parsed.epNum).padStart(2, '0')}` : meta.title_ar,
                duration_sec: Math.max(1, Math.round(video.length || 180)),
                hls_url: embedUrl,
                servers: [{ name: 'Vidara', provider: 'vidara', type: 'embed', url: embedUrl, priority: 1 }],
              },
            });

            await verifyAflamPublished({
              siteUrl,
              slug: pubRes.slug,
              epNum: parsed.epNum,
              embedUrl,
              status: s.aflamStatus || 'published',
              signal,
              onLog: pushLog,
            }).catch(() => {});

            await onRecordAflam({ ...pubRes, title: meta.title_ar, epNum: parsed.epNum, embedUrl });
            catalog.publishedFilecodes.set(video.filecode, { slug: pubRes.slug, epNum: parsed.epNum, title_ar: meta.title_ar });
            if (parsed.titleKey) catalog.publishedEpisodeKeys.add(`${parsed.titleKey}#ep=${parsed.epNum}`);

            if (!db.data.autopilot.processedEpisodes) db.data.autopilot.processedEpisodes = {};
            db.data.autopilot.processedEpisodes[`vidara:${video.filecode}#ep=${parsed.epNum}`] = {
              slug: pubRes.slug,
              epNum: parsed.epNum,
              seriesUrl: pubRes.seriesUrl,
              embedUrl,
              completedAt: Date.now(),
            };
            if (db.data.autopilot.dailyUsage) {
              db.data.autopilot.dailyUsage.episodes = (Number(db.data.autopilot.dailyUsage.episodes) || 0) + 1;
            }
            await db.saveNow();

            summary.missingPublished++;
            items.push({
              kind: 'missing',
              title: meta.title_ar,
              detail: `حلقة ${parsed.epNum} (${video.filecode}) → ${pubRes.seriesUrl}`,
              action: 'تم النشر ✓',
              status: 'ok',
            });
          } catch (e) {
            summary.errors++;
            items.push({
              kind: 'missing',
              title: parsed.seriesTitle,
              detail: e.message,
              action: 'فشل النشر',
              status: 'error',
            });
            pushLog(`✖ فشل نشر "${parsed.seriesTitle}" ح${parsed.epNum}: ${e.message}`, 'err');
          }
        }
        if (skippedAlreadyLinked > 3 || skippedGarbageVidara > 3) {
          pushLog(`⏭ ملخص تخطي Vidara: ${skippedAlreadyLinked} مرتبط بالفعل | ${skippedGarbageVidara} كود خام بدون عنوان.`);
        }
      }

      // 6) Bidirectional Vidara <-> VOE <-> aflam.fun Sync
      if (!syncVidaraVoe) {
        pushLog('ℹ مزامنة Vidara ⇄ VOE معطّلة في خيارات المزامنة.', 'warn');
      } else if (!voeKey) {
        pushLog('⚠ تم تخطّي مزامنة VOE: مفتاح VOE API Key غير محفوظ في الإعدادات — افتح تبويب الإعدادات واضغط «اختبار VOE» أو «حفظ جميع الإعدادات».', 'warn');
      } else {
        setProgress('sync-voe', '6. مزامنة ثنائية الاتجاه بين Vidara و VOE.sx...', 92);
        const enqVoe = typeof mirrorHooks.enqueueVoeMirror === 'function' ? mirrorHooks.enqueueVoeMirror : null;
        const enqVid = typeof mirrorHooks.enqueueVidaraMirror === 'function' ? mirrorHooks.enqueueVidaraMirror : null;

        // 6A: Existing aflam.fun episodes with Vidara but missing VOE
        for (const sItem of catalog.seriesList) {
          if (signal.aborted) throw new Error('تم الإلغاء');
          const detail = sItem.detailSeries || sItem;
          const titleKey = normalizeArabicTitleKey(sItem.title_ar || sItem.slug);
          for (const ep of (sItem.episodes || [])) {
            const epNum = Number(ep.episode_number) || 1;
            const urls = [];
            if (ep.hls_url) urls.push(ep.hls_url);
            if (Array.isArray(ep.servers)) {
              for (const sv of ep.servers) {
                if (sv && sv.url) urls.push(sv.url);
              }
            }
            const vidUrl = urls.find((u) => !!extractVidaraCodeFromUrl(u)) || '';
            const voeUrl = urls.find((u) => !!extractVoeCodeFromUrl(u)) || '';
            const key = titleKey ? `${titleKey}#ep=${epNum}` : '';

            if (vidUrl && !voeUrl) {
              const matchedVoe = key ? voeByKey.get(key) : null;
              if (matchedVoe) {
                const normVoe = normalizeVoeUrls(matchedVoe.filecode, matchedVoe.embedUrl);
                if (dryRun) {
                  items.push({
                    kind: 'missing-voe',
                    title: `${detail.title_ar || sItem.title_ar} — ح${epNum}`,
                    detail: `موجود بالفعل على VOE (${matchedVoe.filecode}) وغير مربوط على aflam.fun`,
                    action: 'ربط مباشر بـ VOE (بدون رفع)',
                    status: 'pending',
                  });
                  continue;
                }
                if (ingestKey) {
                  try {
                    await publishToAflam({
                      siteUrl,
                      ingestKey,
                      status: detail.status || 'published',
                      updateSeriesMetadata: false,
                      signal,
                      series: {
                        slug: sItem.slug,
                        title_ar: detail.title_ar || sItem.title_ar,
                        title_en: detail.title_en || '',
                        synopsis_ar: detail.synopsis_ar || '',
                        synopsis_en: detail.synopsis_en || '',
                        poster_url: detail.poster_url || '',
                        category: detail.category || 'مسلسل',
                        tags: Array.isArray(detail.tags) ? detail.tags : [],
                        audio_type: detail.audio_type || 'subbed',
                      },
                      episode: {
                        episode_number: epNum,
                        title_ar: ep.title_ar || `الحلقة ${String(epNum).padStart(2, '0')}`,
                        duration_sec: Math.max(1, Number(ep.duration_sec) || 180),
                        hls_url: vidUrl,
                        subtitle_ar_url: ep.subtitle_ar_url || '',
                        subtitle_en_url: ep.subtitle_en_url || '',
                        servers: [
                          { name: 'Vidara', provider: 'vidara', type: 'embed', url: vidUrl, priority: 1 },
                          { name: 'VOE', provider: 'voe', type: 'embed', url: normVoe.embedUrl, priority: 2 },
                        ],
                      },
                    });
                    summary.voeLinkedOnAflam++;
                    if (catalog.publishedVoeFilecodes) {
                      catalog.publishedVoeFilecodes.set(matchedVoe.filecode, { slug: sItem.slug, epNum, title_ar: detail.title_ar || sItem.title_ar });
                    }
                    items.push({
                      kind: 'missing-voe',
                      title: `${detail.title_ar || sItem.title_ar} — ح${epNum}`,
                      detail: `تم ربط VOE (${matchedVoe.filecode}) بالسيرفر`,
                      action: 'تم الربط ✓',
                      status: 'ok',
                    });
                  } catch (e) {
                    summary.errors++;
                    pushLog(`✖ فشل ربط VOE بـ "${sItem.slug}" ح${epNum}: ${e.message}`, 'err');
                  }
                }
              } else {
                summary.missingOnVoeFound++;
                const vidCode = extractVidaraCodeFromUrl(vidUrl);
                if (dryRun) {
                  items.push({
                    kind: 'missing-voe',
                    title: `${detail.title_ar || sItem.title_ar} — ح${epNum}`,
                    detail: `على Vidara (${vidCode}) وغير موجود على VOE`,
                    action: 'سيُنسخ إلى VOE عند المزامنة',
                    status: 'pending',
                  });
                } else if (enqVoe) {
                  const added = enqVoe({
                    key: `${sItem.slug}#ep=${epNum}`,
                    slug: sItem.slug,
                    seriesTitle: detail.title_ar || sItem.title_ar,
                    titleEn: detail.title_en || '',
                    synopsisAr: detail.synopsis_ar || '',
                    synopsisEn: detail.synopsis_en || '',
                    poster: detail.poster_url || '',
                    category: detail.category || 'مسلسل',
                    tags: Array.isArray(detail.tags) ? detail.tags : [],
                    audio_type: detail.audio_type || 'subbed',
                    epNum,
                    epTitleAr: ep.title_ar || `الحلقة ${String(epNum).padStart(2, '0')}`,
                    epFolder: `الحلقة ${String(epNum).padStart(2, '0')}`,
                    durationSec: Math.max(1, Number(ep.duration_sec) || 180),
                    vidaraFilecode: vidCode,
                    vidaraEmbedUrl: vidUrl,
                    subtitleArUrl: ep.subtitle_ar_url || '',
                    subtitleEnUrl: ep.subtitle_en_url || '',
                    status: detail.status || 'published',
                    queuedAt: Date.now(),
                    retries: 0,
                  });
                  if (added) {
                    summary.voeMirrorQueued++;
                    items.push({
                      kind: 'missing-voe',
                      title: `${detail.title_ar || sItem.title_ar} — ح${epNum}`,
                      detail: `أُضيف لطابور النسخ إلى VOE (${vidCode})`,
                      action: 'في طابور →VOE',
                      status: 'pending',
                    });
                  } else {
                    summary.voeMirrorAlreadyQueued++;
                  }
                }
              }
            } else if (voeUrl && !vidUrl && !dryRun && enqVid) {
              const voeCode = extractVoeCodeFromUrl(voeUrl);
              const added = enqVid({
                key: `${sItem.slug}#ep=${epNum}`,
                slug: sItem.slug,
                seriesTitle: detail.title_ar || sItem.title_ar,
                titleEn: detail.title_en || '',
                synopsisAr: detail.synopsis_ar || '',
                synopsisEn: detail.synopsis_en || '',
                poster: detail.poster_url || '',
                category: detail.category || 'مسلسل',
                tags: Array.isArray(detail.tags) ? detail.tags : [],
                audio_type: detail.audio_type || 'subbed',
                epNum,
                epTitleAr: ep.title_ar || `الحلقة ${String(epNum).padStart(2, '0')}`,
                epFolder: `الحلقة ${String(epNum).padStart(2, '0')}`,
                durationSec: Math.max(1, Number(ep.duration_sec) || 180),
                voeFilecode: voeCode,
                voeEmbedUrl: voeUrl,
                subtitleArUrl: ep.subtitle_ar_url || '',
                subtitleEnUrl: ep.subtitle_en_url || '',
                status: detail.status || 'published',
                queuedAt: Date.now(),
                retries: 0,
              });
              if (added) summary.vidaraMirrorQueued++;
            }
          }
        }

        // 6B: VOE-only videos missing on aflam.fun
        if (summary.voeReachable && voeVideos.length > 0) {
          let voeLoopIdx = 0;
          let skippedGarbageVoe = 0;
          for (const vv of voeVideos) {
            if (signal.aborted) throw new Error('تم الإلغاء');
            if (++voeLoopIdx % 40 === 0) await new Promise((r) => setImmediate(r));
            const pv = vv._parsed || parseVidaraTitle(vv.title);
            if (catalog.publishedVoeFilecodes && catalog.publishedVoeFilecodes.has(vv.filecode)) continue;
            if (pv.titleKey && catalog.publishedEpisodeKeys.has(`${pv.titleKey}#ep=${pv.epNum}`)) continue;
            if (isGarbageFilecodeTitle(pv.seriesTitle) || (!/[\u0600-\u06FF]/.test(pv.seriesTitle) && isGarbageFilecodeTitle(vv.title))) {
              skippedGarbageVoe++;
              if (skippedGarbageVoe <= 3) {
                pushLog(`⏭ تخطي فيديو VOE بدون عنوان مسلسل حقيقي (${vv.title || vv.filecode}) — لن يُنشر كعمل وهمي.`);
              }
              items.push({
                kind: 'skipped-garbage',
                title: vv.title || vv.filecode,
                detail: 'اسم غير صالح (كود ملف/ترميز بايظ/رقم حلقة فقط) على VOE',
                action: 'تم التخطي',
                status: 'skipped',
              });
              continue;
            }
            summary.missingOnAflamFound++;
            if (dryRun || !publishMissingFromVidara) {
              items.push({
                kind: 'missing',
                title: pv.seriesTitle,
                detail: `حلقة ${pv.epNum} موجودة على VOE (${vv.filecode}) وغير موجودة على الموقع`,
                action: 'سيُنشر عند المزامنة',
                status: 'pending',
              });
              continue;
            }
            if (!ingestKey) continue;
            try {
              const normVoe = normalizeVoeUrls(vv.filecode, vv.embedUrl || vv.watchUrl);
              const existingGroup = pv.titleKey ? catalog.byTitleKey.get(pv.titleKey) : null;
              const existingSeries = existingGroup && existingGroup.length ? pickWinnerSeries(existingGroup) : null;
              const meta = existingSeries
                ? {
                    slug: existingSeries.slug,
                    title_ar: (existingSeries.detailSeries || existingSeries).title_ar || pv.seriesTitle,
                    title_en: (existingSeries.detailSeries || existingSeries).title_en || '',
                    synopsis_ar: (existingSeries.detailSeries || existingSeries).synopsis_ar || '',
                    synopsis_en: (existingSeries.detailSeries || existingSeries).synopsis_en || '',
                    poster_url: (existingSeries.detailSeries || existingSeries).poster_url || vv.thumb || '',
                    category: (existingSeries.detailSeries || existingSeries).category || 'مسلسل',
                    tags: Array.isArray((existingSeries.detailSeries || existingSeries).tags) ? (existingSeries.detailSeries || existingSeries).tags : ['مسلسل'],
                    audio_type: (existingSeries.detailSeries || existingSeries).audio_type || 'subbed',
                  }
                : {
                    slug: makeAflamSlug(pv.seriesTitle),
                    title_ar: pv.seriesTitle,
                    title_en: '',
                    synopsis_ar: '',
                    synopsis_en: '',
                    poster_url: vv.thumb || '',
                    category: pv.isSeries ? 'مسلسل' : 'فيلم',
                    tags: [pv.isSeries ? 'مسلسل' : 'فيلم'],
                    audio_type: /مدبلج|dubbed/i.test(vv.title) ? 'dubbed' : 'subbed',
                  };
              const pubRes = await publishToAflam({
                siteUrl,
                ingestKey,
                status: s.aflamStatus || 'published',
                updateSeriesMetadata: !existingSeries,
                signal,
                onLog: pushLog,
                series: meta,
                episode: {
                  episode_number: pv.epNum,
                  title_ar: pv.isSeries ? `الحلقة ${String(pv.epNum).padStart(2, '0')}` : meta.title_ar,
                  duration_sec: Math.max(1, Math.round(vv.length || 180)),
                  hls_url: normVoe.embedUrl,
                  servers: [{ name: 'VOE', provider: 'voe', type: 'embed', url: normVoe.embedUrl, priority: 1 }],
                },
              });
              await onRecordAflam({ ...pubRes, title: meta.title_ar, epNum: pv.epNum, embedUrl: normVoe.embedUrl });
              summary.missingPublished++;
              if (enqVid) {
                const added = enqVid({
                  key: `${pubRes.slug}#ep=${pv.epNum}`,
                  slug: pubRes.slug,
                  seriesTitle: meta.title_ar,
                  titleEn: meta.title_en,
                  synopsisAr: meta.synopsis_ar,
                  synopsisEn: meta.synopsis_en,
                  poster: meta.poster_url,
                  category: meta.category,
                  tags: meta.tags,
                  audio_type: meta.audio_type,
                  epNum: pv.epNum,
                  epTitleAr: pv.isSeries ? `الحلقة ${String(pv.epNum).padStart(2, '0')}` : meta.title_ar,
                  epFolder: `الحلقة ${String(pv.epNum).padStart(2, '0')}`,
                  durationSec: Math.max(1, Math.round(vv.length || 180)),
                  voeFilecode: vv.filecode,
                  voeEmbedUrl: normVoe.embedUrl,
                  status: s.aflamStatus || 'published',
                  queuedAt: Date.now(),
                  retries: 0,
                });
                if (added) summary.vidaraMirrorQueued++;
              }
              items.push({
                kind: 'missing',
                title: meta.title_ar,
                detail: `ح${pv.epNum} من VOE (${vv.filecode}) → نُشر + جُدول لـ Vidara`,
                action: 'تم النشر ✓',
                status: 'ok',
              });
            } catch (e) {
              summary.errors++;
              pushLog(`✖ فشل نشر فيديو VOE "${pv.seriesTitle}" ح${pv.epNum}: ${e.message}`, 'err');
            }
          }
          if (skippedGarbageVoe > 3) {
            pushLog(`⏭ ملخص تخطي VOE: ${skippedGarbageVoe} فيديو بدون عنوان مسلسل حقيقي.`);
          }
        }

        const qCounts = typeof mirrorHooks.getQueueCounts === 'function' ? mirrorHooks.getQueueCounts() : null;
        summary.voeMirrorQueueTotal = qCounts
          ? Number(qCounts.voeMirror || 0)
          : (summary.voeMirrorQueued + summary.voeMirrorAlreadyQueued);
        const vidMirrorTotal = qCounts ? Number(qCounts.vidaraMirror || 0) : summary.vidaraMirrorQueued;

        pushLog(`[مزامنة VOE] 🔗 ربط ${summary.voeLinkedOnAflam} | 📤 جُدول ${summary.voeMirrorQueued} جديد (إجمالي طابور →VOE: ${summary.voeMirrorQueueTotal}) | ☁️ طابور →Vidara: ${vidMirrorTotal}`);

        if (
          !dryRun &&
          typeof mirrorHooks.triggerMirrors === 'function' &&
          (summary.voeMirrorQueueTotal > 0 || summary.vidaraMirrorQueued > 0 || vidMirrorTotal > 0)
        ) {
          try { mirrorHooks.triggerMirrors(); } catch {}
        }
      }

      if (!dryRun && ingestKey && (summary.aflamDuplicatesDeleted > 0 || summary.missingPublished > 0 || summary.voeLinkedOnAflam > 0)) {
        try {
          const kvRes = await refreshAflamKvCache({ siteUrl, ingestKey, signal });
          if (kvRes && kvRes.ok && kvRes.refreshed) {
            pushLog(`⚡ تم تحديث كاش Cloudflare KV من D1 بنجاح (${kvRes.seriesCount || 0} عمل).`);
          }
        } catch {}
      }

      const report = {
        ok: true,
        dryRun,
        checkedAt: Date.now(),
        summary,
        items: items.slice(0, 300),
      };
      cfg.lastReport = report;
      await db.saveNow();
      setProgress('done', dryRun ? '✓ اكتمل الفحص والمقارنة' : '✓ اكتملت المزامنة والتنظيف والنشر', 100);
      const qTotalSuffix = summary.voeMirrorAlreadyQueued > 0 ? ` (طابور →VOE=${summary.voeMirrorQueueTotal})` : '';
      pushLog(
        dryRun
          ? `✅ نتيجة الفحص: Vidara=${summary.vidaraVideos} | VOE=${summary.voeVideos} | aflam.fun=${summary.aflamSeries} عمل (${summary.aflamEpisodes} حلقة) | ناقص على VOE=${summary.missingOnVoeFound} | ناقص على الموقع=${summary.missingOnAflamFound}`
          : `✅ اكتملت المزامنة: رُبط ${summary.voeLinkedOnAflam} بـ VOE | جُدول ${summary.voeMirrorQueued} لـ VOE${qTotalSuffix} و ${summary.vidaraMirrorQueued} لـ Vidara | حُذف ${summary.aflamDuplicatesDeleted} مكرر موقع | نُشر ${summary.missingPublished} ناقص`,
      );
      return report;
    } catch (e) {
      const msg = e && e.message ? e.message : String(e);
      setProgress('error', `✖ ${msg}`, 0);
      pushLog(`✖ توقفت المزامنة: ${msg}`, 'err');
      return { ok: false, error: msg, summary, items };
    } finally {
      running = false;
      activeAbort = null;
      emitState();
    }
  }

  return {
    getState,
    saveConfig,
    setMirrorHooks,
    runSync,
    stopSync,
  };
}
