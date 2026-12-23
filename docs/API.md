# BDrive HTTP API

All endpoints are same-origin and return JSON unless noted. Authentication uses the `bdrive_session` cookie (opaque random token, SHA-256 hashed at rest, `HttpOnly`, `SameSite=Lax`, `Secure` when HTTPS is detected).

## Conventions

- **CSRF:** every `POST`, `PUT`, `PATCH` and `DELETE` request requires `X-BDrive-Request: 1`. If an `Origin` header is present, its host must equal `Host`. Missing or mismatched markers return `403 { "error": { "code": "csrf_failed", ... } }`.
- **Share scope:** send `X-BDrive-Share-Token: <token>` (or `?share_token=<token>` on GET content/stream URLs used by media elements) to act through a link grant. Restricted links only activate for signed-in users.
- **Errors:** `{ "error": { "code": "machine_code", "message": "Human readable text" } }` with 400, 401, 403, 404, 409, 413, 416, 429 or 500.
- **IDs:** positive integers. Unknown or inaccessible items return 404/403 according to context.
- **Body cap:** HTTP request bodies are limited to 1 MiB by default (`BDRIVE_MAX_REQUEST_BYTES`, clamped 64 KiB–16 MiB); JSON bodies to 1,000,000 bytes. Upload chunk size is configurable from 64 KiB up to `min(BDRIVE_MAX_REQUEST_BYTES, 4 MiB)`. Large files use the resume-safe upload session endpoints.
- **Timestamps:** milliseconds since the Unix epoch (`i64`).
- **Roles:** `viewer < editor < admin < owner`. The owner has implicit `owner`; user shares may grant `viewer`, `editor` or `admin`; links may grant `viewer` or `editor`.

## Authentication and account

| Method & path | Access | Body / notes |
|---|---|---|
| `GET /api/health` | public | `{ "ok": true }`. |
| `GET /api/bootstrap` | public | `{ setup_required, user: UserItem \| null, quota: QuotaInfo \| null }`. |
| `POST /api/setup` | public, only when no users | `{ name, email, password }` → 201 `{ user, quota }` + session cookie. Password ≥ 10 chars with letter and digit. |
| `POST /api/login` | public | `{ email, password }` → 200 `{ user, quota }` + cookie. Throttled after 8 failures per email in 15 minutes (`429`). |
| `POST /api/logout` | cookie optional | Deletes session, clears cookie. → 200 `{ ok: true }`. |
| `GET /api/me` | user | `{ user, quota }`. |
| `PATCH /api/me` | user | `{ name?, current_password?, new_password? }` → `{ user, quota }`. Password change revokes all sessions and issues a new cookie. |
| `GET /api/users/directory` | user | `{ items: [{ id, name, email }] }` for share pickers. |

`UserItem`: `{ id, email, name, role, quota_bytes, used_bytes, disabled, created_at, updated_at, last_login_at }`.
`QuotaInfo`: `{ used, limit, available, percent, file_count, max_file_bytes }`.

## Files and folders

`FileItem`: `{ id, name, kind, mime, size, owner_id, owner_name, parent_id, starred, shared, trashed, trashed_at, created_at, updated_at, accessed_at, role, is_owner, preview_kind, version_count }`.

`kind` is `folder` or `file`. `preview_kind` is `folder`, `image`, `video`, `audio`, `pdf`, `text`, `document`, `archive` or `other`. `role` is `owner`, `admin`, `editor`, `viewer` or `none`.

