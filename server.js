'use strict';
// German Providers — self-hosted Nuvio/Stremio addon server (Proxy-first Hybrid).
//
// Endpoints:
//   GET  /                                      interactive /configure UI
//   GET  /configure                             interactive configuration UI
//   GET  /c/{cfg}/configure                     re-open config UI with existing settings
//   GET  /manifest.json                         default addon manifest
//   GET  /c/{cfg}/manifest.json                 per-URL configured manifest
//   GET  /{hybrid|direct|proxy}/manifest.json   mode shortcut manifests
//   POST /api/serienstream/login                check credentials, return them encrypted for the config URL
//   GET  /stream/{type}/{id}.json               stream results (also under /c/{cfg} or /{mode})
//   GET|HEAD /p/{id}.{ext}                      short registered proxy URL
//   GET|HEAD /ps/{payload}.{sig}.{ext}          stateless HMAC-signed proxy URL (HLS segments)
//   GET  /health                                liveness + config summary

const dns = require('dns');
const http = require('http');
const { createHash } = require('crypto');

if (typeof dns.setDefaultResultOrder === 'function') {
    dns.setDefaultResultOrder('ipv4first');
}

const { installEgressProxy, getEgressProxyStatus } = require('./lib/egress');
const { installDnsFallback, probeSystemDns, getDnsFallbackStatus } = require('./lib/dnsFallback');
const { loadProviders, providersForType } = require('./lib/providers');
const { resolveMedia } = require('./lib/ids');
const { TtlCache } = require('./lib/cache');
const { installTmdbAuth } = require('./lib/tmdbAuth');
const {
    classifyStream,
    sanitizeHeaders,
    registerStreamUrl,
    handleProxyRequest,
    getPublicBaseUrl,
    getProxyCacheStats,
} = require('./lib/proxy');
const {
    createLiveProber,
    getMediaInfo,
    formatSize,
    formatBitrate,
} = require('./lib/probe');
const {
    defaultConfig,
    decodeConfig,
    renderConfigurePage,
} = require('./lib/config');

const { loginAvailable, sealLogin, openLogin } = require('./lib/login');

// Wrap fetch for the optional outbound proxy first, so the DoH fallback below
// layers on top of it rather than the other way round.
installEgressProxy();
installDnsFallback();
installTmdbAuth();

// ---------------------------------------------------------------------------
// Configuration (environment)
// ---------------------------------------------------------------------------
function envInt(name, fallback, min) {
    const n = parseInt(process.env[name] || '', 10);
    return Number.isFinite(n) ? Math.max(min, n) : fallback;
}

const PORT = envInt('PORT', 7000, 1);
const HOST = process.env.HOST || '0.0.0.0';
const OVERALL_TIMEOUT_MS = envInt('OVERALL_TIMEOUT_MS', 20000, 1000);
const CACHE_TTL_SECONDS = envInt('CACHE_TTL_SECONDS', 180, 0);
const ADDON_ID = process.env.ADDON_ID || 'com.germanproviders.selfhosted';
const ADDON_NAME = process.env.ADDON_NAME || 'German Providers (Self-Hosted)';
const ADDON_VERSION = process.env.ADDON_VERSION || '1.5.0';

const VALID_MODES = new Set(['hybrid', 'direct', 'proxy']);
const DEFAULT_MODE = VALID_MODES.has((process.env.PROXY_MODE || '').toLowerCase())
    ? process.env.PROXY_MODE.toLowerCase()
    : 'hybrid';
const FALLBACK_PROXY = !/^(0|false|no|off)$/i.test(process.env.FALLBACK_PROXY || 'true');
const DEFAULT_AIOSTREAMS = /^(1|true|yes|on)$/i.test(process.env.AIOSTREAMS_FORMAT || 'false');
const PROXY_AUTH_TOKEN = (process.env.PROXY_AUTH_TOKEN || '').trim();

const TMDB_KEY_NAME = ['TMDB', 'API', 'KEY'].join('_');
const TMDB_API_KEY = process.env[TMDB_KEY_NAME] || '';
globalThis[TMDB_KEY_NAME] = TMDB_API_KEY;

const providers = loadProviders();
const ALL_PROVIDER_IDS = providers.map(p => p.id);
const DEFAULT_CFG = defaultConfig(DEFAULT_MODE, FALLBACK_PROXY, ALL_PROVIDER_IDS, DEFAULT_AIOSTREAMS);

// Cache stores { raw, metaMap, mediaInfo } so every mode/config shares one scrape + probe cache.
const streamCache = new TtlCache(Math.max(0, CACHE_TTL_SECONDS) * 1000, 2000);

