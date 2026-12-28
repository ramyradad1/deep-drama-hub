#!/usr/bin/env node
/**
 * Oscar TV (ffzyapi) scraper & downloader.
 *
 * Usage:
 *   node oscar-scrape.mjs --test          Small test run (3 items) -> oscar_tv_catalog/
 *   node oscar-scrape.mjs --catalog       Full catalog scrape (4996 detail pages) -> oscar_tv_catalog.json
 *
 * Notes:
 *   - API list endpoint (ac=list) only has summary + source names.
 *   - Full data (poster, play sources, episodes) requires ac=detail.
 *   - Sources: "feifan" (share page -> signed m3u8) and "ffm3u8" (direct m3u8).
 *   - No subtitle field exists in this API.
 *   - No live TV category exists in this API; LiveBroadcasts/ is created empty.
 */
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.join(ROOT, 'oscar_tv_catalog');
const API = 'http://cj.ffzyapi.com/api.php/provide/vod/';
const UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const FFMPEG = fsSync.existsSync(path.join(ROOT, 'tools', 'ffmpeg.exe'))
    ? path.join(ROOT, 'tools', 'ffmpeg.exe')
    : 'ffmpeg';
const FFPROBE = fsSync.existsSync(path.join(ROOT, 'tools', 'ffprobe.exe'))
    ? path.join(ROOT, 'tools', 'ffprobe.exe')
    : 'ffprobe';

const TEST_IDS = [
    { id: 100742, label: 'Movie' },
    { id: 100909, label: 'Series' },
    { id: 8727, label: 'Variety' },
];

const CATEGORY_BY_TOP_TYPE = { 1: 'Movies', 2: 'Series', 3: 'Variety', 4: 'Anime' };

// ---------------------------------------------------------------- helpers

function safeName(name, max = 90) {
    let s = String(name || 'untitled')
        .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
        .replace(/\s+/g, ' ')
        .replace(/^[.\s]+|[.\s]+$/g, '');
    if (!s) s = 'untitled';
    if (s.length > max) s = s.slice(0, max).trim();
    return s;
}

function categoryOf(item) {
    return CATEGORY_BY_TOP_TYPE[Number(item.type_id_1)] || 'Other';
}