| Method & path | Access | Body / notes |
|---|---|---|
| `GET /api/files?view=my` | user | Root of My Drive. |
| `GET /api/files?view=shared` | user | Items directly shared with the user, excluding items already covered by a shared ancestor. |
| `GET /api/files?view=recent` | user | Up to 100 recently accessed files (files only), most recent first. |
| `GET /api/files?view=starred` | user | Items starred by the caller. |
| `GET /api/files?view=trash` | user | Caller-owned directly trashed top-level items. |
| `GET /api/files?parent_id={id}` | viewer | Children of a folder, `{ items, parent: FileItem, breadcrumbs: [Crumb] }`. Works for My Drive, shared folders and link-scoped folders. |
| `GET /api/files/{id}` | viewer | `{ item, breadcrumbs, owner_email }`. |
| `POST /api/folders` | editor on parent, or user at root | `{ name, parent_id? }` → 201 `FileItem`. Names: 1–200 bytes, no control characters or `\ / : * ? " < > |`, not `.`/`..`. |
| `POST /api/files/{id}/rename` | editor | `{ name }` → `FileItem`; updates MIME from extension. |
| `POST /api/files/{id}/star` | viewer, user | `{ starred: bool }` → `FileItem`. |
| `POST /api/files/{id}/move` | editor on item and destination | `{ parent_id: id \| null }` → `FileItem`. Rejects moving a folder into itself/descendant. `null` means My Drive root. |
| `POST /api/files/{id}/copy` | viewer; authenticated; editor on destination | `{ parent_id: id \| null }` → 201 `FileItem` named `Copy of …`. Recursive for folders; only latest versions copied; quota checked for the caller. |
| `POST /api/files/{id}/trash` | admin | → `FileItem` with `trashed: true`. |
| `POST /api/files/{id}/restore` | owner, folder owner, or direct share admin | Restores to original parent if usable, else My Drive root. |
| `DELETE /api/files/{id}` | owner; item must be effectively trashed | Permanently deletes subtree, versions and blobs. → 204. |
| `POST /api/trash/empty` | user | Permanently deletes the caller's top-level trashed items. → `{ ok: true }`. |
| `GET /api/folders` | any principal | `{ items: [{ id, name, parent_id, owner_name, is_owner, role }] }` — accessible non-trashed folders with at least editor rank, used by the move dialog. |

`Crumb`: `{ id, name, kind }`.

### Content, versions and editing

| Method & path | Access | Notes |
|---|---|---|
| `GET /api/files/{id}/content` | viewer | Binary current version. Query: `version_id?`, `offset?`, `limit?` (capped at 4 MiB). Also accepts `Range: bytes=start-end`, `bytes=start-`, `bytes=-suffix` (single range, capped at 4 MiB). Returns 200 or 206 with `Content-Range`, `Accept-Ranges: bytes`, `X-BDrive-File-Size`, `X-BDrive-Offset`, `X-BDrive-Version-Id`. Unsatisfiable ranges → 416. The web client streams files in bounded 2 MiB Range windows (retried on transient failures) and writes directly to disk through the File System Access API for large downloads when available; media elements stream directly with native Range requests. |
| `GET /api/files/{id}/versions` | viewer | `{ items: [{ id, version_no, size, checksum, created_at, created_by_name, is_current }] }`, newest first. |
| `POST /api/files/{id}/versions/{version_id}/restore` | editor | Copies the old blob into a new version; quota delta = old version size. → `FileItem`. |
| `POST /api/files/{id}/text` | editor | `{ content }` → 200 `{ item, version_no }`. UTF-8 text up to 900,000 bytes; creates a new version. |

Content responses use a server-derived Content-Type (`text/plain; charset=utf-8` for text-like types, `application/octet-stream` for unknown/active types) and `Content-Security-Policy: default-src 'none'; sandbox`.

### Folder archives and activity

| Method & path | Access | Notes |
|---|---|---|
| `POST /api/files/{id}/archive` | viewer on a folder | Builds a ZIP (max 2,000 files, 128 MiB uncompressed, Stored entries) → 201 `{ id, filename, size }`. Archive valid one hour for the creator principal. |
| `GET /api/archives/{id}/content` | archive creator | Same `offset`/`limit`/`Range` protocol as file content, `application/zip` attachment. |
| `GET /api/files/{id}/activity` | viewer | `{ items: [{ id, file_id, actor_name, action, detail, created_at }] }`, newest first. |
| `GET /api/activity?limit=100` | any principal | Recent activity acted by the caller or concerning accessible files; admins also see instance-level events. Max 200. |

Actions include `folder_created`, `uploaded`, `edited`, `renamed`, `moved`, `copied`, `trashed`, `restored`, `deleted`, `version_restored`, `share_added`, `share_updated`, `share_removed`, `link_created`, `link_updated`, `link_revoked`, plus admin events.

### Search

`GET /api/search?q=&type=&owner=&modified=&min_size=&max_size=&starred=&trash=`

- `q`: space-separated tokens, all must appear in the item name (case-insensitive).
- `type`: `any`, `folder`, `file`, `document`, `image`, `video`, `audio`, `pdf`, `text`, `archive`, `other`.
- `owner`: `any`, `me`, `others`.
- `modified`: `any`, `today` (24 h), `7d`, `30d`, `year`.
- `min_size` / `max_size`: bytes.
- `starred`: `any`, `yes`, `no`.
- `trash`: `exclude` (default), `include` (caller's own trashed items only), `only` (caller's own trashed items only).

