import { getText, provider } from '../../shared/http.js';
import { getMeta } from '../../shared/tmdb.js';
import { load, all } from '../../shared/dom.js';
import { resolveEmbed } from '../../shared/extractors/index.js';
import { bySlug, pickSeries, resolveEpisodePath } from './common.js';
import { createGate } from './gate.js';
import { session } from './login.js';

// Primary domain + official s.to direct IP fallback (works even if ISP DNS blocks serienstream.to)
const BASES = ['https://serienstream.to', 'http://186.2.175.5'];
let activeBaseIdx = 0;

async function searchWithFallback(q) {
    let lastErr = null;
    for (let offset = 0; offset < BASES.length; offset++) {
        const idx = (activeBaseIdx + offset) % BASES.length;
        const base = BASES[idx];
        try {
            const html = await getText(`${base}/suche?term=${encodeURIComponent(q)}&tab=shows`, { headers: { Referer: `${base}/suche` } });
            activeBaseIdx = idx;
            return { base, html };
        } catch (e) {
            lastErr = e;
        }
    }
    throw lastErr || new Error('all Serienstream endpoints failed');
}

async function getStreams(tmdbId, mediaType, season, episode, auth) {
    if (mediaType !== 'tv' || season == null || episode == null) return [];
    try {
        const meta = await getMeta(tmdbId, mediaType);
        let base = BASES[activeBaseIdx];
        let series = null;
        for (const q of meta.titles) {
            const res = await searchWithFallback(q);
            base = res.base;
            const $ = load(res.html);
            const items = all($, 'a.show-cover').map(a => ({ link: a.attr('href'), title: $('img', a).attr('alt') }));
            if ((series = await pickSeries(items, meta, base))) break;
        }
        series = series || await bySlug(base, '/serie/', meta);
        if (!series) return [];
        const path = await resolveEpisodePath(base, series.link, season, episode, meta.seasonCounts, { preferDirect: true });
        if (!path) return [];
        // the hoster redirect is gated by ALTCHA; one cookie session serves every link on this episode
        // mit Konto: Kopie der angemeldeten Session, sonst (auch bei fehlgeschlagenem Login) anonym.
        // Nie über die HTTP-Ausweich-IP anmelden, sonst ginge das Passwort unverschlüsselt raus.
        const gate = createGate(base, Object.assign({}, auth && base.startsWith('https:') && await session(base, auth)));
        const epUrl = base + path;
        const { html, csrf } = await gate.episode(epUrl);
        const $ = load(html);
        // "Provider" links always answer 410
        const links = all($, '.link-wrapper button').filter(b => b.attr('data-provider-name') !== 'Provider').map(b => ({
            url: b.attr('data-play-url'), lang: b.attr('data-language-label'), langId: b.attr('data-language-id'),
        }));
        // spend the gate solves on German first (1 Deutsch, 3 Ger-Sub, 2 Englisch)
        for (const langId of ['1', '3', '2']) {
            const out = await Promise.all(links.filter(l => l.langId === langId).map(async l => {
                const embed = await gate.pass(l.url, epUrl, csrf).catch(() => null);
                return (await resolveEmbed(embed, epUrl)).map(s => ({
                    name: 'Serienstream', title: `${s.host} · ${l.lang}`, url: s.url, quality: s.quality, headers: s.headers,
                }));
            }));
            const streams = [].concat(...out);
            if (streams.length) return streams;
        }
    } catch (e) {
        console.error(`[Serienstream] ${e.message}`);
    }
    return [];
}

module.exports = {
    // options.auth = { email, password } (nur der Addon-Server übergibt das)
    getStreams(tmdbId, mediaType, season, episode, options) {
        const auth = options && options.auth;
        return provider((t, m, s, e) => getStreams(t, m, s, e, auth)).getStreams(tmdbId, mediaType, season, episode);
    },
    // Für den Login-Test auf der Konfigurationsseite
    async testLogin(email, password) {
        let ok = false, error = null;
        // über provider(), damit die Deadline aus shared/http.js neu gesetzt wird
        await provider(async () => {
            try { ok = await createGate(BASES[0]).login(email, password); } catch (e) { error = e; }
            return [];
        }).getStreams();
        if (error) throw error;
        return ok;
    },
};
