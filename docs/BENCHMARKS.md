# BDrive Benchmarks and Resource Measurements

This document records standalone measurements of BDrive. It does not compare BDrive to other
languages, runtimes or applications. All values are measured on the hardware and software below
unless explicitly identified as a theoretical limit or expectation.

## Test environment

| Component | Specification |
|---|---|
| CPU | Intel Core i5-8400 @ 2.80 GHz (6 cores / 6 threads) |
| Memory | 7.89 GiB usable RAM |
| OS / filesystem | Windows 10 Pro build 19045, local filesystem |
| Network path | Loopback HTTP on `127.0.0.1` |
| BDrive | Version 0.1.0, Blood 0.0.19 release build |
| Node.js (measurement harness) | v25.2.1 |
| Python (browser harness) | 3.14.0 |
| Playwright / Chromium | Playwright 1.58.0 / Chromium 145.0.7632.6 |

## Measurement policy

- Server throughput and API latency are reported as the median of **three fresh runs** on a new
  data directory. Raw runs are stored in `docs/benchmarks/`.
- Web measurements are the median of three fresh runs under **4x CPU throttling** with a
  1280x800 viewport, emulating a slow client CPU.
- The stress test is one reproducible run of 12 seconds; its exact counts and timings are in
  `docs/benchmarks/stress-current.json`.
- Latencies are wall-clock client measurements and include request queueing, server handling and
  response transfer on loopback. `p50`, `p95` and `p99` are nearest-rank percentiles.
- These are single-node lab measurements. TLS termination, WAN latency, proxy overhead, other
  processes and different storage hardware will change deployed results.
- No theoretical or extrapolated figure is presented as a measured result. Theoretical
  expectations are explicitly marked at the end of this document.

## Server benchmark

Command:

```sh
node scripts/benchmark.mjs --binary build/bdrive.exe --label current --dir-items 1000 --iterations 15 --json-out docs/benchmarks/server-current-run1.json
# repeated for server-current-run2.json and server-current-run3.json
```

Workload per run: boot a fresh server; create 1,000 folders inside one directory; upload
1 MiB, 16 MiB and 64 MiB random files with sequential 768 KiB chunks; download them in 2 MiB
Range windows; run 15 sequential latency samples per API; issue 12 concurrent 1,000-item
directory listing requests; record server CPU/RSS through the OS process table. The current
server uses the standard profile for sequential uploads and switches to the Cloudflare profile
for one 64 MiB parallel upload (512 KiB chunks, four chunk workers, per-chunk SHA-256).

Raw data: [run 1](benchmarks/server-current-run1.json),
[run 2](benchmarks/server-current-run2.json), [run 3](benchmarks/server-current-run3.json).

### Transfer throughput (measured medians)

| Workload | Median throughput |
|---|---:|
| Upload 1 MiB (sequential) | 7.46 MiB/s |
| Upload 16 MiB (sequential) | 46.73 MiB/s |
| Upload 64 MiB (sequential) | 49.22 MiB/s |
| Upload 64 MiB (Cloudflare parallel: 512 KiB x 128 chunks, 4 workers) | 26.99 MiB/s |
| Download 1 MiB (2 MiB Range windows) | 108.08 MiB/s |
| Download 16 MiB | 128.38 MiB/s |
| Download 64 MiB | 121.88 MiB/s |
| Download 64 MiB after parallel upload | 125.98 MiB/s |

The 1 MiB upload has a larger fixed component of SHA-256 verification and SQLite completion work
relative to its size. The parallel Cloudflare profile adds per-chunk hashing and multiple
request round trips on loopback; its purpose is bounded proxy-compatible chunks with retries,
resumability and integrity verification.

### API request latency (measured medians, 15 samples per run)

| Operation | p50 | p95 | p99 |
|---|---:|---:|---:|
| List folder with 1,000 items (`GET /api/files?parent_id=...`) | 6.21 ms | 6.90 ms | 6.90 ms |
| Search 1,000 items (`GET /api/search?q=item-0500`) | 3.90 ms | 4.37 ms | 4.37 ms |
| Root listing (`GET /api/files?view=my`) | 2.88 ms | 3.24 ms | 3.24 ms |
| Session info (`GET /api/me`) | 2.11 ms | 2.33 ms | 2.33 ms |
| Health (`GET /api/health`) | 0.24 ms | 0.28 ms | 0.28 ms |
| Range content request (`Range: bytes=0-65535`) | 2.14 ms | 2.97 ms | 2.97 ms |