Only items where the caller has at least viewer rank are returned; trashed items are only visible to their owner. Response: `{ items: [FileItem] }`.

## Sharing

`SharingInfo`: `{ file_id, owner_id, owner_name, owner_email, role, can_manage, shares: [{ id, user_id, name, email, role, created_at }], link: { token, access, role, expires_at, created_at } | null }`. Non-managers receive an empty `shares` list and `link: null`.

| Method & path | Access | Body / notes |
|---|---|---|
| `GET /api/files/{id}/shares` | viewer | Sharing summary. Full lists only for rank ≥ admin. |
| `POST /api/files/{id}/shares` | admin, user | `{ email, role }` → `SharingInfo`. Target must be an enabled BDrive user and not the owner; existing share updates role. |
| `PATCH /api/shares/{share_id}` | admin on the shared file | `{ role }` → `SharingInfo`. |
| `DELETE /api/shares/{share_id}` | admin on the shared file | → `SharingInfo`. |
| `POST /api/files/{id}/link` | admin, user | `{ access: "public" \| "restricted", role: "viewer" \| "editor", expires_in_days?: number }` → `SharingInfo`. Creates the single link or updates it; `expires_in_days` null/0 means never. |
| `DELETE /api/files/{id}/link` | admin, user | Revokes the link → `SharingInfo`. |
| `GET /api/public/links/{token}?folder_id={id}` | public or signed-in depending on access | Resolves a share page. See below. |

### Public link resolution

Response: `PublicLinkResponse`:

```json
{
  "requires_auth": false,
  "signed_in": false,
  "access": "public",
  "role": "viewer",
  "expires_at": null,
  "root": { "id": 12, "name": "Docs", "kind": "folder", "...": "FileItem" },
  "items": [ { "name": "file.txt", "...": "FileItem" } ],
  "breadcrumbs": [ { "id": 12, "name": "Docs", "kind": "folder" } ],
  "parent_id": 12
}
```

- Invalid, revoked, expired or effectively trashed links → 404.
- Restricted links without a valid session → 200 with `requires_auth: true`, `root: null`, empty lists. Sign in at `/?next=/s/<token>`.
- `folder_id` must be inside the link's subtree and a folder; otherwise 403/404. For a file link, `items` is empty and `root` is the file.
- Capabilities for link principals: the link role (`viewer`/`editor`) applies only inside the linked subtree. Link `editor` can upload, create folders, rename, move, edit text and upload new versions within that scope. Link principals can never trash, permanently delete, change sharing, or create items at My Drive root.

## Transfer settings (deployment profiles)

| Method & path | Access | Notes |
|---|---|---|
| `GET /api/settings` | public | Returns effective transfer settings: `{ can_manage, deployment_mode, upload_chunk_bytes, min_upload_chunk_bytes, max_upload_chunk_bytes, upload_parallelism, upload_retry_attempts, upload_retry_base_ms, upload_retry_max_ms, download_chunk_bytes, server_max_request_bytes, cloudflare_request_limit_bytes, upload_ttl_seconds, resume_enabled, checksum_algorithm, public_url, tunnel_mode }`. `public_url` and `tunnel_mode` come from `BDRIVE_PUBLIC_URL` / `BDRIVE_TUNNEL_MODE` (written by `bdrive setup`). |
| `PATCH /api/settings` | system admin | Any of `{ deployment_mode: "standard" \| "cloudflare", upload_chunk_bytes, upload_parallelism (1–8), upload_retry_attempts (0–10), upload_retry_base_ms (100–5000), upload_retry_max_ms (>=base, <=60000) }` → updated settings. Changing `deployment_mode` without overrides applies that profile's defaults (Standard: 768 KiB / 2 parallel / 3 retries; Cloudflare: 512 KiB / 4 parallel / 5 retries). Changes are persisted transactionally in the `settings` table and reflected in the Settings view. |

`BDRIVE_DEPLOYMENT_MODE` selects the default profile on a fresh database; `BDRIVE_MAX_REQUEST_BYTES` caps request bodies and therefore the maximum chunk size.

## Uploads

