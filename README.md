# German Providers – Stremio & Nuvio Addon (Self-Hosted)

Selbst gehosteter **Stremio- & Nuvio-HTTP-Addon-Server** für deutsche Filme, Serien und Anime.
Das komplette Scraping-JavaScript und der optionale Stream-Proxy laufen auf **deinem eigenen Server** (Docker) – dadurch funktioniert das Addon auf **jedem** Nuvio- und Stremio-Gerät (Android, iOS, Smart-TV, Desktop, Web), auch ohne lokale Plugin-Unterstützung.

> **Wichtig:** Dieses Projekt stellt **keinen öffentlichen Server** bereit. Jeder hostet seine eigene Instanz selbst mit einem eigenen kostenlosen TMDB-API-Key.
>
> **Was ist neu?** Alle Änderungen und neuen Versionen findest du im [Changelog](CHANGELOG.md) sowie unter [GitHub Releases](https://github.com/consti75/stremio-nuvio-german-providers/releases).

---

## Features

- **17 deutsche Provider** für Filme, Serien & Anime (parallel abgefragt, gecacht; unterstützt IMDb-, TMDB- sowie Anime-Katalog-IDs von **Kitsu, MAL & AniList**; automatische Mirror-Fallbacks bei Ausfall)
- **Interaktive Konfigurationsseite (`/configure`):**
  - Einstellungen werden stateless direkt in die Addon-URL kodiert (`/c/<config>/manifest.json`) – jedes Gerät kann eigene Optionen haben, ohne Datenbank
  - **Sortierung:** Sprache → höchste Qualität zuerst (Standard), höchste Qualität ganz oben oder Provider-Reihenfolge
  - **Filter:** Mindest-Auflösung (`720p` / `1080p+`), Format (`HLS` / `MP4`), Sprachen & Untertitel (`DE Dub`, `dt. UT / OmU`, `Andere`), einzelne Provider an-/abwählbar
  - **Duplikat-Filter:** Blendet identische Mirrors (z. B. mehrfach gelistete identische Uploads) aus
  - **Optionales AIOStreams-Format:** Aktiviert strukturierte `description`-Metadaten und `behaviorHints` (`filename`, `folderName`, `videoSize`, `bingeGroup`), damit AIOStreams Titel, Jahr, S/E, Auflösung, Qualität, Sprache und Dateigröße zuverlässig parsen und filtern kann
- **Flaggen, Auflösung, Dateigröße & Bitrate** direkt in Nuvio / Stremio sichtbar:
  - Flagge 1× in Zeile 1 (z. B. `🇩🇪`, `🇯🇵→🇩🇪`, `🌐→🇩🇪`, `🇬🇧`, `🇫🇷`)
  - Automatisches, gecachtes **Metadaten-Probing** (`lib/probe.js`):
    - Auflösung aus HLS-Master-Playlists (Cinemascope-aware, z. B. `1920x800` → `1080p`)
    - Dateigröße exakt für MP4 (`HEAD` / `Range: bytes=0-0`), geschätzt (`≈`) für HLS über `Bitrate × TMDB-Laufzeit`
    - Bitrate aus HLS `AVERAGE-BANDWIDTH`/`BANDWIDTH` bzw. MP4 `Dateigröße ÷ Laufzeit`
- **Proxy-first Hybrid-System (`lib/proxy.js`):**
  - Viele Hoster (z. B. VOE, Mixdrop, Firestream, Uqload) binden Tokens an IP/ASN oder verlangen `Referer`/`Origin`-Header – Clients, die `behaviorHints.proxyHeaders` nicht weiterreichen, hängen sonst bei „Starting Stream“ fest.
  - Im Standardmodus `hybrid` laufen deshalb **alle** IP-/Header-gebundenen und unbekannten Hoster automatisch über den eingebauten **HLS-/MP4-Proxy** (inkl. Playlist-Rewriting und `Range`-Seeking `206 Partial Content`).
  - Nur sicher kreuz-IP-geprüfte, headerfreie CDNs (`hubu.cloud`, `zfs-bucket.online`, `97bf1.com`, `streamtape.*`/`tapecontent.net`, `netzkino.de`) werden **direkt** ausgeliefert (0 Server-Video-Traffic) – inklusive automatischem `↻ Proxy`-Fallback.
  - **Kein offener Proxy:** Alle Proxy-URLs sind über registrierte Tokens (`/p/...`) oder HMAC-SHA256-Signaturen (`/ps/...`) gesichert und durch einen SSRF-Schutz gegen private/lokale IPs abgeschirmt.

---

## Serienstream-Konto (optional)

Auf `/configure` kannst du E-Mail und Passwort deines Serienstream-Kontos hinterlegen. Der Server prüft die Anmeldung und legt die Daten **AES-256-GCM-verschlüsselt** in deine Addon-URL.

- Voraussetzung: festes `PROXY_SECRET` in der `.env`. Änderst du es, musst du dich neu anmelden.
- Danach die neue URL in Stremio / Nuvio installieren.
- Wer die URL kennt, nutzt dein Konto mit, kann das Passwort aber nicht auslesen.
- Schlägt die Anmeldung beim Abruf fehl, sucht das Addon anonym weiter.

## DoodStream über MediaFlow Proxy (optional)

DoodStream sperrt normale Abrufe per Cloudflare. In die `.env`:

```env
COMPOSE_PROFILES=mediaflow
MEDIAFLOW_URL=http://mediaflow:8888
MEDIAFLOW_PASSWORD=ein_eigenes_passwort
```

Dann `docker compose up -d --build`. DoodStream kann trotzdem ein Captcha erzwingen, besonders bei Server-IPs.
Nur im Modus `hybrid` oder `proxy`, weil der Video-Link an die IP des Servers gebunden ist.

---

## Automatischer Upstream-Sync (Fork)

`.github/workflows/sync-upstream.yml` merged täglich `consti75/stremio-nuvio-german-providers` nach `main`. In Forks musst du Workflows einmalig unter **Actions** aktivieren. Bei einem Konflikt schlägt der Lauf fehl und `main` bleibt unverändert. GitHub pausiert geplante Workflows nach 60 Tagen ohne Repo-Aktivität.

In diesem Fork baut `docker-compose.yml` das Image **lokal**; die GHCR-Anleitung weiter unten liefert nur das Original ohne die Fork-Erweiterungen. Merge-PRs aus upstream immer mit "Create a merge commit" mergen, nicht squashen. Dein Server aktualisiert sich dadurch nicht selbst, dafür weiterhin `git pull && docker compose up -d --build`.

---

## Schnellstart (Self-Hosting mit Docker)

### Voraussetzungen
- **Docker** + Docker Compose v2
- Ein **kostenloser TMDB-API-Key** (`v3` 32-Hex-Key oder `v4` Read-Access-Token): <https://www.themoviedb.org/settings/api>

### Option A: Fertiges Docker-Image aus GHCR (empfohlen, ohne `git clone`)

Das vorgefertigte Multi-Arch-Image (`linux/amd64`, `linux/arm64`) steht unter `ghcr.io/consti75/stremio-nuvio-german-providers:latest` bereit und lässt sich direkt in bestehende Docker-Compose-Stacks oder Portainer einbinden:

```yaml
services:
  addon:
    image: ghcr.io/consti75/stremio-nuvio-german-providers:latest
    container_name: stremio-nuvio-german-providers
    ports:
      - "127.0.0.1:7000:7000" # Für direkten LAN-Zugriff ohne Reverse-Proxy: "7000:7000"
    environment:
      TMDB_API_KEY: dein_eigener_tmdb_api_key
      PROXY_SECRET: ein_langer_zufaelliger_hex_string # z. B. mit `openssl rand -hex 32` erzeugen
      # PUBLIC_URL: https://addon.example.com
    restart: unless-stopped
```

Starten & prüfen:
```bash
docker compose up -d
curl http://localhost:7000/health
```

### Option B: Repository klonen & mit `.env` starten (oder lokal bauen)
```bash
git clone https://github.com/consti75/stremio-nuvio-german-providers.git
cd stremio-nuvio-german-providers
cp .env.example .env
```

Öffne `.env` und trage mindestens deinen **eigenen** `TMDB_API_KEY` ein (empfohlen außerdem ein festes `PROXY_SECRET`, erzeugbar mit `openssl rand -hex 32`):
```env
TMDB_API_KEY=dein_eigener_tmdb_api_key
PORT=7000
PROXY_SECRET=ein_langer_zufaelliger_hex_string
```

Starten (zieht standardmäßig das fertige GHCR-Image; für einen lokalen Build `build: .` in `docker-compose.yml` einkommentieren und `--build` anhängen):
```bash
docker compose up -d
```

Prüfen, ob alles läuft:
```bash
curl http://localhost:7000/health
```

> **Hinweis zu deutschen ISP-DNS-Sperren (CUII):**
> Viele deutsche Provider (Telekom, Vodafone, O2, 1&1) sperren Seiten wie **Serienstream (`s.to`), Aniworld, Megakino, KinoGer** oder **FilmPalast** per DNS.
> Der Server nutzt deshalb **zuerst immer deinen eigenen System-/Router-/Pi-hole-DNS** und prüft automatisch, ob die Seiten erreichbar sind. Nur wenn eine Domain per DNS blockiert oder umgeleitet wird, schaltet der eingebaute **DoH-Fallback (`lib/dnsFallback.js`, Cloudflare `1.1.1.1` / Google `8.8.8.8` über HTTPS)** für genau diese Domain automatisch ein – ohne deine DNS-Einstellungen zu überschreiben *(deaktivierbar über `AUTO_DOH_FALLBACK=false`)*.

### Einrichten & in Nuvio / Stremio hinzufügen
> **Hinweis zum Port-Binding:** Standardmäßig bindet `docker-compose.yml` den Port sicherheitshalber nur an `127.0.0.1` (ideal hinter einem Reverse-Proxy wie Caddy/nginx).
> Wenn du **ohne Reverse-Proxy** direkt über das lokale Netzwerk (LAN) zugreifen möchtest, trage einfach `BIND_HOST=0.0.0.0` in deiner `.env` ein und starte mit `docker compose up -d` neu – so musst du `docker-compose.yml` nicht ändern und spätere `git pull`-Updates bleiben konfliktfrei.

1. Öffne die **Konfigurationsseite** im Browser:
   - Lokal: `http://localhost:7000/configure`
   - Im LAN *(mit `BIND_HOST=0.0.0.0`)*: `http://<deine-server-ip>:7000/configure`
   - Hinter Reverse-Proxy: `https://addon.example.com/configure`
2. Wähle Modus, Sortierung, Sprachen, Mindest-Auflösung und aktive Provider und kopiere deine erzeugte `.../manifest.json`-URL:
   - **In Stremio:** Klicke auf **„In Stremio installieren“** oder füge die kopierte URL in Stremio unter **Addons → Addon hinzufügen** ein.
   - **In Nuvio:** Füge die kopierte URL in Nuvio unter **Addons → Addon hinzufügen** ein.
   - **Später anpassen:** Um eine bestehende Konfigurations-URL (`/c/<config>/manifest.json`) wieder vorausgefüllt zu bearbeiten, ersetze im Browser einfach `manifest.json` durch `configure`.

> **Wichtiger HTTPS-Hinweis für Stremio:** Stremio verlangt für externe Addons (insbesondere auf Handy, Smart-TV, Web und Desktop bei Remote-Servern) in der Regel **HTTPS** – nur `http://localhost` auf demselben Gerät funktioniert ohne HTTPS. Nutze für den Zugriff von anderen Geräten deshalb am besten einen Reverse-Proxy mit automatischem HTTPS (siehe unten). Nuvio akzeptiert hingegen auch HTTP-URLs im lokalen Netzwerk.

- **Standard- & Modus-Shortcut-URLs (ohne `/configure`):**
  - `.../manifest.json` (Standard-Konfiguration aus `.env`)
  - `.../hybrid/manifest.json` (Proxy-first Hybrid + Fallback)
  - `.../proxy/manifest.json` (immer über Server-Proxy)
  - `.../direct/manifest.json` (nur Direkt-URLs, 0 Server-Video-Traffic)

### Optional: Mit Reverse-Proxy (Beispiel Caddy)
```caddyfile
addon.example.com {
    reverse_proxy 127.0.0.1:7000
}
```
Setze in diesem Fall in `.env` am besten `PUBLIC_URL=https://addon.example.com`. Wenn du die Addon-URL zusätzlich privat halten willst, setze `PROXY_AUTH_TOKEN=...` – dann sind `/configure`, `/manifest.json` und `/stream/...` nur unter `/t/<TOKEN>/...` erreichbar.

> **Hinweis zu VPS vs. Heimserver:** Rechenzentrums-IPs werden von manchen Streaming-Seiten stärker gedrosselt oder blockiert als normale Haushaltsanschlüsse (z. B. Aniworld). Ein Homeserver/Raspberry Pi/NAS zu Hause funktioniert oft am zuverlässigsten.

---

## Updaten

**Mit vorgefertigtem GHCR-Image (Standard / Portainer):**
```bash
docker compose pull
docker compose up -d
```

**Bei lokalem Build (via `git clone`):**
```bash
git pull
docker compose up -d --build
```

- **Deine `.env` bleibt erhalten** (sie wird von Git ignoriert) – `TMDB_API_KEY`, `PROXY_SECRET`, `BIND_HOST` und weitere Einstellungen musst du nicht neu eintragen.
- **In Stremio / Nuvio** funktioniert dein bestehender Addon-Link in der Regel direkt weiter. Nur wenn neue Provider oder Optionen hinzugekommen sind, die du ändern möchtest, öffne kurz `/configure` (bzw. `/c/<deine-config>/configure`) und erzeuge einen neuen Link.
- **Logs prüfen / Stoppen:** `docker compose logs -f` (Live-Logs) bzw. `docker compose down` (Container stoppen).

---

## Enthaltene Provider (17)

| # | ID | Seite / Backend | Inhalt |
|---|---|---|---|
| 1 | `filmfrei24` | FilmFrei24 (`filmfrei24.com`) | Filme & Serien |
| 2 | `filmo` | Filmo (`filmo.to`) | Filme |
| 3 | `serienstream` | Serienstream (`serienstream.to` / `s.to`) | Serien |
| 4 | `aniworld` | Aniworld (`aniworld.to`) | Anime-Serien & Filme |
| 5 | `huhuto` | Huhu (`huhu.to`) | Filme & Serien |
| 6 | `filmpalast` | FilmPalast (`filmpalast.to`) | Filme & Serien |
| 7 | `megakino` | Megakino (`megakino4.to` → aktuelle TLD) | Filme & Serien |
| 8 | `hdfilme` | HDFilme (`hdfilme.cafe` → `devideosrc.co`) | Filme |
| 9 | `kinoking` | KinoKing (`kinoking.cc`) | Serien |
| 10 | `movie2k` | Movie2k (`movie2k.ch`) | Filme & Serien |
| 11 | `streamcloud` | Streamcloud (`streamcloud.date` → `devideosrc.co`) | Filme & Serien |
| 12 | `moflix` | Moflix (`moflix-stream.xyz`) | Filme & Serien |
| 13 | `kinoger` | KinoGer (`kinoger.com`) | Filme & Serien |
| 14 | `flixitv` | FlixiTV (`flixitv-stream.eu`) | Filme & Serien |
| 15 | `kellerkino` | KellerKino (`kellerkino.to`) | Filme, Serien & Anime |
| 16 | `netzkino` | Netzkino (`netzkino.de`) | Filme (legal, kostenlos) |
| 17 | `einschalten` | Einschalten (`einschalten.in`) | Filme (braucht MediaFlow) |

---

## Umgebungsvariablen (`.env`)

| Variable | Standard | Bedeutung |
|---|---|---|
| `TMDB_API_KEY` | *(Pflicht)* | Dein TMDB-API-Key (v3 oder v4 JWT). |
| `PORT` | `7000` | Host-Port (Container läuft intern auf `7000`). |
| `BIND_HOST` | `127.0.0.1` | Host-Bind-Adresse (`127.0.0.1` für Reverse-Proxy, `0.0.0.0` für direkten LAN-Zugriff). |
| `PUBLIC_URL` | *(auto)* | Öffentliche Basis-URL für Proxy-/HLS-Links. |
| `PROXY_MODE` | `hybrid` | `hybrid`, `proxy` oder `direct`. |
| `FALLBACK_PROXY` | `true` | Hängt bei Direkt-Streams einen `↻ Proxy`-Fallback an. |
| `PROXY_SECRET` | *(zufällig)* | Persistentes HMAC-Secret für signierte Proxy-URLs. |
| `PROXY_TTL_SECONDS` | `21600` | Gültigkeit von Proxy-Tokens (Sekunden). |
| `PROXY_CACHE_MB` | `64` | RAM-LRU-Cache für VOD-HLS-Playlists, Segmente & kleine MP4-Ranges (MB, `0` = aus). |
| `PROXY_PREFETCH_SEGMENTS` | `2` | Anzahl der nächsten HLS-Segmente, die im Hintergrund vorgeladen werden (`0` = aus). |
| `PROXY_AUTH_TOKEN` | *(leer)* | Schützt `/configure`, `/manifest.json`, `/stream/...` hinter `/t/<TOKEN>/`. |
| `CACHE_TTL_SECONDS` | `180` | Cache-Dauer für rohe Scrape-Ergebnisse (`0` = aus). |
| `PROBE_METADATA` | `true` | Ermittelt Auflösung, Dateigröße & Bitrate automatisch. |
| `PROBE_CACHE_TTL_SECONDS` | `1800` | Cache-Dauer für Probe-Ergebnisse. |
| `PROBE_PER_URL_TIMEOUT_MS` | `2500` | Timeout pro geprobter Stream-URL (ms). |
| `PROBE_OVERALL_TIMEOUT_MS` | `4500` | Gesamttimeout für das parallele Metadaten-Probing (ms). |
| `PROVIDERS` | *(alle)* | Optionale Kommaliste aktiver Provider-IDs. |
| `FORCE_PROXY_HOSTS` | *(leer)* | Kommaliste von Hosts, die immer über den Proxy laufen sollen. |
| `FORCE_DIRECT_HOSTS` | *(leer)* | Kommaliste von Hosts, die immer direkt ausgeliefert werden sollen. |
| `OVERALL_TIMEOUT_MS` | `20000` | Maximale Wartezeit auf alle Provider (ms). |
| `ID_CACHE_TTL_DAYS` | `90` | Cache-Dauer für IMDb→TMDB-Zuordnungen. |
| `ADDON_NAME` | `German Providers (Self-Hosted)` | Anzeigename des Addons in Stremio / Nuvio. |
| `ADDON_ID` | `com.germanproviders.selfhosted` | Interne Addon-ID im Manifest. |
| `AUTO_DOH_FALLBACK` | `true` | Automatischer DoH-Fallback (`1.1.1.1`/`8.8.8.8`) nur für per ISP-DNS blockierte Domains. |
| `AIOSTREAMS_FORMAT` | `false` | Standardmäßig AIOStreams-kompatibles Format (`description` + `behaviorHints`) ausgeben; auch pro URL auf `/configure` umschaltbar. |
| `EGRESS_PROXY` | *(leer)* | Optionaler ausgehender Proxy für **alle** Server-Anfragen (Scraping + HLS/MP4-Proxy): `socks5://user:pass@host:1080`, `http://…` oder `https://…`. Alternativ `ALL_PROXY`/`HTTPS_PROXY`/`HTTP_PROXY`. |
| `NO_PROXY` | *(leer)* | Kommaliste von Host-Suffixen, die den Proxy umgehen (z. B. `localhost,127.0.0.1,.lan`). |

---

## Ausgehender Proxy (SOCKS5 / HTTP)

Wenn deine IP bei den Streaming-Seiten gedrosselt/blockiert wird oder du sie nicht preisgeben willst, kannst du den kompletten ausgehenden Traffic des Servers (Provider-Scraping **und** den eingebauten HLS-/MP4-Proxy) über einen Proxy schicken — z. B. den SOCKS5-Endpunkt deines VPN-Anbieters. Kein VPN-Sidecar nötig:

```env
# SOCKS5 (mit oder ohne Login) oder HTTP-CONNECT-Proxy
EGRESS_PROXY=socks5://user:pass@proxy.example.com:1080
# Optional: diese Hosts laufen direkt, ohne Proxy
NO_PROXY=localhost,127.0.0.1
```

- Unterstützt `socks5://` (inkl. `socks5h://`), `http://` und `https://` (CONNECT). Zugangsdaten stehen in der URL.
- Wird `EGRESS_PROXY` nicht gesetzt, gelten wie gewohnt `ALL_PROXY` / `HTTPS_PROXY` / `HTTP_PROXY`.
- Ohne gesetzte Variable bleibt `fetch` unverändert direkt.
- Der Status erscheint in `/health` unter `egressProxy`; eine ungültige Proxy-URL bricht den Start mit klarer Meldung ab, statt still direkt zu verbinden.
- Hinweis: Der Proxy betrifft nur die ausgehenden Anfragen des Servers. Dein Zugriff auf `/manifest.json`, `/configure` usw. bleibt wie bisher über deine Domain/Traefik.

---

## Häufige Probleme (Troubleshooting)

- **Es werden gar keine Streams gefunden:** Prüfe `/health` – dort muss `"tmdbKey": "configured"` stehen. Falls `"missing"`, fehlt `TMDB_API_KEY` in `.env` (danach `docker compose up -d` ausführen). Details zeigen die Live-Logs per `docker compose logs -f`.
- **Stremio lehnt die Addon-URL ab oder lädt nicht auf Handy / Smart-TV:** Stremio verlangt für Remote-URLs in der Regel **HTTPS**. Richte einen Reverse-Proxy (z. B. Caddy) mit HTTPS ein und setze `PUBLIC_URL=https://deine-domain.tld` in `.env`.
- **Kein Zugriff über die LAN-IP (`Connection refused`):** Standardmäßig bindet Docker nur an `127.0.0.1`. Setze `BIND_HOST=0.0.0.0` in `.env` und starte mit `docker compose up -d` neu (Firewall-Port `7000` im LAN freigeben).
- **Proxy-Streams brechen nach einem Container-Neustart ab:** Trage ein festes `PROXY_SECRET` (`openssl rand -hex 32`) in `.env` ein und lade die Stream-Liste in Stremio / Nuvio einmal neu.
- **Einzelne Seiten liefern keine oder fehlerhafte Links:** Streaming-Quellen und Hoster-Links ändern sich regelmäßig oder sind bei einzelnen Titeln falsch verknüpft; Rechenzentrums-IPs werden zudem teils gedrosselt. Einzelne Provider lassen sich jederzeit auf `/configure` abwählen.

---

## Warum wird TMDB benötigt?
Stremio und Nuvio übergeben beim Aufruf meistens nur eine **IMDb-ID** (z. B. `tt0468569` oder `tt0903747:1:1`).
- **`lib/ids.js`** übersetzt IMDb-IDs über TMDB `/3/find` in `tmdbId`.
- **`shared/tmdb.js`** holt Titel (`de-DE`, Original, Englisch, `DE`/`AT`-Alternativtitel), Jahr, IMDb-ID (z. B. für `HDFilme` & `Streamcloud`) und Staffellängen (`seasonCounts`, wichtig für korrektes Episoden-Mapping bei `Serienstream` & `Aniworld`).
- **`lib/probe.js`** nutzt zusätzlich die Laufzeit (`runtime`), um bei MP4-Dateien die ungefähre Bitrate und bei HLS-Streams die ungefähre Dateigröße zu berechnen.

---

## Entwicklung & Maintenance
```bash
npm ci               # Abhängigkeiten (cheerio, crypto-js, undici, esbuild)
node build.js        # src/<id>/index.js -> providers/<id>.js (esbuild)
node check.js        # Offline-Self-Check der Extraktoren
TMDB_API_KEY=... node test.js <provider> <tmdbId> <movie|tv> [staffel] [episode]
```

Nach Änderungen an `src/` oder `shared/`: `node build.js` ausführen und den Container neu bauen (`docker compose up -d --build`).

---

## Lizenz & Credits
- **Lizenz:** [GPL-3.0-or-later](LICENSE)
- **Basis-Scraper (11 ursprüngliche Provider, Matching, Extraktoren):** portiert aus [`invalidpanda/nuvio-german-providers`](https://git.invalidpanda.dev/invalidpanda/nuvio-german-providers) (basiert auf [`Bnyro/GermanProviders`](https://github.com/Bnyro/GermanProviders) und [`recloudstream/cloudstream`](https://github.com/recloudstream/cloudstream), jeweils GPL-3.0).
- **Eigene Erweiterungen in diesem Repository:**
  - Self-Hosted Stremio-/Nuvio-HTTP-Server (`server.js`, `lib/ids.js` inkl. Kitsu/MAL/AniList-Mapping, `lib/cache.js`, `lib/tmdbAuth.js`, `lib/providers.js`)
  - Proxy-first Hybrid-System & HMAC-signierter HLS-/MP4-Proxy mit SSRF-Schutz, RAM-LRU-Cache & HLS-Segment-Prefetching (`lib/proxy.js`)
  - Optionaler ausgehender SOCKS5-/HTTP-Proxy (`lib/egress.js`, beigesteuert von [@MrNutellaKeks](https://github.com/MrNutellaKeks))
  - Automatischer DoH-Fallback bei ISP-/CUII-DNS-Sperren (`lib/dnsFallback.js`)
  - Automatisches Metadaten-Probing für Auflösung, Dateigröße & Bitrate (`lib/probe.js`)
  - Interaktive `/configure`-Oberfläche mit URL-Konfiguration, Sortierung, Filtern, Duplikat-Filter & optionalem AIOStreams-Format (`lib/config.js`)
  - 5 neue Provider: **`moflix`** (`src/moflix/`), **`kinoger`** (`src/kinoger/`), **`flixitv`** (`src/flixitv/`), **`kellerkino`** (`src/kellerkino/`), **`netzkino`** (`src/netzkino/`)

---

## Projekt unterstützen

Wenn dir dieses Projekt gefällt und du meine Arbeit unterstützen möchtest, freue ich mich über eine kleine Spende – das ist natürlich komplett freiwillig und absolut kein Muss:

<a href="https://ko-fi.com/consti75"><img src="https://ko-fi.com/img/githubbutton_sm.svg" alt="Support on Ko-fi"/></a>

> *Dieses Projekt hostet keine Video-Inhalte und umgeht kein DRM sowie keine interaktiven CAPTCHAs oder Cloudflare-Challenges (z. B. Turnstile/reCAPTCHA wie bei Doodstream).*
