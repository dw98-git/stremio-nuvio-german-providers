'use strict';
// Optional outbound proxy for *every* request the addon server makes.
//
// Providers are scraped from the server process, and the built-in HLS/MP4
// proxy fetches the upstream media through it as well. Some hosts/ISPs
// rate-limit or block residential/DC IPs, and some users simply do not want
// their home IP to show up on the streaming sites. A SOCKS5 or HTTP proxy
// (e.g. a VPN provider's SOCKS5 endpoint) can now be configured instead of
// routing the whole container through a VPN sidecar.
//
// Environment:
//   EGRESS_PROXY   proxy URL, e.g. socks5://user:pass@host:1080
//                  also accepts socks5h://, http:// and https://
//   NO_PROXY       comma-separated host suffixes that bypass the proxy
//
// EGRESS_PROXY wins; if unset, the conventional ALL_PROXY / HTTPS_PROXY /
// HTTP_PROXY (upper or lower case) are honoured so existing setups work
// without extra config. When no proxy is set, globalThis.fetch is left
// untouched. NO_PROXY / no_proxy / EGRESS_NO_PROXY merge.
//
// Note: this routes the server's own egress. Clients still reach the addon
// over your normal public/Traefik path; nothing about /manifest.json, the
// auth token or the proxy URLs changes.

let installed = false;
let status = { enabled: false, proxy: null, source: null };

function envAny(names) {
    for (const n of names) {
        const v = (process.env[n] || '').trim();
        if (v) return { value: v, name: n };
    }
    return null;
}

function pickProxy() {
    return envAny(['EGRESS_PROXY', 'ALL_PROXY', 'all_proxy', 'HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy']);
}

function normalizeProxyUrl(raw) {
    // bare host:port -> socks5://host:port, because http:// would need CONNECT
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) return 'socks5://' + raw;
    return raw;
}

function parseNoProxy() {
    const parts = [];
    for (const n of ['NO_PROXY', 'no_proxy', 'EGRESS_NO_PROXY']) {
        const v = (process.env[n] || '').trim();
        if (v) parts.push(...v.split(',').map(s => s.trim().toLowerCase()).filter(Boolean));
    }
    return parts;
}

function hostMatchesNoProxy(hostname, list) {
    if (!list.length) return false;
    const host = String(hostname || '').toLowerCase();
    return list.some(entry => {
        if (entry === '*') return true;
        const e = entry.startsWith('.') ? entry.slice(1) : entry;
        return host === e || (entry.startsWith('.') ? host.endsWith(entry) : host.endsWith('.' + e));
    });
}

function maskProxy(url) {
    try {
        const u = new URL(url);
        return u.protocol + '//' + u.host;
    } catch {
        return null;
    }
}

function buildDispatcher(rawUrl) {
    const { ProxyAgent, Socks5ProxyAgent } = require('undici');
    const url = normalizeProxyUrl(rawUrl);
    const parsed = new URL(url);
    const protocol = parsed.protocol.replace(/:$/, '').toLowerCase();
    const username = parsed.username ? decodeURIComponent(parsed.username) : '';
    const password = parsed.password ? decodeURIComponent(parsed.password) : '';

    if (protocol === 'socks5' || protocol === 'socks5h' || protocol === 'socks') {
        const hostPort = parsed.host; // host:port, credentials passed separately
        const opts = {};
        if (username) opts.username = username;
        if (password) opts.password = password;
        return { kind: 'socks5', dispatcher: new Socks5ProxyAgent('socks5://' + hostPort, opts) };
    }
    if (protocol === 'http' || protocol === 'https') {
        // ProxyAgent reads credentials straight from the URI (user:pass@host)
        return { kind: protocol, dispatcher: new ProxyAgent({ uri: url }) };
    }
    throw new Error('Unsupported EGRESS_PROXY scheme: ' + protocol + ' (use socks5://, http:// or https://)');
}

function installEgressProxy() {
    if (installed) return status;
    installed = true;

    const picked = pickProxy();
    if (!picked) return status;

    let built;
    try {
        built = buildDispatcher(picked.value);
    } catch (e) {
        // Fail loud: a misconfigured proxy must not silently downgrade to the
        // direct (unproxied) connection the operator wanted to avoid.
        throw new Error('Invalid egress proxy configuration (' + picked.name + '): ' + e.message);
    }

    const noProxy = parseNoProxy();
    const { fetch: undiciFetch } = require('undici');
    const dispatcher = built.dispatcher;

    // Replace globalThis.fetch so every existing caller (lib/ids.js,
    // lib/probe.js, lib/proxy.js and the prebuilt provider bundles using
    // shared/http.js) goes through the proxy without touching them.
    const nativeFetch = globalThis.fetch;
    globalThis.fetch = function egressFetch(input, init) {
        let host = '';
        try {
            const urlStr = typeof input === 'string' ? input : (input && input.url) || String(input);
            host = new URL(urlStr).hostname;
        } catch { /* let the fetch below report it */ }
        if (host && hostMatchesNoProxy(host, noProxy)) {
            return nativeFetch(input, init);
        }
        const opts = Object.assign({}, init, { dispatcher });
        return undiciFetch(input, opts);
    };

    status = {
        enabled: true,
        proxy: maskProxy(normalizeProxyUrl(picked.value)),
        kind: built.kind,
        source: picked.name,
        noProxy: noProxy.length ? noProxy : undefined,
    };
    return status;
}

function getEgressProxyStatus() {
    return Object.assign({}, status);
}

module.exports = { installEgressProxy, getEgressProxyStatus };