### Concurrent clients and server resources

| Metric | Measured result |
|---|---:|
| 12 concurrent authenticated clients listing a 1,000-item folder | 190.06 req/s; 0.063 s total wall time |
| Peak server RSS during benchmark | 27.8 MiB |
| Final server RSS after benchmark | 16.3 MiB |
| Server CPU time consumed across seed + benchmark workloads | 6.125 s |

## Sustained mixed-load stress test

Command:

```sh
node tests/stress.mjs --duration 12 --workers 12 --seed-items 120 --max-rss-mib 192 --json-out docs/benchmarks/stress-current.json
```

Workload: the test boots a fresh server, seeds 120 folders, then runs 12 concurrent workers for
12 seconds (3 upload, 3 download, 3 directory-list, 3 search) in Cloudflare profile mode.
Uploads rotate through 16 KiB, 128 KiB, 512 KiB and 1.5 MiB files with per-chunk and whole-file
SHA-256 verification. Downloads verify full-file SHA-256 over 2 MiB Range windows and periodically
verify `206` Range responses. After load it tests conflicting chunk races, five concurrent
identical completions, expected 4xx validation paths and abandoned-upload cleanup. It fails on any
5xx, integrity mismatch, missing/duplicate file, leaked session/blob, or memory/CPU bound
violation.

Raw data: [stress-current.json](benchmarks/stress-current.json).

| Metric | Measured result |
|---|---:|
| Load duration / tracked HTTP operations | 12.16 s / 2,406 |
| Uploaded files / uploaded chunks / completed files in folder | 123 / 187 / 124 expected and present |
| Full downloads verified / verified `206` ranges | 489 / 164 |
| Directory listings / searches | 667 / 649 |
| HTTP 5xx / unexpected errors | 0 / 0 |
| Duplicate names / missing files | 0 / 0 |
| Chunk conflict race | `[200, 409]` |
| Concurrent identical completion race | five `201`, one file id |
| Validation paths | `409`, `404`, `400`, `401` as expected |
| Abandoned upload cleanup | active before abort `true`; abort `204`; status after `404`; active remaining `0`; blobs `124 -> 124` |
| Peak RSS / final RSS | 27.9 MiB / 13.2 MiB |
| Server CPU / elapsed / utilization | 9.109 s / 13.68 s / 66.6% of one core |

Stress-test request latency:

| Operation | p50 | p95 | p99 | Max |
|---|---:|---:|---:|---:|
| Upload init (123 samples) | 62.28 ms | 144.08 ms | 255.13 ms | 290.94 ms |
| Upload chunk (187 samples) | 114.53 ms | 261.46 ms | 379.25 ms | 409.23 ms |
| Upload completion (123 samples) | 48.39 ms | 154.17 ms | 262.94 ms | 314.33 ms |
| Download window (489 samples) | 42.14 ms | 129.25 ms | 285.65 ms | 301.03 ms |
| Directory list (667 samples) | 41.78 ms | 133.96 ms | 257.39 ms | 313.95 ms |
| Search (649 samples) | 43.14 ms | 134.07 ms | 250.00 ms | 296.23 ms |
| Range 206 (164 samples) | 36.42 ms | 111.67 ms | 244.95 ms | 277.64 ms |

## Web client measurements

Command:

```sh
python scripts/benchmark_web.py --binary build/bdrive.exe --label current-run1 --dir-items 500 --json-out docs/benchmarks/web-current-run1.json
# repeated for web-current-run2.json and web-current-run3.json
```

Methodology: headless Chromium with 4x CPU throttling, fresh server and fresh browser context.
The script measures the sign-in page, returning-user Drive boot, navigation to a 500-item folder,
12 row-selection interactions, sort toggle, list/grid toggle, and cached back-navigation.
Core Web Vitals are collected with `PerformanceObserver` (LCP, CLS, TBT from long tasks).

