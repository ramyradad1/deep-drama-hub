/**
 * lib/oscar.mjs — دعم مصدر Oscar TV (ffzy API) داخل الأداة.
 * - بحث/تفاصيل عبر: http://cj.ffzyapi.com/api.php/provide/vod/
 * - كل عنوان له سيرفران: feifan (صفحة مشاركة -> m3u8 موقّع) و ffm3u8 (m3u8 مباشر)
 * - لا توجد ترجمات في هذا الـ API، ولا يوجد قسم بث مباشر.
 * - روابط قائمة الانتظار تكون بالشكل: oscar://<vodId>/<sourceName>/<epIndex>
 */
import fsp from 'node:fs/promises';
import path from 'node:path';

export const OSCAR_API = 'http://cj.ffzyapi.com/api.php/provide/vod/';
export const OSCAR_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

export const OSCAR_CATEGORY_AR = {
  Movies: 'أفلام',
  Series: 'مسلسلات',
  Variety: 'برامج',
  Anime: 'أنمي',
  Other: 'أخرى',
};

const TOP_TYPE_CATEGORY = { 1: 'Movies', 2: 'Series', 3: 'Variety', 4: 'Anime' };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function safeFolderName(name, max = 90) {
  let s = String(name || 'untitled')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '');
  if (!s) s = 'untitled';
  if (s.length > max) s = s.slice(0, max).trim();
  return s;
}

export function stripOscarHtml(s) {
  return String(s || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function parseOscarSources(item) {
  const froms = String(item.vod_play_from || '').split('$$$');
  const groups = String(item.vod_play_url || '').split('$$$');
  const sources = [];
  froms.forEach((rawName, i) => {
    const name = rawName.trim() || `source${i + 1}`;
    const episodes = String(groups[i] || '')
      .split('#')
      .map((seg) => seg.trim())
      .filter(Boolean)
      .map((seg) => {
        const idx = seg.indexOf('$');
        if (idx === -1) return { name: '', url: seg };
        return { name: seg.slice(0, idx), url: seg.slice(idx + 1) };
      })
      .filter((ep) => /^https?:\/\//i.test(ep.url));
    if (episodes.length) sources.push({ name, episodes });
  });
  return sources;
}

export function normalizeOscarItem(raw, { withSources = true } = {}) {
  const sources = parseOscarSources(raw);
  const category = TOP_TYPE_CATEGORY[Number(raw.type_id_1)] || 'Other';
  return {
    vod_id: raw.vod_id,
    vod_name: raw.vod_name || '',
    vod_sub: raw.vod_sub || '',
    vod_en: raw.vod_en || '',
    type_id: raw.type_id,
    type_id_1: raw.type_id_1,
    type_name: raw.type_name || '',
    category,
    category_ar: OSCAR_CATEGORY_AR[category] || 'أخرى',
    vod_class: raw.vod_class || '',
    remarks: raw.vod_remarks || '',
    year: raw.vod_year || '',
    area: raw.vod_area || '',
    lang: raw.vod_lang || '',
    actor: raw.vod_actor || '',
    director: raw.vod_director || '',
    writer: raw.vod_writer || '',
    score: raw.vod_score || '',
    douban_score: raw.vod_douban_score || '',
    douban_id: raw.vod_douban_id || '',
    pubdate: raw.vod_pubdate || '',
    total: raw.vod_total || 0,
    duration: raw.vod_duration || '',
    time: raw.vod_time || '',
    pic: raw.vod_pic || '',
    blurb: stripOscarHtml(raw.vod_blurb || ''),
    content: stripOscarHtml(raw.vod_content || raw.vod_blurb || ''),
    sources: withSources ? sources : [],
    sourceSummary: sources.map((s) => ({ name: s.name, count: s.episodes.length })),
    episodeCount: sources.reduce((m, s) => Math.max(m, s.episodes.length), 0),
  };
}

async function oscarFetch(params, { timeoutMs = 20000, signal = null } = {}) {
  const u = new URL(OSCAR_API);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, String(v));
  }
  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt++) {
    if (signal && signal.aborted) throw new Error('تم الإلغاء');
    const timeoutSig = AbortSignal.timeout(timeoutMs);
    const reqSig = signal && typeof AbortSignal.any === 'function'
      ? AbortSignal.any([signal, timeoutSig])
      : timeoutSig;
    try {
      const res = await fetch(u, {
        headers: { 'user-agent': OSCAR_UA, accept: 'application/json,text/plain,*/*' },
        signal: reqSig,
      });
      if (!res.ok) throw new Error(`Oscar API HTTP ${res.status}`);
      const data = await res.json();
      if (data.code !== 1) throw new Error(data.msg || 'Oscar API error');
      return data;
    } catch (e) {
      lastErr = e;
      if (signal && signal.aborted) throw new Error('تم الإلغاء');
      if (attempt < 3) await sleep(500 * attempt);
    }
  }
  throw lastErr;
}

