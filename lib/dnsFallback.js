'use strict';
// Automatic DNS-over-HTTPS (DoH) fallback for ISP/CUII DNS blocks.
//
// Design:
//   - Always respects the user's own system/router/Pi-hole/VPN DNS first!
//   - Never touches localhost, LAN (.local/.lan/.home), private IPs, or Docker
//     service names (single-label hostnames).
//   - Only activates per-domain DoH (Cloudflare 1.1.1.1 / Google 8.8.8.8 over HTTPS)
//     when the system DNS fails (NXDOMAIN/SERVFAIL), returns a sinkhole IP
//     (0.0.0.0 / 127.0.0.1), or hits a CUII block-page TLS mismatch.
//   - Filters out all private/loopback IPs from DoH answers so SSRF guards remain intact.
//   - Can be disabled with AUTO_DOH_FALLBACK=false.

const dns = require('dns');
const net = require('net');

const AUTO_DOH_ENABLED = !/^(0|false|no|off)$/i.test(process.env.AUTO_DOH_FALLBACK || 'true');
const DOH_ENDPOINTS = [
    'https://1.1.1.1/dns-query?type=A&name=',
    'https://8.8.8.8/resolve?type=A&name=',
];
const PROBE_DOMAINS = [
    'serienstream.to',
    'aniworld.to',
    'filmo.to',
    'filmpalast.to',
    'kinoger.com',
    'megakino4.to',
];
const MIN_CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_CACHE_TTL_MS = 30 * 60 * 1000;
const MAX_CACHE_ENTRIES = 1000;

const origLookup = dns.lookup.bind(dns);
const origPromisesLookup = dns.promises.lookup.bind(dns.promises);

// host -> { addrs: string[], expires: number }
const dohCache = new Map();
// hosts confirmed blocked by ISP/CUII (bypass system DNS directly via DoH)
const dohForced = new Set();
// in-flight DoH deduplication: host -> Promise<string[]|null>
const inFlight = new Map();

let installed = false;
let nativeFetch = null;
let startupState = AUTO_DOH_ENABLED ? 'checking' : 'disabled';

function isExternalDomain(host) {
    const h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
    if (!h || !h.includes('.')) return false; // skip empty & Docker single-label names
    if (net.isIP(h)) return false;
    if (h === 'localhost' || /\.(localhost|local|internal|lan|home|arpa|localdomain)$/.test(h)) {
        return false;
    }
    return true;
}

function isPrivateOrSinkholeIpv4(ip) {
    if (!net.isIPv4(ip)) return false;
    const [a, b] = ip.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
}

function isSinkholeIp(ip) {
    if (!ip) return true;
    const s = String(ip).toLowerCase();
    if (s === '0.0.0.0' || s === '127.0.0.1' || s === '::' || s === '::1') return true;
    if (s.startsWith('127.') || s.startsWith('0.')) return true;
    return false;
}

function isBlockedTlsOrCuiiError(err) {
    if (!err) return false;
    const cause = err.cause || err;
    const code = String(cause.code || err.code || '');
    const msg = String(cause.message || err.message || '');
    return /ERR_TLS_CERT_ALTNAME_INVALID|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE/i.test(code + ' ' + msg);
}

async function resolveViaDoh(rawHost) {
    const host = String(rawHost || '').toLowerCase().replace(/\.$/, '');
    if (!isExternalDomain(host)) return null;

    const cached = dohCache.get(host);
    if (cached && cached.expires > Date.now()) return cached.addrs;

    if (inFlight.has(host)) return inFlight.get(host);

    const job = (async () => {
        const fetchFn = nativeFetch || globalThis.fetch;
        for (const base of DOH_ENDPOINTS) {
            try {
                const res = await fetchFn(base + encodeURIComponent(host), {
                    headers: { Accept: 'application/dns-json' },
                    signal: AbortSignal.timeout(3500),
                });
                if (!res.ok) continue;
                const data = await res.json();
                const answers = Array.isArray(data && data.Answer) ? data.Answer : [];
                const ips = [];
                let minTtl = 300;
                for (const a of answers) {
                    if (a && a.type === 1 && typeof a.data === 'string' && net.isIPv4(a.data)) {
                        if (!isPrivateOrSinkholeIpv4(a.data)) {
                            ips.push(a.data);
                            if (Number(a.TTL) > 0) minTtl = Math.min(minTtl, Number(a.TTL));
                        }
                    }
                }
                if (ips.length) {
                    const ttlMs = Math.max(MIN_CACHE_TTL_MS, Math.min(MAX_CACHE_TTL_MS, minTtl * 1000));
                    if (dohCache.size >= MAX_CACHE_ENTRIES) {
                        const oldest = dohCache.keys().next().value;
                        if (oldest !== undefined) dohCache.delete(oldest);
                    }
                    dohCache.set(host, { addrs: ips, expires: Date.now() + ttlMs });
                    return ips;
                }
            } catch { /* try next DoH endpoint */ }
        }
        return null;
    })();

    inFlight.set(host, job);
    try {
        return await job;
    } finally {
        inFlight.delete(host);
    }
}

