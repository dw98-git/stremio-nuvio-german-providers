import { getText, request, postForm, provider } from '../../shared/http.js';
import { getMeta } from '../../shared/tmdb.js';
import { pickBest } from '../../shared/match.js';
import { load, all } from '../../shared/dom.js';
import { resolveEmbed } from '../../shared/extractors/index.js';

const BASES = ['https://kinoger.com', 'https://kinoger.to'];
let activeBaseIdx = 0;

// fsst.online / incvideo1.online embeds contain plain multi-quality MP4 entries:
//   file:"[360p]https://.../360p.mp4/,[720p]https://.../720p.mp4/,[1080p]https://.../1080p.mp4/"
async function resolveFsst(url, base) {
    const res = await request(url, { headers: { Referer: base + '/' } });
    const html = await res.text();
    const m = html.match(/file\s*:\s*"([^"]*\.mp4[^"]*)"/i);
    if (!m) return [];
    const finalOrigin = (res.url || url).match(/^https?:\/\/[^/]+/);
    const ref = finalOrigin ? finalOrigin[0] + '/' : base + '/';
    const out = [];
    for (const part of m[1].split(',')) {
        const pm = part.trim().match(/^(?:\[(\d{3,4}p)\])?(https?:\/\/.+)$/i);
        if (!pm) continue;
        out.push({
            url: pm[2].trim(),
            quality: pm[1] || 'auto',
            headers: { Referer: ref },
            host: 'fsst.online',
        });
    }
    // Prefer highest resolution first (1080p -> 720p -> 360p)
    out.sort((a, b) => (parseInt(b.quality, 10) || 0) - (parseInt(a.quality, 10) || 0));
    return out;
}

function parseSearchTitle(raw) {
    let t = String(raw || '').trim();
    const isSeries = /staffel|serie/i.test(t);
    const ym = t.match(/\((\d{4})\)/);
    const year = ym ? Number(ym[1]) : null;
    // Strip trailing "Film", "(2010)", "Staffel 01-05", etc.
    t = t.replace(/\s*Staffel\s*[\d\s\-–,]+/i, ' ')
         .replace(/\s*\(\d{4}\)\s*/g, ' ')
         .replace(/\s*\bFilm\b\s*$/i, '')
         .replace(/\s+/g, ' ')
         .trim();
    return { title: t, year, isSeries };
}

function extractEmbedUrls(html, mediaType, season, episode) {
    const calls = html.match(/\b\w+\.show\(\s*\d+\s*,\s*\[\[[\s\S]*?\]\]\s*(?:,\s*[\d.]+)?\s*\)/g) || [];
    const urls = [];
    const seen = new Set();

    for (const call of calls) {
        const m = call.match(/\b\w+\.show\(\s*\d+\s*,\s*(\[\[[\s\S]*?\]\])\s*(?:,\s*[\d.]+)?\s*\)/);
        if (!m) continue;
        let seasons;
        try {
            seasons = JSON.parse(m[1].replace(/'/g, '"'));
        } catch (e) {
            continue;
        }
        if (!Array.isArray(seasons) || !seasons.length) continue;

        let chosen = [];
        if (mediaType === 'tv') {
            const sIdx = Number(season) - 1;
            const eIdx = Number(episode) - 1;
            if (sIdx >= 0 && sIdx < seasons.length && Array.isArray(seasons[sIdx])) {
                if (eIdx >= 0 && eIdx < seasons[sIdx].length) chosen = [seasons[sIdx][eIdx]];
            }
        } else {
            chosen = Array.isArray(seasons[0]) ? seasons[0] : [];
        }

        for (const raw of chosen) {
            const u = String(raw || '').trim();
            if (/^https?:\/\//i.test(u) && !seen.has(u)) {
                seen.add(u);
                urls.push(u);
            }
        }
    }
    return urls;
}

async function resolveOne(url, base) {
    try {
        if (/^https?:\/\/(?:www\.)?(?:fsst\.online|incvideo\d*\.online)\//i.test(url)) {
            const out = await resolveFsst(url, base);
            if (out.length) return out;
        }
        return await resolveEmbed(url, base + '/');
    } catch (e) {
        console.error(`[KinoGer] ${url}: ${e.message}`);
        return [];
    }
}

async function searchWithFallback(story) {
    let lastErr = null;
    for (let offset = 0; offset < BASES.length; offset++) {
        const idx = (activeBaseIdx + offset) % BASES.length;
        const base = BASES[idx];
        try {
            const html = await postForm(base + '/', { do: 'search', subaction: 'search', story });
            if (html.includes('challenges.cloudflare.com')) {
                lastErr = new Error('Cloudflare challenge on ' + base);
                continue;
            }
            activeBaseIdx = idx;
            return { base, html };
        } catch (e) {
            lastErr = e;
        }
    }
    throw lastErr || new Error('all KinoGer mirrors failed');
}

async function getStreams(tmdbId, mediaType, season, episode) {
    try {
        if (mediaType === 'tv' && (season == null || episode == null)) return [];
        const meta = await getMeta(tmdbId, mediaType);
        const wantSeries = mediaType === 'tv';
        let hit = null;
        let base = BASES[activeBaseIdx];

        // DLE search via POST / works cleanly without Cloudflare (unlike /index.php?do=search)
        for (const q of meta.titles) {
            const res = await searchWithFallback(q);
            base = res.base;
            const $ = load(res.html);
            const items = all($, 'div.title a[href*="/stream/"]').map(a => {
                const href = a.attr('href') || '';
                const parsed = parseSearchTitle(a.text());
                return { href, title: parsed.title, year: wantSeries ? null : parsed.year, isSeries: parsed.isSeries };
            }).filter(i => i.href && i.title && i.isSeries === wantSeries);

            hit = pickBest(items, meta);
            if (hit) break;
        }
        if (!hit) return [];

        const pagePath = hit.href.replace(/^https?:\/\/[^/]+/, '');
        const pageUrl = base + (pagePath.startsWith('/') ? pagePath : '/' + pagePath);
        const pageHtml = await getText(pageUrl, { headers: { Referer: base + '/' } });
        const embeds = extractEmbedUrls(pageHtml, mediaType, season, episode);
        if (!embeds.length) return [];

        const groups = await Promise.all(embeds.map(u => resolveOne(u, base)));
        const streams = [];
        for (const g of groups) {
            for (const s of g) {
                streams.push({
                    name: 'KinoGer',
                    title: `${s.host} · Deutsch${s.quality && s.quality !== 'auto' ? ' · ' + s.quality : ''}`,
                    url: s.url,
                    quality: s.quality || 'auto',
                    headers: s.headers,
                });
            }
        }
        return streams;
    } catch (e) {
        console.error(`[KinoGer] ${e.message}`);
    }
    return [];
}

module.exports = provider(getStreams);
