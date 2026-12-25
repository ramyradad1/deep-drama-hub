/**
 * lib/arabseed.mjs — سحب كتالوج عرب سيد بالكامل من https://arabseeds.watch/one
 * يدعم الأفلام والمسلسلات والأنمي ومسلسلات رمضان والبرامج التلفزيونية والمصارعة الحرة،
 * مع تجميع حلقات المسلسلات تحت اسم المسلسل الأصلي واستخراج كل السيرفرات (Mixdrop + DoodStream).
 */

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export const ARABSEED_DOMAINS = ['arabseeds.watch', 'arabseed.ink', 'arabseed.show', 'arabseed.tv', 'arabseed.cc', 'asd.homes'];

const FILM_CAT_IDS = [
  134, 377, 2592, 551, 2862, 1160, 82398, 65091, 79967, 65347, 65104, 64459, 79072, 79001, 24646, 79013, 80372,
  79003, 80323, 79029, 67581,
];

const SERIES_CAT_IDS = [
  34, 2, 8, 1428, 3953, 4335, 79759, 79835, 79551, 67331, 79561, 64550, 64891, 81708, 64562,
];

const SUBCAT_IDS = {
  // Films
  films: FILM_CAT_IDS,
  'foreign-movies': [134, 65347, 65104, 64459, 24646, 79013],
  foreign: [134, 65347, 65104, 64459, 24646, 79013],
  'arabic-movies': [377, 65091, 80372],
  arabic: [377, 65091, 80372],
  'indian-movies': [2592, 79967, 67581],
  indian: [2592, 79967, 67581],
  'asian-movies': [551, 79003],
  asian: [551, 79003],
  'turkish-movies': [2862, 80323, 79029],
  turkish: [2862, 80323, 79029],
  'anime-movies': [1160, 79072],
  anime: [1160, 79072],
  'dubbed-movies': [82398, 79013],
  'cartoon-movies': [79072],
  'documentary-movies': [79001],
  // Series
  series: SERIES_CAT_IDS,
  'foreign-series': [34, 79759, 64562],
  'arabic-series': [1428, 64550],
  'turkish-series': [3953, 67331],
  'asian-series': [2, 79551],
  'indian-series': [4335],
  'anime-series': [8, 79835, 64891],
  ramadan: [81708],
  'ramadan-series': [81708],
  // Shows & WWE
  'tv-shows': [72941, 64538, 79040],
  wrestling: [725],
};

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

export function isArabSeedUrl(url) {
  try {
    const h = new URL(String(url || '').trim()).hostname.toLowerCase().replace(/^www\./, '');
    if (!h) return false;
    if (ARABSEED_DOMAINS.some((d) => h === d || h.endsWith('.' + d))) return true;
    return /(?:^|\.)arabseeds?\./i.test(h);
  } catch {
    return false;
  }
}