function formatLookupResult(ips, all) {
    if (all) return ips.map(address => ({ address, family: 4 }));
    return { address: ips[0], family: 4 };
}

function invokeCallback(cb, all, ips) {
    if (all) {
        cb(null, ips.map(address => ({ address, family: 4 })));
    } else {
        cb(null, ips[0], 4);
    }
}

function systemLookupAll(host) {
    return new Promise((resolve, reject) => {
        origLookup(host, { all: true }, (err, addrs) => {
            if (err) reject(err);
            else resolve(Array.isArray(addrs) ? addrs : []);
        });
    });
}

// Lookup with automatic DoH fallback (also usable by SSRF-checked callers like lib/proxy.js).
async function lookupWithFallback(rawHost) {
    const host = String(rawHost || '').toLowerCase().replace(/^\[|\]$/g, '');
    if (!AUTO_DOH_ENABLED || !isExternalDomain(host)) {
        return origPromisesLookup(host, { all: true });
    }
    if (dohForced.has(host)) {
        const ips = await resolveViaDoh(host);
        if (ips && ips.length) return formatLookupResult(ips, true);
    }
    try {
        const addrs = await origPromisesLookup(host, { all: true });
        if (addrs.length && !addrs.some(a => isSinkholeIp(a.address))) {
            return addrs;
        }
    } catch { /* fall through to DoH */ }

    const ips = await resolveViaDoh(host);
    if (ips && ips.length) {
        dohForced.add(host);
        return formatLookupResult(ips, true);
    }
    return origPromisesLookup(host, { all: true });
}

function installDnsFallback() {
    if (installed || !AUTO_DOH_ENABLED) return;
    installed = true;
    nativeFetch = globalThis.fetch;

    // 1. Wrap dns.lookup (used by Node's built-in fetch/undici and http/https)
    dns.lookup = function wrappedLookup(hostname, options, callback) {
        let opts = options;
        let cb = callback;
        if (typeof opts === 'function') {
            cb = opts;
            opts = {};
        } else if (typeof opts === 'number') {
            opts = { family: opts };
        } else {
            opts = opts || {};
        }

        const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
        const all = !!opts.all;
        const wantV6Only = opts.family === 6;

        if (!isExternalDomain(host) || wantV6Only) {
            return origLookup(hostname, opts, cb);
        }

        if (dohForced.has(host)) {
            resolveViaDoh(host).then(ips => {
                if (ips && ips.length) return invokeCallback(cb, all, ips);
                origLookup(hostname, opts, cb);
            }, () => origLookup(hostname, opts, cb));
            return;
        }

        origLookup(hostname, opts, (err, address, family) => {
            const sinkholed = !err && (
                all
                    ? (!Array.isArray(address) || !address.length || address.some(a => isSinkholeIp(a && a.address)))
                    : isSinkholeIp(address)
            );
            const dnsFailed = err && ['ENOTFOUND', 'EAI_AGAIN', 'EAI_NODATA', 'EAI_FAIL', 'ESERVFAIL'].includes(err.code);

            if (!dnsFailed && !sinkholed) {
                return all ? cb(err, address) : cb(err, address, family);
            }

            resolveViaDoh(host).then(ips => {
                if (ips && ips.length) {
                    dohForced.add(host);
                    return invokeCallback(cb, all, ips);
                }
                return all ? cb(err, address) : cb(err, address, family);
            }, () => (all ? cb(err, address) : cb(err, address, family)));
        });
    };

    // 2. Wrap globalThis.fetch to also catch CUII block-page TLS mismatches or notice.cuii.info redirects
    const baseFetch = globalThis.fetch;
    globalThis.fetch = async function dohAwareFetch(input, init) {
        let host = '';
        try {
            const urlStr = typeof input === 'string' ? input : (input && input.url);
            if (urlStr) {
                const u = new URL(urlStr);
                if (u.protocol === 'https:' || u.protocol === 'http:') {
                    host = u.hostname.toLowerCase();
                }
            }
        } catch { /* ignore */ }

        const canRetry = host && isExternalDomain(host) && !dohForced.has(host);
        try {
            const res = await baseFetch(input, init);
            if (canRetry && res && res.url && /cuii\.info/i.test(res.url)) {
                if (res.body && typeof res.body.cancel === 'function') res.body.cancel().catch(() => {});
                const ips = await resolveViaDoh(host);
                if (ips && ips.length) {
                    dohForced.add(host);
                    return baseFetch(input, init);
                }
            }
            return res;
        } catch (err) {
            if (canRetry && isBlockedTlsOrCuiiError(err)) {
                const ips = await resolveViaDoh(host);
                if (ips && ips.length) {
                    dohForced.add(host);
                    return baseFetch(input, init);
                }
            }
            throw err;
        }
    };
}

