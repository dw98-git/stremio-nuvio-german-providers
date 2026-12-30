'use strict';
// Lightweight parallel metadata prober for resolved stream URLs.
//
// Extracts real technical details so Nuvio/Stremio stream cards can display:
//   - Resolution (1080p, 720p, 480p, 360p, 4K) from HLS #EXT-X-STREAM-INF
//   - Bitrate (e.g. "1,4 Mbit/s" / "885 kbit/s") from HLS AVERAGE-BANDWIDTH /
//     BANDWIDTH or MP4 Content-Length / TMDB runtime
//   - File size (exact for MP4 via HEAD / Range 0-0; estimated "≈ ..." for HLS
//     via bitrate * TMDB runtime)
//
// Results are cached by URL (default 30 min) and bounded by strict per-request
// and overall timeouts so scraping stays snappy.

const { TtlCache } = require('./cache');
const { sanitizeHeaders, fetchWithSafeRedirects } = require('./proxy');

function envInt(name, fallback, min) {
    const n = parseInt(process.env[name] || '', 10);
    return Number.isFinite(n) ? Math.max(min, n) : fallback;
}

const PROBE_ENABLED = !/^(0|false|no|off)$/i.test(process.env.PROBE_METADATA || 'true');
const PROBE_CACHE_TTL_MS = envInt('PROBE_CACHE_TTL_SECONDS', 1800, 60) * 1000;
const PROBE_PER_URL_TIMEOUT_MS = envInt('PROBE_PER_URL_TIMEOUT_MS', 2500, 800);
const PROBE_OVERALL_TIMEOUT_MS = envInt('PROBE_OVERALL_TIMEOUT_MS', 4500, 1500);
const PROBE_CONCURRENCY = envInt('PROBE_CONCURRENCY', 10, 2);
const MAX_PROBE_PLAYLIST_BYTES = 2 * 1024 * 1024;
const RUNTIME_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

const probeCache = new TtlCache(PROBE_CACHE_TTL_MS, 4000);
const runtimeCache = new TtlCache(RUNTIME_CACHE_TTL_MS, 10000);

// Width-aware label so cinemascope BluRays like 1920x800 show 1080p (not 800p)
function formatResolution(width, height) {
    const w = Number(width) || 0;
    const h = Number(height) || 0;
    if (!w && !h) return null;
    if (w >= 3600 || h >= 2000) return '4K';
    if (w >= 2400 || h >= 1350) return '1440p';
    if (w >= 1800 || h >= 1000) return '1080p';
    if (w >= 1260 || h >= 680) return '720p';
    if (h >= 540 && h <= 600 && w < 1000) return '576p';
    if (w >= 800 || h >= 460) return '480p';
    if (h >= 340) return '360p';
    return h ? h + 'p' : null;
}

function formatSize(bytes, decimalSep = ',') {
    const b = Number(bytes);
    if (!Number.isFinite(b) || b <= 0) return null;
    if (b >= 1024 * 1024 * 1024) {
        const s = (b / (1024 * 1024 * 1024)).toFixed(2);
        return (decimalSep === '.' ? s : s.replace('.', decimalSep)) + ' GB';
    }
    const mb = b / (1024 * 1024);
    const s = mb >= 100 ? Math.round(mb).toString() : mb.toFixed(1);
    return (decimalSep === '.' ? s : s.replace('.', decimalSep)) + ' MB';
}

function formatBitrate(bps, decimalSep = ',') {
    const v = Number(bps);
    if (!Number.isFinite(v) || v <= 0) return null;
    if (v >= 1000000) {
        const s = (v / 1000000).toFixed(1);
        return (decimalSep === '.' ? s : s.replace('.', decimalSep)) + ' Mbit/s';
    }
    return Math.round(v / 1000) + ' kbit/s';
}

