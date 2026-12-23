# BDrive Architecture

## Overview

BDrive is a single-process, native application. Blood compiles the backend to one executable; the browser client is a set of static ES modules served by that same process. There is no Node.js runtime, bundler, external database service, cache, or CDN in production.

```text
Browser (SPA: app.js, drive.js, preview.js, share.js, admin.js)
   │  same-origin fetch, session cookie, X-BDrive-Request, optional X-BDrive-Share-Token
   ▼
Blood HTTP/1.1 server (pkg/http, http.App)
   │  ApiService: routing, CSRF/origin check, static assets, JSON/errors, security headers
   ├── auth.blood        Argon2id passwords, sessions, principals, throttling
   ├── access.blood      effective_role(ctx, file) and hierarchy rules
   ├── files.blood       browse, mutate, copy, trash, versions, search
   ├── shares.blood      user shares, public/restricted links, public link page data
   ├── uploads.blood     chunked upload sessions
   ├── archives.blood    folder ZIP generation + temporary archives
   ├── users.blood       admin + account self-service + activity feeds
   ├── storage.blood     blob paths, range reads, SHA-256, quota accounting
   ├── db.blood          schema + row types + shared queries
   └── util.blood        validation, MIME, JSON escaping, headers, constants
   │
   ├── SQLite  $BDRIVE_DATA_DIR/bdrive.db   (pkg/sql + pkg/sql/sqlite)
   └── Files   $BDRIVE_DATA_DIR/blobs/<id> and tmp/archives/<id>.zip
```

Blood's `std.sys.Fs` handles blob I/O and `std.time`/`std.sys.Clock` supply timestamps. `std.sys.Random` supplies session, share-link, upload, archive and blob identifiers. `std.crypto` provides Argon2id, SHA-256 and constant-time equality. `pkg/zip` writes folder archives. `pkg/http` provides request parsing, routing and the connection reactor. The native CLI (`src/cli.blood`, `src/cli_setup.blood`, `src/cli_serve.blood`, `src/config_file.blood`) is compiled into the same executable and handles setup, env-file loading and server startup.

Architectural decisions are recorded in [`docs/adr/`](adr/README.md).

## CLI and configuration

`bdrive setup` parses flags, validates paths/URL/tunnel settings, builds an environment overlay, initializes storage and SQLite, creates the first administrator with an Argon2id-hashed generated password, writes env (and optional Cloudflared) files atomically and persists the deployment profile. It refuses already-initialized data directories and existing files without `--force`.

`bdrive serve` (the default command) loads config values from `--config`, `BDRIVE_ENV_FILE` or `./bdrive.env` when present. Config-file values are applied only when the real process environment does not define the variable; CLI flags override both. The overlay wraps `std.sys.Env` for the serving process, so all domain modules continue reading configuration through the existing environment accessors. Effective settings are exposed through `GET /api/settings` (`public_url`, `tunnel_mode`, transfer profile and limits).

## Request lifecycle

1. `pkg/http` accepts the connection, parses the request head/body (default 1 MiB body cap, configurable via `BDRIVE_MAX_REQUEST_BYTES`, max 16 MiB), matches a route from `ApiService.routes()`, and calls `ApiService.handle`.
2. Unmatched `/api/*` paths become JSON 404s; unmatched non-API paths use the library's plain 404.
3. Static routes read a fixed whitelist of files from `$BDRIVE_WEB_DIR` and apply the app Content-Security-Policy plus security headers.
4. API routes run `dispatch_api`:
   - `check_csrf` rejects state-changing requests lacking `X-BDrive-Request: 1`, or carrying an `Origin` whose host differs from `Host`.
   - `ctx_from_request` resolves the optional `bdrive_session` cookie to a user and merges an optional `X-BDrive-Share-Token` header or `share_token` query parameter into a scoped link grant. Restricted links only activate for signed-in users.
   - `dispatch_route` calls the domain module for the matched route id.
   - Typed `AppErr` values map to JSON `{ "error": { "code", "message" } }` with a meaningful HTTP status; unexpected failures produce a generic 500 without leaking internals.
