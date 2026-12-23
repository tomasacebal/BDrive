# Deploying BDrive

BDrive is a single native binary plus static web assets and a writable data directory. It is designed to sit behind a TLS reverse proxy.

## Option A — Docker Compose with Caddy (recommended)

Requirements: Docker Engine 24+ with Compose v2, ports 80/443 reachable, and a DNS name when using public ACME certificates.

```sh
# On the server, from the repository root:
BDRIVE_DOMAIN=drive.example.com docker compose up -d --build
docker compose ps
docker compose logs -f bdrive
```

- `caddy` obtains and renews TLS certificates automatically for `BDRIVE_DOMAIN`. With the default `localhost`, Caddy uses its internal CA (browser warning expected).
- `bdrive` is not published to the host; only Caddy can reach port 8080 on the internal Compose network.
- `BDRIVE_COOKIE_SECURE=true` and Caddy's `X-Forwarded-Proto` header ensure session cookies carry `Secure`.
- State is in the `bdrive-data` volume. Caddy state is in `caddy-data` and `caddy-config`.
- The image checks `GET /api/health` every 30 seconds.

Update:

```sh
git pull
docker compose up -d --build
```

Compose stops the old container and starts the new one on the same data volume. SQLite schema initialization is idempotent (`CREATE TABLE IF NOT EXISTS`); take a backup before major upgrades.

### Using an external reverse proxy instead of the bundled Caddy service

Remove the `caddy` service (or override it) and publish BDrive on loopback only:

```yaml
services:
  bdrive:
    ports:
      - "127.0.0.1:8080:8080"
```

Then configure nginx, HAProxy, Traefik or Caddy on the host. Required proxy headers:

```nginx
location / {
    proxy_pass http://127.0.0.1:8080;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    client_max_body_size 2m;   # API JSON + configured chunks (768 KiB standard / 512 KiB Cloudflare) stay below 1 MiB
    proxy_read_timeout 120s;
}
```

Add HSTS at the proxy. WebSocket upgrades are not required.

## CLI setup