export async function oscarSearch({ wd = '', type = '', area = '', page = 1 } = {}) {
  const pg = Math.max(1, Number(page) || 1);
  const data = await oscarFetch({ ac: 'detail', wd: wd || '', t: type || '', area: area || '', pg });
  const items = (data.list || []).map((raw) => normalizeOscarItem(raw, { withSources: false }));
  return {
    page: Number(data.page) || pg,
    pagecount: Number(data.pagecount) || 1,
    total: Number(data.total) || items.length,
    limit: Number(data.limit) || items.length,
    items,
  };
}

export async function oscarDetail(id, signal = null) {
  const data = await oscarFetch({ ac: 'detail', ids: id }, { signal });
  const raw = (data.list || [])[0];
  if (!raw) throw new Error(`لم يتم العثور على العنوان رقم ${id} في Oscar TV`);
  return normalizeOscarItem(raw, { withSources: true });
}

/* ------------------------- روابط قائمة الانتظار ------------------------- */

export function makeOscarUrl(vodId, sourceName, epIndex) {
  return `oscar://${vodId}/${encodeURIComponent(sourceName)}/${epIndex}`;
}

export function makeOscarWorkUrl(vodId) {
  return `oscar-work://${vodId}`;
}

export function isOscarWorkUrl(url) {
  return /^oscar-work:\/\/\d+\/?$/i.test(String(url || '').trim());
}

export function parseOscarWorkUrl(url) {
  const m = /^oscar-work:\/\/(\d+)\/?$/i.exec(String(url || '').trim());
  return m ? { vodId: Number(m[1]) } : null;
}

export function isOscarUrl(url) {
  return /^oscar(?:-work)?:\/\//i.test(String(url || '').trim());
}

export function parseOscarUrl(url) {
  const m = /^oscar:\/\/(\d+)\/([^/]+)\/(\d+)\/?$/i.exec(String(url || '').trim());
  if (!m) return null;
  return { vodId: Number(m[1]), sourceName: decodeURIComponent(m[2]), epIndex: Number(m[3]) };
}

export function sortOscarSources(sources = []) {
  return [...(Array.isArray(sources) ? sources : [])].sort((a, b) => {
    const score = (s) => {
      const n = String(s?.name || '').toLowerCase();
      if (n.includes('ffm3u8') || n.includes('m3u8')) return 0;
      if (n.includes('feifan')) return 1;
      return 2;
    };
    return score(a) - score(b);
  });
}

export function isOscarAdultItem(item) {
  if (!item || typeof item !== 'object') return false;
  return Number(item.type_id) === 34 || /伦理/.test(String(item.type_name || ''));
}

export function detectOscarCamQuality(item) {
  const hay = `${item?.remarks || ''} ${item?.vod_remarks || ''} ${item?.vod_name || ''}`;
  const m = hay.match(/(?:\b(?:cam|hdcam|ts|hdts|tc|hdtc|telesync|telecine)\b|枪版|抢先版|抢先|TC中字|TS中字)/i);
  if (m) return { isCamQuality: true, qualityBadge: String(m[0]).toUpperCase() };
  return { isCamQuality: false, qualityBadge: '' };
}

