/**
 * lib/vidara-upload.mjs — عميل الرفع الرسمي لموقع Vidara (vidaraa.cc / api.vidara.so)
 * بدون أي مكتبات خارجية — رفع streaming مباشر بـ multipart/form-data مع حساب Content-Length بدقة.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

export const VIDARA_API_BASE = 'https://api.vidara.so/v1';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36';

async function apiGet(apiBase, endpoint, params = {}, signal = null) {
  const base = String(apiBase || VIDARA_API_BASE).replace(/\/+$/, '');
  const u = new URL(`${base}${endpoint}`);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, String(v));
  }
  let res;
  try {
    res = await fetch(u.href, {
      headers: { 'user-agent': UA, accept: 'application/json' },
      signal: signal || AbortSignal.timeout(20000),
    });
  } catch (e) {
    if (signal && signal.aborted) throw new Error('تم الإلغاء');
    throw new Error(`تعذّر الوصول إلى ${base} — قد يكون الدومين محجوباً على الشبكة الحالية (جرّب تفعيل VPN/WARP أو غيّر رابط API Base).`);
  }
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`Vidara API رد غير متوقع (${res.status}): ${text.slice(0, 180)}`);
  }
  if (!res.ok || (json.status && Number(json.status) >= 400)) {
    throw new Error(`Vidara API: ${json.msg || json.error || `HTTP ${res.status}`}`);
  }
  return json;
}

export async function getVidaraUserInfo(apiKey, { signal = null, apiBase = VIDARA_API_BASE } = {}) {
  const key = String(apiKey || '').trim();
  if (!key) throw new Error('أدخل مفتاح Vidara API Key أولاً');
  const data = await apiGet(apiBase, '/user/info', { api_key: key }, signal);
  return data.result || data;
}

export async function listVidaraFolders(apiKey, { signal = null, apiBase = VIDARA_API_BASE } = {}) {
  const key = String(apiKey || '').trim();
  if (!key) throw new Error('أدخل مفتاح Vidara API Key أولاً');
  const data = await apiGet(apiBase, '/folder/list', { api_key: key }, signal);
  const res = data.result || data;
  return Array.isArray(res.folders) ? res.folders : [];
}

export async function ensureVidaraFolder(apiKey, folderName, { signal = null, apiBase = VIDARA_API_BASE } = {}) {
  const name = String(folderName || '').trim();
  if (!name) return null;
  const folders = await listVidaraFolders(apiKey, { signal, apiBase });
  const targetLower = name.toLowerCase();
  const existing = folders.find((f) => f && String(f.name || '').trim().toLowerCase() === targetLower);
  if (existing && (existing.fld_id !== undefined || existing.code !== undefined)) {
    return existing.fld_id ?? existing.code;
  }
  const created = await apiGet(apiBase, '/folder/create', { api_key: apiKey, name }, signal);
  const res = created.result || created;
  return res.folder_id ?? res.fld_id ?? null;
}

export async function getVidaraUploadServer(apiKey, { signal = null, apiBase = VIDARA_API_BASE } = {}) {
  const key = String(apiKey || '').trim();
  if (!key) throw new Error('أدخل مفتاح Vidara API Key أولاً');
  const data = await apiGet(apiBase, '/upload/server', { api_key: key }, signal);
  const serverUrl = data.result && data.result.upload_server;
  if (!serverUrl) throw new Error('Vidara API: لم يتم إرجاع رابط سيرفر الرفع');
  return String(serverUrl).trim();
}

export async function renameVidaraVideo(apiKey, filecode, title, { signal = null, apiBase = VIDARA_API_BASE } = {}) {
  if (!filecode || !title) return null;
  return apiGet(apiBase, '/video/rename', { api_key: apiKey, filecode, title }, signal);
}

export async function moveVidaraVideo(apiKey, filecode, fldId, { signal = null, apiBase = VIDARA_API_BASE } = {}) {
  if (!filecode || !fldId) return null;
  return apiGet(apiBase, '/video/move', { api_key: apiKey, filecode, fld_id: fldId }, signal);
}

export async function remoteUploadUrlToVidara({
  apiKey,
  remoteUrl,
  title = '',
  folderId = '',
  folderName = '',
  signal = null,
  onLog = () => {},
  apiBase = VIDARA_API_BASE,
} = {}) {
  const key = String(apiKey || '').trim();
  const rUrl = String(remoteUrl || '').trim();
  if (!key) throw new Error('أدخل مفتاح Vidara API Key أولاً');
  if (!rUrl || !/^https?:\/\//i.test(rUrl)) throw new Error('رابط الفيديو عن بُعد غير صالح');

  onLog(`☁️ جاري طلب نسخ عن بُعد إلى Vidara (/upload/url)...`);
  const data = await apiGet(apiBase, '/upload/url', { api_key: key, url: rUrl }, signal);
  const resObj = (data && data.result && typeof data.result === 'object') ? data.result : data;
  const rawCode = String(
    (resObj && (resObj.filecode || resObj.code)) ||
      (data && (data.filecode || data.code)) ||
      '',
  ).trim();
  const rawUrl = String((resObj && resObj.url) || (data && data.url) || '').trim();
  const normalized = normalizeVidaraUrls(rawCode, rawUrl);
  if (!normalized.filecode) {
    throw new Error(`Vidara remote upload: لم يتم إرجاع filecode (${JSON.stringify(data).slice(0, 180)})`);
  }

  const cleanTitle = String(title || '').trim();
  if (cleanTitle) {
    try {
      await renameVidaraVideo(key, normalized.filecode, cleanTitle, { signal, apiBase });
    } catch (e) {
      onLog(`⚠ تعذّر تغيير الاسم على Vidara: ${e.message}`);
    }
  }

  let targetFldId = null;
  try {
    const fldStr = String(folderId || '').trim();
    if (fldStr === 'auto' && folderName) {
      targetFldId = await ensureVidaraFolder(key, folderName, { signal, apiBase });
    } else if (/^\d+$/.test(fldStr)) {
      targetFldId = Number(fldStr);
    }
    if (targetFldId) {
      await moveVidaraVideo(key, normalized.filecode, targetFldId, { signal, apiBase });
    }
  } catch (e) {
    onLog(`⚠ تعذّر نقل الفيديو للمجلد على Vidara: ${e.message}`);
  }

  onLog(`✅ تم النسخ عن بُعد إلى Vidara: ${normalized.watchUrl}`);
  return {
    ok: true,
    provider: 'vidara',
    remote: true,
    filecode: normalized.filecode,
    videoId: (resObj && resObj.video_id) ?? null,
    url: normalized.watchUrl,
    embedUrl: normalized.embedUrl,
    title: cleanTitle || (resObj && resObj.title) || rUrl,
    folderId: targetFldId,
    uploadedAt: Date.now(),
  };
}

export async function deleteVidaraVideo(apiKey, filecode, { signal = null, apiBase = VIDARA_API_BASE } = {}) {
  const key = String(apiKey || '').trim();
  const code = String(filecode || '').trim();
  if (!key) throw new Error('أدخل مفتاح Vidara API Key أولاً');
  if (!code) throw new Error('filecode مفقود للحذف من Vidara');
  let lastErr = null;
  let all404 = true;
  for (const endpoint of ['/video/delete', '/file/delete']) {
    try {
      await apiGet(apiBase, endpoint, { api_key: key, filecode: code }, signal);
      return { ok: true, filecode: code, endpointUsed: endpoint };
    } catch (e) {
      if (signal && signal.aborted) throw new Error('تم الإلغاء');
      lastErr = e;
      if (!/404|not found/i.test(String(e.message || ''))) {
        all404 = false;
        break;
      }
    }
  }
  if (all404 && lastErr) {
    const err = new Error('Vidara API لا يدعم الحذف التلقائي عبر هذا المسار (404)');
    err.endpointUnsupported = true;
    err.statusCode = 404;
    throw err;
  }
  throw lastErr || new Error(`تعذّر حذف الفيديو ${code} من Vidara`);
}

export async function listVidaraVideos(
  apiKey,
  {
    signal = null,
    apiBase = VIDARA_API_BASE,
    maxPages = 50,
    perPage = 100,
    onProgress = null,
  } = {},
) {
  const key = String(apiKey || '').trim();
  if (!key) throw new Error('أدخل مفتاح Vidara API Key أولاً');

  const endpoints = ['/video/list', '/file/list'];
  let chosenEndpoint = '';
  const byCode = new Map();
  let totalReported = null;

  const extractList = (json) => {
    const res = json && json.result !== undefined ? json.result : json;
    if (Array.isArray(res)) return { items: res, total: null };
    if (res && typeof res === 'object') {
      const items = res.videos || res.files || res.items || res.data || [];
      const total = Number(res.total ?? res.results_total ?? res.videos_total ?? json.total ?? 0) || null;
      return { items: Array.isArray(items) ? items : [], total };
    }
    return { items: [], total: null };
  };

  for (const ep of endpoints) {
    try {
      const first = await apiGet(apiBase, ep, { api_key: key, page: 1, per_page: perPage }, signal);
      const { items, total } = extractList(first);
      chosenEndpoint = ep;
      totalReported = total;
      for (const raw of items) {
        if (!raw || typeof raw !== 'object') continue;
        const norm = normalizeVidaraUrls(raw.filecode || raw.code || raw.id || '', raw.url || raw.embed_url || '');
        if (!norm.filecode || byCode.has(norm.filecode)) continue;
        byCode.set(norm.filecode, {
          filecode: norm.filecode,
          title: String(raw.title || raw.name || raw.filename || norm.filecode).trim(),
          folderId: raw.fld_id ?? raw.folder_id ?? null,
          embedUrl: norm.embedUrl,
          watchUrl: norm.watchUrl,
          size: Number(raw.size ?? raw.file_size ?? 0) || 0,
          length: Number(raw.length ?? raw.duration ?? 0) || 0,
          status: String(raw.status || 'ready').toLowerCase(),
          uploadedAt: raw.uploaded_at || raw.created_at || raw.uploaded || '',
          thumb: String(raw.thumbnail || raw.thumb || raw.splash_img || raw.single_img || '').trim(),
        });
      }
      if (onProgress) onProgress({ page: 1, fetched: byCode.size, total: totalReported });

      if (items.length >= perPage) {
        for (let page = 2; page <= maxPages; page++) {
          if (signal && signal.aborted) throw new Error('تم الإلغاء');
          await new Promise((resolve, reject) => {
            const t = setTimeout(() => {
              if (signal && typeof signal.removeEventListener === 'function') signal.removeEventListener('abort', onAbort);
              resolve();
            }, 250);
            const onAbort = () => {
              clearTimeout(t);
              reject(new Error('تم الإلغاء'));
            };
            if (signal && typeof signal.addEventListener === 'function') signal.addEventListener('abort', onAbort, { once: true });
          });
          const next = await apiGet(apiBase, ep, { api_key: key, page, per_page: perPage }, signal);
          const { items: moreItems, total: moreTotal } = extractList(next);
          if (moreTotal && !totalReported) totalReported = moreTotal;
          if (!moreItems.length) break;
          let addedThisPage = 0;
          for (const raw of moreItems) {
            if (!raw || typeof raw !== 'object') continue;
            const norm = normalizeVidaraUrls(raw.filecode || raw.code || raw.id || '', raw.url || raw.embed_url || '');
            if (!norm.filecode || byCode.has(norm.filecode)) continue;
            byCode.set(norm.filecode, {
              filecode: norm.filecode,
              title: String(raw.title || raw.name || raw.filename || norm.filecode).trim(),
              folderId: raw.fld_id ?? raw.folder_id ?? null,
              embedUrl: norm.embedUrl,
              watchUrl: norm.watchUrl,
              size: Number(raw.size ?? raw.file_size ?? 0) || 0,
              length: Number(raw.length ?? raw.duration ?? 0) || 0,
              status: String(raw.status || 'ready').toLowerCase(),
              uploadedAt: raw.uploaded_at || raw.created_at || raw.uploaded || '',
              thumb: String(raw.thumbnail || raw.thumb || raw.splash_img || raw.single_img || '').trim(),
            });
            addedThisPage++;
          }
          if (onProgress) onProgress({ page, fetched: byCode.size, total: totalReported });
          if (moreItems.length < perPage || addedThisPage === 0) break;
        }
      }
      break;
    } catch (e) {
      if (signal && signal.aborted) throw new Error('تم الإلغاء');
      if (ep === endpoints[endpoints.length - 1]) throw e;
    }
  }

  return {
    ok: true,
    videos: [...byCode.values()],
    total: totalReported && totalReported > byCode.size ? totalReported : byCode.size,
    endpointUsed: chosenEndpoint,
  };
}

function contentTypeForExt(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.mp4') return 'video/mp4';
  if (ext === '.mkv') return 'video/x-matroska';
  if (ext === '.ts') return 'video/mp2t';
  if (ext === '.webm') return 'video/webm';
  return 'application/octet-stream';
}

function sanitizeHeaderFilename(name) {
  // Always keep Content-Disposition filename ASCII-safe so servers that decode it as Latin-1
  // never turn UTF-8 Arabic bytes into mojibake (the real UTF-8 title is set via /video/rename).
  const raw = String(name || 'video.mp4');
  const ext = path.extname(raw).replace(/[^a-zA-Z0-9.]/g, '').toLowerCase() || '.mp4';
  const stem = path.basename(raw, path.extname(raw))
    .replace(/[^\x20-\x7E]/g, '')
    .replace(/["\r\n\\/:*?<>|]/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  const safeStem = stem.length >= 2 ? stem.slice(0, 80) : 'video';
  return `${safeStem}${ext}`;
}

function multipartUploadStream({ uploadUrl, apiKey, filePath, fileSize, signal, onProgress }) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      reject(new Error('تم الإلغاء'));
      return;
    }

    const boundary = `----VidaraBoundary${randomBytes(12).toString('hex')}`;
    const safeName = sanitizeHeaderFilename(path.basename(filePath));
    const mime = contentTypeForExt(filePath);

    const textPart = (fieldName, value) =>
      `--${boundary}\r\nContent-Disposition: form-data; name="${fieldName}"\r\n\r\n${value}\r\n`;

    const prefixBuf = Buffer.from(
      textPart('api_key', apiKey) +
        textPart('key', apiKey) +
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${safeName}"\r\nContent-Type: ${mime}\r\n\r\n`,
      'utf8',
    );
    const suffixBuf = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
    const contentLength = prefixBuf.length + fileSize + suffixBuf.length;

    let target;
    try {
      target = new URL(uploadUrl);
    } catch (e) {
      reject(new Error(`رابط سيرفر الرفع غير صالح: ${uploadUrl}`));
      return;
    }
    const transport = target.protocol === 'https:' ? https : http;

    const req = transport.request(
      target,
      {
        method: 'POST',
        headers: {
          'user-agent': UA,
          accept: 'application/json, text/plain, */*',
          'content-type': `multipart/form-data; boundary=${boundary}`,
          'content-length': contentLength,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8');
          if (res.statusCode < 200 || res.statusCode >= 300) {
            reject(new Error(`Vidara upload HTTP ${res.statusCode}: ${body.slice(0, 240)}`));
            return;
          }
          let json;
          try {
            json = JSON.parse(body);
          } catch {
            reject(new Error(`Vidara upload رد غير متوقع: ${body.slice(0, 240)}`));
            return;
          }
          resolve(json);
        });
        res.on('error', reject);
      },
    );

    const fileStream = fs.createReadStream(filePath, { highWaterMark: 256 * 1024 });
    let finished = false;
    let watchdog = null;
    const armWatchdog = (ms, label) => {
      if (watchdog) clearTimeout(watchdog);
      watchdog = setTimeout(() => {
        if (finished) return;
        finished = true;
        fileStream.destroy();
        req.destroy();
        if (signal) signal.removeEventListener('abort', onAbort);
        reject(new Error(`Vidara upload timed out (no response — ${label})`));
      }, ms);
    };
    const onAbort = () => {
      if (finished) return;
      finished = true;
      if (watchdog) { clearTimeout(watchdog); watchdog = null; }
      fileStream.destroy();
      req.destroy();
      reject(new Error('تم الإلغاء'));
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    const cleanup = () => {
      finished = true;
      if (watchdog) { clearTimeout(watchdog); watchdog = null; }
      if (signal) signal.removeEventListener('abort', onAbort);
    };
    armWatchdog(120_000, 'upload stream idle');

    req.on('error', (err) => {
      fileStream.destroy();
      if (finished) return;
      cleanup();
      reject(err);
    });
    fileStream.on('error', (err) => {
      req.destroy();
      if (finished) return;
      cleanup();
      reject(err);
    });

    const t0 = Date.now();
    let uploadedBytes = 0;
    let lastEmit = 0;
    const samples = [];

    const emitProgress = (force = false) => {
      if (!onProgress) return;
      const now = Date.now();
      if (!force && now - lastEmit < 250) return;
      lastEmit = now;
      samples.push({ t: now, bytes: uploadedBytes });
      while (samples.length > 2 && now - samples[0].t > 5000) samples.shift();
      let speed = 0;
      if (samples.length >= 2) {
        const dt = Math.max(0.05, (now - samples[0].t) / 1000);
        speed = Math.max(0, uploadedBytes - samples[0].bytes) / dt;
      } else {
        speed = uploadedBytes / Math.max(0.001, (now - t0) / 1000);
      }
      const remaining = Math.max(0, fileSize - uploadedBytes);
      onProgress({
        stage: 'upload',
        bytes: uploadedBytes,
        totalBytes: fileSize,
        done: uploadedBytes,
        total: fileSize,
        percent: fileSize > 0 ? Math.min(100, (uploadedBytes / fileSize) * 100) : 0,
        speed,
        eta: speed > 0 ? remaining / speed : 0,
      });
    };

    req.write(prefixBuf);
    fileStream.on('data', (chunk) => {
      uploadedBytes += chunk.length;
      armWatchdog(120_000, 'upload stream idle');
      emitProgress(false);
    });
    fileStream.on('end', () => {
      emitProgress(true);
      armWatchdog(300_000, 'waiting for server finalization');
      req.end(suffixBuf);
    });
    fileStream.pipe(req, { end: false });
    req.on('close', cleanup);
  });
}

