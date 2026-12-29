/**
 * lib/arabseed.mjs — سحب كتالوج عرب سيد / ماي سيد (MySeed / ArabSeed)
 * يدعم الاكتشاف التلقائي للنطاق الفعّال (myseed.sbs / asd.homes / arabseed.ink / arabsed.watch)،
 * وحل تصنيفات ووردبريس ديناميكياً، واستبعاد غير المرئي (أغاني/برامج/ألعاب)،
 * وسحب سيرفرات 1080p و 720p عبر AJAX وفك روابط m.myseed.pics Base64 تلقائياً.
 */

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export const ARABSEED_DOMAINS = [
  'myseed.sbs',
  'asd.homes',
  'arabseed.ink',
  'arabseed.tv',
  'arabseed.onl',
  'arabseed.ws',
  'arabseed.top',
  'arabsed.watch',
  'arabseeds.watch',
  'arabseed.show',
  'arabseed.cc',
  'arabseed.fit',
  'arabseed.bar',
  'arabseed.wine',
  'arabseed-tv.com',
];

const ACTIVE_ARABSEED_CANDIDATES = [
  'https://myseed.sbs',
  'https://asd.homes',
  'https://arabseed.ink',
  'https://arabsed.watch',
];

const NON_VIDEO_CAT_RE =
  /أغاني|اغاني|songs?|كليبات|برامج\s*كمبيوتر|pc-programs|العاب|ألعاب|games?|موبايلات|mobile|رياضه/i;

const NON_VIDEO_TITLE_RE =
  /^(?:ألبوم|البوم|أغنية|اغنية|اغنيه|كليب|لعبة|لعبه|برنامج\s+كمبيوتر|تطبيق\s+أندرويد)\b/i;

const FILM_CAT_IDS = [
  2195, 325393, 3726, 5025, 3482, 3304, 325394, 136791, 19530,
  109, 151, 2121, 4535, 2256, 2472, 2215, 8237, 28079,
  134, 377, 2592, 551, 2862, 1160, 82398,
];

const SERIES_CAT_IDS = [
  4, 4257, 2925, 2496, 136792, 516323, 460072, 72239, 25308,
  136, 8, 2318, 2510, 2277, 10234, 26816, 42204, 62297, 62286, 62806,
  34, 2, 1428, 3953, 4335, 81708,
];

const ACTIVE_BASE_TTL_MS = 30 * 60 * 1000;
let cachedActiveBase = '';
let cachedActiveBaseAt = 0;

const CAT_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const wpCategoriesCache = new Map();

