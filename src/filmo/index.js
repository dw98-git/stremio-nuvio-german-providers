import { getText, request, UA, send, provider } from '../../shared/http.js';
import { getMeta } from '../../shared/tmdb.js';
import { norm, pickBest } from '../../shared/match.js';
import { load, all } from '../../shared/dom.js';
import { resolveEmbed } from '../../shared/extractors/index.js';

// Primary domain + direct IP fallback (works even if ISP DNS blocks filmo.to)
const BASES = ['https://filmo.to', 'http://45.10.243.23'];
let activeBaseIdx = 0;

async function searchWithFallback(q) {
    let lastErr = null;
    for (let offset = 0; offset < BASES.length; offset++) {
        const idx = (activeBaseIdx + offset) % BASES.length;
        const base = BASES[idx];
        try {
            const html = await getText(`${base}/search?q=${encodeURIComponent(q)}`);
            activeBaseIdx = idx;
            return { base, html };
        } catch (e) {
            lastErr = e;
        }
    }
    throw lastErr || new Error('all Filmo endpoints failed');
}

async function moviePage(url) {
    const res = await request(url);
    const cookies = {};
    String(res.headers.get('set-cookie') || '').replace(/(?:^|[,;]\s*)(XSRF-TOKEN|filmo-session)=([^;,\s]+)/g, (m, k, v) => { cookies[k] = v; });
    const $ = load(await res.text());
    const year = all($, 'div.details-group dl').map(dl => dl.find('dt').text().trim() === 'Erscheinungsdatum' ? dl.find('dd').text().trim().slice(0, 4) : '').find(Boolean);
    return { url, $, cookies, year };
}

// chip payload -> slug (POST /n) -> /n/<slug> either 302s to the hoster or shows a "leaving Filmo" page with the link
async function embedUrl(base, payload, cookies) {
    const cookie = Object.keys(cookies).map(k => `${k}=${cookies[k]}`).join('; ');
    const headers = { 'User-Agent': UA, Cookie: cookie };
    const slug = JSON.parse(await getText(`${base}/n`, {
        method: 'POST',
        body: JSON.stringify({ p: payload }),
        headers: Object.assign({ 'Content-Type': 'application/json', 'X-XSRF-TOKEN': decodeURIComponent(cookies['XSRF-TOKEN'] || '') }, headers),
    })).x;
    // follow instead of reading the 30x itself, see serienstream/common.js
    const url = `${base}/n/${slug}`;
    const res = await send(url, { headers });
    if (res.url && res.url !== url) return res.url;
    return ((await res.text()).match(/<a class="open" href="([^"]+)"/) || [])[1];
}

async function getStreams(tmdbId, mediaType) {
    if (mediaType !== 'movie') return [];
    try {
        const meta = await getMeta(tmdbId, mediaType);
        const normSeq = s => norm(s).replace(/\bii\b/g, '2').replace(/\biii\b/g, '3').replace(/\biv\b/g, '4');
        const titles = meta.titles.map(normSeq);
        let base = BASES[activeBaseIdx];
        let hit = null;
        for (const q of meta.titles) {
            const res = await searchWithFallback(q);
            base = res.base;
            const $ = load(res.html);
            const urls = all($, 'section.search-top-results article > a, a.movie-poster-grid-card')
                .filter(a => titles.includes(normSeq(a.find('[class*=__title]').text())))
                .map(a => a.attr('href'))
                .filter((u, i, arr) => u && arr.indexOf(u) === i)
                .slice(0, 4);
            const pages = await Promise.all(urls.map(u => moviePage(u.startsWith('http') ? u.replace(/^https?:\/\/[^/]+/, base) : base + u).catch(() => null)));
            hit = pickBest(pages.filter(Boolean).map(p => Object.assign(p, { title: p.$('.primary-container h1').text().trim() })), meta);
            if (hit) break;
        }
        if (!hit) return [];
        const seen = {};
        const chips = all(hit.$, '.provider-chip').filter(c => {
            const id = c.attr('data-movie-link-id') || c.attr('data-p');
            return seen[id] ? false : (seen[id] = true);
        });
        const out = await Promise.all(chips.map(async chip => {
            const label = chip.text().replace(/\s+/g, ' ').trim();
            try {
                const embed = await embedUrl(base, chip.attr('data-p'), hit.cookies);
                return (await resolveEmbed(embed, base + '/')).map(s => {
                    const q = s.quality !== 'auto' ? s.quality : ((label.match(/\d{3,4}p/) || [])[0] || 'auto');
                    return { name: 'Filmo', title: `${s.host} · ${label}`, url: s.url, quality: q, headers: s.headers };
                });
            } catch (e) {
                console.error(`[Filmo] ${label}: ${e.message}`);
                return [];
            }
        }));
        return [].concat(...out);
    } catch (e) {
        console.error(`[Filmo] ${e.message}`);
    }
    return [];
}

module.exports = provider(getStreams);
