/**
 * lib/tools-installer.mjs — تنزيل أدوات ffmpeg / yt-dlp، إشعارات Telegram، الحافظة، وإجراءات الطاقة
 * بدون أي مكتبات خارجية.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36';

async function streamDownload(url, destFile, { onProgress, signal } = {}) {
  const res = await fetch(url, {
    headers: { 'user-agent': UA },
    redirect: 'follow',
    signal,
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} أثناء تنزيل ${url}`);
  const total = Number(res.headers.get('content-length') || 0);
  await fsp.mkdir(path.dirname(destFile), { recursive: true });
  const ws = fs.createWriteStream(destFile);
  let received = 0;
  let lastTick = 0;
  try {
    for await (const chunk of res.body) {
      if (signal && signal.aborted) throw new Error('تم الإلغاء');
      received += chunk.length;
      if (!ws.write(chunk)) await new Promise((r) => ws.once('drain', r));
      const now = Date.now();
      if (onProgress && now - lastTick > 250) {
        lastTick = now;
        onProgress({
          bytes: received,
          total,
          percent: total ? Math.min(99, (received / total) * 100) : 0,
        });
      }
    }
  } finally {
    await new Promise((r) => ws.end(r));
  }
  if (onProgress) onProgress({ bytes: received, total: total || received, percent: 100 });
  return received;
}

function runShell(cmd, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => { stdout += c.toString('utf8'); });
    child.stderr.on('data', (c) => { stderr += c.toString('utf8'); });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(`${cmd} exited ${code}: ${stderr.slice(-400)}`));
    });
  });
}

async function findFilesRecursive(dir, namesLower) {
  const found = {};
  const walk = async (d) => {
    const entries = await fsp.readdir(d, { withFileTypes: true });
    for (const e of entries) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) await walk(full);
      else if (namesLower.includes(e.name.toLowerCase())) found[e.name.toLowerCase()] = full;
    }
  };
  await walk(dir);
  return found;
}

export async function installFfmpeg({ toolsDir, onProgress, signal } = {}) {
  if (process.platform !== 'win32') {
    throw new Error('التثبيت التلقائي لـ ffmpeg مدعوم حالياً على Windows فقط');
  }
  await fsp.mkdir(toolsDir, { recursive: true });

  let downloadUrl = 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip';
  try {
    const apiRes = await fetch('https://api.github.com/repos/BtbN/FFmpeg-Builds/releases/latest', {
      headers: { 'user-agent': UA, accept: 'application/vnd.github+json' },
      signal,
    });
    if (apiRes.ok) {
      const data = await apiRes.json();
      const asset = (data.assets || []).find(
        (a) => /win64-gpl\.zip$/i.test(a.name) && !/shared/i.test(a.name),
      );
      if (asset && asset.browser_download_url) downloadUrl = asset.browser_download_url;
    }
  } catch {}

  const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'dd-ffmpeg-'));
  const zipPath = path.join(tmpRoot, 'ffmpeg.zip');
  const extractDir = path.join(tmpRoot, 'extracted');

  try {
    if (onProgress) onProgress({ stage: 'download', message: 'جاري تنزيل حزمة ffmpeg...', percent: 0 });
    await streamDownload(downloadUrl, zipPath, {
      signal,
      onProgress: (p) => onProgress && onProgress({ stage: 'download', message: 'جاري تنزيل ffmpeg...', ...p }),
    });

    if (onProgress) onProgress({ stage: 'extract', message: 'جاري فك الضغط ونقل ffmpeg.exe و ffprobe.exe...', percent: 95 });
    const escapedZip = zipPath.replace(/'/g, "''");
    const escapedExt = extractDir.replace(/'/g, "''");
    await runShell('powershell.exe', [
      '-NoProfile',
      '-Command',
      `Expand-Archive -LiteralPath '${escapedZip}' -DestinationPath '${escapedExt}' -Force`,
    ]);

    const found = await findFilesRecursive(extractDir, ['ffmpeg.exe', 'ffprobe.exe']);
    if (!found['ffmpeg.exe']) throw new Error('لم يتم العثور على ffmpeg.exe داخل الأرشيف');

    await fsp.copyFile(found['ffmpeg.exe'], path.join(toolsDir, 'ffmpeg.exe'));
    if (found['ffprobe.exe']) await fsp.copyFile(found['ffprobe.exe'], path.join(toolsDir, 'ffprobe.exe'));

    if (onProgress) onProgress({ stage: 'done', message: 'تم تثبيت ffmpeg بنجاح ✓', percent: 100 });
    return {
      ok: true,
      ffmpeg: path.join(toolsDir, 'ffmpeg.exe'),
      ffprobe: found['ffprobe.exe'] ? path.join(toolsDir, 'ffprobe.exe') : null,
    };
  } finally {
    await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
  }
}

export async function installYtDlp({ toolsDir, onProgress, signal } = {}) {
  await fsp.mkdir(toolsDir, { recursive: true });
  const isWin = process.platform === 'win32';
  const filename = isWin ? 'yt-dlp.exe' : 'yt-dlp';
  const url = `https://github.com/yt-dlp/yt-dlp/releases/latest/download/${filename}`;
  const dest = path.join(toolsDir, filename);
  const tmp = dest + '.tmp';

  if (onProgress) onProgress({ stage: 'download', message: 'جاري تنزيل yt-dlp...', percent: 0 });
  await streamDownload(url, tmp, {
    signal,
    onProgress: (p) => onProgress && onProgress({ stage: 'download', message: 'جاري تنزيل yt-dlp...', ...p }),
  });
  await fsp.rm(dest, { force: true });
  await fsp.rename(tmp, dest);
  if (!isWin) await fsp.chmod(dest, 0o755).catch(() => {});
  if (onProgress) onProgress({ stage: 'done', message: 'تم تثبيت yt-dlp بنجاح ✓', percent: 100 });
  return { ok: true, ytdlp: dest };
}

export async function sendTelegramMessage({ botToken, chatId, text }) {
  const token = String(botToken || '').trim();
  const chat = String(chatId || '').trim();
  if (!token || !chat) return { ok: false, error: 'أدخل Bot Token و Chat ID' };
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        chat_id: chat,
        text: String(text || '').slice(0, 3900),
        parse_mode: 'HTML',
        disable_web_page_preview: true,
      }),
      signal: AbortSignal.timeout(15000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) return { ok: false, error: data.description || `HTTP ${res.status}` };
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

export function runPostQueueAction(action) {
  if (process.platform !== 'win32') return { ok: false, error: 'مدعوم حالياً على Windows فقط' };
  try {
    if (action === 'sleep') {
      spawn('rundll32.exe', ['powrprof.dll,SetSuspendState', '0,1,0'], { detached: true, stdio: 'ignore' }).unref();
      return { ok: true, action: 'sleep' };
    }
    if (action === 'shutdown') {
      spawn('shutdown.exe', ['/s', '/t', '60', '/c', 'Deep Drama Downloader: انتهت قائمة التنزيل — سيتم إيقاف التشغيل خلال 60 ثانية'], {
        detached: true,
        stdio: 'ignore',
      }).unref();
      return { ok: true, action: 'shutdown' };
    }
    if (action === 'cancel_shutdown') {
      spawn('shutdown.exe', ['/a'], { detached: true, stdio: 'ignore' }).unref();
      return { ok: true, action: 'cancel_shutdown' };
    }
  } catch (e) {
    return { ok: false, error: e.message };
  }
  return { ok: false, error: 'إجراء غير معروف' };
}

export async function readClipboardText() {
  if (process.platform !== 'win32') return '';
  try {
    const { stdout } = await runShell('powershell.exe', [
      '-NoProfile',
      '-Command',
      '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; Get-Clipboard -Raw',
    ]);
    return stdout.trim();
  } catch {
    return '';
  }
}
