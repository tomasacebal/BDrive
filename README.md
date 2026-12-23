# BDrive

BDrive is a self-hosted file storage server written in [Blood](https://github.com/anomalyco/blood), Anomaly's native systems language. It pairs a native Blood backend (HTTP server, SQLite metadata, filesystem blob store, Argon2id authentication, ZIP archives) with a dependency-free browser client served by the same process.

The server compiles to a single native executable. Production deployment requires only the executable, the static `web/` directory and a writable data directory; there is no Node.js runtime, external database server, cache or CDN.

> **Status:** Blood 0.0.19 is pre-alpha and its standard-library cryptography is marked unaudited by the Blood project. BDrive terminates TLS in a reverse proxy and follows the security model in [SECURITY.md](SECURITY.md) and [docs/SECURITY.md](docs/SECURITY.md). Review those documents before exposing an instance to the public internet.

![BDrive preview](assets/PREVIEW.png)

| My Drive (light) | My Drive (dark) |
|---|---|
| ![My Drive light](docs/screenshots/drive-light.png) | ![My Drive dark](docs/screenshots/drive-dark.png) |
| **Details and version history** | **Sharing and links** |
| ![Details panel](docs/screenshots/details-versions.png) | ![Share dialog](docs/screenshots/share-modal.png) |
| **Public share page** | **Admin console** |
| ![Public share page](docs/screenshots/public-share.png) | ![Admin console](docs/screenshots/admin.png) |

## Features

- **Drive workspace:** My Drive, Shared with me, Recent, Starred, Trash, nested folder breadcrumbs, list and grid views, search with advanced filters, multi-selection, keyboard shortcuts, light/dark themes and responsive layout.
- **Files and folders:** folder creation, drag-and-drop and folder uploads, downloads (including folder ZIP archives), rename, duplicate, move, star, trash, restore and permanent deletion.
- **Versions:** immutable content versions for replacements, text edits and restores; version download and restore from the details panel.
- **Sharing and permissions:** direct user shares as viewer, editor or admin; public and restricted links with viewer or editor scope, optional expiry and revocation; inherited folder permissions.
- **Previews and editing:** image, video, audio, PDF and text previews; browser text editor that saves each save as a new version.
- **Resumable transfers:** configurable chunk sizes (64 KiB to `min(BDRIVE_MAX_REQUEST_BYTES, 4 MiB)`), parallel chunk uploads, SHA-256 per chunk and whole-file verification, exponential-backoff retries, idempotent completion, IndexedDB resume after reload and automatic expired-session cleanup.
- **Cloudflare Tunnel mode:** deployment profile with 512 KiB chunks, four parallel chunks, five retries and persisted defaults, keeping requests well below Cloudflare body limits.
- **Streaming downloads:** bounded 2 MiB Range windows with retries, direct-to-disk writes through the File System Access API for large files when available, and native Range streaming for audio/video.
- **Administration and CLI:** first-run setup, secure cookie sessions, login throttling, per-user quotas, admin user management and activity feed; native `bdrive setup`/`bdrive serve` CLI with generated first-admin password, env config and optional Cloudflare ingress file.
- **Single-node deployment:** embedded SQLite (WAL), filesystem blobs, Docker image, Compose stack with Caddy, systemd unit and reverse-proxy examples.

## Architecture

```text
Browser (plain ES modules: app.js, drive.js, preview.js, share.js, admin.js, settings.js)
   |  same-origin fetch, session cookie, X-BDrive-Request, optional X-BDrive-Share-Token
   v
Native Blood HTTP server (pkg/http)
   |- ApiService: routes, CSRF/origin check, static assets, JSON/errors, security headers
   |- auth.blood       Argon2id, sessions, cookies, principals, login throttling
   |- access.blood     effective roles and hierarchy rules (+ access_cache.blood per request)
   |- files.blood      browse, create, copy, move, trash, versions, search
   |- shares.blood     user shares, public/restricted links
   |- uploads.blood    resumable sessions; upload_chunks.blood indexed chunks and completion
   |- archives.blood   folder ZIP generation and temporary archives
   |- users.blood      admin, account settings, activity feeds
   |- storage.blood    blob paths, range reads, SHA-256 verification, quotas
   |- settings.blood   deployment profiles and transfer settings
   |- cli*.blood       setup/serve CLI, env-file parsing
   |- db.blood         schema, additive migrations, queries
   v
SQLite ($BDRIVE_DATA_DIR/bdrive.db)  +  immutable blobs ($BDRIVE_DATA_DIR/blobs/<id>)
```

The request path is handled by a single-threaded Blood reactor. Entry points, upload sessions and settings updates use SQLite write transactions; user names never become filesystem paths. Detailed design and decisions are documented in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [docs/adr](docs/adr/README.md).

## Requirements

**Runtime:** the compiled binary, `web/` assets and a writable data directory. Supported browser: a current browser with ES modules, `fetch`, cookies and IndexedDB (for upload resume).

**Build:** Blood 0.0.19 with its matching std-store, Clang 16+ and platform toolchain:

| Platform | Requirements |
|---|---|
| Linux x86-64 | Blood 0.0.19 archive, Clang 16+, glibc 2.27+, x86-64-v3 (AVX2) |
| Linux arm64 | Blood 0.0.19 archive, Clang 16+, glibc 2.27+, Armv8.2 with dot product |
| macOS | Blood 0.0.19 `macos-arm64` archive, macOS 15+ on Apple Silicon, Xcode CLI tools |
| Windows (experimental) | Blood 0.0.19 Windows ZIP, LLVM/Clang 16+, Visual Studio C++ Build Tools + Windows SDK, PowerShell 5.1+ |

See [docs/BUILD.md](docs/BUILD.md) for download/build details and the Windows stale std-store workaround.

## Installation

### Prebuilt release

Published releases are listed at <https://github.com/tomasacebal/BDrive/releases>. The `v0.1.0` archive is a Windows x86-64 experimental bundle containing `bdrive.exe`, `web/`, `deploy/`, docs and notices. Future `v*` tags run `.github/workflows/release.yml`, which builds Linux x86-64 and web-only archives with Blood 0.0.19; GitHub also generates source archives.

### Docker Compose with Caddy

Requires Docker Engine 24+ with Compose v2. Ports 80/443 must be reachable; `BDRIVE_DOMAIN` defaults to `localhost` with Caddy's internal CA.

```sh
BDRIVE_DOMAIN=drive.example.com docker compose up -d --build
docker compose logs -f bdrive
```

Caddy terminates HTTPS; BDrive is not published to the host. State lives in the `bdrive-data` volume.

### Build from source

```sh
blood pkg fetch
blood build bdrive.main --release -o build/bdrive
BDRIVE_DATA_DIR=./data BDRIVE_WEB_DIR=./web ./build/bdrive
# open http://127.0.0.1:8080
```

On Windows, use `.\scripts\build.ps1` (or `powershell -ExecutionPolicy Bypass -File .\scripts\build.ps1` if local scripts are blocked) and run `build\bdrive.exe`. For individual Blood commands use `.\scripts\blood.ps1 <command>`; it adjusts `package.lock` for Blood 0.0.19's platform-specific package hashes and restores it afterward. See [docs/BUILD.md](docs/BUILD.md).

## CLI setup

The native binary includes a setup CLI:

```sh
# Standard mode: writes ./bdrive.env, creates the first admin with a generated password
./build/bdrive setup --port 8080 --url http://127.0.0.1:8080 --tunnel none

# Cloudflare Tunnel mode: writes ./bdrive.env + ./cloudflared-config.yml
./build/bdrive setup --port 8080 --url https://drive.example.com --tunnel cloudflare \
  --email admin@example.com --name "Admin"

# Start with the generated config (./bdrive.env is auto-loaded in the current directory)
./build/bdrive serve --config bdrive.env

# Or explicitly from any directory
BDRIVE_ENV_FILE=/etc/bdrive/bdrive.env /opt/bdrive/bdrive
```

`bdrive setup` validates options, writes the env file atomically, initializes storage and SQLite, creates the first administrator with an Argon2id-hashed password printed once (never stored in the env file), and persists the transfer profile. In Cloudflare mode it also writes a tunnel ingress template. It refuses to run against an already-initialized data directory and does not overwrite existing config files without `--force`.

Setup flags: `--port`, `--host`, `--data-dir`, `--web-dir`, `--url`, `--tunnel <cloudflare|none>` (`--cloudflare-tunnel`, `--no-tunnel`), `--email`, `--name`, `--password`, `--env-file`, `--cloudflared-config`, `--force`, `--json`.

Serve flags: `--config <file>`, `--no-config`, `--port`, `--host`, `--data-dir`, `--web-dir`. Precedence: CLI flags > process environment > config file > defaults. `bdrive help` and `bdrive version` are also available.

## Configuration

| Variable | Default | Description |
|---|---|---|
| `BDRIVE_HOST` | `127.0.0.1` | Bind address. Use `0.0.0.0` only inside a container or private network behind a proxy. |
| `BDRIVE_PORT` | `8080` | Listening port (1-65535). |
| `BDRIVE_DATA_DIR` | `data` | SQLite database, blobs and temporary archives. |
| `BDRIVE_WEB_DIR` | `web` | Directory containing `index.html`, JS modules, `styles.css` and `static/`. |
| `BDRIVE_COOKIE_SECURE` | auto | `true` forces `Secure` cookies; HTTPS is also detected from `X-Forwarded-Proto: https`. |
| `BDRIVE_MAX_FILE_BYTES` | `2147483648` (2 GiB) | Per-file size limit; quotas can lower the effective limit. |
| `BDRIVE_MAX_REQUEST_BYTES` | `1048576` (1 MiB) | HTTP request body cap (64 KiB-16 MiB); upload chunks are capped at `min(this, 4 MiB)`. Keep at or below 1 MiB for Cloudflare Tunnel. |
| `BDRIVE_DEPLOYMENT_MODE` | `standard` | Initial transfer profile (`standard` or `cloudflare`); admins can change and persist it in Settings. |
| `BDRIVE_PUBLIC_URL` | empty | Public URL recorded by `bdrive setup`; exposed in Settings and `GET /api/settings`. |
| `BDRIVE_TUNNEL_MODE` | `none` | Tunnel marker recorded by `bdrive setup` (`none` or `cloudflare`). |
| `BDRIVE_ENV_FILE` | `./bdrive.env` if present | Config file loaded by `bdrive serve`; overridden by `--config` or disabled with `--no-config`. |

Example file: [deploy/bdrive.env.example](deploy/bdrive.env.example).

### Storage layout

```text
$BDRIVE_DATA_DIR/
  bdrive.db          SQLite metadata (WAL/SHM companions while running)
  blobs/             immutable content blobs named by 128-bit random ids
  tmp/archives/      temporary folder ZIP downloads (1 hour TTL)
```

Metadata and blobs must be backed up together. Quota usage counts all versions owned by a user, including files in trash; permanent deletion frees blobs. Upload sessions reserve a staging blob until completion or expiry (24 h TTL); expired sessions are cleaned at startup, on upload operations and by the 60-second server tick. See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md#backup-and-restore).

## Cloudflare Tunnel

1. Run BDrive on loopback (`BDRIVE_HOST=127.0.0.1`, `BDRIVE_COOKIE_SECURE=true`) behind `cloudflared`; do not expose port 8080 publicly.
2. Create and route the tunnel using [deploy/cloudflared-config.yml.example](deploy/cloudflared-config.yml.example) as a starting point.
3. Run `bdrive setup --url https://your-hostname --tunnel cloudflare`, or open **Settings -> Deployment mode** as an administrator and choose **Cloudflare Tunnel**. The profile uses 512 KiB chunks, four parallel chunks and five retries; settings are persisted in SQLite and advertised by `GET /api/settings`.
4. Keep `BDRIVE_MAX_REQUEST_BYTES` at or below 1 MiB. The server enforces body and chunk limits independently of Cloudflare.

Full deployment options, backups, upgrades and troubleshooting are in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Usage

- On a fresh database, open `/` and complete setup in the browser, or run `bdrive setup` to create the first administrator and print the generated password.
- Administrators create additional users in **Admin console -> Users**, assigning role, storage quota and a temporary password. There is no public registration.
- Share links open at `/s/<token>`. Restricted links require a signed-in account; public links work anonymously. Editor links can upload, create folders, edit text and rename within the shared scope only.
- Uploads choose chunks automatically based on the active settings; progress, retry and resume state appear in the uploads panel. Downloads stream in Range windows.

API endpoints and payloads are documented in [docs/API.md](docs/API.md). Existing data directories are upgraded in place through additive SQLite migrations.

## Testing

```sh
# Native domain/integration tests (21 tests)
blood check
blood lint src
blood test

# Build release binary
blood build bdrive.main --release -o build/bdrive

# API E2E (125 assertions) against a fresh server on port 18090
BDRIVE_PORT=18090 BDRIVE_DATA_DIR=./tmp-api-data BDRIVE_WEB_DIR=./web ./build/bdrive &
node tests/api_e2e.mjs http://127.0.0.1:18090

# Transfer protocol E2E (42 assertions) against another fresh server on port 18091
BDRIVE_PORT=18091 BDRIVE_DATA_DIR=./tmp-transfer-data BDRIVE_WEB_DIR=./web ./build/bdrive &
node tests/transfer_e2e.mjs http://127.0.0.1:18091

# CLI E2E (26 checks; self-boots the binary)
node tests/cli_e2e.mjs --binary build/bdrive

# Browser E2E and advanced browser E2E
python -m pip install -r tests/requirements.txt
python -m playwright install chromium
python tests/e2e_browser.py
python tests/e2e_advanced.py

# Sustained mixed-load stress test
node tests/stress.mjs --duration 12 --workers 12 --seed-items 120 --max-rss-mib 192
```

On Windows use `build\bdrive.exe` instead of `./build/bdrive`. Run Blood commands through
`.\scripts\blood.ps1` (for example `.\scripts\blood.ps1 test`, or
`powershell -ExecutionPolicy Bypass -File .\scripts\blood.ps1 test` if script execution is
blocked); it handles the platform-specific `package.lock` hashes for Blood 0.0.19. CI runs the
same quality gates on Linux, including API/transfer/CLI/stress/browser tests and a Docker
build/health smoke test; see [.github/workflows/ci.yml](.github/workflows/ci.yml).

## Performance and footprint

All figures below are measured on the stated hardware; raw JSON and methodology are in [docs/BENCHMARKS.md](docs/BENCHMARKS.md) and [docs/benchmarks](docs/benchmarks/). No theoretical or extrapolated throughput is presented as measured data.

**Measured on:** Intel Core i5-8400 (6 cores/6 threads, 2.80 GHz), 7.89 GiB RAM, Windows 10 Pro 19045, local filesystem, loopback HTTP; Blood 0.0.19, Node 25.2.1, Chromium 145 under 4x CPU throttling for web measurements. Server figures are medians of three fresh runs (1000-item seeded directory, 1/16/64 MiB files).

| Area | Measured result |
|---|---|
| Deploy payload | Native binary **6.76 MiB** (7,084,544 bytes); web assets **0.45 MiB** (31 files); total **7.20 MiB** |
| Idle resources | **8.71 MiB** RSS, **0.000 s** CPU over 5.40 s (0%) |
| Peak memory under load | **27.9 MiB** peak RSS after Argon2id setup/1 MiB upload and under sustained stress; stress final RSS **13.2 MiB** |
| Server CPU under stress | **9.109 s** over 13.68 s elapsed (~66.6% of one core) |
| Upload speed (sequential) | 1 MiB: **7.46 MiB/s**; 16 MiB: **46.73 MiB/s**; 64 MiB: **49.22 MiB/s** |
| Upload speed (Cloudflare parallel, 512 KiB chunks, 4 workers) | 64 MiB: **26.99 MiB/s** |
| Download speed (2 MiB Range windows) | 1 MiB: **108.08 MiB/s**; 16 MiB: **128.38 MiB/s**; 64 MiB: **121.88 MiB/s** |
| API latency, 1000-item directory | List p50/p95/p99 **6.21 / 6.90 / 6.90 ms**; search **3.90 / 4.37 / 4.37 ms**; health **0.24 / 0.28 / 0.28 ms**; Range 206 **2.14 / 2.97 / 2.97 ms** |
| Concurrent clients | 12 concurrent 1000-item listing requests: **190.06 req/s**, 0.063 s wall; sustained stress (12 mixed workers): **2,406 operations in 12.16 s**, 0 server 5xx, integrity and cleanup checks passed |
| Web client (4x CPU throttle) | Sign-in LCP **264 ms**, CLS **0**, TBT **26 ms**; Drive boot LCP **388 ms**, TBT **99 ms**, app ready **609 ms**; 500-item folder navigation p50/p95 **133.1 / 211.1 ms** with **22 rows / 779 DOM nodes / 4.05 MiB JS heap**; cached back-navigation **94.0 ms** with 0 `/api/files` requests |

**Theoretical limits vs. measurements:** BDrive runs a single-threaded reactor, so server CPU usage above roughly one core is not expected; measured stress CPU was ~66.6% of one core. Local loopback measurements exclude TLS termination, WAN latency and Cloudflare network overhead, so deployed throughput will depend on the proxy, disk and network. No end-to-end multi-node or clustered benchmark is claimed because BDrive is single-node.

## Project layout

```text
src/                 Blood backend (HTTP API, auth, storage, uploads, archives, CLI)
web/                 Browser client (ES modules, CSS, static assets)
deploy/              Caddyfile, systemd unit, env example, cloudflared example
scripts/             Build, packaging, benchmark, web benchmark and footprint tools
tests/               Native/API/transfer/CLI/browser/stress tests and requirements.txt
docs/                Architecture, API, deployment, security, build, benchmarks, releases, ADRs
assets/              Brand and platform asset pack
.github/             CI/release workflows and issue/PR templates
Dockerfile           Multi-stage production image
docker-compose.yml   BDrive + Caddy with automatic HTTPS
package.blood        Blood manifest; package.lock pins dependencies
```

## Documentation

- [Architecture](docs/ARCHITECTURE.md) and [Architecture Decision Records](docs/adr/README.md)
- [REST API](docs/API.md)
- [Deployment, backups and Cloudflare Tunnel](docs/DEPLOYMENT.md)
- [Security policy](SECURITY.md) and [security controls/threat model](docs/SECURITY.md)
- [Building from source](docs/BUILD.md), [benchmarks](docs/BENCHMARKS.md), [releases](docs/RELEASES.md)
- [Contributing](CONTRIBUTING.md), [third-party notices](THIRD_PARTY_NOTICES.md) and [brand assets](assets/README.md)

## License

No project-level `LICENSE` file has been added yet. Until the copyright holder adds one, no license is granted for reuse or redistribution of BDrive's original source code or brand assets. Blood and third-party dependencies retain their own licenses as listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