const OSCAR_GENRE_MAP = [
  [/动作/, 'أكشن'],
  [/喜剧/, 'كوميدي'],
  [/爱情/, 'رومانسي'],
  [/科幻/, 'خيال علمي'],
  [/恐怖/, 'رعب'],
  [/惊悚/, 'إثارة'],
  [/悬疑/, 'غموض'],
  [/剧情/, 'دراما'],
  [/战争/, 'حرب'],
  [/犯罪/, 'جريمة'],
  [/奇幻|魔幻/, 'فانتازيا'],
  [/冒险/, 'مغامرة'],
  [/家庭/, 'عائلي'],
  [/历史|武侠|古装/, 'تاريخي'],
  [/纪录/, 'وثائقي'],
  [/动画|动漫/, 'أنمي'],
  [/真人秀|脱口秀/, 'برامج تلفزيونية'],
];

const OSCAR_AREA_MAP = [
  [/韩国/, 'كوري'],
  [/中国|大陆|香港|台湾/, 'صيني'],
  [/日本/, 'ياباني'],
  [/泰国/, 'تايلندي'],
  [/印度/, 'هندي'],
  [/土耳其/, 'تركي'],
];

export function mapOscarGenreTags(vodClass = '', area = '') {
  const tags = [];
  const clsStr = String(vodClass || '');
  const areaStr = String(area || '');
  for (const [re, ar] of OSCAR_GENRE_MAP) {
    if (re.test(clsStr) && !tags.includes(ar)) tags.push(ar);
  }
  for (const [re, ar] of OSCAR_AREA_MAP) {
    if (re.test(areaStr) && !tags.includes(ar)) tags.push(ar);
  }
  return tags;
}

export function pickOscarBestRating(item) {
  const dbScore = Number(item?.douban_score ?? item?.vod_douban_score);
  if (Number.isFinite(dbScore) && dbScore >= 1 && dbScore <= 10) return Math.round(dbScore * 10) / 10;
  const vScore = Number(item?.score ?? item?.vod_score);
  if (Number.isFinite(vScore) && vScore >= 1 && vScore <= 10) return Math.round(vScore * 10) / 10;
  return null;
}

export function buildOscarRichMetaSummary(item) {
  const parts = [];
  const sub = String(item?.vod_sub || '').trim();
  const dir = String(item?.director || '').trim();
  const act = String(item?.actor || '')
    .split(/[,，/]+/)
    .map((x) => x.trim())
    .filter(Boolean)
    .slice(0, 5)
    .join(', ');
  const area = String(item?.area || '').trim();
  const yr = String(item?.year || '').trim();
  if (sub) parts.push(`别名: ${sub.slice(0, 80)}`);
  if (dir) parts.push(`导演: ${dir.slice(0, 60)}`);
  if (act) parts.push(`主演: ${act.slice(0, 120)}`);
  if (area) parts.push(`地区: ${area}`);
  if (yr && yr !== '0') parts.push(`年份: ${yr}`);
  const line = parts.join(' | ').slice(0, 350);
  return { extraLine: line };
}