5. All API responses get `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, a restrictive `Permissions-Policy`, and `Cross-Origin-Resource-Policy: same-origin`.

### Request-scoped access cache

Directory listings, search, trash/shared/recent views, archives and activity feeds avoid N+1 SQL queries by loading a request-scoped `AccessCache` (`src/access_cache.blood`) once: files, users, the caller's shares, stars, recents, version counts and shared-item markers. Effective roles, ancestor ownership, trash propagation, link-scope checks and `FileItem` construction then run in memory with the same semantics as the single-item `effective_role` path. Hot SQLite lookups are backed by composite indexes (`files(parent_id, trashed_at, name)`, `files(owner_id, parent_id, trashed_at)`, `file_versions(file_id, version_no)`, upload client keys and expiry columns).

## Data model

SQLite tables (see `SCHEMA_SQL` in `src/db.blood`):

| Table | Purpose |
|---|---|
| `users` | Account, Argon2id hash, role (`user`/`admin`), quota bytes, disabled flag, timestamps. |
| `sessions` | SHA-256 hash of opaque random session token, expiry, last-seen, IP/UA metadata. |
| `files` | Folders and files: owner, parent, name, kind, MIME, latest size, `current_version_id`, timestamps, own `trashed_at`. |
| `file_versions` | Immutable content versions: file, version number, blob id, size, checksum, MIME, creator, timestamp. |
| `shares` | Direct user grants `(file_id, user_id, role)` with unique pair. |
| `share_links` | At most one link per item: token, access (`public`/`restricted`), role (`viewer`/`editor`), expiry, revoked flag. |
| `stars` | Per-user starred items. |
| `recents` | Per-user last access timestamp used by the Recent view. |
| `activities` | Actor-attributed audit entries (not foreign-keyed, so history survives item deletion). |
| `upload_sessions` | Resumable staging sessions: owner/actor/link, parent/target file, name, declared size, received bytes, staging blob, chunk size/count, client idempotency key, completion markers and checksum, expiry. |
| `upload_chunks` | One row per stored chunk `(upload_id, chunk_index)` with offset, size, SHA-256 and timestamp; cascades with the session. |
| `settings` | Key/value instance settings such as deployment profile and default transfer tuning. |
| `archives` | Temporary folder ZIP downloads with owner/link scope and expiry. |
| `login_attempts` | Sliding-window login failure counters keyed by normalized email. |

SQLite runs with WAL, `synchronous=NORMAL`, foreign keys enabled and a per-connection prepared-statement LRU provided by `pkg/sql/sqlite`. Schema creation is idempotent and additive migrations (`PRAGMA table_info` + `ALTER TABLE`) upgrade existing data directories in place. Finalizing an upload (file/version rows, completion markers and chunk cleanup), changing instance settings and similar multi-statement mutations run inside `sql.tx_write`; unreferenced partial staging blobs are harmless and reaped by TTL cleanup.

### Blob storage

User names are never used as paths. Each content write gets `random_hex(16)` as its blob id and is stored at `blobs/<id>`. Copies, restores, new upload versions and text edits always create new blobs; deleting a user, item or version history removes the corresponding blobs. Checksums are SHA-256 over the final blob, computed in 256 KiB windows.

### Trash semantics

Moving an item to trash sets `trashed_at` on that item only. An item is effectively trashed if it or any ancestor has `trashed_at` set. Trash view shows only the user's own items that are directly trashed and whose parent is not directly trashed. Restoring an item whose parent remains trashed (or was deleted) re-parents it to My Drive root. Permanent deletion removes the item, its subtree, all version rows (via cascade) and all associated blobs; empty trash repeats this for the user's top-level trashed items.

## Access control

`effective_role(ctx, file)` returns a numeric rank `none=0 < viewer=1 < editor=2 < admin=3 < owner=4`:

1. A signed-in owner of the file has rank 4.
2. Any signed-in user who owns a non-trashed ancestor folder has rank 3 over descendants (this is how a folder owner manages files editors create inside that folder).
3. Direct shares on the item and shares on each ancestor are checked; the highest role wins.
4. An active link grant adds its role for items inside the link's subtree (`is_within(file, link.file_id)`).
5. Trashed items or items under a trashed ancestor are inaccessible to everyone except their own owner.

Route requirements are expressed as minimum ranks:

| Operation | Minimum rank |
|---|---|
| Preview/download/list, versions, activity, share info | viewer |
| Create folders, upload, replace version, edit text, restore version, rename, move, star, copy, archive | editor (copy destination requires editor; copy requires authenticated user) |
| Trash, manage user shares and links | admin |
| Restore from trash, permanent delete, empty trash, archive session exclusive to creator | owner (restore also allows folder owners and direct share admins) |

`editor` uploads into someone else's shared folder are owned by the uploader, so their quota is charged and the folder owner still controls the item through rule 2. Anonymous link-editor uploads are owned by the link root's owner. System administrators do **not** bypass file ACLs; the admin role governs the admin console endpoints only.

Public link access is scoped: `resolve_public_link` checks the link root is not effectively trashed, and every subsequent file access through the link passes through `effective_role`, so link editors cannot touch items outside the linked subtree (verified by tests).

## Transfer protocol

Single HTTP request bodies are capped by `pkg/http` (default 1 MiB, `BDRIVE_MAX_REQUEST_BYTES` up to 16 MiB). BDrive therefore uses bounded chunk protocols instead of buffering whole files:

**Upload**
1. `POST /api/uploads` validates name, size, destination permissions, per-file limit, quota and chunk size (64 KiB–`min(max request bytes, 4 MiB)`), preallocates the staging blob and creates an `upload_sessions` row. It returns `upload_id`, `chunk_size`, `chunk_count`, `received` and `expires_at`. A `client_key` makes initialization idempotent; an optional whole-file SHA-256 `checksum` is retained for completion.
2. `PUT /api/uploads/{id}/chunk?index=K` accepts raw bytes for one fixed slot (out-of-order and concurrently), verifies optional `X-BDrive-Chunk-SHA256`, computes and stores the actual chunk SHA-256, writes at `K * chunk_size` with `write_at`, and updates `received_bytes`. Identical retries are idempotent; conflicting bytes return 409. The legacy `?offset=N` form maps to the same slot protocol.
3. `GET /api/uploads/{id}` and `GET /api/uploads` expose uploaded chunk indices for resume after network drops or page reloads. The browser keeps the session metadata and File/Blob in IndexedDB, restores pending uploads on boot, computes per-chunk SHA-256 with WebCrypto (with a pure-JS fallback), uploads chunks through a bounded worker pool with exponential backoff and jitter, and re-uploads only missing chunks.
4. `POST /api/uploads/{id}/complete` runs inside a write transaction: verifies all chunk rows and sizes, streams the staging blob once to verify every stored chunk hash and compute the whole-file SHA-256, checks the optional expected checksum, re-validates ACL/quota, creates or appends the version, marks the session completed and clears chunk rows. Replying the request is idempotent and returns the original item/version/checksum. Integrity failures discard the corrupted chunk row so the client can retry it.
5. `DELETE /api/uploads/{id}` aborts and removes staging content. Expired sessions (24 h TTL) are cleaned at startup, opportunistically on init/list and periodically by the server tick; completed blobs are never deleted by cleanup.

The client defaults to two concurrent files. Per-file chunk parallelism, chunk size, retry attempts and backoff are configurable in Settings. The **Cloudflare Tunnel** deployment profile uses 512 KiB chunks (well below Cloudflare request body limits), four parallel chunks, five retries (500 ms base, 8 s max) and full resume/integrity support; the **Standard** profile uses 768 KiB chunks, two parallel chunks and three retries. Administrators can persist either profile (or custom tuning) as the instance default through `PATCH /api/settings`.

**Download / streaming**
- `GET /api/files/{id}/content` serves either the current version or `?version_id=`. It accepts `?offset=&limit=` (max 4 MiB per response) or a single `Range: bytes=...` header (capped at 4 MiB), returning `206 Partial Content`, `Content-Range`, `Accept-Ranges` and `X-BDrive-*` size/offset metadata. Range handling supports open-ended, bounded and suffix ranges and returns 416 for unsatisfiable ranges.
- The web client streams arbitrary-size files in bounded 2 MiB Range windows with transient-error retries. For files larger than 8 MiB it writes each window directly to disk through the File System Access API (`showSaveFilePicker`) when available, avoiding whole-file memory buffering; otherwise it assembles a Blob. `<video>` and `<audio>` point directly at the content endpoint and stream with native Range requests.
- Content responses carry `Content-Security-Policy: default-src 'none'; sandbox` and a server-derived Content-Type: text-like and unknown types are served as `text/plain` or `application/octet-stream`, never as executable HTML.
- Folder archives are generated synchronously with `pkg/zip` (Stored entries, duplicate names suffixed), written to `tmp/archives/<id>.zip`, recorded in `archives`, and downloaded through `/api/archives/{id}/content` with the same windowed/Range/streaming protocol and creator/link scoping.

## Frontend

The frontend is plain ES modules with no build step or third-party libraries.

- `app.js` boots the theme and lazily imports `share.js` for `/s/...` or `drive.js` after authentication, so sign-in/setup pages do not parse the Drive, preview, admin or share modules.
- `api.js` centralizes fetch, CSRF marker, share-token header/query handling, Range-based download streaming, low-level upload requests and error normalization.
- `transfer.js` implements the resumable upload engine: configurable chunk size, bounded chunk parallelism, SHA-256 per chunk, exponential backoff with jitter, integrity recovery, IndexedDB persistence of pending uploads, idempotent init/complete and automatic resume after reload. `sha256.js` wraps WebCrypto with a pure-JS fallback.
- `settings.js` renders the Settings route (`#/settings`): deployment profile cards (Standard / Cloudflare Tunnel), chunk size, parallelism, retry policy, profile capabilities and admin persistence of instance defaults.
- `ui.js` provides a text-node-safe DOM builder (`h`), inline SVG icon set, date/byte formatters, theme management, focus-trapped modals, anchor/context menus, toasts and confirm/prompt dialogs. User-controlled strings are always inserted as text nodes, not HTML.
- `drive.js` owns application state and shell rendering: top bar, sidebar, context bar, toolbar, list/grid views, selection, clipboard, drag-and-drop, uploads panel, share/move/search/account/storage/activity/shortcuts modals and the details panel. It keeps a 30 s request-scoped view cache for recent folder/search/list views, renders selection changes in place, lazy-loads preview/admin/settings modules, and virtualizes large directories (list windowing with spacers above 150 rows, absolutely positioned visible-card windowing in grid view above 120 cards). Upload restores pending IndexedDB records on startup and shows retry/resume state in the uploads panel.
- `preview.js` implements the viewer overlay (image zoom, native video/audio via Range, PDF in an object-URL iframe, text) and the full-screen text editor with dirty-state confirmation and Ctrl/Cmd+S saving a version.
- `admin.js` renders stats, users, quota bars and the create/edit user modal.
- `share.js` renders `/s/<token>` for public, restricted and editor links, including anonymous folder browsing, previews, editor uploads, new folders and renames.

