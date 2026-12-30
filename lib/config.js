'use strict';
// Stateless URL-encoded configuration for the Stremio/Nuvio /configure page.
// Settings live inside /c/<base64url-json>/manifest.json (just like Torrentio/AIOStreams),
// so every device can have its own preferences without a database or .env edits.

function defaultConfig(defaultMode, fallbackProxy, allProviderIds, defaultAiostreams) {
    return {
        mode: defaultMode || 'hybrid',      // 'hybrid' | 'proxy' | 'direct'
        fallback: fallbackProxy !== false,  // boolean: attach ↻ Proxy for direct streams
        sort: 'lang-quality',               // 'lang-quality' | 'quality' | 'provider'
        langs: ['de', 'sub', 'other'],      // allowed language groups
        minRes: 0,                          // 0 | 720 | 1080
        format: 'all',                      // 'all' | 'hls-first' | 'mp4-first' | 'hls' | 'mp4'
        dedupe: true,                       // collapse duplicate provider+size+bitrate entries
        flags: true,                        // show flag in line 1 (single flag, never duplicated)
        aiostreams: !!defaultAiostreams,    // emit AIOStreams-compatible description & behaviorHints
        providers: allProviderIds.slice(),  // enabled provider IDs
    };
}

function sanitizeConfig(raw, defaults, allProviderIds) {
    const cfg = Object.assign({}, defaults);
    if (!raw || typeof raw !== 'object') return cfg;

    if (['hybrid', 'proxy', 'direct'].includes(raw.mode)) cfg.mode = raw.mode;
    if (typeof raw.fallback === 'boolean') cfg.fallback = raw.fallback;
    if (['lang-quality', 'quality', 'provider'].includes(raw.sort)) cfg.sort = raw.sort;
    if (Array.isArray(raw.langs)) {
        const valid = raw.langs.filter(l => ['de', 'sub', 'other'].includes(l));
        if (valid.length) cfg.langs = [...new Set(valid)];
    }
    if ([0, 720, 1080].includes(Number(raw.minRes))) cfg.minRes = Number(raw.minRes);
    if (['all', 'hls-first', 'mp4-first', 'hls', 'mp4'].includes(raw.format)) cfg.format = raw.format;
    if (typeof raw.dedupe === 'boolean') cfg.dedupe = raw.dedupe;
    if (typeof raw.flags === 'boolean') cfg.flags = raw.flags;
    if (typeof raw.aiostreams === 'boolean') cfg.aiostreams = raw.aiostreams;
    if (Array.isArray(raw.providers)) {
        const known = new Set(allProviderIds);
        const valid = raw.providers.filter(p => known.has(p));
        if (valid.length) cfg.providers = [...new Set(valid)];
    }
    if (typeof raw.sslogin === 'string' && /^v1\.[\w-]{20,1500}$/.test(raw.sslogin)) cfg.sslogin = raw.sslogin;
    return cfg;
}

