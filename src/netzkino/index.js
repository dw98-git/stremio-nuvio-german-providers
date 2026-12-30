import { getJson, send, UA, provider } from '../../shared/http.js';
import { getMeta } from '../../shared/tmdb.js';
import { pickBest } from '../../shared/match.js';

const API = 'https://api.netzkino.de.simplecache.net/capi-2.0a/search';
const CDN = 'https://pmd.netzkino-seite.netzkino.de';

function firstStr(val) {
    if (Array.isArray(val)) return String(val[0] || '').trim();
    return val == null ? '' : String(val).trim();
}

function extractImdb(cf) {
    const raw = firstStr(cf && cf['IMDb-Link']);
    const m = raw.match(/tt\d{5,}/i);
    return m ? m[0].toLowerCase() : null;
}

function buildStreamUrl(cf) {
    if (!cf || cf.drm === true || firstStr(cf.drm).toLowerCase() === 'true') return null;
    const slug = firstStr(cf.Streaming).replace(/^\/+/, '');
    if (!slug || /^drm\//i.test(slug)) return null;
    const encoded = slug.split('/').map(seg => encodeURIComponent(seg)).join('/');
    return `${CDN}/${encoded.endsWith('.mp4') ? encoded : encoded + '.mp4'}`;
}

async function isPlayable(url) {
    try {
        const res = await send(url, {
            method: 'GET',
            headers: { 'User-Agent': UA, Range: 'bytes=0-0' },
        });
        const ok = res.status === 206 || res.ok;
        if (res.body && typeof res.body.cancel === 'function') res.body.cancel().catch(() => {});
        return ok;
    } catch {
        return false;
    }
}

async function getStreams(tmdbId, mediaType) {
    if (mediaType !== 'movie') return [];
    try {
        const meta = await getMeta(tmdbId, mediaType);
        const wantImdb = meta.imdbId ? String(meta.imdbId).toLowerCase() : null;
        let hit = null;

        for (const q of meta.titles) {
            if (!q || q.length < 2) continue;
            const data = await getJson(`${API}?q=${encodeURIComponent(q)}&d=www&l=de-DE`).catch(() => null);
            const posts = (data && Array.isArray(data.posts)) ? data.posts : [];
            if (!posts.length) continue;

            const valid = posts.map(p => {
                const cf = p && p.custom_fields;
                const url = buildStreamUrl(cf);
                if (!url) return null;
                const ym = firstStr(cf.Jahr).match(/\b(19|20)\d{2}\b/);
                return {
                    title: p.title || '',
                    year: ym ? Number(ym[0]) : null,
                    imdb: extractImdb(cf),
                    url,
                };
            }).filter(Boolean);

            if (!valid.length) continue;

            if (wantImdb) {
                const byImdb = valid.find(v => v.imdb === wantImdb);
                if (byImdb) { hit = byImdb; break; }
            }
            const best = pickBest(valid, meta);
            if (best && (!wantImdb || !best.imdb || best.imdb === wantImdb)) {
                hit = best;
                break;
            }
        }

        if (!hit || !(await isPlayable(hit.url))) return [];

        return [{
            name: 'Netzkino',
            title: 'netzkino.de · Deutsch · MP4',
            url: hit.url,
            quality: 'auto',
            headers: {},
        }];
    } catch (e) {
        console.error(`[Netzkino] ${e.message}`);
    }
    return [];
}

module.exports = provider(getStreams);
