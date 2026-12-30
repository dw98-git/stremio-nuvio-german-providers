import { getText, UA, send } from '../../shared/http.js';
import { score } from '../../shared/match.js';

// Aniworld and Serienstream hide hosters behind a 30x redirect. Let the client follow it and take the final URL:
// aniworld sends that 301 with "content-encoding: gzip" and an empty body, which OkHttp (Nuvio desktop/Android)
// can only survive by not reading it, and Nuvio strips any Accept-Encoding a plugin sets (iOS ignores manual redirects anyway).
export async function followRedirect(url, referer) {
    const res = await send(url, { headers: { 'User-Agent': UA, Referer: referer } });
    return res.url && res.url !== url ? res.url : null;
}

// exact title matches only; several (remakes, same-name shows) -> the one whose page links the TMDB IMDb id
export async function pickSeries(items, meta, base) {
    const hits = items.filter(i => score(i.title, null, meta) >= 3);
    if (hits.length > 1 && meta.imdbId) {
        for (const h of hits) if ((await getText(base + h.link)).includes(meta.imdbId)) return h;
    }
    return hits[0] || null;
}

// TMDB and anime sites sometimes split the same show into seasons differently (Demon Slayer: TMDB S2=7/S3=11 vs
// AniWorld staffel-2=18/staffel-3=11, both 63 total). On the other hand, normal TV shows on serienstream.to
// (e.g. Superstore) match TMDB's season numbering 1:1 while a single special episode inside a season on TMDB
// would shift every later season by +1 under pure absolute mapping.
// Strategy:
//   1. When season counts match (or opts.preferDirect is set for serienstream.to) and the target staffel exists,
//      check /staffel-<season> directly first and return /staffel-<season>/episode-<episode> when in range.
//   2. Only fall back to absolute-position walking when TMDB and the site genuinely split seasons differently.
//   3. Never silently skip a season whose page fetch fails — abort (return null) rather than playing a wrong episode.
export async function resolveEpisodePath(base, link, season, episode, seasonCounts, opts = {}) {
    const counts = seasonCounts || {};
    const tmdbSeasons = Object.keys(counts).map(Number).filter(n => n >= 1 && counts[n] > 0).sort((a, b) => a - b);
    const haveCounts = tmdbSeasons.length > 0;
    // without TMDB season data an absolute position is unsafe for multi-season requests -> keep direct coordinates
    if (!haveCounts && season > 1) return `${link}/staffel-${season}/episode-${episode}`;

    const seriesHtml = await getText(base + link).catch(() => null);
    if (seriesHtml == null) return `${link}/staffel-${season}/episode-${episode}`;
    const staffeln = [...new Set((seriesHtml.match(new RegExp(`${link}/staffel-(\\d+)`, 'g')) || [])
        .map(m => Number(m.match(/staffel-(\d+)$/)[1])))].filter(s => s >= 1).sort((a, b) => a - b);
    if (!staffeln.length) return `${link}/staffel-${season}/episode-${episode}`;

    const epCountFor = async s => {
        const html = await getText(`${base}${link}/staffel-${s}`).catch(() => null);
        if (html == null) return null;
        return new Set(html.match(new RegExp(`${link}/staffel-${s}/episode-\\d+`, 'g')) || []).size;
    };

    const sameSeasonCount = haveCounts && staffeln.length === tmdbSeasons.length;
    if ((opts.preferDirect || sameSeasonCount) && staffeln.includes(season)) {
        const directCount = await epCountFor(season);
        if (directCount == null) return null;
        if (episode >= 1 && episode <= directCount) {
            return `${link}/staffel-${season}/episode-${episode}`;
        }
        // When both sides have the same number of seasons (or the season length is within 2 eps, e.g.
        // a missing special / unuploaded latest episode), do not spill into the next season.
        const tmdbSeasonLen = counts[season] || 0;
        if (!haveCounts || sameSeasonCount || (tmdbSeasonLen > 0 && tmdbSeasonLen <= directCount + 2)) {
            return null;
        }
    }

    let abs = episode;
    for (let n = 1; n < season; n++) abs += counts[n] || 0;
    for (const s of staffeln) {
        const count = await epCountFor(s);
        if (count == null || count === 0) return null;
        if (abs <= count) return `${link}/staffel-${s}/episode-${abs}`;
        abs -= count;
    }
    return null;
}

// both sites' search misses many exact titles (s.to has "Dark" only on result page 3), so guess the slug and verify via IMDb id
export async function bySlug(base, prefix, meta) {
    if (!meta.imdbId) return null;
    for (const t of meta.titles) {
        const link = prefix + t.toLowerCase().replace(/['’]/g, '').replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
            .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
        const html = await getText(base + link).catch(() => '');
        if (html.includes(meta.imdbId)) return { link, title: t };
    }
    return null;
}