function decodeEntities(str) {
  return String(str || '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&ndash;|&#8211;/g, '–')
    .replace(/&mdash;|&#8212;/g, '—')
    .replace(/&nbsp;/g, ' ')
    .replace(/\u00a0/g, ' ');
}

function stripTags(html) {
  return decodeEntities(
    String(html || '')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
  );
}

function tryDecodeBase64Url(b64) {
  try {
    let clean = String(b64 || '').trim().replace(/\s+/g, '');
    if (clean.length < 8) return '';
    clean = clean.replace(/-/g, '+').replace(/_/g, '/');
    while (clean.length % 4 !== 0) clean += '=';
    if (!/^[A-Za-z0-9+/=]+$/.test(clean)) return '';
    return Buffer.from(clean, 'base64').toString('utf8').trim();
  } catch {
    return '';
  }
}

function isAssetOrImageUrl(raw) {
  const s = String(raw || '').trim();
  if (!s || /^about:|^javascript:|^data:|^blob:/i.test(s)) return true;
  if (!/^https?:\/\//i.test(s)) return true;
  if (/\.(?:webp|jpe?g|png|gif|svg|avif|bmp|ico|css|js|woff2?|ttf)(?:[?#]|$)/i.test(s)) return true;
  if (/\/wp-content\/uploads\//i.test(s)) return true;
  return false;
}

function isArabSeedPageHost(host) {
  const h = String(host || '').toLowerCase().replace(/^www\./, '');
  if (!h) return false;
  if (/(?:^|\.)myseed\.pics$/i.test(h)) return false;
  if (/^d\.myseed\./i.test(h)) return false;
  if (ARABSEED_DOMAINS.some((d) => h === d || h.endsWith('.' + d))) return true;
  return /(?:^|\.)(?:myseed|arabseeds?|arabsed|asd)\./i.test(h);
}

export function isArabSeedUrl(url) {
  try {
    const h = new URL(String(url || '').trim()).hostname.toLowerCase().replace(/^www\./, '');
    return isArabSeedPageHost(h);
  } catch {
    return false;
  }
}

export function cleanArabSeedTitle(raw) {
  let s = stripTags(raw);
  s = s
    .replace(/^\s*(?:نسخة\s+[^|–—]+\s*[|–—]\s*)+/i, '')
    .replace(/^\s*(?:مشاهدة\s+و\s*تحميل|مشاهدة|تحميل)\s+/i, '')
    .replace(/\s*[–—|-]?\s*(?:عرب\s*سيد|ماي\s*سيد|arabseed(?:s)?|arabsed|myseed)\s*$/i, '')
    .replace(/\s+(?:اون\s*لاين|أون\s*لاين|بجودة\s+عالية|كامل(?:ة)?\s+(?:اون|أون)\s*لاين).*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  return s || stripTags(raw);
}

export function extractArabSeedEnglishTitle(raw) {
  const cleaned = cleanArabSeedTitle(raw)
    .replace(/^\s*(?:فيلم|فلم|مسلسل|انمي|أنمي|برنامج)\s+/i, '')
    .replace(/\s*(?:الموسم\s+(?:الاول|الأول|الثاني|الثالث|الرابع|الخامس|السادس|السابع|الثامن|التاسع|العاشر|\d+))?\s*(?:الحلقة|حلقة)\s*\d+.*$/i, '')
    .replace(/\s*(?:مترجم(?:ة)?|مدبلج(?:ة)?)\s*$/i, '')
    .replace(/\s*\b(?:19|20)\d{2}\b\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const m = cleaned.match(/[A-Za-z][A-Za-z0-9'’:&.,!?\-\s]{1,120}/);
  if (!m) return '';
  const candidate = m[0].replace(/\s+/g, ' ').replace(/[-–—:|]+$/g, '').trim();
  return candidate.length >= 2 ? candidate : '';
}

export function parseArabSeedEpisodeTitle(rawTitle, url = '') {
  const cleaned = cleanArabSeedTitle(rawTitle);
  const epRe = /[\s\-–—|:]+(?:الحلقة|حلقة|الحلقه|حلقه)\s*0*(\d{1,4})\b(.*)$/i;
  const m = cleaned.match(epRe);
  if (m) {
    const epNum = Math.max(1, parseInt(m[1], 10) || 1);
    let parentTitle = cleaned.slice(0, m.index).replace(/[\s\-–—|:]+$/g, '').trim();
    const tail = String(m[2] || '').trim();
    const hasSeasonMarker = /(?:الموسم|الجزء|season\s*\d+|\bs\d+\b)/i;
    if (!hasSeasonMarker.test(parentTitle) && tail) {
      const tailSeasonM = tail.match(/(الموسم\s+(?:الثاني|الثالث|الرابع|الخامس|السادس|السابع|الثامن|التاسع|العاشر|[2-9]\d?))/i);
      if (tailSeasonM) {
        parentTitle = `${parentTitle} ${tailSeasonM[1].replace(/\s+/g, ' ').trim()}`;
      }
    }
    if (!hasSeasonMarker.test(parentTitle) && url) {
      let decodedPath = '';
      try { decodedPath = decodeURIComponent(new URL(String(url)).pathname); } catch { decodedPath = String(url); }
      const urlSeasonM = decodedPath.match(/(?:^|[-_/])s0*([2-9]\d?)-eps\d+/i);
      if (urlSeasonM) {
        parentTitle = `${parentTitle} الموسم ${parseInt(urlSeasonM[1], 10)}`;
      }
    }
    if (parentTitle.length >= 3) {
      return {
        seriesTitle: parentTitle,
        episodeNumber: epNum,
        isSeriesEpisode: true,
      };
    }
  }
  return {
    seriesTitle: cleaned,
    episodeNumber: null,
    isSeriesEpisode: false,
  };
}

function extractYear(raw) {
  const m = String(raw || '').match(/\b((?:19[7-9]|20[0-3])\d)\b/);
  return m ? Number(m[1]) : 0;
}

function isSeriesTitle(title) {
  const t = stripTags(title);
  return (
    /^(?:مسلسل|انمي|أنمي|برنامج)\b/i.test(t) ||
    /\bالحلقة\s*\d+\b/i.test(t) ||
    /\bالموسم\s+(?:الاول|الأول|الثاني|الثالث|الرابع|الخامس|\d+)/i.test(t)
  );
}

function normalizeBaseUrl(baseUrl) {
  const s = String(baseUrl || '').trim().replace(/\/+$/, '');
  return s || 'https://myseed.sbs';
}

function isStaleArabSeedDefault(url) {
  try {
    const h = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
    return h === 'arabseeds.watch';
  } catch {
    return false;
  }
}

async function fetchJson(url, signal = null, timeoutMs = 25000) {
  const res = await fetch(url, {
    headers: { 'user-agent': UA, accept: 'application/json', 'accept-language': 'ar,en;q=0.9' },
    redirect: 'follow',
    signal: signal || AbortSignal.timeout(timeoutMs),
  });
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  const json = res.ok && ct.includes('json') ? await res.json().catch(() => null) : null;
  return { res, json };
}

async function fetchHtml(url, { referer = '', signal = null, timeoutMs = 30000 } = {}) {
  const headers = { 'user-agent': UA, accept: 'text/html,application/xhtml+xml', 'accept-language': 'ar,en;q=0.9' };
  if (referer) headers.referer = referer;
  const res = await fetch(url, {
    headers,
    redirect: 'follow',
    signal: signal || AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} أثناء فتح ${url}`);
  const cookies = typeof res.headers.getSetCookie === 'function'
    ? res.headers.getSetCookie().map((c) => c.split(';')[0]).filter(Boolean).join('; ')
    : '';
  return { html: await res.text(), finalUrl: res.url || url, cookies };
}

export async function resolveActiveArabSeedBase(preferredBase = '', signal = null) {
  const pref = String(preferredBase || '').trim().replace(/\/+$/, '');
  const useCustom = Boolean(pref) && !isStaleArabSeedDefault(pref);

  if (!useCustom && cachedActiveBase && Date.now() - cachedActiveBaseAt < ACTIVE_BASE_TTL_MS) {
    return cachedActiveBase;
  }

  const candidates = [];
  if (useCustom) candidates.push(pref);
  for (const c of ACTIVE_ARABSEED_CANDIDATES) {
    if (!candidates.includes(c)) candidates.push(c);
  }

  for (const cand of candidates) {
    if (signal && signal.aborted) break;
    try {
      const { res, json } = await fetchJson(
        `${cand}/wp-json/wp/v2/posts?per_page=1&_fields=id,link`,
        signal,
        12000,
      );
      if (res && res.ok && Array.isArray(json) && json.length > 0) {
        const origin = (() => {
          try { return new URL(res.url || cand).origin; } catch { return cand; }
        })();
        if (!useCustom) {
          cachedActiveBase = origin;
          cachedActiveBaseAt = Date.now();
        }
        return origin;
      }
    } catch {}
  }

  return useCustom ? pref : (cachedActiveBase || 'https://myseed.sbs');
}

function normalizeSubKey(subCategory = 'all') {
  return String(subCategory || 'all').trim().toLowerCase().replace(/^arabseed-?/, '') || 'all';
}

async function fetchAllWpCategories(base, signal = null) {
  const cached = wpCategoriesCache.get(base);
  if (cached && Date.now() - cached.at < CAT_CACHE_TTL_MS) {
    return cached.cats;
  }
  const all = [];
  const seenIds = new Set();
  for (let p = 1; p <= 3; p++) {
    if (signal && signal.aborted) break;
    try {
      const { res, json } = await fetchJson(
        `${base}/wp-json/wp/v2/categories?per_page=100&orderby=count&order=desc&page=${p}&_fields=id,parent,slug,name,count`,
        signal,
        15000,
      );
      if (!res || !res.ok || !Array.isArray(json) || !json.length) break;
      for (const c of json) {
        const id = Number(c && c.id);
        if (!id || seenIds.has(id)) continue;
        seenIds.add(id);
        let decodedSlug = String(c.slug || '');
        try { decodedSlug = decodeURIComponent(decodedSlug); } catch {}
        all.push({
          id,
          parent: Number(c.parent) || 0,
          count: Number(c.count) || 0,
          name: String(c.name || ''),
          slug: decodedSlug,
          label: `${c.name || ''} ${decodedSlug}`.trim(),
        });
      }
      if (json.length < 100) break;
    } catch {
      break;
    }
  }
  if (all.length > 0) {
    wpCategoriesCache.set(base, { at: Date.now(), cats: all });
  }
  return all;
}

const SUBCAT_MATCHERS = {
  films: (c) => /أفلام|افلام|movies?|films?/i.test(c.label) && !/مسلسل|series/i.test(c.label),
  'foreign-movies': (c) => /أفلام\s*أجنب|افلام\s*اجنب|foreign-movies|netflix-movies/i.test(c.label),
  foreign: (c) => /أفلام\s*أجنب|افلام\s*اجنب|foreign-movies|netflix-movies/i.test(c.label),
  'arabic-movies': (c) => /أفلام\s*عرب|افلام\s*عرب|arabic-movies/i.test(c.label),
  arabic: (c) => /أفلام\s*عرب|افلام\s*عرب|arabic-movies/i.test(c.label),
  'indian-movies': (c) => /أفلام\s*هند|افلام\s*هند|indian-movies/i.test(c.label),
  indian: (c) => /أفلام\s*هند|افلام\s*هند|indian-movies/i.test(c.label),
  'asian-movies': (c) => /أفلام\s*(?:آ|أ|ا)سيو|افلام\s*(?:آ|أ|ا)سيو|asian-movies/i.test(c.label),
  asian: (c) => /أفلام\s*(?:آ|أ|ا)سيو|افلام\s*(?:آ|أ|ا)سيو|asian-movies/i.test(c.label),
  'turkish-movies': (c) => /أفلام\s*ترك|افلام\s*ترك|turkish-movies/i.test(c.label),
  turkish: (c) => /أفلام\s*ترك|افلام\s*ترك|turkish-movies/i.test(c.label),
  'anime-movies': (c) => /أفلام\s*(?:أنمي|انمي|أنيميشن|انيميشن|كرتون)|افلام\s*(?:انمي|كرتون)|animation-movies|anime-movies/i.test(c.label),
  anime: (c) => /أفلام\s*(?:أنمي|انمي|أنيميشن|انيميشن|كرتون)|افلام\s*(?:انمي|كرتون)|animation-movies|anime-movies/i.test(c.label),
  'dubbed-movies': (c) => /أفلام\s*مدبلج|افلام\s*مدبلج|dubbed-movies/i.test(c.label),
  'cartoon-movies': (c) => /أفلام\s*(?:كرتون|أنيميشن|انيميشن)|افلام\s*كرتون|animation-movies/i.test(c.label),
  'documentary-movies': (c) => /وثائق|documentary/i.test(c.label),
  series: (c) => /مسلسلات|series|انمي|أنمي|كرتون/i.test(c.label) && !/أفلام|افلام|movies?/i.test(c.label),
  'foreign-series': (c) => /مسلسلات\s*(?:أ|ا)جنب|foreign-series|netflix-series/i.test(c.label),
  'arabic-series': (c) => /مسلسلات\s*عرب|مسلسلات\s*مصر|arabic-series/i.test(c.label),
  'turkish-series': (c) => /مسلسلات\s*ترك|turkish-series/i.test(c.label),
  'asian-series': (c) => /مسلسلات\s*(?:(?:آ|أ|ا)سيو|كوري)|asian-series|مسلسلات-كوريه/i.test(c.label),
  'indian-series': (c) => /مسلسلات\s*هند|indian.*series/i.test(c.label),
  'anime-series': (c) => /مسلسلات\s*(?:كرتون|أنمي|انمي)|cartoon-series|anime-series/i.test(c.label),
  ramadan: (c) => /رمضان|ramadan/i.test(c.label),
  'ramadan-series': (c) => /رمضان|ramadan/i.test(c.label),
  'tv-shows': (c) => /برامج\s*تلفزيون|tv-shows/i.test(c.label),
  wrestling: (c) => /مصارع|wwe/i.test(c.label),
};

async function resolveCategoryFilter(base, subKey, signal = null) {
  const cats = await fetchAllWpCategories(base, signal);
  const excludeIds = cats
    .filter((c) => NON_VIDEO_CAT_RE.test(c.label) && !/wwe|مصارع/i.test(c.label))
    .map((c) => c.id);

  if (subKey === 'all' || subKey === 'one') {
    return { includeIds: null, excludeIds };
  }

  const matcher = SUBCAT_MATCHERS[subKey];
  if (matcher && cats.length > 0) {
    let matched = cats.filter((c) => c.count > 0 && matcher(c) && !NON_VIDEO_CAT_RE.test(c.label));
    if (subKey === 'ramadan' || subKey === 'ramadan-series') {
      matched.sort((a, b) => {
        const aScore = /2026/.test(a.label) ? 2 : /2025/.test(a.label) ? 1 : 0;
        const bScore = /2026/.test(b.label) ? 2 : /2025/.test(b.label) ? 1 : 0;
        return bScore - aScore || b.count - a.count;
      });
    }
    const ids = matched.map((c) => c.id);
    if (ids.length > 0) {
      return { includeIds: ids, excludeIds };
    }
  }

  // Fallback only if dynamic categories API failed
  if (subKey === 'films' || subKey === 'documentary-movies') return { includeIds: FILM_CAT_IDS, excludeIds };
  if (subKey === 'series') return { includeIds: SERIES_CAT_IDS, excludeIds };
  return { includeIds: null, excludeIds };
}

function categoryListingPaths(subKey) {
  const map = {
    all: ['/main/', '/one/', '/category/foreign-movies/', '/category/foreign-series/'],
    one: ['/main/', '/one/', '/category/foreign-movies/', '/category/foreign-series/'],
    films: ['/category/foreign-movies/', '/category/arabic-movies/', '/category/films/'],
    series: ['/category/foreign-series/', '/category/arabic-series/', '/category/tv/'],
    foreign: ['/category/foreign-movies/', '/category/films/foreign-movies/'],
    'foreign-movies': ['/category/foreign-movies/', '/category/films/foreign-movies/'],
    arabic: ['/category/arabic-movies/', '/category/films/arabic-movies/'],
    'arabic-movies': ['/category/arabic-movies/', '/category/films/arabic-movies/'],
    indian: ['/category/indian-movies/', '/category/films/indian-movies/'],
    'indian-movies': ['/category/indian-movies/', '/category/films/indian-movies/'],
    asian: ['/category/asian-movies/', '/category/films/asian-movies/'],
    'asian-movies': ['/category/asian-movies/', '/category/films/asian-movies/'],
    turkish: ['/category/turkish-movies/', '/category/films/turkish-movies/'],
    'turkish-movies': ['/category/turkish-movies/', '/category/films/turkish-movies/'],
    anime: ['/category/animation-movies/', '/category/anime/anime-movies/'],
    'anime-movies': ['/category/animation-movies/', '/category/anime/anime-movies/'],
    'foreign-series': ['/category/foreign-series/', '/category/tv/foreign-series/'],
    'arabic-series': ['/category/arabic-series/', '/category/tv/arabic-series/'],
    'turkish-series': ['/category/turkish-series/', '/category/tv/turkish-series/'],
    'asian-series': ['/category/مسلسلات-كوريه/', '/category/tv/asian-series/'],
    'indian-series': ['/category/tv/indian-tv-series/'],
    'anime-series': ['/category/cartoon-series/', '/category/anime/anime-series/'],
    ramadan: ['/category/ramadan-series-2026/', '/category/مسلسلات-رمضان-2026/'],
    'tv-shows': ['/category/برامج-تلفزيونية/'],
    wrestling: ['/category/wwe-shows/'],
  };
  return map[subKey] || ['/main/', '/one/'];
}

function parseListingHtml(html, baseUrl, filmsOnly = false) {
  const items = [];
  const seen = new Set();
  const ulStart = html.indexOf('movie__blocks__ul');
  const slice =
    ulStart >= 0
      ? html.slice(ulStart, html.indexOf('</ul>', ulStart) > ulStart ? html.indexOf('</ul>', ulStart) : ulStart + 50000)
      : html;
  const aRe = /<a\b[^>]*href=["']([^"']+)["'][^>]*class=["'][^"']*movie__block[^"']*["'][^>]*>([\s\S]{0,1800}?)<\/a>/gi;
  const aReAlt = /<a\b[^>]*class=["'][^"']*movie__block[^"']*["'][^>]*href=["']([^"']+)["'][^>]*>([\s\S]{0,1800}?)<\/a>/gi;
  const pushMatch = (m) => {
    const rawHref = decodeEntities(m[1]).trim();
    if (!rawHref) return;
    let abs = '';
    try { abs = new URL(rawHref, baseUrl).href.split('#')[0]; } catch { return; }
    if (seen.has(abs)) return;
    const inner = m[2] || '';
    const titleAttrM = m[0].match(/\btitle=["']([^"']+)["']/i);
    const titleInnerM =
      inner.match(/class=["'][^"']*post__title[^"']*["'][^>]*>([\s\S]*?)<\/div>/i) ||
      inner.match(/<h[2-4][^>]*>([\s\S]*?)<\/h[2-4]>/i);
    const rawTitle = (titleAttrM && titleAttrM[1]) || (titleInnerM && titleInnerM[1]) || '';
    const title = cleanArabSeedTitle(rawTitle);
    if (!title) return;
    if (filmsOnly && isSeriesTitle(rawTitle)) return;
    const imgM = inner.match(/data-(?:lazy-)?src=["']([^"']+)["']/i) || inner.match(/<img[^>]+src=["']([^"']+)["']/i);
    let poster = '';
    if (imgM && imgM[1]) {
      try { poster = new URL(decodeEntities(imgM[1]), baseUrl).href; } catch {}
    }
    seen.add(abs);
    items.push({ id: abs, title, url: abs, poster, publishedAt: 0, categories: [] });
  };
  let m;
  while ((m = aRe.exec(slice))) pushMatch(m);
  if (!items.length) {
    while ((m = aReAlt.exec(slice))) pushMatch(m);
  }
  return items;
}

export async function crawlArabSeedCatalog({
  baseUrl = '',
  subCategory = 'all',
  limit = 0,
  startPage = 1,
  stopOnSeen = false,
  seenSet = null,
  signal = null,
  onProgress = null,
} = {}) {
  const base = await resolveActiveArabSeedBase(baseUrl, signal);
  const baseHost = (() => { try { return new URL(base).hostname; } catch { return 'myseed.sbs'; } })();
  const subKey = normalizeSubKey(subCategory);
  const filmsOnly =
    subKey === 'films' ||
    subKey.endsWith('-movies') ||
    ['foreign', 'arabic', 'indian', 'asian', 'turkish', 'anime'].includes(subKey);
  const maxItems = Math.max(0, Number(limit) || 0);
  const items = [];
  const localSeen = new Set();
  let page = Math.max(1, Number(startPage) || 1);
  let pagesFetched = 0;
  let totalPages = 1;
  let totalOnSite = 0;
  let newCount = 0;
  let seenCount = 0;
  let aborted = false;

  // 1) WordPress REST API (الأسرع والأشمل)
  const { includeIds, excludeIds } = await resolveCategoryFilter(base, subKey, signal);
  let usedWp = false;
  let wpFailed = false;
  while (true) {
    if (signal && signal.aborted) { aborted = true; break; }
    const remaining = maxItems > 0 ? maxItems - items.length : 100;
    if (maxItems > 0 && remaining <= 0) break;
    const perPage = Math.max(
      1,
      Math.min(100, remaining > 0 ? Math.min(100, remaining + (filmsOnly || subKey === 'all' ? 15 : 0)) : 100),
    );
    const params = new URLSearchParams({
      per_page: String(perPage),
      page: String(page),
      _fields: 'id,date_gmt,link,title,categories',
    });
    if (Array.isArray(includeIds) && includeIds.length > 0) {
      params.set('categories', includeIds.join(','));
    }
    if (Array.isArray(excludeIds) && excludeIds.length > 0) {
      params.set('categories_exclude', excludeIds.join(','));
    }
    let res = null;
    let json = null;
    try {
      const out = await fetchJson(`${base}/wp-json/wp/v2/posts?${params.toString()}`, signal, 30000);
      res = out.res;
      json = out.json;
    } catch {
      if (signal && signal.aborted) { aborted = true; break; }
      if (!usedWp) wpFailed = true;
      break;
    }
    if (!res || res.status === 400 || res.status === 404 || !Array.isArray(json) || !json.length) {
      if (!usedWp && (!res || res.status >= 500 || !Array.isArray(json))) wpFailed = true;
      break;
    }
    usedWp = true;
    const hTotal = Number(res.headers.get('x-wp-total') || 0);
    const hPages = Number(res.headers.get('x-wp-totalpages') || 0);
    if (hTotal > 0) totalOnSite = hTotal;
    if (hPages > 0) totalPages = hPages;

    let pageNew = 0;
    let pageSeen = 0;
    for (const p of json) {
      if (!p || !p.link) continue;
      const url = String(p.link).split('#')[0].trim();
      if (localSeen.has(url)) continue;
      const rawTitle = (p.title && (p.title.rendered || p.title)) || '';
      if (filmsOnly && isSeriesTitle(rawTitle)) continue;
      const title = cleanArabSeedTitle(rawTitle) || url;
      if ((subKey === 'all' || subKey === 'one') && NON_VIDEO_TITLE_RE.test(title)) continue;
      localSeen.add(url);
      const id = p.id !== undefined ? `asd:${p.id}` : url;
      const publishedAt = p.date_gmt
        ? new Date(String(p.date_gmt).endsWith('Z') ? p.date_gmt : p.date_gmt + 'Z').getTime()
        : 0;
      const alreadyPulled = !!(seenSet && (seenSet.has(id) || seenSet.has(url)));
      if (alreadyPulled) { seenCount++; pageSeen++; }
      else { newCount++; pageNew++; }
      items.push({
        id,
        title,
        url,
        publishedAt: Number.isFinite(publishedAt) ? publishedAt : 0,
        categories: Array.isArray(p.categories) ? p.categories : [],
        alreadyPulled,
      });
      if (maxItems > 0 && items.length >= maxItems) break;
    }

    pagesFetched++;
    if (onProgress) {
      onProgress({ page, totalPages, totalOnSite, fetchedCount: items.length, newCount, seenCount });
    }
    if (stopOnSeen && pageSeen > 0 && pageNew === 0) break;
    if (page >= totalPages && totalPages > 0) break;
    if (json.length < perPage) break;
    page++;
  }

  // 2) Fallback: كشط صفحات HTML مباشرة
  if (wpFailed && !aborted && !items.length) {
    const paths = categoryListingPaths(subKey);
    for (const listPath of paths) {
      page = Math.max(1, Number(startPage) || 1);
      while (page <= 100) {
        if (signal && signal.aborted) { aborted = true; break; }
        const pageUrl = page === 1 ? `${base}${listPath}` : `${base}${listPath}page/${page}/`;
        let html = '';
        try {
          html = (await fetchHtml(pageUrl, { signal })).html;
        } catch {
          break;
        }
        const parsed = parseListingHtml(html, base, filmsOnly);
        if (!parsed.length) break;
        let pageNew = 0;
        let pageSeen = 0;
        for (const it of parsed) {
          if (localSeen.has(it.url)) continue;
          if ((subKey === 'all' || subKey === 'one') && NON_VIDEO_TITLE_RE.test(it.title)) continue;
          localSeen.add(it.url);
          const alreadyPulled = !!(seenSet && (seenSet.has(it.id) || seenSet.has(it.url)));
          if (alreadyPulled) { seenCount++; pageSeen++; }
          else { newCount++; pageNew++; }
          items.push({ ...it, alreadyPulled });
          if (maxItems > 0 && items.length >= maxItems) break;
        }
        pagesFetched++;
        if (onProgress) {
          onProgress({ page, totalPages: page + 1, totalOnSite: items.length, fetchedCount: items.length, newCount, seenCount });
        }
        if (maxItems > 0 && items.length >= maxItems) break;
        if (listPath === '/one/' || listPath === '/main/') break;
        if (stopOnSeen && pageSeen > 0 && pageNew === 0) break;
        page++;
      }
      if (aborted || (maxItems > 0 && items.length >= maxItems)) break;
    }
  }

  return {
    ok: true,
    domain: baseHost,
    category: `arabseed-${subKey}`,
    items,
    totalOnSite: totalOnSite || items.length,
    totalPages,
    pagesFetched,
    newCount,
    seenCount,
    aborted,
  };
}

export async function crawlArabSeedFilms(opts = {}) {
  return crawlArabSeedCatalog({
    ...opts,
    subCategory: opts.subCategory && opts.subCategory !== 'all' ? opts.subCategory : 'films',
  });
}

const TRAILER_TITLE_RE = /\b(?:trailer|teaser|promo)\b|(?:^|\s)(?:إعلان|اعلان|تريلر|برومو)(?:\s|$)/i;
const CAM_QUALITY_RE = /\b(?:cam|hdcam|ts|hdts|telesync|camrip)\b|نسخة\s*كاميرا|تصوير\s*سينما/i;

const SMART_TRAFFIC_BUCKETS = [
  // Movies (7 categories)
  { key: 'foreign-movies', weight: 0.15 },
  { key: 'arabic-movies', weight: 0.09 },
  { key: 'indian-movies', weight: 0.06 },
  { key: 'asian-movies', weight: 0.05 },
  { key: 'turkish-movies', weight: 0.04 },
  { key: 'cartoon-movies', weight: 0.05 },
  { key: 'dubbed-movies', weight: 0.04 },
  // Series (7 categories)
  { key: 'ramadan', weight: 0.11 },
  { key: 'turkish-series', weight: 0.10 },
  { key: 'arabic-series', weight: 0.08 },
  { key: 'foreign-series', weight: 0.08 },
  { key: 'asian-series', weight: 0.06 },
  { key: 'anime-series', weight: 0.06 },
  { key: 'indian-series', weight: 0.03 },
];

export async function crawlArabSeedSmartTraffic({
  baseUrl = '',
  limit = 0,
  minYear = 2022,
  skipCam = true,
  seenSet = null,
  signal = null,
  onProgress = null,
} = {}) {
  const base = await resolveActiveArabSeedBase(baseUrl, signal);
  const baseHost = (() => { try { return new URL(base).hostname; } catch { return 'myseed.sbs'; } })();
  await fetchAllWpCategories(base, signal).catch(() => []);

  const maxItems = Math.max(0, Number(limit) || 0);
  const target = maxItems || 1600;
  const bucketResults = await Promise.allSettled(
    SMART_TRAFFIC_BUCKETS.map((b) => {
      const bucketLimit = Math.max(4, Math.ceil(target * b.weight * 1.4));
      return crawlArabSeedCatalog({
        baseUrl: base,
        subCategory: b.key,
        limit: bucketLimit,
        seenSet,
        signal,
      }).then((res) => ({ key: b.key, res }));
    }),
  );

  const lists = [];
  let totalOnSite = 0;
  let pagesFetched = 0;
  let aborted = Boolean(signal && signal.aborted);

  for (const r of bucketResults) {
    if (r.status !== 'fulfilled' || !r.value || !r.value.res) continue;
    const { key, res } = r.value;
    if (res.aborted) aborted = true;
    totalOnSite += Number(res.totalOnSite) || 0;
    pagesFetched += Number(res.pagesFetched) || 0;
    const filtered = (Array.isArray(res.items) ? res.items : [])
      .filter((it) => {
        if (!it || !it.url) return false;
        const title = String(it.title || '');
        if (NON_VIDEO_TITLE_RE.test(title) || TRAILER_TITLE_RE.test(title)) return false;
        if (skipCam && CAM_QUALITY_RE.test(title)) return false;
        if (minYear > 0) {
          const y = extractYear(title);
          if (y > 0 && y < minYear) return false;
        }
        return true;
      })
      .map((it) => ({ ...it, bucket: key }));
    if (filtered.length > 0) lists.push(filtered);
  }

  // Round-robin interleave across buckets, deduplicating by URL
  const items = [];
  const seenUrls = new Set();
  let newCount = 0;
  let seenCount = 0;
  const cursors = lists.map(() => 0);

  outer: while (true) {
    let progressed = false;
    for (let i = 0; i < lists.length; i++) {
      const list = lists[i];
      while (cursors[i] < list.length) {
        const cand = list[cursors[i]++];
        if (seenUrls.has(cand.url)) continue;
        seenUrls.add(cand.url);
        items.push(cand);
        if (cand.alreadyPulled) seenCount++;
        else newCount++;
        progressed = true;
        if (maxItems > 0 && items.length >= maxItems) break outer;
        break;
      }
    }
    if (!progressed) break;
  }

  if (onProgress) {
    onProgress({
      page: 1,
      totalPages: 1,
      totalOnSite: totalOnSite || items.length,
      fetchedCount: items.length,
      newCount,
      seenCount,
    });
  }

  return {
    ok: true,
    domain: baseHost,
    category: 'arabseed-smart-traffic',
    items,
    totalOnSite: totalOnSite || items.length,
    totalPages: 1,
    pagesFetched,
    newCount,
    seenCount,
    aborted,
  };
}

export async function fetchArabSeedLatestAll({ baseUrl = '', limit = 25, signal = null } = {}) {
  const res = await crawlArabSeedCatalog({ baseUrl, subCategory: 'all', limit, signal });
  return { ...res, source: 'arabseed-one-wp' };
}

export async function fetchArabSeedLatestSmart({ baseUrl = '', limit = 40, signal = null } = {}) {
  const base = await resolveActiveArabSeedBase(baseUrl, signal);
  await fetchAllWpCategories(base, signal).catch(() => []);
  const specs = [
    { key: 'all', limit: 20, specific: false },
    { key: 'films', limit: 12, specific: true },
    { key: 'ramadan', limit: 8, specific: true },
    { key: 'turkish-series', limit: 8, specific: true },
    { key: 'arabic-series', limit: 8, specific: true },
    { key: 'asian-series', limit: 6, specific: true },
    { key: 'anime-series', limit: 6, specific: true },
  ];
  const results = await Promise.allSettled(
    specs.map((sp) =>
      crawlArabSeedCatalog({ baseUrl: base, subCategory: sp.key, limit: sp.limit, signal }).then((res) => ({
        sp,
        items: Array.isArray(res && res.items) ? res.items : [],
      })),
    ),
  );
  const byUrl = new Map();
  for (const r of results) {
    if (r.status !== 'fulfilled' || !r.value) continue;
    const { sp, items } = r.value;
    for (const it of items) {
      if (!it || !it.url) continue;
      const title = String(it.title || '');
      if (NON_VIDEO_TITLE_RE.test(title) || TRAILER_TITLE_RE.test(title)) continue;
      const existing = byUrl.get(it.url);
      if (!existing) {
        byUrl.set(it.url, sp.specific ? { ...it, bucket: sp.key } : { ...it });
      } else if (sp.specific && !existing.bucket) {
        existing.bucket = sp.key;
      }
    }
  }
  const maxItems = Math.max(1, Number(limit) || 40);
  const merged = [...byUrl.values()].slice(0, maxItems);
  return { ok: true, source: 'arabseed-smart-wp', items: merged };
}

export async function fetchArabSeedLatestFilms({ baseUrl = '', limit = 25, signal = null } = {}) {
  const res = await crawlArabSeedCatalog({ baseUrl, subCategory: 'films', limit, signal });
  return { ...res, source: 'arabseed-films-wp' };
}

function detectCategoriesFromPage(html, rawTitle, isEp, postMeta = {}) {
  const bcMatch = html.match(/<div[^>]*class=["'][^"']*bread__crumbs[^"']*["'][^>]*>([\s\S]{0,2200}?)<\/div>/i);
  let bcText = bcMatch ? bcMatch[1] : '';
  try { bcText = decodeURIComponent(bcText); } catch {}
  const infoCats = Array.isArray(postMeta.infoCategories) ? postMeta.infoCategories : [];
  const infoText = infoCats.map((c) => `${c.href || ''} ${c.label || ''}`).join(' ');
  const catHaystack = `${bcText} ${infoText}`.trim() || String(rawTitle || '');
  const cleanTitle = stripTags(rawTitle || '');
  const genres = Array.isArray(postMeta.genres) ? postMeta.genres : [];
  const isDubbed = /مدبلج|dubbed/i.test(`${catHaystack} ${cleanTitle}`);

  // Wrestling / TV Shows
  if (/wwe-shows|المصارع|مصارعة/i.test(catHaystack)) {
    return ['المصارعة الحرة', 'سينما'];
  }
  if (/برامج[\s-]+تلفزيونية|tv-shows|عروض[\s-]+وحفلات/i.test(catHaystack) || /^برنامج\b/i.test(cleanTitle)) {
    return ['برامج تلفزيونية', 'سينما'];
  }

  // Series detection
  const looksSeries =
    isEp ||
    /\/category\/tv\/|\/series\/|مسلسلات|anime-series|cartoon-series|netflix-series|dubbed-series/i.test(catHaystack) ||
    /^(?:مسلسل|انمي|أنمي)\b/i.test(cleanTitle);
  if (looksSeries) {
    const matched = [];
    if (/رمضان|ramadan/i.test(catHaystack)) matched.push('مسلسلات رمضان');
    if (/indian.*series|مسلسلات[\s-]+هندي/i.test(catHaystack)) matched.push('مسلسلات هندي');
    if (/turkish-series|مسلسلات[\s-]+تركي/i.test(catHaystack)) matched.push('مسلسلات تركي');
    if (/arabic-series|مسلسلات[\s-]+عربي|مسلسلات[\s-]+مصر/i.test(catHaystack)) matched.push('مسلسلات عربي');
    if (/كوري|كوريه|korean/i.test(catHaystack)) {
      matched.push('مسلسلات آسيوية', 'كوري');
    } else if (/asian-series|مسلسلات[\s-]+(?:آ|أ|ا)سيو/i.test(catHaystack)) {
      matched.push('مسلسلات آسيوية');
    }
    if (/anime-series|cartoon-series|انمي|أنمي|الانميات|الأنميات|مسلسلات[\s-]+كرتون|كرتون[\s-]+زمان/i.test(catHaystack)) {
      matched.push('مسلسلات أنمي');
    }
    if (/foreign-series|netflix-series|مسلسلات[\s-]+(?:أ|ا)جنب/i.test(catHaystack)) {
      matched.push('مسلسلات أجنبي');
    }
    if (!matched.length) matched.push('مسلسلات أجنبي');
    return [...new Set([...matched, 'مسلسل', isDubbed ? 'مسلسل مدبلج' : 'مسلسل مترجم', 'سينما'])];
  }

  // Movie detection (strictly no bare "مترجم" / "مدبلج" tags so movies never leak into series categories)
  const matched = [];
  if (/وثائق|documentary/i.test(catHaystack) || genres.includes('وثائقي')) matched.push('أفلام وثائقية');
  if (/anime-movies|افلام[\s-]+انمي|أفلام[\s-]+أنمي/i.test(catHaystack)) matched.push('أفلام أنمي');
  if (/animation-movies|أنيميشن|انيميشن|كرتون/i.test(catHaystack) || genres.includes('أنيميشن')) matched.push('أفلام كرتون');
  if (/turkish-movies|افلام[\s-]+تركي|أفلام[\s-]+تركي/i.test(catHaystack)) matched.push('أفلام تركي');
  if (/indian-movies|افلام[\s-]+هندي|أفلام[\s-]+هندي/i.test(catHaystack)) matched.push('أفلام هندي');
  if (/asian-movies|افلام[\s-]+(?:آ|أ|ا)سيو|أفلام[\s-]+(?:آ|أ|ا)سيو/i.test(catHaystack)) matched.push('أفلام آسيوي');
  if (/arabic-movies|افلام[\s-]+عربي|أفلام[\s-]+عربي/i.test(catHaystack)) matched.push('أفلام عربي');
  if (/dubbed-movies|أفلام[\s-]+مدبلج|افلام[\s-]+مدبلج/i.test(catHaystack) || isDubbed) matched.push('أفلام مدبلجة');
  if (/foreign-movies|netflix-movies|أفلام[\s-]+أجنب|افلام[\s-]+اجنب/i.test(catHaystack)) matched.push('أفلام أجنبي');
  if (!matched.length) matched.push('أفلام أجنبي');

  return [...new Set([...matched, 'فيلم', 'سينما'])];
}

function extractSynopsisFromItemHtml(html) {
  const storyM = html.match(/<div[^>]*class=["'][^"']*post__story[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
  if (storyM) {
    const txt = stripTags(storyM[1])
      .replace(/تحميل\s+مباشر[\s\S]*$/i, '')
      .replace(/حصري\s+على\s+اكثر\s+من\s+سيرفر[\s\S]*$/i, '')
      .trim();
    if (txt.length >= 20) return txt.slice(0, 2000);
  }
  const ldRe = /<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let lm;
  while ((lm = ldRe.exec(html))) {
    try {
      const parsed = JSON.parse(lm[1].trim());
      const desc = parsed && parsed.description ? stripTags(parsed.description) : '';
      const cleaned = desc
        .replace(/^[\s\S]*?مباشرة\s+اون\s+لاين\s+وتحميل\s*/i, '')
        .replace(/تحميل\s+مباشر[\s\S]*$/i, '')
        .replace(/\[&hellip;\]|\[…\]/g, '')
        .trim();
      if (cleaned.length >= 25) return cleaned.slice(0, 2000);
    } catch {}
  }
  return '';
}

function normalizeSavefilesUrl(raw) {
  try {
    const u = new URL(raw);
    if (!/(^|\.)savefiles\.com$/i.test(u.hostname)) return raw;
    const parts = u.pathname.split('/').filter(Boolean);
    if (!parts.length) return raw;
    const id = parts[parts.length - 1];
    if (!/^[A-Za-z0-9]+$/.test(id)) return raw;
    const wantsEmbed = parts[0].toLowerCase() === 'e';
    u.pathname = wantsEmbed ? `/e/${id}` : `/${id}`;
    return u.toString();
  } catch {
    return raw;
  }
}

export function unwrapArabSeedServerUrl(rawUrl, baseUrl = 'https://myseed.sbs') {
  let u = decodeEntities(String(rawUrl || '').trim());
  if (!u || /\$\{/.test(u) || /^about:|^javascript:/i.test(u)) return '';
  if (u.startsWith('//')) u = 'https:' + u;
  try {
    u = new URL(u, baseUrl).href;
  } catch {
    return '';
  }

  // Unwrap MySeed base64 player wrappers: https://m.myseed.pics/vid/?id=<base64>
  try {
    const parsed = new URL(u);
    if (/\/vid\/?$/i.test(parsed.pathname) && parsed.searchParams.has('id')) {
      const dec = tryDecodeBase64Url(parsed.searchParams.get('id'));
      if (/^https?:\/\//i.test(dec)) u = dec;
    } else {
      const lMatch = parsed.pathname.match(/\/l\/([A-Za-z0-9+/=_-]{12,})\/?$/);
      if (lMatch) {
        const dec = tryDecodeBase64Url(lMatch[1]);
        if (/^https?:\/\//i.test(dec)) u = dec;
      }
    }
  } catch {}

  u = normalizeSavefilesUrl(u);
  if (isAssetOrImageUrl(u)) return '';
  return u;
}

function getAttr(tag, name) {
  const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const m = String(tag || '').match(re);
  return m ? decodeEntities(m[1] ?? m[2] ?? m[3] ?? '').trim() : '';
}

function extractWatchServers(watchHtml, baseUrl) {
  const entries = [];
  const seen = new Set();
  const baseHost = (() => {
    try { return new URL(baseUrl).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; }
  })();

  const push = (raw, meta = {}) => {
    const url = unwrapArabSeedServerUrl(raw, baseUrl);
    if (!url || seen.has(url)) return;
    let host = '';
    try { host = new URL(url).hostname.toLowerCase().replace(/^www\./, ''); } catch { return; }
    const isVidsPhp = /\/vids\.php\?t=/i.test(url);
    if (!isVidsPhp && isArabSeedPageHost(host)) return;
    if (!isVidsPhp && baseHost && host === baseHost) return;
    seen.add(url);
    const rawQ = String(meta.quality || '').trim();
    const qNum = parseInt(rawQ, 10);
    const quality = Number.isFinite(qNum) && qNum >= 144 ? `${qNum}p` : '';
    entries.push({
      url,
      quality,
      label: String(meta.label || '').trim(),
      isDirect: Boolean(meta.isDirect || isVidsPhp),
    });
  };

  let m;
  // 1) MySeed server list items (<li data-link="..." data-qu="..." data-server-name="...">)
  const liDataLinkRe = /<li\b[^>]*\bdata-link=["']([^"']+)["'][^>]*>/gi;
  while ((m = liDataLinkRe.exec(watchHtml))) {
    const tag = m[0];
    push(m[1], {
      quality: getAttr(tag, 'data-qu'),
      label: getAttr(tag, 'data-server-name'),
      isDirect: getAttr(tag, 'data-direct-arabseed') === '1',
    });
  }

  // 2) ArabSed / classic ArabSeed server buttons & items (both attribute orders)
  const serverClassTagRe = /<(?:li|button|a)\b[^>]*class=["'][^"']*(?:server-item|arabsed-watch-server|watch-server)[^"']*["'][^>]*>/gi;
  while ((m = serverClassTagRe.exec(watchHtml))) {
    const tag = m[0];
    const link = getAttr(tag, 'data-src') || getAttr(tag, 'data-link');
    if (link) {
      push(link, {
        quality: getAttr(tag, 'data-qu') || getAttr(tag, 'data-quality'),
        label: getAttr(tag, 'data-server-name'),
      });
    }
  }

  // 3) Any remaining data-link / non-image data-src
  const anyDataLinkRe = /\bdata-link=["']([^"']+)["']/gi;
  while ((m = anyDataLinkRe.exec(watchHtml))) push(m[1]);
  const anyDataSrcRe = /\bdata-src=["'](https?:\/\/[^"']+)["']/gi;
  while ((m = anyDataSrcRe.exec(watchHtml))) push(m[1]);

  // 4) Embedded iframes
  const iframeRe = /<iframe\b[^>]+>/gi;
  while ((m = iframeRe.exec(watchHtml))) {
    const tag = m[0];
    const src = getAttr(tag, 'src') || getAttr(tag, 'data-src');
    if (src) push(src);
  }

  return entries;
}

function isReliableNonDirectServer(url) {
  return /(?:vidara|vidra|vjobaio|vidmoly|vidspeeds?|1vid\.|voe\.|streamwish|vidhide|earnvid|mixdrop|mxdrop|dood|d000d|ds2play)/i.test(
    String(url || ''),
  );
}

async function fetchMySeedAjaxServers(watchHtml, watchFinalUrl, baseUrl, cookies, signal = null) {
  const csrfM = watchHtml.match(/csrf__token['"]?\s*:\s*["']([^"']+)["']/i);
  const postM =
    watchHtml.match(/psot_id['"]?\s*:\s*['"](\d+)['"]/i) ||
    watchHtml.match(/post_id['"]?\s*:\s*['"](\d+)['"]/i) ||
    watchHtml.match(/data-post=["'](\d+)["']/i);
  if (!csrfM || !postM) return [];

  const csrf = csrfM[1].trim();
  const postId = postM[1].trim();

  const qualUlM = watchHtml.match(/<ul[^>]*class=["'][^"']*qualities__list[^"']*["'][^>]*>([\s\S]{0,4000}?)<\/ul>/i);
  if (!qualUlM) return [];

  const qualities = [
    ...new Set(
      [...qualUlM[1].matchAll(/data-quality=["'](\d+)["']/gi)]
        .map((m) => Number(m[1]))
        .filter((n) => Number.isFinite(n) && n >= 240),
    ),
  ].sort((a, b) => b - a);
  if (!qualities.length) return [];

  const ajaxPost = async (endpoint, fields) => {
    const res = await fetch(`${baseUrl}/${endpoint}/`, {
      method: 'POST',
      headers: {
        'user-agent': UA,
        'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'x-requested-with': 'XMLHttpRequest',
        origin: baseUrl,
        referer: watchFinalUrl,
        ...(cookies ? { cookie: cookies } : {}),
      },
      body: new URLSearchParams({ ...fields, csrf_token: csrf }).toString(),
      signal: signal || AbortSignal.timeout(12000),
    });
    if (!res.ok) return null;
    const json = await res.json().catch(() => null);
    return json && json.type === 'success' ? json : null;
  };

  const collected = [];
  const seenUrls = new Set();
  const maxQualitiesToTry = Math.min(2, qualities.length);

  for (let qi = 0; qi < maxQualitiesToTry; qi++) {
    if (signal && signal.aborted) break;
    const q = qualities[qi];
    const qResp = await ajaxPost('get__quality__servers', { post_id: postId, quality: String(q) }).catch(() => null);
    if (!qResp || !qResp.html) continue;

    const liTags = [...String(qResp.html).matchAll(/<li\b[^>]*\bdata-server=["'](\d+)["'][^>]*>/gi)];
    const serverMetas = liTags.slice(0, 6).map((m) => ({
      serverIdx: m[1],
      label: getAttr(m[0], 'data-server-name'),
      isDirect: getAttr(m[0], 'data-direct-arabseed') === '1',
    }));
    // Check non-direct embed servers first, keep direct server (0) as fallback
    serverMetas.sort((a, b) => (a.isDirect ? 1 : 0) - (b.isDirect ? 1 : 0));

    const results = await Promise.allSettled(
      serverMetas.map(async (sm) => {
        const sw = await ajaxPost('get__watch__server', {
          post_id: postId,
          quality: String(q),
          server: sm.serverIdx,
        });
        if (!sw || !sw.server) return null;
        const url = unwrapArabSeedServerUrl(sw.server, baseUrl);
        if (!url) return null;
        return {
          url,
          quality: `${q}p`,
          label: sm.label,
          isDirect: Boolean(sm.isDirect || sm.serverIdx === '0' || /\/vids\.php\?t=/i.test(url)),
        };
      }),
    );

    for (const r of results) {
      if (r.status !== 'fulfilled' || !r.value) continue;
      if (seenUrls.has(r.value.url)) continue;
      seenUrls.add(r.value.url);
      collected.push(r.value);
    }

    const reliableCount = collected.filter((s) => !s.isDirect && isReliableNonDirectServer(s.url)).length;
    if (reliableCount >= 2 && q >= 720) break;
  }

  return collected;
}

function extractSiblingEpisodes(html, currentUrl, baseUrl, currentEpNum = null, currentRawTitle = '') {
  const ulOpenMatch = html.match(/<ul\b[^>]*class=["'][^"']*episodes__list[^"']*["'][^>]*>/i);
  if (!ulOpenMatch) return [];
  const startIdx = ulOpenMatch.index + ulOpenMatch[0].length;
  const searchEnd = Math.min(html.length, startIdx + 150000);
  const closeIdx = html.indexOf('</ul>', startIdx);
  const block = html.slice(startIdx, closeIdx > startIdx && closeIdx <= searchEnd ? closeIdx : searchEnd);

  const byEpNum = new Map();
  const seenUrls = new Set();
  const aRe = /<a\b([^>]*\bhref=["']([^"']+)["'][^>]*)>([\s\S]{0,5000}?)<\/a>/gi;
  let m;
  while ((m = aRe.exec(block))) {
    const attrStr = m[1] || '';
    const rawHref = decodeEntities(m[2] || '').trim();
    if (!rawHref) continue;
    let abs = '';
    try {
      abs = new URL(rawHref, baseUrl).href.split('#')[0];
    } catch {
      continue;
    }
    if (/\/(?:watch|download)\/?$/i.test(abs)) continue;
    if (seenUrls.has(abs)) continue;

    const titleAttr = getAttr(attrStr, 'title') || getAttr(attrStr, 'aria-label');
    const innerTxt = stripTags(m[3] || '');
    const label = titleAttr || innerTxt;

    let decodedPath = '';
    try { decodedPath = decodeURIComponent(new URL(abs).pathname); } catch { decodedPath = abs; }

    const epTitleM = label.match(/(?:الحلقة|حلقة|الحلقه|حلقه)\s*0*(\d{1,4})\b/i);
    const epSlugM = decodedPath.match(/(?:-eps|-e|\/ep|episode-?)0*(\d{1,4})\/?$/i);
    const epNumRaw = epTitleM ? epTitleM[1] : (epSlugM ? epSlugM[1] : '');
    const epNum = epNumRaw ? parseInt(epNumRaw, 10) : 0;
    if (!Number.isFinite(epNum) || epNum < 1) continue;
    if (byEpNum.has(epNum)) continue;

    seenUrls.add(abs);
    byEpNum.set(epNum, {
      epNum,
      url: abs,
      title: cleanArabSeedTitle(label || currentRawTitle),
    });
  }

  if (byEpNum.size > 0 && Number.isFinite(currentEpNum) && currentEpNum >= 1 && !byEpNum.has(currentEpNum)) {
    const curClean = String(currentUrl || '').split('#')[0];
    if (curClean && !seenUrls.has(curClean)) {
      byEpNum.set(currentEpNum, {
        epNum: currentEpNum,
        url: curClean,
        title: cleanArabSeedTitle(currentRawTitle),
      });
    }
  }

  return [...byEpNum.values()].sort((a, b) => a.epNum - b.epNum);
}

const GENRE_AR_MAP = {
  drama: 'دراما',
  action: 'أكشن',
  comedy: 'كوميدي',
  horror: 'رعب',
  romance: 'رومانسي',
  thriller: 'إثارة',
  'sci-fi': 'خيال علمي',
  'science fiction': 'خيال علمي',
  scifi: 'خيال علمي',
  crime: 'جريمة',
  adventure: 'مغامرة',
  fantasy: 'فانتازيا',
  mystery: 'غموض',
  family: 'عائلي',
  animation: 'أنيميشن',
  history: 'تاريخي',
  war: 'حرب',
  documentary: 'وثائقي',
  music: 'موسيقي',
  musical: 'موسيقي',
  sport: 'رياضي',
  sports: 'رياضي',
  biography: 'سيرة ذاتية',
  western: 'غربي',
};

function parseDurationSecFromArabic(raw) {
  const s = String(raw || '').trim();
  if (!s) return 0;
  let total = 0;
  const hM = s.match(/(\d+)\s*(?:ساعة|ساعات|ساعه|hr|hour|h)(?![a-z])/i);
  if (hM) total += Number(hM[1]) * 3600;
  const mM = s.match(/(\d+)\s*(?:دقيقة|دقائق|دقيقه|min|minute|m)(?![a-z])/i);
  if (mM) total += Number(mM[1]) * 60;
  if (!total) {
    const colonM = s.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
    if (colonM) {
      if (colonM[3]) total = Number(colonM[1]) * 3600 + Number(colonM[2]) * 60 + Number(colonM[3]);
      else total = Number(colonM[1]) * 60 + Number(colonM[2]);
    } else if (/^\d{1,3}$/.test(s)) {
      total = Number(s) * 60;
    }
  }
  return Number.isFinite(total) && total > 0 ? Math.round(total) : 0;
}

function extractPostInfoMeta(html) {
  const empty = {
    genres: [],
    infoCategories: [],
    releaseYear: 0,
    qualityBadge: '',
    isCamQuality: false,
    country: '',
    language: '',
    durationText: '',
    durationSec: 0,
    ageRating: '',
    addedDate: '',
    actors: [],
    directors: [],
    writers: [],
  };
  const src = String(html || '');
  const openM = src.match(/<ul\b[^>]*class=["'][^"']*info__area__ul[^"']*["'][^>]*>/i);
  if (!openM) return empty;
  const start = openM.index + openM[0].length;
  const limitEnd = Math.min(src.length, start + 15000);
  // Track nested <ul>/<\/ul> depth because each info row contains an inner <ul class="tags__list">
  let depth = 1;
  let end = limitEnd;
  const tagRe = /<\/?ul\b[^>]*>/gi;
  tagRe.lastIndex = start;
  let tm;
  while ((tm = tagRe.exec(src)) && tm.index < limitEnd) {
    if (tm[0].startsWith('</')) depth--;
    else depth++;
    if (depth === 0) {
      end = tm.index;
      break;
    }
  }
  const block = src.slice(start, end);

  const genres = [];
  const seenGenres = new Set();
  const genreRe = /<a\b[^>]*href=["'][^"']*\/genre\/[^"']*["'][^>]*>([\s\S]{0,120}?)<\/a>/gi;
  let gm;
  while ((gm = genreRe.exec(block))) {
    const raw = stripTags(gm[1]).trim();
    if (!raw) continue;
    const mapped = GENRE_AR_MAP[raw.toLowerCase()];
    const clean = mapped || (/[\u0600-\u06ff]/.test(raw) && raw.length <= 30 ? raw : '');
    if (!clean || seenGenres.has(clean)) continue;
    seenGenres.add(clean);
    genres.push(clean);
    if (genres.length >= 6) break;
  }

  const infoCategories = [];
  const seenInfoCats = new Set();
  const catLinkRe = /<a\b[^>]*href=["']([^"']*\/category\/[^"']*)["'][^>]*>([\s\S]{0,120}?)<\/a>/gi;
  let cm;
  while ((cm = catLinkRe.exec(block))) {
    let href = cm[1] || '';
    try { href = decodeURIComponent(new URL(href, 'https://myseed.sbs').pathname); } catch {
      try { href = decodeURIComponent(href); } catch {}
    }
    const label = stripTags(cm[2]).trim();
    const key = `${href}|${label}`;
    if (seenInfoCats.has(key)) continue;
    seenInfoCats.add(key);
    infoCategories.push({ href, label });
  }

  let releaseYear = 0;
  const yrLinkM = block.match(/<a\b[^>]*href=["'][^"']*\/release-year\/(\d{4})\/?["']/i);
  const yrLabelM = !yrLinkM ? block.match(/سنة\s*العرض\s*:\s*<[^>]*>?\s*(\d{4})/i) || block.match(/سنة\s*العرض\s*:\s*(\d{4})/i) : null;
  const yNum = Number((yrLinkM && yrLinkM[1]) || (yrLabelM && yrLabelM[1]) || 0);
  if (Number.isFinite(yNum) && yNum >= 1980 && yNum <= 2035) {
    releaseYear = yNum;
  }

  const qM = block.match(/<a\b[^>]*href=["'][^"']*\/quality\/[^"']*["'][^>]*>([\s\S]{0,80}?)<\/a>/i);
  const qualityBadge = qM ? stripTags(qM[1]).trim().slice(0, 32) : '';
  const isCamQuality = Boolean(qualityBadge && CAM_QUALITY_RE.test(qualityBadge));

  const extractListValue = (labelRe) => {
    const liRe = /<li\b[^>]*>([\s\S]*?)<\/li>/gi;
    let lm;
    while ((lm = liRe.exec(block))) {
      const inner = lm[1];
      if (!labelRe.test(stripTags(inner))) continue;
      const valM = inner.match(/class=["'][^"']*as-info-value[^"']*["'][^>]*>([\s\S]{0,200}?)<\/span>/i);
      if (valM) return stripTags(valM[1]).replace(/\s+/g, ' ').trim();
      const plain = stripTags(inner).replace(/\s+/g, ' ').trim();
      const idx = plain.indexOf(':');
      if (idx >= 0) return plain.slice(idx + 1).trim();
    }
    return '';
  };

  const extractLinksByPath = (pathRe, maxItems = 10) => {
    const out = [];
    const seen = new Set();
    const re = new RegExp(`<a\\b[^>]*href=["'][^"']*${pathRe}[^"']*["'][^>]*>([\\s\\S]{0,120}?)<\\/a>`, 'gi');
    let m;
    while ((m = re.exec(src))) {
      const clean = stripTags(m[1]).replace(/\s+/g, ' ').trim();
      if (!clean || clean.length < 2 || clean.length > 60) continue;
      if (/^(?:الممثلين|الاكثر بحثا|عرض الكل|المزيد)$/i.test(clean)) continue;
      if (seen.has(clean)) continue;
      seen.add(clean);
      out.push(clean);
      if (out.length >= maxItems) break;
    }
    return out;
  };

  const countryM = block.match(/<a\b[^>]*href=["'][^"']*\/country\/[^"']*["'][^>]*>([\s\S]{0,80}?)<\/a>/i);
  const country = (countryM ? stripTags(countryM[1]) : extractListValue(/بلد\s*العرض/)).replace(/\s+/g, ' ').trim().slice(0, 60);

  const langM = block.match(/<a\b[^>]*href=["'][^"']*\/language\/[^"']*["'][^>]*>([\s\S]{0,80}?)<\/a>/i);
  const language = (langM ? stripTags(langM[1]) : extractListValue(/لغة\s*العرض/)).replace(/\s+/g, ' ').trim().slice(0, 60);

  const durationText = extractListValue(/مدة\s*العرض/).slice(0, 60);
  const durationSec = parseDurationSecFromArabic(durationText);
  const ageRating = extractListValue(/المشاهدة\s*العائلية/).slice(0, 80);
  const addedDate = extractListValue(/تاريخ\s*الاضافة|تاريخ\s*الإضافة/).slice(0, 40);

  const actors = extractLinksByPath('\\/(?:actor|actors|cast)\\/', 15);
  const directors = extractLinksByPath('\\/(?:director|directors)\\/', 5);
  const writers = extractLinksByPath('\\/(?:writer|writers)\\/', 5);

  return {
    genres,
    infoCategories,
    releaseYear,
    qualityBadge,
    isCamQuality,
    country,
    language,
    durationText,
    durationSec,
    ageRating,
    addedDate,
    actors,
    directors,
    writers,
  };
}

function extractPostRating(html) {
  const src = String(html || '');
  const tIdx = src.search(/class=["'][^"']*title__single/i);
  const slice = (tIdx >= 0 ? src.slice(tIdx, tIdx + 5500) : src.slice(0, 35000))
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ');
  const boxM = slice.match(/<(?:a|div)\b[^>]*class=["'][^"']*rating__box(?![^"']*imdb__no__rating)[^"']*["'][^>]*>([\s\S]{0,800}?)<\/(?:a|div)>/i);
  if (!boxM) return null;
  const inner = boxM[1];
  const rateTxtM = inner.match(/class=["'][^"']*rate__txt[^"']*["'][^>]*>([\s\S]{0,120}?)<\/(?:span|div)>/i);
  const hay = rateTxtM ? stripTags(rateTxtM[1]) : stripTags(inner);
  const numM = hay.match(/(?<!\/)\b(\d{1,2}(?:\.\d)?)\b/);
  if (!numM) return null;
  const val = Number(numM[1]);
  if (!Number.isFinite(val) || val < 1 || val > 10) return null;
  return Math.round(val * 10) / 10;
}

export async function fetchArabSeedPageInfo(itemUrl, signal = null) {
  let cleanUrl = String(itemUrl || '').split('#')[0].trim().replace(/\/(?:watch|download)\/?$/i, '/');
  // Rewrite stale arabseeds.watch links directly to arabsed.watch
  try {
    const parsed = new URL(cleanUrl);
    if (parsed.hostname.toLowerCase().replace(/^www\./, '') === 'arabseeds.watch') {
      parsed.hostname = 'arabsed.watch';
      cleanUrl = parsed.href;
    }
  } catch {}

  const { html, finalUrl } = await fetchHtml(cleanUrl, { signal });
  const baseUrl = (() => {
    try { return new URL(finalUrl).origin; } catch { return 'https://myseed.sbs'; }
  })();

  const h1M = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const ogTitleM =
    html.match(/property=["']og:title["'][^>]*content=["']([^"']+)["']/i) ||
    html.match(/content=["']([^"']+)["'][^>]*property=["']og:title["']/i);
  const rawTitle = (h1M && h1M[1]) || (ogTitleM && ogTitleM[1]) || '';
  const epParsed = parseArabSeedEpisodeTitle(rawTitle, finalUrl);
  const title = epParsed.seriesTitle || cleanArabSeedTitle(rawTitle) || 'عمل';
  const titleEn = extractArabSeedEnglishTitle(title);
  const postMeta = extractPostInfoMeta(html);
  const rating = extractPostRating(html);
  const rawYear = postMeta.releaseYear || extractYear(rawTitle) || extractYear(title) || new Date().getFullYear();
  const year = Math.max(1980, Math.min(2035, Number(rawYear) || new Date().getFullYear()));
  const isCamQuality = Boolean(postMeta.isCamQuality || CAM_QUALITY_RE.test(rawTitle));

  const ogImgM =
    html.match(/property=["']og:image["'][^>]*content=["']([^"']+)["']/i) ||
    html.match(/content=["']([^"']+)["'][^>]*property=["']og:image["']/i);
  const postImgM = html.match(/class=["'][^"']*post__image[^"']*["'][\s\S]{0,400}?(?:data-src|src)=["'](https?:\/\/[^"']+)["']/i);
  const poster = decodeEntities((ogImgM && ogImgM[1]) || (postImgM && postImgM[1]) || '').trim();

  const synopsisAr = extractSynopsisFromItemHtml(html);
  const baseCategories = detectCategoriesFromPage(html, rawTitle, epParsed.isSeriesEpisode, postMeta);
  const categories = [...new Set([...baseCategories, ...postMeta.genres])].slice(0, 12);

  // Fetch /watch/ servers list (prefer exact watch__btn href, fallback to /watch/)
  const watchBtnM =
    html.match(/<a\b[^>]*class=["'][^"']*watch__btn[^"']*["'][^>]*href=["']([^"']+)["']/i) ||
    html.match(/<a\b[^>]*href=["']([^"']+\/watch\/?)["'][^>]*class=["'][^"']*watch__btn[^"']*["']/i);
  let watchUrl = finalUrl.replace(/\/?$/, '/') + 'watch/';
  if (watchBtnM && watchBtnM[1]) {
    try { watchUrl = new URL(decodeEntities(watchBtnM[1]), finalUrl).href; } catch {}
  }
  let watchFinalUrl = watchUrl;
  let watchFetchError = '';
  let servers = [];
  const seenUrls = new Set();
  const pushUnique = (list) => {
    for (const s of list) {
      if (!s || !s.url || seenUrls.has(s.url)) continue;
      seenUrls.add(s.url);
      servers.push(s);
    }
  };

  try {
    const wResp = await fetchHtml(watchUrl, { referer: finalUrl, signal });
    watchFinalUrl = wResp.finalUrl || watchUrl;
    const wBase = (() => {
      try { return new URL(watchFinalUrl).origin; } catch { return baseUrl; }
    })();

    // 1) MySeed AJAX (1080p / 720p unwrapped embeds)
    const ajaxServers = await fetchMySeedAjaxServers(wResp.html, watchFinalUrl, wBase, wResp.cookies, signal).catch(() => []);
    pushUnique(ajaxServers);

    // 2) Inline HTML servers (480p MySeed fallbacks + all ArabSed servers: VidSpeed, 1Vid, Mixdrop, VOE, OK.ru)
    const inlineServers = extractWatchServers(wResp.html, wBase);
    pushUnique(inlineServers);
  } catch (wErr) {
    watchFetchError = String((wErr && wErr.message) || wErr || '').slice(0, 200);
  }

  // 3) Fallback to /embeds/?id=<postId>
  if (!servers.length) {
    const postIdM =
      html.match(/data-post-id=["'](\d+)["']/i) ||
      html.match(/source_id["']?\s*[:=]\s*["']?(\d+)/i);
    if (postIdM) {
      try {
        const embResp = await fetchHtml(`${baseUrl}/embeds/?id=${postIdM[1]}`, { referer: finalUrl, signal });
        pushUnique(extractWatchServers(embResp.html, baseUrl));
      } catch {}
    }
  }

  // Always extract sibling episodes when /selary/ landing page or episodes__list exists
  const hasEpisodesList = /episodes__list/i.test(html) || /\/selary\//i.test(finalUrl);
  const siblingEpisodes = (epParsed.isSeriesEpisode || hasEpisodesList)
    ? extractSiblingEpisodes(html, finalUrl, baseUrl, epParsed.episodeNumber, rawTitle)
    : [];

  // 4) Fallback for /selary/... series landing pages: pull servers from the first episode's /watch/ page
  if (!servers.length && siblingEpisodes.length > 0) {
    const firstEpUrl = String(siblingEpisodes[0].url || '').replace(/\/?$/, '/');
    if (firstEpUrl && firstEpUrl !== finalUrl) {
      try {
        const epResp = await fetchHtml(firstEpUrl, { referer: finalUrl, signal });
        const epFinal = epResp.finalUrl || firstEpUrl;
        const epWatchBtn =
          epResp.html.match(/<a\b[^>]*class=["'][^"']*watch__btn[^"']*["'][^>]*href=["']([^"']+)["']/i) ||
          epResp.html.match(/<a\b[^>]*href=["']([^"']+\/watch\/?)["'][^>]*class=["'][^"']*watch__btn[^"']*["']/i);
        const epWatchUrl = epWatchBtn && epWatchBtn[1]
          ? new URL(decodeEntities(epWatchBtn[1]), epFinal).href
          : epFinal.replace(/\/?$/, '/') + 'watch/';
        const wResp2 = await fetchHtml(epWatchUrl, { referer: epFinal, signal });
        watchFinalUrl = wResp2.finalUrl || epWatchUrl;
        const wBase2 = (() => {
          try { return new URL(watchFinalUrl).origin; } catch { return baseUrl; }
        })();
        const ajax2 = await fetchMySeedAjaxServers(wResp2.html, watchFinalUrl, wBase2, wResp2.cookies, signal).catch(() => []);
        pushUnique(ajax2);
        pushUnique(extractWatchServers(wResp2.html, wBase2));
        watchFetchError = '';
      } catch (epErr) {
        watchFetchError = watchFetchError || String((epErr && epErr.message) || epErr || '').slice(0, 200);
      }
    }
  }

  // Keep reliable non-direct embeds ahead of direct /vids.php gateway
  servers.sort((a, b) => (a.isDirect ? 1 : 0) - (b.isDirect ? 1 : 0));

  return {
    source: 'arabseed',
    pageUrl: finalUrl,
    watchUrl: watchFinalUrl,
    watchFetchError,
    title,
    title_ar: title,
    title_en: titleEn,
    year,
    episodeNumber: epParsed.episodeNumber,
    episodeCount: siblingEpisodes.length || 1,
    isSeriesEpisode: epParsed.isSeriesEpisode || (/\/selary\//i.test(finalUrl) && siblingEpisodes.length > 0),
    poster,
    synopsis: synopsisAr,
    synopsis_ar: synopsisAr,
    synopsis_en: '',
    categories,
    genres: postMeta.genres,
    rating,
    country: postMeta.country,
    language: postMeta.language,
    durationText: postMeta.durationText,
    durationSec: postMeta.durationSec,
    ageRating: postMeta.ageRating,
    addedDate: postMeta.addedDate,
    actors: postMeta.actors,
    directors: postMeta.directors,
    writers: postMeta.writers,
    qualityBadge: postMeta.qualityBadge,
    isCamQuality,
    servers,
    serverUrls: servers.map((s) => s.url),
    siblingEpisodes,
  };
}
