import { getJson, provider, absolute } from '../../shared/http.js';
import { getMeta } from '../../shared/tmdb.js';
import { pickBest } from '../../shared/match.js';
import { resolveEmbed } from '../../shared/extractors/index.js';

// Primary + verified identical-API mirrors (only used if the primary domain fails/is blocked)
const BASES = ['https://movie2k.ch', 'https://kinokiste.club', 'https://xcine.io', 'https://movie4k.sx'];
let activeBaseIdx = 0;

// Movie2k is a React SPA backed by a same-origin JSON API. Search lives at
// /data/browse/ (keyword + numeric lang), each hit carries only a Mongo _id;
// /data/watch/?_id= then returns the tmdb blob plus the hoster `streams`.
async function requestWithFallback(pathBuilder) {
    let lastErr = null;
    for (let offset = 0; offset < BASES.length; offset++) {
        const idx = (activeBaseIdx + offset) % BASES.length;
        const base = BASES[idx];
        try {
            const data = await getJson(base + pathBuilder(), { headers: { Referer: base + '/' } });
            activeBaseIdx = idx;
            return { base, data };
        } catch (e) {
            lastErr = e;
        }
    }
    throw lastErr || new Error('all Movie2k mirrors failed');
}

async function resolvePool(urls, referer, concurrency = 8, maxStreams = 8) {
    const out = [];
    let idx = 0;
    const worker = async () => {
        while (idx < urls.length && out.length < maxStreams) {
            const u = urls[idx++];
            const res = await resolveEmbed(u, referer);
            if (res && res.length) out.push(...res);
        }
    };
    const count = Math.min(concurrency, urls.length);
    await Promise.all(Array.from({ length: count }, worker));
    return out;
}

async function browse(keyword, type) {
    const { base, data } = await requestWithFallback(
        () => `/data/browse/?lang=2&keyword=${encodeURIComponent(keyword)}&type=${type}&order_by=views&page=1&limit=30`
    );
    return { base, movies: data.movies || [] };
}

async function getStreams(tmdbId, mediaType, season, episode) {
    try {
        const meta = await getMeta(tmdbId, mediaType);
        const type = mediaType === 'tv' ? 'tvseries' : 'movies';
        let hit = null;
        let usedBase = BASES[activeBaseIdx];
        for (const q of meta.titles) {
            const res = await browse(q, type);
            usedBase = res.base;
            const items = res.movies.map(m => {
                // series are catalogued per season: "Show - Staffel N"
                const mt = String(m.title || '').match(/^(.*?)\s*[-–—]\s*Staffel\s*(\d+)\s*$/i);
                return { title: mt ? mt[1] : m.title, year: m.year, s: mt ? +mt[2] : null, _id: m._id };
            });
            const pool = mediaType === 'tv'
                ? items.filter(i => i.s === +season).map(i => ({ title: i.title, _id: i._id }))
                : items.filter(i => i.s == null);
            hit = pickBest(pool, meta);
            if (hit) break;
        }
        if (!hit) return [];
        const { base, data: w } = await requestWithFallback(() => `/data/watch/?_id=${hit._id}`);
        usedBase = base || usedBase;
        let streams = (w.streams || []).filter(s => s.stream && !s.deleted);
        if (mediaType === 'tv') streams = streams.filter(s => +s.e === +episode);
        // Movie2k lists links chronologically (oldest/dead first, newest alive last) and repeats
        // identical embeds with ?pXX/?nnXX query suffixes. Walk newest-first, dedupe by base URL,
        // cap to 28 unique embeds, and stop once 8 working streams are resolved.
        const seen = new Set();
        const links = [];
        for (let i = streams.length - 1; i >= 0 && links.length < 28; i--) {
            const u = absolute(streams[i].stream, usedBase + '/');
            const key = u.split('?')[0].toLowerCase();
            if (!seen.has(key)) { seen.add(key); links.push(u); }
        }
        const resolved = await resolvePool(links, usedBase + '/', 8, 8);
        return resolved.map(s => ({
            name: 'Movie2k',
            title: `${s.host} · Deutsch${s.quality !== 'auto' ? ' · ' + s.quality : ''}`,
            url: s.url,
            quality: s.quality,
            headers: s.headers
        }));
    } catch (e) { console.error(`[Movie2k] ${e.message}`); }
    return [];
}

module.exports = provider(getStreams);