// Parse highest-quality variant from an HLS master playlist
function parseHlsMaster(text) {
    let best = null;
    const lines = String(text || '').split(/\r?\n/);
    for (const line of lines) {
        if (!line.startsWith('#EXT-X-STREAM-INF:')) continue;
        const avgM = line.match(/AVERAGE-BANDWIDTH=(\d+)/i);
        const bwM = line.match(/(?:^|,)BANDWIDTH=(\d+)/i);
        const resM = line.match(/RESOLUTION=(\d+)x(\d+)/i);
        const avgBw = avgM ? Number(avgM[1]) : 0;
        const peakBw = bwM ? Number(bwM[1]) : 0;
        const effectiveBw = avgBw || peakBw;
        const width = resM ? Number(resM[1]) : 0;
        const height = resM ? Number(resM[2]) : 0;
        const score = (width * height) * 1000 + effectiveBw;
        if (!best || score > best.score) {
            best = {
                width,
                height,
                resolution: formatResolution(width, height),
                bitrateBps: effectiveBw || null,
                isAvgBitrate: !!avgBw,
                score,
            };
        }
    }
    return best ? {
        resolution: best.resolution,
        width: best.width,
        height: best.height,
        bitrateBps: best.bitrateBps,
        isAvgBitrate: best.isAvgBitrate,
    } : null;
}

const mediaMetaCache = new TtlCache(RUNTIME_CACHE_TTL_MS, 10000);

async function fetchTmdbBaseMeta(tmdbId, isTv, apiKey) {
    const key = (isTv ? 'tv:' : 'movie:') + tmdbId;
    const cached = mediaMetaCache.get(key);
    if (cached !== undefined) return cached;

    let meta = null;
    try {
        const url = `https://api.themoviedb.org/3/${isTv ? 'tv' : 'movie'}/${encodeURIComponent(tmdbId)}?api_key=${apiKey}&language=en-US`;
        const r = await fetch(url, { signal: AbortSignal.timeout(3000) });
        if (r.ok) {
            const d = await r.json();
            if (d) {
                const title = isTv ? (d.name || d.original_name || null) : (d.title || d.original_title || null);
                const originalTitle = isTv ? (d.original_name || null) : (d.original_title || null);
                const dateStr = isTv ? d.first_air_date : d.release_date;
                const year = dateStr && /^\d{4}/.test(dateStr) ? dateStr.slice(0, 4) : null;
                let fallbackRuntimeSec = null;
                if (isTv) {
                    const rt = (Array.isArray(d.episode_run_time) && d.episode_run_time[0]) || (d.last_episode_to_air && d.last_episode_to_air.runtime);
                    if (Number(rt) > 0) fallbackRuntimeSec = Number(rt) * 60;
                } else if (Number(d.runtime) > 0) {
                    fallbackRuntimeSec = Number(d.runtime) * 60;
                }
                meta = { title, originalTitle, year, fallbackRuntimeSec };
            }
        }
    } catch { /* ignore */ }

    mediaMetaCache.set(key, meta, meta ? RUNTIME_CACHE_TTL_MS : 10 * 60 * 1000);
    return meta;
}

async function fetchEpisodeRuntimeSec(tmdbId, season, episode, apiKey) {
    if (season == null || episode == null) return null;
    const key = `ep:${tmdbId}:${season}:${episode}`;
    const cached = runtimeCache.get(key);
    if (cached !== undefined) return cached;

    let sec = null;
    try {
        const epUrl = `https://api.themoviedb.org/3/tv/${encodeURIComponent(tmdbId)}/season/${encodeURIComponent(season)}/episode/${encodeURIComponent(episode)}?api_key=${apiKey}&language=en-US`;
        const r = await fetch(epUrl, { signal: AbortSignal.timeout(3000) });
        if (r.ok) {
            const d = await r.json();
            if (d && Number(d.runtime) > 0) sec = Number(d.runtime) * 60;
        }
    } catch { /* ignore */ }

    runtimeCache.set(key, sec, sec ? RUNTIME_CACHE_TTL_MS : 10 * 60 * 1000);
    return sec;
}

// Lookup movie or episode metadata (title, originalTitle, year, runtimeSec) via TMDB, heavily cached.
async function getMediaInfo(tmdbId, mediaType, season, episode) {
    const isTv = mediaType === 'tv' || mediaType === 'series';
    const base = {
        runtimeSec: null,
        title: null,
        originalTitle: null,
        year: null,
        mediaType: isTv ? 'tv' : 'movie',
        season: isTv && season != null ? Number(season) : null,
        episode: isTv && episode != null ? Number(episode) : null,
    };
    if (!tmdbId) return base;

    const apiKey = process.env.TMDB_API_KEY || '';
    if (!apiKey) return base;

    if (isTv) {
        const [meta, epSec] = await Promise.all([
            fetchTmdbBaseMeta(tmdbId, true, apiKey),
            fetchEpisodeRuntimeSec(tmdbId, season, episode, apiKey),
        ]);
        if (meta) {
            base.title = meta.title;
            base.originalTitle = meta.originalTitle;
            base.year = meta.year;
        }
        base.runtimeSec = epSec || (meta ? meta.fallbackRuntimeSec : null);
        return base;
    }

    const meta = await fetchTmdbBaseMeta(tmdbId, false, apiKey);
    if (meta) {
        base.title = meta.title;
        base.originalTitle = meta.originalTitle;
        base.year = meta.year;
        base.runtimeSec = meta.fallbackRuntimeSec;
    }
    return base;
}

