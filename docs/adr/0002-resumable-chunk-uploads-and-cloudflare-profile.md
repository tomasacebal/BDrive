# ADR 0002: Resumable indexed chunk uploads and Cloudflare Tunnel deployment profile

- Status: Accepted
- Date: 2026-12-23

## Context

The HTTP server enforces a bounded request body limit (`BDRIVE_MAX_REQUEST_BYTES`, 1 MiB by
default) and deployments may sit behind reverse proxies such as Caddy or Cloudflare Tunnel.
Large files, unreliable networks and limit-enforcing proxies require uploads to be split into
small requests, retried safely, and recoverable after a page reload without exposing chunk
management to end users. Cloudflare Tunnel adds a deployment mode that should keep every origin
request comfortably below Cloudflare limits while retaining verification and retry behavior.

## Decision

- Use an upload session (`upload_sessions`) with a fixed `chunk_size`, `chunk_count` and staging
  blob, plus one row per received chunk in `upload_chunks` keyed by `(upload_id, chunk_index)`.
- Accept chunks by index (`?index=K`) in any order and concurrently. Validate ownership, index
  bounds, exact expected chunk length and optional `X-BDrive-Chunk-SHA256`; always compute and
  store the actual chunk SHA-256. Identical retries are idempotent and conflicting bytes at a
  stored index return 409. Keep `?offset=N` as a compatibility mapping to the same slot model.
- Make initialization idempotent with an actor-scoped `client_key`. On completion, run a write
  transaction that verifies all chunks, streams the staging blob to verify every chunk hash and
  the whole-file SHA-256, re-checks ACL/quota, appends the file/version and records completion.
  Repeated completion returns the original result.
- Expire abandoned sessions after 24 hours and clean them at startup, opportunistically and on
  the 60-second server tick; completed blobs are never deleted by upload cleanup.
- Persist pending upload sessions and the file Blob in IndexedDB in the browser. On startup,
  restore pending uploads and upload only missing chunks with bounded parallel workers,
  exponential backoff with jitter, and per-chunk verification.
- Provide two transfer profiles: Standard (768 KiB chunks, two parallel chunks, three retries)
  and Cloudflare Tunnel (512 KiB chunks, four parallel chunks, five retries, 500 ms to 8 s
  backoff). Administrators can persist either profile or custom tuning in `settings`.

## Consequences

- Chunking is transparent to users for all file sizes, and interrupted uploads survive network
  errors and page reloads if the browser storage is available.
- The server computes per-chunk hashes at receipt and again during completion verification. This
  adds CPU cost to uploads in exchange for conflict detection and integrity verification.
- Upload state adds SQLite rows and storage for staging blobs until completion or expiry.
- Transfer tuning is exposed through `GET/PATCH /api/settings` and the Settings view; the public
  endpoint reveals limits and deployment metadata but no secrets.
