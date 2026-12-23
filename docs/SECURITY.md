# BDrive Security Guide

This guide documents BDrive's technical controls, threat model and operational hardening. The
security policy and vulnerability reporting instructions are in the repository root
[SECURITY.md](../SECURITY.md).

## Important upstream caveat

Blood 0.0.19 is a pre-alpha language. Its release notes state that `std.crypto`, BLAKE3, and TLS packages are early, unaudited and **not for production**, and recommend terminating TLS in front of Blood. BDrive follows that guidance:

- TLS is terminated by a hardened reverse proxy (Caddy in the reference deployment). The Blood server speaks plain HTTP on loopback or a private container network. The optional `pkg/http/tls` server is not used.
- BDrive uses Blood's pure `std.crypto.argon2id`, `std.crypto.sha256` and `std.crypto.ct_eq` for password hashing, checksums and constant-time comparisons, and `std.sys.Random` (BCryptGenRandom / getentropy) for all secrets. These are the only cryptographic primitives used. The Argon2id implementation passes the RFC 9106 vectors in Blood's test suite, but has not been independently audited.
- If your threat model requires an audited cryptographic module, bind an audited library (for example libsodium or OpenSSL) through Blood FFI for the three functions in `auth.blood`/`util.blood` (`hash_password`, `verify_password`, `sha256_hex`) before exposing BDrive to hostile networks. The surrounding session, CSRF and authorization design does not depend on which library computes the hash.

Do not run the server directly on the public internet over plain HTTP. Always use the provided reverse-proxy setup or an equivalent TLS terminator.

## Controls implemented

### Authentication

- First-run setup is only accepted while the `users` table is empty; the first account is an administrator. There is no public registration endpoint.
- Passwords must be at least 10 characters with at least one letter and one digit (maximum 256 characters). They are hashed with Argon2id v0x13 (19,456 KiB memory, 2 passes, 1 lane, 16-byte random salt, 32-byte tag) and stored as `argon2id$v=19$m=…,t=…,p=…$salt$tag`. Verification is constant-time.
- Unknown emails and disabled accounts execute equivalent Argon2id work to reduce timing/user-enumeration differences, and login failures return a generic message.
- Login attempts are rate-limited per normalized email in SQLite: after 8 failures in 15 minutes, further attempts are rejected with 429 for 15 minutes. Successful login clears the counter. IP-based throttling is intentionally left to the reverse proxy.
- Sessions use 256-bit random opaque tokens. Only SHA-256(token) is stored. Cookies are `HttpOnly`, `SameSite=Lax`, `Path=/`, `Max-Age=2592000`, and gain `Secure` when `X-Forwarded-Proto: https` is seen or `BDRIVE_COOKIE_SECURE=true`. Logout, password change/reset and account disable/delete revoke sessions.
- `bdrive.db` stores password hashes, session hashes and share-link tokens. Protect it as sensitive data (file permissions, encrypted disk, restricted backups).

### Request integrity and CSRF

- Every mutating API request requires `X-BDrive-Request: 1`. This header cannot be sent cross-origin without a CORS preflight, and BDrive grants no CORS permissions.
- If an `Origin` header is present, its host must match `Host`, blocking cross-origin form/fetch submissions even on browsers with relaxed cookie policies.
- Session cookies use `SameSite=Lax`; cross-site POST/PUT/PATCH/DELETE fetches do not carry them.
- JSON endpoints accept only JSON bodies decoded into typed Blood structs; SQL uses bound parameters via the `sql"…"` interpolator (no string-concatenated SQL).

### Authorization

- Every file, folder, content, version, share, archive and activity handler loads the target row and calls `accessible_file`/`effective_role` with a minimum rank. The checks are server-side; the UI merely mirrors them.
- Effective rank: owner (4) > ancestor-folder owner or share admin (3) > editor (2) > viewer (1). Shares inherit down the tree. Trashed items are hidden from everyone except their owner.
- Editor-created files inside another user's folder remain owned by the editor (quota charged to the editor) while the folder owner retains administrative control over descendants.
- Share management requires rank ≥ admin. System administrator status does **not** bypass file ACLs.
- Link grants are scoped to the link root's subtree. A link editor can never mutate items outside that subtree or create items at My Drive root. Public editor links are powerful by design (anonymous write access into that scope); restrict them to trusted audiences and set an expiry.
- Upload sessions, archives, sessions and link grants carry an owner/link identity; using someone else's upload session, archive id or share id fails closed.
- Race conditions are minimized by a single-writer event loop. Quota and parent checks are re-validated at upload completion, version append, copy, archive and text editing.

