/**
 * lib/library.mjs — إدارة المكتبة المحلية، البث عبر HTTP Range، أدوات الترجمة، الصور المصغرة، وقوائم .m3u
 * بدون أي مكتبات خارجية.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const MEDIA_EXTS = new Set(['.mp4', '.ts', '.mkv', '.webm', '.mp3', '.m4a']);
const SUB_EXTS = new Set(['.vtt', '.srt']);
const SKIP_DIRS = new Set(['lib', 'tools', 'node_modules', '.git', '.uploads']);

const MIME_MAP = {
  '.mp4': 'video/mp4',
  '.ts': 'video/mp2t',
  '.mkv': 'video/x-matroska',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
};

const AD_PATTERNS = [
  /ترجمة\s*(?:موقع|وتعديل|وتنسيق)/i,
  /تمت\s*الترجمة/i,
  /تعديل\s*وتنسيق/i,
  /deep-drama/i,
  /https?:\/\//i,
  /\bwww\./i,
  /t\.me\//i,
  /facebook\.com/i,
  /instagram\.com/i,
  /twitter\.com|x\.com\//i,
  /subscene|opensubtitles|yifysubtitles/i,
  /اشترك(?:وا)?\s*(?:في|بال)?\s*(?:القناة|الموقع|التليجرام)/i,
];

/* -------------------------- أدوات الترجمة -------------------------- */

export function srtToVtt(srtText) {
  const src = String(srtText || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (/^\s*WEBVTT\b/i.test(src)) return src;
  const converted = src.replace(
    /(\d{2}:\d{2}:\d{2}),(\d{3})\s*-->\s*(\d{2}:\d{2}:\d{2}),(\d{3})/g,
    '$1.$2 --> $3.$4',
  );
  return 'WEBVTT\n\n' + converted.trim() + '\n';
}

function tsToMs(str) {
  const clean = str.trim().replace(',', '.');
  const parts = clean.split(':');
  let h = 0, m = 0, s = 0;
  if (parts.length === 3) {
    h = Number(parts[0]);
    m = Number(parts[1]);
    s = Number(parts[2]);
  } else if (parts.length === 2) {
    m = Number(parts[0]);
    s = Number(parts[1]);
  }
  return Math.round((h * 3600 + m * 60 + s) * 1000);
}

function msToTs(ms, sep = ',') {
  const clamped = Math.max(0, Math.round(ms));
  const h = Math.floor(clamped / 3600000);
  const m = Math.floor((clamped % 3600000) / 60000);
  const s = Math.floor((clamped % 60000) / 1000);
  const milli = clamped % 1000;
  return (
    String(h).padStart(2, '0') +
    ':' +
    String(m).padStart(2, '0') +
    ':' +
    String(s).padStart(2, '0') +
    sep +
    String(milli).padStart(3, '0')
  );
}

export function shiftSubtitleTimestamps(text, offsetMs = 0) {
  const delta = Number(offsetMs) || 0;
  if (!delta) return String(text || '');
  const src = String(text || '').replace(/^\uFEFF/, '');
  const isVtt = /^\s*WEBVTT\b/i.test(src);
  const sep = isVtt ? '.' : ',';
  return src.replace(
    /(\d{1,2}:\d{2}(?::\d{2})?[.,]\d{3})\s*-->\s*(\d{1,2}:\d{2}(?::\d{2})?[.,]\d{3})/g,
    (_, a, b) => `${msToTs(tsToMs(a) + delta, sep)} --> ${msToTs(tsToMs(b) + delta, sep)}`,
  );
}

export function cleanArabicSubtitle(text, { fixRtl = true, removeAds = true } = {}) {
  const src = String(text || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const isVtt = /^\s*WEBVTT\b/i.test(src);
  const blocks = src.split(/\n{2,}/);
  const out = [];
  let idx = 1;

  for (const raw of blocks) {
    const lines = raw.split('\n').map((l) => l.trimEnd());
    if (!lines.length) continue;
    const head = lines[0].trim();
    if (isVtt && /^(WEBVTT|NOTE|STYLE|REGION)\b/i.test(head)) {
      if (/^WEBVTT\b/i.test(head)) out.push(raw.trim());
      continue;
    }
    const tsIdx = lines.findIndex((l) => l.includes('-->'));
    if (tsIdx === -1) continue;

    const bodyLines = lines
      .slice(tsIdx + 1)
      .map((l) => l.trim())
      .filter(Boolean);
    if (!bodyLines.length) continue;

    const joined = bodyLines.join(' ');
    if (removeAds && AD_PATTERNS.some((re) => re.test(joined))) continue;

    const fixedLines = bodyLines.map((ln) => {
      if (!fixRtl) return ln;
      const clean = ln.replace(/\u200F|\u200E/g, '');
      // إضافة علامة الاتجاه من اليمين لليسار للسطور التي تحتوي على حروف عربية
      return /[\u0600-\u06FF]/.test(clean) ? `\u200F${clean}` : clean;
    });

    if (isVtt) {
      out.push(`${lines[tsIdx].trim()}\n${fixedLines.join('\n')}`);
    } else {
      out.push(`${idx++}\n${lines[tsIdx].trim()}\n${fixedLines.join('\n')}`);
    }
  }
  return out.join('\n\n') + (out.length ? '\n' : '');
}

/* -------------------------- الصور المصغرة وقائمة M3U -------------------------- */

export function generateThumbnail(ffmpegPath, videoPath, thumbPath) {
  if (!ffmpegPath) return Promise.resolve(false);
  const attempt = (ss) =>
    new Promise((resolve) => {
      let settled = false;
      const done = (val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(val);
      };
      const child = spawn(
        ffmpegPath,
        ['-y', '-hide_banner', '-loglevel', 'error', '-ss', ss, '-i', videoPath, '-vframes', '1', '-vf', 'scale=480:-1', '-q:v', '4', thumbPath],
        { stdio: 'ignore' },
      );
      const timer = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch {}
        done(false);
      }, 30000);
      child.on('error', () => done(false));
      child.on('close', (code) => done(code === 0 && fs.existsSync(thumbPath)));
    });
  return attempt('00:00:08').then((ok) => (ok ? true : attempt('00:00:01')));
}

