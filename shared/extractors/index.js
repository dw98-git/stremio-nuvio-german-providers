import * as h from './hosters.js';

// host (without www.) -> decoder; mirrors from GermanProviders' extractor registrations + CloudStream core
const HOSTS = [
    [h.voe, ['voe.sx', 'goofy-banana.com', 'urochsunloath.com', 'donaldlineelse.com', 'charlestoughrace.com', 'tubelessceliolymph.com', 'simpulumlamerop.com', 'nathanfromsubject.com', 'yip.su', 'metagnathtuggers.com']],
    [h.vidstack, ['moflix.upns.xyz', 'moflix.rpmplay.xyz']],
    [h.supervideo, ['supervideo', 'dropload', 'abstream.to', 'dr0pstream.com']],
    [h.vidhidepro, ['vidhide', 'filelions', 'ryderjet.com', 'moflix-stream.click', 'smoothpre.com', 'dhtpre.com', 'peytonepre.com']],
    [h.streamwish, ['streamwish', 'luluvdo.com', 'streamruby.com', 'savefiles.com', 'wishembed', 'swdyu.com', 'strwish']],
    [h.lulustream, ['lulustream.com', 'luluvdoo.com']],
    [h.mixdrop, ['mixdrop', 'mixdrp', 'mxdrop', 'mdy48tn97.com']],
    [h.filemoon, ['filemoon']],
    [h.vidoza, ['vidoza.net', 'videzz.net']],
    [h.streamtape, ['streamtape', 'watchadsontape.com', 'shavetape.cash']],
];

// Nur auf dem Addon-Server: DoodStream über einen eigenen MediaFlow Proxy auflösen (MEDIAFLOW_URL, intern).
// Er liefert die echte Video-URL samt Headern als JSON; ausgeliefert wird sie wie jede andere über unseren Proxy.
const mediaFlow = () => (typeof process !== 'undefined' && process.env && (process.env.MEDIAFLOW_URL || '').replace(/\/+$/, '')) || '';
// Die Auflösung (Browser-Solver) dauert oft länger, als Stremio-Clients auf eine Antwort warten. Deshalb nur kurz
// warten und im Hintergrund weiterlaufen lassen: beim nächsten Abruf liegt das Ergebnis hier. Bewusst fetch statt
// send(), sonst würde provider() doch auf den Abschluss warten und alle anderen Streams mit aufhalten.
const MEDIAFLOW_TIMEOUT_MS = 60000;
const DONE_TTL_MS = 30 * 60 * 1000;
const FAIL_TTL_MS = 2 * 60 * 1000;
const solved = new Map();

async function extract(url) {
    const password = process.env.MEDIAFLOW_PASSWORD;
    const res = await fetch(`${mediaFlow()}/extractor/video?host=Doodstream&d=${encodeURIComponent(url)}${password ? `&api_password=${encodeURIComponent(password)}` : ''}`,
        { signal: AbortSignal.timeout(MEDIAFLOW_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`MediaFlow HTTP ${res.status}`);
    const data = await res.json();
    // Dood ist immer MP4, die URL hat aber keine Endung. Das Fragment geht nie über die Leitung.
    return [{ url: data.destination_url + '#.mp4', quality: 'auto', headers: data.request_headers || {} }];
}

async function viaMediaFlow(url) {
    let entry = solved.get(url);
    if (!entry || Date.now() > entry.until) {
        entry = { until: Date.now() + DONE_TTL_MS };
        entry.streams = extract(url).catch(e => {
            entry.until = Date.now() + FAIL_TTL_MS;
            console.error(`[mediaflow] ${url}: ${String(e.message).replace(/api_password=[^&\s]+/g, 'api_password=***')}`);
            return [];
        });
        if (solved.size >= 500) solved.clear();
        solved.set(url, entry);
    }
    let timer;
    const wait = Number(process.env.MEDIAFLOW_WAIT_MS) || 5000;
    const streams = await Promise.race([entry.streams, new Promise(resolve => { timer = setTimeout(resolve, wait, []); })]);
    clearTimeout(timer);
    return streams.map(s => Object.assign({}, s));
}

// Dood answers every non-browser client with a Cloudflare challenge on all of these domains; with MEDIAFLOW_URL
// they are resolved there, otherwise asking only costs a request. Unknown Dood mirrors still go through sniff().
const DOOD = ['dood', 'd000d.com', 'vide0.net', 'dsvplay.com', 'dooodster.com', 'doods.pro', 'playmogo.com', 'd0000d.com', 'ds2play.com', 'ds2video.com', 'doodstream.com', 'do7go.com', 'myvidplay.com'];
// Netu/HQQ, Byse and dead adblock wrappers: CAPTCHA/PoW or dead endpoints, never worth a request
const BLOCKED = ['netu.tv', 'hqq.tv', 'hqq.to', 'waaw.to', 'byse', 'goodstream.uno', 'streamtapeadblock.art', 'streamtapeadblockuser.xyz'];

const hostOf = url => (url.match(/^https?:\/\/(?:www\.)?([^/:?#]+)/i) || [])[1] || '';
const listed = (host, names) => names.some(n => host === n || (!n.includes('.') && host.includes(n)));

export function decoderFor(url) {
    const hit = HOSTS.find(([, names]) => listed(hostOf(url), names));
    return hit ? hit[0] : h.sniff;
}

// embed URL -> [{url, quality, headers, host}], never throws
export async function resolveEmbed(url, referer) {
    if (!url) return [];
    if (url.startsWith('//')) url = 'https:' + url;
    const dood = listed(hostOf(url), DOOD);
    if (listed(hostOf(url), BLOCKED) || (dood && !mediaFlow())) return [];
    try {
        const host = url.split('/')[2].replace(/^www\./, '');
        return (await (dood ? viaMediaFlow : decoderFor(url))(url, referer)).filter(s => s.url).map(s => Object.assign(s, { host }));
    } catch (e) {
        const c = e && e.cause;
        const detail = c ? (c.code || c.message || '') : '';
        console.error(`[extractor] ${url}: ${e.message}${detail && detail !== e.message ? ` (${detail})` : ''}`);
        return [];
    }
}

export const resolveAll = async (urls, referer) => [].concat(...await Promise.all(urls.map(u => resolveEmbed(u, referer))));
