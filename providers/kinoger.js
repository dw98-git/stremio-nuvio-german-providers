var __async = (__this, __arguments, generator) => {
  return new Promise((resolve, reject) => {
    var fulfilled = (value) => {
      try {
        step(generator.next(value));
      } catch (e) {
        reject(e);
      }
    };
    var rejected = (value) => {
      try {
        step(generator.throw(value));
      } catch (e) {
        reject(e);
      }
    };
    var step = (x) => x.done ? resolve(x.value) : Promise.resolve(x.value).then(fulfilled, rejected);
    step((generator = generator.apply(__this, __arguments)).next());
  });
};

// shared/http.js
var UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
var DEADLINE_MS = 18e3;
var REQUEST_TIMEOUT_MS = 6e3;
var running = 0;
var idle = [];
var deadline = Infinity;
function send(url, opts) {
  const remaining = deadline - Date.now();
  if (remaining <= 0) return Promise.reject(new Error(`deadline reached, skipped ${url}`));
  running++;
  const done = () => {
    if (--running === 0) idle.splice(0).forEach((resolve) => resolve());
  };
  const reqOpts = opts ? Object.assign({}, opts) : {};
  if (!reqOpts.signal && typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    const timeoutMs = Number.isFinite(remaining) ? Math.max(500, Math.min(REQUEST_TIMEOUT_MS, remaining)) : REQUEST_TIMEOUT_MS;
    reqOpts.signal = AbortSignal.timeout(timeoutMs);
  }
  return fetch(url, reqOpts).then((res) => {
    done();
    return res;
  }, (err) => {
    done();
    throw err;
  });
}
var SUBBED = [[/ger(man)?[\s._-]*sub|untertitel deutsch/i, "Original, dt. UT"], [/eng(lish)?[\s._-]*sub|untertitel englisch/i, "Original, engl. UT"]];
var LANGS = [[/japanisch, dt\. ut/i, "Japanisch, dt. UT"], [/japanisch, engl\. ut/i, "Japanisch, engl. UT"]].concat(SUBBED, [
  [/\bomu\b/i, "OmU"],
  [/\bov\b/i, "OV"],
  [/englisch|\ben\b/i, "Englisch"],
  [/franz|\bfr\b/i, "Franz\xF6sisch"],
  [/spanisch/i, "Spanisch"],
  [/japanisch/i, "Japanisch"],
  [/deutsch|\bde\b/i, "Deutsch"]
]);
var fileNames = {};
var MAX_FILE_NAMES = 2e3;
function pruneFileNames() {
  const keys = Object.keys(fileNames);
  if (keys.length > MAX_FILE_NAMES) {
    const drop = keys.length - Math.floor(MAX_FILE_NAMES / 2);
    for (let i = 0; i < drop; i++) delete fileNames[keys[i]];
  }
}
function decorate(s) {
  const hit = LANGS.find(([re]) => re.test(s.title || ""));
  let lang = hit ? hit[1] : "Deutsch", title = s.title;
  const sub = SUBBED.find(([re]) => re.test(fileNames[s.url] || ""));
  if (sub && !/UT|OmU/.test(lang)) {
    lang = sub[1];
    title = hit ? title.replace(hit[0], lang) : [title, lang].filter(Boolean).join(" \xB7 ");
  }
  const quality2 = s.quality && s.quality !== "auto" ? s.quality : /\.m3u8|\/hls|master/i.test(s.url) ? "HLS" : "MP4";
  const host = ((s.title || "").split(" \xB7 ")[0].match(/^[\w-]+\.[a-z]{2,}$/) || [])[0];
  return { lang, stream: Object.assign({}, s, { name: [s.name, lang, host].filter(Boolean).join(" \xB7 "), title, quality: quality2 }) };
}
function provider(getStreams2) {
  return {
    getStreams(tmdbId, mediaType, season, episode) {
      return __async(this, null, function* () {
        deadline = Date.now() + DEADLINE_MS;
        if (mediaType !== "movie") mediaType = "tv";
        let streams = [];
        try {
          streams = (yield getStreams2(tmdbId, mediaType, season, episode)) || [];
        } catch (e) {
          const c = e && e.cause;
          const detail = c ? c.code || c.message || "" : "";
          console.error(detail && detail !== e.message ? `${e.message} (${detail})` : e.message);
        }
        if (running) yield new Promise((resolve) => idle.push(resolve));
        const rank = (lang) => lang === "Deutsch" ? 0 : /dt\. UT|OmU/.test(lang) ? 1 : 2;
        const result = streams.map(decorate).map((d, i) => [rank(d.lang), i, d.stream]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((d) => d[2]);
        pruneFileNames();
        return result;
      });
    }
  };
}
function request(_0) {
  return __async(this, arguments, function* (url, opts = {}) {
    const res = yield send(url, Object.assign({}, opts, { headers: Object.assign({ "User-Agent": UA }, opts.headers) }));
    if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
    return res;
  });
}
var getText = (url, opts) => __async(null, null, function* () {
  return (yield request(url, opts)).text();
});
var getJson = (url, opts) => __async(null, null, function* () {
  return JSON.parse(yield getText(url, opts));
});
var postJson = (url, body, opts = {}) => getJson(url, Object.assign({}, opts, {
  method: "POST",
  body: JSON.stringify(body),
  headers: Object.assign({ "Content-Type": "application/json" }, opts.headers)
}));
var postForm = (url, form, opts = {}) => getText(url, Object.assign({}, opts, {
  method: "POST",
  body: Object.keys(form).map((k) => encodeURIComponent(k) + "=" + encodeURIComponent(form[k])).join("&"),
  headers: Object.assign({ "Content-Type": "application/x-www-form-urlencoded" }, opts.headers)
}));

// shared/tmdb.js
function getMeta(tmdbId, mediaType) {
  return __async(this, null, function* () {
    const type = mediaType === "tv" ? "tv" : "movie";
    const d = yield getJson(`https://api.themoviedb.org/3/${type}/${tmdbId}?api_key=${globalThis.TMDB_API_KEY}&language=de-DE&append_to_response=external_ids,translations,alternative_titles,seasons`);
    const tr = (d.translations || {}).translations || [];
    const en = tr.find((t) => t.iso_639_1 === "en" && t.iso_3166_1 === "US") || tr.find((t) => t.iso_639_1 === "en");
    const alts = ((d.alternative_titles || {}).titles || (d.alternative_titles || {}).results || []).filter((a) => a.iso_3166_1 === "DE" || a.iso_3166_1 === "AT").map((a) => a.title);
    const title = d.title || d.name;
    const originalTitle = d.original_title || d.original_name;
    const englishTitle = en && (en.data.title || en.data.name);
    const date = d.release_date || d.first_air_date || "";
    const seasonCounts = {};
    for (const s of d.seasons || []) seasonCounts[s.season_number] = s.episode_count || 0;
    return {
      tmdbId: String(tmdbId),
      type,
      title,
      originalTitle,
      englishTitle,
      year: date ? Number(date.slice(0, 4)) : null,
      imdbId: (d.external_ids || {}).imdb_id || d.imdb_id || null,
      titles: [title, originalTitle, englishTitle].concat(alts).filter((t, i, a) => t && a.indexOf(t) === i),
      seasonCounts
    };
  });
}

// shared/match.js
function norm(s) {
  s = String(s || "").toLowerCase();
  if (s.normalize) s = s.normalize("NFD").replace(/[̀-ͯ]/g, "");
  return s.replace(/ß/g, "ss").replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim();
}
function score(title, year, meta) {
  const t = norm(title);
  if (!t) return 0;
  let s = 0;
  for (const m of meta.titles.map(norm)) {
    if (t === m) s = Math.max(s, 3);
    else if (m.length > 3 && (t.includes(m) || m.includes(t))) s = Math.max(s, 1);
  }
  if (year && meta.year) {
    const d = Math.abs(Number(year) - meta.year);
    s += d === 0 ? 2 : d === 1 ? 1 : -2;
  }
  return s;
}
function pickBest(items, meta) {
  let best = null, bestScore = 2;
  for (const it of items) {
    const s = score(it.title, it.year, meta);
    if (s > bestScore) {
      best = it;
      bestScore = s;
    }
  }
  return best;
}

// shared/dom.js
var cheerio = require("cheerio");
var load = (html) => cheerio.load(html);
var all = ($, sel, ctx) => (ctx ? $(sel, ctx) : $(sel)).toArray().map((e) => $(e));

// shared/extractors/util.js
var origin = (url) => url.match(/^https?:\/\/[^/]+/)[0];
var scripts = (html) => (html.match(/<script[^>]*>[\s\S]*?<\/script>/gi) || []).map((s) => s.replace(/^<script[^>]*>|<\/script>$/gi, ""));
var fetchPage = (url, headers = {}) => getText(url, { headers: Object.assign({ "User-Agent": UA }, headers) });
function quality(label) {
  const m = String(label || "").match(/(\d{3,4})p/i) || String(label || "").match(/^(\d{3,4})$/);
  return m ? `${m[1]}p` : "auto";
}
function unpack(text) {
  const packed = (text.match(/eval\(function\(p,a,c,k,e,[\s\S]*?\.split\('\|'\)[^)]*\)\)/) || [])[0];
  const m = packed && packed.match(/\}\s*\('([\s\S]*)',\s*(.*?),\s*(\d+),\s*'([\s\S]*?)'\.split\('\|'\)/);
  if (!m) return null;
  const payload = m[1].replace(/\\'/g, "'");
  const radix = parseInt(m[2], 10) || 36;
  const symtab = m[4].split("|");
  if (symtab.length !== Number(m[3])) return null;
  const alphabet = radix > 36 ? (radix <= 62 ? "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ" : " !\"#$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~").slice(0, radix) : null;
  const unbase = (w) => alphabet ? w.split("").reverse().reduce((n, ch, i) => n + Math.pow(radix, i) * alphabet.indexOf(ch), 0) : parseInt(w, radix);
  return payload.replace(/\b\w+\b/g, (w) => symtab[unbase(w)] || w);
}
function jwplayer(script, base) {
  const fix = (u) => {
    u = u.replace(/\\\//g, "/");
    return /^https?:/.test(u) ? u : u.startsWith("//") ? "https:" + u : u.startsWith("/") ? origin(base) + u : `${origin(base)}/${u}`;
  };
  const out = [];
  const re = /"?sources"?:\s*(\[.*?\])/g;
  let m;
  while (m = re.exec(script)) {
    try {
      const json = m[1].replace(/"?(file|label|type)"?\s*:/g, '"$1":').replace(/'/g, '"');
      for (const s of JSON.parse(json)) if (s.file) out.push({ url: fix(s.file), quality: quality(s.label) });
    } catch (e) {
    }
  }
  if (!out.length) {
    const urlRe = /[:=]\s*"([^"\s]+(\.m3u8|master\.txt)[^"\s]*)/g;
    while (m = urlRe.exec(script)) out.push({ url: fix(m[1]), quality: "auto" });
  }
  return out;
}

// shared/extractors/hosters.js
var CryptoJS = require("crypto-js");
function voeFetch(url, headers) {
  return __async(this, null, function* () {
    try {
      return yield fetchPage(url, headers);
    } catch (e) {
      if (!/\bHTTP 503\b/.test(String(e && e.message))) throw e;
      yield new Promise((r) => setTimeout(r, 400 + Math.floor(Math.random() * 500)));
      return fetchPage(url, headers);
    }
  });
}
function voe(url, referer) {
  return __async(this, null, function* () {
    let html = yield voeFetch(url, { Referer: referer || url });
    const redirect = html.match(/window\.location\.href\s*=\s*'([^']+)';/);
    if (redirect) {
      url = redirect[1];
      html = yield voeFetch(url, { Referer: referer || url });
    }
    const json = (html.match(/<script type="application\/json">([\s\S]*?)<\/script>/) || [])[1];
    if (!json) return [];
    let s = json.trim().replace(/^\["/, "").replace(/"\]$/, "");
    s = s.replace(/[a-zA-Z]/g, (c) => {
      const base = c <= "Z" ? 65 : 97;
      return String.fromCharCode((c.charCodeAt(0) - base + 13) % 26 + base);
    });
    for (const p of ["@$", "^^", "~@", "%?", "*~", "!!", "#&"]) s = s.split(p).join("_");
    s = atob(s.replace(/_/g, ""));
    s = s.split("").map((c) => String.fromCharCode(c.charCodeAt(0) - 3)).reverse().join("");
    const data = JSON.parse(atob(s));
    const headers = { Referer: origin(url) + "/", Origin: origin(url) };
    const out = [];
    if (data.source) out.push({ url: data.source, quality: "auto", headers });
    if (data.direct_access_url) out.push({ url: data.direct_access_url, quality: "auto", headers: { Referer: url } });
    const file = (html.match(/<title>Watch ([^<|]*)/) || [])[1];
    if (file) for (const s2 of out) fileNames[s2.url] = file;
    return out;
  });
}
function dood(url) {
  return __async(this, null, function* () {
    const embed = url.replace("/d/", "/e/");
    const res = yield send(embed, { headers: { "User-Agent": UA } });
    const html = yield res.text();
    const host = origin(res.url || embed);
    const pass = (html.match(/\/pass_md5\/[^']*/) || [])[0];
    if (!pass) return [];
    const prefix = yield getText(host + pass, { headers: { Referer: res.url || embed } });
    let token = "";
    const abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    for (let i = 0; i < 10; i++) token += abc[Math.floor(Math.random() * abc.length)];
    const title = (html.match(/<title>([\s\S]*?)<\/title>/) || [])[1];
    return [{ url: `${prefix}${token}?token=${pass.split("/").pop()}&expiry=${Date.now()}`, quality: quality(title), headers: { Referer: host + "/" } }];
  });
}
function aesDecrypt(cipherBytes, key, opts) {
  return CryptoJS.AES.decrypt(CryptoJS.lib.CipherParams.create({ ciphertext: cipherBytes }), key, opts);
}
function vidstack(url) {
  return __async(this, null, function* () {
    const hash = url.split("#").pop().split("/").pop();
    const enc = (yield getText(`${origin(url)}/api/v1/video?id=${hash}`, {
      headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:134.0) Gecko/20100101 Firefox/134.0" }
    })).trim();
    const key = CryptoJS.enc.Utf8.parse("kiemtienmua911ca");
    for (const iv of ["1234567890oiuytr", "0123456789abcdef"]) {
      try {
        const text = aesDecrypt(CryptoJS.enc.Hex.parse(enc), key, { iv: CryptoJS.enc.Utf8.parse(iv), mode: CryptoJS.mode.CBC, padding: CryptoJS.pad.Pkcs7 }).toString(CryptoJS.enc.Latin1);
        const src = (text.match(/"source":"(.*?)"/) || [])[1];
        if (src) return [{ url: src.replace(/\\\//g, "/"), quality: "auto", headers: { Referer: url, Origin: origin(url) } }];
      } catch (e) {
      }
    }
    return [];
  });
}
function supervideo(url) {
  return __async(this, null, function* () {
    const html = yield fetchPage(url);
    return jwplayer(unpack(html) || "", url).map((s) => Object.assign(s, { headers: { Referer: origin(url) + "/" } }));
  });
}
function vidhidepro(url, referer) {
  return __async(this, null, function* () {
    const embed = url.replace(/\/(d|download|file|f)\//, "/v/");
    const html = yield fetchPage(embed, { Referer: referer || embed });
    const script = unpack(html) || scripts(html).find((s) => s.includes("sources:")) || "";
    return jwplayer(script, embed).map((s) => Object.assign(s, { headers: { Referer: origin(embed) + "/", Origin: origin(embed) } }));
  });
}
function streamwish(url, referer) {
  return __async(this, null, function* () {
    const embed = url.replace(/\/[fe]\//, "/");
    const html = yield fetchPage(embed, { Referer: referer || embed });
    const script = unpack(html) || scripts(html).find((s) => s.includes('jwplayer("vplayer").setup(')) || scripts(html).find((s) => s.includes("sources:")) || "";
    return jwplayer(script, embed).map((s) => Object.assign(s, { headers: { Referer: origin(embed) + "/", Origin: origin(embed) } }));
  });
}
function mixdrop(url) {
  return __async(this, null, function* () {
    const html = yield fetchPage(url.replace("/f/", "/e/"));
    const link = ((unpack(html) || html).match(/wurl.*?=.*?"(.*?)";/) || [])[1];
    return link ? [{ url: link.startsWith("//") ? "https:" + link : link, quality: "auto", headers: { Referer: url, "User-Agent": UA } }] : [];
  });
}
function filemoon(url, referer) {
  return __async(this, null, function* () {
    const headers = { Referer: url, "Sec-Fetch-Dest": "iframe", "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Site": "cross-site" };
    let html = yield fetchPage(url, headers);
    const iframe = (html.match(/<iframe[^>]+src="([^"]+)"/) || [])[1];
    if (iframe) html = yield fetchPage(iframe, Object.assign({}, headers, { "Accept-Language": "en-US,en;q=0.5" }));
    return jwplayer(unpack(html) || "", iframe || url).map((s) => Object.assign(s, { headers: { Referer: origin(iframe || url) + "/" } }));
  });
}
function vidoza(url) {
  return __async(this, null, function* () {
    const html = yield fetchPage(url);
    const line = (html.match(/sourcesCode:\s*(\[[^\n]*\])/) || [])[1];
    if (!line) return [];
    return JSON.parse(line.replace(/"?(src|type|label|res)"?\s*:/g, '"$1":')).map((s) => ({ url: s.src, quality: quality(s.res || s.label), headers: { Referer: url } }));
  });
}
function streamtape(url) {
  return __async(this, null, function* () {
    const html = yield fetchPage(url);
    const line = (html.match(/botlink'\)\.innerHTML\s*=\s*([^\n;]+)/) || [])[1];
    if (!line) return [];
    const value = line.split("+").map((part) => {
      let s = (part.match(/'([^']*)'/) || [])[1] || "";
      const re = /\.substring\((\d+)\)/g;
      let m;
      while (m = re.exec(part)) s = s.substring(Number(m[1]));
      return s;
    }).join("");
    return value ? [{ url: `https:${value}&stream=1`, quality: "auto", headers: { Referer: url } }] : [];
  });
}
function lulustream(url, referer) {
  return __async(this, null, function* () {
    const html = yield postForm(`${origin(url)}/dl`, { op: "embed", file_code: url.split("/").pop(), auto: "1", referer: referer || "" });
    const script = scripts(html).find((s) => s.includes("vplayer")) || "";
    return jwplayer(script, url).map((s) => Object.assign(s, { headers: { Referer: origin(url) + "/" } }));
  });
}
function sniff(url, referer) {
  return __async(this, null, function* () {
    const html = yield fetchPage(url, { Referer: referer || url });
    if (html.includes("/pass_md5/")) return dood(url);
    if (html.includes('"/api/stream"') && html.includes("filecode")) {
      const d = yield getJson(origin(url) + "/api/stream", { method: "POST", body: JSON.stringify({ filecode: url.split("?")[0].split("/").filter(Boolean).pop(), device: "web" }), headers: { "Content-Type": "application/json", Referer: url } });
      return d.streaming_url ? [{ url: d.streaming_url, quality: "auto", headers: { Referer: origin(url) + "/" } }] : [];
    }
    const blob = (html.match(/id="token-blob"[^>]*>([^<]*)</) || [])[1];
    if (blob) {
      const d = yield postJson(`${origin(url)}/api/videos/${url.split("?")[0].split("/").pop()}/resolve`, { blob: blob.trim() }, { headers: { Referer: url } });
      return d.signedVideoUrl ? [{ url: d.signedVideoUrl, quality: "auto", headers: { Referer: origin(url) + "/", Origin: origin(url) } }] : [];
    }
    const hex = (html.match(/_0x1 = '([0-9a-f|]+)'/) || [])[1];
    if (hex) {
      const s = hex.split("|").join("").replace(/../g, (b) => String.fromCharCode(parseInt(b, 16)));
      return [{ url: s.split("").reverse().join(""), quality: "auto", headers: { Referer: origin(url) + "/" } }];
    }
    if (html.includes("application/json") && /window\.location\.href|voe/i.test(html)) return voe(url, referer);
    if (/window\.location\.href = 'https?:\/\/[^']+\/e\/\w+'/.test(html)) return voe(url, referer);
    if (html.includes("sourcesCode:")) return vidoza(url);
    if (html.includes("botlink').innerHTML")) return streamtape(url);
    let found = jwplayer(unpack(html) || "", url);
    if (!found.length) found = jwplayer(scripts(html).find((s) => s.includes("sources:")) || "", url);
    return found.map((s) => Object.assign(s, { headers: { Referer: origin(url) + "/", Origin: origin(url), "User-Agent": UA } }));
  });
}

// shared/extractors/index.js
var HOSTS = [
  [voe, ["voe.sx", "goofy-banana.com", "urochsunloath.com", "donaldlineelse.com", "charlestoughrace.com", "tubelessceliolymph.com", "simpulumlamerop.com", "nathanfromsubject.com", "yip.su", "metagnathtuggers.com"]],
  [vidstack, ["moflix.upns.xyz", "moflix.rpmplay.xyz"]],
  [supervideo, ["supervideo", "dropload", "abstream.to", "dr0pstream.com"]],
  [vidhidepro, ["vidhide", "filelions", "ryderjet.com", "moflix-stream.click", "smoothpre.com", "dhtpre.com", "peytonepre.com"]],
  [streamwish, ["streamwish", "luluvdo.com", "streamruby.com", "savefiles.com", "wishembed", "swdyu.com", "strwish"]],
  [lulustream, ["lulustream.com", "luluvdoo.com"]],
  [mixdrop, ["mixdrop", "mixdrp", "mxdrop", "mdy48tn97.com"]],
  [filemoon, ["filemoon"]],
  [vidoza, ["vidoza.net", "videzz.net"]],
  [streamtape, ["streamtape", "watchadsontape.com", "shavetape.cash"]]
];
var mediaFlow = () => typeof process !== "undefined" && process.env && (process.env.MEDIAFLOW_URL || "").replace(/\/+$/, "") || "";
var MEDIAFLOW_TIMEOUT_MS = 6e4;
var DONE_TTL_MS = 30 * 60 * 1e3;
var FAIL_TTL_MS = 2 * 60 * 1e3;
var solved = /* @__PURE__ */ new Map();
function extract(url) {
  return __async(this, null, function* () {
    const password = process.env.MEDIAFLOW_PASSWORD;
    const res = yield fetch(
      `${mediaFlow()}/extractor/video?host=Doodstream&d=${encodeURIComponent(url)}${password ? `&api_password=${encodeURIComponent(password)}` : ""}`,
      { signal: AbortSignal.timeout(MEDIAFLOW_TIMEOUT_MS) }
    );
    if (!res.ok) throw new Error(`MediaFlow HTTP ${res.status}`);
    const data = yield res.json();
    return [{ url: data.destination_url + "#.mp4", quality: "auto", headers: data.request_headers || {} }];
  });
}
function viaMediaFlow(url) {
  return __async(this, null, function* () {
    let entry = solved.get(url);
    if (!entry || Date.now() > entry.until) {
      entry = { until: Date.now() + DONE_TTL_MS };
      entry.streams = extract(url).catch((e) => {
        entry.until = Date.now() + FAIL_TTL_MS;
        console.error(`[mediaflow] ${url}: ${String(e.message).replace(/api_password=[^&\s]+/g, "api_password=***")}`);
        return [];
      });
      if (solved.size >= 500) solved.clear();
      solved.set(url, entry);
    }
    let timer;
    const wait = Number(process.env.MEDIAFLOW_WAIT_MS) || 5e3;
    const streams = yield Promise.race([entry.streams, new Promise((resolve) => {
      timer = setTimeout(resolve, wait, []);
    })]);
    clearTimeout(timer);
    return streams.map((s) => Object.assign({}, s));
  });
}
var DOOD = ["dood", "d000d.com", "vide0.net", "dsvplay.com", "dooodster.com", "doods.pro", "playmogo.com", "d0000d.com", "ds2play.com", "ds2video.com", "doodstream.com", "do7go.com", "myvidplay.com"];
var BLOCKED = ["netu.tv", "hqq.tv", "hqq.to", "waaw.to", "byse", "goodstream.uno", "streamtapeadblock.art", "streamtapeadblockuser.xyz"];
var hostOf = (url) => (url.match(/^https?:\/\/(?:www\.)?([^/:?#]+)/i) || [])[1] || "";
var listed = (host, names) => names.some((n) => host === n || !n.includes(".") && host.includes(n));
function decoderFor(url) {
  const hit = HOSTS.find(([, names]) => listed(hostOf(url), names));
  return hit ? hit[0] : sniff;
}
function resolveEmbed(url, referer) {
  return __async(this, null, function* () {
    if (!url) return [];
    if (url.startsWith("//")) url = "https:" + url;
    const dood2 = listed(hostOf(url), DOOD);
    if (listed(hostOf(url), BLOCKED) || dood2 && !mediaFlow()) return [];
    try {
      const host = url.split("/")[2].replace(/^www\./, "");
      return (yield (dood2 ? viaMediaFlow : decoderFor(url))(url, referer)).filter((s) => s.url).map((s) => Object.assign(s, { host }));
    } catch (e) {
      const c = e && e.cause;
      const detail = c ? c.code || c.message || "" : "";
      console.error(`[extractor] ${url}: ${e.message}${detail && detail !== e.message ? ` (${detail})` : ""}`);
      return [];
    }
  });
}

// src/kinoger/index.js
var BASES = ["https://kinoger.com", "https://kinoger.to"];
var activeBaseIdx = 0;
function resolveFsst(url, base) {
  return __async(this, null, function* () {
    const res = yield request(url, { headers: { Referer: base + "/" } });
    const html = yield res.text();
    const m = html.match(/file\s*:\s*"([^"]*\.mp4[^"]*)"/i);
    if (!m) return [];
    const finalOrigin = (res.url || url).match(/^https?:\/\/[^/]+/);
    const ref = finalOrigin ? finalOrigin[0] + "/" : base + "/";
    const out = [];
    for (const part of m[1].split(",")) {
      const pm = part.trim().match(/^(?:\[(\d{3,4}p)\])?(https?:\/\/.+)$/i);
      if (!pm) continue;
      out.push({
        url: pm[2].trim(),
        quality: pm[1] || "auto",
        headers: { Referer: ref },
        host: "fsst.online"
      });
    }
    out.sort((a, b) => (parseInt(b.quality, 10) || 0) - (parseInt(a.quality, 10) || 0));
    return out;
  });
}
function parseSearchTitle(raw) {
  let t = String(raw || "").trim();
  const isSeries = /staffel|serie/i.test(t);
  const ym = t.match(/\((\d{4})\)/);
  const year = ym ? Number(ym[1]) : null;
  t = t.replace(/\s*Staffel\s*[\d\s\-–,]+/i, " ").replace(/\s*\(\d{4}\)\s*/g, " ").replace(/\s*\bFilm\b\s*$/i, "").replace(/\s+/g, " ").trim();
  return { title: t, year, isSeries };
}
function extractEmbedUrls(html, mediaType, season, episode) {
  const calls = html.match(/\b\w+\.show\(\s*\d+\s*,\s*\[\[[\s\S]*?\]\]\s*(?:,\s*[\d.]+)?\s*\)/g) || [];
  const urls = [];
  const seen = /* @__PURE__ */ new Set();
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
    if (mediaType === "tv") {
      const sIdx = Number(season) - 1;
      const eIdx = Number(episode) - 1;
      if (sIdx >= 0 && sIdx < seasons.length && Array.isArray(seasons[sIdx])) {
        if (eIdx >= 0 && eIdx < seasons[sIdx].length) chosen = [seasons[sIdx][eIdx]];
      }
    } else {
      chosen = Array.isArray(seasons[0]) ? seasons[0] : [];
    }
    for (const raw of chosen) {
      const u = String(raw || "").trim();
      if (/^https?:\/\//i.test(u) && !seen.has(u)) {
        seen.add(u);
        urls.push(u);
      }
    }
  }
  return urls;
}
function resolveOne(url, base) {
  return __async(this, null, function* () {
    try {
      if (/^https?:\/\/(?:www\.)?(?:fsst\.online|incvideo\d*\.online)\//i.test(url)) {
        const out = yield resolveFsst(url, base);
        if (out.length) return out;
      }
      return yield resolveEmbed(url, base + "/");
    } catch (e) {
      console.error(`[KinoGer] ${url}: ${e.message}`);
      return [];
    }
  });
}
function searchWithFallback(story) {
  return __async(this, null, function* () {
    let lastErr = null;
    for (let offset = 0; offset < BASES.length; offset++) {
      const idx = (activeBaseIdx + offset) % BASES.length;
      const base = BASES[idx];
      try {
        const html = yield postForm(base + "/", { do: "search", subaction: "search", story });
        if (html.includes("challenges.cloudflare.com")) {
          lastErr = new Error("Cloudflare challenge on " + base);
          continue;
        }
        activeBaseIdx = idx;
        return { base, html };
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr || new Error("all KinoGer mirrors failed");
  });
}
function getStreams(tmdbId, mediaType, season, episode) {
  return __async(this, null, function* () {
    try {
      if (mediaType === "tv" && (season == null || episode == null)) return [];
      const meta = yield getMeta(tmdbId, mediaType);
      const wantSeries = mediaType === "tv";
      let hit = null;
      let base = BASES[activeBaseIdx];
      for (const q of meta.titles) {
        const res = yield searchWithFallback(q);
        base = res.base;
        const $ = load(res.html);
        const items = all($, 'div.title a[href*="/stream/"]').map((a) => {
          const href = a.attr("href") || "";
          const parsed = parseSearchTitle(a.text());
          return { href, title: parsed.title, year: wantSeries ? null : parsed.year, isSeries: parsed.isSeries };
        }).filter((i) => i.href && i.title && i.isSeries === wantSeries);
        hit = pickBest(items, meta);
        if (hit) break;
      }
      if (!hit) return [];
      const pagePath = hit.href.replace(/^https?:\/\/[^/]+/, "");
      const pageUrl = base + (pagePath.startsWith("/") ? pagePath : "/" + pagePath);
      const pageHtml = yield getText(pageUrl, { headers: { Referer: base + "/" } });
      const embeds = extractEmbedUrls(pageHtml, mediaType, season, episode);
      if (!embeds.length) return [];
      const groups = yield Promise.all(embeds.map((u) => resolveOne(u, base)));
      const streams = [];
      for (const g of groups) {
        for (const s of g) {
          streams.push({
            name: "KinoGer",
            title: `${s.host} \xB7 Deutsch${s.quality && s.quality !== "auto" ? " \xB7 " + s.quality : ""}`,
            url: s.url,
            quality: s.quality || "auto",
            headers: s.headers
          });
        }
      }
      return streams;
    } catch (e) {
      console.error(`[KinoGer] ${e.message}`);
    }
    return [];
  });
}
module.exports = provider(getStreams);
