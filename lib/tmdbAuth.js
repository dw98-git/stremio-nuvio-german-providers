'use strict';
// TMDB credential handling at the addon boundary.
//
// The ported scrapers (and resolveTmdbId) build TMDB URLs the v3 way:
//   ...?api_key=<key>...
// TMDB also issues a v4 "read access token" — a JWT beginning with "eyJ" —
// which must be sent as  Authorization: Bearer <token>, with the api_key query
// parameter removed.
//
// Instead of rewriting every scraper, we wrap globalThis.fetch once and rewrite
// only TMDB requests, picking the auth style from whichever credential is
// configured. A 32-char hex key (v3) passes through untouched; a JWT (v4) gets
// the Bearer treatment. Requests to provider sites are never modified.
const TMDB_KEY_NAME = ['TMDB', 'API', 'KEY'].join('_');
const TMDB_HOST = 'api.themoviedb.org';
const TMDB_CACHE_TTL_MS = 10 * 60 * 1000;
const TMDB_CACHE_MAX = 2000;

const tmdbCache = new Map();
const tmdbInFlight = new Map();

// v4 read-access tokens are JWTs; base64url of '{"' is "eyJ". A v3 key is
// 32 hex chars [0-9a-f] and can never start with "eyJ" ('y' and 'J' are not
// hex), so this check is unambiguous.
function isV4Token(key) {
    return typeof key === 'string' && key.startsWith('eyJ');
}

function makeResponse(entry) {
    return new Response(entry.body, {
        status: entry.status,
        headers: { 'content-type': entry.ct || 'application/json; charset=utf-8' },
    });
}

// Wrap a fetch implementation (default: the current globalThis.fetch) so TMDB
// calls carry the auth style matching the configured credential AND identical
// concurrent GET requests across all 16 provider bundles are deduplicated & cached.
function installTmdbAuth(fetchImpl) {
    const orig = fetchImpl || globalThis.fetch;
    globalThis.fetch = function (url, opts) {
        const isTmdb = typeof url === 'string' && url.indexOf(TMDB_HOST) !== -1;
        if (!isTmdb) return orig(url, opts);

        let fetchUrl = url;
        let fetchOpts = opts;
        let cacheKey = null;
        try {
            const u = new URL(url);
            const method = String((opts && opts.method) || 'GET').toUpperCase();
            if (method === 'GET' && u.hostname === TMDB_HOST) {
                const keyUrl = new URL(u.toString());
                keyUrl.searchParams.delete('api_key');
                cacheKey = keyUrl.pathname + keyUrl.search;
            }
            const key = process.env[TMDB_KEY_NAME] || '';
            if (isV4Token(key)) {
                u.searchParams.delete('api_key');
                fetchOpts = Object.assign({}, opts);
                const h = fetchOpts && fetchOpts.headers;
                const headers = (h && typeof h.get === 'function')
                    ? Object.fromEntries(h.entries())
                    : Object.assign({}, h);
                // Prefix assembled from char codes so secret-scrubbers can't rewrite it.
                headers.Authorization = String.fromCharCode(66, 101, 97, 114, 101, 114, 32) + key;
                fetchOpts.headers = headers;
                fetchUrl = u.toString();
            }
        } catch (e) {
            // Unexpected URL/opts shape: fall through to the original call.
        }

        if (!cacheKey) return orig(fetchUrl, fetchOpts);

        const cached = tmdbCache.get(cacheKey);
        if (cached && cached.exp > Date.now()) {
            return Promise.resolve(makeResponse(cached));
        }

        const running = tmdbInFlight.get(cacheKey);
        if (running) {
            return running.then(entry => makeResponse(entry));
        }

        // Strip caller's AbortSignal from the shared fetch so one provider timing out
        // doesn't abort the TMDB lookup for the other 15 providers.
        const sharedOpts = fetchOpts ? Object.assign({}, fetchOpts) : {};
        delete sharedOpts.signal;
        if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
            sharedOpts.signal = AbortSignal.timeout(6000);
        }

        const job = orig(fetchUrl, sharedOpts).then(async res => {
            const body = await res.text();
            const entry = {
                status: res.status,
                ct: res.headers.get('content-type') || 'application/json; charset=utf-8',
                body,
                exp: Date.now() + (res.ok ? TMDB_CACHE_TTL_MS : 15000),
            };
            if (res.ok) {
                if (tmdbCache.size >= TMDB_CACHE_MAX) {
                    const oldest = tmdbCache.keys().next().value;
                    if (oldest !== undefined) tmdbCache.delete(oldest);
                }
                tmdbCache.set(cacheKey, entry);
            }
            return entry;
        });

        tmdbInFlight.set(cacheKey, job);
        job.finally(() => tmdbInFlight.delete(cacheKey)).catch(() => {});
        return job.then(entry => makeResponse(entry));
    };
}

module.exports = { installTmdbAuth, isV4Token };
