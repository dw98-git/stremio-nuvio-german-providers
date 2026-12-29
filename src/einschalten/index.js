import { getJson, provider, fileNames } from '../../shared/http.js';
import { resolveEmbed } from '../../shared/extractors/index.js';

// Quelle übernommen aus WebStreamr (MIT, https://github.com/newman2x/WebStreamrMBG): einschalten.in
// liefert je TMDB-Film-ID genau einen Hoster-Link (meist DoodStream) samt Release-Namen. Nur Filme.
const BASE = 'https://einschalten.in';

async function getStreams(tmdbId, mediaType) {
    if (mediaType !== 'movie') return [];
    try {
        const page = `${BASE}/movies/${tmdbId}`;
        const { releaseName, streamUrl } = await getJson(`${BASE}/api/movies/${tmdbId}/watch`, { headers: { Referer: page } });
        const tag = (String(releaseName || '').match(/\b(2160p|1080p|720p|480p)\b/i) || [])[1];
        return (await resolveEmbed(streamUrl, page)).map(s => {
            if (releaseName) fileNames[s.url] = releaseName; // "…GerSub…" wird so als Untertitel erkannt
            return {
                name: 'Einschalten',
                title: `${s.host} · Deutsch`,
                url: s.url,
                quality: s.quality !== 'auto' ? s.quality : (tag || 'auto'),
                headers: s.headers,
            };
        });
    } catch (e) {
        console.error(`[Einschalten] ${e.message}`);
    }
    return [];
}

module.exports = provider(getStreams);
