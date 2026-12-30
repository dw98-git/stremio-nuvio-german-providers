'use strict';
// Loads the ported provider scrapers (the prebuilt bundles in providers/) and
// knows which media type each one supports. The matrix is taken verbatim from
// the original plugin's manifest.json so behaviour stays identical.

const fs = require('fs');
const path = require('path');

// provider id -> supported media types ("movie" / "tv"). From the plugin manifest.
const PROVIDER_MATRIX = {
    filmfrei24: ['movie', 'tv'],
    filmo: ['movie'],
    serienstream: ['tv'],
    aniworld: ['tv', 'movie'],
    huhuto: ['movie', 'tv'],
    filmpalast: ['movie', 'tv'],
    megakino: ['movie', 'tv'],
    hdfilme: ['movie'],
    kinoking: ['tv'],
    movie2k: ['movie', 'tv'],
    streamcloud: ['movie', 'tv'],
    moflix: ['movie', 'tv'],
    kinoger: ['movie', 'tv'],
    flixitv: ['movie', 'tv'],
    kellerkino: ['movie', 'tv'],
    netzkino: ['movie'],
    einschalten: ['movie'],
};

// Only keep the providers listed in the PROVIDERS env var (comma separated).
// Empty/unset means "load everything".
function wantedIds() {
    const raw = (process.env.PROVIDERS || '').trim();
    if (!raw) return null;
    return new Set(raw.split(',').map(s => s.trim()).filter(Boolean));
}

// Require every provider bundle that exists and exports getStreams().
// Returns [{ id, types, mod }].
function loadProviders() {
    const wanted = wantedIds();
    const providers = [];
    for (const id of Object.keys(PROVIDER_MATRIX)) {
        if (wanted && !wanted.has(id)) continue;
        const file = path.join(__dirname, '..', 'providers', id + '.js');
        if (!fs.existsSync(file)) {
            console.warn('[providers] bundle missing, skipped: ' + id);
            continue;
        }
        try {
            // eslint-disable-next-line global-require
            const mod = require(file);
            if (mod && typeof mod.getStreams === 'function') {
                providers.push({ id, types: PROVIDER_MATRIX[id], mod });
            } else {
                console.warn('[providers] no getStreams export, skipped: ' + id);
            }
        } catch (e) {
            console.error('[providers] failed to load ' + id + ': ' + e.message);
        }
    }
    return providers;
}

// Providers that can answer for a given media type ("movie" or "tv").
function providersForType(providers, mediaType) {
    return providers.filter(p => p.types.indexOf(mediaType) !== -1);
}

module.exports = { PROVIDER_MATRIX, loadProviders, providersForType };