export function mapOscarToAflamCategories(item) {
  if (!item || typeof item !== 'object') return ['مسلسل', 'سينما'];
  const tid = Number(item.type_id) || 0;
  const tid1 = Number(item.type_id_1) || 0;
  const area = String(item.area || item.vod_area || '');
  const epCount = Number(item.episodeCount) || (Array.isArray(item.sources) ? item.sources.reduce((m, s) => Math.max(m, (s.episodes || []).length), 0) : 0);

  if (tid === 36) return ['صيني', 'مسلسل مترجم', 'مسلسل'];
  if (tid === 15) return ['كوري', 'مسلسلات آسيوية', 'مسلسل'];
  if (tid === 13 || tid === 14 || tid === 21) return ['صيني', 'مسلسلات آسيوية', 'مسلسل'];
  if (tid === 16) return ['مسلسلات أجنبي', 'سينما', 'مسلسل'];
  if (tid === 22 || tid === 23 || tid === 24) {
    if (/土耳其/.test(area)) return ['مسلسلات تركي', 'سينما', 'مسلسل'];
    if (/印度/.test(area)) return ['مسلسلات هندي', 'سينما', 'مسلسل'];
    if (/阿拉伯|埃及|沙特/.test(area)) return ['مسلسلات عربي', 'سينما', 'مسلسل'];
    return ['مسلسلات آسيوية', 'سينما', 'مسلسل'];
  }
  if (tid === 20) return ['أفلام وثائقية', 'سينما', 'فيلم'];
  if (tid1 === 1) {
    if (/中国|大陆|香港|台湾|日本|韩国|泰国/.test(area)) return ['أفلام آسيوي', 'سينما', 'فيلم'];
    if (/印度/.test(area)) return ['أفلام هندي', 'سينما', 'فيلم'];
    if (/土耳其/.test(area)) return ['أفلام تركي', 'سينما', 'فيلم'];
    if (/阿拉伯|埃及|沙特/.test(area)) return ['أفلام عربي', 'سينما', 'فيلم'];
    return ['أفلام أجنبي', 'سينما', 'فيلم'];
  }
  if (tid1 === 3) return ['برامج تلفزيونية', 'سينما'];
  if (tid1 === 4) {
    return epCount <= 1
      ? ['أفلام أنمي', 'سينما', 'فيلم']
      : ['مسلسلات أنمي', 'سينما', 'مسلسل'];
  }
  return ['مسلسل', 'سينما'];
}

function pickCleanEnglishTitle(vodEn) {
  const s = String(vodEn || '').trim();
  if (!s) return '';
  // Skip single-token pinyin like "zongyiwanhenda"
  if (!/\s/.test(s)) return '';
  if (/[\u3400-\u9fff\u0600-\u06ff]/.test(s)) return '';
  return s;
}

