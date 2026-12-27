/**
 * lib/aflam-publish.mjs — النشر التلقائي على aflam.fun (مشروع ramyradad1/deep-drama-clone)
 * يستخدم نقطة النهاية الرسمية الموجودة بالموقع: POST /api/ingest مع الهيدر x-ingest-key.
 * بدون أي مكتبات خارجية.
 */

export const AFLAM_CATEGORIES = [
  'أفلام وثائقية',
  'أفلام أنمي',
  'أفلام كرتون',
  'أفلام تركي',
  'أفلام هندي',
  'أفلام آسيوي',
  'أفلام عربي',
  'أفلام مدبلجة',
  'أفلام أجنبي',
  'مسلسلات رمضان',
  'مسلسلات هندي',
  'مسلسلات تركي',
  'مسلسلات عربي',
  'مسلسلات آسيوية',
  'مسلسلات أنمي',
  'كوري',
  'مسلسلات أجنبي',
  'برامج تلفزيونية',
  'المصارعة الحرة',
  'فيلم',
  'مسلسل مدبلج',
  'صيني',
  'مسلسل أكشن',
  'مسلسل رومانسي',
  'مسلسل دراما',
  'مسلسل مترجم',
  'مسلسل',
];

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36';
const CF_RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504, 520, 521, 522, 523, 524, 525, 526, 530]);
let aflamWriteChain = Promise.resolve();

function enqueueAflamWrite(fn) {
  const next = aflamWriteChain.then(fn, fn);
  aflamWriteChain = next.catch(() => {});
  return next;
}

function isCloudflareChallengeResponse(res, bodyText = '') {
  if (res && String(res.headers?.get?.('cf-mitigated') || '').toLowerCase().includes('challenge')) {
    return true;
  }
  const s = String(bodyText || '');
  return /<title[^>]*>\s*(?:Just a moment\.\.\.|Attention Required!\s*\|\s*Cloudflare)\s*<\/title>|cf-browser-verification|\/cdn-cgi\/challenge-platform\/h\//i.test(s);
}

function isCloudflareWorkerLimitBody(bodyText = '') {
  const s = String(bodyText || '');
  return /\b(?:Error\s+1101|Error\s+1102|Worker threw exception|Worker exceeded resource limits)\b/i.test(s);
}