// Background startup probe: checks whether system DNS reaches CUII-sensitive provider domains.
// If system DNS works cleanly, stays completely passive ('standby').
async function probeSystemDns(logFn) {
    if (!AUTO_DOH_ENABLED) {
        startupState = 'disabled';
        return { state: startupState, blocked: [] };
    }
    const log = typeof logFn === 'function' ? logFn : console.log;
    const blocked = [];

    await Promise.all(PROBE_DOMAINS.map(async domain => {
        try {
            const addrs = await systemLookupAll(domain);
            if (!addrs.length || addrs.some(a => isSinkholeIp(a.address))) {
                const ips = await resolveViaDoh(domain);
                if (ips && ips.length) {
                    dohForced.add(domain);
                    blocked.push(domain);
                }
                return;
            }
            // Quick TLS/CUII check on resolved system IP
            const r = await (nativeFetch || globalThis.fetch)(`https://${domain}/`, {
                method: 'HEAD',
                redirect: 'follow',
                signal: AbortSignal.timeout(3500),
            });
            if (r.body && typeof r.body.cancel === 'function') r.body.cancel().catch(() => {});
            if (r.url && /cuii\.info/i.test(r.url)) {
                const ips = await resolveViaDoh(domain);
                if (ips && ips.length) {
                    dohForced.add(domain);
                    blocked.push(domain);
                }
            }
        } catch (err) {
            const code = (err && (err.code || (err.cause && err.cause.code))) || '';
            const isDnsOrTls = ['ENOTFOUND', 'EAI_AGAIN', 'EAI_NODATA', 'EAI_FAIL', 'ESERVFAIL'].includes(code)
                || isBlockedTlsOrCuiiError(err);
            if (isDnsOrTls) {
                const ips = await resolveViaDoh(domain);
                if (ips && ips.length) {
                    dohForced.add(domain);
                    blocked.push(domain);
                }
            }
        }
    }));

    if (blocked.length) {
        startupState = 'active';
        log('[dns] ISP/CUII DNS block detected for [' + blocked.join(', ') + '] — DoH fallback (1.1.1.1 / 8.8.8.8) enabled for blocked domains');
    } else {
        startupState = 'standby';
        log('[dns] system DNS OK (' + PROBE_DOMAINS.length + '/' + PROBE_DOMAINS.length + ' provider domains reachable) — using system DNS (DoH fallback on standby)');
    }
    return { state: startupState, blocked };
}

function getDnsFallbackStatus() {
    if (!AUTO_DOH_ENABLED) return 'off';
    if (dohForced.size > 0) return 'active (' + dohForced.size + ' domains)';
    return startupState;
}

module.exports = {
    AUTO_DOH_ENABLED,
    installDnsFallback,
    probeSystemDns,
    lookupWithFallback,
    resolveViaDoh,
    getDnsFallbackStatus,
    _internal: { dohForced, dohCache, isExternalDomain, isSinkholeIp },
};
