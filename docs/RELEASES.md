# Releases

Release artifacts are produced from a clean checkout of a tagged commit with:

```powershell
./scripts/build.ps1
./scripts/package-release.ps1 -Version 0.1.0
```

The script writes to `dist/release/v<version>/`:

- `bdrive-<version>-windows-x86_64.zip`: `bdrive.exe`, `web/`, `deploy/`, `docs/`, `third_party/` notices and project documents.
- `bdrive-<version>-web.zip`: drop-in `web/` assets only.
- `SHA256SUMS.txt`: SHA-256 checksums for both archives.

On tags matching `v*`, `.github/workflows/release.yml` builds a Linux x86-64 bundle and uploads
Linux/web archives and checksums to the GitHub release. The Windows bundle is currently produced
with the PowerShell packaging script.

GitHub source archives (`.zip` and `.tar.gz`) are generated automatically for each release tag.

## v0.1.0

Initial public release of BDrive, a native self-hosted cloud storage server written in Blood.

### Highlights

- **Native Blood backend and CLI:** `bdrive setup` configures port, host, public URL, Cloudflare Tunnel mode, env file, first administrator with generated password (printed once) and optional Cloudflare ingress config; `bdrive serve` loads `--config`, `BDRIVE_ENV_FILE` or `./bdrive.env`.
- **Resumable, integrity-verified transfers:** configurable chunk sizes (64 KiB to `min(BDRIVE_MAX_REQUEST_BYTES, 4 MiB)`), parallel chunks, per-chunk and whole-file SHA-256 verification, exponential-backoff retries, idempotent init/complete, atomic write transactions, IndexedDB resume after reload and automatic expired-session cleanup.
- **Cloudflare Tunnel profile:** Settings deployment mode with 512 KiB chunks, four parallel chunks, five retries, plus admin-persisted defaults.
- **Optimized web client:** lazy module loading, virtualized list/grid directories, in-place selection updates, 30 s view cache, cache-aware navigation, range-streamed downloads with direct-to-disk support.
- **Performance:** request-scoped AccessCache removes N+1 queries. Measured standalone on the reference environment: 1,000-item directory listing median 6.2 ms, search 3.9 ms, 12 concurrent listing clients 190 req/s, sustained 12-worker stress with zero 5xx and verified integrity/cleanup; see `docs/BENCHMARKS.md` and `docs/benchmarks/`.
- **Footprint:** 7.20 MiB total deploy payload (6.76 MiB native binary + 0.45 MiB web assets); ~8.7 MiB idle RSS, ~27.9 MiB peak RSS under Argon2id/load.
- **Quality:** native tests (21), API E2E (125), transfer E2E (42), CLI E2E (26), browser E2E, advanced browser E2E, sustained stress test and reproducible benchmarks.

### Downloads

- **Windows x86-64 (experimental):** prebuilt `bdrive.exe` with web assets and docs. Unzip and run `bdrive.exe setup` then `bdrive.exe serve --config bdrive.env`.
- **Web assets:** static client files for updating an existing deployment.
- **Source code:** GitHub auto-generated source archives.

Windows is an experimental Blood target; Linux and macOS binaries are built from source using the instructions in `docs/BUILD.md` and the pinned Blood `0.0.19` toolchain. Blood's cryptography is pre-alpha and unaudited; run BDrive behind TLS termination (Caddy/Cloudflare Tunnel) as documented in `docs/SECURITY.md`.