export function normalizeVidaraUrls(rawCode, rawUrl = '') {
  const unwrap = (v) => {
    let s = String(v || '').trim();
    while (true) {
      const m = s.match(/^https?:\/\/[^/]+\/(?:e|v|embed)\/(https?:\/\/.+)$/i);
      if (!m) break;
      s = m[1];
    }
    return s;
  };
  const candidate = unwrap(rawUrl) || unwrap(rawCode);
  let filecode = unwrap(rawCode);
  let origin = 'https://vidara.to';

  const extractFromUrl = (u) => {
    try {
      const parsed = new URL(u);
      const m = parsed.pathname.match(/^\/(?:e|v|embed)\/([A-Za-z0-9_-]+)/i);
      if (m) {
        return { origin: parsed.origin, code: m[1] };
      }
    } catch {}
    return null;
  };

  const fromUrl = extractFromUrl(candidate) || extractFromUrl(filecode);
  if (fromUrl) {
    origin = fromUrl.origin;
    filecode = fromUrl.code;
  } else {
    filecode = filecode.replace(/^\/+|\/+$/g, '').split(/[/?#]/)[0] || '';
  }

  return {
    filecode,
    watchUrl: filecode ? `${origin}/v/${filecode}` : '',
    embedUrl: filecode ? `${origin}/e/${filecode}` : '',
  };
}

export async function uploadFileToVidara({
  apiKey,
  filePath,
  title = '',
  folderId = '',
  folderName = '',
  signal = null,
  onProgress = null,
  onLog = () => {},
  apiBase = VIDARA_API_BASE,
} = {}) {
  const key = String(apiKey || '').trim();
  if (!key) throw new Error('أدخل مفتاح Vidara API Key أولاً');
  if (!filePath) throw new Error('مسار الملف فارغ');
  const st = await fsp.stat(filePath);
  if (!st.isFile() || st.size <= 0) throw new Error('ملف الفيديو غير صالح أو فارغ');

  onLog('☁️ جاري جلب سيرفر الرفع من Vidara...');
  const uploadUrl = await getVidaraUploadServer(key, { signal, apiBase });

  onLog(`☁️ بدء رفع الملف إلى Vidara (${(st.size / (1024 * 1024)).toFixed(1)} MB)...`);
  const resp = await multipartUploadStream({
    uploadUrl,
    apiKey: key,
    filePath,
    fileSize: st.size,
    signal,
    onProgress,
  });

  const payload = resp.result && typeof resp.result === 'object' ? resp.result : resp;
  const rawFilecode = String(payload.filecode || payload.code || '').trim();
  const videoId = payload.video_id ?? null;
  if (!rawFilecode && !payload.url) {
    throw new Error(`Vidara upload: لم يتم إرجاع filecode (${JSON.stringify(resp).slice(0, 200)})`);
  }
  const normalized = normalizeVidaraUrls(rawFilecode, payload.url || '');
  const filecode = normalized.filecode;
  const watchUrl = normalized.watchUrl;
  const embedUrl = normalized.embedUrl;
  if (!filecode) {
    throw new Error(`Vidara upload: تعذّر استخراج filecode صالح (${JSON.stringify(resp).slice(0, 200)})`);
  }

  // تحسينات ما بعد الرفع (إعادة التسمية + النقل لمجلد)
  const cleanTitle = String(title || '').trim();
  if (cleanTitle) {
    try {
      await renameVidaraVideo(key, filecode, cleanTitle, { signal, apiBase });
    } catch (e) {
      onLog(`⚠ تعذّر تغيير الاسم على Vidara: ${e.message}`);
    }
  }

  let targetFldId = null;
  try {
    const fldStr = String(folderId || '').trim();
    if (fldStr === 'auto' && folderName) {
      targetFldId = await ensureVidaraFolder(key, folderName, { signal, apiBase });
    } else if (/^\d+$/.test(fldStr)) {
      targetFldId = Number(fldStr);
    }
    if (targetFldId) {
      await moveVidaraVideo(key, filecode, targetFldId, { signal, apiBase });
    }
  } catch (e) {
    onLog(`⚠ تعذّر نقل الفيديو للمجلد على Vidara: ${e.message}`);
  }

  onLog(`✅ تم الرفع على Vidara: ${watchUrl}`);
  return {
    ok: true,
    filecode,
    videoId,
    url: watchUrl,
    embedUrl,
    title: cleanTitle || payload.title || path.basename(filePath),
    folderId: targetFldId,
    uploadedAt: Date.now(),
  };
}