Raw data: [run 1](benchmarks/web-current-run1.json),
[run 2](benchmarks/web-current-run2.json), [run 3](benchmarks/web-current-run3.json).

| Metric (median of three runs) | Result |
|---|---:|
| Sign-in page LCP / CLS / TBT | 264 ms / 0 / 26 ms |
| Returning Drive boot LCP / CLS / TBT | 388 ms / 0 / 99 ms |
| Drive app ready after navigation | 609.3 ms |
| 500-item folder navigation p50 / p95 | 133.1 ms / 211.1 ms |
| Rendered rows / DOM nodes / JS heap | 22 / 779 / 4.05 MiB |
| Row selection interaction p50 / p95 | 40.5 ms / 47.2 ms |
| Sort toggle / grid toggle | 81.8 ms / 109.6 ms |
| Virtual grid cards rendered | 28 |
| Cached back-navigation / `/api/files` requests | 94.0 ms / 0 |

## Footprint and disk usage

Command:

```sh
node scripts/measure-footprint.mjs --json-out docs/benchmarks/footprint-current.json
```

Raw data: [footprint-current.json](benchmarks/footprint-current.json).

| Item | Measured value |
|---|---:|
| Native server binary (`build/bdrive.exe`) | 7,084,544 bytes = 6.76 MiB (7.08 MB decimal) |
| Web assets (31 files) | 466,906 bytes = 0.45 MiB |
| — JavaScript (10 files) | 261,551 bytes |
| — CSS (`styles.css`) | 65,493 bytes |
| — static branding/icons/manifest | 138,659 bytes |
| — `index.html` | 1,203 bytes |
| Total deploy payload (binary + web) | 7,551,450 bytes = 7.20 MiB |
| Idle RSS / peak RSS after startup | 8.71 MiB / 8.81 MiB |
| Idle CPU over 5.40 s window | 0.000 s (0%) |
| Peak RSS after admin setup (Argon2id) and 1 MiB upload | 27.88 MiB |
| Fresh initialized data directory | 428,488 bytes = 418.4 KiB (SQLite DB + WAL) |
| Data directory after one 1 MiB upload | 1,584,184 bytes = 1,547.1 KiB |
| Disk growth for that upload | 1,155,696 bytes = 1.10 MiB (1 MiB blob + SQLite/WAL rows) |
| Blob bytes for the 1 MiB file | 1,048,576 bytes |

The idle process is about 8.7 MiB resident. The higher peak around 27.9 MiB coincides with
Argon2id password hashing (19,456 KiB memory parameter) during administrator setup and with load;
RSS returns toward baseline afterward.

## Measured results vs. theoretical limits

- BDrive's HTTP reactor is single-threaded. CPU utilization above roughly one core is not
  expected; the stress test measured ~66.6% of one core. This is an architectural bound, not a
  benchmark result for multi-core throughput.
- Loopback measurements isolate server and browser behavior. Throughput across a real TLS proxy,
  Cloudflare Tunnel or WAN link is not measured here and will be lower or variable; no
  end-to-end WAN throughput number is claimed.
- Local disk caching and loopback transfer can make repeated download throughput higher than
  cold-storage performance; make no assumption that these numbers hold on network filesystems or
  slow disks.
- The Docker runtime image size is not measured in this environment because Docker is not
  installed. The application payload added to a base image is the measured 7.20 MiB deploy
  payload.
- BDrive is a single-node application; no clustered or multi-node benchmark is claimed.

## Reproduce all measurements

```sh
node scripts/benchmark.mjs --binary build/bdrive.exe --label current --dir-items 1000 --iterations 15 --json-out docs/benchmarks/server-current-run1.json
python scripts/benchmark_web.py --binary build/bdrive.exe --label current-run1 --dir-items 500 --json-out docs/benchmarks/web-current-run1.json
node tests/stress.mjs --duration 12 --workers 12 --seed-items 120 --max-rss-mib 192 --json-out docs/benchmarks/stress-current.json
node scripts/measure-footprint.mjs --json-out docs/benchmarks/footprint-current.json
```

Run the server and web commands three times with distinct output names to reproduce the
three-run medians.
