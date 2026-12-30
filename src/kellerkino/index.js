import { send, postForm, UA, provider } from '../../shared/http.js';
import { getMeta } from '../../shared/tmdb.js';
import { score } from '../../shared/match.js';
import { load, all } from '../../shared/dom.js';
import { resolveEmbed } from '../../shared/extractors/index.js';

const BASE = 'https://kellerkino.to';
// Player JS defines voe (voe.sx), dood (myvidplay.com, Cloudflare-blocked -> skipped) and veev (veev.to).
const EMBED_PREFIX = {
    voe: 'https://voe.sx/e/',
    veev: 'https://veev.to/e/',
};
const LANG = {
    german: 'Deutsch',
    de: 'Deutsch',
    english: 'Englisch',
    en: 'Englisch',
    french: 'Französisch',
    fr: 'Französisch',
    spanish: 'Spanisch',
    es: 'Spanisch',
    italian: 'Italienisch',
    it: 'Italienisch',
    japanese: 'Japanisch',
    ja: 'Japanisch',
    jp: 'Japanisch',
};

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function searchCandidates(query, wantTv) {
    const html = await postForm(
        `${BASE}/?do=search`,
        { do: 'search', subaction: 'search', titleonly: '3', story: query },
        { headers: { Referer: `${BASE}/` } }
    );
    if (html.includes('challenges.cloudflare.com')) return [];
    const $ = load(html);
    const typeRe = wantTv ? /\/serien\/(\d+)-/ : /\/filme\/(\d+)-/;
    const seen = new Set();
    const out = [];
    for (const card of all($, '#dle-content .movie-card, #dle-content article')) {
        const a = card.find('h2 a[href]').first();
        const href = a.attr('href') || '';
        const m = href.match(typeRe);
        if (!m || seen.has(m[1])) continue;
        const title = a.text().trim();
        if (!title) continue;
        seen.add(m[1]);
        const ym = card.find('.movie-meta-small').text().match(/\b(19|20)\d{2}\b/);
        const fullUrl = href.startsWith('http') ? href : BASE + (href.startsWith('/') ? href : '/' + href);
        out.push({ postId: m[1], href: fullUrl, title, year: ym ? Number(ym[0]) : null });
    }
    return out;
}

async function fetchPlayer(postId, referer) {
    const url = `${BASE}/engine/ajax/controller.php?mod=video_manager&action=player&post_id=${encodeURIComponent(postId)}`;
    for (let attempt = 0; attempt < 3; attempt++) {
        const res = await send(url, {
            headers: { 'User-Agent': UA, Accept: 'application/json', Referer: referer || `${BASE}/` },
        });
        let data = null;
        try { data = await res.json(); } catch { data = null; }
        if (res.status === 503 && data && data.error === 'player_cache_busy' && attempt < 2) {
            await sleep(600 + attempt * 700);
            continue;
        }
        if (!res.ok || !data || data.ok === false) return null;
        return data;
    }
    return null;
}

function normalizeLang(rawLang, voice, langDict) {
    const k = String(rawLang || 'german').toLowerCase();
    const v = String(voice || '').toLowerCase();
    if (/ger[\s._-]*sub|dt\.\s*ut|untertitel\s*deutsch|omu/.test(v)) return 'Original, dt. UT';
    if (LANG[k]) return LANG[k];
    if (langDict && langDict[rawLang]) {
        const label = String(langDict[rawLang]);
        if (/^english$/i.test(label)) return 'Englisch';
        if (/^deutsch|german$/i.test(label)) return 'Deutsch';
        return label;
    }
    return 'Deutsch';
}

async function getStreams(tmdbId, mediaType, season, episode) {
    try {
        const wantTv = mediaType === 'tv';
        if (wantTv && (season == null || episode == null)) return [];
        const meta = await getMeta(tmdbId, mediaType);

        // Collect scored candidates across German/Original/English titles
        const candidateMap = new Map();
        for (const q of meta.titles) {
            if (!q || q.length < 2) continue;
            const list = await searchCandidates(q, wantTv).catch(() => []);
            for (const item of list) {
                const sc = score(item.title, item.year, meta);
                if (sc >= 3) {
                    const prev = candidateMap.get(item.postId);
                    if (!prev || sc > prev.sc) candidateMap.set(item.postId, Object.assign({ sc }, item));
                }
            }
            // Early stop if we already have a strong exact match (title + year)
            if ([...candidateMap.values()].some(c => c.sc >= 5)) break;
        }

        const ranked = [...candidateMap.values()].sort((a, b) => b.sc - a.sc).slice(0, 3);
        if (!ranked.length) return [];

        let chosen = null;
        let playerData = null;
        for (const cand of ranked) {
            const d = await fetchPlayer(cand.postId, cand.href);
            if (!d || !Array.isArray(d.sources) || !d.sources.length) continue;
            const isMovie = d.kind === 'movie';
            if (wantTv && isMovie) continue;
            if (!wantTv && !isMovie) continue;

            // Exact IMDb verification whenever both sides provide an IMDb id
            if (meta.imdbId && d.imdb) {
                if (String(d.imdb).toLowerCase() === String(meta.imdbId).toLowerCase()) {
                    chosen = cand;
                    playerData = d;
                    break;
                }
                continue; // different IMDb id -> reject mismatch
            }
            if (!chosen) {
                chosen = cand;
                playerData = d;
            }
        }
        if (!chosen || !playerData) return [];

        const targetSeason = wantTv ? Number(season) : 0;
        const targetEpisode = wantTv ? Number(episode) : 0;

        const seen = new Set();
        const playable = playerData.sources.filter(s => {
            if (!s || !EMBED_PREFIX[s.platform]) return false;
            if (!/^[a-z0-9_-]{3,120}$/i.test(String(s.primary_id || ''))) return false;
            if (Number(s.season) !== targetSeason || Number(s.episode) !== targetEpisode) return false;
            const key = `${s.platform}:${s.primary_id}`;
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        });
        if (!playable.length) return [];

        // German first
        playable.sort((a, b) => (String(a.language || '').toLowerCase() === 'german' ? 0 : 1) - (String(b.language || '').toLowerCase() === 'german' ? 0 : 1));

        const out = await Promise.all(playable.map(async s => {
            const embedUrl = EMBED_PREFIX[s.platform] + encodeURIComponent(s.primary_id);
            const lang = normalizeLang(s.language, s.voice, playerData.languages);
            const resolved = await resolveEmbed(embedUrl, chosen.href);
            return resolved.map(r => ({
                name: 'KellerKino',
                title: `${r.host} · ${lang}${r.quality && r.quality !== 'auto' ? ' · ' + r.quality : ''}`,
                url: r.url,
                quality: r.quality || 'auto',
                headers: r.headers,
            }));
        }));

        return [].concat(...out);
    } catch (e) {
        console.error(`[KellerKino] ${e.message}`);
    }
    return [];
}

module.exports = provider(getStreams);