// Lookup movie or episode runtime (seconds) via TMDB, heavily cached
async function getRuntimeSeconds(tmdbId, mediaType, season, episode) {
    const info = await getMediaInfo(tmdbId, mediaType, season, episode);
    return info ? info.runtimeSec : null;
}

function isHlsUrl(url) {
    return /\.m3u8(\?|$)|\/hls/i.test(url);
}

function isMp4Url(url) {
    return /\.mp4(\?|\/|$)|\/download\/|\/get_file\//i.test(url);
}

function makeHeaders(raw) {
    const h = sanitizeHeaders(raw);
    if (!Object.keys(h).some(k => k.toLowerCase() === 'user-agent')) {
        h['User-Agent'] = UA;
    }
    return h;
}

function cancelBody(res) {
    if (res && res.body && typeof res.body.cancel === 'function') {
        res.body.cancel().catch(() => {});
    }
}

async function probeOne(url, rawHeaders) {
    const cached = probeCache.get(url);
    if (cached !== undefined) return cached;

    const headers = makeHeaders(rawHeaders);
    let result = null;

    try {
        if (isHlsUrl(url)) {
            const { upstream: r, finalUrl } = await fetchWithSafeRedirects(
                url,
                'GET',
                Object.assign({}, headers, { 'Accept-Encoding': 'identity' }),
                AbortSignal.timeout(PROBE_PER_URL_TIMEOUT_MS)
            );
            if (r.status === 404 || r.status === 410) {
                cancelBody(r);
                result = { kind: 'dead', dead: true, status: r.status };
            } else {
                const cl = parseInt(r.headers.get('content-length') || '0', 10);
                const ct = (r.headers.get('content-type') || '').toLowerCase();
                if (r.ok && (!Number.isFinite(cl) || cl <= MAX_PROBE_PLAYLIST_BYTES) && (/mpegurl|text\/|octet-stream/i.test(ct) || isHlsUrl(finalUrl || url))) {
                    const txt = await r.text();
                    if (txt.trimStart().startsWith('#EXTM3U')) {
                        const info = parseHlsMaster(txt);
                        if (info) {
                            result = {
                                kind: 'hls',
                                resolution: info.resolution,
                                bitrateBps: info.bitrateBps,
                                isAvgBitrate: info.isAvgBitrate,
                                sizeBytes: null,
                            };
                        }
                    }
                } else {
                    cancelBody(r);
                }
            }
        } else if (isMp4Url(url)) {
            let size = null;
            let deadStatus = null;
            try {
                const { upstream: r } = await fetchWithSafeRedirects(
                    url,
                    'HEAD',
                    headers,
                    AbortSignal.timeout(PROBE_PER_URL_TIMEOUT_MS)
                );
                if (r.status === 404 || r.status === 410) {
                    deadStatus = r.status;
                } else if (r.ok) {
                    const cl = parseInt(r.headers.get('content-length') || '0', 10);
                    if (cl > 1024 * 1024) size = cl; // ignore tiny error bodies
                }
                cancelBody(r);
            } catch { /* fall through to Range 0-0 */ }
            if (!size && !deadStatus) {
                const { upstream: r } = await fetchWithSafeRedirects(
                    url,
                    'GET',
                    Object.assign({}, headers, { Range: 'bytes=0-0' }),
                    AbortSignal.timeout(PROBE_PER_URL_TIMEOUT_MS)
                );
                try {
                    if (r.status === 404 || r.status === 410) {
                        deadStatus = r.status;
                    } else if (r.status === 206 || r.ok) {
                        const cr = r.headers.get('content-range') || '';
                        const m = cr.match(/\/(\d+)\s*$/);
                        if (m && Number(m[1]) > 1024 * 1024) size = Number(m[1]);
                        else {
                            const cl = parseInt(r.headers.get('content-length') || '0', 10);
                            if (cl > 1024 * 1024) size = cl;
                        }
                    }
                } finally {
                    cancelBody(r);
                }
            }
            if (deadStatus) {
                result = { kind: 'dead', dead: true, status: deadStatus };
            } else if (size) {
                result = {
                    kind: 'mp4',
                    resolution: null,
                    bitrateBps: null,
                    isAvgBitrate: false,
                    sizeBytes: size,
                };
            }
        }
    } catch { /* silent: probing is best-effort */ }

    probeCache.set(url, result, result && !result.dead ? PROBE_CACHE_TTL_MS : 5 * 60 * 1000);
    return result;
}

