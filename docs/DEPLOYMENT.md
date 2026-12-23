# Deploying BDrive

BDrive is a single native binary plus static web assets and a writable data directory. It is
designed to run on one node behind a TLS-terminating reverse proxy such as Caddy or Cloudflare
Tunnel. TLS is not terminated by BDrive itself.

## Option A: Docker Compose with Caddy (recommended for a public hostname)

Requirements: Docker Engine 24+ with Compose v2, ports 80/443 reachable, and a DNS name when
using public ACME certificates.

```sh
BDRIVE_DOMAIN=drive.example.com docker compose up -d --build
docker compose ps
docker compose logs -f bdrive
```

- `caddy` obtains and renews certificates for `BDRIVE_DOMAIN`. With the default `localhost`,
  Caddy uses its internal CA and the browser shows a certificate warning.
- `bdrive` is not published to the host; only Caddy reaches port 8080 on the Compose network.
- `BDRIVE_COOKIE_SECURE=true` and Caddy's `X-Forwarded-Proto` header keep session cookies
  `Secure`.
- Data lives in the `bdrive-data` volume; Caddy state lives in `caddy-data` and `caddy-config`.
- The image health check calls `GET /api/health` every 30 seconds.
- On first start, open `https://drive.example.com` and complete the setup wizard. To initialize non-interactively, stop the service, run the setup command against the same volume, then start it again:

```sh
docker compose stop bdrive
docker compose run --rm bdrive setup \
  --port 8080 --host 0.0.0.0 --data-dir /data --web-dir /opt/bdrive/web \
  --url https://drive.example.com --tunnel none --env-file /data/bdrive.env
docker compose start bdrive
```

Save the printed password immediately; the generated env file does not contain it.

### External reverse proxy instead of the bundled Caddy service

Remove or override the `caddy` service and publish BDrive on loopback only:

```yaml
services:
  bdrive:
    ports:
      - "127.0.0.1:8080:8080"
```

Example nginx location:

```nginx
location / {
    proxy_pass http://127.0.0.1:8080;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    client_max_body_size 2m;   # JSON bodies and configured upload chunks stay below 1 MiB by default
    proxy_read_timeout 120s;
}
```

Add HSTS at the proxy. WebSocket upgrades are not required.

## Option B: Native binary and systemd