function sleepAbort(ms, signal) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(new Error('تم الإلغاء'));
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('تم الإلغاء'));
    };
    const timer = setTimeout(() => {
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

function isD1QuotaExceededBody(bodyText = '') {
  return /D1_ERROR|daily row (?:read|written) limit|free tier daily/i.test(String(bodyText || ''));
}

async function fetchAflamWithRetry(url, init = {}, { maxAttempts = 3, timeoutMs = 20000, signal = null } = {}) {
  const backoffs = [1000, 3000, 7000];
  let lastErr = null;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (signal && signal.aborted) throw new Error('تم الإلغاء');
    const reqSignal = signal
      ? (typeof AbortSignal.any === 'function' ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : signal)
      : AbortSignal.timeout(timeoutMs);

    try {
      const res = await fetch(url, { ...init, signal: reqSignal });
      const text = await res.text();
      const cfRay = res.headers?.get?.('cf-ray') || '';

      if (isCloudflareChallengeResponse(res, text)) {
        throw new Error(
          `حظر/تحدّي Cloudflare WAF على ${url}${cfRay ? ` (cf-ray: ${cfRay})` : ''} — أضف قاعدة WAF Skip لمسار /api/ingest أو استثناء IP الـ VPS في لوحة Cloudflare.`
        );
      }

      if (isD1QuotaExceededBody(text)) {
        throw new Error(
          `تجاوز الحد اليومي لقاعدة Cloudflare D1 المجانية (5M قراءة/يوم) — يُعاد التصفير تلقائياً 00:00 UTC (3:00 ص) أو بالترقية إلى Workers Paid ($5/شهر).${cfRay ? ` (cf-ray: ${cfRay})` : ''}`
        );
      }

      const retryable = CF_RETRYABLE_STATUSES.has(res.status) || (res.status >= 500 && isCloudflareWorkerLimitBody(text));
      if (retryable && attempt < maxAttempts - 1) {
        const jitter = Math.floor(Math.random() * 300);
        await sleepAbort(backoffs[attempt] + jitter, signal);
        continue;
      }

      return { res, text, cfRay };
    } catch (e) {
      if (signal && signal.aborted) throw new Error('تم الإلغاء');
      const msg = String(e?.message || e || '');
      if (/WAF|cf-mitigated|Skip|D1 المجانية/i.test(msg)) throw e;
      lastErr = e;
      if (attempt < maxAttempts - 1 && /ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|fetch\s+failed|socket|timeout|aborted|network/i.test(msg)) {
        const jitter = Math.floor(Math.random() * 300);
        await sleepAbort(backoffs[attempt] + jitter, signal);
        continue;
      }
      throw e;
    }
  }
  throw lastErr || new Error(`تعذّر الوصول إلى ${url}`);
}

export function cleanSeoArabicTitle(raw) {
  let s = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  for (let i = 0; i < 10; i++) {
    const prev = s;
    s = s
      .replace(/^(?:مشاهدة\s+و\s*تحميل|مشاهدة|مشاهده|تحميل)\s+/i, '')
      .replace(/^(?:مسلسل\s+){2,}/i, 'مسلسل ')
      .replace(/^(?:فيلم\s+){2,}/i, 'فيلم ')
      .replace(/^مسلسل\s+(?:ال)?مدبلج\s+/i, 'مسلسل ')
      .replace(/^مسلسل\s+(?:ال)?مترجم\s+/i, 'مسلسل ')
      .replace(
        /\s*(?:\(|\[)\s*(?:مترجم(?:ة)?|مدبلج(?:ة)?|كامل(?:ة)?|عربي|بالعربية|للعربية|HD|FHD|4K|حصري(?:اً|ا)?|\d+\s*(?:حلقة|حلقات))\s*(?:\)|\])\s*$/i,
        ''
      )
      .replace(
        /\s*(?:[-–—|•،,]+\s*)?(?:(?:في\s+)?\d+\s*(?:حلقة|حلقات)(?:\s+(?:ال)?كاملة?)?|(?:ال)?مترجم(?:ة)?\s+(?:للعربية|بالعربية|عربي|مصري|مصرية|مصريه|سوري|لبناني|خليجي|أردني|اردني|فصحى|بالفصحى|بالعامية)(?:\s+مباشرة)?|(?:ال)?مدبلج(?:ة)?\s+(?:للعربية|بالعربية|عربي|مصري|مصرية|مصريه|سوري|سورية|لبناني|خليجي|أردني|اردني|فصحى|بالفصحى|بالعامية)|(?:ال)?مترجم(?:ة)?\s+(?:ال)?كامل(?:ة)?\s+جميع\s+الحلقات(?:\s+(?:أونلاين|اونلاين|اون\s*لاين))?|(?:ال)?مدبلج(?:ة)?\s+(?:ال)?كامل(?:ة)?\s+جميع\s+الحلقات(?:\s+(?:أونلاين|اونلاين|اون\s*لاين))?|بالعربية|للعربية|جميع\s+الحلقات(?:\s+(?:أونلاين|اونلاين|اون\s*لاين))?|(?:ال)?كامل(?:ة)?\s+(?:أونلاين|اونلاين|اون\s*لاين|مجاناً|مجانا)|(?:أونلاين|اونلاين|اون\s*لاين)|بجودة\s+عالية|مجاناً|مجانا|حصري(?:اً|ا)?|(?:ال)?مترجم(?:ة)?|(?:ال)?مدبلج(?:ة)?|(?:ال)?كامل(?:ة)?|HD|FHD|4K|1080p|720p|480p)\s*$/i,
        ''
      )
      .replace(/\s+/g, ' ')
      .replace(/^[-–—|•،,\s]+|[-–—|•،,\s]+$/g, '')
      .trim();
    if (s === prev) break;
  }
  return s || String(raw || '').trim();
}

export function makeAflamSlug(title) {
  const cleaned = cleanSeoArabicTitle(title);
  const s = String(cleaned || title || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u0600-\u06ff-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 90)
    .replace(/-+$/g, '');
  return s.length >= 2 ? s : `drama-${Date.now()}`;
}

export function normalizeArabicTitleKey(title) {
  let s = String(title || '')
    .toLowerCase()
    .replace(/[\u064b-\u065f\u0670\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/\.(?:mp4|mkv|ts|webm|avi)$/i, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

  // Strip leading media prefixes
  s = s.replace(/^(?:مسلسل|فيلم|انمي|دراما|برنامج|وثائقي|series|movie|film|drama)\s+/gi, '');
  // Strip trailing noise tags
  s = s.replace(/\s+(?:مترجم|مترجمه|مدبلج|مدبلجه|كامل|كامله|اون\s*لاين|اونلاين|حصري|بجوده\s*عاليه|hd|fhd|4k|1080p|720p|480p|subbed|dubbed)$/gi, '');
  // Run once more in case of stacked prefixes/suffixes
  s = s.replace(/^(?:مسلسل|فيلم|انمي|دراما|series|movie|film|drama)\s+/gi, '');
  s = s.replace(/\s+(?:مترجم|مترجمه|مدبلج|مدبلجه|كامل|كامله|اون\s*لاين|اونلاين|hd|1080p|720p)$/gi, '');
  return s.replace(/\s+/g, ' ').trim();
}

export function extractVidaraCodeFromUrl(url) {
  let s = String(url || '').trim();
  while (true) {
    const m = s.match(/^https?:\/\/[^/]+\/(?:e|v|embed)\/(https?:\/\/.+)$/i);
    if (!m) break;
    s = m[1];
  }
  try {
    const parsed = new URL(s);
    if (!/vidara|vidra|vjobaio/i.test(parsed.hostname)) return '';
    const m = parsed.pathname.match(/^\/(?:e|v|embed)\/([A-Za-z0-9_-]+)/i);
    return m ? m[1] : '';
  } catch {
    return '';
  }
}

export function extractVoeCodeFromUrl(url) {
  const s = String(url || '').trim();
  try {
    const parsed = new URL(s);
    if (!/(^|\.)voe\.sx$|voe\./i.test(parsed.hostname)) return '';
    const m = parsed.pathname.match(/^\/(?:e|embed)\/([A-Za-z0-9_-]+)/i)
      || parsed.pathname.match(/^\/([A-Za-z0-9_-]+)/i);
    if (m && m[1] && !/^(?:api|upload|account|file|folder|settings)$/i.test(m[1])) {
      return m[1];
    }
  } catch {}
  return '';
}

export async function deleteFromAflam({
  siteUrl = 'https://aflam.fun',
  ingestKey,
  slug = '',
  seriesId = null,
  episodeId = null,
  signal = null,
  onLog = () => {},
} = {}) {
  const key = String(ingestKey || '').trim();
  const base = normalizeSiteUrl(siteUrl);
  if (!key) throw new Error('مفتاح INGEST_API_KEY غير مضبوط');
  const body = {};
  if (episodeId !== null && episodeId !== undefined) body.episodeId = Number(episodeId);
  else if (seriesId !== null && seriesId !== undefined) body.seriesId = Number(seriesId);
  else if (slug) body.slug = String(slug).trim();
  else throw new Error('حدد slug أو seriesId أو episodeId للحذف من aflam.fun');

  return enqueueAflamWrite(async () => {
    let res, text, cfRay;
    try {
      ({ res, text, cfRay } = await fetchAflamWithRetry(
        `${base}/api/ingest`,
        {
          method: 'DELETE',
          headers: {
            'content-type': 'application/json',
            'user-agent': UA,
            'x-ingest-key': key,
          },
          body: JSON.stringify(body),
        },
        { maxAttempts: 3, timeoutMs: 20000, signal }
      ));
    } catch (e) {
      if (signal && signal.aborted) throw new Error('تم الإلغاء');
      throw new Error(`تعذّر الوصول إلى ${base}: ${e.message}`);
    }
    let json = {};
    try { json = JSON.parse(text); } catch {}
    if (!res.ok || !json.ok) {
      throw new Error(`فشل الحذف من ${base}: ${json.error || `HTTP ${res.status}`}${cfRay ? ` (cf-ray: ${cfRay})` : ''}`);
    }
    onLog(`🗑 تم حذف العنصر المكرر من aflam.fun: ${slug || seriesId || episodeId}`);
    return json;
  });
}

export async function refreshAflamKvCache({
  siteUrl = 'https://aflam.fun',
  ingestKey,
  signal = null,
} = {}) {
  const key = String(ingestKey || '').trim();
  const base = normalizeSiteUrl(siteUrl);
  if (!key) return { ok: false, error: 'INGEST_API_KEY غير مضبوط' };
  try {
    const { res, text } = await fetchAflamWithRetry(
      `${base}/api/ingest/catalog`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'user-agent': UA,
          'x-ingest-key': key,
        },
        body: JSON.stringify({ action: 'refresh-kv' }),
      },
      { maxAttempts: 2, timeoutMs: 25000, signal }
    );
    let json = {};
    try { json = JSON.parse(text); } catch {}
    const quotaExceeded = Boolean(json.quotaExceeded || res.status === 503 || isD1QuotaExceededBody(text));
    return { ok: !!(res.ok && json.ok), quotaExceeded, ...json };
  } catch (e) {
    const msg = e.message || String(e);
    return { ok: false, quotaExceeded: /D1 المجانية|D1_ERROR|daily row/i.test(msg), error: msg };
  }
}

export async function fetchAllAflamCatalog({
  siteUrl = 'https://aflam.fun',
  ingestKey = '',
  includeEpisodes = true,
  concurrency = 4,
  signal = null,
  onProgress = null,
} = {}) {
  const base = normalizeSiteUrl(siteUrl);
  const key = String(ingestKey || '').trim();
  const cacheBust = Date.now();
  const seriesList = [];
  let totalReported = 0;
  let usedBulkCatalog = false;

  // Fast path: 10 requests via /api/ingest/catalog (direct D1, bundled episodes)
  if (key && includeEpisodes) {
    let page = 1;
    let bulkFailed = false;
    while (page <= 40) {
      if (signal && signal.aborted) throw new Error('تم الإلغاء');
      try {
        const { res, text } = await fetchAflamWithRetry(
          `${base}/api/ingest/catalog?page=${page}&limit=100&_t=${cacheBust}`,
          {
            headers: {
              'user-agent': UA,
              accept: 'application/json',
              'cache-control': 'no-cache',
              'x-ingest-key': key,
            },
          },
          { maxAttempts: 2, timeoutMs: 20000, signal }
        );
        if (res.status === 404 || res.status === 401 || !res.ok) {
          bulkFailed = true;
          break;
        }
        const json = JSON.parse(text);
        if (!json || !json.ok || !Array.isArray(json.items)) {
          bulkFailed = true;
          break;
        }
        if (json.total) totalReported = Number(json.total) || totalReported;
        seriesList.push(...json.items);
        if (onProgress) onProgress({ stage: 'series', fetched: seriesList.length, total: totalReported || seriesList.length });
        if (!json.hasMore || !json.items.length) break;
        page++;
      } catch (e) {
        if (signal && signal.aborted) throw new Error('تم الإلغاء');
        bulkFailed = true;
        break;
      }
    }
    if (!bulkFailed && seriesList.length > 0) {
      usedBulkCatalog = true;
    } else {
      seriesList.length = 0;
      totalReported = 0;
    }
  }

  if (!usedBulkCatalog) {
    let page = 1;
    while (page <= 40) {
      if (signal && signal.aborted) throw new Error('تم الإلغاء');
      const { res, text } = await fetchAflamWithRetry(
        `${base}/api/series?limit=50&page=${page}&fresh=1&_t=${cacheBust}`,
        {
          headers: { 'user-agent': UA, accept: 'application/json', 'cache-control': 'no-cache' },
        },
        { maxAttempts: 3, timeoutMs: 15000, signal }
      );
      if (!res.ok) throw new Error(`تعذّر جلب قائمة الأعمال من ${base} (HTTP ${res.status})`);
      const json = JSON.parse(text);
      const items = Array.isArray(json.items) ? json.items : (Array.isArray(json.series) ? json.series : []);
      if (json.total) totalReported = Number(json.total) || totalReported;
      seriesList.push(...items);
      if (onProgress) onProgress({ stage: 'series', fetched: seriesList.length, total: totalReported || seriesList.length });
      if (!json.hasMore || !items.length) break;
      page++;
    }
  }

  const bySlug = new Map();
  const byTitleKey = new Map();
  const publishedFilecodes = new Map();
  const publishedVoeFilecodes = new Map();
  const publishedEpisodeKeys = new Set();
  const publishedVoeEpisodeKeys = new Set();
  let totalEpisodes = 0;

  const indexSeriesEpisodes = (s, eps) => {
    const titleKey = normalizeArabicTitleKey(s.title_ar || s.slug);
    totalEpisodes += eps.length;
    for (const ep of eps) {
      const epNum = Number(ep.episode_number) || 1;
      if (titleKey) publishedEpisodeKeys.add(`${titleKey}#ep=${epNum}`);
      const urls = [];
      if (ep.hls_url) urls.push(ep.hls_url);
      if (Array.isArray(ep.servers)) {
        for (const sv of ep.servers) {
          if (sv && sv.url) urls.push(sv.url);
        }
      }
      for (const u of urls) {
        const fc = extractVidaraCodeFromUrl(u);
        if (fc && !publishedFilecodes.has(fc)) {
          publishedFilecodes.set(fc, { slug: s.slug, epNum, episodeId: ep.id, title_ar: s.title_ar });
        }
        const vc = extractVoeCodeFromUrl(u);
        if (vc && !publishedVoeFilecodes.has(vc)) {
          publishedVoeFilecodes.set(vc, { slug: s.slug, epNum, episodeId: ep.id, title_ar: s.title_ar });
          if (titleKey) publishedVoeEpisodeKeys.add(`${titleKey}#ep=${epNum}`);
        }
      }
    }
  };

  for (const s of seriesList) {
    if (!s || !s.slug) continue;
    if (!usedBulkCatalog) s.episodes = [];
    else if (!Array.isArray(s.episodes)) s.episodes = [];
    bySlug.set(s.slug, s);
    const key = normalizeArabicTitleKey(s.title_ar || s.slug);
    if (key) {
      if (!byTitleKey.has(key)) byTitleKey.set(key, []);
      byTitleKey.get(key).push(s);
    }
  }

  if (usedBulkCatalog) {
    for (const s of seriesList) {
      if (!s || !s.slug) continue;
      s.detailSeries = s;
      indexSeriesEpisodes(s, s.episodes || []);
    }
    if (onProgress) onProgress({ stage: 'episodes', done: seriesList.length, total: seriesList.length, totalEpisodes });
  } else if (includeEpisodes && seriesList.length > 0) {
    let cursor = 0;
    let done = 0;
    const safeConc = Math.min(4, Math.max(1, Number(concurrency) || 4));
    const workers = Array.from({ length: Math.min(safeConc, seriesList.length) }, async () => {
      while (cursor < seriesList.length) {
        if (signal && signal.aborted) throw new Error('تم الإلغاء');
        const idx = cursor++;
        const s = seriesList[idx];
        if (!s || !s.slug) continue;
        try {
          const { res, text } = await fetchAflamWithRetry(
            `${base}/api/series/${encodeURIComponent(s.slug)}?fresh=1&_t=${cacheBust}`,
            {
              headers: { 'user-agent': UA, accept: 'application/json', 'cache-control': 'no-cache' },
            },
            { maxAttempts: 2, timeoutMs: 15000, signal }
          );
          if (res.ok) {
            const detail = JSON.parse(text);
            const eps = Array.isArray(detail.episodes) ? detail.episodes : [];
            s.episodes = eps;
            s.detailSeries = detail.series || s;
            indexSeriesEpisodes(s, eps);
          }
        } catch {}
        done++;
        if (onProgress && (done % 10 === 0 || done === seriesList.length)) {
          onProgress({ stage: 'episodes', done, total: seriesList.length, totalEpisodes });
        }
      }
    });
    await Promise.all(workers);
  } else {
    totalEpisodes = seriesList.reduce((acc, s) => acc + (Number(s.total_episodes) || 0), 0);
  }

  return {
    ok: true,
    siteUrl: base,
    usedBulkCatalog,
    seriesList,
    totalSeries: seriesList.length,
    totalEpisodes,
    bySlug,
    byTitleKey,
    publishedFilecodes,
    publishedVoeFilecodes,
    publishedEpisodeKeys,
    publishedVoeEpisodeKeys,
  };
}

const AFLAM_CATEGORY_ALIASES = {
  'افلام اجنبي': 'أفلام أجنبي',
  'افلام اجنبية': 'أفلام أجنبي',
  'أفلام أجنبية': 'أفلام أجنبي',
  'افلام اجنبية 2025': 'أفلام أجنبي',
  'افلام اجنبية 2026': 'أفلام أجنبي',
  'افلام اجنبية مدبلجة': 'أفلام مدبلجة',
  'افلام مدبلجة': 'أفلام مدبلجة',
  'افلام عربي': 'أفلام عربي',
  'افلام عربية': 'أفلام عربي',
  'أفلام عربية': 'أفلام عربي',
  'افلام هندي': 'أفلام هندي',
  'افلام هندية': 'أفلام هندي',
  'أفلام هندية': 'أفلام هندي',
  'افلام اسيوي': 'أفلام آسيوي',
  'افلام اسيوية': 'أفلام آسيوي',
  'أفلام آسيوية': 'أفلام آسيوي',
  'افلام تركي': 'أفلام تركي',
  'افلام تركية': 'أفلام تركي',
  'أفلام تركية': 'أفلام تركي',
  'افلام انمي': 'أفلام أنمي',
  'افلام كرتون': 'أفلام كرتون',
  'أفلام أنيميشن': 'أفلام كرتون',
  'افلام انيميشن': 'أفلام كرتون',
  'افلام وثائقية': 'أفلام وثائقية',
  'مسلسلات اجنبي': 'مسلسلات أجنبي',
  'مسلسلات اجنبية': 'مسلسلات أجنبي',
  'مسلسلات أجنبية': 'مسلسلات أجنبي',
  'مسلسلات عربي': 'مسلسلات عربي',
  'مسلسلات عربية': 'مسلسلات عربي',
  'مسلسلات تركي': 'مسلسلات تركي',
  'مسلسلات تركية': 'مسلسلات تركي',
  'مسلسلات اسيوية': 'مسلسلات آسيوية',
  'مسلسلات أسيوي': 'مسلسلات آسيوية',
  'مسلسلات آسيوي': 'مسلسلات آسيوية',
  'مسلسلات هندي': 'مسلسلات هندي',
  'مسلسلات هندية': 'مسلسلات هندي',
  'مسلسلات كوري': 'كوري',
  'مسلسلات كورية': 'كوري',
  'مسلسل كوري': 'كوري',
  'مسلسلات صيني': 'صيني',
  'مسلسلات صينية': 'صيني',
  'مسلسل صيني': 'صيني',
  'مسلسلات انمي': 'مسلسلات أنمي',
  'مسلسلات كرتون': 'مسلسلات أنمي',
  'مسلسلات الأنميات': 'مسلسلات أنمي',
  'مسلسلات الانميات': 'مسلسلات أنمي',
  'مسلسلات رمضان 2026': 'مسلسلات رمضان',
  'مسلسلات رمضان 2025': 'مسلسلات رمضان',
  'برامج تلفزيونية - tv shows': 'برامج تلفزيونية',
  'عروض وحفلات': 'برامج تلفزيونية',
  'مصارعة': 'المصارعة الحرة',
  'wwe': 'المصارعة الحرة',
  'أفلام': 'فيلم',
  'افلام': 'فيلم',
  'مسلسلات': 'مسلسل',
};

const BUCKET_TO_AFLAM_CATEGORY = {
  'foreign-movies': 'أفلام أجنبي',
  'arabic-movies': 'أفلام عربي',
  'indian-movies': 'أفلام هندي',
  'asian-movies': 'أفلام آسيوي',
  'turkish-movies': 'أفلام تركي',
  'cartoon-movies': 'أفلام كرتون',
  'anime-movies': 'أفلام أنمي',
  'dubbed-movies': 'أفلام مدبلجة',
  'documentary-movies': 'أفلام وثائقية',
  'foreign-series': 'مسلسلات أجنبي',
  'arabic-series': 'مسلسلات عربي',
  'turkish-series': 'مسلسلات تركي',
  'asian-series': 'مسلسلات آسيوية',
  'indian-series': 'مسلسلات هندي',
  'anime-series': 'مسلسلات أنمي',
  'ramadan': 'مسلسلات رمضان',
  'tv-shows': 'برامج تلفزيونية',
  'wrestling': 'المصارعة الحرة',
};

const GENERIC_AFLAM_CATS = new Set(['فيلم', 'مسلسل', 'مسلسل مترجم', 'مسلسل مدبلج']);

export function mapCategoriesForAflam(rawCategories = [], title = '', bucketHint = '') {
  const rawList = Array.isArray(rawCategories) ? rawCategories : [];
  const cleaned = [];
  const seen = new Set();
  for (const raw of rawList) {
    const trimmed = String(raw || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 50);
    if (!trimmed || trimmed.length < 2) continue;
    const c = AFLAM_CATEGORY_ALIASES[trimmed] || AFLAM_CATEGORY_ALIASES[trimmed.toLowerCase()] || trimmed;
    if (seen.has(c)) continue;
    seen.add(c);
    cleaned.push(c);
    if (cleaned.length >= 20) break;
  }

  let primary = '';
  for (const pref of AFLAM_CATEGORIES) {
    const match = cleaned.find((c) => c === pref || c.replace(/\s+/g, ' ') === pref);
    if (match) {
      primary = match;
      break;
    }
  }

  const hintCat = BUCKET_TO_AFLAM_CATEGORY[String(bucketHint || '').trim().toLowerCase()] || '';
  if ((!primary || GENERIC_AFLAM_CATS.has(primary)) && hintCat) {
    primary = hintCat;
  }
  if (!primary || GENERIC_AFLAM_CATS.has(primary)) {
    const tStr = String(title || '').trim();
    if (/^(?:انمي|أنمي)\b/i.test(tStr)) primary = 'مسلسلات أنمي';
    else if (/رمضان/i.test(tStr) && /مسلسل/i.test(tStr)) primary = 'مسلسلات رمضان';
    else if (/^(?:فيلم|فلم)\b/i.test(tStr)) primary = primary || 'فيلم';
  }
  if (!primary) primary = cleaned[0] || 'مسلسل';

  const isMovie = primary === 'فيلم' || primary.startsWith('أفلام ');
  const isSpecialShow = primary === 'برامج تلفزيونية' || primary === 'المصارعة الحرة';
  const combined = `${rawList.join(' ')} ${cleaned.join(' ')} ${title || ''}`.toLowerCase();
  const audio_type = /مدبلج|dubbed/.test(combined) ? 'dubbed' : 'subbed';

  let tags = cleaned.filter((t) => {
    if (isMovie) {
      return !['مسلسل', 'مسلسل مترجم', 'مسلسل مدبلج', 'مترجم', 'مدبلج'].includes(t);
    }
    if (!isSpecialShow) {
      return t !== 'فيلم';
    }
    return true;
  });

  if (isMovie) {
    if (!tags.includes('فيلم')) tags.push('فيلم');
    if (audio_type === 'dubbed' && !tags.includes('أفلام مدبلجة')) tags.push('أفلام مدبلجة');
  } else if (!isSpecialShow) {
    if (!tags.includes('مسلسل')) tags.push('مسلسل');
  }

  if (!tags.includes(primary)) tags.unshift(primary);
  else {
    tags = [primary, ...tags.filter((t) => t !== primary)];
  }

  return {
    category: primary,
    tags: [...new Set(tags)].slice(0, 20),
    audio_type,
  };
}

function normalizeSiteUrl(siteUrl) {
  return String(siteUrl || 'https://aflam.fun').trim().replace(/\/+$/, '');
}

export async function testAflamConnection({ siteUrl = 'https://aflam.fun', ingestKey, signal = null } = {}) {
  const key = String(ingestKey || '').trim();
  const base = normalizeSiteUrl(siteUrl);
  if (!key) return { ok: false, error: 'أدخل مفتاح INGEST_API_KEY أولاً' };
  let res;
  try {
    res = await fetch(`${base}/api/ingest`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'user-agent': UA,
        'x-ingest-key': key,
      },
      body: JSON.stringify({}),
      signal: signal || AbortSignal.timeout(15000),
    });
  } catch (e) {
    if (signal && signal.aborted) return { ok: false, error: 'تم الإلغاء' };
    return {
      ok: false,
      error: `تعذّر الوصول إلى ${base} — تأكد من DNS أو تفعيل VPN/WARP.`,
    };
  }

  if (res.status === 401) {
    return { ok: false, error: 'مفتاح x-ingest-key (INGEST_API_KEY) غير صحيح' };
  }
  if (res.status === 400) {
    // 400 بعد تجاوز فحص المصادقة يعني أن المفتاح صحيح والاتصال جاهز
    return { ok: true, message: `الاتصال والمفتاح صحيحان وجاهزان للنشر على ${base} ✓` };
  }
  const text = await res.text().catch(() => '');
  return { ok: false, error: `استجابة غير متوقعة HTTP ${res.status}: ${text.slice(0, 160)}` };
}

