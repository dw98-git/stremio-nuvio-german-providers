import * as h from './hosters.js';
import { getJson } from '../http.js';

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
// kürzer als die Provider-Deadline, sonst gingen bei einem hängenden Solver alle Streams des Providers verloren
const MEDIAFLOW_TIMEOUT_MS = 20000;

async function viaMediaFlow(url) {
    const password = process.env.MEDIAFLOW_PASSWORD;
    const res = await getJson(`${mediaFlow()}/extractor/video?host=Doodstream&d=${encodeURIComponent(url)}${password ? `&api_password=${encodeURIComponent(password)}` : ''}`,
        { signal: AbortSignal.timeout(MEDIAFLOW_TIMEOUT_MS) });
    return [{ url: res.destination_url, quality: 'auto', headers: res.request_headers || {} }];
}

// Dood answers every non-browser client with a Cloudflare challenge on all of these domains, so asking only costs a
// request, and Nuvio TV runs a plugin's requests one after the other. Unknown Dood mirrors still go through sniff().
const BLOCKED = ['dood', 'd000d.com', 'vide0.net', 'dsvplay.com', 'dooodster.com', 'doods.pro', 'playmogo.com', 'd0000d.com', 'ds2play.com', 'doodstream.com', 'do7go.com'];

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
    const dood = listed(hostOf(url), BLOCKED);
    if (dood && !mediaFlow()) return [];
    try {
        const host = url.split('/')[2].replace(/^www\./, '');
        return (await (dood ? viaMediaFlow : decoderFor(url))(url, referer)).filter(s => s.url).map(s => Object.assign(s, { host }));
    } catch (e) {
        console.error(`[extractor] ${url}: ${String(e.message).replace(/api_password=[^&\s]+/g, 'api_password=***')}`);
        return [];
    }
}

export const resolveAll = async (urls, referer) => [].concat(...await Promise.all(urls.map(u => resolveEmbed(u, referer))));