Prebuilt Windows x86-64 archives are available on the
[releases page](https://github.com/tomasacebal/BDrive/releases). Linux x86-64 archives are
published by the tag release workflow. Build on the target architecture or from source with
[docs/BUILD.md](BUILD.md).

1. Create a service account and directories, then install the binary and web assets:

```sh
sudo useradd --system --home /var/lib/bdrive --shell /usr/sbin/nologin bdrive
sudo mkdir -p /opt/bdrive /var/lib/bdrive /etc/bdrive
sudo cp build/bdrive /opt/bdrive/bdrive
sudo cp -r web /opt/bdrive/web
sudo chown -R bdrive:bdrive /var/lib/bdrive /opt/bdrive /etc/bdrive
sudo chmod 700 /var/lib/bdrive
sudo chmod 750 /etc/bdrive
```

2. Configure the deployment and first administrator with the native CLI. The generated env file
is written atomically without the password; save the printed password:

```sh
sudo -u bdrive /opt/bdrive/bdrive setup \
  --port 8080 --host 127.0.0.1 \
  --data-dir /var/lib/bdrive --web-dir /opt/bdrive/web \
  --url https://drive.example.com --tunnel none \
  --email admin@example.com --name "Admin" \
  --env-file /etc/bdrive/bdrive.env
```

The env file contains `BDRIVE_DATA_DIR`, `BDRIVE_WEB_DIR`, `BDRIVE_HOST`, `BDRIVE_PORT`,
`BDRIVE_PUBLIC_URL`, `BDRIVE_COOKIE_SECURE` and transfer defaults. `chmod 600` is recommended if
the file contains deployment-specific values.

3. Install the systemd unit:

```sh
sudo cp deploy/bdrive.service /etc/systemd/system/bdrive.service
sudo systemctl daemon-reload
sudo systemctl enable --now bdrive
curl -fsS http://127.0.0.1:8080/api/health
```

The unit runs as `bdrive`, binds loopback, reads `/etc/bdrive/bdrive.env` when present, applies
systemd sandboxing and limits writes to `/var/lib/bdrive`.

4. Put Caddy on the host (or use `deploy/Caddyfile` as a template):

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

5. Open `https://drive.example.com` and sign in with the administrator credentials.

## Option C: Cloudflare Tunnel

Use this mode when the server is not directly reachable and is published through `cloudflared`.
It keeps request bodies bounded below Cloudflare origin limits and uses the Cloudflare transfer
profile (512 KiB chunks, four parallel chunks, five retries).

1. Keep BDrive on loopback (`BDRIVE_HOST=127.0.0.1`, `BDRIVE_COOKIE_SECURE=true`) and do not
   expose port 8080 publicly.
2. Create and route the tunnel:

```sh
cloudflared tunnel login
cloudflared tunnel create bdrive
cloudflared tunnel route dns bdrive drive.example.com
cloudflared tunnel --config deploy/cloudflared-config.yml run
```

Start from [deploy/cloudflared-config.yml.example](../deploy/cloudflared-config.yml.example),
replacing the tunnel id, credentials path and hostname. The generated config uses
`http://127.0.0.1:8080` as the origin.

3. Configure BDrive with the CLI:

```sh
./build/bdrive setup --port 8080 --host 127.0.0.1 \
  --url https://drive.example.com --tunnel cloudflare \
  --email admin@example.com --name "Admin"
```

This writes `bdrive.env` and `cloudflared-config.yml`, sets
`BDRIVE_DEPLOYMENT_MODE=cloudflare`, `BDRIVE_TUNNEL_MODE=cloudflare` and
`BDRIVE_COOKIE_SECURE=true`, and persists the Cloudflare transfer profile. Alternatively, as an
administrator, open **Settings -> Deployment mode**, choose **Cloudflare Tunnel** and save it as
the instance default (equivalent to `PATCH /api/settings` with
`{ "deployment_mode": "cloudflare" }`).

4. Keep `BDRIVE_MAX_REQUEST_BYTES` at or below 1 MiB. Effective limits and the active profile
are visible in Settings and `GET /api/settings`.
5. Downloads use bounded 2 MiB Range requests and stream directly to disk where the File System
Access API is available; audio/video use native HTTP Range streaming.

Cloudflare plan request limits are far above BDrive's default 1 MiB request cap. Upload sessions
expire after 24 hours; abandoned staging blobs are removed by periodic cleanup. If Cloudflare
Access is used, keep BDrive authentication and CSRF protection enabled.

## Configuration reference

Precedence: CLI flags > process environment > config file (`--config`, `BDRIVE_ENV_FILE` or
`./bdrive.env`) > defaults.

| Variable | Required | Default | Notes |
|---|---|---|---|
| `BDRIVE_HOST` | no | `127.0.0.1` | Use `0.0.0.0` only inside a container/private network behind a proxy. |
| `BDRIVE_PORT` | no | `8080` | Any port 1-65535; invalid values fall back to 8080. |
| `BDRIVE_DATA_DIR` | no | `data` | Directory for `bdrive.db`, `blobs/`, `tmp/archives/` (created on first start). |
| `BDRIVE_WEB_DIR` | no | `web` | Must contain `index.html`, JS modules, `styles.css` and `static/`. |
| `BDRIVE_COOKIE_SECURE` | no | auto | `true` forces `Secure` cookies; also detected from `X-Forwarded-Proto: https`. |
| `BDRIVE_MAX_FILE_BYTES` | no | `2147483648` | Per-file cap; values below 1 MiB are raised to 1 MiB. Quotas can tighten it further. |
| `BDRIVE_MAX_REQUEST_BYTES` | no | `1048576` | HTTP request body cap (64 KiB-16 MiB); upload chunks are capped at `min(this, 4 MiB)`. Keep at or below 1 MiB for Cloudflare Tunnel. |
| `BDRIVE_DEPLOYMENT_MODE` | no | `standard` | Initial transfer profile (`standard` or `cloudflare`); admins can change and persist it in Settings. |
| `BDRIVE_PUBLIC_URL` | no | empty | Public URL recorded by `bdrive setup`; shown in Settings and `GET /api/settings`. |
| `BDRIVE_TUNNEL_MODE` | no | `none` | Tunnel marker recorded by `bdrive setup` (`none` or `cloudflare`). |
| `BDRIVE_ENV_FILE` | no | `./bdrive.env` if present | Config file loaded by `bdrive serve`; `--config` overrides it and `--no-config` disables file loading. |

See also [deploy/bdrive.env.example](../deploy/bdrive.env.example).

## Data directory layout and permissions

```text
$BDRIVE_DATA_DIR/
  bdrive.db          SQLite metadata (WAL/SHM companions appear while running)
  blobs/             immutable content blobs (completed versions and active staging uploads)
  tmp/archives/      short-lived ZIP downloads (1 hour TTL)
```

- The service account needs write access only to the data directory (and `/etc/bdrive` if using
  `bdrive setup` to write the env file). Web assets can be read-only.
- Do not edit the database or blobs manually while the server is running.
- Blobs use random ids; user filenames never become paths.
- In-progress uploads stage blobs in `blobs/` with rows in `upload_sessions`/`upload_chunks`;
  only completed uploads become version rows, in a SQLite write transaction. Expired sessions
  (24 h TTL) are cleaned at startup, during upload operations and by the 60-second tick.
  Completed upload blobs are never removed by upload cleanup.
- Backups contain user names, emails, password hashes and share tokens; protect them accordingly.

## Backup and restore

SQLite runs in WAL mode. A consistent backup captures the database and `blobs/` together.

**Offline (simplest):**

```sh
docker compose stop bdrive
docker run --rm -v bdrive_bdrive-data:/data -v "$PWD":/backup alpine \
  tar -czf /backup/bdrive-backup-$(date +%F).tar.gz -C /data .
docker compose start bdrive
```

For native installs, stop `bdrive` with `systemctl stop bdrive`, archive `/var/lib/bdrive`, then
start it again.

**Online:** create a consistent SQLite backup with
`sqlite3 /var/lib/bdrive/bdrive.db ".backup '/backup/bdrive.db'"`, take or copy a filesystem
snapshot of `blobs/`, then copy blobs added after the snapshot. Blobs are immutable; a blob
copied after the database snapshot is harmless.

**Restore:** stop BDrive, replace the data directory contents from the backup, restore ownership
to the service account, start BDrive, verify `GET /api/health`, and sign in.

## Upgrades and rollback

1. Back up the data directory.
2. Deploy the new binary/image with the same `BDRIVE_DATA_DIR` and `BDRIVE_WEB_DIR` (or replace
   both binary and `web/` for a native install).
3. Verify `GET /api/health`, sign in, and perform a read/download smoke test.
4. If the new version fails, stop it, restore the previous binary/image and the backup if the
   schema changed.

Blood is pre-1.0. Pin the compiler/release archive checksum (Dockerfile and CI pin `v0.0.19` and
its SHA-256) and rebuild in CI rather than pulling moving toolchains.

## Hardening checklist

- [ ] TLS is terminated by a proxy with HSTS; port 8080 is not publicly reachable.
- [ ] `BDRIVE_DATA_DIR` is writable only by the service account; backups are encrypted or
      access-controlled.
- [ ] Administrator accounts use strong unique passwords stored in a password manager.
- [ ] Reverse proxy enforces request body limits, connection/rate limits and timeouts.
- [ ] Public editor links have an expiry and are reviewed periodically.
- [ ] Monitoring checks `/api/health` and free space on the data volume.
- [ ] You have read [SECURITY.md](../SECURITY.md) and the Blood crypto caveat in
      [docs/SECURITY.md](SECURITY.md).

## Troubleshooting

| Symptom | Check |
|---|---|
| Startup exits with code 1 | Logs say `BDrive failed to start`; verify `BDRIVE_DATA_DIR` is writable, port is free, and `BDRIVE_WEB_DIR` contains `index.html`. |
| Page loads unstyled or blank | Use browser console and `/app.js`; `BDRIVE_WEB_DIR` must point to the `web/` directory, not its parent. |
| `500 static_missing` | Static files are missing from `BDRIVE_WEB_DIR`; copy the complete `web/` directory. |
| `413` on upload | File exceeds `BDRIVE_MAX_FILE_BYTES`, remaining quota, or the request/chunk limit. Use the resumable chunk client and check effective limits in Settings or `GET /api/settings`. |
| Interrupted upload | Reload or sign in again; pending uploads in IndexedDB resume from the server's uploaded chunk set. Expired sessions (24 h) and canceled uploads are discarded. |
| Cookies not sent over HTTPS | Proxy must preserve `Host` and send `X-Forwarded-Proto: https`, or set `BDRIVE_COOKIE_SECURE=true`. |
| `413` JSON error on large text save | Browser text editing is capped at 900 KB; upload a new version for larger files. |
| Share link opens sign-in | Restricted links require sign-in; public links do not. |
| Config file ignored | Ensure it is `./bdrive.env`, `--config <file>` is passed, or `BDRIVE_ENV_FILE` is set; process environment variables override file values. |
| Caddy cannot obtain a certificate | DNS must point to the host and ports 80/443 must be reachable; check `docker compose logs caddy`. |
