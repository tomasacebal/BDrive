# Contributing to BDrive

BDrive is a native file-storage server written in Blood with a dependency-free ES-module web
client. Contributions that improve correctness, security, documentation, tests, performance, or
deployment ergonomics are welcome.

## Before you start

- Read [`README.md`](README.md), [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) and the
  architectural decisions in [`docs/adr/`](docs/adr/).
- For bugs, open an issue with the environment, reproduction steps and observed behavior.
- For security issues, follow [`SECURITY.md`](SECURITY.md) instead of opening a public issue.
- For larger changes, open an issue or draft PR first so the approach can be discussed.

## Development setup

Requirements are Blood 0.0.19, Clang 16+ and (for browser tests) Python 3 with Playwright.
Detailed platform notes, including the Windows `BLOOD_STD_STORE` workaround, are in
[`docs/BUILD.md`](docs/BUILD.md).

```sh
blood pkg fetch
blood check
blood lint src
blood test
blood build bdrive.main --release -o build/bdrive
```

On Windows, build with `./scripts/build.ps1` and use `build/bdrive.exe` in the commands below.
For individual Blood commands on Windows, use `./scripts/blood.ps1 <command>` (for example
`./scripts/blood.ps1 test`): Blood 0.0.19 hashes POSIX executable bits into package trees, so
the wrapper temporarily adapts the two affected package hashes in `package.lock` and restores
the file afterward. If PowerShell blocks local scripts, run
`powershell -ExecutionPolicy Bypass -File .\scripts\blood.ps1 test`.

## Quality gates

Run the checks relevant to your change before opening a pull request. CI runs the same gates on
Linux.

```sh
# Native checks
blood check
blood lint src
blood test
blood build bdrive.main --release -o build/bdrive

# API, transfer and CLI integration suites
node tests/api_e2e.mjs http://127.0.0.1:8090       # against a fresh server on port 8090
node tests/transfer_e2e.mjs http://127.0.0.1:8091  # against another fresh server
node tests/cli_e2e.mjs

# Browser suites (installs test-only Playwright pinned in tests/requirements.txt)
python -m pip install -r tests/requirements.txt
python -m playwright install chromium
python tests/e2e_browser.py
python tests/e2e_advanced.py

# Stress and footprint checks
node tests/stress.mjs
node scripts/measure-footprint.mjs
```

API/transfer tests need a fresh instance; start one with a temporary data directory and
`BDRIVE_PORT=8090 BDRIVE_DATA_DIR=./tmp-test-data BDRIVE_WEB_DIR=./web ./build/bdrive`, then stop
it and remove `./tmp-test-data`.

## Code guidelines

- **Blood backend:** keep modules focused under `src/`; preserve typed `AppErr` error mapping,
  CSRF/origin checks, server-side ACL checks, and additive/idempotent schema migrations in
  `src/db.blood`. Do not concatenate user input into SQL; use the `sql"..."` interpolator.
- **Upload protocol:** keep chunk handling, checksum verification and completion transactional
  and idempotent. Document any wire-protocol change in `docs/API.md` and
  `docs/ARCHITECTURE.md`.
- **Web client:** plain ES modules only, no bundler or runtime dependencies. Build DOM through
  `h()`/`textContent`; never interpolate user data into `innerHTML`. Respect the CSP in
  `docs/SECURITY.md`. No inline scripts or external assets.
- **Configuration and CLI:** keep environment variables documented in `README.md`,
  `docs/DEPLOYMENT.md` and `deploy/bdrive.env.example` in sync. Keep `--help` output accurate.
- **Dependencies:** runtime dependencies are pinned by `package.lock`; avoid adding new runtime
  dependencies. Test-only dependencies go in `tests/requirements.txt` with an exact version.
  Do not edit `.blood/pkgs` or `package.lock` manually.
- **Documentation:** update README/docs for new flags, endpoints, files or behavior. Keep claims
  verifiable and distinguish measured results from expectations.

## Architecture decisions

Significant architectural choices (storage model, protocol, security boundaries, deployment
packaging, cache strategy) should be recorded as short ADRs in [`docs/adr/`](docs/adr/). Use the
template in `docs/adr/README.md` and link new ADRs from relevant docs.

## Commits and pull requests

- Keep pull requests focused and describe the motivation, behavior change and validation run.
- Use clear conventional commit prefixes (`feat:`, `fix:`, `docs:`, `test:`, `chore:`).
- Do not commit generated binaries, benchmark scratch files, `bdrive.env`, `dist/`, SQLite data
  or `tests/screenshots/`; `.gitignore` covers these.
- Update or add regression tests for behavior changes and include command output or a concise
  summary in the PR template.
- Preserve existing data compatibility; schema changes must be additive migrations tested
  against an existing data directory.

## Licensing and third-party material

See [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md). No project-level `LICENSE` file has been
selected yet; do not add or change license terms without maintainer approval. Only submit work
you have the right to contribute, and retain upstream notices for any third-party material.
Brand assets under `assets/` have separate usage notes in [`assets/README.md`](assets/README.md).