| Method & path | Access | Notes |
|---|---|---|
| `POST /api/uploads` | editor on `parent_id`, editor on `file_id`, or user at root | `{ name?, size, parent_id?, file_id?, chunk_size?, client_key?, checksum? }` → 201 `{ upload_id, chunk_size, chunk_count, received, declared_size, expires_at, resumed, completed }`. `chunk_size` is validated against the server bounds. Repeating the request with the same `client_key` (<=128 bytes) and identical target returns the existing session with `resumed: true`; different parameters return 409 `idempotency_conflict`. Optional `checksum` is a lowercase SHA-256 hex digest verified at completion. |
| `GET /api/uploads` | principal | Lists the caller's active (non-completed, non-expired) upload sessions with their uploaded chunk indices; used for resume discovery. |
| `GET /api/uploads/{id}` | upload session owner | Session status `{ upload_id, name, parent_id, file_id, chunk_size, chunk_count, declared_size, received, uploaded_chunks, expires_at, completed, completed_file_id, completed_version_no, checksum }`. Expired sessions are discarded and return 404. |
| `PUT /api/uploads/{id}/chunk?index=K` | upload session owner | Resumable indexed protocol. Raw `application/octet-stream` body of exactly `min(chunk_size, declared_size - K*chunk_size)` bytes. Optional `X-BDrive-Chunk-SHA256` header (64 hex chars) is verified against the body; the server always stores the actual chunk hash. Out-of-order and concurrent chunks are allowed. Re-sending an identical chunk is idempotent (200); a different body at an already stored index returns 409 `chunk_conflict`. → `{ upload_id, chunk_index, received, declared_size }`. |
| `PUT /api/uploads/{id}/chunk?offset=N` | upload session owner | Legacy compatibility protocol: `offset` must be aligned to `chunk_size` and maps to the same indexed slot; the same size, checksum and idempotency rules apply. |
| `POST /api/uploads/{id}/complete` | upload session owner | Atomic finalization in a write transaction: verifies all `chunk_count` chunks are present, streams the staging blob once to verify each stored chunk SHA-256 and compute the whole-file SHA-256 (mismatch → 422 `integrity_mismatch` with the invalid chunk discarded so it can be re-uploaded), checks optional expected checksum (422 `checksum_mismatch`), re-validates ACL/quota, creates file + version or appends version N, and marks the session completed. Repeating completion returns the same item/version (idempotent). → 201 `{ item: FileItem, version_no, checksum }`. |
| `DELETE /api/uploads/{id}` | upload session owner | Aborts an active session, removes its chunks and staging blob → 204. Completed sessions return 409 `upload_completed`. |

Sessions expire after 24 hours. Expired sessions and staging blobs are cleaned conservatively at startup, opportunistically on upload init/list, and periodically by the server tick (every 60 seconds); completed sessions never delete promoted blobs. A session belongs to the user who created it, or to the link for anonymous link-editor uploads.

## Administration

All routes require an enabled system administrator (`role = admin`).

| Method & path | Body / notes |
|---|---|
| `GET /api/users` | `{ items: [UserItem] }` with per-user usage. |
| `POST /api/users` | `{ name, email, password, role?: "user"\|"admin", quota_bytes? }` → 201 `UserItem`. `quota_bytes: 0` uses the 15 GiB default. |
| `PATCH /api/users/{id}` | `{ name?, role?, quota_bytes?, disabled?, new_password? }` → `UserItem`. Password reset or disabling revokes that user's sessions. Self-disable is rejected; at least one enabled administrator must remain. Quota minimum 1 MiB. |
| `DELETE /api/users/{id}` | Permanently deletes the user, owned files/versions/blobs, shares, links and sessions → 204. Self-delete and removing the last enabled admin are rejected. |
| `GET /api/admin/overview` | `{ users, files, folders, storage_used, trashed_files, active_links, recent_activity: [ActivityItem] }` (last 30 events). |

## Static routes

`GET /`, `GET /s/{token}` → `web/index.html`. `GET /app.js`, `/api.js`, `/ui.js`, `/drive.js`, `/preview.js`, `/admin.js`, `/share.js`, `/settings.js`, `/transfer.js`, `/sha256.js`, `/styles.css`, `/favicon.ico`, `/static/{asset}` serve whitelisted files from `$BDRIVE_WEB_DIR`. Allowed static asset names: `icon.svg`, `favicon.svg`, `favicon.ico`, `favicon-32.png`/`favicon-16.png` aliases, `apple-touch-icon.png`, `icon-192.png`, `icon-512.png`, `icon-dark-192.png`, `icon-dark-512.png`, `maskable-192.png`, `maskable-512.png`, `maskable-dark-192.png`, `maskable-dark-512.png`, `og-image.png`, `manifest.webmanifest`, `logo.svg`, `logo-dark.svg`, `logo-white.svg`, `symbol.svg`. No path traversal or arbitrary file reads are possible through this endpoint.