/** حل رابط التشغيل إلى m3u8 مباشر (feifan: استخراج من صفحة المشاركة، ffm3u8: مباشر) */
export async function resolveOscarStream(episodeUrl, signal = null) {
  const u = String(episodeUrl || '').trim();
  if (/\.m3u8(\?|#|$)/i.test(u) || /\.mp4(\?|#|$)/i.test(u)) {
    return { url: u, referer: new URL(u).origin + '/' };
  }
  let html;
  let lastErr;
  for (let attempt = 1; attempt <= 2; attempt++) {
    if (signal && signal.aborted) throw new Error('تم الإلغاء');
    const timeoutSig = AbortSignal.timeout(20000);
    const reqSig = signal && typeof AbortSignal.any === 'function'
      ? AbortSignal.any([signal, timeoutSig])
      : timeoutSig;
    try {
      const res = await fetch(u, { headers: { 'user-agent': OSCAR_UA, accept: 'text/html,*/*' }, signal: reqSig });
      if (!res.ok) throw new Error(`صفحة المشاركة HTTP ${res.status}`);
      html = await res.text();
      break;
    } catch (e) {
      lastErr = e;
      if (signal && signal.aborted) throw new Error('تم الإلغاء');
      if (attempt < 2) await sleep(600);
    }
  }
  if (!html) throw lastErr || new Error('فشل جلب صفحة المشاركة');
  const m =
    html.match(/const\s+url\s*=\s*["']([^"']+)["']/) ||
    html.match(/url\s*:\s*["']([^"']+\.m3u8[^"']*)["']/);
  if (!m) throw new Error('لم يتم العثور على رابط m3u8 في صفحة المشاركة');
  const abs = new URL(m[1].replace(/\\\//g, '/'), u).href;
  return { url: abs, referer: new URL(abs).origin + '/' };
}

/* --------------------- التكامل مع نواة التنزيل (core) --------------------- */

export async function getOscarQueuePageInfo(url, signal = null) {
  if (isOscarWorkUrl(url)) {
    const pw = parseOscarWorkUrl(url);
    if (!pw) throw new Error('رابط Oscar TV غير صالح');
    const item = await oscarDetail(pw.vodId, signal);
    const orderedSources = sortOscarSources(item.sources);
    const primarySource = orderedSources[0];
    if (!primarySource || !primarySource.episodes.length) {
      throw new Error(`لا توجد سيرفرات تشغيل متاحة للعمل ${pw.vodId} في Oscar TV`);
    }
    const maxEps = orderedSources.reduce((m, s) => Math.max(m, s.episodes.length), 0);
    const siblingEpisodes = maxEps > 1
      ? primarySource.episodes.map((ep, i) => ({
          epNum: i + 1,
          url: makeOscarUrl(pw.vodId, primarySource.name, i),
          title: ep.name || `#${i + 1}`,
        }))
      : [];
    const candidates = orderedSources
      .filter((s) => s.episodes[0])
      .map((s) => ({
        id: `oscar-${s.name}`,
        label: `Oscar TV — ${s.name}`,
        kind: 'oscar',
        url: s.episodes[0].url,
        sourceName: s.name,
      }));
    const baseText = item.content || item.blurb || '';
    const { extraLine } = buildOscarRichMetaSummary(item);
    const text = [baseText, extraLine].filter(Boolean).join('\n').trim();
    const isAdult = isOscarAdultItem(item);
    const cam = detectOscarCamQuality(item);
    const enrichedCats = [...new Set([...mapOscarToAflamCategories(item), ...mapOscarGenreTags(item.vod_class, item.area)])];
    return {
      inputUrl: url,
      pageUrl: url,
      watchUrl: url,
      title: item.vod_name,
      title_ar: item.vod_name,
      title_en: pickCleanEnglishTitle(item.vod_en),
      poster: item.pic || '',
      synopsis: text,
      synopsis_ar: text,
      synopsis_en: '',
      categories: enrichedCats,
      year: Number(item.year) || null,
      rating: pickOscarBestRating(item),
      isCamQuality: cam.isCamQuality,
      qualityBadge: cam.qualityBadge,
      isSeriesEpisode: maxEps > 1 || item.category === 'Series' || item.category === 'Anime',
      isOscar: true,
      isAdult,
      siblingEpisodes,
      oscar: { vodId: pw.vodId, item },
      candidates,
    };
  }

  const p = parseOscarUrl(url);
  if (!p) throw new Error('رابط Oscar TV غير صالح');
  const item = await oscarDetail(p.vodId, signal);
  const src = item.sources.find((s) => s.name === p.sourceName);
  if (!src) throw new Error(`السيرفر ${p.sourceName} غير متوفر لهذا العنوان`);
  const ep = src.episodes[p.epIndex];
  if (!ep) throw new Error('الحلقة المطلوبة غير متوفرة');
  const backupSources = sortOscarSources(item.sources.filter((s) => s.name !== p.sourceName && s.episodes[p.epIndex]));
  const candidates = [
    {
      id: `oscar-${src.name}`,
      label: `Oscar TV — ${src.name}`,
      kind: 'oscar',
      url: ep.url,
      sourceName: src.name,
    },
    ...backupSources.map((bs) => ({
      id: `oscar-${bs.name}`,
      label: `Oscar TV — ${bs.name}`,
      kind: 'oscar',
      url: bs.episodes[p.epIndex].url,
      sourceName: bs.name,
    })),
  ];
  const baseText = item.content || item.blurb || '';
  const { extraLine } = buildOscarRichMetaSummary(item);
  const text = [baseText, extraLine].filter(Boolean).join('\n').trim();
  const cam = detectOscarCamQuality(item);
  const enrichedCats = [...new Set([...mapOscarToAflamCategories(item), ...mapOscarGenreTags(item.vod_class, item.area)])];
  return {
    inputUrl: url,
    pageUrl: url,
    watchUrl: url,
    title: item.vod_name,
    title_ar: item.vod_name,
    title_en: pickCleanEnglishTitle(item.vod_en),
    poster: item.pic || '',
    synopsis: text,
    synopsis_ar: text,
    synopsis_en: '',
    categories: enrichedCats,
    year: Number(item.year) || null,
    rating: pickOscarBestRating(item),
    isCamQuality: cam.isCamQuality,
    qualityBadge: cam.qualityBadge,
    isOscar: true,
    isAdult: isOscarAdultItem(item),
    oscar: { ...p, item, episodeName: ep.name || `#${p.epIndex + 1}`, episodePageUrl: ep.url },
    candidates,
  };
}

export async function resolveOscarCandidate(candidate, signal = null) {
  const r = await resolveOscarStream(candidate.url, signal);
  return { masterUrl: r.url, referer: r.referer };
}

/* --------------------------- معلومات وحفظ الملفات --------------------------- */

export function buildOscarInfoText(item) {
  const L = [];
  L.push(`العنوان: ${item.vod_name || ''}`);
  if (item.vod_sub) L.push(`الاسم البديل: ${item.vod_sub}`);
  if (item.vod_en) L.push(`الاسم الإنجليزي/المعرّف: ${item.vod_en}`);
  L.push(`المعرّف (vod_id): ${item.vod_id}`);
  L.push(`التصنيف: ${item.type_name || ''} (${item.category} — ${item.category_ar || ''})`);
  if (item.vod_class) L.push(`النوع الفني: ${item.vod_class}`);
  if (item.remarks) L.push(`الحالة/الملاحظات: ${item.remarks}`);
  if (item.year) L.push(`سنة الإنتاج: ${item.year}`);
  if (item.area) L.push(`المنطقة: ${item.area}`);
  if (item.lang) L.push(`اللغة: ${item.lang}`);
  if (item.score) L.push(`التقييم: ${item.score}${item.douban_score ? ` (Douban: ${item.douban_score})` : ''}`);
  if (item.director) L.push(`المخرج: ${item.director}`);
  if (item.actor) L.push(`الممثلون: ${item.actor}`);
  if (item.writer) L.push(`الكتابة: ${item.writer}`);
  if (item.pubdate) L.push(`تاريخ الإصدار: ${item.pubdate}`);
  if (item.total) L.push(`عدد الحلقات: ${item.total}`);
  if (item.duration) L.push(`المدة: ${item.duration}`);
  if (item.time) L.push(`آخر تحديث في الـ API: ${item.time}`);
  if (item.pic) L.push(`رابط البوستر: ${item.pic}`);
  if (item.douban_id) L.push(`Douban ID: ${item.douban_id}`);
  const sources = Array.isArray(item.sources) ? item.sources : [];
  L.push('');
  L.push(`عدد السيرفرات: ${sources.length}`);
  for (const s of sources) {
    L.push('');
    L.push(`[${s.name}] — ${s.episodes.length} حلقة/عنصر:`);
    s.episodes.forEach((ep, i) => {
      L.push(`  ${i + 1}. ${ep.name || '(بدون اسم)'} => ${ep.url}`);
    });
  }
  L.push('');
  L.push('القصة:');
  L.push(item.content || item.blurb || '(غير متوفر)');
  L.push('');
  return L.join('\n');
}

export async function writeOscarFiles(folder, item) {
  if (!folder || !item) return;
  await fsp.mkdir(folder, { recursive: true });
  await fsp.writeFile(path.join(folder, 'metadata.json'), JSON.stringify(item, null, 2), 'utf8');
  await fsp.writeFile(path.join(folder, 'info.txt'), '\uFEFF' + buildOscarInfoText(item), 'utf8');
  if (item.pic) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 30000);
      try {
        const res = await fetch(item.pic, {
          headers: { 'user-agent': OSCAR_UA, referer: new URL(item.pic).origin + '/' },
          signal: ctrl.signal,
        });
        if (res.ok) {
          const buf = Buffer.from(await res.arrayBuffer());
          if (buf.length) await fsp.writeFile(path.join(folder, 'poster.jpg'), buf);
        }
      } finally {
        clearTimeout(timer);
      }
    } catch {}
  }
}

/* ------------------- تجهيز عناصر قائمة الانتظار من الواجهة ------------------- */

export function pickOscarEpisodes(item, { sources = [], episodes = 'latest' } = {}) {
  const wanted = new Set(
    Array.isArray(sources) && sources.length ? sources : item.sources.map((s) => s.name),
  );
  const picks = [];
  for (const s of item.sources) {
    if (!wanted.has(s.name)) continue;
    let idxs;
    if (episodes === 'all') idxs = s.episodes.map((_, i) => i);
    else if (Array.isArray(episodes)) {
      idxs = [...new Set(episodes.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n < s.episodes.length))];
    } else idxs = s.episodes.length ? [s.episodes.length - 1] : [];
    for (const i of idxs) picks.push({ source: s.name, epIndex: i, epName: s.episodes[i].name || `#${i + 1}` });
  }
  return picks;
}

