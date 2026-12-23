# Building BDrive from Source

BDrive targets **Blood 0.0.19**. `package.blood` and `package.lock` pin the Blood packages used
by the server (`sql`, `sql.sqlite`, `http`, `zip` and their transitive packages).

## Prerequisites

| Platform | Requirements |
|---|---|
| Linux x86-64 | Blood 0.0.19 archive with matching `std-store`, Clang 16+, glibc 2.27+, x86-64-v3 CPU (AVX2) |
| Linux arm64 | Blood 0.0.19 `linux-arm64` archive with matching `std-store`, Clang 16+, glibc 2.27+, Armv8.2 with dot product |
| macOS | Blood 0.0.19 `macos-arm64` archive, macOS 15+ on Apple Silicon, Xcode command line tools |
| Windows (experimental) | Blood 0.0.19 Windows ZIP, LLVM/Clang 16+, Visual Studio 2022 C++ Build Tools and Windows SDK, `lld-link` on PATH, PowerShell 5.1+ |

Keep the `blood` executable and its `std-store/` directory together. Release archives and
checksums are listed in the [Blood repository](https://github.com/anomalyco/blood).

## Build

Linux / macOS:

```sh
export PATH="$HOME/.local/blood:$PATH"   # or the directory containing blood
export BLOOD_CC=clang                    # optional if Clang is auto-detected
blood pkg fetch
blood build bdrive.main --release -o build/bdrive
```

Windows PowerShell:

```powershell
.\scripts\blood.ps1 pkg fetch
.\scripts\blood.ps1 build bdrive.main --release -o build\bdrive.exe
```

`scripts/blood.ps1` configures standard Blood/LLVM paths when present and runs commands with
Windows-compatible package hashes (see [Windows experimental notes](#windows-experimental-notes)).
`scripts/build.ps1` wraps fetch and build for convenience; `scripts/build.sh` does the same on
Linux/macOS. The build needs network access once for `blood pkg fetch`; afterwards `.blood/pkgs`
is cached locally. `web/` is not compiled and ships beside the executable.

## Run

```sh
BDRIVE_DATA_DIR=./data BDRIVE_WEB_DIR=./web BDRIVE_PORT=8080 ./build/bdrive
```

Or configure a deployment with the CLI:

```sh
./build/bdrive setup --port 8080 --url http://127.0.0.1:8080 --tunnel none
./build/bdrive serve --config bdrive.env
```

On Windows use `build\bdrive.exe` and the equivalent PowerShell syntax.

## Tests and quality gates

CI runs these checks on every push to `main` and every pull request; see
[.github/workflows/ci.yml](../.github/workflows/ci.yml).

```sh
blood check                  # type/ownership/effects verification
blood lint src               # lint application sources (exit 0 required)
blood test                   # 21 native domain/integration tests
blood build bdrive.main --release -o build/bdrive
```

End-to-end, browser, stress and measurement scripts:

```sh
# REST API E2E (125 assertions) against a fresh server on port 18090
BDRIVE_PORT=18090 BDRIVE_DATA_DIR=./tmp-api-data BDRIVE_WEB_DIR=./web ./build/bdrive &
node tests/api_e2e.mjs http://127.0.0.1:18090

# Transfer protocol E2E (42 assertions) against another fresh server on port 18091
BDRIVE_PORT=18091 BDRIVE_DATA_DIR=./tmp-transfer-data BDRIVE_WEB_DIR=./web ./build/bdrive &
node tests/transfer_e2e.mjs http://127.0.0.1:18091

# Native CLI E2E (26 checks; self-boots the binary)
node tests/cli_e2e.mjs --binary build/bdrive

# Browser suites (test-only Python dependency pinned in tests/requirements.txt)
python -m pip install -r tests/requirements.txt
python -m playwright install chromium
python tests/e2e_browser.py
python tests/e2e_advanced.py

# Sustained mixed-load stress test (self-boots the binary)
node tests/stress.mjs --duration 12 --workers 12 --seed-items 120 --max-rss-mib 192

# Measurements
node scripts/benchmark.mjs --binary build/bdrive --label current --dir-items 1000 --iterations 15
python scripts/benchmark_web.py --binary build/bdrive --label current --dir-items 500
node scripts/measure-footprint.mjs --json-out docs/benchmarks/footprint-current.json
```

On Windows use `build\bdrive.exe`, run `node tests/cli_e2e.mjs` without `--binary` (it defaults
to `build\bdrive.exe`), and prefix the Blood commands above with `.\scripts\blood.ps1`
(for example `.\scripts\blood.ps1 check` and `.\scripts\blood.ps1 test`).

Why `blood lint src`: the unfiltered `blood lint` command also reports advice diagnostics from
pinned third-party Blood packages. `blood lint src` checks BDrive's own sources and exits zero.
`blood-lint.json` intentionally allows only `silent_catch` (central HTTP error boundary/startup
cleanup) and `swappable_str_params` (admin user-creation request shape).

## Packaging a release

```powershell
./scripts/build.ps1
./scripts/package-release.ps1 -Version 0.1.0
```

The script writes to `dist/release/v<version>/`:

- `bdrive-<version>-windows-x86_64.zip`: binary, `web/`, `deploy/`, `docs/`, `third_party/` and project documents;
- `bdrive-<version>-web.zip`: drop-in `web/` assets;
- `SHA256SUMS.txt`: SHA-256 checksums.

On tags matching `v*`, [.github/workflows/release.yml](../.github/workflows/release.yml) builds
a Linux x86-64 binary with Blood 0.0.19 and uploads Linux/web archives and checksums to the
GitHub release. GitHub source archives are generated automatically. See
[RELEASES.md](RELEASES.md) for release notes and artifact details.

## Windows experimental notes

- Blood for Windows is experimental in 0.0.19. Builds need Clang, `lld-link`, MSVC libraries and
  the Windows SDK. Setting `BLOOD_CC` to the full path of `clang.exe` avoids PATH issues.
- **Cross-platform `package.lock` hashes:** Blood 0.0.19 includes POSIX executable bits in
  package tree hashes. `package.lock` stores the Linux/POSIX-canonical hashes so Docker, CI and
  Linux builds work with plain `blood pkg fetch`. Windows cannot represent POSIX executable bits,
  so `scripts/blood.ps1` temporarily swaps the two affected package hashes (`bsqlite` and `http`)
  while Blood runs and restores `package.lock` in a `finally` block. Use
  `powershell -ExecutionPolicy Bypass -File .\scripts\build.ps1` (or `.\scripts\blood.ps1 ...`)
  if local script execution is disabled.
- **Stale bundled std-store workaround:** some Windows 0.0.19 archives were assembled with a
  std-store slightly older than the public `v0.0.19` package sources (for example
  `std.url.View` vs `std.url.UrlView`). If `blood test` or `blood build` reports an
  `unbound_name` in `.blood/pkgs/.../client/*.blood`, build a matching std-store from the
  matching Blood source checkout and point `BLOOD_STD_STORE` at it:

  ```powershell
  git clone --depth 1 --branch v0.0.19 https://github.com/anomalyco/blood.git C:\src\blood
  Push-Location C:\src\blood
  blood build --std-store C:\src\blood-stdstore
  Pop-Location
  $env:BLOOD_STD_STORE = "C:\src\blood-stdstore"
  Remove-Item -Recurse -Force .blood\pkgs
  .\scripts\blood.ps1 pkg fetch
  .\scripts\blood.ps1 test
  ```

  Linux/macOS release archives include a matching std-store. `.gitignore` excludes `.blood/`
  and build outputs, so the workaround never changes committed files.

## Dependencies and reproducible builds

- `package.lock` pins the Blood package repository commit and content hashes (Linux/POSIX
  canonical form). Do not edit `.blood/pkgs` or `package.lock` manually; use `blood pkg update`
  deliberately, regenerate hashes on Linux, and re-run all gates.
- The Dockerfile, CI and release workflow download Blood `0.0.19` and verify its SHA-256 before
  extracting it.
- There are no runtime dependencies outside the compiled binary and static `web/` files. The
  only test dependency is Playwright, pinned in `tests/requirements.txt`; it is not shipped in
  release archives.
- Existing data directories are upgraded in place by additive SQLite migrations. Schema changes
  must keep `SCHEMA_SQL` and row structs in `src/db.blood` consistent and include a migration test.