export async function generateM3uPlaylist(folderPath) {
  const entries = await fsp.readdir(folderPath, { withFileTypes: true });
  const files = entries
    .filter((e) => e.isFile() && MEDIA_EXTS.has(path.extname(e.name).toLowerCase()))
    .map((e) => e.name)
    .sort((a, b) => a.localeCompare(b, 'ar', { numeric: true }));
  if (!files.length) throw new Error('لا توجد ملفات فيديو أو صوت في هذا المجلد');
  const m3uPath = path.join(folderPath, 'playlist.m3u');
  const lines = ['#EXTM3U'];
  for (const f of files) {
    lines.push(`#EXTINF:-1,${path.basename(f, path.extname(f))}`);
    lines.push(f);
  }
  await fsp.writeFile(m3uPath, '\uFEFF' + lines.join('\n') + '\n', 'utf8');
  return { path: m3uPath, count: files.length };
}

/* -------------------------- مسح المكتبة المحلية -------------------------- */

export async function scanLibrary(rootDir, { watchProgress = {} } = {}) {
  const items = [];
  const folderMap = new Map();
  const root = path.resolve(rootDir);

  async function walk(dir, depth) {
    if (depth > 3) return;
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }

    const mediaFiles = [];
    const subFiles = [];
    let thumbFile = null;

    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name.toLowerCase()) || e.name.endsWith('.parts')) continue;
        await walk(full, depth + 1);
      } else if (e.isFile()) {
        const ext = path.extname(e.name).toLowerCase();
        if (MEDIA_EXTS.has(ext)) mediaFiles.push({ name: e.name, full, ext });
        else if (SUB_EXTS.has(ext)) subFiles.push({ name: e.name, full, ext });
        else if (e.name.toLowerCase() === 'thumb.jpg') thumbFile = full;
      }
    }

    if (!mediaFiles.length) return;
    const folderName = path.basename(dir);
    for (const mf of mediaFiles) {
      let st;
      try { st = await fsp.stat(mf.full); } catch { continue; }
      const baseName = path.basename(mf.name, mf.ext).toLowerCase();
      const matchingSubs = subFiles
        .filter((s) => s.name.toLowerCase().startsWith(baseName) || mediaFiles.length === 1)
        .map((s) => ({ name: s.name, path: s.full, ext: s.ext }));
      const prog = watchProgress[mf.full] || null;
      const item = {
        path: mf.full,
        name: mf.name,
        title: path.basename(mf.name, mf.ext),
        folder: dir,
        folderName,
        ext: mf.ext,
        isAudio: mf.ext === '.mp3' || mf.ext === '.m4a',
        size: st.size,
        mtime: st.mtimeMs,
        thumb: thumbFile,
        subtitles: matchingSubs,
        progress: prog,
      };
      items.push(item);
      if (!folderMap.has(dir)) {
        folderMap.set(dir, { folder: dir, name: folderName, thumb: thumbFile, count: 0, totalSize: 0 });
      }
      const fg = folderMap.get(dir);
      fg.count++;
      fg.totalSize += st.size;
    }
  }

  await walk(root, 0);
  items.sort((a, b) => b.mtime - a.mtime);
  const folders = [...folderMap.values()].sort((a, b) => a.name.localeCompare(b.name, 'ar', { numeric: true }));
  return { root, items, folders };
}

/* -------------------------- بث HTTP Range -------------------------- */

export async function streamMediaFile(req, res, filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const st = await fsp.stat(filePath);
  if (!st.isFile()) {
    res.writeHead(404);
    res.end('not found');
    return;
  }
  const contentType = MIME_MAP[ext] || 'application/octet-stream';
  const total = st.size;
  const range = req.headers.range;

  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (!m) {
      res.writeHead(416, { 'content-range': `bytes */${total}` });
      res.end();
      return;
    }
    const start = m[1] ? parseInt(m[1], 10) : 0;
    const end = m[2] ? Math.min(total - 1, parseInt(m[2], 10)) : total - 1;
    if (start >= total || start > end) {
      res.writeHead(416, { 'content-range': `bytes */${total}` });
      res.end();
      return;
    }
    res.writeHead(206, {
      'content-range': `bytes ${start}-${end}/${total}`,
      'accept-ranges': 'bytes',
      'content-length': end - start + 1,
      'content-type': contentType,
    });
    fs.createReadStream(filePath, { start, end }).pipe(res);
    return;
  }

  res.writeHead(200, {
    'content-length': total,
    'content-type': contentType,
    'accept-ranges': 'bytes',
  });
  fs.createReadStream(filePath).pipe(res);
}

export function getLanAddresses() {
  const ips = [];
  const nets = os.networkInterfaces();
  for (const list of Object.values(nets)) {
    for (const ni of list || []) {
      if (ni.family === 'IPv4' && !ni.internal) ips.push(ni.address);
    }
  }
  return ips;
}
