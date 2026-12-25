/**
 * lib/arabseed.mjs — سحب أفلام عرب سيد (arabseeds.watch/category/films/)
 * يدعم WordPress REST API مع fallback تلقائي لكشط صفحات HTML، ويستخرج كل السيرفرات (Mixdrop + DoodStream)
 * والبوستر والقصة والتصنيف وسنة الإصدار بدون أي مكتبات خارجية.
 */

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export const ARABSEED_DOMAINS = ['arabseeds.watch', 'arabseed.ink', 'arabseed.show', 'arabseed.tv', 'arabseed.cc', 'asd.homes'];

const FALLBACK_FILM_CAT_IDS = [
  134, 377, 2592, 551, 2862, 1160, 82398, 65091, 79967, 65347, 65104, 64459, 79072, 79001, 24646, 79013, 80372,
  79003, 80323, 79029, 67581,
];

const SUBCAT_IDS = {
  foreign: [134, 65347, 65104, 64459, 24646, 79013],
  arabic: [377, 65091, 80372],
  indian: [2592, 79967, 67581],
  asian: [551, 79003],
  turkish: [2862, 80323, 79029],
  anime: [1160, 79072],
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
  return decodeEntities(String(html || '').replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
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
    .replace(/^\s*(?:فيلم|فلم)\s+/i, '')
    .replace(/\s*(?:مترجم(?:ة)?|مدبلج(?:ة)?)\s*$/i, '')
    .replace(/\s*\b(?:19|20)\d{2}\b\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const m = cleaned.match(/[A-Za-z][A-Za-z0-9'’:&.,!?\-\s]{1,120}/);
  if (!m) return '';
  const candidate = m[0].replace(/\s+/g, ' ').replace(/[-–—:|]+$/g, '').trim();
  return candidate.length >= 2 ? candidate : '';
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

let cachedFilmCatIds = null;
let cachedFilmCatAt = 0;

async function resolveFilmCategoryIds(base, subCategory = 'all', signal = null) {
  const sub = String(subCategory || 'all').trim().toLowerCase().replace(/^arabseed-?/, '');
  if (sub && sub !== 'all' && sub !== 'films' && SUBCAT_IDS[sub]) {
    return SUBCAT_IDS[sub];
  }
  if (cachedFilmCatIds && Date.now() - cachedFilmCatAt < 6 * 60 * 60 * 1000) {
    return cachedFilmCatIds;
  }
  const found = new Set(FALLBACK_FILM_CAT_IDS);
  try {
    for (let p = 1; p <= 5; p++) {
      const { res, json } = await fetchJson(`${base}/wp-json/wp/v2/categories?per_page=100&page=${p}&_fields=id,parent,slug,name,count`, signal, 15000);
      if (!res.ok || !Array.isArray(json) || !json.length) break;
      for (const c of json) {
        if (!c || !Number(c.id)) continue;
        const label = `${c.slug || ''} ${c.name || ''}`;
        if (Number(c.parent) === 1741 || /film|movie|افلام|أفلام/i.test(label)) {
          if (Number(c.count) > 0) found.add(Number(c.id));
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

function categoryListingPath(subCategory = 'all') {
  const sub = String(subCategory || 'all').trim().toLowerCase().replace(/^arabseed-?/, '');
  const map = {
    foreign: '/category/films/foreign-movies/',
    arabic: '/category/films/arabic-movies/',
    indian: '/category/films/indian-movies/',
    asian: '/category/films/asian-movies/',
    turkish: '/category/films/turkish-movies/',
    anime: '/category/films/anime-movies/',
  };
  return map[sub] || '/category/films/';
}

function parseFilmListingHtml(html, baseUrl) {
  const items = [];
  const seen = new Set();
  const ulStart = html.indexOf('movie__blocks__ul');
  const slice = ulStart >= 0 ? html.slice(ulStart, html.indexOf('</ul>', ulStart) > ulStart ? html.indexOf('</ul>', ulStart) : ulStart + 40000) : html;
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
    const titleInnerM = inner.match(/class=["'][^"']*post__title[^"']*["'][^>]*>([\s\S]*?)<\/div>/i) || inner.match(/<h[2-4][^>]*>([\s\S]*?)<\/h[2-4]>/i);
    const rawTitle = (titleAttrM && titleAttrM[1]) || (titleInnerM && titleInnerM[1]) || '';
    const title = cleanArabSeedTitle(rawTitle);
    if (!title || isSeriesTitle(rawTitle)) return;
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

export async function crawlArabSeedFilms({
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
  const catIds = await resolveFilmCategoryIds(base, subCategory, signal);
  let usedWp = false;
  let wpFailed = false;
  while (true) {
    if (signal && signal.aborted) { aborted = true; break; }
    const remaining = maxItems > 0 ? maxItems - items.length : 100;
    if (maxItems > 0 && remaining <= 0) break;
    const perPage = Math.max(1, Math.min(100, remaining > 0 ? Math.min(100, remaining + 15) : 100));
    const params = new URLSearchParams({
      categories: catIds.join(','),
      per_page: String(perPage),
      page: String(page),
      _fields: 'id,date_gmt,link,title,categories',
    });
    let res = null;
    let json = null;
    try {
      const out = await fetchJson(`${base}/wp-json/wp/v2/posts?${params.toString()}`, signal, 30000);
      res = out.res;
      json = out.json;
    } catch (e) {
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
      if (isSeriesTitle(rawTitle)) continue;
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

  // 2) Fallback: كشط صفحات HTML مباشرة من /category/films/page/N/
  if (wpFailed && !aborted && !items.length) {
    const listPath = categoryListingPath(subCategory);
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
      const parsed = parseFilmListingHtml(html, base);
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
      if (stopOnSeen && pageSeen > 0 && pageNew === 0) break;
      page++;
    }
  }

  return {
    ok: true,
    domain: 'arabseeds.watch',
    category: `arabseed-${subCategory || 'all'}`,
    items,
    totalOnSite: totalOnSite || items.length,
    totalPages,
    pagesFetched,
    newCount,
    seenCount,
    aborted,
  };
}

export async function fetchArabSeedLatestFilms({ baseUrl = 'https://arabseeds.watch', limit = 25, signal = null } = {}) {
  const res = await crawlArabSeedFilms({ baseUrl, subCategory: 'all', limit, signal });
  return { ...res, source: 'arabseed-wp' };
}

function detectSubGenre(html, title) {
  const bcMatch = html.match(/<div[^>]*class=["'][^"']*bread__crumbs[^"']*["'][^>]*>([\s\S]{0,1800}?)<\/div>/i);
  const haystack = bcMatch ? bcMatch[1] : String(title || '');
  if (/افلام\s+تركي|أفلام\s+تركي|turkish-movies/i.test(haystack)) return 'أفلام تركي';
  if (/افلام\s+هندي|أفلام\s+هندي|indian-movies/i.test(haystack)) return 'أفلام هندي';
  if (/افلام\s+اسيوي|أفلام\s+آسيوي|asian-movies/i.test(haystack)) return 'أفلام آسيوي';
  if (/افلام\s+انمي|أفلام\s+أنمي|anime-movies|افلام\s+كرتون/i.test(haystack)) return 'أفلام أنمي';
  if (/افلام\s+عربي|أفلام\s+عربي|arabic-movies/i.test(haystack)) return 'أفلام عربي';
  return 'أفلام أجنبي';
}

function extractSynopsisFromFilmHtml(html) {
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

function extractWatchUrls(watchHtml, baseUrl) {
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

export async function fetchArabSeedPageInfo(filmUrl, signal = null) {
  const cleanUrl = String(filmUrl || '').split('#')[0].trim().replace(/\/(?:watch|download)\/?$/i, '/');
  const { html, finalUrl } = await fetchHtml(cleanUrl, { signal });
  const baseUrl = (() => { try { return new URL(finalUrl).origin; } catch { return 'https://arabseeds.watch'; } })();

  const h1M = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const ogTitleM = html.match(/property=["']og:title["'][^>]*content=["']([^"']+)["']/i) || html.match(/content=["']([^"']+)["'][^>]*property=["']og:title["']/i);
  const rawTitle = (h1M && h1M[1]) || (ogTitleM && ogTitleM[1]) || '';
  const title = cleanArabSeedTitle(rawTitle) || 'فيلم';
  const titleEn = extractArabSeedEnglishTitle(rawTitle);
  const year = extractYear(rawTitle) || extractYear(title) || new Date().getFullYear();

  const ogImgM = html.match(/property=["']og:image["'][^>]*content=["']([^"']+)["']/i) || html.match(/content=["']([^"']+)["'][^>]*property=["']og:image["']/i);
  const postImgM = html.match(/class=["'][^"']*post__image[^"']*["'][\s\S]{0,400}?(?:data-src|src)=["'](https?:\/\/[^"']+)["']/i);
  const poster = decodeEntities((ogImgM && ogImgM[1]) || (postImgM && postImgM[1]) || '').trim();

  const synopsisAr = extractSynopsisFromFilmHtml(html);
  const isDubbed = /مدبلج/.test(stripTags(rawTitle));
  const subGenre = detectSubGenre(html, rawTitle);
  const categories = ['فيلم', subGenre, isDubbed ? 'مدبلج' : 'مترجم'];

  // Fetch /watch/ servers list
  const watchUrl = cleanUrl.replace(/\/?$/, '/') + 'watch/';
  let serverUrls = [];
  try {
    const { html: watchHtml } = await fetchHtml(watchUrl, { referer: finalUrl, signal });
    serverUrls = extractWatchUrls(watchHtml, baseUrl);
  } catch {}

  // Fallback to /embeds/?id=<postId>
  if (!serverUrls.length) {
    const postIdM = html.match(/data-post-id=["'](\d+)["']/i) || html.match(/source_id["']?\s*[:=]\s*["']?(\d+)/i);
    if (postIdM) {
      try {
        const { html: embHtml } = await fetchHtml(`${baseUrl}/embeds/?id=${postIdM[1]}`, { referer: finalUrl, signal });
        serverUrls = extractWatchUrls(embHtml, baseUrl);
      } catch {}
    }
  }

  return {
    pageUrl: finalUrl,
    title,
    title_ar: title,
    title_en: titleEn,
    year,
    poster,
    synopsis: synopsisAr,
    synopsis_ar: synopsisAr,
    synopsis_en: '',
    categories,
    serverUrls,
  };
}