function enrichProbeInfo(info, runtimeSec) {
    if (!info) return null;
    if (info.dead) return { dead: true, status: info.status };
    let sizeBytes = info.sizeBytes;
    let sizeEstimated = false;
    let bitrateBps = info.bitrateBps;
    let bitrateEstimated = false;

    if (info.kind === 'hls') {
        if (bitrateBps && runtimeSec > 0) {
            sizeBytes = Math.round((bitrateBps * runtimeSec) / 8);
            sizeEstimated = true;
        }
        if (bitrateBps && !info.isAvgBitrate) bitrateEstimated = true;
    } else if (info.kind === 'mp4') {
        if (sizeBytes && runtimeSec > 0) {
            bitrateBps = Math.round((sizeBytes * 8) / runtimeSec);
            bitrateEstimated = true;
        }
    }

    return {
        resolution: info.resolution,
        sizeBytes,
        sizeEstimated,
        bitrateBps,
        bitrateEstimated,
    };
}

// Incremental prober that starts probing URLs as soon as individual providers finish,
// overlapping probe latency with slower providers.
function createLiveProber() {
    const queue = [];
    const seen = new Set();
    const rawResults = new Map();
    let activeWorkers = 0;
    let waiters = [];

    const checkIdle = () => {
        if (activeWorkers === 0 && queue.length === 0 && waiters.length) {
            const list = waiters.splice(0);
            for (const fn of list) fn();
        }
    };

    const pump = () => {
        if (!PROBE_ENABLED) return;
        while (activeWorkers < PROBE_CONCURRENCY && queue.length > 0) {
            const item = queue.shift();
            activeWorkers++;
            probeOne(item.url, item.headers)
                .then(info => { if (info) rawResults.set(item.url, info); })
                .catch(() => {})
                .finally(() => {
                    activeWorkers--;
                    pump();
                    checkIdle();
                });
        }
    };

    return {
        add(url, headers) {
            if (!PROBE_ENABLED || !url || !/^https?:\/\//i.test(url) || seen.has(url)) return;
            seen.add(url);
            queue.push({ url, headers });
            pump();
        },
        async finish(runtimeSec, maxWaitMs) {
            if (PROBE_ENABLED && (activeWorkers > 0 || queue.length > 0)) {
                const waitMs = Number.isFinite(maxWaitMs) ? maxWaitMs : PROBE_OVERALL_TIMEOUT_MS;
                await Promise.race([
                    new Promise(resolve => {
                        if (activeWorkers === 0 && queue.length === 0) resolve();
                        else waiters.push(resolve);
                    }),
                    new Promise(resolve => setTimeout(resolve, waitMs)),
                ]);
            }
            const out = new Map();
            for (const [url, info] of rawResults) {
                const enriched = enrichProbeInfo(info, runtimeSec);
                if (enriched) out.set(url, enriched);
            }
            return out;
        },
    };
}

// Probe a list of raw stream objects in parallel with bounded concurrency & overall timeout.
// Returns a Map(url -> { resolution, sizeBytes, sizeEstimated, bitrateBps, bitrateEstimated } | { dead: true })
async function probeStreams(rawStreams, runtimeSec) {
    const prober = createLiveProber();
    if (!PROBE_ENABLED || !Array.isArray(rawStreams) || !rawStreams.length) return new Map();
    for (const s of rawStreams) {
        if (s && s.url) prober.add(s.url, s.headers);
    }
    return prober.finish(runtimeSec, PROBE_OVERALL_TIMEOUT_MS + 200);
}

module.exports = {
    PROBE_ENABLED,
    probeOne,
    probeStreams,
    createLiveProber,
    getMediaInfo,
    getRuntimeSeconds,
    formatSize,
    formatBitrate,
    formatResolution,
    parseHlsMaster,
};
