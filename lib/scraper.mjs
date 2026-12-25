/**
 * lib/scraper.mjs — البحث داخل ديب دراما واستخراج قوائم الحلقات من صفحات المسلسلات
 * بدون أي مكتبات خارجية.
 */

import { extractPageSynopsis } from './core.mjs';
import { crawlArabSeedCatalog, crawlArabSeedSmartTraffic } from './arabseed.mjs';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';

export const DEFAULT_DOMAINS = ['deep-drama.net', 'deep-drama.com'];

export function isDeepDramaUrl(url, customDomains = []) {
  try {
    const h = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
    const all = [...DEFAULT_DOMAINS, ...(customDomains || [])]
      .map((d) => String(d || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, ''))
      .filter(Boolean);
    return all.some((d) => h === d || h.endsWith('.' + d));
  } catch {
    return false;
  }
}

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
    .replace(/&nbsp;/g, ' ');
}

function stripTags(html) {
  return decodeEntities(String(html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
}

function cleanTitle(t) {
  return stripTags(t)
    .replace(/\s*[–—-]\s*ديب دراما\s*$/i, '')
    .replace(/^مشاهدة\s+/, '')
    .replace(/\s+مترجم\s+كامل\s+جميع\s+الحلقات\s*$/, '')
    .trim();
}

async function fetchHtml(url, signal = null) {
  const res = await fetch(url, {
    headers: { 'user-agent': UA, 'accept-language': 'ar,en;q=0.9' },
    redirect: 'follow',
    signal: signal || AbortSignal.timeout(30000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} أثناء فتح ${url}`);
  return { html: await res.text(), finalUrl: res.url || url };
}

function isSkippedNavPath(urlStr) {
  try {
    const p = new URL(urlStr).pathname.toLowerCase();
    if (!p || p === '/' || p.length < 2) return true;
    return /^\/(category|tag|author|page|wp-admin|wp-login|wp-content|feed|search|about|contact|privacy|dmca|terms|faq)\b/.test(p);
  } catch {
    return true;
  }
}

export function parseSearchHtml(html, baseUrl) {
  const results = [];
  const seen = new Set();
  const baseHost = (() => {
    try { return new URL(baseUrl).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; }
  })();

  const push = (rawUrl, rawTitle, rawPoster, rawBadge = '') => {
    let abs = '';
    try {
      abs = new URL(decodeEntities(rawUrl), baseUrl).href;
    } catch {
      return;
    }
    if (isSkippedNavPath(abs)) return;
    try {
      const h = new URL(abs).hostname.toLowerCase().replace(/^www\./, '');
      if (baseHost && h !== baseHost) return;
    } catch {
      return;
    }
    const norm = abs.split('#')[0];
    if (seen.has(norm)) return;
    const title = cleanTitle(rawTitle);
    if (!title || title.length < 2) return;
    seen.add(norm);
    let poster = '';
    if (rawPoster) {
      try { poster = new URL(decodeEntities(rawPoster), baseUrl).href; } catch {}
    }
    results.push({ url: norm, title, poster, badge: stripTags(rawBadge).slice(0, 30) });
  };

  // 1) بطاقات <article>
  const articleRe = /<article\b[^>]*>([\s\S]*?)<\/article>/gi;
  let m;
  while ((m = articleRe.exec(html))) {
    const block = m[1];
    const linkM = block.match(/<a[^>]+href=["']([^"']+)["'][^>]*>/i);
    if (!linkM) continue;
    const titleM =
      block.match(/<h[1-4][^>]*>([\s\S]*?)<\/h[1-4]>/i) ||
      block.match(/title=["']([^"']+)["']/i) ||
      block.match(/alt=["']([^"']+)["']/i);
    const imgM =
      block.match(/data-(?:lazy-)?src=["']([^"']+\.(?:jpg|jpeg|png|webp)[^"']*)["']/i) ||
      block.match(/<img[^>]+src=["']([^"']+)["']/i);
    const badgeM = block.match(/class=["'][^"']*(?:badge|ep|quality|status|tag)[^"']*["'][^>]*>([\s\S]*?)<\/(?:span|div)>/i);
    push(linkM[1], titleM ? titleM[1] : '', imgM ? imgM[1] : '', badgeM ? badgeM[1] : '');
  }

  // 2) fallback: روابط تحتوي على صورة <img>
  if (results.length < 2) {
    const aImgRe = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]{0,600}?<img[^>]+>[\s\S]{0,200}?)<\/a>/gi;
    while ((m = aImgRe.exec(html))) {
      const href = m[1];
      const inner = m[2];
      const imgM =
        inner.match(/data-(?:lazy-)?src=["']([^"']+\.(?:jpg|jpeg|png|webp)[^"']*)["']/i) ||
        inner.match(/src=["']([^"']+)["']/i);
      const altM = inner.match(/alt=["']([^"']+)["']/i);
      const txt = stripTags(inner) || (altM ? altM[1] : '');
      push(href, txt, imgM ? imgM[1] : '');
    }
  }

  return results.slice(0, 30);
}

function extractFirstImgUrl(html, baseUrl = '') {
  const s = String(html || '');
  const m =
    s.match(/data-(?:lazy-)?src=["']([^"']+\.(?:jpg|jpeg|png|webp)[^"']*)["']/i) ||
    s.match(/<img[^>]+src=["']([^"']+)["']/i);
  if (!m || !m[1]) return '';
  const raw = decodeEntities(m[1]).trim();
  if (/^https?:\/\//i.test(raw)) return raw;
  if (raw.startsWith('//')) return 'https:' + raw;
  if (baseUrl) {
    try { return new URL(raw, baseUrl).href; } catch {}
  }
  return '';
}

function unCdata(str) {
  return String(str || '').replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, '$1').trim();
}

export function parseWpPostsJson(posts, baseUrl = '') {
  if (!Array.isArray(posts)) return [];
  const items = [];
  const seen = new Set();
  for (const p of posts) {
    if (!p || !p.link) continue;
    const url = String(p.link).split('#')[0];
    if (seen.has(url)) continue;
    seen.add(url);
    const rawTitle = (p.title && (p.title.rendered || p.title)) || '';
    const title = cleanTitle(rawTitle);
    if (!title) continue;
    const contentHtml = (p.content && p.content.rendered) || '';
    const poster =
      (p.jetpack_featured_media_url && String(p.jetpack_featured_media_url).trim()) ||
      extractFirstImgUrl(contentHtml, baseUrl || url);
    const excerpt = stripTags((p.excerpt && p.excerpt.rendered) || '').slice(0, 220);
    const publishedAt = p.date_gmt ? new Date(String(p.date_gmt).endsWith('Z') ? p.date_gmt : p.date_gmt + 'Z').getTime() : 0;
    items.push({
      id: p.id !== undefined ? `wp:${p.id}` : url,
      title,
      url,
      poster: poster || '',
      excerpt,
      publishedAt: Number.isFinite(publishedAt) ? publishedAt : 0,
      categories: Array.isArray(p.categories) ? p.categories : [],
    });
  }
  return items;
}

export function parseRssFeed(xml, baseUrl = '') {
  const src = String(xml || '');
  const items = [];
  const seen = new Set();
  const itemRe = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  let m;
  while ((m = itemRe.exec(src))) {
    const block = m[1];
    const getTag = (tag) => {
      const tm = block.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i'));
      return tm ? unCdata(tm[1]) : '';
    };
    const link = decodeEntities(getTag('link')).split('#')[0].trim();
    if (!link || seen.has(link)) continue;
    seen.add(link);
    const title = cleanTitle(getTag('title'));
    if (!title) continue;
    const guid = getTag('guid') || link;
    const pubDate = getTag('pubDate');
    const publishedAt = pubDate ? Date.parse(pubDate) || 0 : 0;
    const desc = stripTags(getTag('description')).slice(0, 220);
    const encoded = getTag('content:encoded');
    const poster = extractFirstImgUrl(encoded || getTag('description'), baseUrl || link);
    const cats = [...block.matchAll(/<category\b[^>]*>([\s\S]*?)<\/category>/gi)]
      .map((cm) => stripTags(unCdata(cm[1])))
      .filter(Boolean);
    items.push({
      id: guid,
      title,
      url: link,
      poster: poster || '',
      excerpt: desc,
      publishedAt,
      categories: cats,
    });
  }
  return items;
}

export async function fetchSiteLatestReleases({ domain = 'deep-drama.net', limit = 25, signal = null } = {}) {
  const cleanDomain = String(domain || 'deep-drama.net')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/^www\./i, '')
    .replace(/\/.*$/, '');
  const hosts = [`www.${cleanDomain}`, cleanDomain];
  const fields = 'id,date_gmt,link,title,content,excerpt,jetpack_featured_media_url';
  let lastErr = null;

  // 1) WordPress REST API (الأسرع والأدق مع البوستر والتاريخ)
  for (const h of hosts) {
    try {
      const apiUrl = `https://${h}/wp-json/wp/v2/posts?per_page=${Math.max(1, Math.min(50, limit))}&_fields=${fields}`;
      const res = await fetch(apiUrl, {
        headers: { 'user-agent': UA, accept: 'application/json', 'accept-language': 'ar,en;q=0.9' },
        redirect: 'follow',
        signal: signal || AbortSignal.timeout(25000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      const items = parseWpPostsJson(json, `https://${h}/`);
      if (items.length) return { ok: true, source: 'wp-json', domain: cleanDomain, items };
    } catch (e) {
      lastErr = e;
      if (signal && signal.aborted) throw e;
    }
  }

  // 2) RSS Feed fallback
  for (const h of hosts) {
    try {
      const feedUrl = `https://${h}/feed/`;
      const { html: xml, finalUrl } = await fetchHtml(feedUrl, signal);
      const items = parseRssFeed(xml, finalUrl);
      if (items.length) return { ok: true, source: 'rss', domain: cleanDomain, items: items.slice(0, limit) };
    } catch (e) {
      lastErr = e;
      if (signal && signal.aborted) throw e;
    }
  }

  // 3) Homepage HTML fallback
  for (const h of hosts) {
    try {
      const { html, finalUrl } = await fetchHtml(`https://${h}/`, signal);
      const items = parseSearchHtml(html, finalUrl).map((it) => ({
        id: it.url,
        title: it.title,
        url: it.url,
        poster: it.poster || '',
        excerpt: '',
        publishedAt: 0,
        categories: [],
      }));
      if (items.length) return { ok: true, source: 'html', domain: cleanDomain, items: items.slice(0, limit) };
    } catch (e) {
      lastErr = e;
      if (signal && signal.aborted) throw e;
    }
  }

  throw lastErr || new Error('تعذّر جلب أحدث أعمال الموقع');
}

export async function searchDeepDrama(query, { domain = 'deep-drama.net', signal = null } = {}) {
  const q = String(query || '').trim();
  if (!q) throw new Error('أدخل كلمة البحث');
  const cleanDomain = String(domain || 'deep-drama.net')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/^www\./i, '')
    .replace(/\/.*$/, '');

  // محاولة WP REST API أولاً للحصول على نتائج أسرع وأدق مع البوستر
  const fields = 'id,date_gmt,link,title,content,excerpt,jetpack_featured_media_url';
  for (const h of [`www.${cleanDomain}`, cleanDomain]) {
    try {
      const apiUrl = `https://${h}/wp-json/wp/v2/posts?search=${encodeURIComponent(q)}&per_page=20&_fields=${fields}`;
      const res = await fetch(apiUrl, {
        headers: { 'user-agent': UA, accept: 'application/json', 'accept-language': 'ar,en;q=0.9' },
        redirect: 'follow',
        signal: signal || AbortSignal.timeout(20000),
      });
      if (!res.ok) continue;
      const json = await res.json();
      const parsed = parseWpPostsJson(json, `https://${h}/`);
      if (parsed.length) {
        return {
          ok: true,
          query: q,
          domain: cleanDomain,
          source: 'wp-json',
          results: parsed.map((p) => ({ url: p.url, title: p.title, poster: p.poster, badge: '' })),
        };
      }
    } catch (e) {
      if (signal && signal.aborted) throw e;
    }
  }

  const urls = [
    `https://www.${cleanDomain}/?s=${encodeURIComponent(q)}`,
    `https://${cleanDomain}/?s=${encodeURIComponent(q)}`,
  ];

  let lastErr;
  for (const u of urls) {
    try {
      const { html, finalUrl } = await fetchHtml(u, signal);
      const results = parseSearchHtml(html, finalUrl);
      return { ok: true, query: q, domain: cleanDomain, source: 'html', results };
    } catch (e) {
      lastErr = e;
      if (signal && signal.aborted) throw e;
    }
  }
  throw lastErr || new Error('فشل البحث');
}

function extractEpNum(text, url) {
  const combined = `${text || ''} ${decodeURIComponent(url || '')}`;
  const m =
    /(?:الحلقة|حلقة|episode|ep|e)\s*[-_: ]*\s*(\d{1,4})/i.exec(combined) ||
    /-(\d{1,4})\/?(?:$|\?)/i.exec(url || '');
  return m ? parseInt(m[1], 10) : null;
}

export function parseSeriesHtml(html, pageUrl) {
  const ogTitle = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i);
  const titleTag = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = cleanTitle((ogTitle && ogTitle[1]) || (titleTag && titleTag[1]) || '') || 'عمل بدون عنوان';

  const ogImg = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i);
  const poster = ogImg ? decodeEntities(ogImg[1]) : '';

  const syn = extractPageSynopsis(html, pageUrl);
  const description = syn.synopsis || '';

  let baseHost = '';
  try { baseHost = new URL(pageUrl).hostname.toLowerCase().replace(/^www\./, ''); } catch {}

  const episodes = [];
  const seen = new Set();

  const tryAdd = (rawHref, rawText) => {
    let abs = '';
    try { abs = new URL(decodeEntities(rawHref), pageUrl).href.split('#')[0]; } catch { return; }
    if (isSkippedNavPath(abs)) return;
    try {
      const h = new URL(abs).hostname.toLowerCase().replace(/^www\./, '');
      if (baseHost && h !== baseHost) return;
    } catch { return; }
    if (seen.has(abs)) return;

    const text = stripTags(rawText);
    const epNum = extractEpNum(text, abs);
    const looksLikeEp =
      epNum !== null ||
      /الحلقة|حلقة|episode|\bep\b|مشاهدة/i.test(text) ||
      /\/(episode|ep|حلقة|الحلقة)/i.test(decodeURIComponent(abs));
    if (!looksLikeEp) return;
    seen.add(abs);
    episodes.push({
      epNum,
      title: text ? cleanTitle(text) : (epNum !== null ? `الحلقة ${epNum}` : abs.split('/').filter(Boolean).pop() || 'حلقة'),
      url: abs,
    });
  };

  // ابحث أولاً داخل حاويات الحلقات المعروفة
  const containerRe = /<(?:div|ul|section)\b[^>]*class=["'][^"']*(?:episode|eplister|xr-ep|list-ep|halqat|series-ep|seasons?)[^"']*["'][^>]*>([\s\S]*?)<\/(?:div|ul|section)>/gi;
  let cm;
  while ((cm = containerRe.exec(html))) {
    const aRe = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    let am;
    while ((am = aRe.exec(cm[1]))) tryAdd(am[1], am[2]);
  }

  // fallback: مسح روابط الصفحة التي تحتوي فعلاً على رقم حلقة
  if (episodes.length < 2) {
    const aRe = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    let am;
    while ((am = aRe.exec(html))) {
      const text = stripTags(am[2]);
      if (extractEpNum(text, am[1]) !== null) tryAdd(am[1], am[2]);
    }
  }

  // لو الصفحة نفسها تحتوي على مشغل فيديو مباشر ولم نجد قائمة حلقات منفصلة
  const hasDirectPlayer = /window\.ddHls\s*=|xr-server-btn|vidaraa?\./i.test(html);
  if (!episodes.length && hasDirectPlayer) {
    episodes.push({ epNum: 1, title, url: pageUrl.split('#')[0] });
  }

  episodes.sort((a, b) => {
    if (a.epNum !== null && b.epNum !== null) return a.epNum - b.epNum;
    if (a.epNum !== null) return -1;
    if (b.epNum !== null) return 1;
    return 0;
  });

  return {
    title,
    poster,
    description,
    synopsis_ar: syn.synopsis_ar || '',
    synopsis_en: syn.synopsis_en || '',
    pageUrl,
    isDdEps: false,
    episodes: episodes.map((e, i) => ({ index: i + 1, ...e })),
  };
}

export async function scrapeSeriesPage(pageUrl, signal = null) {
  const { html, finalUrl } = await fetchHtml(String(pageUrl || '').trim(), signal);

  // 1) الأولوية لنظام الحلقات الرسمي في ديب دراما (window.ddEps)
  const epsMatch = html.match(/window\.ddEps\s*=\s*(\{[\s\S]*?\})\s*;/);
  if (epsMatch) {
    try {
      const ddEps = JSON.parse(epsMatch[1]);
      const urls = [];
      if (ddEps.cloud) urls.push(ddEps.cloud);
      if (ddEps.url && ddEps.url !== ddEps.cloud) urls.push(ddEps.url);
      for (const u of urls) {
        try {
          const res = await fetch(u, {
            headers: { 'user-agent': UA, accept: 'application/json', referer: finalUrl },
            signal: signal || AbortSignal.timeout(25000),
          });
          if (!res.ok) continue;
          const data = await res.json();
          if (data && Array.isArray(data.episodes) && data.episodes.length) {
            const ogImg = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i);
            const syn = extractPageSynopsis(html, finalUrl);
            const seriesTitle = cleanTitle(data.title || '') || 'مسلسل';
            const episodes = data.episodes
              .filter((e) => e && e.src)
              .map((e, idx) => {
                const n = Number(e.n) || idx + 1;
                const pad = String(n).padStart(2, '0');
                return {
                  index: idx + 1,
                  epNum: n,
                  epName: `الحلقة ${pad}`,
                  title: `${seriesTitle} - الحلقة ${pad}`,
                  url: String(e.src).trim(),
                  subUrl: e.s ? String(e.s).trim() : null,
                  duration: Number(e.d) || 0,
                  isDirectStream: true,
                };
              });
            return {
              title: seriesTitle,
              poster: ogImg ? decodeEntities(ogImg[1]) : '',
              description: syn.synopsis || '',
              synopsis_ar: syn.synopsis_ar || '',
              synopsis_en: syn.synopsis_en || '',
              pageUrl: finalUrl,
              isDdEps: true,
              episodes,
            };
          }
        } catch (e) {
          if (signal && signal.aborted) throw e;
        }
      }
    } catch {}
  }

  return parseSeriesHtml(html, finalUrl);
}

/* --------------------- سحب كل لينكات المسلسلات والأفلام --------------------- */

export async function fetchSiteCategories({ domain = 'deep-drama.net', signal = null } = {}) {
  const cleanDomain = String(domain || 'deep-drama.net')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/^www\./i, '')
    .replace(/\/.*$/, '');
  const hosts = [`www.${cleanDomain}`, cleanDomain];
  let lastErr = null;
  for (const h of hosts) {
    try {
      const apiUrl = `https://${h}/wp-json/wp/v2/categories?per_page=100&_fields=id,name,slug,count`;
      const res = await fetch(apiUrl, {
        headers: { 'user-agent': UA, accept: 'application/json', 'accept-language': 'ar,en;q=0.9' },
        redirect: 'follow',
        signal: signal || AbortSignal.timeout(20000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      const categories = (Array.isArray(json) ? json : [])
        .filter((c) => c && Number(c.count) > 0)
        .map((c) => ({
          id: Number(c.id),
          name: decodeEntities(c.name || '').replace(/\u00a0/g, ' ').trim(),
          slug: String(c.slug || ''),
          count: Number(c.count) || 0,
        }))
        .sort((a, b) => b.count - a.count);
      const seriesCat = categories.find((c) => c.name === 'مسلسل') || categories.find((c) => /^مسلسل\b/.test(c.name));
      const moviesCat = categories.find((c) => c.name === 'فيلم') || categories.find((c) => /^فيلم\b/.test(c.name));
      return {
        ok: true,
        domain: cleanDomain,
        categories,
        seriesCatId: seriesCat ? seriesCat.id : 870,
        moviesCatId: moviesCat ? moviesCat.id : 879,
      };
    } catch (e) {
      lastErr = e;
      if (signal && signal.aborted) throw e;
    }
  }
  throw lastErr || new Error('تعذّر جلب التصنيفات من الموقع');
}

export async function crawlSiteLinks({
  domain = 'deep-drama.net',
  category = 'all',
  search = '',
  limit = 100,
  startPage = 1,
  stopOnSeen = false,
  seenSet = null,
  signal = null,
  onProgress = null,
} = {}) {
  const cleanDomain = String(domain || 'deep-drama.net')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/^www\./i, '')
    .replace(/\/.*$/, '');
  const maxItems = Math.max(0, Number(limit) || 0); // 0 = all

  let categoryId = '';
  const catStr = String(category || 'all').trim().toLowerCase();

  // ArabSeed Movies & Series only — all 14 active Movie & Series categories interleaved round-robin
  if (catStr === 'arabseed-movies-series') {
    const effectiveLimit = maxItems > 0 ? maxItems : 1600;
    const res = await crawlArabSeedSmartTraffic({
      limit: effectiveLimit,
      minYear: 2022,
      skipCam: true,
      seenSet,
      signal,
      onProgress,
    });
    return { ...res, category: 'arabseed-movies-series' };
  }

  // Support crawling ArabSeed/MySeed catalog with smart bounded default for unlimited runs
  if (catStr.startsWith('arabseed')) {
    const sub = catStr.replace(/^arabseed-?/, '') || 'all';
    const effectiveLimit = maxItems > 0 ? maxItems : 3000;
    return crawlArabSeedCatalog({
      subCategory: sub,
      limit: effectiveLimit,
      startPage,
      stopOnSeen,
      seenSet,
      signal,
      onProgress,
    });
  }

  // Smart-Traffic crawl: high-demand 2022–2026 MySeed buckets (~80%) + newest Deep Drama (~20%) interleaved 4:1
  if (catStr === 'smart-traffic') {
    const asdLimit = maxItems > 0 ? Math.ceil(maxItems * 0.8) : 1600;
    const ddLimit = maxItems > 0 ? Math.max(1, Math.ceil(maxItems * 0.2)) : 400;
    const [asdRes, ddRes] = await Promise.all([
      crawlArabSeedSmartTraffic({ limit: asdLimit, minYear: 2022, skipCam: true, seenSet, signal, onProgress }).catch(() => ({
        items: [], newCount: 0, seenCount: 0, totalOnSite: 0, pagesFetched: 0, totalPages: 1,
      })),
      crawlSiteLinks({ domain, category: 'all', search, limit: ddLimit, startPage, stopOnSeen, seenSet, signal }).catch(() => ({
        items: [], newCount: 0, seenCount: 0, totalOnSite: 0, pagesFetched: 0, totalPages: 1,
      })),
    ]);
    const merged = [];
    const asdItems = Array.isArray(asdRes.items) ? asdRes.items : [];
    const ddItems = Array.isArray(ddRes.items) ? ddRes.items : [];
    let ai = 0;
    let di = 0;
    while (ai < asdItems.length || di < ddItems.length) {
      for (let k = 0; k < 4 && ai < asdItems.length; k++) merged.push(asdItems[ai++]);
      if (di < ddItems.length) merged.push(ddItems[di++]);
    }
    return {
      ...ddRes,
      ok: true,
      category: 'smart-traffic',
      items: maxItems > 0 ? merged.slice(0, maxItems) : merged,
      ddItemsCount: ddItems.length,
      asdItemsCount: asdItems.length,
      totalOnSite: (ddRes.totalOnSite || 0) + (asdRes.totalOnSite || 0),
      newCount: (ddRes.newCount || 0) + (asdRes.newCount || 0),
      seenCount: (ddRes.seenCount || 0) + (asdRes.seenCount || 0),
    };
  }

  // Combined crawl: Deep Drama + newest ArabSeed/MySeed interleaved 2:1 (Cinema-first)
  if (catStr === 'all+arabseed') {
    const asdLimit = maxItems > 0 ? Math.ceil(maxItems * 0.67) : 2000;
    const ddLimit = maxItems > 0 ? Math.ceil(maxItems * 0.33) : 0;
    const [ddRes, asdRes] = await Promise.all([
      crawlSiteLinks({ domain, category: 'all', search, limit: ddLimit, startPage, stopOnSeen, seenSet, signal, onProgress }),
      crawlArabSeedCatalog({ subCategory: 'all', limit: asdLimit, startPage, stopOnSeen, seenSet, signal }).catch(() => ({ items: [], newCount: 0, seenCount: 0, totalOnSite: 0 })),
    ]);
    const merged = [];
    const ddItems = Array.isArray(ddRes.items) ? ddRes.items : [];
    const asdItems = Array.isArray(asdRes.items) ? asdRes.items : [];
    let ai = 0;
    let di = 0;
    while (ai < asdItems.length || di < ddItems.length) {
      for (let k = 0; k < 2 && ai < asdItems.length; k++) merged.push(asdItems[ai++]);
      if (di < ddItems.length) merged.push(ddItems[di++]);
    }
    return {
      ...ddRes,
      category: 'all+arabseed',
      items: maxItems > 0 ? merged.slice(0, maxItems) : merged,
      ddItemsCount: ddItems.length,
      asdItemsCount: asdItems.length,
      totalOnSite: (ddRes.totalOnSite || 0) + (asdRes.totalOnSite || 0),
      newCount: (ddRes.newCount || 0) + (asdRes.newCount || 0),
      seenCount: (ddRes.seenCount || 0) + (asdRes.seenCount || 0),
    };
  }

  if (catStr === 'series' || catStr === 'movies') {
    try {
      const catInfo = await fetchSiteCategories({ domain: cleanDomain, signal });
      categoryId = String(catStr === 'series' ? catInfo.seriesCatId : catInfo.moviesCatId);
    } catch {
      categoryId = catStr === 'series' ? '870' : '879';
    }
  } else if (/^\d+$/.test(catStr)) {
    categoryId = catStr;
  }

  const items = [];
  const localSeen = new Set();
  let page = Math.max(1, Number(startPage) || 1);
  let pagesFetched = 0;
  let totalPages = 1;
  let totalOnSite = 0;
  let newCount = 0;
  let seenCount = 0;
  let aborted = false;
  let activeHost = `www.${cleanDomain}`;

  while (true) {
    if (signal && signal.aborted) {
      aborted = true;
      break;
    }
    const remaining = maxItems > 0 ? maxItems - items.length : 100;
    if (maxItems > 0 && remaining <= 0) break;
    const perPage = Math.max(1, Math.min(100, remaining));

    const params = new URLSearchParams({
      per_page: String(perPage),
      page: String(page),
      _fields: 'id,date_gmt,link,title,categories',
    });
    if (categoryId) params.set('categories', categoryId);
    if (search && String(search).trim()) params.set('search', String(search).trim());

    let res = null;
    let json = null;
    const hostsToTry = page === startPage ? [`www.${cleanDomain}`, cleanDomain] : [activeHost];
    for (const h of hostsToTry) {
      try {
        const apiUrl = `https://${h}/wp-json/wp/v2/posts?${params.toString()}`;
        const r = await fetch(apiUrl, {
          headers: { 'user-agent': UA, accept: 'application/json', 'accept-language': 'ar,en;q=0.9' },
          redirect: 'follow',
          signal: signal || AbortSignal.timeout(30000),
        });
        if (r.status === 400 || r.status === 404) {
          res = r;
          break;
        }
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        res = r;
        activeHost = h;
        json = await r.json();
        break;
      } catch (e) {
        if (signal && signal.aborted) {
          aborted = true;
          break;
        }
      }
    }

    if (aborted) break;
    if (!res || res.status === 400 || res.status === 404 || !Array.isArray(json) || !json.length) {
      break;
    }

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
      localSeen.add(url);
      const id = p.id !== undefined ? `wp:${p.id}` : url;
      const rawTitle = (p.title && (p.title.rendered || p.title)) || '';
      const title = cleanTitle(rawTitle) || url;
      const publishedAt = p.date_gmt
        ? new Date(String(p.date_gmt).endsWith('Z') ? p.date_gmt : p.date_gmt + 'Z').getTime()
        : 0;
      const alreadyPulled = !!(seenSet && (seenSet.has(id) || seenSet.has(url)));
      if (alreadyPulled) {
        seenCount++;
        pageSeen++;
      } else {
        newCount++;
        pageNew++;
      }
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
      onProgress({
        page,
        totalPages,
        totalOnSite,
        fetchedCount: items.length,
        newCount,
        seenCount,
      });
    }

    if (stopOnSeen && pageSeen > 0 && pageNew === 0) {
      break;
    }
    if (page >= totalPages && totalPages > 0) break;
    if (json.length < perPage) break;
    page++;
  }

  return {
    ok: true,
    domain: cleanDomain,
    category: catStr,
    items,
    totalOnSite,
    totalPages,
    pagesFetched,
    newCount,
    seenCount,
    aborted,
  };
}