function encodeConfig(cfg) {
    return Buffer.from(JSON.stringify(cfg), 'utf8').toString('base64')
        .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeConfig(raw, defaults, allProviderIds) {
    try {
        const pad = raw.length % 4 === 0 ? '' : '='.repeat(4 - (raw.length % 4));
        const json = Buffer.from(raw.replace(/-/g, '+').replace(/_/g, '/') + pad, 'base64').toString('utf8');
        return sanitizeConfig(JSON.parse(json), defaults, allProviderIds);
    } catch {
        return null;
    }
}

function escapeHtml(s) {
    return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function renderConfigurePage({ baseUrl, tokenPrefix, addonName, version, tmdbOk, loginOk, providers, defaults, initialCfg }) {
    const cfg = initialCfg || defaults;
    const providerLabels = {
        filmfrei24: 'FilmFrei24',
        filmo: 'Filmo',
        serienstream: 'Serienstream (s.to)',
        aniworld: 'Aniworld',
        huhuto: 'Huhu',
        filmpalast: 'FilmPalast',
        megakino: 'Megakino',
        hdfilme: 'HDFilme',
        kinoking: 'KinoKing',
        movie2k: 'Movie2k',
        streamcloud: 'Streamcloud',
        moflix: 'Moflix',
        kinoger: 'KinoGer',
        flixitv: 'FlixiTV',
        kellerkino: 'KellerKino',
        netzkino: 'Netzkino',
        einschalten: 'Einschalten',
    };

    const provCheckboxes = providers.map(p => {
        const checked = cfg.providers.includes(p.id) ? ' checked' : '';
        const label = providerLabels[p.id] || p.id;
        const types = p.types.map(t => t === 'tv' ? 'Serie' : 'Film').join(' / ');
        return `<label class="chip"><input type="checkbox" name="prov" value="${escapeHtml(p.id)}"${checked}><span>${escapeHtml(label)} <small>${types}</small></span></label>`;
    }).join('\n');

    const initJson = JSON.stringify({
        baseUrl,
        tokenPrefix,
        allIds: providers.map(p => p.id),
        defaults,
        cfg,
    }).replace(/</g, '\\u003c');

    return `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(addonName)} – Konfiguration</title>
<style>
  :root {
    --bg: #0f1117; --card: #181b24; --border: #2a2f3e;
    --text: #eef1f7; --muted: #9aa3b2; --accent: #4f8cff;
    --accent-hover: #3b78eb; --ok: #22c55e; --warn: #f59e0b;
  }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; background: var(--bg); color: var(--text); line-height: 1.5; }
  .wrap { max-width: 780px; margin: 0 auto; padding: 24px 16px 60px; }
  h1 { font-size: 1.55rem; margin: 0 0 6px; }
  .sub { color: var(--muted); font-size: 0.92rem; margin-bottom: 20px; }
  .badge { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 0.78rem; font-weight: 600; margin-left: 6px; vertical-align: middle; }
  .badge.ok { background: rgba(34,197,94,.16); color: #4ade80; }
  .badge.warn { background: rgba(245,158,11,.16); color: #fbbf24; }
  .card { background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 18px; margin-bottom: 16px; }
  .card h2 { font-size: 1.02rem; margin: 0 0 12px; color: #dbe4ff; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; }
  label.field { display: flex; flex-direction: column; gap: 6px; font-size: 0.88rem; color: var(--muted); }
  input[type=email], input[type=password], select { background: #10131b; color: var(--text); border: 1px solid var(--border); border-radius: 8px; padding: 9px 10px; font-size: 0.94rem; }
  .checks { display: flex; flex-wrap: wrap; gap: 8px; }
  .chip { display: inline-flex; align-items: center; gap: 7px; background: #10131b; border: 1px solid var(--border); border-radius: 8px; padding: 7px 10px; font-size: 0.88rem; cursor: pointer; user-select: none; }
  .chip:has(input:checked) { border-color: var(--accent); background: rgba(79,140,255,.12); }
  .chip small { color: var(--muted); font-size: 0.75rem; }
  .preview { background: #090b10; border: 1px solid var(--border); border-radius: 10px; padding: 12px 14px; font-size: 0.92rem; }
  .preview .l1 { font-weight: 700; color: #fff; white-space: pre-line; }
  .preview .l2 { color: var(--muted); font-size: 0.85rem; margin-top: 4px; white-space: pre-line; }
  .urlbox { width: 100%; background: #090b10; color: #cbd5e1; border: 1px solid var(--border); border-radius: 8px; padding: 10px 12px; font-family: ui-monospace, monospace; font-size: 0.83rem; word-break: break-all; }
  .btns { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 12px; }
  button, a.btn { border: 0; border-radius: 8px; padding: 10px 16px; font-size: 0.92rem; font-weight: 600; cursor: pointer; text-decoration: none; display: inline-flex; align-items: center; gap: 6px; }
  .primary { background: var(--accent); color: #fff; }
  .primary:hover { background: var(--accent-hover); }
  .secondary { background: #262b38; color: var(--text); }
  .secondary:hover { background: #313748; }
  .quick { font-size: 0.82rem; color: var(--muted); margin-top: 10px; }
  .quick a { color: #93b4ff; }
</style>
</head>
<body>
<div class="wrap">
  <h1>${escapeHtml(addonName)} <span class="badge ok">v${escapeHtml(version)}</span> <span class="badge ${tmdbOk ? 'ok' : 'warn'}">TMDB ${tmdbOk ? 'OK' : 'FEHLT'}</span></h1>
  <div class="sub">Einstellungen werden direkt in deine persönliche Addon-URL kodiert – kein Konto, keine Datenbank nötig. Jedes Gerät kann eigene Optionen nutzen.</div>

  <div class="card">
    <h2>Auslieferung &amp; Sortierung</h2>
    <div class="grid">
      <label class="field">Auslieferungs-Modus
        <select id="mode">
          <option value="hybrid">Hybrid (Proxy-first, nur sichere CDNs direkt)</option>
          <option value="proxy">Nur Proxy (100 % Gerätekompatibilität)</option>
          <option value="direct">Nur Direkt (0 Server-Video-Traffic)</option>
        </select>
      </label>
      <label class="field">Sortierung
        <select id="sort">
          <option value="lang-quality">Sprache → höchste Qualität zuerst (empfohlen)</option>
          <option value="quality">Höchste Qualität ganz oben (alle Sprachen)</option>
          <option value="provider">Provider-Reihenfolge</option>
        </select>
      </label>
      <label class="field">Mindest-Auflösung
        <select id="minRes">
          <option value="0">Alle Auflösungen</option>
          <option value="720">Ab 720p (HD)</option>
          <option value="1080">Nur 1080p / 4K (Full HD)</option>
        </select>
      </label>
      <label class="field">Format (HLS / MP4)
        <select id="format">
          <option value="all">Alle (HLS &amp; MP4)</option>
          <option value="hls-first">HLS zuerst</option>
          <option value="mp4-first">MP4 zuerst</option>
          <option value="hls">Nur HLS (.m3u8)</option>
          <option value="mp4">Nur MP4</option>
        </select>
      </label>
    </div>
    <div class="checks" style="margin-top:12px;">
      <label class="chip"><input type="checkbox" id="fallback"><span>↻ Proxy-Fallback bei Direkt-Streams</span></label>
      <label class="chip"><input type="checkbox" id="dedupe"><span>Duplikate ausblenden (z.&nbsp;B. identische Movie2k-Mirrors)</span></label>
      <label class="chip"><input type="checkbox" id="flags"><span>Flaggen anzeigen (1× in Zeile 1)</span></label>
      <label class="chip"><input type="checkbox" id="aiostreams"><span>AIOStreams-Format <small>(strukturierte Metadaten &amp; behaviorHints)</small></span></label>
    </div>
  </div>

  <div class="card">
    <h2>Sprachen &amp; Untertitel</h2>
    <div class="checks">
      <label class="chip"><input type="checkbox" name="lang" value="de"><span>🇩🇪 Deutsch (Dub)</span></label>
      <label class="chip"><input type="checkbox" name="lang" value="sub"><span>🌐→🇩🇪 Deutsche Untertitel (dt. UT / OmU)</span></label>
      <label class="chip"><input type="checkbox" name="lang" value="other"><span>🇬🇧 / 🇫🇷 Andere Sprachen / OV</span></label>
    </div>
  </div>

  <div class="card">
    <h2>Aktive Provider (${providers.length})</h2>
    <div class="checks" id="provList">
      ${provCheckboxes}
    </div>
    <div class="btns" style="margin-top:10px;">
      <button type="button" class="secondary" id="selAll">Alle wählen</button>
      <button type="button" class="secondary" id="selNone">Nur Top-Provider</button>
    </div>
  </div>

  <div class="card">
    <h2>Serienstream-Konto (optional)</h2>
    ${loginOk ? `<div class="grid">
      <label class="field">E-Mail<input type="email" id="ssEmail" autocomplete="username"></label>
      <label class="field">Passwort<input type="password" id="ssPass" autocomplete="current-password"></label>
    </div>
    <div class="btns">
      <button type="button" class="secondary" id="ssSave">Anmelden &amp; speichern</button>
      <button type="button" class="secondary" id="ssClear">Konto entfernen</button>
    </div>
    <div class="quick" id="ssStatus"></div>
    <div class="quick">Die Zugangsdaten landen verschlüsselt in deiner Installations-URL (danach neu installieren). Wer diese URL kennt, nutzt dein Konto mit, kann das Passwort aber nicht auslesen. Nur über HTTPS oder im eigenen LAN eingeben.</div>` : `<div class="quick">Dafür muss <code>PROXY_SECRET</code> in der <code>.env</code> gesetzt sein (<code>openssl rand -hex 32</code>), dann den Container neu starten.</div>`}
  </div>

  <div class="card">
    <h2 id="prevTitle">Vorschau in Nuvio / Stremio</h2>
    <div class="preview">
      <div class="l1" id="prev1">🇩🇪 Moflix · 1080p · HLS · Proxy</div>
      <div class="l2" id="prev2">Streamruby · Deutsch · ≈ 4,40 GB · ≈ 6,4 Mbit/s</div>
    </div>
  </div>

  <div class="card">
    <h2>Deine Installations-URL</h2>
    <div class="urlbox" id="outUrl"></div>
    <div class="btns">
      <button type="button" class="primary" id="copyBtn">URL kopieren</button>
      <a class="btn secondary" id="stremioBtn" href="#">In Stremio installieren</a>
    </div>
    <div class="quick">
      Standard-URL (unverändert nutzbar): <a href="${escapeHtml(baseUrl + tokenPrefix)}/manifest.json">${escapeHtml(baseUrl + tokenPrefix)}/manifest.json</a>
      &nbsp;·&nbsp; <a href="${escapeHtml(baseUrl)}/health">/health</a>
    </div>
  </div>
</div>

<script>
const INIT = ${initJson};
const $ = id => document.getElementById(id);

let ssToken = INIT.cfg.sslogin || '';

function applyInitial(c) {
  $('mode').value = c.mode;
  $('sort').value = c.sort;
  $('minRes').value = String(c.minRes);
  $('format').value = c.format;
  $('fallback').checked = !!c.fallback;
  $('dedupe').checked = !!c.dedupe;
  $('flags').checked = !!c.flags;
  $('aiostreams').checked = !!c.aiostreams;
  document.querySelectorAll('input[name="lang"]').forEach(el => { el.checked = c.langs.includes(el.value); });
  document.querySelectorAll('input[name="prov"]').forEach(el => { el.checked = c.providers.includes(el.value); });
}

function readCfg() {
  const langs = [...document.querySelectorAll('input[name="lang"]:checked')].map(el => el.value);
  const providers = [...document.querySelectorAll('input[name="prov"]:checked')].map(el => el.value);
  const out = {
    mode: $('mode').value,
    fallback: $('fallback').checked,
    sort: $('sort').value,
    langs: langs.length ? langs : ['de'],
    minRes: Number($('minRes').value),
    format: $('format').value,
    dedupe: $('dedupe').checked,
    flags: $('flags').checked,
    aiostreams: $('aiostreams').checked,
    providers: providers.length ? providers : INIT.allIds,
  };
  if (ssToken) out.sslogin = ssToken;
  return out;
}

function b64u(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
}

function update() {
  const c = readCfg();
  const isDefault = JSON.stringify(c) === JSON.stringify(INIT.defaults);
  const prefix = INIT.baseUrl + INIT.tokenPrefix;
  const manifestUrl = isDefault
    ? prefix + '/manifest.json'
    : prefix + '/c/' + b64u(JSON.stringify(c)) + '/manifest.json';
  $('outUrl').textContent = manifestUrl;
  $('stremioBtn').href = manifestUrl.replace(/^https?:/, 'stremio:');
  if (c.aiostreams) {
    $('prevTitle').textContent = 'Vorschau im AIOStreams-Format (für AIOStreams-Parser & Formatter)';
    const dTag = c.mode === 'direct' ? 'Direct' : 'Proxy';
    $('prev1').textContent = 'Moflix\\n1080p';
    $('prev2').textContent = [
      '📄 The.Dark.Knight.2008.German.1080p.WEBRip.HLS-Moflix.m3u8',
      '🎬 WEBRip · HLS · Streamruby · ' + dTag,
      '🌐 DE 🇩🇪',
      '📦 4.40 GB · 6.4 Mbit/s',
    ].join('\\n');
  } else {
    $('prevTitle').textContent = 'Vorschau in Nuvio / Stremio';
    const tag = c.mode === 'direct' ? '' : ' · Proxy';
    $('prev1').textContent = (c.flags ? '🇩🇪 ' : '') + 'Moflix · 1080p · HLS' + tag;
    $('prev2').textContent = 'Streamruby · Deutsch · ≈ 4,40 GB · ≈ 6,4 Mbit/s';
  }
}

document.querySelectorAll('select, input').forEach(el => el.addEventListener('change', update));
$('selAll').addEventListener('click', () => {
  document.querySelectorAll('input[name="prov"]').forEach(el => el.checked = true);
  update();
});
$('selNone').addEventListener('click', () => {
  const top = new Set(['serienstream','aniworld','filmo','huhuto','filmpalast','megakino','streamcloud','moflix','kinoger','flixitv','kellerkino','einschalten']);
  document.querySelectorAll('input[name="prov"]').forEach(el => el.checked = top.has(el.value));
  update();
});
$('copyBtn').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('outUrl').textContent);
    $('copyBtn').textContent = 'Kopiert!';
    setTimeout(() => $('copyBtn').textContent = 'URL kopieren', 1500);
  } catch {
    prompt('URL kopieren:', $('outUrl').textContent);
  }
});

function ssStatus(text) { if ($('ssStatus')) $('ssStatus').textContent = text; }
if ($('ssSave')) {
  $('ssSave').addEventListener('click', async () => {
    const email = $('ssEmail').value.trim(), password = $('ssPass').value;
    if (!email || !password) return ssStatus('Bitte E-Mail und Passwort eingeben.');
    $('ssSave').disabled = true;
    ssStatus('Anmeldung wird geprüft …');
    try {
      // relativ zur aufgerufenen Seite, damit es auch mit Token-Präfix und Reverse-Proxy-Unterpfad passt
      const root = location.pathname.replace(/(\\/c\\/[^/]+)?\\/(configure|index\\.html)?$/, '');
      const res = await fetch(root + '/api/serienstream/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
      ssToken = data.token;
      $('ssPass').value = '';
      update();
      ssStatus('Angemeldet. Installiere die neue URL unten.');
    } catch (e) {
      ssStatus(e.message);
    }
    $('ssSave').disabled = false;
  });
  $('ssClear').addEventListener('click', () => {
    ssToken = '';
    update();
    ssStatus('Konto aus der URL entfernt.');
  });
  if (ssToken) ssStatus('Ein Konto ist in dieser Konfiguration hinterlegt.');
}

applyInitial(INIT.cfg);
update();
</script>
</body>
</html>`;
}

module.exports = {
    defaultConfig,
    sanitizeConfig,
    encodeConfig,
    decodeConfig,
    renderConfigurePage,
};