export function buildOscarQueueInputs(item, pickList, { baseOutDir = '', options = {} } = {}) {
  const baseOut = baseOutDir || process.cwd();
  const titleFolder = safeFolderName(`${item.vod_name || 'Oscar'} [${item.vod_id}]`);
  const targetDir = path.join(baseOut, 'Oscar TV', item.category || 'Other', titleFolder);
  const text = item.content || item.blurb || '';
  return pickList.map((p) => ({
    ...options,
    url: makeOscarUrl(item.vod_id, p.source, p.epIndex),
    title: item.vod_name,
    title_en: item.vod_en || '',
    seriesTitle: item.vod_name,
    synopsis: text,
    synopsis_ar: text,
    synopsis_en: '',
    categories: mapOscarToAflamCategories(item),
    poster: item.pic || '',
    epNum: p.epIndex + 1,
    serverId: 'auto',
    serverLabel: `Oscar TV — ${p.source}`,
    outDir: targetDir,
    name: `${safeFolderName(p.epName, 60)}_${p.source}`,
    nameTemplate: '',
    subMode: 'none',
  }));
}

/* --------------------- زاحف الأتمتة (Autopilot Crawler) --------------------- */

export const OSCAR_CRAWL_CATEGORIES = {
  'oscar-all': [6, 7, 11, 13, 15, 16, 36, 30, 29, 25],
  'oscar-movies': [6, 7, 8, 9, 10, 11, 12, 20],
  'oscar-series': [13, 14, 15, 16, 21, 22, 23, 24],
  'oscar-short-dramas': [36],
  'oscar-korean': [15],
  'oscar-chinese': [13],
  'oscar-western': [16],
  'oscar-anime': [29, 30, 31, 32, 33],
  'oscar-variety': [25, 26, 27, 28],
  'oscar-documentary': [20],
};

