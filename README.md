# BDrive

**BDrive** is a self-hosted, Google Drive–style cloud storage application written in [Blood](https://github.com/anomalyco/blood), Anomaly's native systems language. It pairs a native Blood backend (HTTP server, SQLite persistence, filesystem blob store, Argon2id password hashing, ZIP archives) with a zero-build, dependency-free browser client that follows Drive's interaction model while using BDrive's own crimson and burgundy identity.

> **Status:** Blood 0.0.19 is pre-alpha and its standard-library cryptography is explicitly marked unaudited by the Blood project. BDrive ships with TLS terminated at a reverse proxy (Caddy), strict security headers, Argon2id password hashing, opaque sessions and a comprehensive test suite; read [docs/SECURITY.md](docs/SECURITY.md) before exposing it to the public internet.

![BDrive brand](assets/PREVIEW.png)

| My Drive (light) | My Drive (dark) |
|---|---|
| ![BDrive light](docs/screenshots/drive-light.png) | ![BDrive dark](docs/screenshots/drive-dark.png) |
| **Details & version history** | **Sharing & links** |
| ![Details panel](docs/screenshots/details-versions.png) | ![Share dialog](docs/screenshots/share-modal.png) |
| **Public share page** | **Admin console** |
| ![Public share page](docs/screenshots/public-share.png) | ![Admin console](docs/screenshots/admin.png) |

## Features

- **Drive navigation:** My Drive, Shared with me, Recent, Starred, Trash, nested folder breadcrumbs, list and grid views, and a Settings view for deployment mode and transfer tuning.
- **Files & folders:** create folders, drag-and-drop uploads with per-file progress, folder uploads, download (including folder ZIP archives), rename, duplicate, move, star, trash, restore and permanent deletion.
- **Transfers:** resumable, integrity-verified chunked uploads with configurable chunk size (64 KiB to `min(BDRIVE_MAX_REQUEST_BYTES, 4 MiB)`), bounded parallel chunk workers, exponential-backoff retries, idempotent session init/complete, staging cleanup and IndexedDB persistence that resumes interrupted uploads after network drops or page reloads. Downloads stream through bounded 2 MiB Range windows (with retries) and write directly to disk for large files via the File System Access API when available; video/audio use native Range streaming.
- **Cloudflare Tunnel mode:** an optional deployment profile in Settings (Standard or Cloudflare Tunnel) with 512 KiB chunks, four parallel chunks, five retries and full resume/integrity support, keeping every request comfortably below Cloudflare request limits. Administrators can persist the profile or custom tuning as the instance default.
- **Large directories & caching:** virtualized list (row windowing + spacers) and grid (visible-card absolute positioning), in-place selection updates, a short-lived view cache that avoids redundant requests on back navigation, lazy-loaded route modules and deduplicated quota refreshes.
- **Performance:** request-scoped access/metadata caching removes N+1 SQL queries from listings, search, trash/shared/recent views, archives and activity; composite SQLite indexes back hot lookups; startup + periodic 60-second cleanup reaps expired upload staging and archives.
- **Search:** name search plus advanced filters for type, owner, modified date, size, starred state and trash.
- **Previews & editing:** image, video, audio, PDF and text previews; a browser text editor that saves every edit as a new version.
- **Sharing & permissions:** share with BDrive users as viewer, editor or admin; public and restricted links with viewer or editor scope, optional expiry, and revocation. Folder permissions inherit through the hierarchy.
- **Details, versions & activity:** details panel with properties, sharing summary, activity history and version history (download or restore any version).
- **Auth & administration:** first-run setup, secure cookie sessions, login throttling, per-user storage quotas, admin console with instance stats and user management (create, edit, role, quota, disable, password reset, delete).
- **UI:** responsive layout, light and dark modes, keyboard shortcuts, context menus, multi-selection and accessible controls.
- **Self-hosted:** single native executable, embedded SQLite metadata, filesystem blobs, Docker image, Compose stack with automatic HTTPS, systemd unit and reverse-proxy examples. No external CDN, telemetry, or cloud dependency.

## Quick start (Docker Compose, HTTPS via Caddy)

```sh
# Optional: point a real hostname at this machine and let Caddy obtain a certificate
export BDRIVE_DOMAIN=drive.example.com       # defaults to localhost (internal CA)
docker compose up -d --build
docker compose logs -f bdrive
```

Open `https://$BDRIVE_DOMAIN` (or `https://localhost`), create the administrator account in the first-run wizard, and start uploading.

- Data lives in the `bdrive-data` volume (`/data`: `bdrive.db`, `blobs/`, `tmp/archives/`).
- Back up that volume; see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md#backup-and-restore).
- To run BDrive without Caddy for local evaluation, expose port 8080 in `docker-compose.yml` or run the binary directly (below) and open `http://127.0.0.1:8080`.

## CLI setup (recommended)

The native binary includes a setup CLI; no Node.js or Python is needed at runtime:

```sh
# Standard deployment: writes ./bdrive.env, creates the first admin with a generated password
./build/bdrive setup --port 8080 --url http://127.0.0.1:8080 --tunnel none

# Cloudflare Tunnel mode: writes ./bdrive.env + ./cloudflared-config.yml and persists the Cloudflare profile
./build/bdrive setup --port 8080 --url https://drive.example.com --tunnel cloudflare \
  --email admin@example.com --name "Admin"

# Start using the generated config (./bdrive.env is auto-loaded when running in that directory)
./build/bdrive serve --config bdrive.env

# Or from any directory:
BDRIVE_ENV_FILE=/etc/bdrive/bdrive.env /opt/bdrive/bdrive
```

- `bdrive setup` validates options, writes an atomic env file, creates the data directory and SQLite schema, creates the first administrator with an Argon2id-hashed password and creates nothing else if the data directory already has users.
- The generated password is printed once (or included in `--json` output) and is **never stored** in the env file.
- In Cloudflare mode it also writes a ready-to-edit `cloudflared-config.yml` with the public hostname and `http://127.0.0.1:<port>` origin; it sets `BDRIVE_DEPLOYMENT_MODE=cloudflare`, `BDRIVE_TUNNEL_MODE=cloudflare`, `BDRIVE_COOKIE_SECURE=true` and the Cloudflare chunk/retry defaults.
- Flags: `--port`, `--host`, `--data-dir`, `--web-dir`, `--url`, `--tunnel <cloudflare|none>` (plus `--cloudflare-tunnel` / `--no-tunnel`), `--email`, `--name`, `--password` (optional override), `--env-file`, `--cloudflared-config`, `--force` (overwrite config files), `--json`. `bdrive help` / `bdrive version` are also available.
- `bdrive serve` accepts `--config <file>`, `--no-config`, `--port`, `--host`, `--data-dir`, `--web-dir`; priority is CLI flags > process environment > config file > defaults. A process `BDRIVE_ENV_FILE` overrides the default `./bdrive.env` lookup.

## Run locally from source

### Linux / macOS

Prerequisites: Blood 0.0.19 (Linux x86-64-v3, Linux arm64, or macOS 15+ arm64), Clang 16+.

```sh
sh scripts/build.sh
BDRIVE_DATA_DIR=./data BDRIVE_WEB_DIR=./web ./build/bdrive
# open http://127.0.0.1:8080
```

### Windows (experimental Blood target)

Prerequisites: Blood 0.0.19 (Windows experimental ZIP), LLVM/Clang 16+, Visual Studio C++ Build Tools 2022 and Windows SDK, PowerShell 5.1+.

```powershell
./scripts/build.ps1
$env:BDRIVE_DATA_DIR = "data"; $env:BDRIVE_WEB_DIR = "web"
./build/bdrive.exe
```

See [docs/BUILD.md](docs/BUILD.md) for details, including the `BLOOD_STD_STORE` workaround when an installed Windows Blood store predates the release packages.

## Configuration

| Variable | Default | Description |
|---|---|---|
| `BDRIVE_HOST` | `127.0.0.1` | Bind address. Set `0.0.0.0` inside a container. |
| `BDRIVE_PORT` | `8080` | Listen port. |
| `BDRIVE_DATA_DIR` | `data` | SQLite database, blob files and temporary archive files. |
| `BDRIVE_WEB_DIR` | `web` | Directory containing `index.html`, JS modules, `styles.css`, `static/`. |
| `BDRIVE_COOKIE_SECURE` | unset | Set `true` to force the `Secure` cookie attribute. HTTPS is also detected from `X-Forwarded-Proto: https`. |
| `BDRIVE_MAX_FILE_BYTES` | `2147483648` (2 GiB) | Maximum single-file size. Quotas can lower the effective cap. |
| `BDRIVE_MAX_REQUEST_BYTES` | `1048576` (1 MiB) | HTTP request body limit (clamped 64 KiB–16 MiB). Upload chunks are capped at `min(this, 4 MiB)`. Keep at ≤ 1 MiB for Cloudflare Tunnel mode. |
| `BDRIVE_DEPLOYMENT_MODE` | `standard` | Initial transfer profile (`standard` or `cloudflare`). Administrators can change and persist it at runtime in **Settings → Deployment mode**. |
| `BDRIVE_PUBLIC_URL` | empty | Public URL written by `bdrive setup`; shown in Settings and `GET /api/settings`. |
| `BDRIVE_TUNNEL_MODE` | `none` | Tunnel mode marker written by `bdrive setup` (`none` or `cloudflare`). |
| `BDRIVE_ENV_FILE` | `./bdrive.env` if present | Config file loaded by `bdrive serve`; real environment variables override file values and CLI flags override both. |

### Cloudflare Tunnel deployment (optional)

Run BDrive on loopback (`BDRIVE_HOST=127.0.0.1`, `BDRIVE_COOKIE_SECURE=true`) and route a Cloudflare Tunnel to `http://127.0.0.1:8080` using [deploy/cloudflared-config.yml.example](deploy/cloudflared-config.yml.example). Then open **Settings → Deployment mode**, choose **Cloudflare Tunnel** and save it as the instance default (or call `PATCH /api/settings` as an administrator). See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md#option-c--cloudflare-tunnel-optional-mode) for the full walkthrough.

## First-run and accounts

1. On a fresh database, `/` shows the **Welcome to BDrive** wizard. The first account is always an administrator.
2. Administrators create accounts in **Admin console → Users**, setting role, quota (GB) and a temporary password.
3. Users sign in at `/`; there is no open self-registration.
4. Share links open at `/s/<token>`. Restricted links require a signed-in BDrive account; public links work anonymously. Editor links allow uploading, folder creation, renaming and text edits within the shared scope only.

## Storage and quotas

- Metadata is stored in SQLite (`$BDRIVE_DATA_DIR/bdrive.db`) with foreign keys and WAL journaling.
- File content is stored in `$BDRIVE_DATA_DIR/blobs/<random-id>`. User-supplied names never become paths.
- Every content write creates an immutable version. Replacing a file, text editing, restoring an older version, uploading a new version and copy-on-write duplicates all produce new blobs and version rows.
- Quota usage for an owner is the sum of all version bytes of files they own, including trashed files. Permanently deleting content or a user frees storage.
- Folder downloads are assembled as an uncompressed ZIP (limits: 2,000 files, 128 MiB) and served through the same access-controlled chunk endpoint; archives expire after one hour.

## Testing

```sh
# Blood unit and domain tests (native)
blood test

# REST API end-to-end test against a fresh instance (125 assertions)
BDRIVE_PORT=8090 BDRIVE_DATA_DIR=./tmp-test-data BDRIVE_WEB_DIR=./web ./build/bdrive &
node tests/api_e2e.mjs http://127.0.0.1:8090

# Resumable/parallel transfer protocol E2E against another fresh instance (42 assertions)
BDRIVE_PORT=8091 BDRIVE_DATA_DIR=./tmp-test-data2 BDRIVE_WEB_DIR=./web ./build/bdrive &
node tests/transfer_e2e.mjs http://127.0.0.1:8091

# Browser end-to-end test (Python Playwright + installed Chromium); boots its own server
python tests/e2e_browser.py

# Native CLI end-to-end test (setup, env/cloudflared files, login, serve with config)
node tests/cli_e2e.mjs

# Advanced browser E2E: Settings/Cloudflare mode, virtualization, view cache, reload-resumable uploads
python tests/e2e_advanced.py

# Sustained mixed-load stress test (self-boots the built binary, checks 5xx/integrity/RSS/CPU/cleanup)
node tests/stress.mjs --duration 12 --workers 12 --seed-items 120 --max-rss-mib 192 --json-out docs/benchmarks/stress-current.json
```

The browser tests create temporary data directories, start the built binary on free ports, and drive Chromium through setup, uploads, previews, editing, version restore, sharing, public links, admin user management, trash, mobile layout, Settings, virtualized 190-item folders, cache behavior and upload recovery after a mid-transfer reload. The stress test also creates its own temporary data directory and removes it when finished.

## Footprint and resource usage

Measured on the final Blood release binary and documented in detail in [docs/RESOURCES.md](docs/RESOURCES.md) (raw JSON: [footprint-current.json](docs/benchmarks/footprint-current.json)).

| Resource | Measured value |
|---|---:|
| Server executable (`build/bdrive.exe`) | 7,084,544 bytes = **6.76 MiB** |
| Web assets (31 files: JS, CSS, HTML, static) | 466,665 bytes = **0.45 MiB** |
| Total deploy payload (binary + web) | 7,551,209 bytes = **7.20 MiB** |
| Idle server RSS / CPU | **8.73 MiB** / **0.000 s** over 5.38 s (0%) |
| Peak RSS after first admin setup (Argon2id) / 1 MiB upload | **27.9 MiB** |
| Sustained stress peak / final RSS | **27.9 MiB** / **13.2 MiB** |
| Sustained stress server CPU | **9.109 s** over 13.68 s (~66.6%) |
| Fresh data directory | 418.4 KiB (SQLite DB + WAL) |
| Disk growth for a 1 MiB upload | ~1.10 MiB (1 MiB blob + SQLite/WAL rows) |

Reproduce with `node scripts/measure-footprint.mjs --json-out docs/benchmarks/footprint-current.json`. The peak around 27.9 MiB is expected from Argon2id's 19 MiB memory cost during setup/login and does not grow across the sustained stress run. Docker runtime image size is not included because Docker was not available in the measurement environment; the application payload added to any base image is 7.20 MiB.

## Benchmarks

All numbers below were measured on this machine with the built Blood release binary and fresh temporary data directories. Raw JSON is committed in [docs/benchmarks/](docs/benchmarks/).

**Test machine:** Intel Core i5-8400 CPU @ 2.80 GHz (6 cores/6 threads), 7.89 GiB RAM, Windows 10 Pro build 19045, local filesystem, HTTP over `127.0.0.1`. Blood `0.0.19`, Node `v25.2.1`, Playwright Chromium `145.0.7632.6`.

### Server throughput, latency, concurrency and resources

Command (replace `<binary>` with the pre-optimization build for the baseline and `build/bdrive.exe` for the current build):

```sh
node scripts/benchmark.mjs --binary build/bdrive.exe --label current --dir-items 1000 --iterations 15 --json-out docs/benchmarks/server-current.json
```

Methodology: each run boots a fresh server, creates 1,000 folders in one directory, uploads 1/16/64 MiB deterministic random files sequentially with the legacy-compatible chunk endpoint, downloads them in 2 MiB Range windows, samples 15 sequential requests per API, fires 12 concurrent 1,000-item directory listings, and reads server CPU/RSS via `Get-Process`. **Three fresh runs** were collected per binary; values are **median [min–max]**. Throughput is MiB/s (wall clock); latency is milliseconds. `baseline` is a build of the pre-optimization source snapshot; `current` is the final optimized source in this repo.

| Metric | Baseline median [min–max] | Current median [min–max] | Ratio |
|---|---:|---:|---:|
| Upload 1 MiB | 15.39 MiB/s [12.93–18.32] | 7.46 MiB/s [6.97–11.74] | 0.48× |
| Upload 16 MiB | 45.12 MiB/s [44.31–52.25] | 46.73 MiB/s [41.45–50.23] | 1.04× |
| Upload 64 MiB | 50.69 MiB/s [38.72–52.55] | 49.22 MiB/s [49.08–52.89] | 0.97× |
| Upload 64 MiB, Cloudflare parallel (512 KiB × 128 chunks, 4 workers, per-chunk SHA-256) | n/a | 26.99 MiB/s [19.87–34.54] | — |
| Download 1 MiB (2 MiB window) | 84.58 MiB/s [42.26–109.56] | 108.08 MiB/s [106.15–109.85] | 1.28× |
| Download 16 MiB | 116.18 MiB/s [77.57–133.23] | 128.38 MiB/s [125.78–139.70] | 1.11× |
| Download 64 MiB | 120.63 MiB/s [98.61–121.60] | 121.88 MiB/s [111.37–123.43] | 1.01× |
| List folder with 1,000 items — p50 | 666.3 ms [653.7–666.9] | 6.21 ms [5.94–6.27] | ~107× |
| List folder with 1,000 items — p95 | 704.4 ms | 6.90 ms | ~102× |
| Search 1,000 items (`q=item-0500`) — p50 / p95 | 267.9 / 273.7 ms | 3.90 / 4.37 ms | ~69× p50 |
| Root listing — p50 / p95 | 4.21 / 5.72 ms | 2.88 / 3.24 ms | 1.46× p50 |
| `GET /api/me` — p50 / p95 | 2.33 / 3.96 ms | 2.11 / 2.33 ms | 1.10× p50 |
| `GET /api/health` — p50 / p95 | 0.24 / 0.75 ms | 0.24 / 0.28 ms | parity |
| Range 206 (64 KiB) — p50 / p95 | 2.15 / 3.77 ms | 2.14 / 2.97 ms | parity |
| 12 concurrent 1,000-item listings | 1.51 req/s [1.47–1.51] (7.96 s) | 190.06 req/s [167.27–191.29] (0.063 s) | ~126× |
| Peak server RSS | 27.6 MiB [27.5–27.6] | 27.8 MiB [27.8–27.9] | +0.2 MiB |
| Server CPU consumed (seed + benchmarks) | 26.72 s [26.33–27.52] | 6.13 s [5.97–6.17] | 4.4× less |

Notes: 16/64 MiB sequential upload throughput is at parity with the baseline; the new server additionally computes SHA-256 per chunk at receipt (powering resume conflict detection and integrity verification) and verifies every chunk plus the whole file at completion, which is visible as fixed overhead on the small 1 MiB upload case. The Cloudflare parallel path trades some raw localhost throughput for configurable concurrency, per-chunk checksums, retry/resume safety and proxy-limit compliance. Directory/search/concurrency gains come from the request-scoped `AccessCache` and composite SQLite indexes. Raw runs: [server-baseline-run1.json](docs/benchmarks/server-baseline-run1.json), [run2](docs/benchmarks/server-baseline-run2.json), [run3](docs/benchmarks/server-baseline-run3.json), [server-current-run1.json](docs/benchmarks/server-current-run1.json), [run2](docs/benchmarks/server-current-run2.json), [run3](docs/benchmarks/server-current-run3.json).

### Web client: Core Web Vitals, large directories and interactions

Command:

```sh
python scripts/benchmark_web.py --binary build/bdrive.exe --label current --dir-items 500 --json-out docs/benchmarks/web-current.json
```

Methodology: headless Chromium at 1280×800 with **4× CPU throttling** (low-end device emulation), fresh server, fresh browser context, sign-in page followed by returning-user `index.html` boot, then navigation to a 500-item folder. Core Web Vitals (LCP, CLS, TBT from long tasks) come from `PerformanceObserver`; interactions alternate row selection across 12 samples, toggle sort and switch list/grid views, measured through two animation frames. **Three fresh runs** were collected; values are **median [min–max]**.

| Metric | Result (median [min–max]) |
|---|---|
| Sign-in page LCP / CLS / TBT | 264 ms [252–264] / 0 / 26 ms [24–58] |
| Returning-user Drive boot LCP / CLS / TBT | 388 ms [356–436] / 0 / 99 ms [99–105] |
| Drive app ready after navigation | 609.3 ms [573.9–685.3] |
| 500-item folder navigation p50 / p95 | 133.1 ms [124.6–152.8] / 211.1 ms [204.1–221.4] |
| DOM rows rendered / total DOM nodes / JS heap | 22 rows / 779 nodes / 4.05 MiB [4.05–4.07] |
| Row selection interaction p50 / p95 | 40.5 ms [32.5–44.3] / 47.2 ms [47.0–47.7] |
| Sort toggle / grid toggle | 81.8 ms [81.8–94.1] / 109.6 ms [105.5–123.1] |
| Grid virtual cards rendered | 28 |
| Cached back-navigation / `/api/files` requests | 94.0 ms [93.3–109.4] / 0 |

Notes: these are lab measurements under throttling, not field data; sign-in and boot LCP/TBT are page-load values while folder navigation and clicks are SPA measurements. Raw runs: [web-current-run1.json](docs/benchmarks/web-current-run1.json), [web-current-run2.json](docs/benchmarks/web-current-run2.json), [web-current-run3.json](docs/benchmarks/web-current-run3.json).

### Sustained mixed-load stress test

Command (self-boots the final `build/bdrive.exe` on a fresh temporary data directory):

```sh
node tests/stress.mjs --duration 12 --workers 12 --seed-items 120 --max-rss-mib 192 --json-out docs/benchmarks/stress-current.json
```

Methodology: 12 concurrent workers (3 upload, 3 download, 3 directory-list, 3 search) run for 12 seconds against the Cloudflare transfer profile (512 KiB chunks) with seeded 120-item directory listings; uploads rotate through 16 KiB, 128 KiB, 512 KiB and 1.5 MiB files with per-chunk and whole-file SHA-256 verification; downloads verify full-file SHA-256 over 2 MiB Range windows and periodic `206` range checks. After the load, the test exercises a conflicting-chunk race, five concurrent idempotent completions, validation 4xx paths, abandoned-upload cleanup and final directory consistency. It fails on any HTTP 5xx, unexpected error, integrity mismatch, missing/duplicate file, leaked active session/blob, or RSS/CPU bound violation.

Actual result (`ok: true`, exit code 0, raw: [stress-current.json](docs/benchmarks/stress-current.json)):

| Metric | Result |
|---|---|
| Sustained load / tracked operations | 12.16 s / 2,406 operations |
| Files uploaded / chunks uploaded | 123 / 187 |
| Full downloads SHA-256 verified / `206` range checks | 489 / 164 |
| Directory listings / searches | 667 / 649 |
| HTTP 5xx / unexpected errors | 0 / 0 |
| Final stress folder files / missing / duplicates | 124 / 0 / 0 (expected 124, including race-idempotent file) |
| Latency p50 / p95 / p99 — upload chunk | 114.53 / 261.46 / 379.25 ms |
| Latency p50 / p95 / p99 — download window | 42.14 / 129.25 / 285.65 ms |
| Latency p50 / p95 / p99 — list / search | 41.78 / 133.96 / 257.39 ms and 43.14 / 134.07 / 250.00 ms |
| Chunk conflict race / concurrent completion race | `[200, 409]` / five `201`, one file id |
| Validation paths | completed-upload chunk `409`, unknown file `404`, negative size `400`, unauthenticated `401` |
| Abandoned upload cleanup | active before abort `true`, abort `204`, status after `404`, active remaining `0`, blobs `124 -> 124` |
| Peak / final server RSS (limit 192 MiB) | 27.9 MiB / 13.2 MiB |
| Server CPU | 9.109 s over 13.68 s elapsed (~66.6% average) |

## Project layout

```text
package.blood            Blood manifest and pinned dependencies
package.lock             Locked Blood package revisions
src/
  main.blood             Entry point: Host services + CLI dispatch
  cli.blood              CLI help/version and command routing (setup/serve)
  cli_setup.blood        setup: flags, env/cloudflared files, first admin with generated password
  cli_serve.blood        serve: config loading, env overrides, HTTP server lifecycle
  config_file.blood      Env file parser/writer, URL helpers and CLI errors
  api.blood              Routes, JSON dispatch, binary/archive delivery, static files
  http_util.blood        JSON errors, CSRF/origin guard, Range parser, security headers
  auth.blood             Argon2id, sessions, cookies, principals, login throttling
  access.blood           Effective permission computation and hierarchy rules
  access_cache.blood     Request-scoped metadata/ACL cache (removes N+1 queries)
  storage.blood          Blob store layout, preallocation, chunk/whole SHA-256 verification, quotas
  files.blood            Listing, creation, moves, copies, trash, versions, search
  shares.blood           User shares, public/restricted links, public link resolution
  uploads.blood          Resumable upload sessions, status, idempotent init, cleanup
  upload_chunks.blood    Indexed chunk receipt, checksum verification, atomic completion
  settings.blood         Deployment profiles and transfer configuration persistence
  archives.blood         Folder ZIP creation and temporary archive delivery
  users.blood            Account administration, profile, activity feeds
  db.blood               Schema, additive migrations, row models, shared queries
  util.blood             Constants, validation, MIME, JSON escaping, formatting
  api_tests.blood        Native integration/domain tests
  transfer_tests.blood   Native upload protocol, integrity, cleanup and settings tests
  cli_tests.blood        Native config parser and CLI flag validation tests
web/
  index.html             Application shell
  app.js                 Theme/auth bootstrap, lazy Drive/share route loading
  drive.js               Main Drive app, virtualized views, view cache, upload panel
  settings.js            Settings view: deployment mode and transfer tuning
  transfer.js            Resumable parallel upload engine + IndexedDB persistence
  sha256.js              WebCrypto SHA-256 with pure-JS fallback
  preview.js             Preview overlay and text editor (lazy-loaded)
  share.js               Public/restricted share page (lazy-loaded on /s/)
  admin.js               Admin console (lazy-loaded)
  ui.js                  DOM builder, icons, modals, menus, toasts
  api.js                 API client, Range downloads, low-level transfer requests
  styles.css             Responsive light/dark design system + settings/virtualization styles
  static/                Branding, icons, manifest, OG image
deploy/                  Caddyfile, systemd unit, env example, cloudflared config example
Dockerfile               Multi-stage production image
docker-compose.yml       BDrive + Caddy with automatic HTTPS
scripts/                 Build helpers, benchmark.mjs, benchmark_web.py, measure-footprint.mjs
tests/                   API, transfer, CLI, browser, advanced browser E2E and stress tests
docs/                    Architecture, API, security, deployment, build, resources docs and benchmarks/
```

## Documentation

- [Architecture](docs/ARCHITECTURE.md) — components, data model, transfer and ACL design.
- [REST API](docs/API.md) — endpoints, payloads and error model.
- [Security](docs/SECURITY.md) — controls, threat model and caveats.
- [Deployment](docs/DEPLOYMENT.md) — Docker Compose, systemd, reverse proxy, backups, upgrades.
- [Building from source](docs/BUILD.md) — toolchains, Windows notes and verification.
- [Footprint and resources](docs/RESOURCES.md) — binary/web size, memory, CPU and disk usage measurements.
- [Releases](docs/RELEASES.md) - release artifacts, highlights and packaging instructions.

## Design boundaries

BDrive targets dependable personal and small-team file storage. It is intentionally not a real-time office suite or a distributed multi-node filesystem. Notable limits are documented in the architecture and security guides: single-node SQLite writes, 1 MiB default request bodies (configurable 64 KiB–16 MiB; JSON limited to 1,000,000 bytes), configurable upload chunks from 64 KiB up to `min(request body cap, 4 MiB)` (768 KiB standard / 512 KiB Cloudflare defaults), 2 GiB default per-file limit, 1 MB browser text editing, 4 MiB per Range response, no server-side media transcoding, and no offline PWA sync. Preview support depends on the browser's native codecs. Large direct-to-disk downloads rely on the File System Access API where available and otherwise fall back to buffered Blob assembly. Branding assets are provided in `assets/` and are subject to the usage note in `assets/README.md`.
