# Changelog

Alle wichtigen Änderungen an diesem Projekt werden in dieser Datei dokumentiert.

---

## [1.5.0] – 2026-12-30

### Neu
- **Optionaler ausgehender SOCKS5-/HTTP-Proxy (#4, danke an @MrNutellaKeks):**
  - Über `EGRESS_PROXY` (oder `ALL_PROXY` / `HTTPS_PROXY` / `HTTP_PROXY`) plus optionalem `NO_PROXY` läuft der gesamte ausgehende Traffic des Servers (Provider-Scraping, TMDB-Lookups, Probing und der eingebaute HLS-/MP4-Proxy) über einen SOCKS5- (`socks5://`, `socks5h://`) oder HTTP(S)-CONNECT-Proxy – ohne VPN-Sidecar.
  - Ohne gesetzte Variable bleibt `fetch` unverändert direkt; ungültige Proxy-URLs brechen den Start sauber ab (kein stiller Direkt-Fallback). Status sichtbar unter `/health` (`egressProxy`).
- **Smartes Proxy-Caching & HLS-Segment-Prefetching (`lib/proxy.js`):**
  - Begrenzter In-Memory-LRU-Cache (`PROXY_CACHE_MB=64`, konfigurierbar) für VOD-HLS-Playlists (`.m3u8`), HLS-Segmente (`.ts`/`.m4s`, bis 8 MB) und kleine MP4-Range-Header/Seeks (bis 2 MB) – spürbar flüssigeres Streaming sowie sofortiges Zurückspulen ohne erneute Hoster-Abfrage.
  - Automatisches Hintergrund-Prefetching der nächsten HLS-Segmente (`PROXY_PREFETCH_SEGMENTS=2`) inkl. In-Flight-Request-Coalescing und 1× Retry bei 5xx/Verbindungsabbruch.
  - Stabile Segment-URLs (10-Minuten-Expiry-Fenster), VOD-`Cache-Control` (`private, max-age=300` statt `no-store`), 60s-DNS-Validierungs-Cache, 2-Min-Redirect-Ziel-Cache und 20s-Stall-Watchdog gegen hängende Hoster-Sockets.
  - Fix in `guessExt()` / `rewritePlaylist()`, sodass HLS-Segmente unter `/hls/.../*.ts` (oder getarnten Segment-URLs) zuverlässig als `.ts` ausgeliefert und gecacht werden. Live-Statistiken unter `/health` (`proxyCache`).
- **Offizielle Ersatzadressen & IP-Fallbacks für AniWorld und Filmo:**
  - **AniWorld (`src/aniworld/index.js`):** Automatischer Fallback `https://aniworld.to` → `https://aniworld.cc` → `http://186.2.175.111`.
  - **Filmo (`src/filmo/index.js`):** Automatischer Direkt-IP-Fallback `https://filmo.to` → `http://45.10.243.23`, fehlertoleranterer Fortsetzungs-Titelabgleich (`II` ↔ `2` usw.), Aufnahme von `filmo.to` in den DoH-Startup-Probe (`lib/dnsFallback.js`) sowie von `filmo` im „Nur Top-Provider“-Preset (`/configure`).

### Performance & Fehlerbehebungen
- **Deutlich schnellere Stream-Suche bei voller Provider-Abdeckung:**
  - **TMDB-Request-Deduplizierung & 10-Min-Cache (`lib/tmdbAuth.js`):** 16 parallele Provider-Aufrufe teilen sich einen einzigen TMDB-Request.
  - **Überlappendes Live-Probing (`lib/probe.js`, `server.js`):** Streams werden bereits im Hintergrund geprobt, sobald einzelne Provider fertig sind, statt erst nach Abschluss aller Provider.
  - **Aktive Provider gezielt scrapen (`server.js`):** In `/configure` abgewählte Provider werden nicht mehr im Hintergrund mitgescrapt (bei allen aktiven Providern werden weiterhin alle abgefragt).
  - **Movie2k Early-Stop & tote Hoster direkt überspringen:** Movie2k stoppt nach 8 gefundenen Streams (max. 28 Embeds); notorisch blockierte/tote Hosts (`myvidplay.com`, `byse`, `goodstream.uno`, `streamtapeadblock.*`) werden sofort übersprungen; Einzelrequest-Timeout auf `6 s` (`OVERALL_TIMEOUT_MS` auf `20 s`) gestrafft.
  - **Tote Streams ausfiltern:** Beim Probing eindeutig als `HTTP 404` / `410` erkannte Stream-URLs werden ausgeblendet.
- **VOE `HTTP 503`-Retry (`shared/extractors/hosters.js`):** Bei kurzzeitiger DDoS-Guard-Drosselung (`HTTP 503`) wartet der VOE-Extractor kurz (`400–900 ms` Jitter) und versucht den Abruf einmal erneut (behebt fehlende Filmo-/VOE-Streams bei parallelen Anfragen).
- **Vidara `HTTP 400`-Fix (`shared/extractors/hosters.js`):** Query-Parameter wie `?nn1` werden vor dem `filecode` entfernt, sodass Vidara-Links (z. B. von Movie2k) wieder zuverlässig funktionieren.

---

## [1.4.0] – 2026-12-29

### Neu
- **Optionales AIOStreams-Format (#2):**
  - Neuer Schalter **„AIOStreams-Format“** inkl. Live-Vorschau auf `/configure` (sowie optionale Umgebungsvariable `AIOSTREAMS_FORMAT=false`).
  - Liefert 2-zeilige `name`-Header, strukturierte `description`-Metadaten (`📄` Release-Dateiname, `🎬` Qualität/Format/Hoster/Modus, `🌐` Sprach-Flags & Untertitel, `📦` Dateigröße & Bitrate mit englischem Dezimalpunkt) und `behaviorHints` (`filename`, `folderName`, `videoSize`, `bingeGroup`, sowie `proxyHeaders` im `direct`-Modus), damit AIOStreams-Parser, Formatter und Filter zuverlässig greifen.
  - Das kompakte Standard-Format für Nuvio / Stremio bleibt unverändert.
- **2 neue Provider (jetzt insgesamt 16):**
  - **`kellerkino`** (`kellerkino.to`) – Filme, Serien & Anime
  - **`netzkino`** (`netzkino.de`) – kostenlose, legale Filme (direkt abspielbar im DACH-Raum ohne Server-Video-Traffic, inkl. `↻ Proxy`-Fallback)
- **Unterstützung für Anime-Kataloge:**
  - Katalog-IDs von **Kitsu**, **MyAnimeList (MAL)** und **AniList** (`kitsu:`, `mal:`, `anilist:`) werden über `api.ani.zip` automatisch auf TMDB-IDs gemappt; Manifest unterstützt nun `types: ['movie', 'series', 'anime']`.
- **Automatischer DoH-Fallback bei ISP-/CUII-DNS-Sperren (`lib/dnsFallback.js`):**
  - Nutzt immer zuerst den eigenen System-/Router-/Pi-hole-DNS und greift ausschließlich pro blockierter Domain (bei `NXDOMAIN`/`ENOTFOUND`, `0.0.0.0`/`127.0.0.1`-Sinkhole, CUII-Umleitung oder Sperrseiten-TLS-Fehler) automatisch auf DNS-over-HTTPS (`1.1.1.1` / `8.8.8.8`) zurück.
  - Deaktivierbar via `AUTO_DOH_FALLBACK=false`; Status sichtbar unter `/health`.
- **Automatische Mirror- & Fallback-Backends:**
  - Fallback-Domains für **Movie2k** (`movie2k.ch` → `kinokiste.club` / `xcine.io` / `movie4k.sx`), **KinoGer** (`kinoger.com` → `kinoger.to`) und **Serienstream** (`serienstream.to` → Direkt-IP) werden nur genutzt, wenn die Hauptdomain nicht erreichbar ist.

### Fehlerbehebungen & Performance
- **Serienstream Episoden-Versatz behoben (#3):**
  - Serien wie *Superstore*, bei denen TMDB ein Special innerhalb einer Staffel mitzählt und `serienstream.to` eine Folge weniger listet, landen nun exakt auf `/staffel-<S>/episode-<E>` statt um `+1` verschoben zu werden.
  - Fehlende Folgen laufen nicht mehr in die nächste Staffel über; fehlgeschlagene Staffel-Abrufe brechen sauber ab, statt falsche Episoden abzuspielen.
  - Das absolute Episoden-Mapping für Anime mit abweichender Staffelaufteilung (z. B. *Re:ZERO*, *Demon Slayer* auf AniWorld) bleibt unverändert funktionsfähig.
- **Deutlich schnellere & stabilere Antworten:**
  - **Movie2k:** Neueste Links zuerst, Query-Duplikate entfernt, auf 40 eindeutige Links begrenzt und auf max. 10 parallele Hoster-Abfragen gedrosselt (verhindert DNS-/Socket-Überlastung und 30s-Timeouts).
  - **Per-Request-Timeout (8 s)** in `shared/http.js`, damit hängende tote Hoster (z. B. `mixdrop.co`) nicht mehr den gesamten Abruf bis zum 30s-Timeout blockieren.
  - **Docker-/Node-Netzwerk-Stabilität:** `dns.setDefaultResultOrder('ipv4first')` gegen kaputtes Docker-IPv6, `UV_THREADPOOL_SIZE=16` für flüssigere parallele DNS-Lookups und detailliertere Log-Ausgaben (`e.cause.code`) bei Netzwerkfehlern.
  - Unlösbare Cloudflare-/CAPTCHA-Mirrors (`ds2video.com`, `netu.tv`, `hqq.tv`, `hqq.to`, `waaw.to`) werden direkt übersprungen.

---

## [1.3.1] – 2026-12-28

### Sicherheit, Stabilität & Infrastruktur
- Vorgefertigtes Multi-Arch-Docker-Image (`linux/amd64`, `linux/arm64`) auf GHCR (`ghcr.io/consti75/stremio-nuvio-german-providers:latest`) via GitHub Actions.
- SSRF-Schutz im Proxy gehärtet: Redirect-Hops werden einzeln geprüft (`fetchWithSafeRedirects`), IPv4/IPv6-Prüfung erweitert.
- Playlist-Größenlimit & Drain-Hang im HLS-Proxy behoben; sauberes Body-Cancelling in `lib/probe.js`; Fetch-Timeout in `lib/ids.js`; `fileNames`-Cache begrenzt.
- `BIND_HOST`-Option in `docker-compose.yml` (Standard `127.0.0.1`), Stremio-/Nuvio-HTTPS-Hinweise und Troubleshooting in der `README.md`.
- Fixes für `filmfrei24` (Referer/TTL) und `megakino` (TLD-Cache-TTL & Retry).

---

## [1.3.0] – 2026-12-27

### Erstveröffentlichung
- Selbst gehosteter Stremio- & Nuvio-Addon-Server mit 14 deutschen Providern (11 portiert + 3 eigene: `moflix`, `kinoger`, `flixitv`).
- Proxy-first Hybrid-System (`lib/proxy.js`) mit HMAC-signierten Proxy-URLs, HLS-Playlist-Rewriting, `Range`-Seeking (`206`) und automatischem `↻ Proxy`-Fallback.
- Automatisches Metadaten-Probing (`lib/probe.js`) für Auflösung, Dateigröße & Bitrate.
- Interaktive `/configure`-Oberfläche mit stateless URL-Konfiguration (`/c/<config>/manifest.json`).