function oscarBucketFromItem(item) {
  const tid = Number(item.type_id) || 0;
  const tid1 = Number(item.type_id_1) || 0;
  if (tid === 36) return '';
  if (tid === 15) return 'asian-series';
  if (tid === 16) return 'foreign-series';
  if (tid === 20) return 'documentary-movies';
  if (tid1 === 1) return 'asian-movies';
  if (tid1 === 3) return 'tv-shows';
  if (tid1 === 4) return (item.episodeCount || 0) <= 1 ? 'anime-movies' : 'anime-series';
  return 'asian-series';
}

export async function crawlOscarCatalog({
  category = 'oscar-all',
  limit = 0,
  skipCam = false,
  maxPages = 50,
  signal = null,
  onProgress = null,
} = {}) {
  const catKey = OSCAR_CRAWL_CATEGORIES[category] ? category : 'oscar-all';
  const typeIds = OSCAR_CRAWL_CATEGORIES[catKey];
  const targetLimit = Math.max(0, Number(limit) || 0);
  const perTypeTarget = targetLimit > 0 ? Math.max(1, Math.ceil(targetLimit / typeIds.length)) : 0;
  const pageCap = targetLimit > 0
    ? Math.max(1, Math.min(maxPages, Math.ceil(perTypeTarget / 12) + 2))
    : Math.max(1, Math.min(100, Number(maxPages) || 50));

  const buckets = [];
  let fetchedTotal = 0;

  for (const tid of typeIds) {
    if (signal && signal.aborted) throw new Error('تم الإلغاء');
    const list = [];
    let pg = 1;
    let pagecount = 1;
    const perTypePageCap = typeIds.length > 1 ? Math.max(2, Math.ceil(pageCap / typeIds.length)) : pageCap;

    while (pg <= pagecount && pg <= perTypePageCap) {
      if (signal && signal.aborted) throw new Error('تم الإلغاء');
      const data = await oscarFetch({ ac: 'detail', t: tid, pg });
      pagecount = Math.max(1, Number(data.pagecount) || 1);
      const rawItems = Array.isArray(data.list) ? data.list : [];
      if (!rawItems.length) break;
      for (const raw of rawItems) {
        const norm = normalizeOscarItem(raw, { withSources: true });
        if (isOscarAdultItem(norm)) continue;
        if (!norm.sources.length) continue;
        if (skipCam && detectOscarCamQuality(norm).isCamQuality) continue;
        list.push({
          url: makeOscarWorkUrl(norm.vod_id),
          title: norm.vod_name,
          vodId: norm.vod_id,
          year: Number(norm.year) || 0,
          rating: pickOscarBestRating(norm) || 0,
          bucket: oscarBucketFromItem(norm),
          excerpt: norm.blurb || '',
        });
        fetchedTotal++;
        if (perTypeTarget > 0 && list.length >= perTypeTarget) break;
      }
      if (typeof onProgress === 'function') {
        onProgress({ fetchedCount: fetchedTotal, page: pg, pageCount: Math.min(pagecount, perTypePageCap), typeId: tid });
      }
      if (perTypeTarget > 0 && list.length >= perTypeTarget) break;
      pg++;
    }
    // Prioritize newest release year, then highest rating inside each bucket
    list.sort((a, b) => (b.year - a.year) || (b.rating - a.rating) || (b.vodId - a.vodId));
    buckets.push(list);
  }

  // Round-robin interleave across buckets so Oscar All stays balanced
  const items = [];
  const seen = new Set();
  const maxLen = buckets.reduce((m, b) => Math.max(m, b.length), 0);
  for (let i = 0; i < maxLen; i++) {
    for (const b of buckets) {
      const it = b[i];
      if (!it || seen.has(it.vodId)) continue;
      seen.add(it.vodId);
      items.push(it);
      if (targetLimit > 0 && items.length >= targetLimit) break;
    }
    if (targetLimit > 0 && items.length >= targetLimit) break;
  }

  return {
    items,
    total: items.length,
    category: catKey,
  };
}

