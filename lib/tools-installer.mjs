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
  const isWin = process.platform === 'win32';
  const isLinux = process.platform === 'linux';
  if (!isWin && !isLinux) {
    throw new Error('التثبيت التلقائي لـ ffmpeg مدعوم على Windows وLinux/Ubuntu فقط');
  }
  await fsp.mkdir(toolsDir, { recursive: true });

  const isArm64 = process.arch === 'arm64';
  let downloadUrl = isWin
    ? 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip'
    : isArm64
      ? 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-linuxarm64-gpl.tar.xz'
      : 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-linux64-gpl.tar.xz';
  try {
    const apiRes = await fetch('https://api.github.com/repos/BtbN/FFmpeg-Builds/releases/latest', {
      headers: { 'user-agent': UA, accept: 'application/vnd.github+json' },
      signal,
    });
    if (apiRes.ok) {
      const data = await apiRes.json();
      const pattern = isWin
        ? /win64-gpl\.zip$/i
        : isArm64
          ? /linuxarm64-gpl\.tar\.xz$/i
          : /linux64-gpl\.tar\.xz$/i;
      const asset = (data.assets || []).find((a) => pattern.test(a.name) && !/shared/i.test(a.name));
      if (asset && asset.browser_download_url) downloadUrl = asset.browser_download_url;
    }
  } catch {}

  const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'dd-ffmpeg-'));
  const archivePath = path.join(tmpRoot, isWin ? 'ffmpeg.zip' : 'ffmpeg.tar.xz');
  const extractDir = path.join(tmpRoot, 'extracted');

  try {
    if (onProgress) onProgress({ stage: 'download', message: 'جاري تنزيل حزمة ffmpeg...', percent: 0 });
    await streamDownload(downloadUrl, archivePath, {
      signal,
      onProgress: (p) => onProgress && onProgress({ stage: 'download', message: 'جاري تنزيل ffmpeg...', ...p }),
    });

    const ffName = isWin ? 'ffmpeg.exe' : 'ffmpeg';
    const fpName = isWin ? 'ffprobe.exe' : 'ffprobe';
    if (onProgress) onProgress({ stage: 'extract', message: `جاري فك الضغط ونقل ${ffName} و ${fpName}...`, percent: 95 });
    await fsp.mkdir(extractDir, { recursive: true });
    if (isWin) {
      const escapedZip = archivePath.replace(/'/g, "''");
      const escapedExt = extractDir.replace(/'/g, "''");
      await runShell('powershell.exe', [
        '-NoProfile',
        '-Command',
        `Expand-Archive -LiteralPath '${escapedZip}' -DestinationPath '${escapedExt}' -Force`,
      ]);
    } else {
      await runShell('tar', ['-xf', archivePath, '-C', extractDir]);
    }

    const found = await findFilesRecursive(extractDir, [ffName, fpName]);
    if (!found[ffName]) throw new Error(`لم يتم العثور على ${ffName} داخل الأرشيف`);

    const destFf = path.join(toolsDir, ffName);
    const destFp = path.join(toolsDir, fpName);
    await fsp.copyFile(found[ffName], destFf);
    if (!isWin) await fsp.chmod(destFf, 0o755).catch(() => {});
    if (found[fpName]) {
      await fsp.copyFile(found[fpName], destFp);
      if (!isWin) await fsp.chmod(destFp, 0o755).catch(() => {});
    }

    if (onProgress) onProgress({ stage: 'done', message: 'تم تثبيت ffmpeg بنجاح ✓', percent: 100 });
    return {
      ok: true,
      ffmpeg: destFf,
      ffprobe: found[fpName] ? destFp : null,
    };
  } finally {
    await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
  }
}

export async function installYtDlp({ toolsDir, onProgress, signal } = {}) {
  await fsp.mkdir(toolsDir, { recursive: true });
  const isWin = process.platform === 'win32';
  const isLinux = process.platform === 'linux';
  const remoteName = isWin
    ? 'yt-dlp.exe'
    : isLinux
      ? (process.arch === 'arm64' ? 'yt-dlp_linux_aarch64' : 'yt-dlp_linux')
      : 'yt-dlp';
  const filename = isWin ? 'yt-dlp.exe' : 'yt-dlp';
  const url = `https://github.com/yt-dlp/yt-dlp/releases/latest/download/${remoteName}`;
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
  const safeSpawn = (cmd, args) => {
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
  };
  try {
    if (process.platform === 'win32') {
      if (action === 'sleep') {
        safeSpawn('rundll32.exe', ['powrprof.dll,SetSuspendState', '0,1,0']);
        return { ok: true, action: 'sleep' };
      }
      if (action === 'shutdown') {
        safeSpawn('shutdown.exe', ['/s', '/t', '60', '/c', 'Deep Drama Downloader: انتهت قائمة التنزيل — سيتم إيقاف التشغيل خلال 60 ثانية']);
        return { ok: true, action: 'shutdown' };
      }
      if (action === 'cancel_shutdown') {
        safeSpawn('shutdown.exe', ['/a']);
        return { ok: true, action: 'cancel_shutdown' };
      }
    } else if (process.platform === 'linux') {
      if (action === 'sleep') {
        safeSpawn('systemctl', ['suspend']);
        return { ok: true, action: 'sleep' };
      }
      if (action === 'shutdown') {
        safeSpawn('shutdown', ['-h', '+1', 'Deep Drama Hub: انتهت قائمة التنزيل — سيتم إيقاف التشغيل خلال دقيقة']);
        return { ok: true, action: 'shutdown' };
      }
      if (action === 'cancel_shutdown') {
        safeSpawn('shutdown', ['-c']);
        return { ok: true, action: 'cancel_shutdown' };
      }
    } else {
      return { ok: false, error: 'مدعوم على Windows وLinux/Ubuntu فقط' };
    }
  } catch (e) {
    return { ok: false, error: e.message };
  }
  return { ok: false, error: 'إجراء غير معروف' };
}

export async function readClipboardText() {
  if (process.platform === 'win32') {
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
  if (process.platform === 'linux') {
    if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return '';
    const cmds = [
      ['wl-paste', ['--no-newline']],
      ['xclip', ['-selection', 'clipboard', '-o']],
      ['xsel', ['--clipboard', '--output']],
    ];
    for (const [cmd, args] of cmds) {
      try {
        const { stdout } = await runShell(cmd, args);
        return stdout.trim();
      } catch {}
    }
    return '';
  }
  return '';
}
