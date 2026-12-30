'use strict';
// ID handling for the Stremio addon protocol.
//
// Nuvio sends two kinds of ids to stream addons:
//   - IMDb ids:      "tt0111161", and for episodes "tt0944946:1:5"
//   - TMDB ids:      "tmdb:550",  and for episodes "tmdb:1399:1:5"
// (bare numeric ids are treated as TMDB too)
//
// The ported provider scrapers all work off a TMDB id, so IMDb ids have to be
// resolved first via TMDB's /find endpoint. Mappings are stable, so they are
// cached for a long time.

const { TtlCache } = require('./cache');

const _idTtlDays = parseInt(process.env.ID_CACHE_TTL_DAYS || '', 10);
const ID_CACHE_TTL_DAYS = Number.isFinite(_idTtlDays) ? Math.max(1, _idTtlDays) : 90;
const idCache = new TtlCache(ID_CACHE_TTL_DAYS * 24 * 60 * 60 * 1000, 20000);

function toInt(v) {
    const n = parseInt(v, 10);
    return Number.isFinite(n) ? n : null;
}

const ANIME_PREFIX_PARAM = {
    kitsu: 'kitsu_id',
    mal: 'mal_id',
    anilist: 'anilist_id',
};

// Split a video id into its parts. Returns { prefix, id, season, episode }.
//   "tt0111161"        -> { prefix: null,      id: "tt0111161", season: null, episode: null }
//   "tmdb:550"         -> { prefix: "tmdb",    id: "550",       season: null, episode: null }
//   "tt0944946:1:5"    -> { prefix: null,      id: "tt0944946", season: 1,    episode: 5 }
//   "tmdb:1399:1:5"    -> { prefix: "tmdb",    id: "1399",      season: 1,    episode: 5 }
//   "kitsu:12:5"       -> { prefix: "kitsu",   id: "12",        season: null, episode: 5 }
//   "mal:21:5"         -> { prefix: "mal",     id: "21",        season: null, episode: 5 }
//   "anilist:21:5"     -> { prefix: "anilist", id: "21",        season: null, episode: 5 }
//   "550"              -> { prefix: "tmdb",    id: "550",       season: null, episode: null }
function parseVideoId(raw) {
    const parts = String(raw == null ? '' : raw).trim().split(':');
    const head = parts[0];
    const headLower = head.toLowerCase();
    let prefix = null;
    let id = head;
    let rest = parts.slice(1);

    if (headLower === 'tmdb' || ANIME_PREFIX_PARAM[headLower]) {
        prefix = headLower;
        id = parts[1] || '';
        rest = parts.slice(2);
    } else if (/^\d+$/.test(head)) {
        prefix = 'tmdb'; // bare numeric id -> TMDB
        id = head;
        rest = parts.slice(1);
    }

    let season = null;
    let episode = null;
    if (rest.length >= 2) {
        season = toInt(rest[0]);
        episode = toInt(rest[1]);
    } else if (rest.length === 1) {
        episode = toInt(rest[0]);
    }
    return { prefix, id, season, episode };
}

// Resolve an id to a TMDB id (string), or null when it cannot be resolved.
// type is "movie" or "series" (prefers the matching result kind for IMDb lookups).
async function resolveTmdbId(prefix, id, type) {
    if (!id) return null;
    if (prefix === 'tmdb' || /^\d+$/.test(id)) return String(id); // already TMDB
    if (!/^tt/i.test(id)) return null; // non-IMDb ids are handled by resolveMedia()

    const cacheKey = 'imdb:' + id;
    const cached = idCache.get(cacheKey);
    if (cached !== undefined) return cached;

    const apiKey = process.env.TMDB_API_KEY || '';
    const url = 'https://api.themoviedb.org/3/find/' + encodeURIComponent(id) +
        '?api_key=' + apiKey + '&external_source=imdb_id&language=de-DE';

    let resolved = null;
    try {
        const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
        if (res.ok) {
            const data = await res.json();
            const movies = data.movie_results || [];
            const tvs = data.tv_results || [];
            // handleStreams passes mediaType 'tv' for series (not 'series'); accept both.
            const isSeries = type === 'series' || type === 'tv';
            const prefer = isSeries ? tvs : movies;
            const fallback = isSeries ? movies : tvs;
            const hit = prefer[0] || fallback[0];
            if (hit && hit.id != null) resolved = String(hit.id);
        }
    } catch (e) {
        console.error('[ids] TMDB find failed for ' + id + ': ' + e.message);
    }

    if (resolved !== null) {
        idCache.set(cacheKey, resolved); // stable mapping: keep the long TTL
    } else {
        // A miss can be transient (TMDB briefly unreachable, or an invalid key) —
        // retry soon instead of sticking the failure for the full 90-day TTL.
        idCache.set(cacheKey, null, 10 * 60 * 1000);
    }
    return resolved;
}

