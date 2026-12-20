/**
 * lib/aflam-publish.mjs — النشر التلقائي على aflam.fun (مشروع ramyradad1/deep-drama-clone)
 * يستخدم نقطة النهاية الرسمية الموجودة بالموقع: POST /api/ingest مع الهيدر x-ingest-key.
 * بدون أي مكتبات خارجية.
 */

export const AFLAM_CATEGORIES = [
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

export function makeAflamSlug(title) {
  const s = String(title || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u0600-\u06ff-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 140);
  return s.length >= 2 ? s : `drama-${Date.now()}`;
}

export function mapCategoriesForAflam(rawCategories = [], title = '') {
  const cleaned = [];
  const seen = new Set();
  for (const raw of Array.isArray(rawCategories) ? rawCategories : []) {
    const c = String(raw || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 50);
    if (!c || c.length < 2 || seen.has(c)) continue;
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
  if (!primary) primary = cleaned[0] || 'مسلسل';
  if (!cleaned.includes(primary)) cleaned.unshift(primary);

  const combined = `${cleaned.join(' ')} ${title || ''}`.toLowerCase();
  const audio_type = /مدبلج|dubbed/.test(combined) ? 'dubbed' : 'subbed';

  return {
    category: primary,
    tags: cleaned.slice(0, 20),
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

  let data = null;
  let lastErr = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(`${base}/api/series/${encodeURIComponent(safeSlug)}`, {
        headers: { 'user-agent': UA, accept: 'application/json' },
        signal: signal || AbortSignal.timeout(12000),
      });
      if (res.status === 200) {
        data = await res.json();
        break;
      }
      lastErr = `HTTP ${res.status}`;
    } catch (e) {
      if (signal && signal.aborted) return { ok: false, verified: false, error: 'تم الإلغاء' };
      lastErr = e.message;
    }
    if (attempt === 0) await new Promise((r) => setTimeout(r, 700));
  }

  if (!data) {
    return { ok: false, verified: false, error: `تعذّر التحقق من وجود العمل على ${base} (${lastErr})` };
  }

  const seriesObj = data.series || data;
  if (!seriesObj || seriesObj.slug !== safeSlug) {
    return { ok: false, verified: false, error: `البيانات العائدة من ${base} لا تطابق الـ slug: ${safeSlug}` };
  }

  let episodes = Array.isArray(data.episodes) ? data.episodes : null;
  if (epNum !== null && epNum !== undefined && !episodes) {
    try {
      const epRes = await fetch(`${base}/api/series/${encodeURIComponent(safeSlug)}/episodes`, {
        headers: { 'user-agent': UA, accept: 'application/json' },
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

  const slug = series.slug ? makeAflamSlug(series.slug) : makeAflamSlug(series.title_ar);
  const mapped = mapCategoriesForAflam(series.tags || series.categories || [], series.title_ar);
  const category = series.category || mapped.category;
  const tags = Array.isArray(series.tags) && series.tags.length ? series.tags : mapped.tags;
  if (!tags.includes(category)) tags.unshift(category);

  const hasArabicText = (v) => /[\u0600-\u06ff]/.test(String(v || ''));
  const rawTitleEn = String(series.title_en || '').trim();
  const safeTitleEn = rawTitleEn && !hasArabicText(rawTitleEn) ? rawTitleEn.slice(0, 200) : '';
  const rawSynEn = String(series.synopsis_en || '').trim();
  const safeSynEn = rawSynEn && !hasArabicText(rawSynEn) ? rawSynEn.slice(0, 5000) : '';

  const payload = {
    series: {
      slug,
      title_ar: String(series.title_ar).trim().slice(0, 200),
      title_en: safeTitleEn,
      synopsis_ar: String(series.synopsis_ar || '').slice(0, 5000),
      synopsis_en: safeSynEn,
      poster_url: String(series.poster_url || '').trim(),
      backdrop_url: String(series.backdrop_url || series.poster_url || '').trim(),
      category: String(category).slice(0, 60),
      tags: tags.slice(0, 20),
      audio_type: series.audio_type === 'dubbed' ? 'dubbed' : mapped.audio_type,
      status: status === 'draft' ? 'draft' : 'published',
      year: Number(series.year) || new Date().getFullYear(),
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