function parseSources(item) {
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

async function fetchJson(url, timeoutMs = 30000) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
        const res = await fetch(url, {
            headers: { 'User-Agent': UA, Accept: 'application/json,text/plain,*/*' },
            signal: ctrl.signal,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const text = await res.text();
        return JSON.parse(text);
    } finally {
        clearTimeout(t);
    }
}

async function fetchDetail(id) {
    const data = await fetchJson(`${API}?ac=detail&ids=${id}`);
    if (data.code !== 1 || !Array.isArray(data.list) || !data.list.length) {
        throw new Error(`detail request failed for id=${id}: ${JSON.stringify(data).slice(0, 200)}`);
    }
    return data.list[0];
}

function runProcess(bin, args, { timeoutMs = 15 * 60 * 1000 } = {}) {
    return new Promise((resolve) => {
        const child = spawn(bin, args, { windowsHide: true });
        let stdout = '';
        let stderr = '';
        let killed = false;
        const timer = setTimeout(() => {
            killed = true;
            try { child.kill('SIGKILL'); } catch {}
        }, timeoutMs);
        child.stdout.on('data', (d) => { stdout += d.toString(); });
        child.stderr.on('data', (d) => { stderr += d.toString(); });
        child.on('error', (err) => {
            clearTimeout(timer);
            resolve({ code: -1, stdout, stderr: `${stderr}\n${err.message}`, killed });
        });
        child.on('close', (code) => {
            clearTimeout(timer);
            resolve({ code, stdout, stderr, killed });
        });
    });
}

async function probeDuration(file) {
    const r = await runProcess(FFPROBE, [
        '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file,
    ], { timeoutMs: 30000 });
    const n = parseFloat(r.stdout.trim());
    return Number.isFinite(n) ? Math.round(n * 10) / 10 : null;
}

// ---------------------------------------------------------------- download

async function downloadPoster(posterUrl, destDir) {
    const res = await fetch(posterUrl, { headers: { 'User-Agent': UA, Referer: new URL(posterUrl).origin + '/' } });
    if (!res.ok) throw new Error(`poster HTTP ${res.status}`);
    const type = res.headers.get('content-type') || '';
    const ext = type.includes('png') ? '.png' : type.includes('webp') ? '.webp' : '.jpg';
    const buf = Buffer.from(await res.arrayBuffer());
    const dest = path.join(destDir, `poster${ext}`);
    await fs.writeFile(dest, buf);
    return { path: dest, bytes: buf.length };
}

/**
 * Resolve a play page URL into a directly playable stream URL.
 * - "ffm3u8" source: already a direct m3u8.
 * - "feifan" source: share page embedding `const url = "/.../index.m3u8?sign=..."`.
 */
async function resolveStreamUrl(sourceName, episodeUrl) {
    if (/\.m3u8(\?|$)/i.test(episodeUrl) || /\.mp4(\?|$)/i.test(episodeUrl)) {
        return { url: episodeUrl, kind: 'direct' };
    }
    // Share page (feifan or similar)
    const res = await fetch(episodeUrl, {
        headers: { 'User-Agent': UA, Accept: 'text/html,*/*' },
    });
    if (!res.ok) throw new Error(`share page HTTP ${res.status}`);
    const html = await res.text();
    const m =
        html.match(/const\s+url\s*=\s*["']([^"']+)["']/) ||
        html.match(/url\s*:\s*["']([^"']+\.m3u8[^"']*)["']/);
    if (!m) throw new Error('no m3u8 url found in share page');
    const abs = new URL(m[1], episodeUrl).href;
    return { url: abs, kind: `share(${sourceName})` };
}

async function downloadStream(streamUrl, destFile, { limitSec = 0, timeoutMs = 45 * 60 * 1000 } = {}) {
    const origin = new URL(streamUrl).origin + '/';
    const args = [
        '-hide_banner', '-loglevel', 'error', '-y',
        '-user_agent', UA,
        '-referer', origin,
        '-i', streamUrl,
        '-c', 'copy',
        '-bsf:a', 'aac_adtstoasc',
        '-movflags', '+faststart',
    ];
    if (limitSec > 0) args.push('-t', String(limitSec));
    args.push(destFile);
    const r = await runProcess(FFMPEG, args, { timeoutMs });
    if (r.code !== 0) {
        const err = (r.stderr || '').trim().split('\n').slice(-6).join(' | ');
        // Remove partial/corrupt output so it never gets mistaken for a good file.
        try { await fs.unlink(destFile); } catch {}
        throw new Error(r.killed ? 'ffmpeg timed out' : `ffmpeg exit ${r.code}: ${err}`);
    }
    const st = await fs.stat(destFile);
    if (!st.size) throw new Error('ffmpeg produced empty file');
    return { bytes: st.size, duration: await probeDuration(destFile) };
}

function stripHtml(s) {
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

function buildInfoText(item, sources) {
    const L = [];
    L.push(`العنوان: ${item.vod_name || ''}`);
    if (item.vod_sub) L.push(`الاسم البديل: ${item.vod_sub}`);
    if (item.vod_en) L.push(`الاسم الإنجليزي/المعرّف: ${item.vod_en}`);
    L.push(`المعرّف (vod_id): ${item.vod_id}`);
    L.push(`التصنيف: ${item.type_name || ''} (${categoryOf(item)})`);
    if (item.vod_class) L.push(`النوع الفني: ${item.vod_class}`);
    if (item.vod_remarks) L.push(`الحالة/الملاحظات: ${item.vod_remarks}`);
    if (item.vod_year) L.push(`سنة الإنتاج: ${item.vod_year}`);
    if (item.vod_area) L.push(`المنطقة: ${item.vod_area}`);
    if (item.vod_lang) L.push(`اللغة: ${item.vod_lang}`);
    if (item.vod_score) L.push(`التقييم: ${item.vod_score}${item.vod_douban_score ? ` (Douban: ${item.vod_douban_score})` : ''}`);
    if (item.vod_director) L.push(`المخرج: ${item.vod_director}`);
    if (item.vod_actor) L.push(`الممثلون: ${item.vod_actor}`);
    if (item.vod_writer) L.push(`الكتابة: ${item.vod_writer}`);
    if (item.vod_pubdate) L.push(`تاريخ الإصدار: ${item.vod_pubdate}`);
    if (item.vod_total) L.push(`عدد الحلقات: ${item.vod_total}`);
    if (item.vod_duration) L.push(`المدة: ${item.vod_duration}`);
    if (item.vod_time) L.push(`آخر تحديث في الـ API: ${item.vod_time}`);
    if (item.vod_pic) L.push(`رابط البوستر: ${item.vod_pic}`);
    if (item.vod_douban_id) L.push(`Douban ID: ${item.vod_douban_id}`);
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
    L.push(stripHtml(item.vod_content || item.vod_blurb || '') || '(غير متوفر)');
    L.push('');
    return L.join('\n');
}

async function saveMetadata(item, sources, destDir) {
    const jsonPath = path.join(destDir, 'metadata.json');
    await fs.writeFile(jsonPath, JSON.stringify(item, null, 2), 'utf8');
    const infoPath = path.join(destDir, 'info.txt');
    await fs.writeFile(infoPath, buildInfoText(item, sources), 'utf8');
    return {
        json: path.relative(ROOT, jsonPath),
        txt: path.relative(ROOT, infoPath),
    };
}

// ---------------------------------------------------------------- test run

async function runTest({ sampleSec = 60 } = {}) {
    await fs.mkdir(OUT_DIR, { recursive: true });
    // Keep LiveBroadcasts folder present but empty (no live category in API).
    await fs.mkdir(path.join(OUT_DIR, 'LiveBroadcasts'), { recursive: true });

    const report = {
        startedAt: new Date().toISOString(),
        videoMode: sampleSec > 0 ? `sample-${sampleSec}s` : 'full',
        items: [],
    };

    for (const { id } of TEST_IDS) {
        const item = await fetchDetail(id);
        const category = categoryOf(item);
        const sources = parseSources(item);
        const hasSubtitles = Object.keys(item).some((k) => /subtitle|sub_?url/i.test(k));
        const folder = path.join(OUT_DIR, category, `${safeName(item.vod_name)} [${item.vod_id}]`);
        await fs.mkdir(folder, { recursive: true });

        console.log(`\n=== [${category}] ${item.vod_name} (id=${item.vod_id}, type=${item.type_name}) ===`);
        const entry = {
            id: item.vod_id,
            name: item.vod_name,
            category,
            type_id: item.type_id,
            type_name: item.type_name,
            remarks: item.vod_remarks,
            folder: path.relative(ROOT, folder),
            poster: null,
            metadata: null,
            subtitles: hasSubtitles ? 'field-present' : 'not-available-in-api',
            sources: [],
        };

        // Title, description and all other info (metadata.json + readable info.txt)
        try {
            entry.metadata = await saveMetadata(item, sources, folder);
            console.log(`  metadata OK: ${entry.metadata.json} + ${entry.metadata.txt}`);
        } catch (e) {
            entry.metadata = { error: e.message };
            console.log(`  metadata FAILED: ${e.message}`);
        }

        // Poster
        if (item.vod_pic) {
            try {
                const p = await downloadPoster(item.vod_pic, folder);
                entry.poster = { ok: true, path: path.relative(ROOT, p.path), bytes: p.bytes };
                console.log(`  poster OK (${p.bytes} bytes) -> ${path.relative(ROOT, p.path)}`);
            } catch (e) {
                entry.poster = { ok: false, url: item.vod_pic, error: e.message };
                console.log(`  poster FAILED: ${e.message}`);
            }
        } else {
            entry.poster = { ok: false, error: 'no vod_pic' };
        }

        // Each source: try to resolve and download the test episode.
        for (const src of sources) {
            const srcReport = {
                source: src.name,
                episodeCount: src.episodes.length,
                testedEpisode: null,
                pageUrl: null,
                resolvedStreamUrl: null,
                resolveKind: null,
                download: null,
                error: null,
            };
            entry.sources.push(srcReport);

            // Movie -> first episode; series/variety -> latest (last) episode.
            const idx = category === 'Movies' ? 0 : src.episodes.length - 1;
            const ep = src.episodes[idx];
            srcReport.testedEpisode = ep.name || `#${idx + 1}`;
            srcReport.pageUrl = ep.url;

            console.log(`  [${src.name}] ${src.episodes.length} episodes, testing "${srcReport.testedEpisode}"`);
            try {
                const resolved = await resolveStreamUrl(src.name, ep.url);
                srcReport.resolvedStreamUrl = resolved.url;
                srcReport.resolveKind = resolved.kind;
                console.log(`    resolved -> ${resolved.url.slice(0, 120)}`);

                const suffix = sampleSec > 0 ? `_sample${sampleSec}s` : '';
                const epFile = `${safeName(src.name, 30)}_${safeName(srcReport.testedEpisode, 40)}${suffix}.mp4`;
                const dest = path.join(folder, epFile);
                const dl = await downloadStream(resolved.url, dest, { limitSec: sampleSec });
                srcReport.download = {
                    ok: true,
                    path: path.relative(ROOT, dest),
                    bytes: dl.bytes,
                    durationSec: dl.duration,
                    mode: sampleSec > 0 ? `sample-${sampleSec}s` : 'full',
                };
                console.log(`    download OK: ${(dl.bytes / 1048576).toFixed(2)} MB, ${dl.duration}s -> ${path.relative(ROOT, dest)}`);
            } catch (e) {
                srcReport.error = e.message;
                console.log(`    FAILED: ${e.message}`);
            }
        }

        report.items.push(entry);
    }

    report.finishedAt = new Date().toISOString();
    report.summary = {
        items: report.items.length,
        metadataOk: report.items.filter((i) => i.metadata && !i.metadata.error).length,
        postersOk: report.items.filter((i) => i.poster && i.poster.ok).length,
        sourceAttempts: report.items.reduce((n, i) => n + i.sources.length, 0),
        sourceOk: report.items.reduce((n, i) => n + i.sources.filter((s) => s.download && s.download.ok).length, 0),
    };

    const reportPath = path.join(OUT_DIR, 'test_report.json');
    await fs.writeFile(reportPath, JSON.stringify(report, null, 2), 'utf8');
    console.log('\n=== TEST SUMMARY ===');
    console.log(JSON.stringify(report.summary));
    console.log(`Report: ${path.relative(ROOT, reportPath)}`);
}

// ---------------------------------------------------------------- full catalog

const CATALOG_DIR = path.join(OUT_DIR, 'catalog_data');
const PAGES_DIR = path.join(CATALOG_DIR, 'pages');
const REL_VOD_FIELDS = [
    'vod_sub', 'vod_en', 'vod_remarks', 'vod_year', 'vod_area', 'vod_lang', 'vod_class',
    'vod_actor', 'vod_director', 'vod_writer', 'vod_blurb', 'vod_content', 'vod_score',
    'vod_douban_score', 'vod_pubdate', 'vod_total', 'vod_serial', 'vod_time', 'vod_pic',
];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function normalizeItem(item) {
    const rec = {
        vod_id: item.vod_id,
        vod_name: item.vod_name,
        type_id: item.type_id,
        type_id_1: item.type_id_1,
        type_name: item.type_name,
        category: categoryOf(item),
        play_from: String(item.vod_play_from || '').split('$$$').filter(Boolean),
        sources: parseSources(item),
    };
    for (const f of REL_VOD_FIELDS) rec[f] = item[f] ?? '';
    return rec;
}

async function fetchCatalogPage(page, attempt = 1) {
    const file = path.join(PAGES_DIR, `page_${String(page).padStart(5, '0')}.json`);
    if (fsSync.existsSync(file)) return { page, cached: true };
    try {
        const data = await fetchJson(`${API}?ac=detail&pg=${page}`, 60000);
        if (data.code !== 1 || !Array.isArray(data.list)) throw new Error('bad response');
        const payload = {
            page,
            pagecount: data.pagecount,
            total: data.total,
            fetchedAt: new Date().toISOString(),
            items: data.list.map(normalizeItem),
        };
        const tmp = file + '.tmp';
        await fs.writeFile(tmp, JSON.stringify(payload), 'utf8');
        await fs.rename(tmp, file);
        return { page, cached: false, count: payload.items.length, pagecount: data.pagecount };
    } catch (e) {
        if (attempt < 5) {
            await sleep(800 * attempt);
            return fetchCatalogPage(page, attempt + 1);
        }
        throw e;
    }
}

async function runCatalog() {
    await fs.mkdir(PAGES_DIR, { recursive: true });
    // Also keep an (empty) LiveBroadcasts folder in the catalog tree
    await fs.mkdir(path.join(OUT_DIR, 'LiveBroadcasts'), { recursive: true });

    console.log('Fetching page 1 to discover pagecount...');
    const first = await fetchCatalogPage(1);
    const firstFile = path.join(PAGES_DIR, 'page_00001.json');
    const firstPayload = JSON.parse(await fs.readFile(firstFile, 'utf8'));
    const pagecount = firstPayload.pagecount || 4996;
    console.log(`pagecount=${pagecount}, total=${firstPayload.total}, page1 items=${firstPayload.items.length}`);

    const CONCURRENCY = 4;
    let nextPage = 2;
    let done = 0;
    let failed = [];
    const t0 = Date.now();

    async function worker() {
        while (true) {
            const page = nextPage++;
            if (page > pagecount) return;
            try {
                await fetchCatalogPage(page);
            } catch (e) {
                failed.push({ page, error: e.message });
            }
            done++;
            if (done % 100 === 0 || done === pagecount - 1) {
                const elapsed = ((Date.now() - t0) / 1000).toFixed(0);
                const rate = (done / Math.max(1, Number(elapsed))).toFixed(2);
                console.log(`[catalog] ${done}/${pagecount - 1} pages (${rate} p/s), failed=${failed.length}`);
            }
        }
    }
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));

    if (failed.length) {
        console.log(`Retrying ${failed.length} failed pages...`);
        const retryFailed = [];
        for (const f of failed) {
            try { await fetchCatalogPage(f.page); } catch (e) { retryFailed.push({ page: f.page, error: e.message }); }
        }
        failed = retryFailed;
        console.log(`Still failed after retry: ${failed.length}`);
    }

    // Build JSONL outputs in page order
    const jsonlPath = path.join(OUT_DIR, 'catalog.jsonl');
    const catPaths = {};
    for (const c of ['Movies', 'Series', 'Variety', 'Anime', 'Other']) {
        catPaths[c] = path.join(OUT_DIR, `catalog_${c}.jsonl`);
        await fs.writeFile(catPaths[c], '', 'utf8');
    }
    await fs.writeFile(jsonlPath, '', 'utf8');

    const summary = {
        generatedAt: new Date().toISOString(),
        pagecount,
        pagesFailed: failed,
        titles: 0,
        withPoster: 0,
        withSources: 0,
        totalEpisodesPerSource: 0,
        categories: {},
        types: {},
        sources: {},
    };
    const streams = {};
    for (const [c, p] of Object.entries(catPaths)) streams[c] = fsSync.createWriteStream(p, { flags: 'a' });
    const allStream = fsSync.createWriteStream(jsonlPath, { flags: 'a' });

    for (let page = 1; page <= pagecount; page++) {
        const file = path.join(PAGES_DIR, `page_${String(page).padStart(5, '0')}.json`);
        if (!fsSync.existsSync(file)) continue;
        const payload = JSON.parse(await fs.readFile(file, 'utf8'));
        for (const rec of payload.items) {
            summary.titles++;
            if (rec.vod_pic) summary.withPoster++;
            if (rec.sources.length) summary.withSources++;
            summary.categories[rec.category] = (summary.categories[rec.category] || 0) + 1;
            const tk = `${rec.type_id}:${rec.type_name}`;
            summary.types[tk] = (summary.types[tk] || 0) + 1;
            for (const s of rec.sources) {
                summary.sources[s.name] = (summary.sources[s.name] || 0) + 1;
                summary.totalEpisodesPerSource += s.episodes.length;
            }
            const line = JSON.stringify(rec) + '\n';
            allStream.write(line);
            (streams[rec.category] || streams.Other).write(line);
        }
    }
    await Promise.all([allStream, ...Object.values(streams)].map((s) => new Promise((r) => s.end(r))));

    const summaryPath = path.join(OUT_DIR, 'catalog_summary.json');
    await fs.writeFile(summaryPath, JSON.stringify(summary, null, 2), 'utf8');
    console.log('\n=== CATALOG SUMMARY ===');
    console.log(JSON.stringify({ ...summary, pagesFailed: summary.pagesFailed.length }, null, 2));
    console.log(`Saved: ${path.relative(ROOT, jsonlPath)} + per-category JSONL + ${path.relative(ROOT, summaryPath)}`);
}

// ---------------------------------------------------------------- main

const argv = process.argv.slice(2);
const args = new Set(argv);
let sampleSec = 60;
if (args.has('--full')) sampleSec = 0;
const si = argv.indexOf('--sample');
if (si !== -1 && argv[si + 1] && /^\d+$/.test(argv[si + 1])) sampleSec = Number(argv[si + 1]);

let runner = null;
if (args.has('--catalog')) runner = runCatalog;
else if (args.has('--test') || argv.length === 0) runner = () => runTest({ sampleSec });
if (!runner) {
    console.log('Usage: node oscar-scrape.mjs --test [--sample 60 | --full] | --catalog');
    process.exit(1);
}
runner().catch((e) => {
    console.error('FATAL:', e);
    process.exit(1);
});