### Input validation and injection resistance

- File/folder names: trimmed, 1–200 bytes, reject control bytes and `\ / : * ? " < > |`, reject `.`/`..`. Names never touch the filesystem; blobs use random ids.
- Email addresses are trimmed/lowercased and syntactically checked. Roles and link access are validated against fixed allowlists. Integers are parsed with overflow checks and positive-id validation.
- Upload chunks enforce the configured slot range, exact chunk length, declared size and per-session ownership. Optional client `X-BDrive-Chunk-SHA256` is validated; the server stores the actual chunk hash and on completion streams the staging blob once to verify every chunk hash plus the whole-file SHA-256 before atomically creating the file/version in a write transaction. Identical chunk retries and completion retries are idempotent; conflicting chunks return 409. Optional whole-file expected checksums are verified (`checksum_mismatch`). Chunk indexes, offsets and sizes are checked with overflow-safe arithmetic.
- Idempotency keys (`client_key`) are scoped to the actor; reusing one with different size/name/target is rejected instead of resuming the wrong upload.
- Transfer settings are validated server-side (allowed mode, chunk bounds derived from `BDRIVE_MAX_REQUEST_BYTES`, parallelism 1–8, retries 0–10, bounded backoff). `GET /api/settings` exposes only non-sensitive transfer capabilities; `PATCH /api/settings` requires an enabled system administrator and CSRF protection.
- Download offsets, limits and Range headers are parsed with checked arithmetic and capped at 4 MiB per response; unsatisfiable ranges return 416. Client downloads are bounded Range windows with retries; optional File System Access streaming writes directly to user-chosen files without executing content.
- Folder ZIP entry paths are derived from validated names plus `/`; duplicate names receive numeric suffixes. ZIP size/count limits prevent memory-exhaustion archives.
- The frontend builds DOM through `h()` using `textContent` for every user-controlled string; it never interpolates user data into `innerHTML`. Only static icon path data uses `innerHTML` on newly created SVG elements in `ui.js`.
- Text previews render as escaped `<pre>` text. Uploaded HTML/SVG/XML/JS content is never executed in the app's origin: content is fetched as a Blob or served as `text/plain`/octet-stream with `CSP: default-src 'none'; sandbox` and `X-Content-Type-Options: nosniff`. PDFs render in an iframe pointing at a Blob URL.

### Browser hardening headers

Every response includes:

- `X-Content-Type-Options: nosniff`
- `Referrer-Policy: no-referrer` (share tokens in URLs are not leaked to third parties)
- `X-Frame-Options: DENY`
- `Cross-Origin-Resource-Policy: same-origin`
- `Permissions-Policy: camera=(), microphone=(), geolocation=()`
- `Cache-Control: no-store` for API responses (static branding assets under `/static/` are cacheable for 7 days; HTML/JS/CSS remain revalidated)

HTML and static assets additionally receive the CSP below. No inline JavaScript, inline CSS, external fonts/CDNs/frameworks, or `eval` are used. Inline styles set through DOM CSSOM properties (for layout) are allowed by the page CSP; markup is constructed with `textContent`. The reverse proxy adds HSTS.

```text
Content-Security-Policy: default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:;
  style-src 'self'; script-src 'self'; connect-src 'self'; frame-src 'self' blob:; object-src 'none';
  base-uri 'self'; form-action 'self'; frame-ancestors 'none'
```

```text
Content-Security-Policy: default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:;
  style-src 'self'; script-src 'self'; connect-src 'self'; frame-src 'self' blob:; object-src 'none';
  base-uri 'self'; form-action 'self'; frame-ancestors 'none'
```

There is no inline JavaScript, no inline CSS, no external font/CDN, and no `eval`. The reverse proxy adds HSTS.

### Denial-of-service bounds

