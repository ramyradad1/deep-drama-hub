/**
 * lib/autopilot.mjs — محرك الأتمتة الكاملة (Workflow Engine)
 * دورة كاملة آمنة 100% ومصممة للعمل المحلي أو 24/7 على السيرفر:
 *   1) سحب بيانات العمل / الأرشيف (deep-drama.net)
 *   2) تنزيل الحلقة (أو المسلسل حلقة بحلقة لتقليل استهلاك المساحة)
 *   3) رفع على Vidara (streaming + progress)
 *   4) نشر على aflam.fun بنفس التصنيفات والبوستر والقصة
 *   5) التحقق الفعلي من ظهور العمل والحلقة على aflam.fun
 *   6) حذف المجلد والملف المحلي بأمان فقط بعد نجاح التحقق (والفيديو يبقى على Vidara)
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  getPageInfo,
  fetchDdEpsData,
  ensureBilingualMetadata,
  runDownload,
  orderCandidates,
  runYtDlpFallback,
  findFfmpeg,
  findYtDlp,
  sanitizeName,
  SCRIPT_DIR,
} from './core.mjs';
import {
  crawlSiteLinks,
  fetchSiteLatestReleases,
  DEFAULT_DOMAINS,
} from './scraper.mjs';
import {
  getVidaraUserInfo,
  uploadFileToVidara,
} from './vidara-upload.mjs';
import {
  mapCategoriesForAflam,
  makeAflamSlug,
  getAflamHealth,
  testAflamConnection,
  publishToAflam,
  verifyAflamPublished,
} from './aflam-publish.mjs';

function isStrictlyInside(childPath, parentPath) {
  if (!childPath || !parentPath) return false;
  const rel = path.relative(path.resolve(parentPath), path.resolve(childPath));
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export async function cleanupLocalResult(result, protectedBaseDirs = []) {
  const deleted = { deletedFiles: 0, removedDirs: [], freedBytes: 0 };
  if (!result || typeof result !== 'object') return deleted;

  const baseCandidates = [...new Set(
    [...protectedBaseDirs, SCRIPT_DIR, process.cwd()]
      .filter(Boolean)
      .map((d) => path.resolve(d)),
  )];
  const protectedRoots = new Set(baseCandidates.map((p) => p.toLowerCase()));

  const files = Array.isArray(result.files) ? result.files : [];
  for (const fp of files) {
    if (!fp) continue;
    try {
      const st = await fsp.stat(fp).catch(() => null);
      if (st && st.isFile()) deleted.freedBytes += st.size;
      await fsp.rm(fp, { force: true });
      deleted.deletedFiles++;
    } catch {}
  }

  const targetDir = result.folder || result.dir || (files[0] ? path.dirname(files[0]) : '');
  if (!targetDir) return deleted;
  const resolvedDir = path.resolve(targetDir);
  if (protectedRoots.has(resolvedDir.toLowerCase())) return deleted;
  if (!baseCandidates.some((b) => isStrictlyInside(resolvedDir, b))) return deleted;

  try {
    await fsp.rm(path.join(resolvedDir, 'thumb.jpg'), { force: true });
  } catch {}
  try {
    const entries = await fsp.readdir(resolvedDir);
    if (entries.length === 0) {
      await fsp.rmdir(resolvedDir);
      deleted.removedDirs.push(resolvedDir);
      const parentDir = path.dirname(resolvedDir);
      if (
        !protectedRoots.has(parentDir.toLowerCase()) &&
        baseCandidates.some((b) => isStrictlyInside(parentDir, b))
      ) {
        const parentEntries = await fsp.readdir(parentDir);
        if (parentEntries.length === 0) {
          await fsp.rmdir(parentDir);
          deleted.removedDirs.push(parentDir);
        }
      }
    }
  } catch {}

  return deleted;
}

function normalizeUrl(u) {
  return String(u || '').split('#')[0].trim();
}

function normalizeKeywordList(input) {
  if (Array.isArray(input)) return input.map((s) => String(s || '').trim()).filter(Boolean);
  return String(input || '')
    .split(/[,،\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function matchesKeywords(item, filterKeywords = [], excludeKeywords = []) {
  const hay = `${item.title || ''} ${item.excerpt || ''}`.toLowerCase();
  const inc = normalizeKeywordList(filterKeywords).map((k) => k.toLowerCase());
  const exc = normalizeKeywordList(excludeKeywords).map((k) => k.toLowerCase());
  if (inc.length && !inc.some((k) => hay.includes(k))) return false;
  if (exc.length && exc.some((k) => hay.includes(k))) return false;
  return true;
}

const STAGE_INDEX = {
  idle: 0,
  crawl: 1,
  resolve: 1,
  download: 2,
  upload: 3,
  publish: 4,
  verify: 5,
  cleanup: 6,
  done: 6,
};

function ensureAutopilotDb(db) {
  if (!db.data.autopilot || typeof db.data.autopilot !== 'object') {
    db.data.autopilot = {};
  }
  const ap = db.data.autopilot;
  if (!ap.archive || typeof ap.archive !== 'object') {
    ap.archive = {
      category: 'all',
      limit: 0,
      skipProcessed: true,
      deleteLocalAfterVerify: true,
      quality: 'best',
      format: 'auto',
      subMode: 'soft',
      concurrency: 16,
    };
  }
  if (!ap.watcher || typeof ap.watcher !== 'object') {
    ap.watcher = {
      enabled: false,
      intervalMinutes: 10,
      filterKeywords: [],
      excludeKeywords: [],
      deleteLocalAfterVerify: true,
      quality: 'best',
      format: 'auto',
      subMode: 'soft',
      concurrency: 16,
      lastChecked: 0,
      lastError: null,
    };
  }
  if (!ap.processedUrls || typeof ap.processedUrls !== 'object') ap.processedUrls = {};
  if (!ap.processedEpisodes || typeof ap.processedEpisodes !== 'object') ap.processedEpisodes = {};
  if (!ap.stats || typeof ap.stats !== 'object') {
    ap.stats = {
      worksCompleted: 0,
      episodesUploaded: 0,
      episodesPublished: 0,
      worksSkipped: 0,
      worksFailed: 0,
      bytesFreed: 0,
    };
  }
  return ap;
}

export function createAutopilotEngine({
  db,
  getSettings,
  onEvent = () => {},
  onRecordVidara = async () => {},
  onRecordAflam = async () => {},
  onSendTelegram = null,
  workDir = SCRIPT_DIR,
} = {}) {
  ensureAutopilotDb(db);

  const logs = [];
  let archiveRunning = false;
  let archivePaused = false;
  let archiveAbort = null;
  let watcherTimer = null;
  let watcherChecking = false;
  let workerActive = false;
  let stopAllFlag = false;
  let activeController = null;
  let pauseResolvers = [];

  const workQueue = []; // { url, title, mode: 'archive'|'watcher', opts }
  const queuedSet = new Set();

  let currentWork = null;
  const overall = {
    mode: 'idle', // 'idle' | 'archive' | 'watcher' | 'both'
    totalWorks: 0,
    doneWorks: 0,
    skippedWorks: 0,
    failedWorks: 0,
    currentWorkIndex: 0,
    percent: 0,
  };

  function emit(evt) {
    try { onEvent(evt); } catch {}
  }

  function pushLog(message, level = 'info') {
    const line = { t: Date.now(), level, message: String(message || '') };
    logs.push(line);
    if (logs.length > 250) logs.splice(0, logs.length - 250);
    emit({ type: 'autopilotLog', entry: line });
  }

  function updateOverallPercent() {
    const total = Math.max(0, overall.totalWorks);
    const done = overall.doneWorks + overall.skippedWorks + overall.failedWorks;
    overall.percent = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
  }

  function getState() {
    const ap = ensureAutopilotDb(db);
    return {
      archiveRunning,
      archivePaused,
      watcherEnabled: !!ap.watcher.enabled,
      watcherChecking,
      workerActive,
      queuedCount: workQueue.length,
      currentWork,
      overall: { ...overall },
      logs: logs.slice(-120),
      config: {
        archive: { ...ap.archive },
        watcher: { ...ap.watcher },
      },
      stats: { ...ap.stats },
      processedCount: Object.keys(ap.processedUrls).length,
      processedEpisodesCount: Object.keys(ap.processedEpisodes).length,
    };
  }

  function emitState() {
    emit({ type: 'autopilotState', state: getState() });
  }

  function emitProgress() {
    emit({ type: 'autopilotProgress', currentWork, overall: { ...overall } });
  }

  function setStage(stage, stageLabel, extra = {}) {
    currentWork = {
      ...(currentWork || {}),
      stage,
      stageLabel,
      stageIndex: STAGE_INDEX[stage] ?? 0,
      ...extra,
    };
    emitProgress();
  }

  async function waitIfPaused(signal) {
    while (archivePaused && !stopAllFlag && !(signal && signal.aborted)) {
      await new Promise((resolve) => pauseResolvers.push(resolve));
    }
    if (stopAllFlag || (signal && signal.aborted)) throw new Error('تم الإلغاء');
  }

  function releasePauseWaiters() {
    const list = pauseResolvers.splice(0);
    for (const fn of list) fn();
  }

  async function checkReadiness() {
    const s = getSettings() || {};
    const domain = (s.customDomains && s.customDomains[0]) || DEFAULT_DOMAINS[0];
    const siteUrl = String(s.aflamSiteUrl || 'https://aflam.fun').trim();
    const ingestKey = String(s.aflamIngestKey || '').trim();
    const vidaraKey = String(s.vidaraApiKey || '').trim();
    const vidaraApiBase = String(s.vidaraApiBase || 'https://api.vidara.so/v1').trim();

    const [ddRes, vidRes, afHealth, afKey] = await Promise.all([
      (async () => {
        try {
          const r = await fetchSiteLatestReleases({ domain, limit: 1 });
          return { ok: true, domain, source: r.source || '', count: (r.items || []).length };
        } catch (e) {
          return { ok: false, domain, error: e.message || String(e) };
        }
      })(),
      (async () => {
        if (!vidaraKey) return { ok: false, error: 'مفتاح Vidara API Key غير مضبوط في الإعدادات' };
        try {
          const u = await getVidaraUserInfo(vidaraKey, {
            apiBase: vidaraApiBase,
            signal: AbortSignal.timeout(8000),
          });
          return {
            ok: true,
            username: u.username || '',
            videosTotal: u.videos_total ?? null,
            storageLeft: u.storage_left ?? null,
          };
        } catch (e) {
          const rawMsg = e.message || String(e);
          const isTimeout = /تم الإلغاء|timeout|abort/i.test(rawMsg);
          return {
            ok: false,
            error: isTimeout
              ? `انتهت مهلة الاتصال بـ ${vidaraApiBase} — على شبكتك المحلية قد يحتاج VPN/WARP، أما على VPS خارجي هيتصل مباشرة.`
              : rawMsg,
          };
        }
      })(),
      getAflamHealth({ siteUrl }),
      testAflamConnection({ siteUrl, ingestKey }),
    ]);

    const ffmpegOk = !!findFfmpeg();
    const aflamOk = !!(afHealth.ok && afKey.ok);

    return {
      ok: !!(ddRes.ok && vidRes.ok && aflamOk),
      deepDrama: ddRes,
      vidara: vidRes,
      aflam: {
        ok: aflamOk,
        siteUrl,
        health: afHealth,
        auth: afKey,
        error: !afHealth.ok ? afHealth.error : (!afKey.ok ? afKey.error : null),
      },
      ffmpeg: ffmpegOk,
      ytdlp: !!findYtDlp(),
      checkedAt: Date.now(),
    };
  }

  async function runWorkPipeline(workUrl, opts = {}, signal = null) {
    const s = getSettings() || {};
    const ap = ensureAutopilotDb(db);
    const normUrl = normalizeUrl(workUrl);
    const deleteLocalAfterVerify = opts.deleteLocalAfterVerify !== false;
    const skipProcessed = opts.skipProcessed !== false;
    const baseOutDir = path.resolve(opts.outDir || s.outDir || workDir);
    const protectedDirs = [baseOutDir, s.outDir || '', workDir, SCRIPT_DIR].filter(Boolean);

    currentWork = {
      url: normUrl,
      title: opts.title || normUrl,
      seriesSlug: '',
      stage: 'resolve',
      stageLabel: '1. قراءة صفحة العمل والحلقات...',
      stageIndex: 1,
      episodeIndex: 0,
      episodeTotal: 0,
      progress: { percent: 0, speed: 0, eta: 0, bytes: 0, totalBytes: 0 },
      seriesUrl: '',
      error: null,
    };
    emitProgress();
    pushLog(`▶ بدء معالجة: ${opts.title || normUrl}`);

    await waitIfPaused(signal);
    const pageInfo = await getPageInfo(normUrl, signal, { customDomains: s.customDomains });
    const seriesTitle = String(pageInfo.title || opts.title || 'مسلسل').trim();
    const seriesSlug = makeAflamSlug(seriesTitle);
    const mapped = mapCategoriesForAflam(pageInfo.categories || [], seriesTitle);
    const categories = Array.isArray(pageInfo.categories) ? pageInfo.categories : [];
    const bi = await ensureBilingualMetadata(
      {
        title: seriesTitle,
        title_ar: pageInfo.title_ar || seriesTitle,
        title_en: pageInfo.title_en || '',
        synopsis: pageInfo.synopsis || '',
        synopsis_ar: pageInfo.synopsis_ar || pageInfo.synopsis || '',
        synopsis_en: pageInfo.synopsis_en || '',
      },
      signal,
    );
    const titleEn = bi.title_en || '';
    const synopsisAr = bi.synopsis_ar || pageInfo.synopsis || '';
    const synopsisEn = bi.synopsis_en || '';
    const poster = pageInfo.poster || '';
    if (synopsisAr) pushLog(`📝 الوصف العربي: ${synopsisAr.slice(0, 120)}${synopsisAr.length > 120 ? '...' : ''}`);
    if (synopsisEn) pushLog(`📝 English synopsis: ${synopsisEn.slice(0, 120)}${synopsisEn.length > 120 ? '...' : ''}`);

    currentWork.title = seriesTitle;
    currentWork.seriesSlug = seriesSlug;
    emitProgress();

    let episodes = [];
    if (pageInfo.ddEps && Number(pageInfo.ddEps.count) > 1) {
      pushLog(`🎬 مسلسل متعدد الحلقات (${pageInfo.ddEps.count} حلقة): ${seriesTitle}`);
      const epsData = await fetchDdEpsData(pageInfo.ddEps, pageInfo.pageUrl, signal);
      episodes = epsData.episodes.map((ep, idx) => ({
        epNum: Number(ep.epNum) || idx + 1,
        title: ep.title || `${seriesTitle} - الحلقة ${idx + 1}`,
        epFolder: sanitizeName(ep.epFolder || `الحلقة ${String(idx + 1).padStart(2, '0')}`),
        src: ep.src,
        subUrl: ep.subUrl || null,
        preloadedPageInfo: null,
      }));
    } else {
      episodes = [{
        epNum: 1,
        title: seriesTitle,
        epFolder: sanitizeName(seriesTitle),
        src: normUrl,
        subUrl: null,
        preloadedPageInfo: pageInfo,
      }];
    }

    currentWork.episodeTotal = episodes.length;
    const isSeries = episodes.length > 1;
    const seriesOutDir = isSeries ? path.join(baseOutDir, sanitizeName(seriesTitle)) : baseOutDir;

    let epOkCount = 0;
    let epFailCount = 0;
    let lastSeriesUrl = '';
    const totalEps = episodes.length;

    for (let i = 0; i < totalEps; i++) {
      await waitIfPaused(signal);
      const ep = episodes[i];
      const epKey = `${normUrl}#ep=${ep.epNum}`;
      currentWork.episodeIndex = i + 1;

      if (skipProcessed && ap.processedEpisodes[epKey]) {
        pushLog(`⏭ تخطي الحلقة ${ep.epNum}/${totalEps} (منشورة سابقاً): ${seriesTitle}`);
        epOkCount++;
        lastSeriesUrl = ap.processedEpisodes[epKey].seriesUrl || lastSeriesUrl;
        continue;
      }

      let dlResult = null;
      try {
        // Stage 2: Download
        setStage('download', `2. تنزيل الحلقة ${ep.epNum}/${totalEps}...`, {
          progress: { percent: 0, speed: 0, eta: 0, bytes: 0, totalBytes: 0 },
        });
        const epPageInfo = ep.preloadedPageInfo
          || await getPageInfo(ep.src, signal, { customDomains: s.customDomains });
        const ordered = orderCandidates(epPageInfo.candidates, 'auto', true)
          .filter((c) => c.kind !== 'ddeps');
        if (!ordered.length) throw new Error('لا توجد سيرفرات تحميل متاحة');

        let lastDlTick = 0;
        let lastErr = null;
        for (const cand of ordered) {
          try {
            dlResult = await runDownload({
              pageInfo: epPageInfo,
              candidate: cand,
              outDir: seriesOutDir,
              name: ep.epFolder,
              epNum: ep.epNum,
              format: opts.format || s.format || 'auto',
              quality: opts.quality || s.quality || 'best',
              subMode: opts.subMode || s.subMode || 'soft',
              subLangs: opts.subLangs || s.subLangs || 'ar,en',
              autoTranslateSubs: opts.autoTranslateSubs !== undefined ? !!opts.autoTranslateSubs : s.autoTranslateSubs !== false,
              cleanSubs: s.cleanSubs !== false,
              directSubUrl: ep.subUrl || null,
              synopsisAr,
              synopsisEn,
              titleEn,
              hwAccel: s.hwAccel || 'auto',
              concurrency: Math.max(1, Math.min(32, Number(opts.concurrency || s.concurrency) || 16)),
              signal,
              onEvent: (ev) => {
                if (ev.type === 'progress') {
                  const now = Date.now();
                  if (ev.percent >= 100 || now - lastDlTick >= 250) {
                    lastDlTick = now;
                    currentWork.progress = {
                      percent: Number(ev.percent) || 0,
                      speed: Number(ev.speed) || 0,
                      eta: Number(ev.eta) || 0,
                      bytes: Number(ev.bytes || ev.done) || 0,
                      totalBytes: Number(ev.totalBytes || ev.total) || 0,
                    };
                    emitProgress();
                  }
                }
              },
            });
            break;
          } catch (e) {
            if (signal && signal.aborted) throw new Error('تم الإلغاء');
            lastErr = e;
          }
        }

        if (!dlResult && findYtDlp()) {
          try {
            dlResult = await runYtDlpFallback({
              url: epPageInfo.pageUrl || ep.src,
              outDir: seriesOutDir,
              name: ep.epFolder,
              quality: opts.quality || s.quality || 'best',
              format: opts.format || s.format || 'auto',
              subMode: opts.subMode || s.subMode || 'soft',
              subLangs: opts.subLangs || s.subLangs || 'ar,en',
              signal,
            });
          } catch (e) {
            if (signal && signal.aborted) throw new Error('تم الإلغاء');
            lastErr = e;
          }
        }
        if (!dlResult) throw lastErr || new Error('فشل تنزيل الحلقة من كل السيرفرات');

        const mainVideoFile = (dlResult.files || []).find((f) => /\.(mp4|ts|mkv|webm)$/i.test(f));
        if (!mainVideoFile || !fs.existsSync(mainVideoFile)) {
          throw new Error('ملف الفيديو المنزّل غير موجود');
        }

        // Stage 3: Upload to Vidara
        await waitIfPaused(signal);
        if (!s.vidaraApiKey) throw new Error('مفتاح Vidara API Key غير مضبوط');
        setStage('upload', `3. رفع الحلقة ${ep.epNum}/${totalEps} على Vidara...`, {
          progress: { percent: 0, speed: 0, eta: 0, bytes: 0, totalBytes: dlResult.size || 0 },
        });
        let lastUpTick = 0;
        const upRes = await uploadFileToVidara({
          apiKey: s.vidaraApiKey,
          apiBase: s.vidaraApiBase || undefined,
          filePath: mainVideoFile,
          title: isSeries ? `${seriesTitle} - ${ep.epFolder}` : seriesTitle,
          folderId: s.vidaraFolderId || '',
          folderName: seriesTitle,
          signal,
          onLog: (ln) => pushLog(ln),
          onProgress: (p) => {
            const now = Date.now();
            if (p.percent >= 100 || now - lastUpTick >= 250) {
              lastUpTick = now;
              currentWork.progress = {
                percent: Number(p.percent) || 0,
                speed: Number(p.speed) || 0,
                eta: Number(p.eta) || 0,
                bytes: Number(p.bytes) || 0,
                totalBytes: Number(p.totalBytes) || 0,
              };
              emitProgress();
            }
          },
        });
        await onRecordVidara({ ...upRes, localPath: mainVideoFile });
        ap.stats.episodesUploaded = (ap.stats.episodesUploaded || 0) + 1;

        // Stage 4: Publish to aflam.fun
        await waitIfPaused(signal);
        if (!s.aflamIngestKey) throw new Error('مفتاح INGEST_API_KEY الخاص بـ aflam.fun غير مضبوط');
        setStage('publish', `4. نشر الحلقة ${ep.epNum}/${totalEps} على aflam.fun...`, {
          progress: { percent: 100, speed: 0, eta: 0, bytes: 0, totalBytes: 0 },
        });
        const epTitleAr = isSeries ? `الحلقة ${String(ep.epNum).padStart(2, '0')}` : seriesTitle;
        const pubRes = await publishToAflam({
          siteUrl: s.aflamSiteUrl || 'https://aflam.fun',
          ingestKey: s.aflamIngestKey,
          status: s.aflamStatus || 'published',
          signal,
          onLog: (ln) => pushLog(ln),
          series: {
            slug: seriesSlug,
            title_ar: seriesTitle,
            title_en: titleEn,
            synopsis_ar: synopsisAr,
            synopsis_en: synopsisEn,
            poster_url: poster,
            backdrop_url: poster,
            category: mapped.category,
            tags: mapped.tags,
            audio_type: mapped.audio_type,
          },
          episode: {
            episode_number: ep.epNum,
            title_ar: epTitleAr,
            duration_sec: Math.max(1, Math.round(dlResult.duration || 180)),
            hls_url: upRes.embedUrl,
            subtitle_ar_url: (dlResult.subtitleUrls && dlResult.subtitleUrls.ar) || '',
            subtitle_en_url: (dlResult.subtitleUrls && dlResult.subtitleUrls.en) || '',
            servers: [
              { name: 'Vidara', provider: 'vidara', type: 'embed', url: upRes.embedUrl, priority: 1 },
            ],
          },
        });
        lastSeriesUrl = pubRes.seriesUrl;
        currentWork.seriesUrl = pubRes.seriesUrl;
        await onRecordAflam({ ...pubRes, title: seriesTitle, epNum: ep.epNum, embedUrl: upRes.embedUrl });

        // Stage 5: Verify live on aflam.fun BEFORE deleting anything local!
        setStage('verify', `5. التحقق من وجود الحلقة ${ep.epNum}/${totalEps} على aflam.fun...`);
        const ver = await verifyAflamPublished({
          siteUrl: s.aflamSiteUrl || 'https://aflam.fun',
          slug: pubRes.slug,
          epNum: ep.epNum,
          embedUrl: upRes.embedUrl,
          status: s.aflamStatus || 'published',
          signal,
          onLog: (ln) => pushLog(ln),
        });
        if (!ver.ok || !ver.verified) {
          throw new Error(`فشل التحقق على aflam.fun — لم يتم حذف الملف المحلي حفاظاً على البيانات: ${ver.error}`);
        }
        ap.stats.episodesPublished = (ap.stats.episodesPublished || 0) + 1;

        // Stage 6: Safe Local Cleanup (only after upload + publish + verify succeeded!)
        if (deleteLocalAfterVerify) {
          setStage('cleanup', `6. حذف الملف والمجلد المحلي للحلقة ${ep.epNum}/${totalEps}...`);
          const cleaned = await cleanupLocalResult(dlResult, protectedDirs);
          ap.stats.bytesFreed = (ap.stats.bytesFreed || 0) + (cleaned.freedBytes || dlResult.size || 0);
          pushLog(`🧹 تم حذف النسخة المحلية للحلقة ${ep.epNum} (الفيديو محفوظ على Vidara ومنشور على aflam.fun).`);
        }

        ap.processedEpisodes[epKey] = {
          slug: pubRes.slug,
          epNum: ep.epNum,
          seriesUrl: pubRes.seriesUrl,
          embedUrl: upRes.embedUrl,
          completedAt: Date.now(),
        };
        await db.saveNow();
        epOkCount++;
      } catch (e) {
        if (stopAllFlag || (signal && signal.aborted)) throw new Error('تم الإلغاء');
        epFailCount++;
        pushLog(`✖ فشل [${seriesTitle} - حلقة ${ep.epNum}]: ${e.message || e}`, 'err');
      }
    }

    if (epFailCount === 0 && epOkCount > 0) {
      ap.processedUrls[normUrl] = {
        slug: seriesSlug,
        title: seriesTitle,
        seriesUrl: lastSeriesUrl,
        category: mapped.category,
        episodesCount: totalEps,
        completedAt: Date.now(),
      };
      ap.stats.worksCompleted = (ap.stats.worksCompleted || 0) + 1;
      await db.saveNow();
      setStage('done', `✓ اكتمل نشر ${seriesTitle} بالكامل`, { seriesUrl: lastSeriesUrl });
      pushLog(`✅ اكتمل العمل بالكامل: ${seriesTitle} (${epOkCount}/${totalEps} حلقة) → ${lastSeriesUrl}`);
      if (onSendTelegram && s.telegramBotToken && s.telegramChatId) {
        onSendTelegram({
          botToken: s.telegramBotToken,
          chatId: s.telegramChatId,
          text: `🤖✅ <b>تم النشر التلقائي بالكامل</b>\n${seriesTitle}\nالتصنيف: ${mapped.category}\nالحلقات: ${epOkCount}/${totalEps}\n${lastSeriesUrl}`,
        }).catch(() => {});
      }
      return { ok: true, slug: seriesSlug, seriesUrl: lastSeriesUrl, episodesCount: epOkCount };
    }

    ap.stats.worksFailed = (ap.stats.worksFailed || 0) + 1;
    await db.saveNow();
    const errMsg = `اكتمل ${epOkCount} وفشل ${epFailCount} من أصل ${totalEps} حلقة`;
    pushLog(`⚠ ${seriesTitle}: ${errMsg}`, 'warn');
    return { ok: false, error: errMsg, slug: seriesSlug, seriesUrl: lastSeriesUrl };
  }

  async function drainQueue() {
    if (workerActive) return;
    workerActive = true;
    stopAllFlag = false;
    emitState();
    try {
      while (workQueue.length > 0 && !stopAllFlag) {
        const next = workQueue.shift();
        queuedSet.delete(normalizeUrl(next.url));
        overall.currentWorkIndex++;
        const controller = new AbortController();
        activeController = controller;
        try {
          const res = await runWorkPipeline(next.url, { ...next.opts, title: next.title }, controller.signal);
          if (res.ok) overall.doneWorks++;
          else overall.failedWorks++;
        } catch (e) {
          if (stopAllFlag || /تم الإلغاء/.test(e.message || '')) {
            pushLog('⏹ تم إيقاف الأتمتة بناءً على طلبك.', 'warn');
            break;
          }
          overall.failedWorks++;
          pushLog(`✖ خطأ في العمل (${next.title || next.url}): ${e.message || e}`, 'err');
        } finally {
          activeController = null;
          updateOverallPercent();
          emitState();
        }
      }
    } finally {
      workerActive = false;
      if (archiveRunning && !workQueue.some((w) => w.mode === 'archive')) {
        archiveRunning = false;
        archivePaused = false;
        if (!stopAllFlag) {
          const apDone = ensureAutopilotDb(db);
          apDone.archive.running = false;
          db.save();
        }
      }
      if (!archiveRunning && !ensureAutopilotDb(db).watcher.enabled) {
        overall.mode = 'idle';
      } else if (!archiveRunning && ensureAutopilotDb(db).watcher.enabled) {
        overall.mode = 'watcher';
      }
      currentWork = null;
      emitState();
    }
  }

  async function startArchive(opts = {}) {
    if (archiveRunning) return { ok: false, error: 'أتمتة الأرشيف تعمل بالفعل' };
    const ap = ensureAutopilotDb(db);
    const s = getSettings() || {};

    ap.archive = {
      ...ap.archive,
      running: true,
      category: opts.category !== undefined ? String(opts.category) : ap.archive.category,
      limit: opts.limit !== undefined ? Math.max(0, Number(opts.limit) || 0) : ap.archive.limit,
      skipProcessed: opts.skipProcessed !== undefined ? !!opts.skipProcessed : ap.archive.skipProcessed,
      deleteLocalAfterVerify: opts.deleteLocalAfterVerify !== undefined
        ? !!opts.deleteLocalAfterVerify
        : ap.archive.deleteLocalAfterVerify,
      quality: opts.quality || ap.archive.quality || 'best',
      format: opts.format || ap.archive.format || 'auto',
      subMode: opts.subMode || ap.archive.subMode || 'soft',
      concurrency: Math.max(1, Math.min(32, Number(opts.concurrency || ap.archive.concurrency || s.concurrency) || 16)),
    };
    await db.saveNow();

    archiveRunning = true;
    archivePaused = false;
    stopAllFlag = false;
    archiveAbort = new AbortController();
    overall.mode = ap.watcher.enabled ? 'both' : 'archive';
    overall.totalWorks = 0;
    overall.doneWorks = 0;
    overall.skippedWorks = 0;
    overall.failedWorks = 0;
    overall.currentWorkIndex = 0;
    overall.percent = 0;
    currentWork = {
      url: '',
      title: 'جاري سحب روابط الأرشيف من ديب دراما...',
      seriesSlug: '',
      stage: 'crawl',
      stageLabel: '1. سحب روابط الأعمال من الموقع...',
      stageIndex: 1,
      episodeIndex: 0,
      episodeTotal: 0,
      progress: { percent: 0, speed: 0, eta: 0, bytes: 0, totalBytes: 0 },
      seriesUrl: '',
      error: null,
    };
    emitState();

    (async () => {
      try {
        const domain = (s.customDomains && s.customDomains[0]) || DEFAULT_DOMAINS[0];
        pushLog(`🧲 بدء سحب روابط الأرشيف (تصنيف: ${ap.archive.category} | الحد: ${ap.archive.limit || 'الكل'})...`);
        const crawlRes = await crawlSiteLinks({
          domain,
          category: ap.archive.category,
          limit: ap.archive.limit,
          signal: archiveAbort.signal,
          onProgress: (p) => {
            if (currentWork) {
              currentWork.stageLabel = `1. سحب الروابط (صفحة ${p.page}/${p.totalPages || '?'}) — ${p.fetchedCount} رابط`;
              emitProgress();
            }
          },
        });
        const items = Array.isArray(crawlRes.items) ? crawlRes.items : [];
        let skipped = 0;
        let queued = 0;
        for (const it of items) {
          const norm = normalizeUrl(it.url);
          if (!norm) continue;
          if (ap.archive.skipProcessed && ap.processedUrls[norm]) {
            skipped++;
            ap.stats.worksSkipped = (ap.stats.worksSkipped || 0) + 1;
            continue;
          }
          if (!queuedSet.has(norm)) {
            queuedSet.add(norm);
            workQueue.push({ url: norm, title: it.title || norm, mode: 'archive', opts: { ...ap.archive } });
            queued++;
          }
        }
        overall.totalWorks = skipped + queued;
        overall.skippedWorks = skipped;
        updateOverallPercent();
        pushLog(`📦 تم تجهيز الأرشيف: ${queued} عمل جديد للمعالجة | ${skipped} متخطّى (منشور سابقاً).`);
        emitState();

        if (queued === 0) {
          archiveRunning = false;
          ap.archive.running = false;
          await db.saveNow();
          currentWork = null;
          overall.mode = ap.watcher.enabled ? 'watcher' : 'idle';
          emitState();
          return;
        }
        await drainQueue();
      } catch (e) {
        archiveRunning = false;
        currentWork = null;
        if (!stopAllFlag) pushLog(`✖ خطأ في سحب الأرشيف: ${e.message || e}`, 'err');
        overall.mode = ap.watcher.enabled ? 'watcher' : 'idle';
        emitState();
      } finally {
        archiveAbort = null;
      }
    })();

    return { ok: true, started: true };
  }

  function pauseArchive() {
    archivePaused = true;
    pushLog('⏸ تم إيقاف الأتمتة مؤقتاً (سيستكمل عند الضغط على استكمال).', 'warn');
    emitState();
    return { ok: true, paused: true };
  }

  function resumeArchive() {
    archivePaused = false;
    releasePauseWaiters();
    pushLog('▶ تم استكمال الأتمتة.');
    emitState();
    return { ok: true, paused: false };
  }

  function stopArchive() {
    stopAllFlag = true;
    archivePaused = false;
    archiveRunning = false;
    const ap = ensureAutopilotDb(db);
    ap.archive.running = false;
    db.save();
    releasePauseWaiters();
    if (archiveAbort) { try { archiveAbort.abort(); } catch {} }
    if (activeController) { try { activeController.abort(); } catch {} }
    for (let i = workQueue.length - 1; i >= 0; i--) {
      if (workQueue[i].mode === 'archive') {
        queuedSet.delete(normalizeUrl(workQueue[i].url));
        workQueue.splice(i, 1);
      }
    }
    pushLog('⏹ تم إيقاف أتمتة الأرشيف.', 'warn');
    emitState();
    return { ok: true, stopped: true };
  }

  async function checkWatcherNow() {
    if (watcherChecking) return { ok: false, busy: true, error: 'الفحص جارٍ بالفعل' };
    watcherChecking = true;
    const ap = ensureAutopilotDb(db);
    const s = getSettings() || {};
    emitState();
    try {
      const domain = (s.customDomains && s.customDomains[0]) || DEFAULT_DOMAINS[0];
      const data = await fetchSiteLatestReleases({ domain, limit: 25 });
      const fetched = Array.isArray(data.items) ? data.items : [];
      ap.watcher.lastChecked = Date.now();
      ap.watcher.lastError = null;

      let added = 0;
      for (const it of fetched) {
        const norm = normalizeUrl(it.url);
        if (!norm) continue;
        if (ap.processedUrls[norm] || queuedSet.has(norm)) continue;
        if (!matchesKeywords(it, ap.watcher.filterKeywords, ap.watcher.excludeKeywords)) continue;
        queuedSet.add(norm);
        // أولوية للإصدارات الجديدة قبل الأرشيف
        workQueue.unshift({ url: norm, title: it.title || norm, mode: 'watcher', opts: { ...ap.watcher } });
        overall.totalWorks++;
        added++;
      }
      await db.saveNow();
      if (added > 0) {
        pushLog(`🆕 المراقب الدائم اكتشف ${added} عمل جديد — تم إدراجه في خط الرفع والنشر فوراً!`);
        if (overall.mode === 'idle') overall.mode = archiveRunning ? 'both' : 'watcher';
        drainQueue();
      } else {
        pushLog(`👁 فحص المراقب الدائم (${data.source || 'live'}): لا توجد أعمال جديدة غير منشورة.`);
      }
      emitState();
      return { ok: true, added, totalChecked: fetched.length };
    } catch (e) {
      ap.watcher.lastChecked = Date.now();
      ap.watcher.lastError = e.message || String(e);
      await db.saveNow();
      pushLog(`⚠ خطأ في المراقب الدائم: ${ap.watcher.lastError}`, 'warn');
      emitState();
      return { ok: false, error: ap.watcher.lastError };
    } finally {
      watcherChecking = false;
      emitState();
    }
  }

  function scheduleWatcherTimer() {
    if (watcherTimer) {
      clearInterval(watcherTimer);
      watcherTimer = null;
    }
    const ap = ensureAutopilotDb(db);
    if (!ap.watcher.enabled) return;
    const mins = Math.max(1, Math.min(180, Number(ap.watcher.intervalMinutes) || 10));
    watcherTimer = setInterval(() => {
      checkWatcherNow().catch(() => {});
    }, mins * 60 * 1000);
    if (watcherTimer.unref) watcherTimer.unref();
  }

  async function startWatcher(opts = {}) {
    const ap = ensureAutopilotDb(db);
    const s = getSettings() || {};
    ap.watcher = {
      ...ap.watcher,
      enabled: true,
      intervalMinutes: Math.max(1, Math.min(180, Number(opts.intervalMinutes ?? ap.watcher.intervalMinutes) || 10)),
      filterKeywords: opts.filterKeywords !== undefined ? normalizeKeywordList(opts.filterKeywords) : ap.watcher.filterKeywords,
      excludeKeywords: opts.excludeKeywords !== undefined ? normalizeKeywordList(opts.excludeKeywords) : ap.watcher.excludeKeywords,
      deleteLocalAfterVerify: opts.deleteLocalAfterVerify !== undefined
        ? !!opts.deleteLocalAfterVerify
        : ap.watcher.deleteLocalAfterVerify,
      quality: opts.quality || ap.watcher.quality || 'best',
      format: opts.format || ap.watcher.format || 'auto',
      subMode: opts.subMode || ap.watcher.subMode || 'soft',
      concurrency: Math.max(1, Math.min(32, Number(opts.concurrency || ap.watcher.concurrency || s.concurrency) || 16)),
    };
    await db.saveNow();
    stopAllFlag = false;
    overall.mode = archiveRunning ? 'both' : 'watcher';
    scheduleWatcherTimer();
    pushLog(`♾️ تم تشغيل المراقبة والنشر الدائم 24/7 كل ${ap.watcher.intervalMinutes} دقيقة.`);
    emitState();
    if (opts.checkImmediately !== false) {
      checkWatcherNow().catch(() => {});
    }
    return { ok: true, enabled: true };
  }

  async function stopWatcher() {
    const ap = ensureAutopilotDb(db);
    ap.watcher.enabled = false;
    await db.saveNow();
    if (watcherTimer) {
      clearInterval(watcherTimer);
      watcherTimer = null;
    }
    for (let i = workQueue.length - 1; i >= 0; i--) {
      if (workQueue[i].mode === 'watcher') {
        queuedSet.delete(normalizeUrl(workQueue[i].url));
        workQueue.splice(i, 1);
      }
    }
    if (!archiveRunning && !workerActive) overall.mode = 'idle';
    pushLog('⏹ تم إيقاف التشغيل الدائم 24/7.', 'warn');
    emitState();
    return { ok: true, enabled: false };
  }

  async function saveConfig(body = {}) {
    const ap = ensureAutopilotDb(db);
    if (body.archive && typeof body.archive === 'object') {
      ap.archive = { ...ap.archive, ...body.archive };
    }
    if (body.watcher && typeof body.watcher === 'object') {
      const next = { ...ap.watcher, ...body.watcher };
      if (body.watcher.filterKeywords !== undefined) next.filterKeywords = normalizeKeywordList(body.watcher.filterKeywords);
      if (body.watcher.excludeKeywords !== undefined) next.excludeKeywords = normalizeKeywordList(body.watcher.excludeKeywords);
      ap.watcher = next;
      if (ap.watcher.enabled) scheduleWatcherTimer();
    }
    await db.saveNow();
    emitState();
    return { ok: true, config: { archive: ap.archive, watcher: ap.watcher } };
  }

  async function resetProcessed() {
    const ap = ensureAutopilotDb(db);
    ap.processedUrls = {};
    ap.processedEpisodes = {};
    await db.saveNow();
    pushLog('🗑 تم تصفير سجل الأعمال المنشورة في الأتمتة.', 'warn');
    emitState();
    return { ok: true };
  }

  function shutdown() {
    stopAllFlag = true;
    releasePauseWaiters();
    if (watcherTimer) { clearInterval(watcherTimer); watcherTimer = null; }
    if (archiveAbort) { try { archiveAbort.abort(); } catch {} }
    if (activeController) { try { activeController.abort(); } catch {} }
  }

  // استكمال المراقب الدائم والأرشيف تلقائياً عند إعادة تشغيل السيرفر لو كانوا مفعّلين في database.json
  function resumeOnBoot() {
    const ap = ensureAutopilotDb(db);
    if (ap.watcher.enabled) {
      overall.mode = ap.archive.running ? 'both' : 'watcher';
      scheduleWatcherTimer();
      pushLog(`♾️ تم استكمال المراقب الدائم تلقائياً كل ${ap.watcher.intervalMinutes} دقيقة.`);
      setTimeout(() => checkWatcherNow().catch(() => {}), 4000).unref?.();
    }
    if (ap.archive.running && !archiveRunning) {
      pushLog('📦 تم استكمال أتمتة الأرشيف المتوقفة تلقائياً (تخطي المنشور سابقاً)...');
      setTimeout(() => {
        if (!archiveRunning && ensureAutopilotDb(db).archive.running) {
          startArchive({ ...ap.archive, skipProcessed: true }).catch(() => {});
        }
      }, 5000).unref?.();
    }
  }

  function resumeWatcherIfEnabled() {
    resumeOnBoot();
  }

  return {
    getState,
    checkReadiness,
    runWorkPipeline,
    startArchive,
    pauseArchive,
    resumeArchive,
    stopArchive,
    startWatcher,
    stopWatcher,
    checkWatcherNow,
    saveConfig,
    resetProcessed,
    resumeWatcherIfEnabled,
    resumeOnBoot,
    shutdown,
  };
}