// Lookup Kitsu / MAL / AniList -> TMDB id + per-episode season/episode mapping via api.ani.zip.
// Anime catalogs treat each season as a separate entry starting at episode 1 (e.g. AoT S2 = kitsu:8671:1),
// whereas TMDB groups seasons under one show id (tmdb:1429 S2E1).
async function fetchAnimeMapping(prefix, id) {
    const param = ANIME_PREFIX_PARAM[prefix];
    if (!param || !/^\d+$/.test(String(id || ''))) return null;

    const cacheKey = 'anime:' + prefix + ':' + id;
    const cached = idCache.get(cacheKey);
    if (cached !== undefined) return cached;

    let mapped = null;
    try {
        const url = 'https://api.ani.zip/mappings?' + param + '=' + encodeURIComponent(id);
        const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
        if (res.ok) {
            const data = await res.json();
            const m = data && data.mappings;
            if (m && (m.themoviedb_id != null || m.imdb_id)) {
                const episodes = {};
                if (data.episodes && typeof data.episodes === 'object') {
                    for (const [k, ep] of Object.entries(data.episodes)) {
                        if (!ep || typeof ep !== 'object') continue;
                        const s = toInt(ep.seasonNumber);
                        const e = toInt(ep.episodeNumber);
                        if (s != null && s >= 0 && e != null && e > 0) {
                            episodes[k] = { s, e };
                        }
                    }
                }
                const ep1 = episodes['1'] || null;
                mapped = {
                    tmdbId: m.themoviedb_id != null ? String(m.themoviedb_id) : null,
                    imdbId: m.imdb_id ? String(m.imdb_id) : null,
                    isMovie: String(m.type || '').toUpperCase() === 'MOVIE',
                    baseSeason: ep1 ? ep1.s : null,
                    baseEpisode: ep1 ? ep1.e : null,
                    episodes,
                };
            }
        }
    } catch (e) {
        console.error('[ids] ani.zip lookup failed for ' + prefix + ':' + id + ': ' + e.message);
    }

    if (mapped !== null) {
        idCache.set(cacheKey, mapped);
    } else {
        idCache.set(cacheKey, null, 10 * 60 * 1000);
    }
    return mapped;
}

// Resolve any Stremio/Nuvio video id (IMDb, TMDB, Kitsu, MAL, AniList) into
// { tmdbId, mediaType ('movie'|'tv'), season, episode, prefix, id }.
async function resolveMedia(rawId, type) {
    const parsed = parseVideoId(rawId);
    const requestedType = (type === 'series' || type === 'tv' || (type === 'anime' && parsed.episode != null))
        ? 'tv'
        : (type === 'anime' ? 'tv' : 'movie');

    if (ANIME_PREFIX_PARAM[parsed.prefix]) {
        const mapped = await fetchAnimeMapping(parsed.prefix, parsed.id);
        if (!mapped) {
            return {
                tmdbId: null,
                mediaType: requestedType,
                season: parsed.season,
                episode: parsed.episode,
                prefix: parsed.prefix,
                id: parsed.id,
            };
        }
        const mediaType = mapped.isMovie ? 'movie' : (parsed.episode != null || type === 'series' || type === 'tv' || type === 'anime' ? 'tv' : 'movie');
        let tmdbId = mapped.tmdbId;
        if (!tmdbId && mapped.imdbId) {
            tmdbId = await resolveTmdbId(null, mapped.imdbId, mediaType);
        }
        if (mediaType === 'movie') {
            return { tmdbId, mediaType: 'movie', season: null, episode: null, prefix: parsed.prefix, id: parsed.id };
        }
        let season = parsed.season;
        let episode = parsed.episode;
        if (season == null && episode != null) {
            const hit = mapped.episodes[String(episode)];
            if (hit) {
                season = hit.s;
                episode = hit.e;
            } else if (mapped.baseSeason != null) {
                season = mapped.baseSeason;
                episode = (mapped.baseEpisode || 1) + Math.max(0, episode - 1);
            } else {
                season = 1;
            }
        }
        return { tmdbId, mediaType: 'tv', season, episode, prefix: parsed.prefix, id: parsed.id };
    }

    const tmdbId = await resolveTmdbId(parsed.prefix, parsed.id, requestedType);
    return {
        tmdbId,
        mediaType: requestedType,
        season: parsed.season,
        episode: parsed.episode,
        prefix: parsed.prefix,
        id: parsed.id,
    };
}

module.exports = { parseVideoId, resolveTmdbId, fetchAnimeMapping, resolveMedia };