- HTTP request body limit: 1 MiB default (`BDRIVE_MAX_REQUEST_BYTES`, clamped 64 KiB–16 MiB), enforced before handler dispatch; JSON cap 1,000,000 bytes. Upload chunk size is capped at `min(max request bytes, 4 MiB)` and each chunk request is bounded by the HTTP body limit.
- Chunk slots per session are bounded by `ceil(declared_size / chunk_size)` and declared size is bounded by `BDRIVE_MAX_FILE_BYTES`; `upload_chunks` rows have a `(upload_id, chunk_index)` primary key. Completed uploads leave one session row until TTL cleanup, while chunk rows are removed at completion.
- Download/range response: 4 MiB; folder ZIP: 2,000 files / 128 MiB; text edit: 900,000 bytes; browser text preview: 5 MB; image grid thumbnails only for files ≤ 4 MiB.
- Upload sessions and archives expire (24 h / 1 h). Expired upload chunks/staging blobs and archives are cleaned at startup, opportunistically on upload init/list, and periodically by the 60-second server tick. Completed upload blobs are never removed by upload cleanup.
- Long-running CPU work (Argon2id, SHA-256 verification, folder zipping) is serialized by the single-threaded reactor. Keep `BDRIVE_MAX_REQUEST_BYTES` at ≤ 1 MiB (especially with Cloudflare Tunnel) and put the service behind a reverse proxy with connection/body/time limits in hostile environments.

## Threat model highlights

| Threat | Mitigation |
|---|---|
| Staging upload abuse / abandoned chunks | Quota checked at init and completion, session TTL 24 h, per-call cleanup plus periodic tick cleanup deletes expired sessions and staging blobs; completed blobs preserved; max chunk size bounded by request body cap. |
| Corrupted or mixed upload chunks | Per-chunk SHA-256, slot index/idempotency conflict checks, whole-file SHA-256 streaming verification, optional expected checksum, atomic write transaction; corrupted chunk rows are discarded for retry. |
| Credential stuffing / brute force | Argon2id, generic errors, 8-failure/15-minute per-email lockout, proxy rate limiting recommended, no user enumeration in share search (directory endpoint requires login). |
| Session theft | 256-bit opaque tokens, hashed at rest, HttpOnly + SameSite=Lax + Secure cookies, TLS via reverse proxy, no tokens in URLs except scoped share links. |
| CSRF | SameSite=Lax, custom header requirement, Origin/Host comparison, JSON-only APIs. |
| IDOR | Every object access derives effective rank from database rows, never from client-supplied owner/role fields. |
| XSS via filenames, text or uploads | Text-node DOM construction, no inline scripts, strict CSP, sanitized content types, sandboxed content responses, blob-only PDFs. |
| Link leakage | Share tokens are 192-bit random values; `Referrer-Policy: no-referrer`; links can be restricted, expired or revoked; no directory listing outside the linked subtree. Link tokens are stored in the database to support re-display and copying by managers. |
| Path traversal | No user-controlled filesystem paths; random blob ids; static assets come from a fixed whitelist. |
| Malicious archive names | Validated names cannot contain `/`; ZIP path builder only adds separators; suffixes prevent duplicate entries. |
| Quota abuse | Checked at upload init and completion, copy, version restore and text edit against the owner's quota; permanent deletion frees space. |
| Account takeover via admin actions | Admin endpoints require system admin; last enabled admin protected; self-disable/delete blocked; password reset revokes sessions. |

## Operational recommendations

- Run behind the provided Caddy configuration (automatic TLS, HSTS) or an equivalent proxy; never publish port 8080 directly.
- Keep `$BDRIVE_DATA_DIR` on a dedicated filesystem, mode `0700`, owned by the service account, and back it up together (SQLite database + blobs).
- Restrict admin accounts; create separate accounts for sharing tests and daily use.
- Periodically review Admin console activity and active links. Revoke links that no longer serve a purpose and set expiries on public editor links.
- Keep Blood, the OS, the C toolchain (for rebuilds) and Caddy patched. Rebuild with a current Blood 0.0.19+ compiler or later stable release when available; pin the release archive checksum as the Dockerfile does.
- Do not expose the service directly to untrusted users until you have accepted or replaced the unaudited Blood crypto as discussed above.

## Reporting

This repository is a self-contained deliverable without a hosted service. Report security issues privately to the maintainer of your deployment; include a minimal reproduction, affected endpoint and impact. Do not include real user data or live session cookies/share tokens in reports.
