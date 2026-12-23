# BDrive Footprint and Resource Usage

Measured on the final `build/bdrive.exe` release binary. Raw data: [docs/benchmarks/footprint-current.json](benchmarks/footprint-current.json).

## Measured hardware and software

- Intel Core i5-8400 CPU @ 2.80 GHz (6 cores / 6 threads), 7.89 GiB RAM, Windows 10 Pro build 19045, local filesystem.
- Blood `0.0.19`, Node `v25.2.1` (measurement harness only; BDrive has no Node runtime dependency).

## Executable and deploy payload

| Item | Size |
|---|---:|
| Native server binary (`build/bdrive.exe`) | 7,084,544 bytes = **6.76 MiB** (7.08 MB decimal) |
| Web client assets (31 files) | 466,665 bytes = **0.45 MiB** |
| — JavaScript modules (10 files) | 261,521 bytes |
| — CSS (`styles.css`) | 65,282 bytes |
| — Static branding/icons/manifest | 138,659 bytes |
| — `index.html` | 1,203 bytes |
| **Total deploy payload (binary + web)** | 7,551,209 bytes = **7.20 MiB** |

The server is a single native Blood executable with embedded SQLite through the pinned Blood packages; there is no separately installed database, Node.js runtime, npm dependency tree, external CDN or reverse-proxy framework required at the application layer. The Docker runtime image size was not measured in this environment because Docker is not installed; it adds the minimal Ubuntu runtime packages on top of this 7.20 MiB payload.

## Runtime memory and CPU

Measured with `node scripts/measure-footprint.mjs --json-out docs/benchmarks/footprint-current.json` on a fresh data directory. `scripts/measure-footprint.mjs` starts the released binary, waits for health, samples idle for 5 seconds, creates the administrator, uploads 1 MiB and records process metrics.

| Scenario | RSS / CPU |
|---|---|
| Idle after startup (5.38 s window) | RSS **8.73 MiB**, peak 8.82 MiB, CPU **0.000 s** (0.00%) |
| After first admin setup (Argon2id hashing) / 1 MiB upload | Peak RSS **27.9 MiB** |
| Sustained mixed stress (`tests/stress.mjs`: 12 workers, 12 s) | Peak RSS **27.9 MiB**, final RSS **13.2 MiB**, CPU **9.109 s** over 13.68 s elapsed (~**66.6%** of one core) |
| Baseline vs optimized server benchmark (`scripts/benchmark.mjs`, 3-run median) | Peak RSS **27.8 MiB** (baseline 27.6 MiB), server CPU **6.13 s** (baseline 26.72 s) |

The idle process is about **8.7 MiB** resident. The higher 27-28 MiB peak is dominated by Argon2id password hashing (19,456 KiB memory parameter) during first-run setup/login and by SQLite + upload buffering under load; it does not grow unbounded under the sustained 2,406-request stress run (final RSS drops back to 13.2 MiB).

## Disk usage

| Scenario | Disk footprint |
|---|---|
| Fresh initialized data directory | 418.4 KiB (2 files: `bdrive.db` 4 KiB + WAL; SQLite metadata/log) |
| After one 1 MiB upload | 1,547.1 KiB total; growth **1,155,696 bytes (~1.10 MiB)** |
| — Blob content for the 1 MiB file | 1,048,576 bytes (exactly file size) |
| — SQLite database / WAL / rows overhead | ~104 KiB growth for that upload |
| Empty blob overhead | none: blobs are stored once per immutable version; deleted content frees blobs |

Disk usage grows linearly with stored immutable versions (one blob per version plus SQLite version/file rows). In-progress uploads reserve a staging blob of the declared size until completion or cleanup; expired sessions (24 h TTL) are reaped automatically by the 60-second server tick.

## Reproduce

```sh
node scripts/measure-footprint.mjs --json-out docs/benchmarks/footprint-current.json
node tests/stress.mjs --duration 12 --workers 12 --seed-items 120 --max-rss-mib 192 --json-out docs/benchmarks/stress-current.json
node scripts/benchmark.mjs --binary build/bdrive.exe --label current --dir-items 1000 --iterations 15 --json-out docs/benchmarks/server-current.json
```
