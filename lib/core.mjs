/**
 * dd-core.mjs — نواة التنزيل المشتركة بين الواجهة النصية (CLI) والواجهة الرسومية (GUI)
 * تعمل على Node.js >= 20 بدون أي مكتبات خارجية.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { spawn, spawnSync } from 'node:child_process';
import { createDecipheriv } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { isDeepDramaUrl } from './scraper.mjs';
import { isArabSeedUrl, fetchArabSeedPageInfo } from './arabseed.mjs';
import { cleanArabicSubtitle, shiftSubtitleTimestamps, generateThumbnail } from './library.mjs';

export const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';

export const SCRIPT_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/* ---------------------------- أدوات عامة ---------------------------- */

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function fmtBytes(n) {
  if (!Number.isFinite(n)) return '?';
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

export function fmtDuration(sec) {
  sec = Math.max(0, Math.round(sec || 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return (h ? `${h}:${String(m).padStart(2, '0')}` : `${m}`) + `:${String(s).padStart(2, '0')}`;
}

export function sanitizeName(name) {
  return (
    String(name || '')
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
      .replace(/\s+/g, ' ')
      .replace(/^[ .]+|[ .]+$/g, '')
      .slice(0, 120) || 'video'
  );
}

/** دمج إشارة الإلغاء مع مهلة */
function withTimeout(signal, ms) {
  const timeout = AbortSignal.timeout(ms);
  if (!signal) return timeout;
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([signal, timeout]);
  return timeout;
}

export async function fetchText(url, options = {}, tries = 3, signal = null) {
  let lastErr;
  const { tries: _t, signal: _s, timeoutMs = 45000, ...rest } = options;
  for (let i = 1; i <= tries; i++) {
    try {
      const res = await fetch(url, { ...rest, signal: withTimeout(signal, timeoutMs) });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        const err = new Error(`HTTP ${res.status} ${url}${body ? ' :: ' + body.slice(0, 200) : ''}`);
        err.status = res.status;
        throw err;
      }
      return await res.text();
    } catch (e) {
      lastErr = e;
      if (signal && signal.aborted) throw new Error('تم الإلغاء');
      if (i < tries) await sleep(800 * i);
    }
  }
  throw lastErr;
}

export function getSetCookies(res) {
  try {
    if (typeof res.headers.getSetCookie === 'function') return res.headers.getSetCookie();
  } catch {}
  const raw = res.headers.get('set-cookie');
  return raw ? raw.split(/,(?=[^;]+=)/g) : [];
}

export function cookieHeaderFrom(res) {
  return getSetCookies(res)
    .map((c) => c.split(';')[0].trim())
    .filter(Boolean)
    .join('; ');
}

/* ------------------------- تحليل صفحة ديب دراما ------------------------- */

export function isDecoyMediaUrl(url) {
  return /test-videos\.co\.uk|bigbuckbunny|big_buck_bunny/i.test(String(url || ''));
}

export function isNonVideoServerUrl(url) {
  const s = String(url || '').trim();
  if (!s || !/^https?:\/\//i.test(s)) return true;
  if (/\.(?:jpe?g|png|webp|gif|svg|avif|bmp|ico)(?:[?~#]|$)/i.test(s)) return true;
  if (/\/(?:wp-content\/uploads|image\/cover|ai_poster|book_cover|assets\/poster|v-images|avatars?)\//i.test(s)) return true;
  if (/^https?:\/\/i[0-3]\.wp\.com\//i.test(s)) return true;
  if (/m\.media-amazon\.com\/images\//i.test(s)) return true;
  if (/google(?:analytics|tagmanager|adservices|syndication)|doubleclick|facebook\.com\/tr|twitter\.com|gravatar\.com|cloudflareinsights|\.(?:css|js|woff2?|ttf)(?:\?|$)/i.test(s)) return true;
  return false;
}

export function classifyServer(url) {
  const raw = String(url || '');
  if (/\/vids\.php\?t=|player-gateway\.php/i.test(raw)) return 'myseed-direct';
  if (/\.(mp4|webm|mkv|mov)(\?|$|#)/i.test(raw) || /[?&]mime_type=video(?:[_/%]|$)/i.test(raw)) return 'direct';
  if (/\.m3u8(\?|$|#)/i.test(raw) || /[?&]mime_type=application[_/%](?:vnd\.apple\.mpegurl|x-mpegurl)/i.test(raw)) return 'hls';
  try {
    const h = new URL(raw).hostname.toLowerCase();
    if (/vidara|vidra|vjobaio/.test(h)) return 'vidara';
    if (/vidmoly\./.test(h)) return 'vidmoly';
    if (/vidspeeds?\./.test(h)) return 'vidspeed';
    if (/(?:^|\.)1vid\./.test(h)) return 'onevid';
    if (/(^|\.)voe\.sx$|voe\./.test(h)) return 'voe';
    if (/^(?:drive|docs)\.google\.com$|^drive\.usercontent\.google\.com$/.test(h)) return 'gdrive';
    if (/rumble\.com$/.test(h)) return 'rumble';
    if (/odysee|lbry/.test(h)) return 'odysee';
    if (/filemoon|moonplayer|byse/.test(h)) return 'filemoon';
    if (/streamwish|wishfast|awish|swish|vidhide|earnvid/.test(h)) return 'streamwish';
    if (/dood|d000d|ds2play|d0o0d/.test(h)) return 'dood';
    if (/(?:mixdrop|mxdrop|mdy48tn|mdzsmutp)/i.test(h)) return 'mixdrop';
    if (/mp4upload/.test(h)) return 'mp4upload';
    if (/playmogo\./.test(h)) return 'playmogo';
  } catch {}
  return 'embed';
}

export function orderCandidates(candidates, serverId = 'auto', autoFailover = true) {
  const list = Array.isArray(candidates) ? candidates : [];
  if (!list.length) return [];
  const pref = [
    'ddeps',
    'vidara',
    'vidmoly',
    'vidspeed',
    'onevid',
    'direct',
    'hls',
    'hd',
    'gdrive',
    'voe',
    'rumble',
    'streamwish',
    'embed',
    'myseed-direct',
    'filemoon',
    'mixdrop',
    'dood',
    'mp4upload',
    'odysee',
    'playmogo',
  ];
  const sortPref = (arr) =>
    [...arr].sort((a, b) => {
      const ai = pref.indexOf(a.kind);
      const bi = pref.indexOf(b.kind);
      return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi);
    });

  if (!serverId || serverId === 'auto') {
    return sortPref(list);
  }
  const wanted = String(serverId).toLowerCase();
  const exact = list.filter((c) => c.id === serverId);
  const primary = exact.length ? exact : list.filter((c) => c.kind === wanted);
  if (!primary.length) return [];
  if (!autoFailover) return primary;
  const primaryIds = new Set(primary.map((c) => c.id));
  const rest = sortPref(list.filter((c) => !primaryIds.has(c.id)));
  return [...primary, ...rest];
}

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&ndash;|&#8211;/g, '–')
    .replace(/&mdash;|&#8212;/g, '—')
    .replace(/&nbsp;/g, ' ')
    .replace(/\u00a0/g, ' ');
}

const SYNOPSIS_BOILERPLATE_RE =
  /هل\s+تبحث\s+عن\s+تجربة\s+مشاهدة|يمكنكم\s+الآن\s+مشاهدة|إذا\s+إعجبتك\s+قصة|إذا\s+أعجبتك\s+قصة|ديب\s+دراما\s+منصة|جميع\s+الحقوق\s+محفوظة|©\s*\d{4}|يأتي\s+المسلسل\s+مترجماً\s+بدقة|روابطنا\s+الداخلية/i;

function cleanSynopsisText(raw) {
  let s = decodeHtmlEntities(String(raw || ''))
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/https?:\/\/(?:www\.)?deep-drama\.net\S*/gi, ' ')
    .replace(/(?:على|عبر|في)\s*(?:موقع|منصة)?\s*ديب\s*دراما/gi, ' ')
    .replace(/ديب\s*دراما/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return s.slice(0, 2500);
}

function isGoodStoryParagraph(txt) {
  if (!txt || txt.length < 35) return false;
  if (SYNOPSIS_BOILERPLATE_RE.test(txt)) return false;
  return true;
}

export function extractPageSynopsis(html, _pageUrl = '') {
  const src = String(html || '');
  let synopsisAr = '';
  let synopsisEn = '';

  const assignCandidate = (raw, force = false) => {
    const cleaned = cleanSynopsisText(raw);
    if (!cleaned || cleaned.length < (force ? 20 : 35)) return;
    if (!force && SYNOPSIS_BOILERPLATE_RE.test(cleaned)) return;
    const isAr = /[\u0600-\u06ff]/.test(cleaned);
    if (isAr) {
      if (!synopsisAr || cleaned.length > synopsisAr.length + 20) synopsisAr = cleaned;
    } else {
      if (!synopsisEn || cleaned.length > synopsisEn.length + 20) synopsisEn = cleaned;
    }
  };

  // 1) الأولوية القصوى: قسم القصة/الأحداث المخصّص بعد عنوان <h2>/<h3>/<h4>
  const headingRe = /<h([2-4])\b[^>]*>([\s\S]*?)<\/h\1>/gi;
  let hm;
  while ((hm = headingRe.exec(src))) {
    const hText = cleanSynopsisText(hm[2]);
    if (/(?:قصة|أحداث|نبذة|ملخص|عن المسلسل|عن الفيلم|story|synopsis|plot|overview|about\s+(?:the\s+)?(?:series|drama|movie))/i.test(hText)) {
      const after = src.slice(hm.index + hm[0].length, hm.index + hm[0].length + 4500);
      const stopMatch = after.search(/<(?:h[1-6]|section|footer|ul)\b|<div\b[^>]*class=["'][^"']*xr-card/i);
      const slice = stopMatch >= 0 ? after.slice(0, stopMatch) : after;
      const pMatches = [...slice.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)]
        .map((m) => cleanSynopsisText(m[1]))
        .filter((t) => isGoodStoryParagraph(t));
      if (pMatches.length) {
        assignCandidate(pMatches.join('\n\n'), true);
      } else {
        const plain = cleanSynopsisText(slice);
        if (plain.length >= 40) assignCandidate(plain, true);
      }
    }
  }

  // 2) JSON-LD (TVSeries / Movie / Article)
  const ldRe = /<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let lm;
  while ((lm = ldRe.exec(src))) {
    try {
      const parsed = JSON.parse(lm[1].trim());
      const nodes = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed['@graph'])
          ? parsed['@graph']
          : [parsed];
      for (const n of nodes) {
        if (!n || typeof n !== 'object') continue;
        const type = String(n['@type'] || '');
        if (/TVSeries|Movie|Article|VideoObject|CreativeWork/i.test(type) && n.description) {
          const d = cleanSynopsisText(n.description);
          // تجاهل الوصف المقطوع في منتصف كلمة أو الجمل الترويجية العامة
          if (d.length >= 45 && !SYNOPSIS_BOILERPLATE_RE.test(d)) {
            assignCandidate(d, false);
          }
        }
      }
    } catch {}
  }

  // 3) فقرات <article> أو <main> غير الترويجية
  if (!synopsisAr && !synopsisEn) {
    const scopeMatch = src.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i) || src.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i);
    const scope = scopeMatch ? scopeMatch[1] : src;
    const pRe = /<p\b[^>]*>([\s\S]*?)<\/p>/gi;
    let pm;
    while ((pm = pRe.exec(scope))) {
      const stripped = cleanSynopsisText(pm[1]);
      if (isGoodStoryParagraph(stripped)) {
        assignCandidate(stripped, false);
        if (synopsisAr || synopsisEn) break;
      }
    }
  }

  // 4) Fallback: og:description / meta description (مع دعم كلا ترتيبي السمات)
  if (!synopsisAr && !synopsisEn) {
    const metaRe = /<meta\b[^>]+>/gi;
    let mm;
    while ((mm = metaRe.exec(src))) {
      const tag = mm[0];
      if (!/(?:property=["']og:description["']|name=["']description["'])/i.test(tag)) continue;
      const cm = tag.match(/\bcontent=["']([^"']+)["']/i);
      if (cm && cm[1]) assignCandidate(cm[1], true);
    }
  }

  return {
    synopsis: synopsisAr || synopsisEn || '',
    synopsis_ar: synopsisAr,
    synopsis_en: synopsisEn,
  };
}

export async function translateTextChunk(text, from, to, signal = null) {
  const input = String(text || '').trim();
  if (!input || from === to) return input;
  const paragraphs = input.split(/\n{2,}/).filter((p) => p.trim());
  const chunks = [];
  let cur = '';
  for (const p of paragraphs) {
    if (cur && cur.length + p.length + 2 > 1800) {
      chunks.push(cur);
      cur = p;
    } else {
      cur = cur ? `${cur}\n\n${p}` : p;
    }
  }
  if (cur) chunks.push(cur);
  const out = [];
  for (const ch of chunks) {
    out.push(await translateChunkText(ch, from, to, signal));
  }
  return out.join('\n\n').trim();
}

export function cleanArabicTitleForTranslation(raw) {
  const original = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!original) return '';
  let s = original;
  for (let i = 0; i < 2; i++) {
    s = s.replace(/^(?:مشاهدة|مشاهده|مسلسل|فيلم|دراما|انمي)\s+/i, '').trim();
  }
  for (let i = 0; i < 3; i++) {
    s = s
      .replace(
        /\s*(?:[-–—|•]+\s*)?(?:مترجم(?:ة)?\s+كامل\s+جميع\s+الحلقات\s+(?:أونلاين|اونلاين|اون\s*لاين)|مترجم(?:ة)?\s+كامل\s+(?:أونلاين|اونلاين|اون\s*لاين)|مترجم(?:ة)?\s+للعربية(?:\s+\d+\s*حلقة)?|مدبلج(?:ة)?\s+كامل(?:\s+جميع\s+الحلقات)?|جميع\s+الحلقات\s+(?:أونلاين|اونلاين|اون\s*لاين)|كامل\s+(?:أونلاين|اونلاين|اون\s*لاين)|(?:أونلاين|اونلاين|اون\s*لاين)|جميع\s+الحلقات|\d+\s*حلقة|مترجم(?:ة)?|مدبلج(?:ة)?|كامل(?:ة)?|حصري|HD|FHD|4K|1080p|720p|480p)\s*$/i,
        '',
      )
      .trim();
  }
  s = s.replace(/^[-–—|•\s]+|[-–—|•\s]+$/g, '').trim();
  return s.length >= 2 ? s : original;
}

export function cleanEnglishTitle(raw) {
  const original = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!original) return '';
  let s = original;
  for (let i = 0; i < 3; i++) {
    s = s
      .replace(/^(?:watch\s+|the\s+series\s+|series\s+|movie\s+|drama\s+)/i, '')
      .replace(/\s*\|\s*deep\s*drama\s*$/i, '')
      .replace(
        /[\s,–—-]+(?:fully\s+(?:translated|subtitled)(?:,?\s*(?:all|full)\s+episodes?)?(?:\s+available)?(?:\s+online)?|translated(?:\s+(?:into\s+arabic|complete|full))?(?:,?\s*(?:all|full)\s+episodes?)?(?:\s+available)?(?:\s+online)?|subtitled(?:,?\s*(?:all|full)\s+episodes?)?(?:\s+available)?(?:\s+online)?|dubbed(?:\s+complete)?(?:,?\s*(?:all|full)\s+episodes?)?(?:\s+available)?(?:\s+online)?|all\s+episodes?(?:\s+available)?(?:\s+online)?|full\s+\d*\s*episodes?(?:\s+(?:english|arabic))?(?:\s+online)?|available\s+online|complete\s+all\s+episodes|online\s+free|online|complete\s+series|series\s*[-–—]\s*season\s*\d+|series|subbed|dubbed)\s*$/i,
        '',
      )
      .trim();
  }
  s = s.replace(/[\s,–—-]+$/g, '').replace(/^[\s,–—-]+/g, '').replace(/\s{2,}/g, ' ').trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith('“') && s.endsWith('”'))) {
    const inner = s.slice(1, -1).trim();
    if (inner.length >= 2) s = inner;
  }
  return s.length >= 2 ? s : original;
}

export async function ensureBilingualMetadata(meta = {}, signal = null) {
  const CJK_RE = /[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/;
  const rawTitle = String(meta.title || meta.title_ar || '').trim();
  let titleAr = String(meta.title_ar || '').trim();
  let titleEn = String(meta.title_en || '').trim();
  let synopsisAr = String(meta.synopsis_ar || '').trim();
  let synopsisEn = String(meta.synopsis_en || '').trim();
  const baseSyn = String(meta.synopsis || '').trim();

  if (!titleAr && rawTitle && /[\u0600-\u06ff]/.test(rawTitle)) titleAr = rawTitle;
  if (!titleEn && rawTitle && !/[\u0600-\u06ff]/.test(rawTitle) && !CJK_RE.test(rawTitle)) titleEn = rawTitle;
  if (!synopsisAr && !synopsisEn && baseSyn) {
    if (/[\u0600-\u06ff]/.test(baseSyn)) synopsisAr = baseSyn;
    else if (!CJK_RE.test(baseSyn)) synopsisEn = baseSyn;
  }

  const jobs = [];
  const cjkTitleSource = (rawTitle && CJK_RE.test(rawTitle) && !/[\u0600-\u06ff]/.test(rawTitle))
    ? rawTitle
    : (titleAr && CJK_RE.test(titleAr) && !/[\u0600-\u06ff]/.test(titleAr) ? titleAr : '');
  if (cjkTitleSource) {
    if (CJK_RE.test(titleEn)) titleEn = '';
    jobs.push(
      translateTextChunk(cjkTitleSource, 'zh-CN', 'ar', signal)
        .then((res) => { if (res && /[\u0600-\u06ff]/.test(res)) titleAr = res.trim(); })
        .catch(() => {}),
    );
    jobs.push(
      translateTextChunk(cjkTitleSource, 'zh-CN', 'en', signal)
        .then((res) => {
          const cleanedEn = cleanEnglishTitle(res);
          if (cleanedEn && !/[\u0600-\u06ff]/.test(cleanedEn) && !CJK_RE.test(cleanedEn)) titleEn = cleanedEn;
        })
        .catch(() => {}),
    );
  } else if (titleAr && (!titleEn || /[\u0600-\u06ff]/.test(titleEn))) {
    const cleanTitleAr = cleanArabicTitleForTranslation(titleAr);
    jobs.push(
      translateTextChunk(cleanTitleAr, 'ar', 'en', signal)
        .then((res) => {
          const cleanedEn = cleanEnglishTitle(res);
          if (cleanedEn && !/[\u0600-\u06ff]/.test(cleanedEn)) titleEn = cleanedEn;
        })
        .catch(() => {}),
    );
  } else if (titleEn && !/[\u0600-\u06ff]/.test(titleEn) && !CJK_RE.test(titleEn)) {
    titleEn = cleanEnglishTitle(titleEn);
  }

  const cjkSynSource = (baseSyn && CJK_RE.test(baseSyn) && !/[\u0600-\u06ff]/.test(baseSyn))
    ? baseSyn
    : (synopsisAr && CJK_RE.test(synopsisAr) && !/[\u0600-\u06ff]/.test(synopsisAr) ? synopsisAr : '');
  if (cjkSynSource) {
    const clipped = cjkSynSource.slice(0, 1500);
    if (CJK_RE.test(synopsisEn)) synopsisEn = '';
    jobs.push(
      translateTextChunk(clipped, 'zh-CN', 'ar', signal)
        .then((res) => { if (res && /[\u0600-\u06ff]/.test(res)) synopsisAr = res.trim(); })
        .catch(() => {}),
    );
    jobs.push(
      translateTextChunk(clipped, 'zh-CN', 'en', signal)
        .then((res) => { if (res && !/[\u0600-\u06ff]/.test(res) && !CJK_RE.test(res)) synopsisEn = res.trim(); })
        .catch(() => {}),
    );
  } else if (synopsisAr && (!synopsisEn || /[\u0600-\u06ff]/.test(synopsisEn))) {
    jobs.push(
      translateTextChunk(synopsisAr, 'ar', 'en', signal)
        .then((res) => { if (res && !/[\u0600-\u06ff]/.test(res)) synopsisEn = res; })
        .catch(() => {}),
    );
  } else if (synopsisEn && !synopsisAr) {
    jobs.push(
      translateTextChunk(synopsisEn, 'en', 'ar', signal)
        .then((res) => { if (res && /[\u0600-\u06ff]/.test(res)) synopsisAr = res; })
        .catch(() => {}),
    );
  }

  if (jobs.length) {
    await Promise.race([
      Promise.allSettled(jobs),
      sleep(8000),
    ]);
  }

  return {
    title: titleAr || titleEn || rawTitle,
    title_ar: titleAr || rawTitle,
    title_en: titleEn || titleAr || rawTitle,
    synopsis: synopsisAr || synopsisEn || baseSyn,
    synopsis_ar: synopsisAr,
    synopsis_en: synopsisEn,
  };
}

export function buildRichInfoText(meta = {}) {
  const L = [];
  const titleAr = String(meta.title_ar || meta.title || '').trim();
  const titleEn = String(meta.title_en || '').trim();
  if (titleAr) L.push(`العنوان: ${titleAr}`);
  if (titleEn && titleEn !== titleAr) L.push(`الاسم الإنجليزي: ${titleEn}`);
  if (meta.source) L.push(`المصدر: ${meta.source === 'arabseed' ? 'عرب سيد / ماي سيد' : meta.source === 'deep-drama' ? 'ديب دراما' : meta.source}`);
  if (meta.year) L.push(`سنة الإنتاج: ${meta.year}`);
  if (meta.rating) L.push(`التقييم: ${meta.rating}/10`);
  if (meta.country) L.push(`بلد العرض: ${meta.country}`);
  if (meta.language) L.push(`اللغة: ${meta.language}`);
  if (meta.audioVersion) L.push(`النسخة: ${meta.audioVersion}`);
  if (meta.durationText) L.push(`مدة العرض: ${meta.durationText}`);
  else if (meta.durationSec > 0) L.push(`المدة: ${fmtDuration(meta.durationSec)}`);
  if (meta.qualityBadge) L.push(`الجودة: ${meta.qualityBadge}`);
  if (meta.ageRating) L.push(`التصنيف العمري: ${meta.ageRating}`);
  if (meta.episodeCount > 1) L.push(`عدد الحلقات: ${meta.episodeCount}`);
  if (meta.addedDate) L.push(`تاريخ الإضافة: ${meta.addedDate}`);
  if (meta.publishedDate) L.push(`تاريخ النشر: ${meta.publishedDate}`);
  if (Array.isArray(meta.categories) && meta.categories.length) L.push(`التصنيفات: ${meta.categories.join('، ')}`);
  if (Array.isArray(meta.genres) && meta.genres.length) L.push(`النوع الفني: ${meta.genres.join('، ')}`);
  if (Array.isArray(meta.tags) && meta.tags.length) L.push(`الوسوم: ${meta.tags.join('، ')}`);
  if (Array.isArray(meta.directors) && meta.directors.length) L.push(`الإخراج: ${meta.directors.join('، ')}`);
  if (Array.isArray(meta.writers) && meta.writers.length) L.push(`التأليف: ${meta.writers.join('، ')}`);
  if (Array.isArray(meta.actors) && meta.actors.length) L.push(`الممثلون: ${meta.actors.join('، ')}`);
  if (meta.poster) L.push(`رابط البوستر: ${meta.poster}`);
  if (meta.pageUrl) L.push(`رابط المصدر: ${meta.pageUrl}`);
  if (meta.aflamUrl) L.push(`رابط aflam.fun: ${meta.aflamUrl}`);
  const synAr = String(meta.synopsis_ar || '').trim();
  const synEn = String(meta.synopsis_en || '').trim();
  if (synAr) L.push('', '=== القصة / الوصف (عربي) ===', synAr);
  if (synEn) L.push('', '=== Synopsis (English) ===', synEn);
  L.push('');
  return L.join('\n');
}

function normalizeRichMetadataPayload(meta = {}) {
  const titleAr = String(meta.title_ar || meta.title || '').trim();
  const titleEn = String(meta.title_en || '').trim();
  const synAr = String(meta.synopsis_ar || '').trim();
  const synEn = String(meta.synopsis_en || '').trim();
  const arrClean = (v) => Array.isArray(v) ? [...new Set(v.map((x) => String(x || '').trim()).filter(Boolean))] : [];
  return {
    source: String(meta.source || '').trim(),
    slug: String(meta.slug || '').trim(),
    pageUrl: String(meta.pageUrl || '').trim(),
    aflamUrl: String(meta.aflamUrl || '').trim(),
    title_ar: titleAr,
    title_en: titleEn,
    year: Number(meta.year) || null,
    rating: Number.isFinite(Number(meta.rating)) && Number(meta.rating) > 0 ? Number(meta.rating) : null,
    country: String(meta.country || '').trim(),
    language: String(meta.language || '').trim(),
    audioVersion: String(meta.audioVersion || '').trim(),
    durationText: String(meta.durationText || '').trim(),
    durationSec: Number(meta.durationSec) > 0 ? Math.round(Number(meta.durationSec)) : 0,
    qualityBadge: String(meta.qualityBadge || '').trim(),
    ageRating: String(meta.ageRating || '').trim(),
    episodeCount: Number(meta.episodeCount) > 0 ? Math.round(Number(meta.episodeCount)) : null,
    addedDate: String(meta.addedDate || '').trim(),
    publishedDate: String(meta.publishedDate || '').trim(),
    categories: arrClean(meta.categories),
    genres: arrClean(meta.genres),
    tags: arrClean(meta.tags),
    actors: arrClean(meta.actors),
    directors: arrClean(meta.directors),
    writers: arrClean(meta.writers),
    poster: String(meta.poster || '').trim(),
    synopsis_ar: synAr,
    synopsis_en: synEn,
    epNum: meta.epNum ?? null,
    savedAt: new Date().toISOString(),
  };
}

export async function saveWorkMetadataArchive(baseDir, meta = {}, { downloadPoster = true, signal = null } = {}) {
  const payload = normalizeRichMetadataPayload(meta);
  if (!payload.title_ar && !payload.title_en && !payload.slug) {
    return { ok: false, error: 'missing title/slug' };
  }
  const sourceFolder = payload.source === 'arabseed' || isArabSeedUrl(payload.pageUrl)
    ? 'arabseed'
    : 'deep-drama';
  payload.source = sourceFolder;
  const safeSlug = sanitizeName(payload.slug || payload.title_ar || payload.title_en || 'work').slice(0, 100) || 'work';
  const dir = path.join(path.resolve(baseDir || SCRIPT_DIR), 'metadata', sourceFolder, safeSlug);
  await fsp.mkdir(dir, { recursive: true });
  const jsonPath = path.join(dir, 'metadata.json');
  const infoPath = path.join(dir, 'info.txt');
  await fsp.writeFile(jsonPath, JSON.stringify(payload, null, 2), 'utf8');
  await fsp.writeFile(infoPath, '\uFEFF' + buildRichInfoText(payload), 'utf8');

  let posterPath = '';
  for (const ext of ['.jpg', '.webp', '.png']) {
    const candidate = path.join(dir, `poster${ext}`);
    if (fs.existsSync(candidate)) {
      posterPath = candidate;
      break;
    }
  }

  if (downloadPoster && !posterPath && payload.poster && /^https?:\/\//i.test(payload.poster)) {
    try {
      const ref = (() => { try { return new URL(payload.poster).origin + '/'; } catch { return ''; } })();
      const res = await fetch(payload.poster, {
        headers: { 'user-agent': UA, ...(ref ? { referer: ref } : {}) },
        signal: withTimeout(signal, 6000),
      });
      if (res.ok) {
        const ct = String(res.headers.get('content-type') || '').toLowerCase();
        const ext = ct.includes('png') ? '.png' : ct.includes('webp') ? '.webp' : '.jpg';
        const ab = await res.arrayBuffer();
        if (ab.byteLength > 1024 && ab.byteLength <= 3 * 1024 * 1024) {
          posterPath = path.join(dir, `poster${ext}`);
          await fsp.writeFile(posterPath, Buffer.from(ab));
        }
      }
    } catch {}
  }

  return { ok: true, dir, jsonPath, infoPath, posterPath };
}

async function writeDownloadMetadataFiles(folder, meta = {}) {
  const payload = normalizeRichMetadataPayload(meta);
  if (!payload.title_ar && !payload.title_en && !payload.synopsis_ar && !payload.synopsis_en) return;
  try {
    const infoTxt = '\uFEFF' + buildRichInfoText(payload);
    await fsp.writeFile(path.join(folder, 'metadata.json'), JSON.stringify(payload, null, 2), 'utf8');
    await fsp.writeFile(path.join(folder, 'info.txt'), infoTxt, 'utf8');
    if (payload.synopsis_ar || payload.synopsis_en) {
      await fsp.writeFile(path.join(folder, 'description.txt'), infoTxt, 'utf8');
      await fsp.writeFile(path.join(folder, 'info.json'), JSON.stringify(payload, null, 2), 'utf8');
    }
  } catch {}
}

export function parseDeepDramaPage(html, pageUrl) {
  const out = {
    source: 'deep-drama',
    pageUrl,
    title: null,
    title_ar: '',
    title_en: '',
    poster: null,
    synopsis: '',
    synopsis_ar: '',
    synopsis_en: '',
    categories: [],
    genres: [],
    year: null,
    rating: null,
    country: '',
    language: '',
    audioVersion: '',
    episodeCount: null,
    publishedDate: '',
    modifiedDate: '',
    actors: [],
    directors: [],
    ddHls: null,
    ddEps: null,
    servers: [],
  };

  const hlsMatch = html.match(/window\.ddHls\s*=\s*(\{[\s\S]*?\})\s*;/);
  if (hlsMatch) {
    try {
      out.ddHls = JSON.parse(hlsMatch[1]);
    } catch {}
  }

  const epsMatch = html.match(/window\.ddEps\s*=\s*(\{[\s\S]*?\})\s*;/);
  if (epsMatch) {
    try {
      out.ddEps = JSON.parse(epsMatch[1]);
    } catch {}
  }

  const ogImg = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i);
  if (ogImg) out.poster = ogImg[1].replace(/&amp;/g, '&').trim();

  const syn = extractPageSynopsis(html, pageUrl);
  out.synopsis = syn.synopsis;
  out.synopsis_ar = syn.synopsis_ar;
  out.synopsis_en = syn.synopsis_en;

  const mainMatch = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i) || html.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i);
  const catScope = mainMatch ? mainMatch[1] : html;

  const skipCats = new Set(['الرئيسية', 'home', 'العربية', 'english', 'من نحن', 'اتصل بنا']);
  const catSeen = new Set();
  const addCat = (raw) => {
    const clean = decodeHtmlEntities(raw).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    if (!clean || clean.length < 2 || clean.length > 50) return;
    if (skipCats.has(clean.toLowerCase())) return;
    if (catSeen.has(clean) || out.categories.length >= 20) return;
    catSeen.add(clean);
    out.categories.push(clean);
  };
  let cm;
  const metaCatRe = /<meta[^>]+property=["']article:(?:section|tag)["'][^>]+content=["']([^"']+)["']/gi;
  while ((cm = metaCatRe.exec(html))) addCat(cm[1]);
  const relCatRe = /<a[^>]+rel=["'][^"']*category[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi;
  while ((cm = relCatRe.exec(catScope))) addCat(cm[1]);
  const labelCatRe = /<a[^>]+href=["'][^"']*\/(?:search\/label|category)\/[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi;
  while ((cm = labelCatRe.exec(catScope))) addCat(cm[1]);

  const seenServers = new Set();
  const pushServer = (rawUrl, label = '') => {
    const url = decodeHtmlEntities(String(rawUrl || '')).trim();
    if (!url || !/^https?:\/\//i.test(url)) return;
    if (isNonVideoServerUrl(url) || seenServers.has(url)) return;
    seenServers.add(url);
    out.servers.push({ url, label: String(label || '').replace(/<[^>]+>/g, '').trim(), kind: classifyServer(url) });
  };

  let m;
  const btnRe = /<button[^>]*class=["'][^"']*xr-server-btn[^"']*["'][^>]*\bdata-(?:src|url|embed|video)=["']([^"']+)["'][^>]*>([\s\S]*?)<\/button>/gi;
  while ((m = btnRe.exec(html))) {
    pushServer(m[1], m[2]);
  }

  // Non-image elements carrying data-src/embed/video/url (never match <img data-src="...webp"> posters)
  const dataElRe = /<(?!img\b|picture\b|source\b[^>]*type=["']image)([a-z0-9]+)\b[^>]*\bdata-(?:src|embed|video|url)=["'](https?:\/\/[^"']+)["'][^>]*>/gi;
  while ((m = dataElRe.exec(html))) {
    pushServer(m[2], '');
  }

  // Always scan <iframe> players so secondary servers remain available as backups
  const iframeRe = /<iframe\b[^>]*\b(?:src|data-src)=["'](https?:\/\/[^"']+)["'][^>]*>/gi;
  while ((m = iframeRe.exec(html))) {
    pushServer(m[1], '');
  }

  // Direct HTML5 <video>/<source> tags
  const mediaTagRe = /<(?:video|source)\b[^>]*\bsrc=["'](https?:\/\/[^"']+)["'][^>]*>/gi;
  while ((m = mediaTagRe.exec(html))) {
    pushServer(m[1], '');
  }

  const og = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i);
  const titleTag = html.match(/<title>([\s\S]*?)<\/title>/i);
  let t = (og && og[1]) || (titleTag && titleTag[1]) || '';
  t = t
    .replace(/&#8211;|&#8212;|&ndash;|&mdash;/g, '-')
    .replace(/&amp;/g, '&')
    .replace(/\s*[–—-]\s*ديب دراما\s*$/, '')
    .replace(/^مشاهدة\s+/, '')
    .replace(/\s+مترجم\s+كامل\s+جميع\s+الحلقات\s*$/, '')
    .trim();
  out.title = t || null;
  if (out.title) {
    if (/[\u0600-\u06ff]/.test(out.title)) out.title_ar = out.title;
    else out.title_en = out.title;
  }

  // Extract structured JSON-LD + article meta for Deep Drama rich metadata
  const ldNodes = [];
  const ldRe = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let lm;
  while ((lm = ldRe.exec(html))) {
    try {
      const parsed = JSON.parse(lm[1].trim());
      if (parsed && Array.isArray(parsed['@graph'])) ldNodes.push(...parsed['@graph']);
      else if (Array.isArray(parsed)) ldNodes.push(...parsed);
      else if (parsed && typeof parsed === 'object') ldNodes.push(parsed);
    } catch {}
  }
  const pickNames = (val, max = 10) => {
    const arr = Array.isArray(val) ? val : (val ? [val] : []);
    return [...new Set(
      arr
        .map((x) => (typeof x === 'string' ? x : (x && x.name ? String(x.name) : '')))
        .map((s) => s.trim())
        .filter((s) => s && s.length >= 2 && s.length <= 60),
    )].slice(0, max);
  };
  const genreSet = new Set();
  for (const node of ldNodes) {
    if (!node || typeof node !== 'object') continue;
    if (!out.publishedDate && node.datePublished) out.publishedDate = String(node.datePublished).trim().slice(0, 40);
    if (!out.modifiedDate && node.dateModified) out.modifiedDate = String(node.dateModified).trim().slice(0, 40);
    if (!out.rating && node.aggregateRating && node.aggregateRating.ratingValue !== undefined) {
      const rv = Number(node.aggregateRating.ratingValue);
      if (Number.isFinite(rv) && rv >= 1 && rv <= 10) out.rating = Math.round(rv * 10) / 10;
    }
    if (!out.episodeCount && node.numberOfEpisodes) {
      const epN = Number(node.numberOfEpisodes);
      if (Number.isFinite(epN) && epN > 0) out.episodeCount = Math.round(epN);
    }
    if (!out.language && node.inLanguage) {
      out.language = Array.isArray(node.inLanguage) ? String(node.inLanguage[0] || '') : String(node.inLanguage);
    }
    if (!out.country && node.countryOfOrigin) {
      const cn = typeof node.countryOfOrigin === 'string' ? node.countryOfOrigin : (node.countryOfOrigin.name || '');
      if (cn) out.country = String(cn).trim();
    }
    if (node.genre) {
      for (const g of pickNames(node.genre, 8)) genreSet.add(g);
    }
    if (!out.actors.length && node.actor) out.actors = pickNames(node.actor, 15);
    if (!out.directors.length && node.director) out.directors = pickNames(node.director, 5);
  }

  const pubMeta = html.match(/<meta[^>]+property=["']article:published_time["'][^>]+content=["']([^"']+)["']/i);
  if (!out.publishedDate && pubMeta) out.publishedDate = pubMeta[1].trim().slice(0, 40);
  const modMeta = html.match(/<meta[^>]+property=["']article:modified_time["'][^>]+content=["']([^"']+)["']/i);
  if (!out.modifiedDate && modMeta) out.modifiedDate = modMeta[1].trim().slice(0, 40);

  const plainMain = catScope
    .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, '\n')
    .replace(/[ \t]+/g, ' ');
  if (!out.episodeCount && out.ddEps && Number(out.ddEps.count) > 0) {
    out.episodeCount = Math.round(Number(out.ddEps.count));
  }
  if (!out.episodeCount) {
    const epM = plainMain.match(/عدد\s*الحلقات\s*[:：]\s*(\d{1,4})/);
    if (epM) out.episodeCount = Number(epM[1]);
  }
  const typeM = plainMain.match(/النوع\s*[:：]\s*([^\n]{2,40})/);
  if (typeM) genreSet.add(typeM[1].trim());
  const verM = plainMain.match(/النسخة\s*[:：]\s*([^\n]{2,40})/);
  if (verM) out.audioVersion = verM[1].trim();
  else if (/مدبلج/.test(out.title || '')) out.audioVersion = 'مدبلج بالعربية';
  else if (/مترجم/.test(out.title || '')) out.audioVersion = 'مترجم بالعربية';
  if (!out.language && out.audioVersion) {
    out.language = /مدبلج/.test(out.audioVersion) ? 'العربية (مدبلج)' : 'مترجم للعربية';
  }
  out.genres = [...genreSet].slice(0, 8);

  const titleYrM = String(out.title || '').match(/\b((?:19|20)\d{2})\b/);
  const pubYrM = String(out.publishedDate || '').match(/^((?:19|20)\d{2})/);
  const pickedYr = Number((titleYrM && titleYrM[1]) || (pubYrM && pubYrM[1]) || 0);
  if (pickedYr >= 1980 && pickedYr <= 2035) out.year = pickedYr;

  if (!out.country) {
    const cHay = `${out.title || ''} ${(out.categories || []).join(' ')} ${(out.genres || []).join(' ')}`;
    if (/كوري|كوريا/i.test(cHay)) out.country = 'كوريا الجنوبية';
    else if (/ياباني|اليابان/i.test(cHay)) out.country = 'اليابان';
    else if (/تايلاند/i.test(cHay)) out.country = 'تايلاند';
    else if (/تركي|تركيا/i.test(cHay)) out.country = 'تركيا';
    else if (/هندي|الهند/i.test(cHay)) out.country = 'الهند';
    else if (/صيني|الصين|دراما\s*قصيرة/i.test(cHay)) out.country = 'الصين';
  }
  return out;
}

/**
 * تجهيز قائمة السيرفرات من رابط المستخدم (صفحة deep-drama أو رابط embed/بث مباشر)
 */
export async function fetchDdEpsData(ddEps, pageUrl = 'https://www.deep-drama.net/', signal = null) {
  if (!ddEps || (!ddEps.cloud && !ddEps.url)) {
    throw new Error('ddEps: لا يوجد رابط قائمة حلقات');
  }
  const urls = [];
  if (ddEps.cloud) urls.push(ddEps.cloud);
  if (ddEps.url && ddEps.url !== ddEps.cloud) urls.push(ddEps.url);

  let data = null;
  let lastErr = null;
  for (const u of urls) {
    try {
      const text = await fetchText(
        u,
        {
          headers: {
            'user-agent': UA,
            accept: 'application/json, text/plain, */*',
            referer: pageUrl,
          },
        },
        3,
        signal,
      );
      data = JSON.parse(text);
      if (data && Array.isArray(data.episodes) && data.episodes.length) break;
    } catch (e) {
      lastErr = e;
      if (signal && signal.aborted) throw e;
    }
  }
  if (!data || !Array.isArray(data.episodes) || !data.episodes.length) {
    throw lastErr || new Error('ddEps: لم يتم العثور على حلقات داخل الملف');
  }

  const seriesTitle = sanitizeName(data.title || 'مسلسل');
  const episodes = data.episodes
    .filter((e) => e && e.src)
    .map((e, idx) => {
      const n = Number(e.n) || idx + 1;
      const epPad = String(n).padStart(2, '0');
      const epFolder = `الحلقة ${epPad}`;
      return {
        n,
        epNum: n,
        epFolder,
        title: `${seriesTitle} - الحلقة ${epPad}`,
        src: String(e.src).trim(),
        duration: Number(e.d) || 0,
        subUrl: e.s ? String(e.s).trim() : null,
      };
    });

  return {
    title: seriesTitle,
    lang: data.lang || ddEps.lang || 'ar',
    episodes,
  };
}

export async function getPageInfo(inputUrl, signal = null, { customDomains = [] } = {}) {
  const url = String(inputUrl || '').trim();
  if (!url) throw new Error('أدخل رابطاً');
  const isDeepDrama = isDeepDramaUrl(url, customDomains);

  if (isDeepDrama) {
    const html = await fetchText(url, { headers: { 'user-agent': UA, 'accept-language': 'ar,en;q=0.9' } }, 3, signal);
    const page = parseDeepDramaPage(html, url);
    if (!page.ddEps && !page.ddHls && !page.servers.length) throw new Error('لم يتم العثور على أي سيرفرات في الصفحة');

    const candidates = [];
    if (page.ddEps && (page.ddEps.cloud || page.ddEps.url)) {
      const cnt = Number(page.ddEps.count) || 0;
      candidates.push({
        id: 'ddeps',
        label: `سيرفر الحلقات (${cnt ? cnt + ' حلقة' : 'متعدد الحلقات'})`,
        kind: 'ddeps',
        url: page.ddEps.cloud || page.ddEps.url,
        count: cnt,
      });
    }
    const vidaras = page.servers.filter((s) => s.kind === 'vidara');
    const others = page.servers.filter((s) => s.kind !== 'vidara');
    vidaras.forEach((vid, i) => {
      const id = i === 0 ? 'vidara' : `vidara${i + 1}`;
      const num = vidaras.length > 1 ? ` #${i + 1}` : '';
      candidates.push({
        id,
        label: `Vidara${num} ${vid.label ? '(' + vid.label + ')' : ''}`.trim(),
        kind: 'vidara',
        url: vid.url,
      });
    });
    if (page.ddHls) candidates.push({ id: 'hd', label: 'سيرفر HD (Rumble)', kind: 'hd', url: null });
    others.forEach((s, i) => {
      let host = '';
      try {
        host = new URL(s.url).hostname.replace(/^www\./, '');
      } catch {}
      candidates.push({ id: `embed${i}`, label: `${s.label || 'سيرفر'} (${host})`.trim(), kind: s.kind, url: s.url });
    });
    const bi = await ensureBilingualMetadata(
      {
        title: page.title,
        title_ar: page.title_ar,
        title_en: page.title_en,
        synopsis: page.synopsis,
        synopsis_ar: page.synopsis_ar,
        synopsis_en: page.synopsis_en,
      },
      signal,
    );
    return {
      source: 'deep-drama',
      inputUrl: url,
      pageUrl: url,
      title: page.title,
      title_ar: bi.title_ar || page.title || '',
      title_en: bi.title_en || '',
      poster: page.poster,
      synopsis: bi.synopsis || '',
      synopsis_ar: bi.synopsis_ar || '',
      synopsis_en: bi.synopsis_en || '',
      categories: page.categories || [],
      genres: page.genres || [],
      year: page.year || null,
      rating: page.rating || null,
      country: page.country || '',
      language: page.language || '',
      audioVersion: page.audioVersion || '',
      episodeCount: page.episodeCount || null,
      publishedDate: page.publishedDate || '',
      modifiedDate: page.modifiedDate || '',
      actors: page.actors || [],
      directors: page.directors || [],
      ddHls: page.ddHls,
      ddEps: page.ddEps,
      candidates,
    };
  }

  if (isArabSeedUrl(url)) {
    const page = await fetchArabSeedPageInfo(url, signal);
    const rawServers = Array.isArray(page.servers) && page.servers.length
      ? page.servers
      : (Array.isArray(page.serverUrls) ? page.serverUrls.map((sUrl) => ({ url: sUrl, quality: '', label: '' })) : []);
    if (!rawServers.length) {
      throw new Error(`لم يتم العثور على أي سيرفرات تشغيل في صفحة عرب سيد${page.watchFetchError ? `: ${page.watchFetchError}` : ''}`);
    }
    const kindNames = {
      vidara: 'Vidara',
      vidmoly: 'Vidmoly',
      vidspeed: 'Vidspeed',
      onevid: '1Vid',
      voe: 'VOE',
      mixdrop: 'Mixdrop',
      dood: 'DoodStream',
      streamwish: 'Streamwish',
      filemoon: 'Filemoon',
      'myseed-direct': 'MySeed Direct',
      playmogo: 'Playmogo',
    };
    const candidates = rawServers.map((srv, i) => {
      const sUrl = srv.url;
      const kind = classifyServer(sUrl);
      let host = '';
      try { host = new URL(sUrl).hostname.replace(/^www\./, ''); } catch {}
      const baseLabel = kindNames[kind] || srv.label || host || 'سيرفر';
      const qPart = srv.quality ? ` ${srv.quality}` : '';
      return {
        id: `embed${i}`,
        label: `${baseLabel}${qPart}${host ? ` (${host})` : ''}`.trim(),
        kind,
        url: sUrl,
        quality: srv.quality || '',
      };
    });
    const bi = await ensureBilingualMetadata(
      {
        title: page.title,
        title_ar: page.title_ar,
        title_en: page.title_en,
        synopsis: page.synopsis,
        synopsis_ar: page.synopsis_ar,
        synopsis_en: page.synopsis_en,
      },
      signal,
    );
    return {
      source: 'arabseed',
      inputUrl: url,
      pageUrl: page.pageUrl || url,
      watchUrl: page.watchUrl || page.pageUrl || url,
      title: page.title,
      title_ar: bi.title_ar || page.title || '',
      title_en: bi.title_en || page.title_en || '',
      year: page.year || new Date().getFullYear(),
      episodeNumber: page.episodeNumber || null,
      episodeCount: page.episodeCount || (Array.isArray(page.siblingEpisodes) && page.siblingEpisodes.length ? page.siblingEpisodes.length : 1),
      isSeriesEpisode: Boolean(page.isSeriesEpisode),
      poster: page.poster || '',
      synopsis: bi.synopsis || page.synopsis || '',
      synopsis_ar: bi.synopsis_ar || page.synopsis_ar || '',
      synopsis_en: bi.synopsis_en || '',
      categories: page.categories || ['فيلم'],
      rating: page.rating || null,
      country: page.country || '',
      language: page.language || '',
      durationText: page.durationText || '',
      durationSec: page.durationSec || 0,
      ageRating: page.ageRating || '',
      addedDate: page.addedDate || '',
      actors: Array.isArray(page.actors) ? page.actors : [],
      directors: Array.isArray(page.directors) ? page.directors : [],
      writers: Array.isArray(page.writers) ? page.writers : [],
      qualityBadge: page.qualityBadge || '',
      isCamQuality: Boolean(page.isCamQuality),
      genres: Array.isArray(page.genres) ? page.genres : [],
      ddHls: null,
      ddEps: null,
      siblingEpisodes: Array.isArray(page.siblingEpisodes) ? page.siblingEpisodes : [],
      candidates,
    };
  }

  // رابط مباشر لملف بث (مع أو بدون امتداد مثل mime_type=video_mp4 على شبكات CDN)
  const isDirectHls =
    /\.m3u8(\?|$|#)/i.test(url) ||
    /[?&]mime_type=application[_/%](?:vnd\.apple\.mpegurl|x-mpegurl)/i.test(url);
  const isDirectVideo =
    !isDirectHls &&
    (/\.(mp4|webm|mkv|mov)(\?|$|#)/i.test(url) || /[?&]mime_type=video(?:[_/%]|$)/i.test(url));
  if (isDirectHls || isDirectVideo) {
    return {
      inputUrl: url,
      pageUrl: url,
      title: null,
      ddHls: null,
      candidates: [{ id: 'direct', label: isDirectHls ? 'رابط HLS مباشر' : 'رابط فيديو مباشر (MP4)', kind: isDirectHls ? 'hls' : 'direct', url }],
    };
  }

  // رابط مشغل / embed مباشر
  const kind = classifyServer(url);
  let label = 'مشغل خارجي';
  try {
    label = new URL(url).hostname.replace(/^www\./, '');
  } catch {}
  return {
    inputUrl: url,
    pageUrl: url,
    title: null,
    ddHls: null,
    candidates: [{ id: 'embed0', label: `${label} (مشغل)`, kind, url }],
  };
}

/* ------------------------------- Vidara ------------------------------- */

export async function resolveVidara(embedUrl, signal = null) {
  const pageHeaders = { 'user-agent': UA, 'accept-language': 'ar,en;q=0.9' };

  const embedRes = await fetch(embedUrl, {
    headers: pageHeaders,
    redirect: 'follow',
    signal: withTimeout(signal, 45000),
  });
  const embedHtml = await embedRes.text();
  if (!embedRes.ok) throw new Error(`vidara embed: HTTP ${embedRes.status}`);

  let mirrorUrl = embedRes.url || embedUrl;
  const mirrorMatch = embedHtml.match(/var\s+MIRROR\s*=\s*['"]([^'"]+)['"]/);
  if (mirrorMatch) mirrorUrl = mirrorMatch[1];

  const mirror = new URL(mirrorUrl);
  let filecode = decodeURIComponent(mirror.pathname.split('/').filter(Boolean).pop() || '');
  if (!filecode) filecode = decodeURIComponent(new URL(embedUrl).pathname.split('/').filter(Boolean).pop() || '');
  if (!filecode) throw new Error('vidara: تعذّر استخراج filecode من الرابط');

  const cookies = [];
  const c1 = cookieHeaderFrom(embedRes);
  if (c1) cookies.push(c1);

  let mirrorRes = embedRes;
  if (mirrorUrl !== embedRes.url) {
    mirrorRes = await fetch(mirrorUrl, {
      headers: { 'user-agent': UA, referer: embedUrl, 'accept-language': 'ar,en;q=0.9' },
      redirect: 'follow',
      signal: withTimeout(signal, 45000),
    });
    await mirrorRes.text().catch(() => '');
    const c2 = cookieHeaderFrom(mirrorRes);
    if (c2) cookies.push(c2);
  }
  if (!mirrorRes.ok) throw new Error(`vidara mirror: HTTP ${mirrorRes.status}`);

  const apiBody = JSON.stringify({ filecode, device: 'web', codecs: ['av1', 'h265'] });
  let lastErr;
  let data = null;
  for (let attempt = 1; attempt <= 3 && !data; attempt++) {
    try {
      const res = await fetch(`${mirror.origin}/api/stream`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'user-agent': UA,
          accept: '*/*',
          'accept-language': 'ar,en;q=0.9',
          origin: mirror.origin,
          referer: mirrorUrl,
          'sec-fetch-dest': 'empty',
          'sec-fetch-mode': 'cors',
          'sec-fetch-site': 'same-origin',
          ...(cookies.length ? { cookie: cookies.join('; ') } : {}),
        },
        body: apiBody,
        signal: withTimeout(signal, 45000),
      });
      const text = await res.text();
      let json;
      try {
        json = JSON.parse(text);
      } catch {
        throw new Error(`vidara api: رد غير متوقع (${res.status}) ${text.slice(0, 200)}`);
      }
      if (!res.ok || !json.streaming_url) throw new Error(`vidara api: ${json.error || 'HTTP ' + res.status}`);
      data = json;
    } catch (e) {
      lastErr = e;
      if (signal && signal.aborted) throw new Error('تم الإلغاء');
      if (attempt < 3) await sleep(1200 * attempt);
    }
  }
  if (!data) throw lastErr;

  const subtitles = (data.subtitles || [])
    .filter((s) => s && s.file_path)
    .map((s) => ({ url: s.file_path, lang: String(s.language || 'und') }));

  return {
    source: 'vidara',
    kind: 'hls',
    title: data.title || null,
    masterUrl: data.streaming_url,
    subtitles,
    headers: { 'user-agent': UA, referer: mirrorUrl, origin: mirror.origin },
    refererForSegments: mirrorUrl,
    embedUrl,
  };
}

/* ----------------------------- سيرفر HD ----------------------------- */

export async function resolveHd(pageUrl, ddHls, signal = null) {
  if (!ddHls || !ddHls.token) throw new Error('hd: الصفحة لا تحتوي على إعدادات ddHls');
  const pageOrigin = new URL(pageUrl).origin;

  let data;
  try {
    const text = await fetchText(
      ddHls.token,
      {
        headers: {
          'user-agent': UA,
          accept: 'application/json, text/plain, */*',
          referer: pageUrl,
          origin: pageOrigin,
        },
      },
      3,
      signal,
    );
    data = JSON.parse(text);
  } catch (e) {
    throw new Error(`hd: فشل الحصول على الرابط الموقّع (${e.message})`);
  }

  const masterUrl = data.src || ddHls.url;
  if (!masterUrl) throw new Error('hd: لا يوجد رابط بث');

  const subtitles = ddHls.vtt ? [{ url: ddHls.vtt, lang: ddHls.lang || 'ar' }] : [];
  return {
    source: 'hd',
    kind: 'hls',
    title: null,
    masterUrl,
    subtitles,
    headers: { 'user-agent': UA, referer: pageUrl.endsWith('/') ? pageUrl : pageUrl + '/' },
    refererForSegments: pageUrl,
    embedUrl: pageUrl,
  };
}

/* --------------------------- المشغلات العامة --------------------------- */

function unbasePacker(str, radix) {
  const chars = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
  let n = 0;
  for (const ch of String(str)) {
    const v = chars.indexOf(ch);
    if (v < 0 || v >= radix) return -1;
    n = n * radix + v;
  }
  return n;
}

export function unpackPacker(code) {
  // يفك تشفير eval(function(p,a,c,k,e,d/r){...}('...',62,NN,'k1|k2|...'.split('|'),0,{})) بما فيها base-62
  const out = [];
  const src = String(code || '');
  const markerRe = /eval\s*\(\s*function\s*\(\s*p\s*,\s*a\s*,\s*c\s*,\s*k\s*,\s*e\s*,\s*[dr]\s*\)/gi;
  let mk;
  while ((mk = markerRe.exec(src))) {
    const tail = src.slice(mk.index, mk.index + 80000);
    const callMatch = tail.match(
      /\}\s*\(\s*(['"])((?:\\.|(?!\1)[\s\S])*?)\1\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(['"])((?:\\.|(?!\5)[\s\S])*?)\5\s*\.split\(\s*(['"])(\|?)\7\s*\)/,
    );
    if (!callMatch) continue;
    try {
      let p = callMatch[2]
        .replace(/\\'/g, "'")
        .replace(/\\"/g, '"')
        .replace(/\\\\/g, '\\')
        .replace(/\\n/g, '\n')
        .replace(/\\t/g, '\t');
      const a = Math.max(2, Math.min(62, parseInt(callMatch[3], 10) || 10));
      const k = callMatch[6].split('|');
      p = p.replace(/\b[0-9a-zA-Z]+\b/g, (w) => {
        const idx = unbasePacker(w, a);
        return idx >= 0 && idx < k.length && k[idx] ? k[idx] : w;
      });
      out.push(p);
    } catch {}
  }
  return out.join('\n');
}

function tryDecodeBase64(b64) {
  try {
    const clean = String(b64 || '').replace(/\s+/g, '');
    if (clean.length < 16 || !/^[A-Za-z0-9+/=_-]+$/.test(clean)) return '';
    const norm = clean.replace(/-/g, '+').replace(/_/g, '/');
    const txt = Buffer.from(norm, 'base64').toString('utf8');
    // تجنب النصوص الثنائية العشوائية
    if (!/^[\x09\x0a\x0d\x20-\x7e\u0080-\uffff]+$/.test(txt)) return '';
    return txt;
  } catch {
    return '';
  }
}

function collectDecodedTexts(html) {
  let decoded = String(html || '');
  try {
    decoded = decodeURIComponent(decoded.replace(/%(?![0-9a-f]{2})/gi, '%25'));
  } catch {}
  const packed = unpackPacker(decoded);
  const texts = [decoded.replace(/\\\//g, '/').replace(/\\u002F/gi, '/')];
  if (packed) texts.push(packed.replace(/\\\//g, '/').replace(/\\u002F/gi, '/'));

  const b64Chunks = [];
  for (const t of [...texts]) {
    let m;
    const atobRe = /atob\(\s*(['"])([A-Za-z0-9+/=_-]{16,})\1\s*\)/g;
    while ((m = atobRe.exec(t))) {
      const dec = tryDecodeBase64(m[2]);
      if (dec) b64Chunks.push(dec.replace(/\\\//g, '/'));
    }
    const fieldRe = /["'](?:hls|file|src|source|mp4|video|url)["']\s*:\s*["']([A-Za-z0-9+/=_-]{24,})["']/gi;
    while ((m = fieldRe.exec(t))) {
      const dec = tryDecodeBase64(m[1]);
      if (dec && /(?:https?:)?\/\/|\.m3u8|\.mp4/i.test(dec)) b64Chunks.push(dec.replace(/\\\//g, '/'));
    }
  }
  if (b64Chunks.length) texts.push(...b64Chunks);
  return texts;
}

function normalizeMediaCandidate(raw) {
  if (!raw) return null;
  let u = raw
    .replace(/\\u002F/gi, '/')
    .replace(/\\\//g, '/')
    .replace(/&amp;/g, '&')
    .replace(/^["']|["']$/g, '')
    .replace(/[),.;]+$/, '');
  if (u.startsWith('//')) u = 'https:' + u;
  if (!/^https?:\/\//i.test(u)) return null;
  return u;
}

export function extractMediaUrls(html, baseUrl) {
  const texts = collectDecodedTexts(html);
  const found = [];
  const seen = new Set();

  const add = (raw, type) => {
    const u = normalizeMediaCandidate(raw);
    if (!u || seen.has(u) || isDecoyMediaUrl(u)) return;
    seen.add(u);
    found.push({ url: u, type });
  };

  for (const t of texts) {
    const re = /(?:https?:)?\/\/[^\s"'<>\\`]+?\.(?:m3u8|mp4)(?:\?[^\s"'<>\\`]*)?/gi;
    let m;
    while ((m = re.exec(t))) {
      let raw = m[0];
      if (raw.startsWith('//')) raw = 'https:' + raw;
      const isM3u8 = /\.m3u8/i.test(raw.split('?')[0]);
      add(raw, isM3u8 ? 'hls' : 'mp4');
    }
    // روابط نسبية داخل نصوص شائعة مثل file:"/hls/xxx.m3u8"
    const relRe = /["'`](\/[^\s"'`<>\\]{4,}\.(?:m3u8|mp4)(?:\?[^\s"'`<>\\]*)?)["'`]/gi;
    while ((m = relRe.exec(t))) {
      try {
        add(new URL(m[1], baseUrl).href, /\.m3u8/i.test(m[1]) ? 'hls' : 'mp4');
      } catch {}
    }
  }
  // تفضيل m3u8 (بث تكيّفي) ثم mp4
  found.sort((a, b) => (a.type === 'hls' ? 0 : 1) - (b.type === 'hls' ? 0 : 1));
  return found;
}

export function normalizeSubLang(lang, url = '') {
  const raw = String(lang || '').trim();
  const lower = raw.toLowerCase();
  if (raw) {
    if (/^(?:ar|ara|arabic)(?:[-_][a-z0-9]+)?$/i.test(lower) || /arab|عرب/i.test(raw)) return 'ar';
    if (/^(?:en|eng|english)(?:[-_][a-z0-9]+)?$/i.test(lower) || /\beng\b|english|انجليز|إنجليز/i.test(raw)) return 'en';
    if (/^[a-z]{2,3}(?:[-_][a-z0-9]{2,4})?$/i.test(lower)) return lower.replace('_', '-');
    if (/^[\w-]{2,12}$/.test(lower)) return lower;
  }
  const base = String(url || '').split('?')[0].toLowerCase();
  if (/[._\-/](ara?|arabic)(?:[._\-/]|$)|\.(ara?|arabic)\.(vtt|srt)$/i.test(base)) return 'ar';
  if (/[._\-/](eng?|english)(?:[._\-/]|$)|\.(eng?|english)\.(vtt|srt)$/i.test(base)) return 'en';
  return 'und';
}

function guessSubLang(hint, url) {
  return normalizeSubLang(hint, url);
}

export function extractSubtitleUrls(html, baseUrl) {
  const texts = collectDecodedTexts(html);
  const subs = [];
  const seen = new Set();

  const add = (rawUrl, langHint) => {
    if (!rawUrl) return;
    let abs = '';
    try {
      const clean = String(rawUrl)
        .replace(/\\u002F/gi, '/')
        .replace(/\\\//g, '/')
        .replace(/&amp;/g, '&')
        .trim();
      abs = new URL(clean, baseUrl).href;
    } catch {
      return;
    }
    if (!/^https?:\/\//i.test(abs) || !/\.(vtt|srt)(\?|$|#)/i.test(abs)) return;
    if (seen.has(abs)) return;
    seen.add(abs);
    subs.push({ url: abs, lang: guessSubLang(langHint, abs) });
  };

  for (const t of texts) {
    // <track src="..." srclang="..." label="...">
    const trackRe = /<track\b[^>]*>/gi;
    let tm;
    while ((tm = trackRe.exec(t))) {
      const tag = tm[0];
      const srcM = tag.match(/\bsrc\s*=\s*["']([^"']+\.(?:vtt|srt)[^"']*)["']/i);
      if (!srcM) continue;
      const langM = tag.match(/\bsrclang\s*=\s*["']([^"']+)["']/i) || tag.match(/\blabel\s*=\s*["']([^"']+)["']/i);
      add(srcM[1], langM ? langM[1] : '');
    }

    // روابط VTT / SRT مباشرة في JS / JSON
    const urlRe = /(?:https?:)?\/\/[^\s"'<>\\`]+?\.(?:vtt|srt)(?:\?[^\s"'<>\\`]*)?/gi;
    let m;
    while ((m = urlRe.exec(t))) {
      let raw = m[0];
      if (raw.startsWith('//')) raw = 'https:' + raw;
      const ctx = t.slice(Math.max(0, m.index - 80), Math.min(t.length, m.index + raw.length + 80));
      const langM = ctx.match(/["'](?:label|lang|language|srclang)["']\s*:\s*["']([^"']+)["']/i);
      add(raw, langM ? langM[1] : '');
    }

    // روابط نسبية داخل نصوص JS
    const relRe = /["'`](\/[^\s"'`<>\\]{2,}\.(?:vtt|srt)(?:\?[^\s"'`<>\\]*)?)["'`]/gi;
    while ((m = relRe.exec(t))) {
      add(m[1], '');
    }
  }
  return subs;
}

export function decodeVoeJsonPayload(raw) {
  if (typeof raw !== 'string' || raw.length < 16) {
    throw new Error('VOE payload: empty or invalid input');
  }
  // 1) ROT13 on ASCII letters
  const rot13 = raw.replace(/[a-zA-Z]/g, (c) => {
    const base = c <= 'Z' ? 65 : 97;
    return String.fromCharCode(((c.charCodeAt(0) - base + 13) % 26) + base);
  });
  // 2) Strip junk delimiter tokens inserted by VOE
  const cleaned = rot13.replace(/@\$|\^\^|~@|%\?|\*~|!!|#&/g, '');
  // 3) Base64 decode (latin1 preserves raw byte codes for shift)
  const step3 = Buffer.from(cleaned, 'base64').toString('latin1');
  // 4) Subtract 3 from every character code
  let step4 = '';
  for (let i = 0; i < step3.length; i++) {
    step4 += String.fromCharCode(step3.charCodeAt(i) - 3);
  }
  // 5) Reverse string
  const step5 = step4.split('').reverse().join('');
  // 6) Final Base64 decode -> JSON
  const jsonStr = Buffer.from(step5, 'base64').toString('utf8');
  return JSON.parse(jsonStr);
}

function extractVoeFromHtml(html, curUrl) {
  const src = String(html || '');
  const scriptRe = /<script[^>]+type=["']application\/json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = scriptRe.exec(src))) {
    const body = m[1].trim();
    if (!body || body.length < 20) continue;
    let parsed;
    try {
      parsed = JSON.parse(body);
    } catch {
      continue;
    }
    const candidates = Array.isArray(parsed) ? parsed : [parsed];
    for (const item of candidates) {
      if (typeof item !== 'string' || item.length < 40) continue;
      let decoded;
      try {
        decoded = decodeVoeJsonPayload(item);
      } catch {
        continue;
      }
      if (!decoded || typeof decoded !== 'object') continue;
      const directRaw = String(decoded.direct_access_url || '').trim();
      const hlsRaw = String(decoded.source || decoded.fallback || '').trim();
      const directUrl = directRaw && /^https?:\/\//i.test(directRaw) && !isDecoyMediaUrl(directRaw) ? directRaw : '';
      const hlsUrl = hlsRaw && /^https?:\/\//i.test(hlsRaw) && !isDecoyMediaUrl(hlsRaw) ? hlsRaw : '';
      if (!directUrl && !hlsUrl) continue;
      const subtitles = Array.isArray(decoded.captions)
        ? decoded.captions
            .map((c) => {
              const u = c && (c.file || c.src || c.url);
              if (!u || !/^https?:\/\//i.test(String(u))) return null;
              return { url: String(u), lang: normalizeSubLang(c.lang || c.language || c.label || '', u) };
            })
            .filter(Boolean)
        : [];
      const ref = (() => {
        try { return new URL(curUrl).origin + '/'; } catch { return 'https://voe.sx/'; }
      })();
      const title = decoded.title ? String(decoded.title).trim() : null;
      // Prefer VOE HLS playlist over direct_access_url because VOE direct download CDNs frequently hang/timeout
      if (hlsUrl) {
        return {
          source: 'voe',
          kind: 'hls',
          title,
          masterUrl: hlsUrl,
          fallbackDirectUrl: directUrl || null,
          subtitles,
          headers: { 'user-agent': UA, referer: ref },
          refererForSegments: ref,
          embedUrl: curUrl,
        };
      }
      return {
        source: 'voe',
        kind: 'direct',
        title,
        directUrl,
        hlsUrl: null,
        subtitles,
        headers: { 'user-agent': UA, referer: ref },
        refererForSegments: ref,
        embedUrl: curUrl,
      };
    }
  }
  return null;
}

export async function resolveVoe(embedUrl, signal = null) {
  const headers = { 'user-agent': UA, 'accept-language': 'ar,en;q=0.9' };
  let curUrl = embedUrl;
  let html = '';
  let lastStatus = 0;
  for (let hop = 0; hop < 4; hop++) {
    const res = await fetch(curUrl, {
      headers: { ...headers, referer: embedUrl },
      redirect: 'follow',
      signal: withTimeout(signal, 45000),
    });
    lastStatus = res.status;
    curUrl = res.url || curUrl;
    html = await res.text();
    if (extractVoeFromHtml(html, curUrl)) break;
    const redir =
      html.match(/(?:window\.)?location(?:\.href)?\s*=\s*['"](https?:\/\/[^'"]+)['"]/i) ||
      html.match(/location\.replace\(\s*['"](https?:\/\/[^'"]+)['"]\s*\)/i);
    if (redir && redir[1] && redir[1] !== curUrl && !extractMediaUrls(html, curUrl).length) {
      curUrl = redir[1];
      continue;
    }
    break;
  }

  const voeDecoded = extractVoeFromHtml(html, curUrl);
  if (voeDecoded) return voeDecoded;

  if (lastStatus === 404 || lastStatus === 410) {
    throw new Error(`VOE: الفيديو محذوف أو غير متاح (HTTP ${lastStatus})`);
  }

  const media = extractMediaUrls(html, curUrl);
  const subtitles = extractSubtitleUrls(html, curUrl);
  if (media.length) {
    const picked = media[0];
    const titleMatch =
      html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i) ||
      html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const title = titleMatch ? titleMatch[1].replace(/\s+/g, ' ').trim() : null;
    const ref = new URL(curUrl).origin + '/';
    if (picked.type === 'mp4' && !/\.m3u8/i.test(picked.url)) {
      return {
        source: 'voe',
        kind: 'direct',
        title,
        directUrl: picked.url,
        subtitles,
        headers: { 'user-agent': UA, referer: ref },
        refererForSegments: ref,
        embedUrl: curUrl,
      };
    }
    return {
      source: 'voe',
      kind: 'hls',
      title,
      masterUrl: picked.url,
      subtitles,
      headers: { 'user-agent': UA, referer: ref },
      refererForSegments: ref,
      embedUrl: curUrl,
    };
  }
  return resolveGenericEmbed(curUrl, signal);
}

export async function resolveGoogleDrive(embedUrl, signal = null) {
  const s = String(embedUrl || '').trim();
  const idMatch =
    s.match(/\/file\/d\/([A-Za-z0-9_-]{10,})/) ||
    s.match(/[?&]id=([A-Za-z0-9_-]{10,})/);
  if (!idMatch) {
    throw new Error('Google Drive: تعذّر استخراج معرّف الملف من الرابط');
  }
  const fileId = idMatch[1];
  const dlUrl = `https://drive.usercontent.google.com/download?id=${encodeURIComponent(fileId)}&export=download&confirm=t`;
  const res = await fetch(dlUrl, {
    headers: { 'user-agent': UA, 'accept-language': 'ar,en;q=0.9' },
    redirect: 'follow',
    signal: withTimeout(signal, 45000),
  });
  const cookie = cookieHeaderFrom(res);
  const ct = String(res.headers.get('content-type') || '').toLowerCase();
  const cl = Number(res.headers.get('content-length') || 0) || 0;
  const reqHeaders = { 'user-agent': UA, ...(cookie ? { cookie } : {}) };

  if (
    res.ok &&
    (/^video\//i.test(ct) || ct.includes('octet-stream') || (!/html|json|text/i.test(ct) && cl > 1024 * 1024))
  ) {
    res.body?.cancel?.().catch(() => {});
    return {
      source: 'gdrive',
      kind: 'direct',
      title: null,
      directUrl: res.url || dlUrl,
      subtitles: [],
      headers: reqHeaders,
      refererForSegments: 'https://drive.google.com/',
      embedUrl: s,
    };
  }

  const html = await res.text().catch(() => '');
  if (!res.ok || res.status === 403 || res.status === 404) {
    throw new Error(`Google Drive: الملف غير متاح أو تجاوز حد التحميل (HTTP ${res.status})`);
  }

  // Parse virus-scan confirmation form if Google returned HTML instead of direct stream
  const formMatch = html.match(/<form[^>]+action=["']([^"']+)["'][^>]*>([\s\S]*?)<\/form>/i);
  if (formMatch) {
    try {
      const target = new URL(decodeHtmlEntities(formMatch[1]), res.url || dlUrl);
      const inpRe = /<input[^>]+name=["']([^"']+)["'][^>]*value=["']([^"']*)["']/gi;
      let im;
      while ((im = inpRe.exec(formMatch[2]))) {
        target.searchParams.set(decodeHtmlEntities(im[1]), decodeHtmlEntities(im[2]));
      }
      return {
        source: 'gdrive',
        kind: 'direct',
        title: null,
        directUrl: target.href,
        subtitles: [],
        headers: reqHeaders,
        refererForSegments: 'https://drive.google.com/',
        embedUrl: s,
      };
    } catch {}
  }

  if (/quota exceeded|too many users|download quota|sign in to continue/i.test(html)) {
    throw new Error('Google Drive: الملف غير متاح أو تجاوز حد التحميل');
  }
  throw new Error('Google Drive: الملف غير متاح أو تجاوز حد التحميل');
}

export async function resolveRumble(embedUrl, signal = null) {
  const s = String(embedUrl || '').trim();
  let vid = '';
  const em = s.match(/\/embed\/([a-z0-9]+)/i);
  if (em) {
    vid = em[1];
  } else {
    const pageHtml = await fetchText(s, { headers: { 'user-agent': UA, 'accept-language': 'ar,en;q=0.9' } }, 2, signal);
    const m1 = pageHtml.match(/rumble\.com\/embed\/([a-z0-9]+)/i) || pageHtml.match(/"v"\s*:\s*"([a-z0-9]+)"/i);
    if (m1) vid = m1[1];
  }
  if (!vid) throw new Error('Rumble: تعذّر استخراج معرّف الفيديو');

  const apiUrl = `https://rumble.com/embedJS/u3/?request=video&ver=2&v=${encodeURIComponent(vid)}`;
  const raw = await fetchText(apiUrl, { headers: { 'user-agent': UA, referer: 'https://rumble.com/' } }, 2, signal);
  const json = JSON.parse(raw);
  const title = json.title ? String(json.title).trim() : null;

  const mp4Map = (json.ua && json.ua.mp4 && typeof json.ua.mp4 === 'object') ? json.ua.mp4 : null;
  if (mp4Map) {
    const heights = Object.keys(mp4Map)
      .map((k) => ({ k, h: parseInt(k, 10) || 0, url: mp4Map[k]?.url }))
      .filter((x) => x.url && /^https?:\/\//i.test(x.url))
      .sort((a, b) => b.h - a.h);
    if (heights.length) {
      return {
        source: 'rumble',
        kind: 'direct',
        title,
        directUrl: heights[0].url,
        subtitles: [],
        headers: { 'user-agent': UA, referer: 'https://rumble.com/' },
        refererForSegments: 'https://rumble.com/',
        embedUrl: s,
      };
    }
  }
  const singleMp4 = json.u?.mp4?.url;
  if (singleMp4 && /^https?:\/\//i.test(singleMp4)) {
    return {
      source: 'rumble',
      kind: 'direct',
      title,
      directUrl: singleMp4,
      subtitles: [],
      headers: { 'user-agent': UA, referer: 'https://rumble.com/' },
      refererForSegments: 'https://rumble.com/',
      embedUrl: s,
    };
  }
  const hlsUrl = json.ua?.hls?.auto?.url || json.u?.hls?.url;
  if (hlsUrl && /^https?:\/\//i.test(hlsUrl)) {
    return {
      source: 'rumble',
      kind: 'hls',
      title,
      masterUrl: hlsUrl,
      subtitles: [],
      headers: { 'user-agent': UA, referer: 'https://rumble.com/' },
      refererForSegments: 'https://rumble.com/',
      embedUrl: s,
    };
  }
  throw new Error('Rumble: لم يتم العثور على رابط بث مباشر');
}

function unpackPackerCode(html) {
  const src = String(html || '');
  const m = src.match(/eval\(function\(p,a,c,k,e,d\)\{[\s\S]*?return p\}\('([\s\S]*?)',(\d+),(\d+),'([^']*)'\.split\('\|'\)/);
  if (!m) return '';
  let p = m[1].replace(/\\'/g, "'").replace(/\\\\/g, '\\');
  const radix = Number(m[2]);
  const count = Number(m[3]);
  const dict = m[4].split('|');
  if (!Number.isFinite(radix) || radix < 2 || radix > 62 || !Number.isFinite(count) || count < 0) return '';
  const encodeBase = (n) => {
    const prefix = n < radix ? '' : encodeBase(Math.floor(n / radix));
    const rem = n % radix;
    return prefix + (rem > 35 ? String.fromCharCode(rem + 29) : rem.toString(36));
  };
  for (let i = count - 1; i >= 0; i--) {
    if (dict[i]) {
      p = p.replace(new RegExp('\\b' + encodeBase(i) + '\\b', 'g'), dict[i]);
    }
  }
  return p;
}

export async function resolveMixdrop(embedUrl, signal = null, parentReferer = '') {
  const s = String(embedUrl || '').trim();
  const res = await fetch(s, {
    headers: { 'user-agent': UA, referer: parentReferer || 'https://myseed.sbs/', 'accept-language': 'ar,en;q=0.9' },
    redirect: 'follow',
    signal: withTimeout(signal, 45000),
  });
  const finalUrl = res.url || s;
  const html = await res.text();
  if (!res.ok) throw new Error(`Mixdrop: HTTP ${res.status}`);

  const unpacked = unpackPackerCode(html);
  const wurlMatch =
    unpacked.match(/MDCore\.wurl\s*=\s*["']([^"']+)["']/i) ||
    unpacked.match(/\bwurl\s*=\s*["']([^"']+)["']/i) ||
    html.match(/MDCore\.wurl\s*=\s*["']([^"']+)["']/i);
  if (!wurlMatch || !wurlMatch[1]) {
    return resolveGenericEmbed(finalUrl, signal, parentReferer);
  }
  let directUrl = wurlMatch[1].trim();
  if (directUrl.startsWith('//')) directUrl = 'https:' + directUrl;
  if (!/^https?:\/\//i.test(directUrl)) {
    throw new Error('Mixdrop: تعذّر استخراج رابط MP4 النهائي');
  }
  const finalOrigin = (() => {
    try { return new URL(finalUrl).origin; } catch { return 'https://mixdrop.ps'; }
  })();
  return {
    source: 'mixdrop',
    kind: 'direct',
    title: null,
    directUrl,
    subtitles: [],
    headers: { 'user-agent': UA, referer: finalUrl },
    refererForSegments: finalOrigin + '/',
    embedUrl: finalUrl,
  };
}

export async function resolveDood(embedUrl, signal = null) {
  const s = String(embedUrl || '').trim();
  const res = await fetch(s, {
    headers: { 'user-agent': UA, referer: s, 'accept-language': 'ar,en;q=0.9' },
    redirect: 'follow',
    signal: withTimeout(signal, 45000),
  });
  const finalUrl = res.url || s;
  const html = await res.text();
  if (!res.ok) throw new Error(`DoodStream: HTTP ${res.status}`);

  const passMatch = html.match(/['"](\/pass_md5\/[^'"]+)['"]/i);
  if (!passMatch) {
    return resolveGenericEmbed(finalUrl, signal);
  }
  const origin = new URL(finalUrl).origin;
  const tokenMatch =
    html.match(/[?&]token=([A-Za-z0-9_-]+)/i) ||
    html.match(/makePlay[\s\S]{0,400}\?token=([A-Za-z0-9_-]+)/i);
  const token = tokenMatch ? tokenMatch[1] : (passMatch[1].split('/').filter(Boolean).pop() || '');
  const baseMedia = (await fetchText(
    `${origin}${passMatch[1]}`,
    { headers: { 'user-agent': UA, referer: finalUrl } },
    2,
    signal,
  )).trim();
  if (!/^https?:\/\//i.test(baseMedia)) {
    throw new Error('DoodStream: تعذّر جلب رابط الفيديو النهائي');
  }
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let rand = '';
  for (let i = 0; i < 10; i++) rand += chars[Math.floor(Math.random() * chars.length)];
  const directUrl = `${baseMedia}${rand}?token=${encodeURIComponent(token)}&expiry=${Date.now()}`;
  return {
    source: 'dood',
    kind: 'direct',
    title: null,
    directUrl,
    subtitles: [],
    headers: { 'user-agent': UA, referer: origin + '/' },
    refererForSegments: origin + '/',
    embedUrl: finalUrl,
  };
}

export async function resolveGenericEmbed(embedUrl, signal = null, parentReferer = '') {
  const visited = new Set();
  const initialRef = parentReferer || embedUrl;
  const queue = [{ url: embedUrl, depth: 0, referer: initialRef, visitKey: embedUrl }];
  const headers = { 'user-agent': UA, 'accept-language': 'ar,en;q=0.9' };
  const cookieJar = [];

  while (queue.length) {
    const { url, depth, referer: itemReferer, visitKey } = queue.shift();
    const key = visitKey || url;
    if (visited.has(key) || visited.size > 8) continue;
    visited.add(key);

    // Delegate known hosts discovered inside redirects or nested iframes
    const hopKind = classifyServer(url);
    if (url !== embedUrl && hopKind === 'vidara') return resolveVidara(url, signal);
    if (url !== embedUrl && hopKind === 'gdrive') return resolveGoogleDrive(url, signal);
    if (url !== embedUrl && hopKind === 'rumble') return resolveRumble(url, signal);
    if (url !== embedUrl && hopKind === 'mixdrop') return resolveMixdrop(url, signal, itemReferer);
    if (url !== embedUrl && hopKind === 'dood') return resolveDood(url, signal);

    const reqHeaders = {
      ...headers,
      referer: itemReferer || embedUrl,
      ...(cookieJar.length ? { cookie: cookieJar.join('; ') } : {}),
    };
    const res = await fetch(url, {
      headers: reqHeaders,
      redirect: 'follow',
      signal: withTimeout(signal, 45000),
    });
    const newCookie = cookieHeaderFrom(res);
    if (newCookie) cookieJar.push(newCookie);
    const outCookie = cookieJar.length ? { cookie: cookieJar.join('; ') } : {};
    const finalUrl = res.url || url;
    const ct = String(res.headers.get('content-type') || '').toLowerCase();
    const cl = Number(res.headers.get('content-length') || 0) || 0;
    const cdnRef = (() => {
      try { return new URL(finalUrl).origin + '/'; } catch { return embedUrl; }
    })();

    // كشف روابط البث المباشر بدون امتداد قبل تحميل الصفحة كنص
    if (/^video\//i.test(ct)) {
      res.body?.cancel?.().catch(() => {});
      return {
        source: 'embed',
        kind: 'direct',
        title: null,
        directUrl: finalUrl,
        subtitles: [],
        headers: { 'user-agent': UA, referer: cdnRef, ...outCookie },
        refererForSegments: cdnRef,
        embedUrl: finalUrl,
      };
    }
    if (/mpegurl/i.test(ct) || /\.m3u8(\?|$|#)/i.test(finalUrl)) {
      res.body?.cancel?.().catch(() => {});
      return {
        source: 'embed',
        kind: 'hls',
        title: null,
        masterUrl: finalUrl,
        subtitles: [],
        headers: { 'user-agent': UA, referer: cdnRef, ...outCookie },
        refererForSegments: cdnRef,
        embedUrl: finalUrl,
      };
    }
    if (
      ct.includes('octet-stream') ||
      (!ct && cl > 1024 * 1024) ||
      (cl > 2 * 1024 * 1024 && !/html|json|javascript|xml/i.test(ct))
    ) {
      let detectedKind = null;
      if (res.body && typeof res.body.getReader === 'function') {
        const reader = res.body.getReader();
        try {
          const { value } = await reader.read();
          if (value && value.length) {
            const buf = Buffer.from(value);
            const isMp4 = buf.length >= 8 && buf.subarray(4, 8).toString('ascii') === 'ftyp';
            const isEbml = buf.length >= 4 && buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3;
            const headTxt = buf.subarray(0, 16).toString('utf8').trimStart();
            if (headTxt.startsWith('#EXTM3U')) detectedKind = 'hls';
            else if (isMp4 || isEbml || cl > 2 * 1024 * 1024) detectedKind = 'direct';
          }
        } catch {} finally {
          reader.cancel().catch(() => {});
        }
      } else if (cl > 2 * 1024 * 1024) {
        detectedKind = 'direct';
      }
      if (detectedKind === 'hls') {
        return {
          source: 'embed',
          kind: 'hls',
          title: null,
          masterUrl: finalUrl,
          subtitles: [],
          headers: { 'user-agent': UA, referer: cdnRef, ...outCookie },
          refererForSegments: cdnRef,
          embedUrl: finalUrl,
        };
      }
      if (detectedKind === 'direct') {
        return {
          source: 'embed',
          kind: 'direct',
          title: null,
          directUrl: finalUrl,
          subtitles: [],
          headers: { 'user-agent': UA, referer: cdnRef, ...outCookie },
          refererForSegments: cdnRef,
          embedUrl: finalUrl,
        };
      }
      continue;
    }

    const html = await res.text();
    if (!res.ok && !html) continue;

    if (/^\s*#EXTM3U\b/.test(html)) {
      return {
        source: 'embed',
        kind: 'hls',
        title: null,
        masterUrl: finalUrl,
        subtitles: [],
        headers: { 'user-agent': UA, referer: cdnRef, ...outCookie },
        refererForSegments: cdnRef,
        embedUrl: finalUrl,
      };
    }

    // 0) Decode obfuscated VOE JSON payloads on any rotated mirror domain before generic scraping
    const voeDecoded = extractVoeFromHtml(html, finalUrl);
    if (voeDecoded) return voeDecoded;

    // 1) هل يوجد بث مباشر داخل الصفحة؟
    const media = extractMediaUrls(html, finalUrl);
    if (media.length) {
      const picked = media[0];
      const subtitles = extractSubtitleUrls(html, finalUrl);
      const titleMatch =
        html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i) ||
        html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      const title = titleMatch ? titleMatch[1].replace(/\s+/g, ' ').trim() : null;
      const ref = new URL(finalUrl).origin + '/';
      if (picked.type === 'mp4' && !/\.m3u8/i.test(picked.url)) {
        return {
          source: 'embed',
          kind: 'direct',
          title,
          directUrl: picked.url,
          subtitles,
          headers: { 'user-agent': UA, referer: ref, ...outCookie },
          refererForSegments: ref,
          embedUrl: finalUrl,
        };
      }
      return {
        source: 'embed',
        kind: 'hls',
        title,
        masterUrl: picked.url,
        subtitles,
        headers: { 'user-agent': UA, referer: ref, ...outCookie },
        refererForSegments: ref,
        embedUrl: finalUrl,
      };
    }

    if (depth >= 2) continue;

    // 2) تابع تحويلات JavaScript
    let foundNextHop = false;
    const jsRedirects = [
      ...html.matchAll(/(?:window\.)?location(?:\.href)?\s*=\s*['"]([^'"]+)['"]/gi),
      ...html.matchAll(/location\.replace\(\s*['"]([^'"]+)['"]\s*\)/gi),
      ...html.matchAll(/var\s+MIRROR\s*=\s*['"]([^'"]+)['"]/gi),
    ];
    for (const m of jsRedirects) {
      try {
        const next = new URL(m[1], finalUrl).href;
        if (!visited.has(next)) {
          queue.unshift({ url: next, depth, referer: finalUrl, visitKey: next }); // أولوية للتحويل
          foundNextHop = true;
        }
      } catch {}
    }
    const meta = html.match(/<meta[^>]+http-equiv=["']refresh["'][^>]+content=["'][^"']*url=([^"';]+)/i);
    if (meta) {
      try {
        const next = new URL(meta[1].trim(), finalUrl).href;
        queue.unshift({ url: next, depth, referer: finalUrl, visitKey: next });
        foundNextHop = true;
      } catch {}
    }

    // 3) iframes
    const iframeRe = /<iframe[^>]+src=["']([^"']+)["']/gi;
    for (const m of html.matchAll(iframeRe)) {
      try {
        const src = new URL(m[1].replace(/&amp;/g, '&'), finalUrl).href;
        if (!visited.has(src) && !isNonVideoServerUrl(src)) {
          queue.push({ url: src, depth: depth + 1, referer: finalUrl, visitKey: src });
          foundNextHop = true;
        }
      } catch {}
    }

    // Retry once with self-referer if parent referer yielded no media/hops
    if (depth === 0 && !foundNextHop && parentReferer && itemReferer !== finalUrl && !visited.has(`self:${embedUrl}`)) {
      queue.push({ url: embedUrl, depth: 1, referer: embedUrl, visitKey: `self:${embedUrl}` });
    }
  }

  throw new Error('تعذّر العثور على رابط بث (m3u8/mp4) داخل هذا المشغل');
}

/* ------------------------- تجهيز المصدر من مرشّح ------------------------- */

export async function resolveCandidate(pageInfo, candidate, signal = null) {
  if (!candidate) throw new Error('السيرفر غير موجود');
  if (candidate.kind === 'ddeps') {
    throw new Error('هذا السيرفر يحتوي على قائمة حلقات متعددة — استخدم تفكيك الحلقات التلقائي أو وضع المسلسل');
  }
  const parentRef = pageInfo?.watchUrl || pageInfo?.pageUrl || '';
  if (candidate.kind === 'vidara') return resolveVidara(candidate.url, signal);
  if (candidate.kind === 'hd') return resolveHd(pageInfo.pageUrl, pageInfo.ddHls, signal);
  if (candidate.kind === 'voe') return resolveVoe(candidate.url, signal);
  if (candidate.kind === 'gdrive') return resolveGoogleDrive(candidate.url, signal);
  if (candidate.kind === 'rumble') return resolveRumble(candidate.url, signal);
  if (candidate.kind === 'mixdrop') return resolveMixdrop(candidate.url, signal, parentRef);
  if (candidate.kind === 'dood') return resolveDood(candidate.url, signal);
  if (candidate.kind === 'hls') {
    return {
      source: 'embed',
      kind: 'hls',
      title: null,
      masterUrl: candidate.url,
      subtitles: [],
      headers: { 'user-agent': UA, referer: parentRef || candidate.url },
      refererForSegments: parentRef || candidate.url,
      embedUrl: candidate.url,
    };
  }
  if (candidate.kind === 'direct') {
    return {
      source: 'embed',
      kind: 'direct',
      title: null,
      directUrl: candidate.url,
      subtitles: [],
      headers: { 'user-agent': UA, referer: parentRef || candidate.url },
      refererForSegments: parentRef || candidate.url,
      embedUrl: candidate.url,
    };
  }
  return resolveGenericEmbed(candidate.url, signal, parentRef);
}

/* --------------------------------- HLS --------------------------------- */

export function parseAttrList(str) {
  const attrs = {};
  const re = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/g;
  let m;
  while ((m = re.exec(str))) {
    let v = m[2].trim();
    if (v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1);
    attrs[m[1]] = v;
  }
  return attrs;
}

export function parseResolution(res) {
  const m = /^(\d+)x(\d+)$/.exec(res || '');
  return m ? { w: +m[1], h: +m[2], area: +m[1] * +m[2] } : { w: 0, h: 0, area: 0 };
}

export function pickVariant(variants, qualityPref = 'best') {
  if (!Array.isArray(variants) || !variants.length) return null;
  const q = String(qualityPref || 'best').trim().toLowerCase();
  if (!q || q === 'best' || q === 'auto' || q === 'max') return variants[0];
  if (q === 'lowest' || q === 'worst' || q === 'min') return variants[variants.length - 1];

  // اختيار بالفهرس (مثل "0", "1", "2")
  if (/^\d+$/.test(q)) {
    const num = parseInt(q, 10);
    if (num < 100 && num >= 0 && num < variants.length) return variants[num];
  }

  // اختيار بدقة محددة مثل "1920x1080"
  const resExact = variants.find((v) => v.resolution && v.resolution.toLowerCase() === q);
  if (resExact) return resExact;

  // اختيار بالارتفاع مثل "1080p" أو "720p" أو "480"
  const hMatch = /^(\d{3,4})p?$/.exec(q);
  if (hMatch) {
    const targetH = parseInt(hMatch[1], 10);
    const exact = variants.filter((v) => v.h === targetH);
    if (exact.length) {
      exact.sort((a, b) => b.bandwidth - a.bandwidth);
      return exact[0];
    }
    const lowerOrEq = variants.filter((v) => v.h > 0 && v.h <= targetH);
    if (lowerOrEq.length) {
      lowerOrEq.sort((a, b) => b.h - a.h || b.bandwidth - a.bandwidth);
      return lowerOrEq[0];
    }
    return variants[variants.length - 1];
  }

  return variants[0];
}

export async function getVariant(source, signal = null, qualityPref = 'best') {
  if (source.kind === 'direct') return { variants: [], chosen: null, mediaUrl: source.directUrl, masterText: '', hlsSubtitles: [] };
  const baseHeaders = source.headers || { 'user-agent': UA };
  const text = await fetchText(source.masterUrl, { headers: baseHeaders }, 3, signal);

  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const variants = [];
  const hlsSubtitles = [];
  const seenSubUrls = new Set();

  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith('#EXT-X-MEDIA:')) {
      const attrs = parseAttrList(lines[i].slice('#EXT-X-MEDIA:'.length));
      if (String(attrs.TYPE || '').toUpperCase() === 'SUBTITLES' && attrs.URI) {
        try {
          const subUrlObj = new URL(attrs.URI, source.masterUrl);
          if (!attrs.URI.includes('?') && new URL(source.masterUrl).search) {
            subUrlObj.search = new URL(source.masterUrl).search;
          }
          const subUrl = subUrlObj.href;
          if (!seenSubUrls.has(subUrl)) {
            seenSubUrls.add(subUrl);
            hlsSubtitles.push({
              url: subUrl,
              lang: normalizeSubLang(attrs.LANGUAGE || attrs.NAME || '', subUrl),
              label: attrs.NAME || attrs.LANGUAGE || '',
              isHlsPlaylist: /\.m3u8(\?|$|#)/i.test(subUrl),
            });
          }
        } catch {}
      }
      continue;
    }
    if (!lines[i].startsWith('#EXT-X-STREAM-INF:')) continue;
    const attrs = parseAttrList(lines[i].slice('#EXT-X-STREAM-INF:'.length));
    let j = i + 1;
    while (j < lines.length && lines[j].startsWith('#')) j++;
    if (j >= lines.length) continue;
    const uri = lines[j];
    const url = new URL(uri, source.masterUrl);
    if (!uri.includes('?') && new URL(source.masterUrl).search) url.search = new URL(source.masterUrl).search;
    const res = parseResolution(attrs.RESOLUTION);
    const bandwidth = Number(attrs.BANDWIDTH) || 0;
    variants.push({
      url: url.href,
      bandwidth,
      avgBandwidth: Number(attrs['AVERAGE-BANDWIDTH']) || 0,
      resolution: attrs.RESOLUTION || '',
      codecs: attrs.CODECS || '',
      ...res,
      height: res.h,
      label:
        (res.h ? `${res.h}p (${res.w}x${res.h})` : attrs.RESOLUTION || 'افتراضي') +
        (bandwidth ? ` — ${Math.round(bandwidth / 1000)} kbps` : ''),
    });
  }

  if (!variants.length) {
    return { masterText: text, variants: [], chosen: null, mediaUrl: source.masterUrl, hlsSubtitles };
  }

  variants.sort((a, b) => b.area - a.area || b.bandwidth - a.bandwidth);
  variants.forEach((v, idx) => {
    v.index = idx;
  });
  const chosen = pickVariant(variants, qualityPref) || variants[0];
  return { masterText: text, variants, chosen, mediaUrl: chosen.url, hlsSubtitles };
}

export function parseMediaPlaylist(text, mediaUrl) {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const segments = [];
  let duration = 0;
  let pendingDur = 0;
  let pendingRange = null;
  let initSegment = null;
  let mediaSequence = 0;
  let activeKey = null;
  let hasAes128 = false;
  let unsupportedEncryption = null;
  const base = new URL(mediaUrl);

  for (const line of lines) {
    if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
      mediaSequence = parseInt(line.slice('#EXT-X-MEDIA-SEQUENCE:'.length), 10) || 0;
    } else if (line.startsWith('#EXTINF:')) {
      pendingDur = parseFloat(line.slice('#EXTINF:'.length)) || 0;
    } else if (line.startsWith('#EXT-X-BYTERANGE:')) {
      pendingRange = line.slice('#EXT-X-BYTERANGE:'.length);
    } else if (line.startsWith('#EXT-X-KEY:')) {
      const attrs = parseAttrList(line.slice('#EXT-X-KEY:'.length));
      const method = String(attrs.METHOD || '').toUpperCase();
      if (method === 'NONE' || !method) {
        activeKey = null;
      } else if (method === 'AES-128' && attrs.URI) {
        activeKey = {
          method: 'AES-128',
          uri: new URL(attrs.URI, base).href,
          iv: attrs.IV || null,
        };
        hasAes128 = true;
      } else {
        unsupportedEncryption = method || 'UNKNOWN';
      }
    } else if (line.startsWith('#EXT-X-MAP:')) {
      const attrs = parseAttrList(line.slice('#EXT-X-MAP:'.length));
      if (attrs.URI) initSegment = new URL(attrs.URI, base).href;
    } else if (!line.startsWith('#')) {
      const url = new URL(line, base).href;
      segments.push({
        index: segments.length,
        seq: mediaSequence + segments.length,
        url,
        duration: pendingDur,
        range: pendingRange,
        key: activeKey ? { ...activeKey } : null,
      });
      duration += pendingDur;
      pendingDur = 0;
      pendingRange = null;
    }
  }
  return {
    segments,
    duration,
    initSegment,
    encrypted: !!unsupportedEncryption,
    unsupportedEncryption,
    hasAes128,
  };
}

/** معلومات كاملة عن البث بدون تنزيل */
export async function getStreamInfo(source, signal = null, qualityPref = 'best') {
  const variantInfo = await getVariant(source, signal, qualityPref);
  if (source.kind === 'direct') {
    return {
      source: source.source,
      kind: 'direct',
      title: source.title || null,
      variants: [],
      chosen: null,
      media: { segments: [], duration: 0, initSegment: null, directUrl: source.directUrl },
      subtitles: source.subtitles || [],
    };
  }
  const mediaText = variantInfo.chosen
    ? await fetchText(variantInfo.mediaUrl, { headers: source.headers || { 'user-agent': UA } }, 3, signal)
    : variantInfo.masterText;
  const media = parseMediaPlaylist(mediaText, variantInfo.mediaUrl);
  if (media.unsupportedEncryption) throw new Error(`البث مشفّر (${media.unsupportedEncryption}) وغير مدعوم`);
  if (!media.segments.length) throw new Error('البلاي‌ليست لا يحتوي على أجزاء');

  // إضافة تقدير الحجم لكل جودة اعتماداً على المدة والـ bitrate
  const enrichedVariants = (variantInfo.variants || []).map((v) => ({
    ...v,
    estSizeBytes: media.duration > 0 && v.bandwidth > 0 ? Math.round((v.bandwidth * media.duration) / 8) : 0,
  }));
  const chosen = variantInfo.chosen
    ? enrichedVariants.find((v) => v.index === variantInfo.chosen.index) || variantInfo.chosen
    : null;

  const mergedSubtitles = [];
  const seenSubUrls = new Set();
  for (const raw of [...(source.subtitles || []), ...(variantInfo.hlsSubtitles || [])]) {
    if (!raw || !raw.url) continue;
    const u = String(raw.url).trim();
    if (!u || seenSubUrls.has(u)) continue;
    seenSubUrls.add(u);
    mergedSubtitles.push({
      ...raw,
      url: u,
      lang: normalizeSubLang(raw.lang || raw.label || '', u),
      isHlsPlaylist: Boolean(raw.isHlsPlaylist || /\.m3u8(\?|$|#)/i.test(u)),
    });
  }

  return {
    source: source.source,
    kind: 'hls',
    title: source.title || null,
    mediaUrl: variantInfo.mediaUrl,
    variants: enrichedVariants,
    chosen,
    media,
    subtitles: mergedSubtitles,
  };
}

/* --------------------- الترجمة: اختيار، جلب HLS، وترجمة تلقائية --------------------- */

export function filterAndSelectSubtitles(rawSubs = [], subLangs = 'ar,en') {
  const pref = String(subLangs || 'ar,en').trim().toLowerCase();
  const normalized = [];
  const seenUrl = new Set();

  for (const s of Array.isArray(rawSubs) ? rawSubs : []) {
    if (!s || !s.url) continue;
    const url = String(s.url).trim();
    if (!/^https?:\/\//i.test(url) || seenUrl.has(url)) continue;
    seenUrl.add(url);
    normalized.push({
      ...s,
      url,
      lang: normalizeSubLang(s.lang || s.label || '', url),
      isHlsPlaylist: Boolean(s.isHlsPlaylist || /\.m3u8(\?|$|#)/i.test(url)),
    });
  }

  // إزالة التكرار لكل لغة مع تفضيل روابط VTT/SRT المباشرة على قوائم m3u8
  const byLang = new Map();
  for (const s of normalized) {
    const existing = byLang.get(s.lang);
    if (!existing) {
      byLang.set(s.lang, s);
    } else if (existing.isHlsPlaylist && !s.isHlsPlaylist) {
      byLang.set(s.lang, s);
    }
  }
  const deduped = [...byLang.values()];

  let selected;
  if (pref === 'all') {
    selected = deduped;
  } else {
    const wanted = new Set(
      pref.split(/[,\s+]+/).map((x) => normalizeSubLang(x)).filter(Boolean),
    );
    if (!wanted.size) {
      wanted.add('ar');
      wanted.add('en');
    }
    selected = deduped.filter((s) => wanted.has(s.lang));
    // إن لم يوجد تطابق صريح للغة لكن يوجد ملف غير موسوم (und) لا نهمله
    if (!selected.length) {
      const und = deduped.find((s) => s.lang === 'und');
      if (und) selected = [und];
    }
  }

  const rank = (l) => (l === 'ar' ? 0 : l === 'en' ? 1 : l === 'und' ? 3 : 2);
  selected.sort((a, b) => rank(a.lang) - rank(b.lang) || a.lang.localeCompare(b.lang));
  return selected;
}

export async function fetchSubtitleContent(sub, headers = {}, signal = null) {
  const url = typeof sub === 'string' ? sub : sub.url;
  const isPlaylist = Boolean((sub && sub.isHlsPlaylist) || /\.m3u8(\?|$|#)/i.test(url));
  if (!isPlaylist) {
    return fetchText(url, { headers }, 3, signal);
  }
  const playlistText = await fetchText(url, { headers }, 3, signal);
  const lines = playlistText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const segUrls = [];
  for (const line of lines) {
    if (line.startsWith('#')) continue;
    try {
      segUrls.push(new URL(line, url).href);
    } catch {}
  }
  if (!segUrls.length) return playlistText;

  const chunks = [];
  for (let i = 0; i < segUrls.length; i++) {
    let segText = await fetchText(segUrls[i], { headers }, 3, signal);
    segText = segText.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
    if (i > 0) segText = segText.replace(/^WEBVTT[^\n]*\n*/i, '').trim();
    if (segText) chunks.push(segText);
  }
  const joined = chunks.join('\n\n').trim();
  return /^\s*WEBVTT\b/i.test(joined) ? joined + '\n' : `WEBVTT\n\n${joined}\n`;
}

async function translateChunkText(text, from, to, signal = null) {
  const input = String(text || '').trim();
  if (!input || from === to) return input;
  try {
    const gtxUrl =
      `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${from}&tl=${to}&dt=t&q=` +
      encodeURIComponent(input);
    const res = await fetch(gtxUrl, {
      headers: { 'user-agent': UA },
      signal: withTimeout(signal, 10000),
    });
    if (res.ok) {
      const json = await res.json();
      if (Array.isArray(json) && Array.isArray(json[0])) {
        const out = json[0].map((seg) => (Array.isArray(seg) ? String(seg[0] || '') : '')).join('').trim();
        if (out) return out;
      }
    }
  } catch (e) {
    if (signal && signal.aborted) throw new Error('تم الإلغاء');
  }
  try {
    const mmUrl =
      `https://api.mymemory.translated.net/get?q=` +
      encodeURIComponent(input.slice(0, 500)) +
      `&langpair=${from}|${to}`;
    const res = await fetch(mmUrl, {
      signal: withTimeout(signal, 10000),
    });
    if (res.ok) {
      const json = await res.json();
      const out = String(json?.responseData?.translatedText || '').trim();
      if (out && !out.toUpperCase().includes('MYMEMORY WARNING')) return out;
    }
  } catch (e) {
    if (signal && signal.aborted) throw new Error('تم الإلغاء');
  }
  return input;
}

export async function translateSubtitleBody(text, from, to, signal = null) {
  const src = String(text || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  if (!src || from === to) return src;
  const isVtt = /^\s*WEBVTT\b/i.test(src);
  const body = isVtt ? src.replace(/^WEBVTT[^\n]*\n*/i, '') : src;
  const blocks = body.split(/\n{2,}/);
  const cues = [];

  for (const block of blocks) {
    const lines = block.split('\n').map((l) => l.trimEnd()).filter((l) => l.trim().length > 0);
    if (!lines.length) continue;
    if (/^(NOTE|STYLE|REGION)(\s|$)/i.test(lines[0])) continue;
    const timingIdx = lines.findIndex((l) => l.includes('-->'));
    if (timingIdx === -1) continue;
    const timing = lines[timingIdx];
    const cueText = lines.slice(timingIdx + 1).join('\n').trim();
    if (!cueText) continue;
    cues.push({ timing, text: cueText });
  }
  if (!cues.length) return src;

  const CHUNK_LIMIT = 2600;
  const batches = [];
  let cur = [];
  let curLen = 0;
  for (let i = 0; i < cues.length; i++) {
    const len = cues[i].text.length + 18;
    if (cur.length && curLen + len > CHUNK_LIMIT) {
      batches.push(cur);
      cur = [];
      curLen = 0;
    }
    cur.push({ idx: i, text: cues[i].text });
    curLen += len;
  }
  if (cur.length) batches.push(cur);

  const map = new Map();
  let bIdx = 0;
  async function worker() {
    while (bIdx < batches.length) {
      const batch = batches[bIdx++];
      const payload = batch.map((it) => `@@CUE_${it.idx}@@\n${it.text}`).join('\n');
      const translated = await translateChunkText(payload, from, to, signal);
      const parts = translated.split(/@@\s*CUE[_\s]*(\d+)\s*@@/i);
      for (let p = 1; p < parts.length; p += 2) {
        const idx = Number(parts[p]);
        const val = (parts[p + 1] || '').trim();
        if (Number.isInteger(idx) && val) map.set(idx, val);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, batches.length) }, () => worker()));

  const finalBlocks = cues.map((c, i) => {
    const t = map.get(i) || c.text;
    return isVtt ? `${c.timing}\n${t}` : `${i + 1}\n${c.timing}\n${t}`;
  });
  return isVtt ? `WEBVTT\n\n${finalBlocks.join('\n\n')}\n` : `${finalBlocks.join('\n\n')}\n`;
}

function getSubTrackMeta(lang) {
  const n = normalizeSubLang(lang);
  if (n === 'ar') return { code: 'ara', title: 'Arabic' };
  if (n === 'en') return { code: 'eng', title: 'English' };
  return { code: 'und', title: n && n !== 'und' ? n.toUpperCase() : 'Subtitle' };
}

function extractRemoteSubtitleUrls(rawSubs = []) {
  const out = { ar: '', en: '' };
  for (const s of Array.isArray(rawSubs) ? rawSubs : []) {
    if (!s || !s.url) continue;
    const url = String(s.url).trim();
    if (!/^https?:\/\//i.test(url) || /\.m3u8(\?|$|#)/i.test(url)) continue;
    const n = normalizeSubLang(s.lang || s.label || '', url);
    if (n === 'ar' && !out.ar) out.ar = url;
    else if (n === 'en' && !out.en) out.en = url;
  }
  return out;
}

async function downloadAndPrepareSubtitles({
  rawSubs = [],
  customSubPath = '',
  folder,
  safeName,
  subLangs = 'ar,en',
  autoTranslateSubs = true,
  cleanSubs = false,
  subOffsetMs = 0,
  referer = '',
  effectiveSubMode = 'soft',
  ffmpeg = null,
  signal = null,
  log = () => {},
}) {
  const subFiles = [];
  if (effectiveSubMode === 'none') {
    return { subFiles, srtFiles: [], subtitleUrls: extractRemoteSubtitleUrls(rawSubs) };
  }

  if (customSubPath && fs.existsSync(customSubPath)) {
    const ext = /\.vtt$/i.test(customSubPath) ? 'vtt' : 'srt';
    const dest = path.join(folder, `${safeName}.custom.${ext}`);
    let body = await fsp.readFile(customSubPath, 'utf8');
    if (subOffsetMs) body = shiftSubtitleTimestamps(body, subOffsetMs);
    const hasArChars = /[\u0600-\u06ff]/.test(body);
    if (cleanSubs) body = cleanArabicSubtitle(body, { fixRtl: hasArChars, removeAds: true });
    await fsp.writeFile(dest, body, 'utf8');
    subFiles.push({ path: dest, lang: hasArChars ? 'ar' : 'en', ext, body });
    log(`تم إرفاق الترجمة المخصّصة: ${path.basename(dest)}`);
  }

  const selected = filterAndSelectSubtitles(rawSubs, subLangs);
  const headers = referer ? { 'user-agent': UA, referer } : { 'user-agent': UA };

  if (selected.length) {
    for (const sub of selected) {
      try {
        const ext = /\.srt(\?|$)/i.test(sub.url) ? 'srt' : 'vtt';
        const normLang = sanitizeName(normalizeSubLang(sub.lang, sub.url) || 'und').replace(/\s+/g, '_');
        const dest = path.join(folder, `${safeName}.${normLang}.${ext}`);
        let body = await fetchSubtitleContent(sub, headers, signal);
        if (!body.trim()) throw new Error('ملف فارغ');
        if (subOffsetMs) body = shiftSubtitleTimestamps(body, subOffsetMs);
        // لا نضع علامات RTL أبداً داخل ملفات الترجمة الإنجليزية
        if (cleanSubs) body = cleanArabicSubtitle(body, { fixRtl: normLang === 'ar', removeAds: true });
        await fsp.writeFile(dest, body, 'utf8');
        subFiles.push({ path: dest, lang: normLang, ext, body });
        log(`الترجمة (${normLang}): ${path.basename(dest)} (${fmtBytes(Buffer.byteLength(body))})${cleanSubs ? ' [مُنظّفة]' : ''}${subOffsetMs ? ` [توقيت ${subOffsetMs > 0 ? '+' : ''}${subOffsetMs}ms]` : ''}`);
      } catch (e) {
        if (signal && signal.aborted) throw e;
        log(`⚠ تعذّر تنزيل الترجمة (${sub.lang}): ${e.message}`);
      }
    }
  } else if (effectiveSubMode === 'hard' && !subFiles.length) {
    log('⚠ وضع حرق الترجمة (Hard Sub) مفعّل لكن لا يوجد ملف ترجمة في هذا السيرفر.');
  }

  // توليد اللغة الناقصة تلقائياً (عربي ⇄ إنجليزي) عند طلب اللغتين
  const prefLower = String(subLangs || 'ar,en').trim().toLowerCase();
  const wantsBoth = prefLower === 'all' || (/\bar\b/.test(prefLower) && /\ben\b/.test(prefLower));
  if (autoTranslateSubs !== false && wantsBoth && subFiles.length) {
    const hasAr = subFiles.some((sf) => sf.lang === 'ar');
    const hasEn = subFiles.some((sf) => sf.lang === 'en');
    try {
      if (hasAr && !hasEn) {
        const src = subFiles.find((sf) => sf.lang === 'ar');
        const trBody = await translateSubtitleBody(src.body, 'ar', 'en', signal);
        if (trBody && trBody.trim()) {
          const dest = path.join(folder, `${safeName}.en.${src.ext}`);
          await fsp.writeFile(dest, trBody, 'utf8');
          subFiles.push({ path: dest, lang: 'en', ext: src.ext, body: trBody, autoTranslated: true });
          log(`🌐 تم توليد الترجمة الإنجليزية تلقائياً: ${path.basename(dest)}`);
        }
      } else if (hasEn && !hasAr) {
        const src = subFiles.find((sf) => sf.lang === 'en');
        let trBody = await translateSubtitleBody(src.body, 'en', 'ar', signal);
        if (trBody && trBody.trim()) {
          if (cleanSubs) trBody = cleanArabicSubtitle(trBody, { fixRtl: true, removeAds: true });
          const dest = path.join(folder, `${safeName}.ar.${src.ext}`);
          await fsp.writeFile(dest, trBody, 'utf8');
          subFiles.push({ path: dest, lang: 'ar', ext: src.ext, body: trBody, autoTranslated: true });
          log(`🌐 تم توليد الترجمة العربية تلقائياً: ${path.basename(dest)}`);
        }
      } else if (!hasAr && !hasEn) {
        const src = subFiles[0];
        const isArSrc = /[\u0600-\u06ff]/.test(src.body || '');
        const from = isArSrc ? 'ar' : 'en';
        const to = isArSrc ? 'en' : 'ar';
        let trBody = await translateSubtitleBody(src.body, from, to, signal);
        if (trBody && trBody.trim()) {
          if (to === 'ar' && cleanSubs) trBody = cleanArabicSubtitle(trBody, { fixRtl: true, removeAds: true });
          const dest = path.join(folder, `${safeName}.${to}.${src.ext}`);
          await fsp.writeFile(dest, trBody, 'utf8');
          subFiles.push({ path: dest, lang: to, ext: src.ext, body: trBody, autoTranslated: true });
          log(`🌐 تم توليد الترجمة (${to}) تلقائياً: ${path.basename(dest)}`);
        }
      }
    } catch (e) {
      if (signal && signal.aborted) throw e;
      log(`⚠ تعذّرت الترجمة التلقائية للغة المكملة: ${e.message}`);
    }
  }

  // ترتيب المسارات: العربية أولاً ثم الإنجليزية ثم الباقي
  const rank = (l) => (l === 'ar' ? 0 : l === 'en' ? 1 : l === 'und' ? 3 : 2);
  subFiles.sort((a, b) => rank(a.lang) - rank(b.lang));

  // تحويل كل ملفات VTT إلى SRT عند الحاجة
  const srtFiles = [];
  for (const sf of [...subFiles]) {
    if (sf.ext === 'srt') {
      srtFiles.push(sf);
      continue;
    }
    const srtPath = sf.path.replace(/\.vtt$/i, '.srt');
    let created = false;
    if (ffmpeg) {
      try {
        await runCmd(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-i', sf.path, srtPath], { signal });
        created = true;
      } catch (e) {
        if (signal && signal.aborted) throw e;
      }
    }
    if (!created) {
      try {
        const vttText = await fsp.readFile(sf.path, 'utf8');
        const srtText = vttToSrt(vttText);
        if (srtText.trim()) {
          await fsp.writeFile(srtPath, srtText, 'utf8');
          created = true;
        }
      } catch {}
    }
    if (created) {
      const entry = { path: srtPath, lang: sf.lang, ext: 'srt', autoTranslated: sf.autoTranslated };
      srtFiles.push(entry);
      subFiles.push(entry);
    }
  }

  return { subFiles, srtFiles, subtitleUrls: extractRemoteSubtitleUrls(rawSubs) };
}

/* ------------------------------- التنزيل ------------------------------- */

function decryptAes128(buf, keyBuf, seg) {
  let iv;
  if (seg.key && seg.key.iv) {
    const hex = String(seg.key.iv).replace(/^0x/i, '').padStart(32, '0').slice(-32);
    iv = Buffer.from(hex, 'hex');
  } else {
    iv = Buffer.alloc(16, 0);
    iv.writeBigUInt64BE(BigInt(seg.seq !== undefined ? seg.seq : seg.index), 8);
  }
  const decipher = createDecipheriv('aes-128-cbc', keyBuf, iv);
  return Buffer.concat([decipher.update(buf), decipher.final()]);
}

function isValidMediaChunk(buf) {
  if (buf.length < 188) return true;
  if (buf[0] === 0x47) return true; // MPEG-TS sync byte
  const box = buf.subarray(4, 8).toString('ascii');
  if (box === 'ftyp' || box === 'moof' || box === 'styp' || box === 'sidx' || box === 'emsg') return true;
  return false;
}

async function fetchAesKey(uri, headers, signal, keyCache) {
  if (keyCache.has(uri)) return keyCache.get(uri);
  const promise = (async () => {
    let lastErr;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const res = await fetch(uri, { headers, signal: withTimeout(signal, 30000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const keyBuf = Buffer.from(await res.arrayBuffer());
        if (keyBuf.length !== 16) throw new Error(`حجم مفتاح AES غير صالح: ${keyBuf.length} بايت`);
        return keyBuf;
      } catch (e) {
        lastErr = e;
        if (signal && signal.aborted) throw new Error('تم الإلغاء');
        if (attempt < 3) await sleep(800 * attempt);
      }
    }
    keyCache.delete(uri);
    throw new Error(`تعذّر جلب مفتاح فك التشفير: ${lastErr && lastErr.message}`);
  })();
  keyCache.set(uri, promise);
  return promise;
}

export function parseTimeToSec(str) {
  const raw = String(str ?? '').trim();
  if (!raw) return null;
  if (/^\d+(?:\.\d+)?$/.test(raw)) return Math.max(0, Number(raw));
  const parts = raw.split(':').map((p) => Number(p));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return null;
}

export function renderNameTemplate(template, ctx = {}) {
  const tpl = String(template || '').trim();
  if (!tpl) return sanitizeName(ctx.title || 'video');
  const today = new Date().toISOString().slice(0, 10);
  const map = {
    title: sanitizeName(ctx.title || 'video'),
    quality: sanitizeName(ctx.quality || 'best').replace(/\s+/g, ''),
    source: sanitizeName(ctx.source || 'dd'),
    date: today,
    ep: ctx.ep !== undefined && ctx.ep !== null ? String(ctx.ep).padStart(2, '0') : '',
  };
  const replaced = tpl.replace(/\{(title|quality|source|date|ep)\}/gi, (_, k) => map[k.toLowerCase()] ?? '');
  const parts = replaced
    .split(/[\\/]+/)
    .map((seg) => sanitizeName(seg))
    .filter((seg) => seg && seg !== '.' && seg !== '..');
  return parts.length ? parts.join(path.sep) : sanitizeName(ctx.title || 'video');
}

function createThrottle(maxSpeedKBps) {
  const limitBps = Number(maxSpeedKBps) > 0 ? Number(maxSpeedKBps) * 1024 : 0;
  let windowStart = Date.now();
  let windowBytes = 0;
  return async (bytes, signal) => {
    if (!limitBps || bytes <= 0) return;
    windowBytes += bytes;
    const elapsedMs = Date.now() - windowStart;
    const expectedMs = (windowBytes / limitBps) * 1000;
    if (expectedMs > elapsedMs) {
      const waitMs = Math.min(2000, expectedMs - elapsedMs);
      if (waitMs > 5) {
        if (signal && signal.aborted) throw new Error('تم الإلغاء');
        await sleep(waitMs);
      }
    }
    if (Date.now() - windowStart > 2000) {
      windowStart = Date.now();
      windowBytes = 0;
    }
  };
}

async function downloadSegment(seg, file, headers, signal, tries = 4, keyCache = null, timeoutMs = 45000) {
  let lastErr;
  for (let attempt = 1; attempt <= tries; attempt++) {
    if (signal && signal.aborted) throw new Error('تم الإلغاء');
    try {
      const opts = { headers, signal: withTimeout(signal, timeoutMs) };
      if (seg.range) {
        const [startStr, lenStr] = seg.range.split('@');
        const start = Number(startStr);
        const len = Number(lenStr);
        if (Number.isFinite(start) && Number.isFinite(len)) opts.headers = { ...headers, range: `bytes=${start}-${start + len - 1}` };
      }
      const res = await fetch(seg.url, opts);
      if (!res.ok) {
        const err = new Error(`HTTP ${res.status}`);
        err.status = res.status;
        throw err;
      }
      let buf = Buffer.from(await res.arrayBuffer());
      if (!buf.length) throw new Error('ملف فارغ');
      if (seg.key && seg.key.method === 'AES-128' && keyCache) {
        const keyBuf = await fetchAesKey(seg.key.uri, headers, signal, keyCache);
        buf = decryptAes128(buf, keyBuf, seg);
      }
      if (!isValidMediaChunk(buf)) {
        throw new Error('الجزء ليس MPEG-TS صالحاً');
      }
      await fsp.writeFile(file + '.tmp', buf);
      await fsp.rename(file + '.tmp', file);
      return buf.length;
    } catch (e) {
      lastErr = e;
      if (signal && signal.aborted) throw new Error('تم الإلغاء');
      if (e.status === 401 || e.status === 403 || e.status === 410) throw e;
      if (attempt < tries) await sleep(Math.min(4000, 400 * 2 ** (attempt - 1)));
    }
  }
  const finalErr = new Error(`فشل الجزء #${seg.index}: ${lastErr && lastErr.message}`);
  if (lastErr && lastErr.status) finalErr.status = lastErr.status;
  throw finalErr;
}

export async function downloadAll(
  segments,
  partsDir,
  headers,
  concurrency,
  {
    fresh = false,
    signal = null,
    onProgress = null,
    maxSpeedKBps = 0,
    onAuthExpired = null,
    getConcurrency = null,
    segmentTimeoutMs = 45000,
    segmentTries = 4,
    stallTimeoutMs = 120000,
    maxConsecutiveFails = 0,
  } = {},
) {
  await fsp.mkdir(partsDir, { recursive: true });
  const total = segments.length;
  const partPath = (i) => path.join(partsDir, `seg_${String(i).padStart(5, '0')}.ts`);

  const state = {
    done: 0,
    bytes: 0,
    resumedBytes: 0,
    sessionBytes: 0,
    speed: 0,
    estimatedTotalBytes: 0,
    eta: 0,
    startTime: Date.now(),
    totalBytes: 0,
  };
  const sizes = new Array(total).fill(0);
  const queue = [];
  const keyCache = new Map();
  const samples = []; // rolling 5s window for accurate real-time speed
  const throttle = createThrottle(maxSpeedKBps);
  let activeHeaders = { ...headers };
  let refreshPromise = null;
  let refreshCount = 0;

  const dlCtrl = new AbortController();
  let abortReasonErr = null;
  const onExternalAbort = () => {
    abortReasonErr = new Error('تم الإلغاء');
    dlCtrl.abort(abortReasonErr);
  };
  if (signal) {
    if (signal.aborted) throw new Error('تم الإلغاء');
    signal.addEventListener('abort', onExternalAbort, { once: true });
  }
  const effSignal = dlCtrl.signal;
  let lastProgressAt = Date.now();
  let lastHeartbeatAt = Date.now();
  let consecutiveFails = 0;

  for (let pos = 0; pos < segments.length; pos++) {
    const seg = segments[pos];
    const p = partPath(seg.index);
    let size = 0;
    if (!fresh) {
      try {
        const st = await fsp.stat(p);
        if (st.size > 0) size = st.size;
      } catch {}
    }
    if (size) {
      sizes[pos] = size;
      state.done++;
      state.bytes += size;
    } else {
      queue.push({ seg, pos });
    }
  }
  state.resumed = state.done;
  state.resumedBytes = state.bytes;

  const tryRefreshAuth = async () => {
    if (!onAuthExpired || refreshCount >= 3) return false;
    if (!refreshPromise) {
      refreshPromise = (async () => {
        try {
          refreshCount++;
          const updated = await onAuthExpired();
          if (updated && updated.headers) activeHeaders = { ...updated.headers };
          if (updated && Array.isArray(updated.segments)) {
            for (const entry of queue) {
              const match = updated.segments.find((s) => s.index === entry.seg.index);
              if (match) entry.seg.url = match.url;
              if (match && match.key) entry.seg.key = match.key;
            }
            keyCache.clear();
          }
          return true;
        } catch {
          return false;
        } finally {
          refreshPromise = null;
        }
      })();
    }
    return refreshPromise;
  };

  const tick = () => {
    const now = Date.now();
    samples.push({ t: now, bytes: state.sessionBytes });
    while (samples.length > 2 && now - samples[0].t > 5000) samples.shift();
    if (samples.length >= 2) {
      const dt = Math.max(0.05, (now - samples[0].t) / 1000);
      const db = Math.max(0, state.sessionBytes - samples[0].bytes);
      state.speed = db / dt;
    } else {
      const elapsed = Math.max(0.001, (now - state.startTime) / 1000);
      state.speed = state.sessionBytes / elapsed;
    }
    state.totalBytes = state.bytes;
    state.estimatedTotalBytes = state.done > 0 ? Math.round((state.bytes / state.done) * total) : 0;
    state.eta =
      state.speed > 0 && state.estimatedTotalBytes > state.bytes
        ? (state.estimatedTotalBytes - state.bytes) / state.speed
        : 0;
    lastHeartbeatAt = now;
    onProgress && onProgress(state, total, sizes);
  };
  tick();

  const watchdog = setInterval(() => {
    if (effSignal.aborted || state.done >= total) return;
    const now = Date.now();
    if (stallTimeoutMs > 0 && now - lastProgressAt >= stallTimeoutMs) {
      abortReasonErr = new Error(`توقف التنزيل (لا يوجد تقدم لمدة ${Math.round(stallTimeoutMs / 1000)} ثانية)`);
      dlCtrl.abort(abortReasonErr);
      return;
    }
    if (now - lastHeartbeatAt >= 10000) {
      tick();
    }
  }, 5000);
  if (watchdog.unref) watchdog.unref();

  let nextIdx = 0;
  async function worker(workerIdx) {
    while (true) {
      if (effSignal.aborted) throw abortReasonErr || new Error('تم الإلغاء');
      if (typeof getConcurrency === 'function') {
        const liveMax = Math.max(1, Math.min(32, Number(getConcurrency()) || 1));
        if (workerIdx >= liveMax) return;
      }
      const idx = nextIdx++;
      if (idx >= queue.length) return;
      const { seg, pos } = queue[idx];
      const p = partPath(seg.index);
      let size;
      try {
        size = await downloadSegment(seg, p, activeHeaders, effSignal, segmentTries, keyCache, segmentTimeoutMs);
      } catch (e) {
        if (effSignal.aborted) throw abortReasonErr || e;
        if ((e.status === 401 || e.status === 403 || e.status === 410) && (await tryRefreshAuth())) {
          size = await downloadSegment(seg, p, activeHeaders, effSignal, 2, keyCache, segmentTimeoutMs);
        } else {
          consecutiveFails++;
          if (maxConsecutiveFails > 0 && state.done === 0 && consecutiveFails >= maxConsecutiveFails) {
            abortReasonErr = e;
            dlCtrl.abort(e);
            throw e;
          }
          await sleep(2000);
          if (effSignal.aborted) throw abortReasonErr || e;
          size = await downloadSegment(seg, p, activeHeaders, effSignal, 2, keyCache, segmentTimeoutMs);
        }
      }
      consecutiveFails = 0;
      lastProgressAt = Date.now();
      await throttle(size, effSignal);
      sizes[pos] = size;
      state.done++;
      state.bytes += size;
      state.sessionBytes += size;
      tick();
    }
  }

  try {
    const workerCount = Math.max(1, Math.min(concurrency, queue.length || 1));
    const workers = Array.from({ length: workerCount }, (_, workerIdx) =>
      worker(workerIdx).catch((e) => {
        throw e;
      }),
    );
    await Promise.all(workers);
    return { sizes, partPath };
  } catch (e) {
    if (signal && signal.aborted) throw new Error('تم الإلغاء');
    throw abortReasonErr || e;
  } finally {
    clearInterval(watchdog);
    if (signal) signal.removeEventListener('abort', onExternalAbort);
  }
}

export async function concatenate(parts, finalFile) {
  await fsp.mkdir(path.dirname(finalFile), { recursive: true });
  const tmpOut = finalFile + '.tmp';
  const stream = fs.createWriteStream(tmpOut);
  async function* gen() {
    for (const p of parts) {
      const rs = fs.createReadStream(p);
      for await (const chunk of rs) yield chunk;
    }
  }
  await pipeline(Readable.from(gen()), stream);
  await fsp.rm(finalFile, { force: true });
  await fsp.rename(tmpOut, finalFile);
}

function buildMediaHeaders(source) {
  const h = { 'user-agent': UA, ...(source?.headers || {}) };
  if (!h.referer && !h.Referer && source?.refererForSegments) {
    h.referer = source.refererForSegments;
  }
  return h;
}

/** تنزيل ملف مباشر (MP4) مع دعم الاستكمال وتحديد السرعة وفصل مهلة الاتصال عن البث */
async function downloadDirectFile(url, destFile, headers, signal, onProgress, { maxSpeedKBps = 0 } = {}) {
  await fsp.mkdir(path.dirname(destFile), { recursive: true });
  const partFile = destFile + '.part';
  let startByte = 0;
  try {
    startByte = (await fsp.stat(partFile)).size;
  } catch {}

  const reqHeaders = { ...headers };
  if (startByte > 0) reqHeaders.range = `bytes=${startByte}-`;

  const ctrl = new AbortController();
  const onUserAbort = () => ctrl.abort(signal.reason || new Error('تم الإلغاء'));
  if (signal) {
    if (signal.aborted) throw new Error('تم الإلغاء');
    signal.addEventListener('abort', onUserAbort, { once: true });
  }
  let idleTimer = setTimeout(() => ctrl.abort(new Error('انتهت مهلة الاتصال بالخادم (35s)')), 35000);
  const resetIdle = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => ctrl.abort(new Error('توقف تدفق البيانات لمدة 60s')), 60000);
  };

  let res;
  try {
    res = await fetch(url, { headers: reqHeaders, signal: ctrl.signal, redirect: 'follow' });
  } catch (e) {
    clearTimeout(idleTimer);
    if (signal) signal.removeEventListener('abort', onUserAbort);
    throw e;
  }
  if (!res.ok && res.status !== 206) {
    clearTimeout(idleTimer);
    if (signal) signal.removeEventListener('abort', onUserAbort);
    const t = await res.text().catch(() => '');
    throw new Error(`فشل تنزيل الملف: HTTP ${res.status} ${t.slice(0, 120)}`);
  }
  const ct = String(res.headers.get('content-type') || '').toLowerCase();
  if (ct.includes('text/html')) {
    clearTimeout(idleTimer);
    if (signal) signal.removeEventListener('abort', onUserAbort);
    res.body?.cancel?.().catch(() => {});
    throw new Error('فشل تنزيل الملف: الخادم أرجع صفحة HTML بدلاً من فيديو');
  }
  let total = Number(res.headers.get('content-length') || 0);
  if (res.status === 206) {
    const cr = res.headers.get('content-range') || '';
    const m = /\/(\d+)$/.exec(cr);
    if (m) total = Number(m[1]);
    else total += startByte;
  }
  if (res.status !== 206 && startByte > 0) {
    startByte = 0;
  }
  const ws = fs.createWriteStream(partFile, { flags: startByte > 0 ? 'a' : 'w' });
  const throttle = createThrottle(maxSpeedKBps);
  let received = startByte;
  const t0 = Date.now();
  let lastTick = 0;
  try {
    resetIdle();
    for await (const chunk of res.body) {
      if (signal && signal.aborted) throw new Error('تم الإلغاء');
      resetIdle();
      received += chunk.length;
      if (!ws.write(chunk)) await new Promise((r) => ws.once('drain', r));
      await throttle(chunk.length, signal);
      const now = Date.now();
      if (onProgress && now - lastTick > 300) {
        lastTick = now;
        const sessionReceived = Math.max(0, received - startByte);
        onProgress({ received, total, speed: sessionReceived / Math.max(0.001, (now - t0) / 1000) });
      }
    }
  } finally {
    clearTimeout(idleTimer);
    if (signal) signal.removeEventListener('abort', onUserAbort);
    await new Promise((r) => ws.end(r));
  }
  if (onProgress) {
    const sessionReceived = Math.max(0, received - startByte);
    onProgress({ received, total, speed: sessionReceived / Math.max(0.001, (Date.now() - t0) / 1000) });
  }
  await fsp.rm(destFile, { force: true });
  await fsp.rename(partFile, destFile);
  return received;
}

/* -------------------------- ffmpeg / ffprobe / yt-dlp / GPU -------------------------- */

export function findFfmpeg() {
  const exe = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const candidates = [
    process.env.FFMPEG_PATH,
    path.join(SCRIPT_DIR, 'tools', exe),
    path.join(process.cwd(), 'tools', exe),
    'ffmpeg',
  ].filter(Boolean);
  for (const c of candidates) {
    try {
      const r = spawnSync(c, ['-version'], { stdio: 'ignore' });
      if (r.status === 0) return c;
    } catch {}
  }
  return null;
}

export function findFfprobe() {
  const exe = process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe';
  const candidates = [
    process.env.FFPROBE_PATH,
    path.join(SCRIPT_DIR, 'tools', exe),
    path.join(process.cwd(), 'tools', exe),
    'ffprobe',
  ].filter(Boolean);
  for (const c of candidates) {
    try {
      const r = spawnSync(c, ['-version'], { stdio: 'ignore' });
      if (r.status === 0) return c;
    } catch {}
  }
  return null;
}

export function findYtDlp() {
  const exe = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
  const candidates = [
    process.env.YTDLP_PATH,
    path.join(SCRIPT_DIR, 'tools', exe),
    path.join(process.cwd(), 'tools', exe),
    'yt-dlp',
  ].filter(Boolean);
  for (const c of candidates) {
    try {
      const r = spawnSync(c, ['--version'], { stdio: 'ignore' });
      if (r.status === 0) return c;
    } catch {}
  }
  return null;
}

let gpuCache = null;
export function detectGpuEncoder(ffmpegPath = findFfmpeg()) {
  if (gpuCache && gpuCache.ffmpegPath === ffmpegPath) return gpuCache.result;
  const result = { available: [], bestH264: 'libx264', bestHevc: 'libx265' };
  if (!ffmpegPath) return result;
  try {
    const encList = spawnSync(ffmpegPath, ['-hide_banner', '-encoders'], { encoding: 'utf8', timeout: 8000 });
    const text = (encList.stdout || '') + (encList.stderr || '');
    const candidates = [
      'h264_nvenc',
      'h264_qsv',
      'h264_amf',
      'hevc_nvenc',
      'hevc_qsv',
      'hevc_amf',
    ];
    for (const enc of candidates) {
      if (!text.includes(enc)) continue;
      // اختبار سريع 0.1s للتأكد أن العتاد والتعريف يعملان فعلاً
      const probe = spawnSync(
        ffmpegPath,
        ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=160x90:d=0.1', '-c:v', enc, '-f', 'null', '-'],
        { stdio: 'ignore', timeout: 5000 },
      );
      if (probe.status === 0) result.available.push(enc);
    }
    if (result.available.includes('h264_nvenc')) result.bestH264 = 'h264_nvenc';
    else if (result.available.includes('h264_qsv')) result.bestH264 = 'h264_qsv';
    else if (result.available.includes('h264_amf')) result.bestH264 = 'h264_amf';

    if (result.available.includes('hevc_nvenc')) result.bestHevc = 'hevc_nvenc';
    else if (result.available.includes('hevc_qsv')) result.bestHevc = 'hevc_qsv';
    else if (result.available.includes('hevc_amf')) result.bestHevc = 'hevc_amf';
  } catch {}
  gpuCache = { ffmpegPath, result };
  return result;
}

export async function getFreeDiskSpace(dirPath) {
  try {
    const target = fs.existsSync(dirPath) ? dirPath : path.dirname(path.resolve(dirPath));
    const st = await fsp.statfs(target);
    return {
      freeBytes: st.bavail * st.bsize,
      totalBytes: st.blocks * st.bsize,
    };
  } catch {
    return null;
  }
}

export async function verifyMediaFile(ffprobePath, filePath, expectedDuration = 0) {
  if (!ffprobePath) return { ok: true, checked: false };
  try {
    const r = await new Promise((resolve, reject) => {
      let settled = false;
      const child = spawn(ffprobePath, [
        '-v',
        'error',
        '-show_entries',
        'format=duration:stream=codec_type',
        '-of',
        'json',
        filePath,
      ]);
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try { child.kill('SIGKILL'); } catch {}
        reject(new Error('ffprobe timed out (30s)'));
      }, 30000);
      let out = '';
      let err = '';
      child.stdout.on('data', (c) => { out += c.toString('utf8'); });
      child.stderr.on('data', (c) => { err += c.toString('utf8'); });
      child.on('error', (e) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(e);
      });
      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (code === 0) resolve(out);
        else reject(new Error(err || `ffprobe exited ${code}`));
      });
    });
    const json = JSON.parse(r);
    const dur = Number((json.format && json.format.duration) || 0);
    const streams = Array.isArray(json.streams) ? json.streams : [];
    const hasVideo = streams.some((s) => s.codec_type === 'video');
    const hasAudio = streams.some((s) => s.codec_type === 'audio');
    let warning = null;
    if (expectedDuration > 15 && dur > 0 && dur < expectedDuration * 0.9) {
      warning = `مدة الملف (${fmtDuration(dur)}) أقصر من المتوقع (${fmtDuration(expectedDuration)})`;
    }
    return { ok: true, checked: true, duration: dur, hasVideo, hasAudio, warning };
  } catch (e) {
    return { ok: false, checked: true, warning: `فشل فحص الملف: ${e.message}` };
  }
}

export async function runYtDlpFallback({ url, outDir, title = null, quality = 'best', subMode = 'soft', subLangs = 'ar,en', signal = null, onLog = () => {} }) {
  const ytdlp = findYtDlp();
  if (!ytdlp) throw new Error('yt-dlp غير متوفر في tools/');
  const safe = sanitizeName(title || 'video');
  const folder = path.join(outDir, safe);
  await fsp.mkdir(folder, { recursive: true });
  const hMatch = /^(\d{3,4})p?$/i.exec(String(quality || ''));
  const fmtSel = hMatch
    ? `bestvideo[height<=${hMatch[1]}]+bestaudio/best[height<=${hMatch[1]}]/best`
    : quality === 'lowest'
      ? 'worst'
      : 'bestvideo+bestaudio/best';
  const args = ['-f', fmtSel, '--newline', '-o', path.join(folder, '%(title).100s.%(ext)s')];
  const ffmpeg = findFfmpeg();
  if (ffmpeg) args.push('--ffmpeg-location', path.dirname(ffmpeg), '--merge-output-format', 'mp4');
  if (subMode && subMode !== 'none') {
    const pref = String(subLangs || 'ar,en').trim().toLowerCase();
    const ytLangs = pref === 'all'
      ? 'all'
      : pref === 'ar'
        ? 'ar.*,ar'
        : pref === 'en'
          ? 'en.*,en'
          : 'ar.*,en.*,ar,en';
    args.push('--write-subs', '--write-auto-subs', '--sub-langs', ytLangs, '--convert-subs', 'srt');
    if (subMode === 'soft' && ffmpeg) args.push('--embed-subs');
  }
  args.push(url);
  onLog('▶ تشغيل yt-dlp كحل احتياطي...');
  await runCmd(ytdlp, args, {
    signal,
    onStderrLine: (line) => onLog(line),
  });
  const entries = (await fsp.readdir(folder)).map((f) => path.join(folder, f));
  const videoFiles = entries.filter((f) => /\.(mp4|mkv|webm|ts|mp3|m4a)$/i.test(f));
  const subFiles = entries.filter((f) => /\.(srt|vtt)$/i.test(f));
  const files = [...videoFiles, ...subFiles];
  const size = videoFiles.length ? (await fsp.stat(videoFiles[0])).size : 0;
  return { files, folder, title: safe, size, source: 'yt-dlp', subtitleUrls: { ar: '', en: '' } };
}

function hexToAssColor(hex) {
  const clean = String(hex || '#FFFFFF').replace('#', '');
  if (!/^[0-9a-f]{6}$/i.test(clean)) return '&H00FFFFFF';
  const rr = clean.slice(0, 2);
  const gg = clean.slice(2, 4);
  const bb = clean.slice(4, 6);
  return `&H00${bb}${gg}${rr}`.toUpperCase();
}

function buildForceStyle(subStyle = {}) {
  const fontSize = Math.max(10, Math.min(48, Number(subStyle.fontSize) || 22));
  const outline = Math.max(0, Math.min(6, Number(subStyle.outline ?? 2)));
  const shadow = Math.max(0, Math.min(6, Number(subStyle.shadow ?? 1)));
  const marginV = Math.max(0, Math.min(120, Number(subStyle.marginV ?? 20)));
  const primary = hexToAssColor(subStyle.primaryColor || '#FFFFFF');
  const fontName = String(subStyle.fontName || 'Arial').replace(/[,':]/g, '');
  return `FontName=${fontName},FontSize=${fontSize},PrimaryColour=${primary},Outline=${outline},Shadow=${shadow},MarginV=${marginV}`;
}

function pickVideoEncoder(codecFamily, hwAccel, ffmpegPath) {
  if (hwAccel === 'cpu') return codecFamily === 'hevc' ? 'libx265' : 'libx264';
  const gpu = detectGpuEncoder(ffmpegPath);
  if (hwAccel === 'nvenc') {
    const enc = `${codecFamily}_nvenc`;
    if (gpu.available.includes(enc)) return enc;
  } else if (hwAccel === 'qsv') {
    const enc = `${codecFamily}_qsv`;
    if (gpu.available.includes(enc)) return enc;
  } else if (hwAccel === 'amf') {
    const enc = `${codecFamily}_amf`;
    if (gpu.available.includes(enc)) return enc;
  }
  return codecFamily === 'hevc' ? gpu.bestHevc : gpu.bestH264;
}

export function vttToSrt(vttText) {
  const src = String(vttText || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const blocks = src.split(/\n{2,}/);
  const cues = [];
  const normTs = (ts) => {
    const clean = ts.trim().replace('.', ',');
    const parts = clean.split(':');
    if (parts.length === 2) return `00:${parts[0].padStart(2, '0')}:${parts[1]}`;
    if (parts.length === 3) return `${parts[0].padStart(2, '0')}:${parts[1].padStart(2, '0')}:${parts[2]}`;
    return clean;
  };
  for (const rawBlock of blocks) {
    const lines = rawBlock.split('\n').map((l) => l.trimEnd());
    if (!lines.length) continue;
    const head = lines[0].trim();
    if (/^(WEBVTT|NOTE|STYLE|REGION)\b/i.test(head)) continue;
    const tsIdx = lines.findIndex((l) => l.includes('-->'));
    if (tsIdx === -1) continue;
    const m = /^([0-9:.]+)\s*-->\s*([0-9:.]+)/.exec(lines[tsIdx].trim());
    if (!m) continue;
    const body = lines
      .slice(tsIdx + 1)
      .map((l) => l.replace(/<[^>]+>/g, '').trim())
      .filter(Boolean)
      .join('\n');
    if (!body) continue;
    cues.push(`${cues.length + 1}\n${normTs(m[1])} --> ${normTs(m[2])}\n${body}`);
  }
  return cues.join('\n\n') + (cues.length ? '\n' : '');
}

export function runCmd(cmd, args, { cwd = undefined, signal = null, onStderrLine = null, idleTimeoutMs = 0 } = {}) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      reject(new Error('تم الإلغاء'));
      return;
    }
    const child = spawn(cmd, args, { cwd, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderrTail = '';
    let lineBuf = '';
    let aborted = false;
    let timedOut = false;
    let idleTimer = null;
    let killTimer = null;

    const armIdleTimer = () => {
      if (!idleTimeoutMs || idleTimeoutMs <= 0) return;
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        timedOut = true;
        try { child.kill('SIGTERM'); } catch {}
        killTimer = setTimeout(() => {
          try { child.kill('SIGKILL'); } catch {}
        }, 5000);
      }, idleTimeoutMs);
    };
    armIdleTimer();

    const onAbort = () => {
      aborted = true;
      try {
        child.kill('SIGTERM');
      } catch {}
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    const cleanup = () => {
      if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
      if (killTimer) { clearTimeout(killTimer); killTimer = null; }
      if (signal) signal.removeEventListener('abort', onAbort);
    };

    if (child.stderr) {
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk) => {
        armIdleTimer();
        stderrTail = (stderrTail + chunk).slice(-2000);
        if (onStderrLine) {
          lineBuf += chunk;
          const parts = lineBuf.split(/[\r\n]+/);
          lineBuf = parts.pop() || '';
          for (const line of parts) {
            if (line.trim()) onStderrLine(line);
          }
        }
      });
    }

    child.on('error', (err) => {
      cleanup();
      reject(err);
    });
    child.on('close', (code) => {
      cleanup();
      if (onStderrLine && lineBuf.trim()) onStderrLine(lineBuf);
      if (timedOut) {
        reject(new Error(`انتهت مهلة تنفيذ ${path.basename(cmd)} بدون استجابة (timed out)`));
        return;
      }
      if (aborted || (signal && signal.aborted)) {
        reject(new Error('تم الإلغاء'));
        return;
      }
      if (code === 0) resolve({ status: 0, stderr: stderrTail });
      else reject(new Error(`${cmd} exited ${code}: ${stderrTail.slice(-600)}`));
    });
  });
}

function parseFfmpegTime(line) {
  const m = /time=(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(line);
  if (!m) return null;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

/* ------------------------- تنفيذ مهمة تنزيل كاملة ------------------------- */

/**
 * @param {object} opts
 *   pageInfo, candidate, outDir, name, nameTemplate, epNum,
 *   format ('auto'|'ts'|'mp4'|'mp3'|'m4a'), videoPreset ('original'|'h265'|'mobile720'),
 *   hwAccel ('auto'|'cpu'|'nvenc'|'qsv'|'amf'), quality ('best'|'1080p'|...),
 *   subs (bool), subMode ('soft'|'hard'|'external'|'none'), subStyle, cleanSubs, subOffsetMs, customSubPath,
 *   clipStart, clipEnd, maxSpeedKBps, concurrency, fresh, keepParts
 *   onEvent(evt), signal
 */
export async function runDownload(opts) {
  const {
    pageInfo,
    candidate,
    outDir = process.cwd(),
    name = null,
    nameTemplate = '',
    epNum = null,
    format = 'auto',
    videoPreset = 'original',
    hwAccel = 'auto',
    quality = 'best',
    subs = true,
    subMode = null,
    subLangs = 'ar,en',
    autoTranslateSubs = true,
    subStyle = null,
    cleanSubs = false,
    subOffsetMs = 0,
    customSubPath = '',
    directSubUrl = null,
    synopsisAr = '',
    synopsisEn = '',
    titleEn = '',
    clipStart = '',
    clipEnd = '',
    maxSpeedKBps = 0,
    concurrency = 16,
    getConcurrency = null,
    fresh = false,
    keepParts = false,
    fastRemux = false,
    skipThumbnail = false,
    onEvent = () => {},
    signal = null,
  } = opts;

  const validSubModes = ['soft', 'hard', 'external', 'none'];
  const effectiveSubMode = validSubModes.includes(subMode)
    ? subMode
    : subs === false
      ? 'none'
      : 'soft';
  const audioOnly = format === 'mp3' || format === 'm4a';
  const clipStartSec = parseTimeToSec(clipStart);
  const clipEndSec = parseTimeToSec(clipEnd);
  const isClip = clipStartSec !== null || clipEndSec !== null;

  const emit = (type, data = {}) => onEvent({ type, ...data });
  const log = (msg) => emit('log', { message: msg });

  emit('status', { stage: 'resolve', message: 'جاري تجهيز السيرفر...' });
  const source = await resolveCandidate(pageInfo, candidate, signal);

  emit('status', { stage: 'resolve', message: 'جاري قراءة قائمة الجودات...' });
  const info = await getStreamInfo(source, signal, quality);
  const combinedRawSubs = [];
  const seenCombUrl = new Set();
  for (const s of [
    ...(info.subtitles || []),
    ...(Array.isArray(pageInfo?.subtitles) ? pageInfo.subtitles : []),
    ...(directSubUrl ? [{ url: directSubUrl, lang: normalizeSubLang('', directSubUrl) }] : []),
  ]) {
    if (!s || !s.url || seenCombUrl.has(s.url)) continue;
    seenCombUrl.add(s.url);
    combinedRawSubs.push(s);
  }
  info.subtitles = combinedRawSubs;

  const rawTitle = name || info.title || pageInfo.title || 'video';
  const chosenQualityShort = info.chosen && info.chosen.h ? `${info.chosen.h}p` : quality;
  const relPath = nameTemplate
    ? renderNameTemplate(nameTemplate, { title: rawTitle, quality: chosenQualityShort, source: info.source, ep: epNum })
    : sanitizeName(rawTitle);
  const safeName = sanitizeName(path.basename(relPath));
  const folder = path.join(outDir, relPath);
  const ffmpeg = findFfmpeg();
  const ffprobe = findFfprobe();

  if (info.kind === 'direct') {
    await fsp.mkdir(folder, { recursive: true });
    const dest = path.join(folder, `${safeName}.mp4`);
    log(`المصدر: ${info.source === 'voe' ? 'VOE' : 'مشغل خارجي'} (ملف مباشر) — الحفظ في: ${folder}`);
    if (!fresh) {
      try {
        const st0 = await fsp.stat(dest);
        if (st0.size > 0) {
          emit('done', { files: [dest], folder, title: safeName, source: info.source, size: st0.size, skipped: true });
          return { files: [dest], folder, title: safeName, size: st0.size, skipped: true };
        }
      } catch {}
    }
    emit('status', { stage: 'download', message: 'بدء التنزيل...' });
    const size = await downloadDirectFile(
      source.directUrl,
      dest,
      buildMediaHeaders(source),
      signal,
      (p) => {
        emit('progress', {
          done: p.received,
          total: p.total,
          bytes: p.received,
          totalBytes: p.total,
          percent: p.total ? Math.min(100, (p.received / p.total) * 100) : 0,
          speed: p.speed,
          elapsed: 0,
          eta: p.speed > 0 && p.total ? (p.total - p.received) / p.speed : 0,
          stage: 'download',
        });
      },
      { maxSpeedKBps },
    );
    log(`تم التنزيل: ${dest} (${fmtBytes(size)})`);
    let finalSize = size;
    const outputFiles = [dest];
    let subPrep = { subFiles: [], srtFiles: [], subtitleUrls: extractRemoteSubtitleUrls(info.subtitles) };
    if (!audioOnly && effectiveSubMode !== 'none') {
      subPrep = await downloadAndPrepareSubtitles({
        rawSubs: info.subtitles,
        customSubPath,
        folder,
        safeName,
        subLangs,
        autoTranslateSubs,
        cleanSubs,
        subOffsetMs,
        referer: source.refererForSegments,
        effectiveSubMode,
        ffmpeg,
        signal,
        log,
      });
      if (effectiveSubMode === 'soft' && ffmpeg && subPrep.srtFiles.length > 0) {
        const muxTmp = path.join(folder, `${safeName}.mux.tmp.mp4`);
        const ffArgs = ['-y', '-hide_banner', '-loglevel', 'error', '-i', dest];
        for (const sf of subPrep.srtFiles) ffArgs.push('-i', sf.path);
        ffArgs.push('-map', '0:v', '-map', '0:a?');
        subPrep.srtFiles.forEach((_, idx) => ffArgs.push('-map', `${idx + 1}:0`));
        ffArgs.push('-c', 'copy', '-c:s', 'mov_text');
        subPrep.srtFiles.forEach((sf, idx) => {
          const meta = getSubTrackMeta(sf.lang);
          ffArgs.push(`-metadata:s:s:${idx}`, `language=${meta.code}`);
          ffArgs.push(`-metadata:s:s:${idx}`, `title=${meta.title}`);
        });
        ffArgs.push('-movflags', '+faststart', muxTmp);
        try {
          await runCmd(ffmpeg, ffArgs, { cwd: folder, signal });
          await fsp.rename(muxTmp, dest);
          finalSize = (await fsp.stat(dest)).size;
          log(`تم دمج ${subPrep.srtFiles.length} ترجمة داخل MP4 ✓`);
        } catch (e) {
          await fsp.rm(muxTmp, { force: true }).catch(() => {});
          if (signal && signal.aborted) throw e;
          log(`⚠ تعذّر دمج الترجمة داخل MP4 المباشر: ${e.message}`);
        }
      }
      if (effectiveSubMode === 'soft' || effectiveSubMode === 'external') {
        const added = new Set(outputFiles);
        for (const sf of subPrep.subFiles) {
          if (!added.has(sf.path)) {
            outputFiles.push(sf.path);
            added.add(sf.path);
          }
        }
      }
    }
    const integrity = await verifyMediaFile(ffprobe, dest, 0);
    if (integrity.warning) log(`⚠ ${integrity.warning}`);
    const thumbPath = path.join(folder, 'thumb.jpg');
    const hasThumb = skipThumbnail ? false : await generateThumbnail(ffmpeg, dest, thumbPath);
    const effSynAr = String(synopsisAr || pageInfo?.synopsis_ar || pageInfo?.synopsis || '').trim();
    const effSynEn = String(synopsisEn || pageInfo?.synopsis_en || '').trim();
    const effTitleEn = String(titleEn || pageInfo?.title_en || '').trim();
    await writeDownloadMetadataFiles(folder, {
      ...pageInfo,
      title_ar: pageInfo?.title_ar || pageInfo?.title || safeName,
      title_en: effTitleEn,
      synopsis_ar: effSynAr,
      synopsis_en: effSynEn,
      categories: pageInfo?.categories || [],
      poster: pageInfo?.poster || '',
      pageUrl: pageInfo?.pageUrl || '',
      epNum,
    });
    const directRes = {
      files: outputFiles,
      folder,
      title: safeName,
      title_en: effTitleEn,
      synopsis_ar: effSynAr,
      synopsis_en: effSynEn,
      source: info.source,
      size: finalSize,
      thumb: hasThumb ? thumbPath : null,
      integrity,
      subtitleUrls: subPrep.subtitleUrls,
      subtitles: subPrep.subFiles.map((s) => ({ lang: s.lang, ext: s.ext, path: s.path })),
    };
    emit('done', directRes);
    return directRes;
  }

  const chosen = info.chosen;
  const media = info.media;
  let targetSegments = media.segments;
  let effectiveDuration = media.duration;
  let trimOffsetStart = 0;

  if (isClip && media.segments.length) {
    const start = clipStartSec !== null ? clipStartSec : 0;
    const end = clipEndSec !== null && clipEndSec > start ? clipEndSec : media.duration;
    let cum = 0;
    const picked = [];
    let firstSegStart = 0;
    for (let i = 0; i < media.segments.length; i++) {
      const seg = media.segments[i];
      const segStart = cum;
      const segEnd = cum + (seg.duration || 0);
      cum = segEnd;
      if (segEnd >= start - 2 && segStart <= end + 2) {
        if (!picked.length) firstSegStart = segStart;
        picked.push(seg);
      }
    }
    if (picked.length) {
      const skipped = media.segments.length - picked.length;
      targetSegments = picked;
      trimOffsetStart = Math.max(0, start - firstSegStart);
      effectiveDuration = Math.max(1, end - start);
      log(`✂ قص مشهد (${fmtDuration(start)} → ${fmtDuration(end)}): سيتم تنزيل ${picked.length} جزء فقط وتخطي ${skipped} جزء.`);
    }
  }

  const qualityText = chosen ? `${chosen.resolution || chosen.label} @ ${Math.round(chosen.bandwidth / 1000)} kbps` : 'الافتراضية';
  emit('status', {
    stage: 'info',
    message: 'تم تجهيز المصدر',
    source: info.source,
    title: safeName,
    quality: qualityText,
    duration: effectiveDuration,
    segments: targetSegments.length,
    hasAes128: !!media.hasAes128,
  });
  log(`العنوان: ${safeName}`);
  log(`المصدر: ${info.source} — الجودة: ${qualityText}${media.hasAes128 ? ' (AES-128 — فك تلقائي)' : ''}`);
  if (maxSpeedKBps > 0) log(`حد السرعة: ${maxSpeedKBps} KB/s`);
  if (info.variants && info.variants.length > 1) {
    log('الجودات المتاحة: ' + info.variants.map((v) => `${v.resolution || '?'}@${Math.round(v.bandwidth / 1000)}k`).join(' | '));
  }
  log(`المدة: ${fmtDuration(effectiveDuration)} — الأجزاء: ${targetSegments.length}`);

  const fileSuffix = isClip ? `.clip_${Math.round(clipStartSec || 0)}-${Math.round(clipEndSec || effectiveDuration)}` : '';
  const tsFile = path.join(folder, `${safeName}${fileSuffix}.ts`);
  const mp4File = path.join(folder, `${safeName}${fileSuffix}.mp4`);
  const audioFile = path.join(folder, `${safeName}${fileSuffix}.${format === 'mp3' ? 'mp3' : 'm4a'}`);
  const partsDir = path.join(folder, `${safeName}${fileSuffix}.parts`);
  const metaFile = path.join(partsDir, '.meta.json');
  const wantMp4 = !audioOnly && (format === 'mp4' || (format === 'auto' && !!ffmpeg));

  await fsp.mkdir(folder, { recursive: true });

  if (wantMp4 && ffmpeg && !fresh && !isClip) {
    try {
      const st0 = await fsp.stat(mp4File);
      if (st0.size > 0) {
        log(`الملف موجود مسبقاً: ${mp4File} (${fmtBytes(st0.size)})`);
        emit('done', { files: [mp4File], folder, title: safeName, source: info.source, size: st0.size, quality: qualityText, duration: effectiveDuration, skipped: true });
        return { files: [mp4File], folder, title: safeName, size: st0.size, quality: qualityText, duration: effectiveDuration, skipped: true };
      }
    } catch {}
  }

  // الترجمة (تنزيل عربي/إنجليزي + ترجمة تلقائية للغة الناقصة + تنظيف + تعديل توقيت + ملف خارجي مخصّص)
  const { subFiles, srtFiles, subtitleUrls } = !audioOnly && effectiveSubMode !== 'none'
    ? await downloadAndPrepareSubtitles({
        rawSubs: info.subtitles,
        customSubPath,
        folder,
        safeName,
        subLangs,
        autoTranslateSubs,
        cleanSubs,
        subOffsetMs,
        referer: source.refererForSegments,
        effectiveSubMode,
        ffmpeg,
        signal,
        log,
      })
    : { subFiles: [], srtFiles: [], subtitleUrls: extractRemoteSubtitleUrls(info.subtitles) };

  // هل يوجد ملف ts مكتمل سابق؟
  let haveTs = false;
  let tsSize = 0;
  if (!fresh && !isClip) {
    try {
      const st0 = await fsp.stat(tsFile);
      if (st0.size > 0) {
        haveTs = true;
        tsSize = st0.size;
        log(`تم العثور على نسخة كاملة سابقة: ${tsFile} (${fmtBytes(st0.size)}) — سيتم استخدامها.`);
      }
    } catch {}
  }

  const isHard = effectiveSubMode === 'hard' && srtFiles.length > 0;
  const isSoft = effectiveSubMode === 'soft' && srtFiles.length > 0;
  const needCompress = videoPreset === 'h265' || videoPreset === 'mobile720';
  const needReencode = isHard || needCompress;
  const outputFiles = [];
  let finalSize = tsSize;
  let mainOutput = tsFile;
  let directFastRemuxDone = false;

  if (!haveTs) {
    const currentMeta = {
      quality: chosen ? `${chosen.resolution || ''}:${chosen.bandwidth || 0}` : 'default',
      total: targetSegments.length,
    };
    if (!fresh) {
      try {
        const oldMeta = JSON.parse(await fsp.readFile(metaFile, 'utf8'));
        if (oldMeta.quality !== currentMeta.quality || oldMeta.total !== currentMeta.total) {
          log('⚠ تم تغيير الجودة أو المصدر — سيتم البدء بأجزاء جديدة.');
          await fsp.rm(partsDir, { recursive: true, force: true });
        }
      } catch {}
    } else {
      await fsp.rm(partsDir, { recursive: true, force: true });
    }
    await fsp.mkdir(partsDir, { recursive: true });
    await fsp.writeFile(metaFile, JSON.stringify(currentMeta), 'utf8').catch(() => {});

    emit('status', { stage: 'download', message: 'بدء التنزيل...' });
    const headers = buildMediaHeaders(source);
    const t0 = Date.now();
    let lastEmit = 0;
    const dlOut = await downloadAll(targetSegments, partsDir, headers, concurrency, {
      fresh,
      signal,
      maxSpeedKBps,
      getConcurrency,
      segmentTimeoutMs: 45000,
      segmentTries: 4,
      stallTimeoutMs: 120000,
      onAuthExpired: async () => {
        log('↻ انتهت صلاحية رابط البث — جاري تجديد التوكن تلقائياً والاستكمال...');
        const refreshedSource = await resolveCandidate(pageInfo, candidate, signal);
        const refreshedInfo = await getStreamInfo(refreshedSource, signal, quality);
        return {
          headers: buildMediaHeaders(refreshedSource),
          segments: refreshedInfo.media ? refreshedInfo.media.segments : [],
        };
      },
      onProgress: (state, total, sizes) => {
        const now = Date.now();
        if (state.done < total && now - lastEmit < 250) return;
        lastEmit = now;
        const elapsed = Math.max(0.001, (now - state.startTime) / 1000);
        const doneDur = sizes.reduce((a, s, i) => a + (s ? targetSegments[i].duration : 0), 0);
        emit('progress', {
          done: state.done,
          total,
          bytes: state.bytes,
          totalBytes: state.estimatedTotalBytes || state.bytes,
          percent: total ? (state.done / total) * 100 : 0,
          speed: state.speed || 0,
          elapsed,
          eta: state.eta || 0,
          resumed: state.resumed || 0,
          doneDuration: doneDur,
          duration: effectiveDuration,
          stage: 'download',
        });
      },
    });
    const partPath = dlOut.partPath;
    const parts = targetSegments.map((s) => partPath(s.index));

    // Fast single-pass direct remux straight from HLS segments -> MP4 (skips intermediate .ts copy & +faststart rewrite)
    if (fastRemux && wantMp4 && ffmpeg && !media.initSegment && !isClip && !needReencode && !audioOnly && !keepParts) {
      const concatListPath = path.join(partsDir, '_concat.txt');
      const concatBody = parts
        .map((p) => `file '${path.basename(p).replace(/'/g, "'\\''")}'`)
        .join('\n') + '\n';
      await fsp.writeFile(concatListPath, concatBody, 'utf8');
      emit('status', {
        stage: 'convert',
        message: isSoft ? 'جاري الدمج السريع إلى MP4 مع الترجمة...' : 'جاري التجهيز السريع لملف MP4...',
      });
      const fastArgs = ['-y', '-hide_banner', '-loglevel', 'info', '-f', 'concat', '-safe', '0', '-i', concatListPath];
      if (isSoft) {
        for (const sf of srtFiles) fastArgs.push('-i', sf.path);
        fastArgs.push('-map', '0:v', '-map', '0:a?');
        srtFiles.forEach((_, idx) => fastArgs.push('-map', `${idx + 1}:0`));
        fastArgs.push('-c', 'copy', '-c:s', 'mov_text');
        srtFiles.forEach((sf, idx) => {
          const meta = getSubTrackMeta(sf.lang);
          fastArgs.push(`-metadata:s:s:${idx}`, `language=${meta.code}`);
          fastArgs.push(`-metadata:s:s:${idx}`, `title=${meta.title}`);
        });
      } else {
        fastArgs.push('-map', '0:v?', '-map', '0:a?', '-c', 'copy');
      }
      fastArgs.push('-threads', '1', mp4File);

      let lastFastEmit = 0;
      try {
        await runCmd(ffmpeg, fastArgs, {
          cwd: folder,
          signal,
          idleTimeoutMs: 180000,
          onStderrLine: (line) => {
            const t = parseFfmpegTime(line);
            if (t === null || !effectiveDuration) return;
            const now = Date.now();
            if (now - lastFastEmit < 300) return;
            lastFastEmit = now;
            emit('progress', {
              stage: 'convert',
              percent: Math.max(0, Math.min(99.9, (t / effectiveDuration) * 100)),
              doneDuration: t,
              duration: effectiveDuration,
            });
          },
        });
        const stMp4 = await fsp.stat(mp4File);
        if (stMp4.size > 0) {
          finalSize = stMp4.size;
          mainOutput = mp4File;
          outputFiles.push(mp4File);
          directFastRemuxDone = true;
          const elapsed = (Date.now() - t0) / 1000;
          const tag = isSoft ? ` — ${srtFiles.length} ترجمة مدمجة` : '';
          log(`⚡ تم التجهيز السريع لـ MP4 (تمريرة واحدة): ${path.basename(mp4File)} (${fmtBytes(finalSize)})${tag} — الزمن: ${elapsed.toFixed(1)} ث`);
          await fsp.rm(partsDir, { recursive: true, force: true });
        }
      } catch (e) {
        if (signal && signal.aborted) throw e;
        await fsp.rm(mp4File, { force: true }).catch(() => {});
        log(`↪ تعذّر الدمج السريع المباشر (${String(e.message || e).slice(0, 120)}) — التحويل للمسار القياسي...`);
      }
    }

    if (!directFastRemuxDone) {
      emit('status', { stage: 'merge', message: 'جاري تجميع الأجزاء...' });
      if (media.initSegment) {
        const initDest = path.join(partsDir, 'init.mp4');
        const initBuf = Buffer.from(await (await fetch(media.initSegment, { headers, signal: withTimeout(signal, 60000) })).arrayBuffer());
        await fsp.writeFile(initDest, initBuf);
        parts.unshift(initDest);
      }
      await concatenate(parts, tsFile);
      tsSize = (await fsp.stat(tsFile)).size;
      finalSize = tsSize;
      const elapsed = (Date.now() - t0) / 1000;
      log(`تم تجميع الملف: ${tsFile} (${fmtBytes(tsSize)}) — الزمن: ${elapsed.toFixed(1)} ث — المتوسط: ${fmtBytes(tsSize / Math.max(elapsed, 0.001))}/s`);

      if (!keepParts) await fsp.rm(partsDir, { recursive: true, force: true });
      else log(`الأجزاء محفوظة في: ${partsDir}`);
    }
  }

  if (directFastRemuxDone) {
    // Already muxed straight to mp4File and cleaned up partsDir
  } else if (audioOnly) {
    if (!ffmpeg) {
      log('⚠ استخراج الصوت (MP3/M4A) يتطلب وجود ffmpeg في مجلد tools/ — تم الإبقاء على .ts.');
      outputFiles.push(tsFile);
    } else {
      emit('status', { stage: 'convert', message: `جاري استخراج الصوت (${format.toUpperCase()})...` });
      const ffArgs = ['-y', '-hide_banner', '-loglevel', 'info', '-i', tsFile];
      if (isClip && trimOffsetStart > 0) ffArgs.push('-ss', String(trimOffsetStart));
      if (isClip && clipEndSec !== null) ffArgs.push('-t', String(effectiveDuration));
      if (format === 'mp3') ffArgs.push('-vn', '-c:a', 'libmp3lame', '-b:a', '192k', audioFile);
      else ffArgs.push('-vn', '-c:a', 'copy', audioFile);
      try {
        await runCmd(ffmpeg, ffArgs, {
          signal,
          onStderrLine: (line) => {
            const t = parseFfmpegTime(line);
            if (t !== null && effectiveDuration > 0) {
              emit('progress', { stage: 'convert', percent: Math.min(99.9, (t / effectiveDuration) * 100), doneDuration: t, duration: effectiveDuration });
            }
          },
        });
        finalSize = (await fsp.stat(audioFile)).size;
        mainOutput = audioFile;
        outputFiles.push(audioFile);
        await fsp.rm(tsFile, { force: true });
        log(`تم استخراج الصوت: ${path.basename(audioFile)} (${fmtBytes(finalSize)})`);
      } catch (e) {
        if (signal && signal.aborted) throw e;
        log('⚠ فشل استخراج الصوت: ' + e.message);
        outputFiles.push(tsFile);
      }
    }
  } else if (wantMp4 && ffmpeg) {
    let encName = 'copy';
    if (needReencode) {
      const fam = videoPreset === 'h265' ? 'hevc' : 'h264';
      encName = pickVideoEncoder(fam, hwAccel, ffmpeg);
    }

    emit('status', {
      stage: 'convert',
      message: isHard
        ? `جاري حرق الترجمة (${encName})...`
        : needCompress
          ? `جاري ضغط الفيديو (${videoPreset} — ${encName})...`
          : isSoft
            ? 'جاري التحويل إلى MP4 ودمج الترجمة...'
            : 'جاري التحويل إلى MP4...',
    });

    const ffArgs = ['-y', '-hide_banner', '-loglevel', 'info', '-i', tsFile];
    if (isClip && trimOffsetStart > 0) ffArgs.push('-ss', String(trimOffsetStart));
    if (isClip && clipEndSec !== null) ffArgs.push('-t', String(effectiveDuration));
    let tempBurnSrt = null;

    if (needReencode) {
      const vfParts = [];
      if (videoPreset === 'mobile720') vfParts.push("scale='min(1280,iw)':-2");
      if (isHard) {
        tempBurnSrt = path.join(folder, '_burn_sub.srt');
        await fsp.copyFile(srtFiles[0].path, tempBurnSrt);
        const style = buildForceStyle(subStyle || {});
        vfParts.push(`subtitles=_burn_sub.srt:force_style='${style}'`);
      }
      if (vfParts.length) ffArgs.push('-vf', vfParts.join(','));
      ffArgs.push('-c:v', encName);
      if (encName === 'libx264') ffArgs.push('-preset', 'veryfast', '-crf', '20');
      else if (encName === 'libx265') ffArgs.push('-preset', 'fast', '-crf', '26', '-tag:v', 'hvc1');
      else if (encName.includes('nvenc')) ffArgs.push('-preset', 'p4', '-cq', '23');
      else if (encName.includes('qsv')) ffArgs.push('-global_quality', '23');
      else if (encName.includes('amf')) ffArgs.push('-quality', 'speed');
      ffArgs.push('-c:a', 'copy');
      log(`الترميز المستخدم: ${encName}${videoPreset !== 'original' ? ` (${videoPreset})` : ''}`);
    } else if (isSoft) {
      // دمج جميع ملفات الترجمة كمسارات متعددة (Multi-language Soft Sub)
      for (const sf of srtFiles) ffArgs.push('-i', sf.path);
      ffArgs.push('-map', '0:v', '-map', '0:a?');
      srtFiles.forEach((_, idx) => ffArgs.push('-map', `${idx + 1}:0`));
      ffArgs.push('-c', 'copy', '-c:s', 'mov_text');
      srtFiles.forEach((sf, idx) => {
        const meta = getSubTrackMeta(sf.lang);
        ffArgs.push(`-metadata:s:s:${idx}`, `language=${meta.code}`);
        ffArgs.push(`-metadata:s:s:${idx}`, `title=${meta.title}`);
      });
    } else {
      ffArgs.push('-map', '0:v?', '-map', '0:a?', '-c', 'copy');
    }
    if (!fastRemux) ffArgs.push('-movflags', '+faststart');
    ffArgs.push(mp4File);

    let lastConvertEmit = 0;
    try {
      await runCmd(ffmpeg, ffArgs, {
        cwd: folder,
        signal,
        idleTimeoutMs: 180000,
        onStderrLine: (line) => {
          const t = parseFfmpegTime(line);
          if (t === null || !effectiveDuration) return;
          const now = Date.now();
          if (now - lastConvertEmit < 300) return;
          lastConvertEmit = now;
          emit('progress', {
            stage: 'convert',
            percent: Math.max(0, Math.min(99.9, (t / effectiveDuration) * 100)),
            doneDuration: t,
            duration: effectiveDuration,
          });
        },
      });
      finalSize = (await fsp.stat(mp4File)).size;
      mainOutput = mp4File;
      outputFiles.push(mp4File);
      const tag = isHard ? ' — ترجمة محروقة' : isSoft ? ` — ${srtFiles.length} ترجمة مدمجة` : '';
      log(`تم إنشاء MP4: ${path.basename(mp4File)} (${fmtBytes(finalSize)})${tag}`);
      await fsp.rm(tsFile, { force: true });
    } catch (e) {
      if (signal && signal.aborted) throw e;
      log('⚠ فشل التحويل إلى MP4، تم الإبقاء على ملف .ts: ' + e.message);
      outputFiles.push(tsFile);
    } finally {
      if (tempBurnSrt) await fsp.rm(tempBurnSrt, { force: true }).catch(() => {});
    }
  } else {
    if (format === 'mp4' && !ffmpeg) log('⚠ ffmpeg غير موجود لتحويل mp4. الناتج بقي بصيغة .ts.');
    if (argsNote(format, wantMp4, ffmpeg)) log('ملاحظة: ffmpeg غير مثبت، الناتج .ts.');
    outputFiles.push(tsFile);
  }

  // إضافة الترجمة كملف مساعد
  if (!audioOnly && (effectiveSubMode === 'soft' || effectiveSubMode === 'external')) {
    const added = new Set(outputFiles);
    for (const sf of subFiles) {
      if (!added.has(sf.path)) {
        outputFiles.push(sf.path);
        added.add(sf.path);
      }
    }
  }

  // فحص سلامة الملف + إنشاء صورة مصغرة
  const integrity = await verifyMediaFile(ffprobe, mainOutput, isClip ? 0 : effectiveDuration);
  if (integrity.checked) {
    if (integrity.warning) log(`⚠ فحص السلامة: ${integrity.warning}`);
    else log(`✓ فحص السلامة: ملف سليم (${fmtDuration(integrity.duration)})`);
  }

  let thumbPath = null;
  if (!audioOnly && !skipThumbnail && ffmpeg) {
    const tp = path.join(folder, 'thumb.jpg');
    const okThumb = await generateThumbnail(ffmpeg, mainOutput, tp);
    if (okThumb) thumbPath = tp;
  }

  const effSynAr = String(synopsisAr || pageInfo?.synopsis_ar || pageInfo?.synopsis || '').trim();
  const effSynEn = String(synopsisEn || pageInfo?.synopsis_en || '').trim();
  const effTitleEn = String(titleEn || pageInfo?.title_en || '').trim();
  await writeDownloadMetadataFiles(folder, {
    ...pageInfo,
    title_ar: pageInfo?.title_ar || pageInfo?.title || safeName,
    title_en: effTitleEn,
    synopsis_ar: effSynAr,
    synopsis_en: effSynEn,
    categories: pageInfo?.categories || [],
    poster: pageInfo?.poster || '',
    pageUrl: pageInfo?.pageUrl || '',
    epNum,
  });

  const finalResult = {
    files: outputFiles,
    folder,
    title: safeName,
    title_en: effTitleEn,
    synopsis_ar: effSynAr,
    synopsis_en: effSynEn,
    source: info.source,
    size: finalSize,
    quality: qualityText,
    duration: effectiveDuration,
    thumb: thumbPath,
    integrity,
    subtitleUrls,
    subtitles: subFiles.map((s) => ({ lang: s.lang, ext: s.ext, path: s.path })),
  };
  emit('done', finalResult);
  return finalResult;
}

function argsNote(format, wantMp4, ffmpeg) {
  return format !== 'ts' && !wantMp4 && !ffmpeg;
}

