# Building BDrive from Source

BDrive targets **Blood 0.0.19**. The manifest (`package.blood`) and lockfile (`package.lock`) pin the `sql`, `sql.sqlite`, `http` and `zip` packages fetched from the Blood repository at the release tag.

## Prerequisites

| Platform | Requirements |
|---|---|
| Linux x86-64 | Blood 0.0.19 archive + its bundled `std-store`, Clang 16+, glibc 2.27+, x86-64-v3 CPU (AVX2). |
| Linux arm64 | Blood 0.0.19 `linux-arm64` archive + std-store, Clang 16+, glibc 2.27+, Armv8.2 with dot product. |
| macOS | Blood 0.0.19 `macos-arm64` archive, macOS 15+ on Apple Silicon, Xcode command line tools. |
| Windows (experimental) | Blood 0.0.19 Windows ZIP, LLVM/Clang 16+, Visual Studio 2022 C++ Build Tools + Windows SDK, `lld-link` on PATH, PowerShell 5.1+. |

The Blood release archive contains the `blood` executable and a precompiled `std-store/`; keep them together. Install instructions and checksums are in the [Blood repository](https://github.com/anomalyco/blood).

## Build

```sh
# Linux / macOS
export PATH="$HOME/.local/blood:$PATH"   # or wherever Blood is installed
export BLOOD_CC=clang                    # if clang is not auto-detected
blood pkg fetch
blood build bdrive.main --release -o build/bdrive
```

```powershell
# Windows
$env:PATH = "$env:LOCALAPPDATA\Programs\Blood\bin;$env:PATH"
$env:BLOOD_CC = "$env:LOCALAPPDATA\Programs\LLVM-21.1.8\bin\clang.exe"
blood pkg fetch
blood build bdrive.main --release -o build\bdrive.exe
```

Helper scripts: `scripts/build.sh`, `scripts/build.ps1`, `scripts/dev.ps1`.

The build needs network access once for `blood pkg fetch`; afterwards `.blood/pkgs` is cached locally. `web/` is not compiled and ships beside the executable.

## Run

```sh
BDRIVE_DATA_DIR=./data BDRIVE_WEB_DIR=./web BDRIVE_PORT=8080 ./build/bdrive
# open http://127.0.0.1:8080
```

Windows:

```powershell
$env:BDRIVE_DATA_DIR = "data"; $env:BDRIVE_WEB_DIR = "web"; $env:BDRIVE_PORT = "8080"
.\build\bdrive.exe
```

## Tests and quality gates

```sh
blood test                    # Blood unit + integration tests (native engine)
blood check                   # type/ownership/effects verification
blood lint                    # style and naming lints
```

End-to-end and performance scripts:

```sh
# REST API end-to-end tests against a fresh instance
node tests/api_e2e.mjs http://127.0.0.1:8080

# Resumable/parallel transfer protocol end-to-end tests against a fresh instance
node tests/transfer_e2e.mjs http://127.0.0.1:8080

# Browser E2E (Python 3 + Playwright with Chromium installed)
python tests/e2e_browser.py

# Advanced browser E2E: Settings, virtualization, cache and reload-resumable uploads
python tests/e2e_advanced.py

# Reproducible performance benchmark (server throughput, latency, concurrency, resources)
node scripts/benchmark.mjs --binary build/bdrive.exe --label current --json-out bench-current.json

# Web benchmark: Core Web Vitals, large-directory rendering and interactions (4x CPU throttle)
python scripts/benchmark_web.py --binary build/bdrive.exe --label current --json-out web-current.json

# Native CLI test (setup, generated password, env/cloudflared files, serve --config, auto ./bdrive.env)
node tests/cli_e2e.mjs

# Sustained mixed-load stress test (self-boots the binary; checks 5xx, integrity, RSS/CPU, cleanup)
node tests/stress.mjs --duration 12 --workers 12 --seed-items 120 --max-rss-mib 192 --json-out docs/benchmarks/stress-current.json

# Footprint measurement (binary/web size, idle RSS/CPU, disk overhead)
node scripts/measure-footprint.mjs --json-out docs/benchmarks/footprint-current.json
```

The browser tests create a temporary data directory, start the built binary on a free port, and drive Chromium through setup, uploads, previews, editing, versions, sharing, public links, admin user management, trash, mobile layout, Settings/Cloudflare mode, virtualized large folders and reload-resumable uploads.

## Windows experimental notes

- Blood for Windows is experimental in 0.0.19. Native builds require Clang, `lld-link`, MSVC libraries and the Windows SDK. Setting `BLOOD_CC` to the full path of `clang.exe` avoids PATH discovery issues.
- **Stale bundled std-store workaround:** some Windows 0.0.19 archives were assembled with a std-store slightly older than the public `v0.0.19` package sources (for example `std.url.View` vs `std.url.UrlView`). If `blood test`/`blood build` reports an `unbound_name` inside `.blood/pkgs/.../client/*.blood` such as `std.url.UrlView`, build a matching std-store from the matching Blood source checkout and point `BLOOD_STD_STORE` at it:

  ```powershell
  git clone --depth 1 --branch v0.0.19 https://github.com/anomalyco/blood.git C:\src\blood
  Push-Location C:\src\blood
  blood build --std-store C:\src\blood-stdstore
  Pop-Location
  $env:BLOOD_STD_STORE = "C:\src\blood-stdstore"
  Remove-Item -Recurse -Force .blood\pkgs   # let the next command remount packages
  blood pkg fetch
  blood test
  ```

  The official Linux/macOS release archives include a matching std-store and do not need this step. The repository's `.gitignore` excludes `.blood/` and build outputs, so the workaround never changes source or committed dependencies.

## Packaging a release

```powershell
./scripts/build.ps1
./scripts/package-release.ps1 -Version 0.1.0
```

The packaging script creates `bdrive-<version>-windows-x86_64.zip`, `bdrive-<version>-web.zip` and `SHA256SUMS.txt` under `dist/release/v<version>/`. See [RELEASES.md](RELEASES.md) for the release checklist and notes.

## Reproducibility and dependencies

- `package.lock` pins the Blood package repository commit and content hashes. Do not edit `.blood/pkgs` or `package.lock` manually; run `blood pkg update` deliberately if you intend to move to a newer Blood revision, and re-run the full test suite.
- The Dockerfile verifies the Blood release archive SHA-256 before extracting it.
- There are no npm, PyPI or other runtime dependencies in the shipped application. The Playwright Python package is needed only to run the optional browser E2E test.

## Project hygiene

- Keep `src/*.blood` modules focused; domain logic belongs in `files.blood`, `shares.blood`, `uploads.blood`, `archives.blood`, `auth.blood`, `access.blood`, `users.blood`, `storage.blood`, `db.blood` and `util.blood`.
- Frontend code is plain ES modules under `web/`; no build step is required and no inline script or remote asset may be introduced (the CSP forbids it).
- After changing the schema, update `SCHEMA_SQL` and row structs in `db.blood`; migrations should remain additive and idempotent for existing data directories.
- After changing API routes, update `docs/API.md` and the route id constants in `api.blood`.
- `blood-lint.json` intentionally allows two rules: `silent_catch` (the central HTTP error boundary in `dispatch_api` and startup cleanup log failures and return generic responses without leaking internals) and `swappable_str_params` (the admin user-creation helper mirrors the typed API request fields). All other lint advice and warnings should stay clean.