Routing inside the app uses hash URLs (`#/drive`, `#/folder/<id>`, `#/shared`, `#/recent`, `#/starred`, `#/trash`, `#/search?...`, `#/admin`, `#/settings`) so the server only renders `index.html` for `/` and `/s/{token}`.

## Concurrency and threading

`pkg/http`'s `serve_with` drives a single-threaded reactor with `App` handlers executing inline; the server tick runs every 60 seconds to clean expired uploads and archives. Requests are processed sequentially; BDrive therefore avoids long blocking work beyond SQLite operations, blob range I/O, SHA-256 verification, Argon2id (19 MiB, 2 passes, 1 lane) and ZIP creation bounded by its 128 MiB budget. The single-threaded model keeps permission checks, chunk slot assignment, upload completion and quota checks race-free without row locks; client-side chunk parallelism overlaps network waits with sequential storage work. For larger multi-tenant loads, split metadata into a client/server database or add Blood worker offload around the same domain functions; the module boundaries already isolate the transfer and domain logic.

## Extension points

- New storage backends can replace `storage.blood` functions or be layered behind the existing `sql.Db` service for metadata.
- New file preview types are frontend-only additions in `preview.js` plus MIME classification in `util.blood`.
- New API routes are added in the route table and `dispatch_route` in `api.blood`; domain logic stays in the dedicated module.
- Blood service layers (`sql.Db`, `std.sys.Fs`, `std.sys.Clock`, `std.sys.Random`, `std.sys.Env`) make domain code testable with SQLite in-memory and in-memory filesystems.
