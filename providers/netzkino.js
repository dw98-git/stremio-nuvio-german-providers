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
  const quality = s.quality && s.quality !== "auto" ? s.quality : /\.m3u8|\/hls|master/i.test(s.url) ? "HLS" : "MP4";
  const host = ((s.title || "").split(" \xB7 ")[0].match(/^[\w-]+\.[a-z]{2,}$/) || [])[0];
  return { lang, stream: Object.assign({}, s, { name: [s.name, lang, host].filter(Boolean).join(" \xB7 "), title, quality }) };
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

// src/netzkino/index.js
var API = "https://api.netzkino.de.simplecache.net/capi-2.0a/search";
var CDN = "https://pmd.netzkino-seite.netzkino.de";
function firstStr(val) {
  if (Array.isArray(val)) return String(val[0] || "").trim();
  return val == null ? "" : String(val).trim();
}
function extractImdb(cf) {
  const raw = firstStr(cf && cf["IMDb-Link"]);
  const m = raw.match(/tt\d{5,}/i);
  return m ? m[0].toLowerCase() : null;
}
function buildStreamUrl(cf) {
  if (!cf || cf.drm === true || firstStr(cf.drm).toLowerCase() === "true") return null;
  const slug = firstStr(cf.Streaming).replace(/^\/+/, "");
  if (!slug || /^drm\//i.test(slug)) return null;
  const encoded = slug.split("/").map((seg) => encodeURIComponent(seg)).join("/");
  return `${CDN}/${encoded.endsWith(".mp4") ? encoded : encoded + ".mp4"}`;
}
function isPlayable(url) {
  return __async(this, null, function* () {
    try {
      const res = yield send(url, {
        method: "GET",
        headers: { "User-Agent": UA, Range: "bytes=0-0" }
      });
      const ok = res.status === 206 || res.ok;
      if (res.body && typeof res.body.cancel === "function") res.body.cancel().catch(() => {
      });
      return ok;
    } catch (e) {
      return false;
    }
  });
}
function getStreams(tmdbId, mediaType) {
  return __async(this, null, function* () {
    if (mediaType !== "movie") return [];
    try {
      const meta = yield getMeta(tmdbId, mediaType);
      const wantImdb = meta.imdbId ? String(meta.imdbId).toLowerCase() : null;
      let hit = null;
      for (const q of meta.titles) {
        if (!q || q.length < 2) continue;
        const data = yield getJson(`${API}?q=${encodeURIComponent(q)}&d=www&l=de-DE`).catch(() => null);
        const posts = data && Array.isArray(data.posts) ? data.posts : [];
        if (!posts.length) continue;
        const valid = posts.map((p) => {
          const cf = p && p.custom_fields;
          const url = buildStreamUrl(cf);
          if (!url) return null;
          const ym = firstStr(cf.Jahr).match(/\b(19|20)\d{2}\b/);
          return {
            title: p.title || "",
            year: ym ? Number(ym[0]) : null,
            imdb: extractImdb(cf),
            url
          };
        }).filter(Boolean);
        if (!valid.length) continue;
        if (wantImdb) {
          const byImdb = valid.find((v) => v.imdb === wantImdb);
          if (byImdb) {
            hit = byImdb;
            break;
          }
        }
        const best = pickBest(valid, meta);
        if (best && (!wantImdb || !best.imdb || best.imdb === wantImdb)) {
          hit = best;
          break;
        }
      }
      if (!hit || !(yield isPlayable(hit.url))) return [];
      return [{
        name: "Netzkino",
        title: "netzkino.de \xB7 Deutsch \xB7 MP4",
        url: hit.url,
        quality: "auto",
        headers: {}
      }];
    } catch (e) {
      console.error(`[Netzkino] ${e.message}`);
    }
    return [];
  });
}
module.exports = provider(getStreams);
