/**
 * lib/voe-upload.mjs — عميل الرفع الرسمي لموقع VOE.sx (voe.sx/api)
 * بدون أي مكتبات خارجية — رفع streaming مباشر بـ multipart/form-data مع حساب Content-Length بدقة.
 * يُستخدم كسيرفر أساسي أو كبديل تلقائي فوري عند امتلاء حد Vidara اليومي (400/day أو HTTP 429).
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

export const VOE_API_BASE = 'https://voe.sx/api';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36';

export function normalizeVoeUrls(rawCode, rawUrl = '') {
  let code = String(rawCode || '').trim();
  let origin = 'https://voe.sx';

  const extractFromUrl = (u) => {
    try {
      const parsed = new URL(String(u || '').trim());
      if (/voe/i.test(parsed.hostname)) origin = parsed.origin;
      const m = parsed.pathname.match(/^\/(?:e|embed)\/([A-Za-z0-9_-]+)/i)
        || parsed.pathname.match(/^\/([A-Za-z0-9_-]+)/i);
      if (m && m[1] && !/^(?:api|upload|account|file|folder)$/i.test(m[1])) {
        return { origin, code: m[1] };
      }
    } catch {}
    return null;
  };

  const fromUrl = extractFromUrl(rawUrl) || extractFromUrl(code);
  if (fromUrl) {
    origin = fromUrl.origin;
    code = fromUrl.code;
  } else {
    code = code.replace(/^\/+|\/+$/g, '').split(/[/?#]/)[0] || '';
  }

  return {
    filecode: code,
    watchUrl: code ? `${origin}/${code}` : '',
    embedUrl: code ? `${origin}/e/${code}` : '',
  };
}

async function apiGet(apiBase, endpoint, params = {}, signal = null) {
  const base = String(apiBase || VOE_API_BASE).replace(/\/+$/, '');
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
    throw new Error(`تعذّر الوصول إلى ${base}: ${e.message || e}`);
  }
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`VOE API رد غير متوقع (${res.status}): ${text.slice(0, 180)}`);
  }
  if (!res.ok || json.success === false || (json.status && Number(json.status) >= 400)) {
    throw new Error(`VOE API: ${json.message || json.msg || json.error || `HTTP ${res.status}`}`);
  }
  return json;
}

export async function getVoeAccountInfo(apiKey, { signal = null, apiBase = VOE_API_BASE } = {}) {
  const key = String(apiKey || '').trim();
  if (!key) throw new Error('أدخل مفتاح VOE API Key أولاً');
  const data = await apiGet(apiBase, '/account/info', { key }, signal);
  return data.result || data;
}

export async function getVoeUploadServer(apiKey, { signal = null, apiBase = VOE_API_BASE } = {}) {
  const key = String(apiKey || '').trim();
  if (!key) throw new Error('أدخل مفتاح VOE API Key أولاً');
  const data = await apiGet(apiBase, '/upload/server', { key }, signal);
  const res = data.result;
  const serverUrl = typeof res === 'string'
    ? res
    : (res && (res.upload_server || res.url)) || '';
  if (!serverUrl) throw new Error('VOE API: لم يتم إرجاع رابط سيرفر الرفع');
  return String(serverUrl).trim();
}

export async function renameVoeVideo(apiKey, filecode, title, { signal = null, apiBase = VOE_API_BASE } = {}) {
  if (!filecode || !title) return null;
  return apiGet(apiBase, '/file/rename', { key: apiKey, file_code: filecode, title }, signal);
}

export async function listVoeVideos(
  apiKey,
  {
    signal = null,
    apiBase = VOE_API_BASE,
    maxPages = 50,
    perPage = 100,
    onProgress = null,
  } = {},
) {
  const key = String(apiKey || '').trim();
  if (!key) throw new Error('أدخل مفتاح VOE API Key أولاً');

  const byCode = new Map();
  let totalReported = null;

  for (let page = 1; page <= maxPages; page++) {
    if (signal && signal.aborted) throw new Error('تم الإلغاء');
    if (page >= 2) {
      await new Promise((resolve, reject) => {
        const onAbort = () => {
          clearTimeout(t);
          reject(new Error('تم الإلغاء'));
        };
        const t = setTimeout(() => {
          if (signal && typeof signal.removeEventListener === 'function') {
            signal.removeEventListener('abort', onAbort);
          }
          resolve();
        }, 250);
        if (signal && typeof signal.addEventListener === 'function') {
          signal.addEventListener('abort', onAbort, { once: true });
        }
      });
    }

    const json = await apiGet(apiBase, '/file/list', { key, page, per_page: perPage }, signal);
    const resObj = (json && json.result && typeof json.result === 'object') ? json.result : json;
    const items = Array.isArray(resObj)
      ? resObj
      : (Array.isArray(resObj.data) ? resObj.data : (Array.isArray(resObj.files) ? resObj.files : []));
    const lastPage = Number(resObj && resObj.last_page) || 1;
    const total = Number(resObj && (resObj.total ?? resObj.results_total)) || null;
    if (total && !totalReported) totalReported = total;

    let added = 0;
    for (const raw of items) {
      if (!raw || typeof raw !== 'object') continue;
      const norm = normalizeVoeUrls(raw.file_code || raw.filecode || raw.code || '', raw.embed_url || raw.link || raw.url || '');
      if (!norm.filecode || byCode.has(norm.filecode)) continue;
      byCode.set(norm.filecode, {
        filecode: norm.filecode,
        title: String(raw.title || raw.name || raw.file_title || norm.filecode).trim(),
        embedUrl: norm.embedUrl,
        watchUrl: norm.watchUrl,
        size: Number(raw.size ?? raw.file_size ?? 0) || 0,
        length: Number(raw.length ?? raw.duration ?? 0) || 0,
        status: String(raw.status || 'ready').toLowerCase(),
        uploadedAt: raw.uploaded || raw.created_at || '',
        thumb: String(raw.thumbnail || raw.thumb || raw.splash_img || raw.single_img || '').trim(),
      });
      added++;
    }
    if (onProgress) onProgress({ page, fetched: byCode.size, total: totalReported || byCode.size });
    const hasLastPage = resObj && resObj.last_page !== undefined && resObj.last_page !== null;
    if (page >= lastPage || added === 0 || (!hasLastPage && items.length < perPage)) break;
  }

  return {
    ok: true,
    videos: [...byCode.values()],
    total: totalReported && totalReported > byCode.size ? totalReported : byCode.size,
  };
}

export async function remoteUploadUrlToVoe({
  apiKey,
  remoteUrl,
  title = '',
  folderId = '',
  signal = null,
  onLog = () => {},
  apiBase = VOE_API_BASE,
} = {}) {
  const key = String(apiKey || '').trim();
  const rUrl = String(remoteUrl || '').trim();
  if (!key) throw new Error('أدخل مفتاح VOE API Key أولاً');
  if (!rUrl || !/^https?:\/\//i.test(rUrl)) throw new Error('رابط الفيديو عن بُعد غير صالح');

  const params = { key, url: rUrl };
  if (/^\d+$/.test(String(folderId || '').trim())) params.folder_id = String(folderId).trim();

  onLog('☁️ جاري طلب نسخ عن بُعد إلى VOE (/upload/url)...');
  const data = await apiGet(apiBase, '/upload/url', params, signal);
  const resObj = (data && data.result && typeof data.result === 'object') ? data.result : data;
  const rawCode = String(
    (resObj && (resObj.file_code || resObj.filecode || resObj.code)) ||
      (data && (data.file_code || data.filecode)) ||
      '',
  ).trim();
  const rawUrl = String((resObj && resObj.url) || (data && data.url) || '').trim();
  const normalized = normalizeVoeUrls(rawCode, rawUrl);
  if (!normalized.filecode) {
    throw new Error(`VOE remote upload: لم يتم إرجاع file_code فوري (${JSON.stringify(data).slice(0, 160)})`);
  }

  const cleanTitle = String(title || '').trim();
  if (cleanTitle) {
    try {
      await renameVoeVideo(key, normalized.filecode, cleanTitle, { signal, apiBase });
    } catch (e) {
      onLog(`⚠ تعذّر تغيير الاسم على VOE: ${e.message}`);
    }
  }
  return {
    ok: true,
    provider: 'voe',
    remote: true,
    filecode: normalized.filecode,
    url: normalized.watchUrl,
    embedUrl: normalized.embedUrl,
    title: cleanTitle || rUrl,
    uploadedAt: Date.now(),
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
  // never turn UTF-8 Arabic bytes into mojibake (the real UTF-8 title is set via /file/rename).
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

function multipartUploadStream({ uploadUrl, apiKey, filePath, fileSize, folderId = '', signal, onProgress }) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      reject(new Error('تم الإلغاء'));
      return;
    }

    const boundary = `----VoeBoundary${randomBytes(12).toString('hex')}`;
    const safeName = sanitizeHeaderFilename(path.basename(filePath));
    const mime = contentTypeForExt(filePath);

    const textPart = (fieldName, value) =>
      `--${boundary}\r\nContent-Disposition: form-data; name="${fieldName}"\r\n\r\n${value}\r\n`;

    const folderPart = /^\d+$/.test(String(folderId || '').trim())
      ? textPart('folder_id', String(folderId).trim())
      : '';

    const prefixBuf = Buffer.from(
      textPart('key', apiKey) +
        folderPart +
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${safeName}"\r\nContent-Type: ${mime}\r\n\r\n`,
      'utf8',
    );
    const suffixBuf = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
    const contentLength = prefixBuf.length + fileSize + suffixBuf.length;

    let target;
    try {
      target = new URL(uploadUrl);
    } catch {
      reject(new Error(`رابط سيرفر رفع VOE غير صالح: ${uploadUrl}`));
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
            reject(new Error(`VOE upload HTTP ${res.statusCode}: ${body.slice(0, 240)}`));
            return;
          }
          let json;
          try {
            json = JSON.parse(body);
          } catch {
            reject(new Error(`VOE upload رد غير متوقع: ${body.slice(0, 240)}`));
            return;
          }
          if (json.success === false) {
            reject(new Error(`VOE upload: ${json.message || json.msg || 'فشل الرفع'}`));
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
        reject(new Error(`VOE upload timed out (no response — ${label})`));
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
        provider: 'voe',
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

export async function uploadFileToVoe({
  apiKey,
  filePath,
  title = '',
  folderId = '',
  signal = null,
  onProgress = null,
  onLog = () => {},
  apiBase = VOE_API_BASE,
} = {}) {
  const key = String(apiKey || '').trim();
  if (!key) throw new Error('أدخل مفتاح VOE API Key أولاً');
  if (!filePath) throw new Error('مسار الملف فارغ');
  const st = await fsp.stat(filePath);
  if (!st.isFile() || st.size <= 0) throw new Error('ملف الفيديو غير صالح أو فارغ');

  onLog('☁️ جاري جلب سيرفر الرفع من VOE.sx...');
  const uploadUrl = await getVoeUploadServer(key, { signal, apiBase });

  onLog(`☁️ بدء رفع الملف إلى VOE.sx (${(st.size / (1024 * 1024)).toFixed(1)} MB)...`);
  const resp = await multipartUploadStream({
    uploadUrl,
    apiKey: key,
    filePath,
    fileSize: st.size,
    folderId,
    signal,
    onProgress,
  });

  const fileObj = (resp.file && typeof resp.file === 'object') ? resp.file : null;
  const resObj = (resp.result && typeof resp.result === 'object') ? resp.result : null;
  const rawCode = String(
    (fileObj && (fileObj.file_code || fileObj.filecode)) ||
      (resObj && (resObj.file_code || resObj.filecode)) ||
      resp.file_code ||
      resp.filecode ||
      '',
  ).trim();
  const rawUrl = String((fileObj && fileObj.url) || (resObj && resObj.url) || resp.url || '').trim();
  const normalized = normalizeVoeUrls(rawCode, rawUrl);
  if (!normalized.filecode) {
    throw new Error(`VOE upload: لم يتم إرجاع file_code (${JSON.stringify(resp).slice(0, 200)})`);
  }

  const cleanTitle = String(title || '').trim();
  if (cleanTitle) {
    try {
      await renameVoeVideo(key, normalized.filecode, cleanTitle, { signal, apiBase });
    } catch (e) {
      onLog(`⚠ تعذّر تغيير الاسم على VOE: ${e.message}`);
    }
  }

  onLog(`✅ تم الرفع على VOE.sx: ${normalized.watchUrl}`);
  return {
    ok: true,
    provider: 'voe',
    filecode: normalized.filecode,
    videoId: (fileObj && fileObj.id) ?? null,
    url: normalized.watchUrl,
    embedUrl: normalized.embedUrl,
    title: cleanTitle || (fileObj && fileObj.file_title) || path.basename(filePath),
    uploadedAt: Date.now(),
  };
}