`bdrive setup` configures the server, optionally generates Cloudflare Tunnel ingress, writes an env file and creates the first administrator with a strong auto-generated password (printed once; never stored in plaintext in the env file). `bdrive serve` (or no subcommand) loads `BDRIVE_ENV_FILE`, `--config <file>`, or `./bdrive.env` automatically; process environment variables override file values and CLI flags override both. See [README.md](../README.md#cli-setup-recommended) for flags and examples.

## Option C — Cloudflare Tunnel (optional mode)

When the server is not directly reachable and is published through `cloudflared`, switch BDrive to its Cloudflare Tunnel deployment mode. It keeps every request body well under Cloudflare's origin limits, splits uploads into 512 KiB chunks, runs up to four chunks in parallel, verifies SHA-256 per chunk, retries transient failures with exponential backoff and resumes uploads after network drops or page reloads.

1. Keep BDrive bound to loopback (`BDRIVE_HOST=127.0.0.1`, `BDRIVE_PORT=8080`) and set `BDRIVE_COOKIE_SECURE=true`. Use the native binary or the Compose `bdrive` service; do not expose port 8080 publicly.
2. Create and route the tunnel (example config in `deploy/cloudflared-config.yml.example`):

```sh
cloudflared tunnel login
cloudflared tunnel create bdrive
cloudflared tunnel route dns bdrive drive.example.com
cloudflared tunnel --config deploy/cloudflared-config.yml run
```

3. Sign in to BDrive as an administrator, open **Settings → Deployment mode**, choose **Cloudflare Tunnel** and click **Save as instance default** (or click **Save preferences** for a single browser). The equivalent API/configuration is:
   - `PATCH /api/settings` with `{ "deployment_mode": "cloudflare" }`, or
   - `BDRIVE_DEPLOYMENT_MODE=cloudflare` for the initial default before any Settings change.
4. Keep `BDRIVE_MAX_REQUEST_BYTES` at its 1 MiB default (or another value ≤ 1 MiB). The server advertises the effective chunk/request limits in `GET /api/settings` and the Settings view; clients can choose smaller chunks and higher/lower parallelism without changing server code.
5. Large downloads use repeated 2 MiB Range requests and stream directly to disk where the browser supports the File System Access API; video/audio stream natively via HTTP Range.

Cloudflare plan request limits are far above BDrive's bounded bodies (the free plan allows 100 MB per request; BDrive stays under 1 MiB). Upload sessions expire after 24 hours and abandoned staging blobs are removed by periodic cleanup. If you use Cloudflare Access, keep the BDrive sign-in and CSRF protections enabled as well.

## Option B — Native binary + systemd + Caddy

1. Build or copy `build/bdrive` and the `web/` directory to the server (see [BUILD.md](BUILD.md)). The release archive is built on Linux x86-64-v3 (glibc 2.27+); build on the target architecture for arm64 or macOS.
2. Create a service account and directories:

```sh
sudo useradd --system --home /var/lib/bdrive --shell /usr/sbin/nologin bdrive
sudo mkdir -p /opt/bdrive /var/lib/bdrive /etc/bdrive
sudo cp build/bdrive /opt/bdrive/bdrive
sudo cp -r web /opt/bdrive/web
sudo cp deploy/bdrive.env.example /etc/bdrive/bdrive.env
sudo chown -R bdrive:bdrive /var/lib/bdrive /opt/bdrive
sudo chmod 700 /var/lib/bdrive
sudo chmod 600 /etc/bdrive/bdrive.env
```

3. Install the unit:

```sh
sudo cp deploy/bdrive.service /etc/systemd/system/bdrive.service
sudo systemctl daemon-reload
sudo systemctl enable --now bdrive
curl -fsS http://127.0.0.1:8080/api/health
```

The unit runs as `bdrive`, binds loopback only, uses `ProtectSystem=strict` with write access limited to `/var/lib/bdrive`, and clears capabilities.

4. Put Caddy on the host (or copy `deploy/Caddyfile` into a Caddy container on the same Docker network/host):

```caddyfile
drive.example.com {
    encode zstd gzip
    header {
        Strict-Transport-Security "max-age=31536000; includeSubDomains"
        -Server
    }
    reverse_proxy 127.0.0.1:8080 {
        header_up X-Forwarded-Proto {scheme}
        header_up X-Real-IP {remote_host}
    }
}
```

5. Open `https://drive.example.com` and complete the first-run wizard.

## Configuration reference

| Variable | Required | Default | Notes |
|---|---|---|---|
| `BDRIVE_HOST` | no | `127.0.0.1` | Use `0.0.0.0` only inside a container/private network behind a proxy. |
| `BDRIVE_PORT` | no | `8080` | Any port 1–65535. Invalid values fall back to 8080. |
| `BDRIVE_DATA_DIR` | no | `data` | Directory for `bdrive.db`, `blobs/`, `tmp/archives/`. Created on first start. |
| `BDRIVE_WEB_DIR` | no | `web` | Must contain `index.html`, JS modules, `styles.css`, `static/`. |
| `BDRIVE_COOKIE_SECURE` | no | auto | `true` forces `Secure` cookies; auto-detected from `X-Forwarded-Proto: https`. |
| `BDRIVE_MAX_FILE_BYTES` | no | `2147483648` | Per-file cap; values below 1 MiB are raised to 1 MiB. Quotas can tighten this further. |
| `BDRIVE_MAX_REQUEST_BYTES` | no | `1048576` | HTTP request body cap (clamped 64 KiB–16 MiB). Upload chunks are capped at `min(this, 4 MiB)`. Keep ≤ 1 MiB for Cloudflare Tunnel compatibility. |
| `BDRIVE_DEPLOYMENT_MODE` | no | `standard` | Initial transfer profile (`standard` or `cloudflare`); administrators can change and persist it at runtime in Settings. |
| `BDRIVE_PUBLIC_URL` | no | empty | Public URL of the deployment (e.g. `https://drive.example.com`); used by `bdrive setup` and shown in Settings / `GET /api/settings`. |
| `BDRIVE_TUNNEL_MODE` | no | `none` | Deployment tunnel marker written by `bdrive setup` (`none` or `cloudflare`); exposed in Settings / `GET /api/settings`. |
| `BDRIVE_ENV_FILE` | no | `./bdrive.env` if present | Config file loaded by `bdrive serve`; explicit `--config <file>` overrides it; `--no-config` disables file loading. Real process environment variables override config-file values. |

## Data directory layout and permissions

```text
$BDRIVE_DATA_DIR/
  bdrive.db          SQLite metadata (WAL/SHM companions appear while running)
  blobs/             immutable content blobs named by 128-bit random ids (completed uploads are version blobs; active uploads are staging blobs)
  tmp/archives/      short-lived ZIP downloads (1 hour)
```

- The service account needs read/write on the data directory only. Web assets can be read-only.
- Do not edit blobs or the database manually while the server is running.
- Blobs use random names, so filenames on disk do not leak user names.
- In-progress uploads are stored in `blobs/` and `upload_sessions`/`upload_chunks`; they are rebuilt only at completion inside a SQLite write transaction. Expired staging sessions (default 24 h) are cleaned automatically every 60 seconds. Completed upload sessions never cause their promoted blob to be deleted on cleanup.
- For backups, capture the SQLite database and `blobs/` together as described below; a backup during active uploads may include harmless staging blobs. The database contains user names, emails, password hashes and share tokens; protect backups accordingly.

## Backup and restore

SQLite runs in WAL mode. A crash-consistent backup needs the database and blobs captured together.

**Offline (simplest):**

```sh
docker compose stop bdrive
docker run --rm -v bdrive_bdrive-data:/data -v "$PWD":/backup alpine \
  tar -czf /backup/bdrive-backup-$(date +%F).tar.gz -C /data .
docker compose start bdrive
```

For native installs, stop `bdrive` with `systemctl stop bdrive`, tar `/var/lib/bdrive`, then start it again.

**Online:** use `sqlite3 /var/lib/bdrive/bdrive.db ".backup '/backup/bdrive.db'"` for the database, then copy `blobs/` with a filesystem snapshot or `rsync`. Because blobs are immutable and new versions create new blobs, a blob copied after the database backup is harmless; a blob missing from the backup would only matter if its version row was already committed, so copy blobs after the DB snapshot.

**Restore:** stop BDrive, replace the data directory contents with the backup, ensure ownership by the service account, start BDrive, verify `GET /api/health`, and sign in.

## Upgrades and rollback

1. Back up the data directory.
2. Deploy the new binary/image (same `BDRIVE_DATA_DIR` and `BDRIVE_WEB_DIR`).
3. Check `/api/health`, sign in, and run a read/download smoke test.
4. If the new version fails, stop it, restore the previous binary/image and the backup if the schema changed. Keep the previous image tag or binary until verification passes.

Blood is pre-1.0; pin the compiler/release archive checksum (the Dockerfile pins `v0.0.19` and its SHA-256) and rebuild in CI rather than pulling moving `latest` toolchains.

## Hardening checklist

- [ ] HTTPS is terminated by a proxy with HSTS; port 8080 is not publicly reachable.
- [ ] `BDRIVE_DATA_DIR` is writable only by the service account; backups are encrypted or access-controlled.
- [ ] Admin accounts use strong unique passwords stored in a password manager.
- [ ] Reverse proxy enforces request body limits and connection rate limits.
- [ ] Public editor links have an expiry and are reviewed periodically.
- [ ] Monitoring checks `/api/health` and disk space on the data volume.
- [ ] You have read the Blood crypto caveat in [SECURITY.md](SECURITY.md) and accepted or mitigated it.

## Troubleshooting

| Symptom | Check |
|---|---|
| Startup exits with code 1 | Logs say `BDrive failed to start`; verify `BDRIVE_DATA_DIR` is writable, port is free, and `BDRIVE_WEB_DIR` exists. |
| Page loads unstyled or blank | Browser console / `/app.js`; `BDRIVE_WEB_DIR` must point to the `web/` directory, not its parent. |
| 500 `static_missing` | Static files are missing from `BDRIVE_WEB_DIR`; copy the full `web/` directory. |
| `413` on upload | File exceeds `BDRIVE_MAX_FILE_BYTES`, remaining quota, or the configured request body/chunk limit. Use the resumable chunk protocol (the web client does automatically); keep chunks <= `BDRIVE_MAX_REQUEST_BYTES` and check effective limits in **Settings** or `GET /api/settings`. |
| Interrupted upload | Reload or sign in again; pending uploads restored from IndexedDB resume automatically from the server uploaded chunk set. Expired sessions (24 h) and canceled uploads are discarded. |
| Cookies not sent over HTTPS | Proxy must preserve `Host` and send `X-Forwarded-Proto: https`, or set `BDRIVE_COOKIE_SECURE=true`. |
| `413` JSON error on large text save | Browser text editing is capped at 900 KB; use the upload-new-version flow for larger files. |
| Share link opens the sign-in page | Restricted links require sign-in; sign in and you return to `/s/<token>`. Public links do not. |
| Caddy cannot get a certificate | DNS must point to the host and ports 80/443 must be reachable; test with `docker compose logs caddy`. |