export async function fetchOscarLatestReleases({
  limit = 25,
  skipCam = true,
  maxPages = 3,
  signal = null,
} = {}) {
  const maxItems = Math.max(1, Number(limit) || 25);
  const pageCap = Math.max(1, Math.min(10, Number(maxPages) || 3));
  const items = [];
  const seen = new Set();
  let pagesFetched = 0;

  for (let pg = 1; pg <= pageCap && items.length < maxItems; pg++) {
    if (signal && signal.aborted) throw new Error('تم الإلغاء');
    const data = await oscarFetch({ ac: 'detail', pg });
    pagesFetched++;
    const pagecount = Math.max(1, Number(data.pagecount) || 1);
    const rawItems = Array.isArray(data.list) ? data.list : [];
    if (!rawItems.length) break;

    for (const raw of rawItems) {
      const norm = normalizeOscarItem(raw, { withSources: true });
      if (isOscarAdultItem(norm)) continue;
      if (!norm.sources.length) continue;
      if (skipCam && detectOscarCamQuality(norm).isCamQuality) continue;
      if (seen.has(norm.vod_id)) continue;
      seen.add(norm.vod_id);
      items.push({
        url: makeOscarWorkUrl(norm.vod_id),
        title: norm.vod_name,
        vodId: norm.vod_id,
        year: Number(norm.year) || 0,
        rating: pickOscarBestRating(norm) || 0,
        bucket: oscarBucketFromItem(norm),
        excerpt: norm.blurb || '',
        updatedAt: norm.time || '',
      });
      if (items.length >= maxItems) break;
    }

    if (pg >= pagecount) break;
  }

  return {
    ok: true,
    source: 'oscar-latest',
    items,
    pagesFetched,
  };
}