export function cleanArabSeedTitle(raw) {
  let s = stripTags(raw);
  s = s
    .replace(/^\s*(?:نسخة\s+[^|–—]+\s*[|–—]\s*)+/i, '')
    .replace(/^\s*(?:مشاهدة\s+و\s*تحميل|مشاهدة|تحميل)\s+/i, '')
    .replace(/\s*[–—|-]?\s*(?:عرب\s*سيد|arabseed(?:s)?)\s*$/i, '')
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

export function parseArabSeedEpisodeTitle(rawTitle) {
  const cleaned = cleanArabSeedTitle(rawTitle);
  const epRe = /[\s\-–—|:]+(?:الحلقة|حلقة|الحلقه|حلقه)\s*0*(\d{1,4})\b.*$/i;
  const m = cleaned.match(epRe);
  if (m) {
    const epNum = Math.max(1, parseInt(m[1], 10) || 1);
    const parentTitle = cleaned.slice(0, m.index).replace(/[\s\-–—|:]+$/g, '').trim();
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
  return /^(?:مسلسل|انمي|أنمي|برنامج)\b/i.test(t) || /\bالحلقة\s*\d+\b/i.test(t) || /\bالموسم\s+(?:الاول|الأول|الثاني|الثالث|الرابع|الخامس|\d+)/i.test(t);
}

function normalizeBaseUrl(baseUrl) {
  return String(baseUrl || 'https://arabseeds.watch').trim().replace(/\/+$/, '');
}

async function fetchJson(url, signal = null, timeoutMs = 25000) {
  const res = await fetch(url, {
    headers: { 'user-agent': UA, accept: 'application/json', 'accept-language': 'ar,en;q=0.9' },
    redirect: 'follow',
    signal: signal || AbortSignal.timeout(timeoutMs),
  });
  return { res, json: res.ok ? await res.json().catch(() => null) : null };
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
  return { html: await res.text(), finalUrl: res.url || url };
}

function normalizeSubKey(subCategory = 'all') {
  return String(subCategory || 'all').trim().toLowerCase().replace(/^arabseed-?/, '') || 'all';
}

let cachedFilmCatIds = null;
let cachedFilmCatAt = 0;

async function resolveCategoryIds(base, subKey, signal = null) {
  if (subKey === 'all' || subKey === 'one') return null; // entire /one catalog (no category filter)
  if (subKey === 'films') {
    if (cachedFilmCatIds && Date.now() - cachedFilmCatAt < 6 * 60 * 60 * 1000) {
      return cachedFilmCatIds;
    }
    const found = new Set(FILM_CAT_IDS);
    try {
      for (let p = 1; p <= 5; p++) {
        const { res, json } = await fetchJson(
          `${base}/wp-json/wp/v2/categories?per_page=100&page=${p}&_fields=id,parent,slug,name,count`,
          signal,
          15000,
        );
        if (!res.ok || !Array.isArray(json) || !json.length) break;
        for (const c of json) {
          if (!c || !Number(c.id)) continue;
          const label = `${c.slug || ''} ${c.name || ''}`;
          if ((Number(c.parent) === 1741 || /film|movie|افلام|أفلام/i.test(label)) && Number(c.count) > 0) {
            found.add(Number(c.id));
          }
        }
        if (json.length < 100) break;
      }
      if (found.size > 0) {
        cachedFilmCatIds = [...found];
        cachedFilmCatAt = Date.now();
      }
    } catch {}
    return [...found];
  }
  return SUBCAT_IDS[subKey] || null;
}

function categoryListingPaths(subKey) {
  const map = {
    all: ['/one/', '/category/films/', '/category/tv/'],
    one: ['/one/', '/category/films/', '/category/tv/'],
    films: ['/category/films/'],
    series: ['/category/tv/'],
    foreign: ['/category/films/foreign-movies/'],
    'foreign-movies': ['/category/films/foreign-movies/'],
    arabic: ['/category/films/arabic-movies/'],
    'arabic-movies': ['/category/films/arabic-movies/'],
    indian: ['/category/films/indian-movies/'],
    'indian-movies': ['/category/films/indian-movies/'],
    asian: ['/category/films/asian-movies/'],
    'asian-movies': ['/category/films/asian-movies/'],
    turkish: ['/category/films/turkish-movies/'],
    'turkish-movies': ['/category/films/turkish-movies/'],
    anime: ['/category/anime/anime-movies/'],
    'anime-movies': ['/category/anime/anime-movies/'],
    'foreign-series': ['/category/tv/foreign-series/'],
    'arabic-series': ['/category/tv/arabic-series/'],
    'turkish-series': ['/category/tv/turkish-series/'],
    'asian-series': ['/category/tv/asian-series/'],
    'indian-series': ['/category/tv/indian-tv-series/'],
    'anime-series': ['/category/anime/anime-series/'],
    ramadan: ['/category/مسلسلات-رمضان-2026/'],
    'tv-shows': ['/category/برامج-تلفزيونية/'],
    wrestling: ['/category/wwe-shows/'],
  };
  return map[subKey] || ['/one/'];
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
  baseUrl = 'https://arabseeds.watch',
  subCategory = 'all',
  limit = 0,
  startPage = 1,
  stopOnSeen = false,
  seenSet = null,
  signal = null,
  onProgress = null,
} = {}) {
  const base = normalizeBaseUrl(baseUrl);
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

  // 1) WordPress REST API (الأسرع والأشمل — يسحب كل /one أو التصنيف المحدد)
  const catIds = await resolveCategoryIds(base, subKey, signal);
  let usedWp = false;
  let wpFailed = false;
  while (true) {
    if (signal && signal.aborted) { aborted = true; break; }
    const remaining = maxItems > 0 ? maxItems - items.length : 100;
    if (maxItems > 0 && remaining <= 0) break;
    const perPage = Math.max(1, Math.min(100, remaining > 0 ? Math.min(100, remaining + (filmsOnly ? 15 : 0)) : 100));
    const params = new URLSearchParams({
      per_page: String(perPage),
      page: String(page),
      _fields: 'id,date_gmt,link,title,categories',
    });
    if (Array.isArray(catIds) && catIds.length > 0) {
      params.set('categories', catIds.join(','));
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
      if (!usedWp && (!res || res.status >= 500)) wpFailed = true;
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
      localSeen.add(url);
      const id = p.id !== undefined ? `asd:${p.id}` : url;
      const title = cleanArabSeedTitle(rawTitle) || url;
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

  // 2) Fallback: كشط صفحات HTML مباشرة من /one/ أو /category/...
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
        if (listPath === '/one/') break; // /one/ is homepage showcase, don't paginate /one/page/2
        if (stopOnSeen && pageSeen > 0 && pageNew === 0) break;
        page++;
      }
      if (aborted || (maxItems > 0 && items.length >= maxItems)) break;
    }
  }

  return {
    ok: true,
    domain: 'arabseeds.watch',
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
  return crawlArabSeedCatalog({ ...opts, subCategory: opts.subCategory && opts.subCategory !== 'all' ? opts.subCategory : 'films' });
}

export async function fetchArabSeedLatestAll({ baseUrl = 'https://arabseeds.watch', limit = 25, signal = null } = {}) {
  const res = await crawlArabSeedCatalog({ baseUrl, subCategory: 'all', limit, signal });
  return { ...res, source: 'arabseed-one-wp' };
}

export async function fetchArabSeedLatestFilms({ baseUrl = 'https://arabseeds.watch', limit = 25, signal = null } = {}) {
  const res = await crawlArabSeedCatalog({ baseUrl, subCategory: 'films', limit, signal });
  return { ...res, source: 'arabseed-films-wp' };
}

function detectCategoriesFromBreadcrumb(html, rawTitle, isEp) {
  const bcMatch = html.match(/<div[^>]*class=["'][^"']*bread__crumbs[^"']*["'][^>]*>([\s\S]{0,1800}?)<\/div>/i);
  const haystack = bcMatch ? bcMatch[1] : String(rawTitle || '');
  const cleanTitle = stripTags(rawTitle || '');
  const isDubbed = /مدبلج|dubbed/i.test(`${haystack} ${cleanTitle}`);

  // Wrestling / TV Shows
  if (/wwe-shows|المصارع/i.test(haystack)) {
    return ['المصارعة الحرة', 'سينما'];
  }
  if (/برامج[\s-]+تلفزيونية|tv-shows|عروض[\s-]+وحفلات/i.test(haystack) || /^برنامج\b/i.test(cleanTitle)) {
    return ['برامج تلفزيونية', 'سينما'];
  }

  // Series detection
  const looksSeries = isEp || /\/category\/tv\/|مسلسلات|anime-series/i.test(haystack) || /^(?:مسلسل|انمي|أنمي)\b/i.test(cleanTitle);
  if (looksSeries) {
    let primary = 'مسلسلات أجنبي';
    if (/رمضان|ramadan/i.test(haystack)) primary = 'مسلسلات رمضان';
    else if (/anime-series|انمي|أنمي|الانميات|الأنميات|كرتون/i.test(haystack)) primary = 'مسلسلات أنمي';
    else if (/turkish-series|مسلسلات\s+تركي/i.test(haystack)) primary = 'مسلسلات تركي';
    else if (/arabic-series|مسلسلات\s+عربي/i.test(haystack)) primary = 'مسلسلات عربي';
    else if (/indian-tv-series|مسلسلات\s+هندي/i.test(haystack)) primary = 'مسلسلات هندي';
    else if (/asian-series|مسلسلات\s+(?:آ|أ|ا)سيو/i.test(haystack)) primary = 'مسلسلات آسيوية';
    else primary = 'مسلسلات أجنبي';
    return [primary, 'مسلسل', isDubbed ? 'مدبلج' : 'مترجم', 'سينما'];
  }

  // Film detection
  let filmPrimary = 'أفلام أجنبي';
  if (/وثائقي/i.test(haystack)) filmPrimary = 'أفلام وثائقية';
  else if (/كرتون/i.test(haystack)) filmPrimary = 'أفلام كرتون';
  else if (/anime-movies|افلام\s+انمي|أفلام\s+أنمي/i.test(haystack)) filmPrimary = 'أفلام أنمي';
  else if (/turkish-movies|افلام\s+تركي|أفلام\s+تركي/i.test(haystack)) filmPrimary = 'أفلام تركي';
  else if (/indian-movies|افلام\s+هندي|أفلام\s+هندي/i.test(haystack)) filmPrimary = 'أفلام هندي';
  else if (/asian-movies|افلام\s+(?:آ|أ|ا)سيو|أفلام\s+(?:آ|أ|ا)سيو/i.test(haystack)) filmPrimary = 'أفلام آسيوي';
  else if (/arabic-movies|افلام\s+عربي|أفلام\s+عربي/i.test(haystack)) filmPrimary = 'أفلام عربي';
  else if (/مدبلج/i.test(haystack)) filmPrimary = 'أفلام مدبلجة';

  const tags = [filmPrimary, 'فيلم', isDubbed ? 'مدبلج' : 'مترجم', 'سينما'];
  if (isDubbed && filmPrimary !== 'أفلام مدبلجة') tags.push('أفلام مدبلجة');
  return [...new Set(tags)];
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

function extractWatchUrls(watchHtml) {
  const urls = [];
  const seen = new Set();
  const push = (raw) => {
    const u = decodeEntities(String(raw || '').trim());
    if (!u || !/^https?:\/\//i.test(u)) return;
    if (/\$\{/.test(u)) return;
    if (isArabSeedUrl(u)) return;
    if (seen.has(u)) return;
    seen.add(u);
    urls.push(u);
  };
  let m;
  const dataSrcRe = /<li[^>]*class=["'][^"']*server-item[^"']*["'][^>]*data-src=["']([^"']+)["']/gi;
  while ((m = dataSrcRe.exec(watchHtml))) push(m[1]);
  const anyDataSrcRe = /data-src=["'](https?:\/\/[^"']+)["']/gi;
  while ((m = anyDataSrcRe.exec(watchHtml))) push(m[1]);
  const iframeRe = /<iframe[^>]+(?:src|data-src)=["'](https?:\/\/[^"']+)["']/gi;
  while ((m = iframeRe.exec(watchHtml))) push(m[1]);
  return urls;
}

export async function fetchArabSeedPageInfo(itemUrl, signal = null) {
  const cleanUrl = String(itemUrl || '').split('#')[0].trim().replace(/\/(?:watch|download)\/?$/i, '/');
  const { html, finalUrl } = await fetchHtml(cleanUrl, { signal });
  const baseUrl = (() => { try { return new URL(finalUrl).origin; } catch { return 'https://arabseeds.watch'; } })();

  const h1M = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const ogTitleM =
    html.match(/property=["']og:title["'][^>]*content=["']([^"']+)["']/i) ||
    html.match(/content=["']([^"']+)["'][^>]*property=["']og:title["']/i);
  const rawTitle = (h1M && h1M[1]) || (ogTitleM && ogTitleM[1]) || '';
  const epParsed = parseArabSeedEpisodeTitle(rawTitle);
  const title = epParsed.seriesTitle || cleanArabSeedTitle(rawTitle) || 'عمل';
  const titleEn = extractArabSeedEnglishTitle(title);
  const year = extractYear(rawTitle) || extractYear(title) || new Date().getFullYear();

  const ogImgM =
    html.match(/property=["']og:image["'][^>]*content=["']([^"']+)["']/i) ||
    html.match(/content=["']([^"']+)["'][^>]*property=["']og:image["']/i);
  const postImgM = html.match(/class=["'][^"']*post__image[^"']*["'][\s\S]{0,400}?(?:data-src|src)=["'](https?:\/\/[^"']+)["']/i);
  const poster = decodeEntities((ogImgM && ogImgM[1]) || (postImgM && postImgM[1]) || '').trim();

  const synopsisAr = extractSynopsisFromItemHtml(html);
  const categories = detectCategoriesFromBreadcrumb(html, rawTitle, epParsed.isSeriesEpisode);

  // Fetch /watch/ servers list
  const watchUrl = cleanUrl.replace(/\/?$/, '/') + 'watch/';
  let serverUrls = [];
  try {
    const { html: watchHtml } = await fetchHtml(watchUrl, { referer: finalUrl, signal });
    serverUrls = extractWatchUrls(watchHtml);
  } catch {}

  // Fallback to /embeds/?id=<postId>
  if (!serverUrls.length) {
    const postIdM = html.match(/data-post-id=["'](\d+)["']/i) || html.match(/source_id["']?\s*[:=]\s*["']?(\d+)/i);
    if (postIdM) {
      try {
        const { html: embHtml } = await fetchHtml(`${baseUrl}/embeds/?id=${postIdM[1]}`, { referer: finalUrl, signal });
        serverUrls = extractWatchUrls(embHtml);
      } catch {}
    }
  }

  return {
    pageUrl: finalUrl,
    title,
    title_ar: title,
    title_en: titleEn,
    year,
    episodeNumber: epParsed.episodeNumber,
    isSeriesEpisode: epParsed.isSeriesEpisode,
    poster,
    synopsis: synopsisAr,
    synopsis_ar: synopsisAr,
    synopsis_en: '',
    categories,
    serverUrls,
  };
}
