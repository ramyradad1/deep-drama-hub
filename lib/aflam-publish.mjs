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

export function cleanSeoArabicTitle(raw) {
  let s = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  for (let i = 0; i < 6; i++) {
    const prev = s;
    s = s
      .replace(/^(?:مشاهدة\s+و\s*تحميل|مشاهدة|مشاهده|تحميل)\s+/i, '')
      .replace(/^(?:مسلسل\s+){2,}/i, 'مسلسل ')
      .replace(/^(?:فيلم\s+){2,}/i, 'فيلم ')
      .replace(/^مسلسل\s+المدبلج\s+/i, 'مسلسل ')
      .replace(
        /\s*(?:[-–—|•،,]+\s*)?(?:مترجم(?:ة)?\s+كامل(?:ة)?\s+جميع\s+الحلقات(?:\s+(?:أونلاين|اونلاين|اون\s*لاين))?|مدبلج(?:ة)?\s+كامل(?:ة)?\s+جميع\s+الحلقات(?:\s+(?:أونلاين|اونلاين|اون\s*لاين))?|مترجم(?:ة)?\s+كامل(?:ة)?\s+(?:أونلاين|اونلاين|اون\s*لاين|مجاناً|مجانا)|مدبلج(?:ة)?\s+كامل(?:ة)?\s+(?:أونلاين|اونلاين|اون\s*لاين|مجاناً|مجانا)|جميع\s+الحلقات(?:\s+(?:أونلاين|اونلاين|اون\s*لاين))?|كامل(?:ة)?\s+(?:أونلاين|اونلاين|اون\s*لاين|مجاناً|مجانا)|(?:أونلاين|اونلاين|اون\s*لاين)|بجودة\s+عالية|مجاناً|مجانا|حصري(?:اً|ا)?)\s*$/i,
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

  let res;
  try {
    res = await fetch(`${base}/api/ingest`, {
      method: 'DELETE',
      headers: {
        'content-type': 'application/json',
        'user-agent': UA,
        'x-ingest-key': key,
      },
      body: JSON.stringify(body),
      signal: signal || AbortSignal.timeout(20000),
    });
  } catch (e) {
    if (signal && signal.aborted) throw new Error('تم الإلغاء');
    throw new Error(`تعذّر الوصول إلى ${base}: ${e.message}`);
  }
  const text = await res.text();
  let json = {};
  try { json = JSON.parse(text); } catch {}
  if (!res.ok || !json.ok) {
    throw new Error(`فشل الحذف من ${base}: ${json.error || `HTTP ${res.status}`}`);
  }
  onLog(`🗑 تم حذف العنصر المكرر من aflam.fun: ${slug || seriesId || episodeId}`);
  return json;
}

export async function fetchAllAflamCatalog({
  siteUrl = 'https://aflam.fun',
  includeEpisodes = true,
  concurrency = 6,
  signal = null,
  onProgress = null,
} = {}) {
  const base = normalizeSiteUrl(siteUrl);
  const cacheBust = Date.now();
  const seriesList = [];
  let page = 1;
  let totalReported = 0;

  while (page <= 40) {
    if (signal && signal.aborted) throw new Error('تم الإلغاء');
    const res = await fetch(`${base}/api/series?limit=50&page=${page}&fresh=1&_t=${cacheBust}`, {
      headers: { 'user-agent': UA, accept: 'application/json', 'cache-control': 'no-cache' },
      signal: signal || AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`تعذّر جلب قائمة الأعمال من ${base} (HTTP ${res.status})`);
    const json = await res.json();
    const items = Array.isArray(json.items) ? json.items : (Array.isArray(json.series) ? json.series : []);
    if (json.total) totalReported = Number(json.total) || totalReported;
    seriesList.push(...items);
    if (onProgress) onProgress({ stage: 'series', fetched: seriesList.length, total: totalReported || seriesList.length });
    if (!json.hasMore || !items.length) break;
    page++;
  }

  const bySlug = new Map();
  const byTitleKey = new Map();
  const publishedFilecodes = new Map();
  const publishedVoeFilecodes = new Map();
  const publishedEpisodeKeys = new Set();
  const publishedVoeEpisodeKeys = new Set();
  let totalEpisodes = 0;

  for (const s of seriesList) {
    if (!s || !s.slug) continue;
    s.episodes = [];
    bySlug.set(s.slug, s);
    const key = normalizeArabicTitleKey(s.title_ar || s.slug);
    if (key) {
      if (!byTitleKey.has(key)) byTitleKey.set(key, []);
      byTitleKey.get(key).push(s);
    }
  }

  if (includeEpisodes && seriesList.length > 0) {
    let cursor = 0;
    let done = 0;
    const workers = Array.from({ length: Math.min(Math.max(1, concurrency), seriesList.length) }, async () => {
      while (cursor < seriesList.length) {
        if (signal && signal.aborted) throw new Error('تم الإلغاء');
        const idx = cursor++;
        const s = seriesList[idx];
        if (!s || !s.slug) continue;
        try {
          const res = await fetch(`${base}/api/series/${encodeURIComponent(s.slug)}?fresh=1&_t=${cacheBust}`, {
            headers: { 'user-agent': UA, accept: 'application/json', 'cache-control': 'no-cache' },
            signal: signal || AbortSignal.timeout(15000),
          });
          if (res.ok) {
            const detail = await res.json();
            const eps = Array.isArray(detail.episodes) ? detail.episodes : [];
            s.episodes = eps;
            s.detailSeries = detail.series || s;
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
    const res = await fetch(`${base}/api/health`, {
      headers: { 'user-agent': UA, accept: 'application/json' },
      signal: signal || AbortSignal.timeout(10000),
    });
    const text = await res.text();
    let json = {};
    try { json = JSON.parse(text); } catch {}
    if (!res.ok || !json.ok) {
      return { ok: false, error: `HTTP ${res.status}: ${text.slice(0, 120)}` };
    }
    return {
      ok: true,
      storageMode: json.storageMode || '',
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
        signal: signal || AbortSignal.timeout(10000),
      });
      const text = await res.text();
      return { ok: res.ok, status: res.status, text };
    } catch (e) {
      return { ok: false, status: 0, text: '', error: e.message || String(e) };
    }
  };

  const [home, robots, sitemapIdx, sitemapXml, notFoundProbe, sitemapAr] = await Promise.all([
    fetchSafe('/'),
    fetchSafe('/robots.txt'),
    fetchSafe('/sitemap-index.xml'),
    fetchSafe('/sitemap.xml'),
    fetchSafe('/watch/__seo-404-probe__', 'manual'),
    fetchSafe('/sitemap-ar.xml'),
  ]);

  // 1. Homepage SEO meta check
  let title = '';
  let homeOk = false;
  if (!home.ok) {
    issues.push(`الرئيسية (HTTP ${home.status || home.error})`);
  } else {
    title = ((home.text.match(/<title[^>]*>([^<]*)<\/title>/i) || [])[1] || '').trim();
    const hasDesc = /<meta[^>]*name=["']description["'][^>]*content=["'][^"']+["']/i.test(home.text);
    const hasCanon = /<link[^>]*rel=["']canonical["'][^>]*href=["']https?:\/\/[^"']+["']/i.test(home.text);
    const hasOg = /<meta[^>]*property=["']og:image["'][^>]*content=["']https?:\/\/[^"']+["']/i.test(home.text);
    if (!title) issues.push('عنوان <title> مفقود في الرئيسية');
    if (!hasDesc) issues.push('meta description مفقود في الرئيسية');
    if (!hasCanon) issues.push('canonical مفقود في الرئيسية');
    if (!hasOg) issues.push('og:image مفقود في الرئيسية');
    homeOk = Boolean(title && hasDesc && hasCanon && hasOg);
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

  // 3. sitemap-index.xml & sitemap.xml check
  let sitemapCount = 0;
  let sitemapOk = false;
  if (!sitemapIdx.ok) {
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

  // 4. Soft-404 check
  const notFoundOk = notFoundProbe.status === 404;
  if (!notFoundOk) {
    issues.push(`الصفحات غير الموجودة ترجع HTTP ${notFoundProbe.status} بدلاً من 404 (Soft-404)`);
  }

  // 5. Sample watch page VideoObject check (ensure no HTML embed player in contentUrl)
  let videoSchemaOk = true;
  if (sitemapAr.ok) {
    const watchMatch = sitemapAr.text.match(/<loc>(https?:\/\/[^<]+\/watch\/[^<]+)<\/loc>/i);
    if (watchMatch && watchMatch[1]) {
      const samplePage = await fetchSafe(watchMatch[1]);
      if (samplePage.ok) {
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
    ok: homeOk && robotsOk && sitemapOk && sitemapXmlOk && notFoundOk && videoSchemaOk,
    homeOk,
    robotsOk,
    sitemapOk,
    sitemapXmlOk,
    notFoundOk,
    videoSchemaOk,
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
  for (let attempt = 0; attempt < 2; attempt++) {
    const bust = `fresh=1&_t=${Date.now()}`;
    let data = null;
    try {
      const res = await fetch(`${base}/api/series/${encodeURIComponent(safeSlug)}?${bust}`, {
        headers: { 'user-agent': UA, accept: 'application/json', 'cache-control': 'no-cache' },
        signal: signal || AbortSignal.timeout(12000),
      });
      if (res.status === 200) {
        data = await res.json();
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
          const epRes = await fetch(`${base}/api/series/${encodeURIComponent(safeSlug)}/episodes?${bust}`, {
            headers: { 'user-agent': UA, accept: 'application/json', 'cache-control': 'no-cache' },
            signal: signal || AbortSignal.timeout(12000),
          });
          if (epRes.ok) {
            const epJson = await epRes.json();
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

    if (attempt === 0) await new Promise((r) => setTimeout(r, 800));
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

  let res;
  try {
    res = await fetch(`${base}/api/ingest`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'user-agent': UA,
        'x-ingest-key': key,
      },
      body: JSON.stringify(payload),
      signal: signal || AbortSignal.timeout(30000),
    });
  } catch (e) {
    if (signal && signal.aborted) throw new Error('تم الإلغاء');
    throw new Error(`تعذّر الوصول إلى ${base}: ${e.message}`);
  }

  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`رد غير متوقع من ${base} (HTTP ${res.status}): ${text.slice(0, 200)}`);
  }
  if (!res.ok || !json.ok) {
    throw new Error(`فشل النشر على ${base}: ${json.error || `HTTP ${res.status}`}`);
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
}