export async function getAflamHealth({ siteUrl = 'https://aflam.fun', signal = null } = {}) {
  const base = normalizeSiteUrl(siteUrl);
  try {
    const { res, text, cfRay } = await fetchAflamWithRetry(
      `${base}/api/health?fresh=1`,
      { headers: { 'user-agent': UA, accept: 'application/json', 'cache-control': 'no-cache' } },
      { maxAttempts: 2, timeoutMs: 12000, signal }
    );
    let json = {};
    try { json = JSON.parse(text); } catch {}
    if (!res.ok || !json.ok) {
      return { ok: false, error: `HTTP ${res.status}: ${text.slice(0, 120)}`, cfRay };
    }
    const storageMode = String(json.storageMode || '');
    return {
      ok: true,
      backend: json.backend || (storageMode.startsWith('cloudflare') ? 'cloudflare-d1' : 'supabase'),
      storageMode,
      cfRay,
      seriesCount: Number(json.seriesCount) || 0,
      episodesCount: Number(json.episodesCount) || 0,
    };
  } catch (e) {
    if (signal && signal.aborted) return { ok: false, error: 'تم الإلغاء' };
    return { ok: false, error: `تعذّر الوصول إلى ${base}/api/health: ${e.message}` };
  }
}

export async function checkAflamSeoHealth({ siteUrl = 'https://aflam.fun', signal = null } = {}) {
  const base = normalizeSiteUrl(siteUrl);
  const issues = [];
  const fetchSafe = async (pathOrUrl, redirect = 'follow') => {
    const target = /^https?:\/\//i.test(pathOrUrl) ? pathOrUrl : `${base}${pathOrUrl}`;
    try {
      const res = await fetch(target, {
        headers: { 'user-agent': UA },
        redirect,
        signal: signal || AbortSignal.timeout(12000),
      });
      const contentType = res.headers?.get?.('content-type') || '';
      const location = res.headers?.get?.('location') || '';
      const cfRay = res.headers?.get?.('cf-ray') || '';
      const challenged = isCloudflareChallengeResponse(res, '');
      const text = contentType.startsWith('image/') ? '' : await res.text();
      return {
        ok: res.ok,
        status: res.status,
        text,
        contentType,
        location,
        cfRay,
        challenged: challenged || isCloudflareChallengeResponse(res, text),
      };
    } catch (e) {
      return { ok: false, status: 0, text: '', contentType: '', location: '', cfRay: '', challenged: false, error: e.message || String(e) };
    }
  };

  const [home, robots, sitemapIdx, sitemapXml, notFoundProbe, badCatProbe, badPageProbe, sitemapAr, feedXml, epSitemap, videoSm, healthRes] = await Promise.all([
    fetchSafe('/'),
    fetchSafe('/robots.txt'),
    fetchSafe('/sitemap-index.xml'),
    fetchSafe('/sitemap.xml'),
    fetchSafe('/watch/__seo-404-probe__', 'manual'),
    fetchSafe('/category/nonexistent-seo-probe-404', 'manual'),
    fetchSafe('/latest?page=99999', 'manual'),
    fetchSafe('/sitemap-ar.xml'),
    fetchSafe('/feed.xml'),
    fetchSafe('/sitemap-episodes-ar.xml'),
    fetchSafe('/video-sitemap.xml'),
    fetchSafe('/api/health?fresh=1'),
  ]);

  // 0. Cloudflare challenge & backend health
  let cfStorageMode = '';
  let cfActive = Boolean(home.cfRay || healthRes.cfRay);
  if (home.challenged) issues.push('الرئيسية محجوبة بتحدّي Cloudflare WAF');
  if (sitemapIdx.challenged) issues.push('sitemap-index.xml محجوب بتحدّي Cloudflare WAF');
  if (healthRes.ok) {
    try {
      const hj = JSON.parse(healthRes.text);
      cfStorageMode = String(hj.storageMode || '');
      if (cfStorageMode.startsWith('cloudflare')) cfActive = true;
    } catch {}
  }

  // 1. Homepage SEO meta + og:image check
  let title = '';
  let homeOk = false;
  let ogOk = false;
  if (!home.ok || home.challenged) {
    issues.push(`الرئيسية (HTTP ${home.status || home.error})`);
  } else {
    title = ((home.text.match(/<title[^>]*>([^<]*)<\/title>/i) || [])[1] || '').trim();
    const hasDesc = /<meta[^>]*name=["']description["'][^>]*content=["'][^"']+["']/i.test(home.text);
    const hasCanon = /<link[^>]*rel=["']canonical["'][^>]*href=["']https?:\/\/[^"']+["']/i.test(home.text);
    const ogMatch = home.text.match(/<meta[^>]*property=["']og:image["'][^>]*content=["']([^"']+)["']/i)
      || home.text.match(/<meta[^>]*content=["']([^"']+)["'][^>]*property=["']og:image["']/i);
    const ogUrl = ogMatch ? ogMatch[1].replace(/&amp;/g, '&') : '';
    if (!title) issues.push('عنوان <title> مفقود في الرئيسية');
    if (!hasDesc) issues.push('meta description مفقود في الرئيسية');
    if (!hasCanon) issues.push('canonical مفقود في الرئيسية');
    if (!ogUrl) {
      issues.push('og:image مفقود في الرئيسية');
    } else {
      const ogProbe = await fetchSafe(ogUrl, 'manual');
      if (ogProbe.status === 200 && ogProbe.contentType.startsWith('image/')) {
        ogOk = true;
      } else if (ogProbe.status >= 300 && ogProbe.status < 400 && /icon-512\.png/i.test(ogProbe.location)) {
        issues.push('og:image في الرئيسية يعيد التوجيه إلى icon-512.png الصغير بدلاً من بانر 1200x630');
      } else {
        issues.push(`og:image في الرئيسية غير صالح (HTTP ${ogProbe.status} ${ogProbe.contentType || ogProbe.location})`);
      }
    }
    homeOk = Boolean(title && hasDesc && hasCanon && ogUrl);
  }

  // 2. robots.txt check
  let robotsOk = false;
  if (!robots.ok) {
    issues.push(`robots.txt (HTTP ${robots.status || robots.error})`);
  } else {
    const blocksAll = /^Disallow:\s*\/\s*$/im.test(robots.text);
    const sitemapLines = robots.text.match(/^Sitemap:\s*\S+/gim) || [];
    const hasIndexLine = /^Sitemap:\s*https?:\/\/\S+sitemap-index\.xml/im.test(robots.text);
    if (blocksAll) issues.push('robots.txt يمنع الفهرسة بالكامل (Disallow: /)');
    if (!hasIndexLine) issues.push('robots.txt لا يحتوي على رابط sitemap-index.xml');
    if (sitemapLines.length > 1) issues.push('robots.txt يحتوي على أكثر من رابط Sitemap (يفضل الاكتفاء بـ sitemap-index.xml)');
    robotsOk = !blocksAll && hasIndexLine;
  }

  // 3. sitemap-index.xml, sitemap.xml, feed.xml & sitemap-episodes-ar.xml check
  let sitemapCount = 0;
  let sitemapOk = false;
  if (!sitemapIdx.ok || sitemapIdx.challenged) {
    issues.push(`sitemap-index.xml (HTTP ${sitemapIdx.status || sitemapIdx.error})`);
  } else {
    const hasIndexTag = /<sitemapindex[\s>]/i.test(sitemapIdx.text);
    sitemapCount = (sitemapIdx.text.match(/<loc>/gi) || []).length;
    if (!hasIndexTag || sitemapCount < 1) issues.push('sitemap-index.xml فارغ أو غير صالح');
    sitemapOk = hasIndexTag && sitemapCount >= 1;
  }
  const sitemapXmlOk = sitemapXml.ok && /<sitemapindex[\s>]/i.test(sitemapXml.text);
  if (!sitemapXmlOk) {
    issues.push(`sitemap.xml غير صالح أو لا يرجع sitemapindex (HTTP ${sitemapXml.status || sitemapXml.error})`);
  }
  const feedOk = feedXml.ok && /<rss[\s>]/i.test(feedXml.text);
  if (!feedOk) {
    issues.push(`feed.xml غير صالح (HTTP ${feedXml.status || feedXml.error})`);
  } else {
    const feedTitles = [...feedXml.text.matchAll(/<item>[\s\S]*?<title>([\s\S]*?)<\/title>/gi)].map((m) => m[1]);
    const dupTitles = feedTitles.filter((t) => /(مترجم.*مترجم|مدبلج.*مدبلج|كامل.*كامل|مسلسل.*مسلسل|فيلم.*فيلم)/.test(t));
    if (dupTitles.length > 0) {
      issues.push(`توجد ${dupTitles.length} عناوين مكررة الكلمات داخل feed.xml`);
    }
  }
  const episodesSitemapOk = epSitemap.ok && /<urlset[\s>]/i.test(epSitemap.text);
  if (!episodesSitemapOk) {
    issues.push(`sitemap-episodes-ar.xml غير صالح (HTTP ${epSitemap.status || epSitemap.error})`);
  }
  const videoSitemapOk = videoSm.ok && /<urlset[\s>]/i.test(videoSm.text);
  if (!videoSitemapOk) {
    issues.push(`video-sitemap.xml غير صالح (HTTP ${videoSm.status || videoSm.error})`);
  }

  // 4. Soft-404 check (watch, unknown category, out-of-range pagination)
  const watch404Ok = notFoundProbe.status === 404;
  const cat404Ok = badCatProbe.status === 404;
  const page404Ok = badPageProbe.status === 404;
  const notFoundOk = watch404Ok && cat404Ok && page404Ok;
  if (!watch404Ok) {
    issues.push(`الصفحات غير الموجودة ترجع HTTP ${notFoundProbe.status} بدلاً من 404 (Soft-404)`);
  }
  if (!cat404Ok) {
    issues.push(`التصنيف غير الموجود يرجع HTTP ${badCatProbe.status} بدلاً من 404 (Soft-404)`);
  }
  if (!page404Ok) {
    issues.push(`صفحة الترقيم الفارغة (?page=99999) ترجع HTTP ${badPageProbe.status} بدلاً من 404 (Soft-404)`);
  }

  // 5. Sample watch page VideoObject & title duplicate check
  let videoSchemaOk = true;
  if (sitemapAr.ok) {
    const watchMatch = sitemapAr.text.match(/<loc>(https?:\/\/[^<]+\/watch\/[^<]+)<\/loc>/i);
    if (watchMatch && watchMatch[1]) {
      const samplePage = await fetchSafe(watchMatch[1]);
      if (samplePage.ok) {
        const wTitle = ((samplePage.text.match(/<title[^>]*>([^<]*)<\/title>/i) || [])[1] || '').trim();
        if (/(مترجم.*مترجم|مدبلج.*مدبلج)/.test(wTitle)) {
          issues.push(`عنوان صفحة المشاهدة يحتوي على كلمات مكررة: ${wTitle.slice(0, 60)}`);
        }
        const ldBlocks = [...samplePage.text.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
        for (const raw of ldBlocks) {
          if (/"@type"\s*:\s*"VideoObject"/.test(raw) && /"contentUrl"\s*:\s*"https?:\/\/[^"]*(?:vidara|voe\.sx|mixdrop|dood|\/e\/|\/embed\/)[^"]*"/i.test(raw)) {
            videoSchemaOk = false;
            issues.push('VideoObject.contentUrl يحتوي على صفحة مشغل HTML بدلاً من رابط فيديو مباشر');
            break;
          }
        }
      }
    }
  }

  return {
    ok: homeOk && ogOk && robotsOk && sitemapOk && sitemapXmlOk && feedOk && episodesSitemapOk && videoSitemapOk && notFoundOk && videoSchemaOk && !home.challenged && !sitemapIdx.challenged && issues.length === 0,
    homeOk,
    ogOk,
    robotsOk,
    sitemapOk,
    sitemapXmlOk,
    feedOk,
    episodesSitemapOk,
    videoSitemapOk,
    notFoundOk,
    videoSchemaOk,
    cloudflare: {
      active: cfActive,
      storageMode: cfStorageMode,
      ray: healthRes.cfRay || home.cfRay || '',
    },
    title,
    sitemapCount,
    issues,
  };
}

export async function verifyAflamPublished({
  siteUrl = 'https://aflam.fun',
  slug,
  epNum = null,
  embedUrl = '',
  status = 'published',
  signal = null,
  onLog = () => {},
} = {}) {
  const base = normalizeSiteUrl(siteUrl);
  const safeSlug = String(slug || '').trim();
  if (!safeSlug) return { ok: false, verified: false, error: 'slug مفقود للتحقق' };
  const seriesUrl = `${base}/watch/${encodeURIComponent(safeSlug)}`;

  if (status === 'draft') {
    onLog('🔍 تم النشر كمسودة (Draft) — لن تظهر في المسارات العامة، تم التخطي من التحقق العام.');
    return { ok: true, verified: true, mode: 'draft', seriesUrl };
  }

  let lastErr = '';
  let seriesObj = null;
  let episodes = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const bust = `fresh=1&_t=${Date.now()}`;
    let data = null;
    try {
      const { res, text } = await fetchAflamWithRetry(
        `${base}/api/series/${encodeURIComponent(safeSlug)}?${bust}`,
        { headers: { 'user-agent': UA, accept: 'application/json', 'cache-control': 'no-cache' } },
        { maxAttempts: 2, timeoutMs: 12000, signal }
      );
      if (res.status === 200) {
        data = JSON.parse(text);
      } else {
        lastErr = `HTTP ${res.status}`;
      }
    } catch (e) {
      if (signal && signal.aborted) return { ok: false, verified: false, error: 'تم الإلغاء' };
      lastErr = e.message;
    }

    if (data) {
      const candidateSeries = data.series || data;
      if (!candidateSeries || candidateSeries.slug !== safeSlug) {
        return { ok: false, verified: false, error: `البيانات العائدة من ${base} لا تطابق الـ slug: ${safeSlug}` };
      }
      seriesObj = candidateSeries;
      episodes = Array.isArray(data.episodes) ? data.episodes : null;

      if (epNum !== null && epNum !== undefined && !episodes) {
        try {
          const { res: epRes, text: epText } = await fetchAflamWithRetry(
            `${base}/api/series/${encodeURIComponent(safeSlug)}/episodes?${bust}`,
            { headers: { 'user-agent': UA, accept: 'application/json', 'cache-control': 'no-cache' } },
            { maxAttempts: 2, timeoutMs: 12000, signal }
          );
          if (epRes.ok) {
            const epJson = JSON.parse(epText);
            if (Array.isArray(epJson)) episodes = epJson;
            else if (Array.isArray(epJson.episodes)) episodes = epJson.episodes;
            else if (Array.isArray(epJson.items)) episodes = epJson.items;
          }
        } catch (e) {
          if (signal && signal.aborted) return { ok: false, verified: false, error: 'تم الإلغاء' };
        }
      }

      if (epNum === null || epNum === undefined) break;
      const foundEp = Array.isArray(episodes)
        ? episodes.find((ep) => Number(ep.episode_number) === Number(epNum))
        : null;
      if (foundEp) break;
      lastErr = `المسلسل موجود لكن الحلقة ${epNum} غير ظاهرة بعد على ${base}`;
    }

    if (attempt < 2) await sleepAbort(attempt === 0 ? 700 : 1600, signal);
  }

  if (!seriesObj) {
    return { ok: false, verified: false, error: `تعذّر التحقق من وجود العمل على ${base} (${lastErr})` };
  }

  if (epNum !== null && epNum !== undefined) {
    const targetEp = Array.isArray(episodes)
      ? episodes.find((ep) => Number(ep.episode_number) === Number(epNum))
      : null;
    if (!targetEp) {
      return {
        ok: false,
        verified: false,
        error: `المسلسل موجود لكن الحلقة ${epNum} غير ظاهرة بعد على ${base}`,
      };
    }
    const serverUrls = Array.isArray(targetEp.servers) ? targetEp.servers.map((sv) => sv && sv.url).filter(Boolean) : [];
    const hasUrl = Boolean(targetEp.hls_url || serverUrls.length);
    if (!hasUrl) {
      return {
        ok: false,
        verified: false,
        error: `الحلقة ${epNum} موجودة بدون رابط تشغيل على ${base}`,
      };
    }
    if (embedUrl && targetEp.hls_url !== embedUrl && !serverUrls.includes(embedUrl)) {
      onLog(`⚠ تنبيه: رابط المشاهدة في الحلقة ${epNum} مختلف عن embedUrl المرفوع، لكن الرابط موجود ويعمل.`);
    }
  }

  onLog(`🔍 تم التأكد من وجود العمل${epNum !== null && epNum !== undefined ? ` والحلقة ${epNum}` : ''} على aflam.fun ✓`);
  return {
    ok: true,
    verified: true,
    seriesUrl,
    episodesCount: Array.isArray(episodes) ? episodes.length : (Number(seriesObj.total_episodes) || 0),
  };
}

export async function publishToAflam({
  siteUrl = 'https://aflam.fun',
  ingestKey,
  series,
  episode = null,
  episodes = null,
  updateSeriesMetadata = true,
  status = 'published',
  signal = null,
  onLog = () => {},
} = {}) {
  const key = String(ingestKey || '').trim();
  const base = normalizeSiteUrl(siteUrl);
  if (!key) throw new Error('مفتاح INGEST_API_KEY غير مضبوط');
  if (!series || !series.title_ar) throw new Error('بيانات المسلسل ناقصة (title_ar)');

  const cleanTitleAr = cleanSeoArabicTitle(series.title_ar) || String(series.title_ar).trim();
  const slug = series.slug
    ? String(series.slug).trim().toLowerCase().replace(/[^a-z0-9\u0600-\u06ff-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 140)
    : makeAflamSlug(cleanTitleAr);
  const mapped = mapCategoriesForAflam(series.tags || series.categories || [], cleanTitleAr);
  const category = series.category || mapped.category;
  const tags = Array.isArray(series.tags) && series.tags.length ? series.tags : mapped.tags;
  if (!tags.includes(category)) tags.unshift(category);

  const hasArabicText = (v) => /[\u0600-\u06ff]/.test(String(v || ''));
  const rawTitleEn = String(series.title_en || '').trim();
  const safeTitleEn = rawTitleEn && !hasArabicText(rawTitleEn) ? rawTitleEn.slice(0, 200) : '';
  const rawSynEn = String(series.synopsis_en || '').trim();
  const safeSynEn = rawSynEn && !hasArabicText(rawSynEn) ? rawSynEn.slice(0, 5000) : '';
  const audioType = series.audio_type === 'dubbed' ? 'dubbed' : mapped.audio_type;
  const rawYear = Number(series.year) || new Date().getFullYear();
  const yearVal = Math.max(1980, Math.min(2035, Math.round(rawYear)));
  const rawRating = Number(series.rating);
  const safeRating = Number.isFinite(rawRating) && rawRating >= 1 && rawRating <= 10
    ? Math.round(rawRating * 10) / 10
    : undefined;
  let finalSynAr = String(series.synopsis_ar || '').trim().slice(0, 5000);
  if (finalSynAr.length < 60) {
    const versionWord = audioType === 'dubbed' ? 'مدبلج' : 'مترجم';
    finalSynAr = `مشاهدة ${cleanTitleAr} ${versionWord} كامل أونلاين بجودة عالية على منصة أفلام (${yearVal}) ضمن تصنيف ${category}، متاح للمشاهدة المتصلة عبر سيرفرات سريعة مع دعم الترجمة الذكية.`;
  }

  const payload = {
    series: {
      slug,
      title_ar: cleanTitleAr.slice(0, 200),
      title_en: safeTitleEn,
      synopsis_ar: finalSynAr,
      synopsis_en: safeSynEn,
      poster_url: String(series.poster_url || '').trim(),
      backdrop_url: String(series.backdrop_url || series.poster_url || '').trim(),
      category: String(category).slice(0, 60),
      tags: tags.slice(0, 20),
      audio_type: audioType,
      status: status === 'draft' ? 'draft' : 'published',
      year: yearVal,
      ...(safeRating !== undefined ? { rating: safeRating } : {}),
    },
    updateSeriesMetadata: !!updateSeriesMetadata,
  };

function sanitizeEmbedUrl(u) {
  let s = String(u || '').trim();
  while (true) {
    const m = s.match(/^https?:\/\/[^/]+\/(?:e|v|embed)\/(https?:\/\/.+)$/i);
    if (!m) break;
    s = m[1];
  }
  return s;
}

function normalizeEpisodeMedia(ep) {
  if (!ep || typeof ep !== 'object') return ep;
  const out = { ...ep };
  if (out.hls_url) out.hls_url = sanitizeEmbedUrl(out.hls_url);
  if (out.subtitle_ar_url) out.subtitle_ar_url = String(out.subtitle_ar_url).trim();
  if (out.subtitle_en_url) out.subtitle_en_url = String(out.subtitle_en_url).trim();
  if (Array.isArray(out.servers)) {
    out.servers = out.servers.map((sv) =>
      sv && typeof sv === 'object' && sv.url ? { ...sv, url: sanitizeEmbedUrl(sv.url) } : sv,
    );
  }
  return out;
}

  const normalizedEpisodes = Array.isArray(episodes) && episodes.length
    ? episodes.map(normalizeEpisodeMedia)
    : null;
  const normalizedEpisode = episode ? normalizeEpisodeMedia(episode) : null;
  if (normalizedEpisodes) payload.episodes = normalizedEpisodes;
  else if (normalizedEpisode) payload.episode = normalizedEpisode;

  onLog(`🚀 جاري النشر على ${base} (تصنيف: ${payload.series.category} | الوسوم: ${payload.series.tags.join(', ')}${payload.series.synopsis_ar ? ' | وصف AR✓' : ''}${payload.series.synopsis_en ? ' | وصف EN✓' : ''})...`);

  return enqueueAflamWrite(async () => {
    let res, text, cfRay;
    try {
      ({ res, text, cfRay } = await fetchAflamWithRetry(
        `${base}/api/ingest`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'user-agent': UA,
            'x-ingest-key': key,
          },
          body: JSON.stringify(payload),
        },
        { maxAttempts: 3, timeoutMs: 30000, signal }
      ));
    } catch (e) {
      if (signal && signal.aborted) throw new Error('تم الإلغاء');
      throw new Error(`تعذّر الوصول إلى ${base}: ${e.message}`);
    }

    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(`رد غير متوقع من ${base} (HTTP ${res.status}${cfRay ? ` cf-ray: ${cfRay}` : ''}): ${text.slice(0, 200)}`);
    }
    if (!res.ok || !json.ok) {
      throw new Error(`فشل النشر على ${base}: ${json.error || `HTTP ${res.status}`}${cfRay ? ` (cf-ray: ${cfRay})` : ''}`);
    }

    const finalSlug = (json.series && json.series.slug) || slug;
    const seriesUrl = `${base}/watch/${encodeURIComponent(finalSlug)}`;
    onLog(`✅ تم النشر على aflam.fun: ${seriesUrl}`);
    return {
      ok: true,
      slug: finalSlug,
      seriesUrl,
      category: payload.series.category,
      tags: payload.series.tags,
      audio_type: payload.series.audio_type,
      episodesUpserted: json.episodesUpserted || 0,
      publishedAt: Date.now(),
    };
  });
}