function buildManifest(cfg, idSuffix) {
    const suffix = idSuffix ? ' [' + idSuffix.toUpperCase() + ']' : '';
    const safeSuffix = idSuffix ? '.' + idSuffix.replace(/[^a-z0-9]/gi, '').slice(0, 12) : '';
    return {
        id: ADDON_ID + safeSuffix,
        name: ADDON_NAME + suffix,
        version: ADDON_VERSION,
        description: 'Deutsche Filme, Serien & Anime (Modus: ' + cfg.mode +
            ', Sortierung: ' + cfg.sort +
            (cfg.aiostreams ? ', Format: AIOStreams' : '') +
            '). Konfigurierbarer Addon-Server mit Proxy-first Hybrid, Flaggen, Auflösung, Dateigröße & Bitrate.',
        resources: ['stream'],
        types: ['movie', 'series', 'anime'],
        idPrefixes: ['tt', 'tmdb', 'kitsu', 'mal', 'anilist'],
        behaviorHints: { configurable: true, configurationRequired: false },
        language: 'de',
    };
}

// ---------------------------------------------------------------------------
// Helpers & Formatting
// ---------------------------------------------------------------------------
function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function log(...args) {
    console.log(new Date().toISOString(), ...args);
}

function resolveStreamUrl(url, headers, name) {
    if (!url || /^https?:\/\//i.test(url)) return url;
    if (url.startsWith('//')) return 'https:' + url;
    let origin = null;
    if (headers) {
        const ref = headers.Referer || headers.referer || headers.Origin || headers.origin;
        if (ref) {
            const m = /^https?:\/\/[^/\s]+/i.exec(String(ref));
            if (m) origin = m[0];
        }
    }
    if (!origin && name) {
        const tokens = String(name).trim().split(/\s+/);
        const cand = tokens[tokens.length - 1];
        if (/^[\w-]+(?:\.[\w-]+)+$/.test(cand)) origin = 'https://' + cand;
    }
    if (!origin) return url;
    return url.startsWith('/') ? origin + url : origin + '/' + url;
}

// Language -> { flag, label, group: 'de' | 'sub' | 'other' }
function parseLanguage(name, title) {
    const text = (String(name || '') + ' ' + String(title || '')).toLowerCase();
    if (/japanisch,\s*dt\.\s*ut|japanisch.*untertitel\s*deutsch/.test(text)) {
        return { flag: '\ud83c\uddef\ud83c\uddf5\u2192\ud83c\udde9\ud83c\uddea', label: 'Japanisch (dt. UT)', group: 'sub' };
    }
    if (/japanisch,\s*engl\.\s*ut/.test(text)) {
        return { flag: '\ud83c\uddef\ud83c\uddf5\u2192\ud83c\uddec\ud83c\udde7', label: 'Japanisch (engl. UT)', group: 'other' };
    }
    if (/original,\s*dt\.\s*ut|ger[\s._-]*sub|untertitel\s*deutsch/.test(text)) {
        return { flag: '\ud83c\udf10\u2192\ud83c\udde9\ud83c\uddea', label: 'Original (dt. UT)', group: 'sub' };
    }
    if (/original,\s*engl\.\s*ut|eng[\s._-]*sub|untertitel\s*englisch/.test(text)) {
        return { flag: '\ud83c\udf10\u2192\ud83c\uddec\ud83c\udde7', label: 'Original (engl. UT)', group: 'other' };
    }
    if (/\bomu\b/.test(text)) return { flag: '\ud83c\udf10', label: 'OmU', group: 'sub' };
    if (/\bov\b/.test(text)) return { flag: '\ud83c\udf10', label: 'OV', group: 'other' };
    if (/franz[oö]sisch|\bfr\b/.test(text)) return { flag: '\ud83c\uddeb\ud83c\uddf7', label: 'Französisch', group: 'other' };
    if (/spanisch/.test(text)) return { flag: '\ud83c\uddea\ud83c\uddf8', label: 'Spanisch', group: 'other' };
    if (/russisch/.test(text)) return { flag: '\ud83c\uddf7\ud83c\uddfa', label: 'Russisch', group: 'other' };
    if (/italienisch/.test(text)) return { flag: '\ud83c\uddee\ud83c\uddf9', label: 'Italienisch', group: 'other' };
    if (/japanisch/.test(text)) return { flag: '\ud83c\uddef\ud83c\uddf5', label: 'Japanisch', group: 'other' };
    if (/englisch|\ben\b/.test(text)) return { flag: '\ud83c\uddec\ud83c\udde7', label: 'Englisch', group: 'other' };
    return { flag: '\ud83c\udde9\ud83c\uddea', label: 'Deutsch', group: 'de' };
}

function resolveRealHoster(absUrl, origName, origTitle) {
    let host = '';
    try { host = new URL(absUrl).hostname.toLowerCase(); } catch { return ''; }
    if (/latencywriter-uplink\.com$|usercontent-media-cdn-/i.test(host)) return 'voe.sx';
    if (/mxcontent\.net$|mixdrop\.|mixdrp\.|mxdrop\./i.test(host)) return 'mixdrop';
    if (/streamruby\./i.test(host)) return 'Streamruby';
    if (/fire(free)?stream\.|frstream\.life$/i.test(host)) return 'Firestream';
    if (/incvideo\d*\.online$|fsst\.online$/i.test(host)) return 'fsst.online';
    if (/uqload\./i.test(host)) return 'uqload';
    if (/streamtape\.|tapecontent\.net$/i.test(host)) return 'streamtape';
    if (/zfs-bucket\.online$/i.test(host)) return 'vidsonic';
    if (/97bf1\.com$|s1q2105\.com$/i.test(host)) return 'vidara';
    if (/hubu\.cloud$/i.test(host)) return 'hubu.cloud';
    if (/dropcdn\.io$|supercdn\.ws$/i.test(host)) {
        const m = (String(origName || '') + ' ' + String(origTitle || '')).match(/(dr0pstream\.com|superplayer\.ws|dropload\.co)/i);
        return m ? m[1] : 'supervideo';
    }
    if (/streamwish\.|swdyu\.|wishembed/i.test(host)) return 'streamwish';
    if (/vidhide|filelions|smoothpre|dhtpre|peytonepre/i.test(host)) return 'vidhide';
    if (/filemoon/i.test(host)) return 'filemoon';
    if (/vidoza|videzz/i.test(host)) return 'vidoza';
    if (/lulustream|luluvdo|cdn-tnmr\.org$/i.test(host)) return 'lulustream';
    const first = String(origTitle || '').split(' · ')[0].trim();
    if (/^[\w-]+\.[a-z]{2,}$/i.test(first) && !/moflix-stream\./i.test(first)) return first;
    const parts = host.split('.');
    return parts.length >= 2 ? parts.slice(-2).join('.') : host;
}

function getProviderLabel(origName) {
    return String(origName || '').split(' · ')[0].trim() || 'Stream';
}

function getStreamFormat(absUrl) {
    if (/\.m3u8(\?|$)|\/hls/i.test(absUrl)) return 'HLS';
    if (/\.mp4(\?|\/|$)|\/download\/|\/get_file\//i.test(absUrl)) return 'MP4';
    return '';
}

function getResolution(s, probe) {
    if (probe && probe.resolution) return probe.resolution;
    if (s.quality && /^(4K|\d{3,4}p)$/i.test(s.quality)) return s.quality;
    const m = String(s.title || '').match(/\b(4K|2160p|1440p|1080p|720p|576p|480p|360p)\b/i);
    return m ? m[1] : '';
}

function resHeight(resStr) {
    if (!resStr) return 0;
    if (/^4K$/i.test(resStr)) return 2160;
    const m = String(resStr).match(/(\d{3,4})p/i);
    return m ? Number(m[1]) : 0;
}

function buildDisplay(s, absUrl, probe, deliveryLabel, isFallback, showFlags) {
    const lang = parseLanguage(s.name, s.title);
    const prov = getProviderLabel(s.name);
    const res = getResolution(s, probe);
    const fmt = getStreamFormat(absUrl);
    const hoster = resolveRealHoster(absUrl, s.name, s.title);

    // Line 1 (bold): "<flag> <Provider> · <1080p> · <HLS|MP4> · <Direkt|Proxy|↻ Proxy>" (flag only once!)
    const nameParts = [(showFlags ? lang.flag + ' ' : '') + prov];
    if (res) nameParts.push(res);
    if (fmt) nameParts.push(fmt);
    if (deliveryLabel) nameParts.push(deliveryLabel);
    const name = nameParts.join(' \u00b7 ');

    // Line 2 (details, NO duplicate flag!): "<hoster> · <Sprache> · <Größe> · <Bitrate>"
    const titleParts = [];
    if (isFallback) titleParts.push('[Fallback]');
    if (hoster) titleParts.push(hoster);
    titleParts.push(lang.label);

    const extra = String(s.title || '').split(' · ').map(x => x.trim()).filter(x => {
        if (!x || /^auto$/i.test(x)) return false;
        if (/^[\w-]+\.[a-z]{2,}$/i.test(x)) return false;
        if (/^(deutsch|englisch|franz[oö]sisch|spanisch|russisch|italienisch|japanisch|original|omu|ov|ger[\s._-]*sub|eng[\s._-]*sub)/i.test(x)) return false;
        if (/^(4K|\d{3,4}p)$/i.test(x)) return false;
        if (/^(HLS|MP4)$/i.test(x)) return false;
        return true;
    });
    if (extra.length) {
        const cleaned = extra[0].replace(/^VOE\s+/i, '').trim();
        if (cleaned) titleParts.push(cleaned);
    }

    if (probe && probe.sizeBytes) {
        const sz = formatSize(probe.sizeBytes);
        if (sz) titleParts.push((probe.sizeEstimated ? '\u2248 ' : '') + sz);
    }
    if (probe && probe.bitrateBps) {
        const br = formatBitrate(probe.bitrateBps);
        if (br) titleParts.push((probe.bitrateEstimated ? '\u2248 ' : '') + br);
    }

    return { name, title: titleParts.join(' \u00b7 ') };
}

function mapLanguageForAio(lang) {
    switch (lang.label) {
        case 'Deutsch': return { token: 'German', line: 'DE \ud83c\udde9\ud83c\uddea' };
        case 'Japanisch (dt. UT)': return { token: 'Japanese.GerSub', line: 'JA \ud83c\uddef\ud83c\uddf5 \u00b7 \ud83d\udcac DE \ud83c\udde9\ud83c\uddea' };
        case 'Japanisch (engl. UT)': return { token: 'Japanese.EngSub', line: 'JA \ud83c\uddef\ud83c\uddf5 \u00b7 \ud83d\udcac EN \ud83c\uddec\ud83c\udde7' };
        case 'Original (dt. UT)': return { token: 'GerSub', line: 'Original \u00b7 \ud83d\udcac DE \ud83c\udde9\ud83c\uddea' };
        case 'Original (engl. UT)': return { token: 'EngSub', line: 'Original \u00b7 \ud83d\udcac EN \ud83c\uddec\ud83c\udde7' };
        case 'OmU': return { token: 'GerSub', line: 'OmU \u00b7 \ud83d\udcac DE \ud83c\udde9\ud83c\uddea' };
        case 'OV': return { token: 'OV', line: 'OV' };
        case 'Englisch': return { token: 'English', line: 'EN \ud83c\uddec\ud83c\udde7' };
        case 'Franz\u00f6sisch': return { token: 'French', line: 'FR \ud83c\uddeb\ud83c\uddf7' };
        case 'Spanisch': return { token: 'Spanish', line: 'ES \ud83c\uddea\ud83c\uddf8' };
        case 'Russisch': return { token: 'Russian', line: 'RU \ud83c\uddf7\ud83c\uddfa' };
        case 'Italienisch': return { token: 'Italian', line: 'IT \ud83c\uddee\ud83c\uddf9' };
        case 'Japanisch': return { token: 'Japanese', line: 'JA \ud83c\uddef\ud83c\uddf5' };
        default: return { token: 'German', line: 'DE \ud83c\udde9\ud83c\uddea' };
    }
}

function sanitizeReleaseToken(str) {
    return String(str || '')
        .replace(/\u00e4/g, 'ae').replace(/\u00f6/g, 'oe').replace(/\u00fc/g, 'ue').replace(/\u00df/g, 'ss')
        .replace(/\u00c4/g, 'Ae').replace(/\u00d6/g, 'Oe').replace(/\u00dc/g, 'Ue')
        .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
        .replace(/['\u2019`]/g, '')
        .replace(/&/g, 'and')
        .replace(/[^a-zA-Z0-9]+/g, '.')
        .replace(/^\.+|\.+$/g, '');
}

function detectSourceQuality(origTitle) {
    const t = String(origTitle || '').replace(/[._]/g, ' ');
    if (/\bremux\b/i.test(t)) return 'REMUX';
    if (/\b(?:blu-?ray|bdrip|brrip)\b/i.test(t)) return 'BluRay';
    if (/\bweb-?dl\b/i.test(t)) return 'WEB-DL';
    if (/\bweb-?rip\b/i.test(t)) return 'WEBRip';
    if (/\bhdtv\b/i.test(t)) return 'HDTV';
    if (/\bdvd(?:rip)?\b/i.test(t)) return 'DVD';
    if (/\b(?:hdcam|hdts|cam|telesync)\b/i.test(t)) return 'CAM';
    return 'WEBRip';
}

function pad2(n) {
    return String(n).padStart(2, '0');
}

function buildAioStreamEntry(s, absUrl, probe, finalUrl, deliveryTag, isFallback, cleanHeaders, mediaInfo) {
    const lang = parseLanguage(s.name, s.title);
    const aioLang = mapLanguageForAio(lang);
    const prov = getProviderLabel(s.name);
    const provGroup = prov.replace(/[^a-zA-Z0-9]/g, '') || 'GermanProviders';
    const res = getResolution(s, probe);
    const fileRes = /^4K$/i.test(res) ? '2160p' : res;
    const fmt = getStreamFormat(absUrl);
    const ext = fmt === 'HLS' ? '.m3u8' : '.mp4';
    const hoster = resolveRealHoster(absUrl, s.name, s.title);
    const sourceQuality = detectSourceQuality(s.title);

    const titleToken = sanitizeReleaseToken(mediaInfo && mediaInfo.title)
        || sanitizeReleaseToken(mediaInfo && mediaInfo.originalTitle)
        || 'Stream';
    const yearToken = (mediaInfo && mediaInfo.year && !titleToken.endsWith(mediaInfo.year)) ? mediaInfo.year : '';
    const epToken = (mediaInfo && mediaInfo.mediaType === 'tv' && mediaInfo.season != null && mediaInfo.episode != null)
        ? ('S' + pad2(mediaInfo.season) + 'E' + pad2(mediaInfo.episode))
        : '';

    const folderName = [titleToken, yearToken, epToken, aioLang.token, fileRes, sourceQuality].filter(Boolean).join('.');
    const filename = [titleToken, yearToken, epToken, aioLang.token, fileRes, sourceQuality, fmt].filter(Boolean).join('.') + '-' + provGroup + ext;

    const sizeStr = probe && probe.sizeBytes ? formatSize(probe.sizeBytes, '.') : null;
    const bitrateStr = probe && probe.bitrateBps ? formatBitrate(probe.bitrateBps, '.') : null;
    const infoLine = [sourceQuality, fmt, hoster, deliveryTag].filter(Boolean).join(' \u00b7 ');
    const statsLine = [sizeStr, bitrateStr].filter(Boolean).join(' \u00b7 ');

    const descLines = [
        '\ud83d\udcc4 ' + filename,
        infoLine ? '\ud83c\udfac ' + infoLine : '',
        '\ud83c\udf10 ' + aioLang.line,
        statsLine ? '\ud83d\udce6 ' + statsLine : '',
    ].filter(Boolean);

    const behaviorHints = {
        filename,
        folderName,
        bingeGroup: ['german-providers', s._providerId || provGroup.toLowerCase(), fileRes || 'auto', fmt || 'stream', lang.group].join('|'),
    };
    if (probe && probe.sizeBytes > 0) {
        behaviorHints.videoSize = Math.round(probe.sizeBytes);
    }
    if (cleanHeaders && Object.keys(cleanHeaders).length > 0) {
        behaviorHints.notWebReady = true;
        behaviorHints.proxyHeaders = { request: cleanHeaders };
    }

    return {
        name: prov + (isFallback ? ' (Fallback)' : '') + '\n' + (res || fmt || 'Stream'),
        description: descLines.join('\n'),
        url: finalUrl,
        behaviorHints,
    };
}

function buildStreamEntry(s, absUrl, probe, cfg, baseUrl, isFallback, mediaInfo) {
    const cls = classifyStream(absUrl);
    if (cfg.mode === 'direct' && !isFallback) {
        const cleanHeaders = sanitizeHeaders(s.headers);
        if (cfg.aiostreams) {
            return buildAioStreamEntry(s, absUrl, probe, absUrl, 'Direct', false, cleanHeaders, mediaInfo);
        }
        const d = buildDisplay(s, absUrl, probe, '', false, cfg.flags);
        const out = { name: d.name, title: d.title, url: absUrl };
        if (Object.keys(cleanHeaders).length > 0) {
            out.behaviorHints = { notWebReady: true, proxyHeaders: { request: cleanHeaders } };
        }
        return out;
    }
    if (cfg.mode === 'hybrid' && cls === 'direct-open' && !isFallback) {
        if (cfg.aiostreams) {
            return buildAioStreamEntry(s, absUrl, probe, absUrl, 'Direct', false, null, mediaInfo);
        }
        const d = buildDisplay(s, absUrl, probe, 'Direkt', false, cfg.flags);
        return { name: d.name, title: d.title, url: absUrl };
    }
    const proxyUrl = registerStreamUrl(baseUrl, absUrl, s.headers);
    if (cfg.aiostreams) {
        return buildAioStreamEntry(s, absUrl, probe, proxyUrl, isFallback ? 'Proxy Fallback' : 'Proxy', isFallback, null, mediaInfo);
    }
    const d = buildDisplay(s, absUrl, probe, isFallback ? '\u21bb Proxy' : 'Proxy', isFallback, cfg.flags);
    return { name: d.name, title: d.title, url: proxyUrl };
}

function formatStreams(rawList, metaMap, cfg, baseUrl, mediaInfo) {
    const enabledProviders = new Set(cfg.providers || ALL_PROVIDER_IDS);
    const allowedLangs = new Set(cfg.langs || ['de', 'sub', 'other']);
    const langRank = g => (g === 'de' ? 0 : g === 'sub' ? 1 : 2);

    const candidates = [];
    const seenDedupe = new Set();

    for (const s of rawList) {
        if (s._providerId && !enabledProviders.has(s._providerId)) continue;
        const absUrl = resolveStreamUrl(s.url, s.headers, s.name);
        if (!absUrl || !/^https?:\/\//i.test(absUrl)) continue;

        const lang = parseLanguage(s.name, s.title);
        if (!allowedLangs.has(lang.group)) continue;

        const probe = metaMap ? metaMap.get(absUrl) : null;
        if (probe && probe.dead) continue;
        const res = getResolution(s, probe);
        const h = resHeight(res);
        if (cfg.minRes > 0 && h > 0 && h < cfg.minRes) continue;
        if (cfg.minRes > 0 && h === 0) continue;

        const fmt = getStreamFormat(absUrl);
        if (cfg.format === 'hls' && fmt !== 'HLS') continue;
        if (cfg.format === 'mp4' && fmt !== 'MP4') continue;

        // Deduplicate identical mirrors from the same provider (e.g. 20x Movie2k Firestream 2,29 GB)
        if (cfg.dedupe) {
            const hoster = resolveRealHoster(absUrl, s.name, s.title);
            const szKey = probe && probe.sizeBytes ? Math.round(probe.sizeBytes / (5 * 1024 * 1024)) : 'x';
            const brKey = probe && probe.bitrateBps ? Math.round(probe.bitrateBps / 50000) : 'x';
            if (szKey !== 'x' || brKey !== 'x') {
                const dk = [s._providerId || getProviderLabel(s.name), hoster, fmt, lang.label, szKey, brKey].join('|');
                if (seenDedupe.has(dk)) continue;
                seenDedupe.add(dk);
            }
        }

        const isDirect = cfg.mode === 'direct' || (cfg.mode === 'hybrid' && classifyStream(absUrl) === 'direct-open');
        const fmtRank = cfg.format === 'hls-first' ? (fmt === 'HLS' ? 0 : 1)
            : cfg.format === 'mp4-first' ? (fmt === 'MP4' ? 0 : 1)
            : 0;

        candidates.push({
            s, absUrl, probe, fmt, isDirect, fmtRank,
            langOrder: langRank(lang.group),
            height: h,
            bitrate: (probe && probe.bitrateBps) || 0,
            size: (probe && probe.sizeBytes) || 0,
            idx: candidates.length,
        });
    }

    // Sort candidates
    candidates.sort((a, b) => {
        if (cfg.sort === 'provider') {
            return a.langOrder - b.langOrder || a.idx - b.idx;
        }
        if (cfg.sort === 'quality') {
            return b.height - a.height
                || b.bitrate - a.bitrate
                || b.size - a.size
                || a.langOrder - b.langOrder
                || a.fmtRank - b.fmtRank
                || a.idx - b.idx;
        }
        // Default: 'lang-quality' (Deutsch Dub first -> highest res -> highest bitrate -> largest size)
        return a.langOrder - b.langOrder
            || a.fmtRank - b.fmtRank
            || b.height - a.height
            || b.bitrate - a.bitrate
            || b.size - a.size
            || a.idx - b.idx;
    });

    const primary = [];
    const fallbacks = [];
    for (const c of candidates) {
        primary.push(buildStreamEntry(c.s, c.absUrl, c.probe, cfg, baseUrl, false, mediaInfo));
        if (cfg.mode === 'hybrid' && c.isDirect && cfg.fallback) {
            fallbacks.push(buildStreamEntry(c.s, c.absUrl, c.probe, cfg, baseUrl, true, mediaInfo));
        }
    }
    return primary.concat(fallbacks);
}

// ---------------------------------------------------------------------------
// Stream handling
// ---------------------------------------------------------------------------
async function fetchStreamsAndMeta(type, rawId, cfg) {
    const requestedProviderIds = cfg.providers;
    const { tmdbId, mediaType, season, episode, prefix, id } = await resolveMedia(rawId, type);
    if (!tmdbId) {
        log('no TMDB id for', type, rawId, '(prefix=' + prefix + ', id=' + id + ')');
        return { raw: [], metaMap: new Map(), mediaInfo: null };
    }

    const allForType = providersForType(providers, mediaType);
    if (allForType.length === 0) {
        log('no providers for type', mediaType);
        return { raw: [], metaMap: new Map(), mediaInfo: null };
    }

    const wantedSet = Array.isArray(requestedProviderIds) && requestedProviderIds.length
        ? new Set(requestedProviderIds)
        : null;
    const active = wantedSet ? allForType.filter(p => wantedSet.has(p.id)) : allForType;
    if (active.length === 0) {
        return { raw: [], metaMap: new Map(), mediaInfo: null };
    }

    const isAllForType = active.length === allForType.length;
    const auth = openLogin(cfg.sslogin);
    // Ergebnisse mit Konto getrennt cachen
    const account = auth ? ':' + createHash('sha256').update(auth.email + '\n' + auth.password).digest('hex').slice(0, 16) : '';
    const baseCacheKey = mediaType + ':' + tmdbId + ':' + (season == null ? '' : season) + ':' + (episode == null ? '' : episode) + account;
    const cacheKey = isAllForType
        ? baseCacheKey
        : baseCacheKey + ':p=' + active.map(p => p.id).sort().join(',');

    if (CACHE_TTL_SECONDS > 0) {
        // If all providers are already cached for this media, any subset can reuse it immediately
        const cached = streamCache.get(baseCacheKey) || (!isAllForType ? streamCache.get(cacheKey) : null);
        if (cached) {
            log('cache hit', cacheKey, '(' + cached.raw.length + ' raw streams)');
            return cached;
        }
    }

    const mediaPromise = getMediaInfo(tmdbId, mediaType, season, episode).catch(() => null);
    const liveProber = createLiveProber();

    const results = new Array(active.length).fill(null);
    const jobs = active.map((p, i) =>
        p.mod.getStreams(tmdbId, mediaType, season, episode, p.id === 'serienstream' && auth ? { auth } : undefined)
            .then(s => {
                const arr = Array.isArray(s) ? s : [];
                results[i] = arr;
                // Start probing immediately as each provider resolves (overlaps probing with slower providers)
                for (const item of arr) {
                    if (!item || !item.url) continue;
                    const absUrl = resolveStreamUrl(item.url, item.headers, item.name);
                    if (absUrl && /^https?:\/\//i.test(absUrl)) {
                        liveProber.add(absUrl, item.headers);
                    }
                }
            })
            .catch(e => { results[i] = []; console.error('[provider ' + p.id + '] ' + e.message); })
    );
    const started = Date.now();
    await Promise.race([Promise.allSettled(jobs), sleep(OVERALL_TIMEOUT_MS)]);
    const scrapeMs = Date.now() - started;

    const seen = new Set();
    const raw = [];
    for (let i = 0; i < results.length; i++) {
        const r = results[i];
        if (!r) continue;
        const pid = active[i].id;
        for (const s of r) {
            if (!s || !s.url) continue;
            const absUrl = resolveStreamUrl(s.url, s.headers, s.name);
            if (!absUrl || seen.has(absUrl)) continue;
            seen.add(absUrl);
            raw.push(Object.assign({}, s, { url: absUrl, _providerId: pid }));
        }
    }

    const fallbackMedia = {
        runtimeSec: null,
        title: null,
        originalTitle: null,
        year: null,
        mediaType,
        season,
        episode,
    };
    const mediaInfo = (await Promise.race([mediaPromise, sleep(1500).then(() => null)])) || fallbackMedia;
    const runtimeSec = mediaInfo.runtimeSec;
    const probeStart = Date.now();
    const metaMap = await liveProber.finish(runtimeSec);
    const probeMs = Date.now() - probeStart;

    let deadCount = 0;
    for (const v of metaMap.values()) { if (v && v.dead) deadCount++; }
    log('streams', type, rawId, '-> tmdb', tmdbId, ':', raw.length, 'raw in', scrapeMs + 'ms + probeWait', probeMs + 'ms (probed=' + metaMap.size + (deadCount ? ', dead=' + deadCount : '') + ', providers=' + active.length + '/' + allForType.length + ', rt=' + (runtimeSec || '-') + 's)');

    const entry = { raw, metaMap, mediaInfo };
    if (CACHE_TTL_SECONDS > 0 && raw.length > 0) streamCache.set(cacheKey, entry);
    return entry;
}

// ---------------------------------------------------------------------------
// HTTP server
// ---------------------------------------------------------------------------
function sendJson(res, code, obj) {
    const body = JSON.stringify(obj);
    res.writeHead(code, {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-cache',
    });
    res.end(body);
}

function sendHtml(res, code, html) {
    res.writeHead(code, {
        'Content-Type': 'text/html; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
    });
    res.end(html);
}

// Begrenzt Login-Versuche, damit die Instanz nicht zum Durchprobieren von Passwörtern taugt.
const loginAttempts = [];

function handleLogin(req, res) {
    const reply = (code, obj) => {
        res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(obj));
    };
    // JSON erzwingt bei fremden Webseiten einen CORS-Preflight, der POST nicht erlaubt
    if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) return reply(415, { error: 'JSON erwartet' });
    let body = '';
    req.on('data', chunk => {
        body += chunk;
        if (body.length > 2048) req.destroy();
    });
    req.on('end', async () => {
        let email, password;
        try { ({ email, password } = JSON.parse(body)); } catch { /* unten abgelehnt */ }
        if (typeof email !== 'string' || typeof password !== 'string' || !email || !password || email.length > 200 || password.length > 200) {
            return reply(400, { error: 'E-Mail und Passwort erforderlich' });
        }
        if (!loginAvailable()) return reply(503, { error: 'PROXY_SECRET ist nicht gesetzt' });
        const provider = providers.find(p => p.id === 'serienstream');
        if (!provider) return reply(404, { error: 'Serienstream ist nicht geladen' });
        const now = Date.now();
        while (loginAttempts.length && now - loginAttempts[0] > 10 * 60 * 1000) loginAttempts.shift();
        if (loginAttempts.length >= 5) return reply(429, { error: 'Zu viele Versuche, bitte in 10 Minuten erneut' });
        loginAttempts.push(now);
        let timer;
        try {
            const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Zeitüberschreitung')), 15000); });
            const ok = await Promise.race([provider.mod.testLogin(email, password), timeout]);
            if (!ok) return reply(401, { error: 'Serienstream hat die Anmeldung abgelehnt' });
            reply(200, { token: sealLogin(email, password) });
        } catch (e) {
            console.error('[login]', e.message);
            reply(502, { error: 'Serienstream nicht erreichbar: ' + e.message });
        } finally {
            clearTimeout(timer);
        }
    });
}

const server = http.createServer((req, res) => {
    const method = req.method || 'GET';
    if (method === 'OPTIONS') {
        res.writeHead(204, {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type, Range, If-Range',
        });
        res.end();
        return;
    }
    const isLogin = method === 'POST' && /\/api\/serienstream\/login$/.test(req.url);
    if (method !== 'GET' && method !== 'HEAD' && !isLogin) {
        sendJson(res, 405, { error: 'Method not allowed' });
        return;
    }

    let pathname;
    try {
        pathname = new URL(req.url, 'http://localhost').pathname;
    } catch (e) {
        sendJson(res, 400, { error: 'Bad request' });
        return;
    }

    const pm = pathname.match(/^\/(p|ps)\/([^/]+)$/);
    if (pm) {
        handleProxyRequest(req, res, pm[1], pm[2]).catch(e => {
            console.error('[proxy] unexpected error:', e.message);
            if (!res.headersSent && !res.writableEnded) {
                sendJson(res, 502, { error: 'Proxy error' });
            } else if (!res.writableEnded) {
                res.end();
            }
        });
        return;
    }

    if (pathname === '/health') {
        sendJson(res, 200, {
            status: 'ok',
            addon: ADDON_ID,
            version: ADDON_VERSION,
            mode: DEFAULT_MODE,
            fallbackProxy: FALLBACK_PROXY,
            aiostreamsFormat: DEFAULT_AIOSTREAMS,
            providers: providers.length,
            tmdbKey: TMDB_API_KEY ? 'configured' : 'missing',
            cacheTtlSeconds: CACHE_TTL_SECONDS,
            proxyAuth: PROXY_AUTH_TOKEN ? 'enabled' : 'off',
            dnsFallback: getDnsFallbackStatus(),
            egressProxy: getEgressProxyStatus(),
            proxyCache: getProxyCacheStats(),
            uptimeSeconds: Math.round(process.uptime()),
        });
        return;
    }

    let routePath = pathname;
    const tokenPrefix = PROXY_AUTH_TOKEN ? '/t/' + PROXY_AUTH_TOKEN : '';
    if (PROXY_AUTH_TOKEN) {
        if (routePath === tokenPrefix || routePath.startsWith(tokenPrefix + '/')) {
            routePath = routePath.slice(tokenPrefix.length) || '/';
        } else {
            sendJson(res, 401, { error: 'Unauthorized' });
            return;
        }
    }

    if (isLogin) {
        if (routePath !== '/api/serienstream/login') sendJson(res, 404, { error: 'Not found' });
        else handleLogin(req, res);
        return;
    }

    // Parse optional /c/<base64url-config>/... or /{hybrid|direct|proxy}/...
    let cfg = DEFAULT_CFG;
    let idSuffix = '';
    const cm = routePath.match(/^\/c\/([^/]+)(\/.*)?$/);
    if (cm) {
        const decoded = decodeConfig(cm[1], DEFAULT_CFG, ALL_PROVIDER_IDS);
        if (decoded) {
            cfg = decoded;
            idSuffix = 'cfg';
        }
        routePath = cm[2] || '/configure';
    } else {
        const mm = routePath.match(/^\/(hybrid|direct|proxy)(\/.*)$/);
        if (mm) {
            cfg = Object.assign({}, DEFAULT_CFG, { mode: mm[1] });
            idSuffix = mm[1] === DEFAULT_MODE ? '' : mm[1];
            routePath = mm[2];
        }
    }

    if (routePath === '/' || routePath === '/index.html' || routePath === '/configure') {
        sendHtml(res, 200, renderConfigurePage({
            baseUrl: getPublicBaseUrl(req),
            tokenPrefix,
            addonName: ADDON_NAME,
            version: ADDON_VERSION,
            tmdbOk: !!TMDB_API_KEY,
            loginOk: loginAvailable(),
            providers,
            defaults: DEFAULT_CFG,
            initialCfg: cfg,
        }));
        return;
    }

    if (routePath === '/manifest.json') {
        sendJson(res, 200, buildManifest(cfg, idSuffix));
        return;
    }

    const m = routePath.match(/^\/stream\/([^/]+)\/(.*)\.json$/);
    if (m) {
        const type = m[1];
        let rawId;
        try {
            rawId = decodeURIComponent(m[2]);
        } catch (e) {
            rawId = m[2];
        }
        const baseUrl = getPublicBaseUrl(req);
        fetchStreamsAndMeta(type, rawId, cfg)
            .then(({ raw, metaMap, mediaInfo }) => {
                const streams = formatStreams(raw, metaMap, cfg, baseUrl, mediaInfo);
                sendJson(res, 200, { streams });
            })
            .catch(e => {
                console.error('[stream] unexpected error:', e);
                sendJson(res, 200, { streams: [] });
            });
        return;
    }

    sendJson(res, 404, {
        error: 'Not found',
        paths: ['/configure', '/manifest.json', '/c/{cfg}/manifest.json', '/hybrid/manifest.json', '/direct/manifest.json', '/proxy/manifest.json', '/stream/{movie|series}/{id}.json', '/health'],
    });
});

server.listen(PORT, HOST, () => {
    log('German Providers addon server v' + ADDON_VERSION + ' listening on ' + HOST + ':' + PORT);
    log('mode=' + DEFAULT_MODE + ', fallbackProxy=' + FALLBACK_PROXY + ', aiostreamsFormat=' + DEFAULT_AIOSTREAMS + ', proxyAuth=' + (PROXY_AUTH_TOKEN ? 'on' : 'off'));
    log('providers loaded: ' + providers.length + ' [' + providers.map(p => p.id).join(', ') + ']');
    const egress = getEgressProxyStatus();
    if (egress.enabled) {
        log('egress proxy: ' + egress.kind + ' ' + egress.proxy + ' (from ' + egress.source + ')' +
            (egress.noProxy ? ', bypass: ' + egress.noProxy.join(',') : ''));
    }
    if (!TMDB_API_KEY) {
        console.warn('*** TMDB_API_KEY is not set — stream lookups will return no results. ***');
    }
    log('configure: http://' + HOST + ':' + PORT + '/configure');
    probeSystemDns(log).catch(() => {});
});

for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => {
        log('received ' + sig + ', shutting down');
        server.close(() => process.exit(0));
        setTimeout(() => process.exit(0), 3000).unref();
    });
}
