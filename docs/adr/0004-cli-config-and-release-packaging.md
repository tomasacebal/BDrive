# ADR 0004: Native CLI configuration and reproducible release packaging

- Status: Accepted
- Date: 2026-12-23

## Context

Operators previously had to export multiple environment variables and create the first admin
through the browser wizard. Cloudflare Tunnel deployments also need a matching env file, a
Cloudflare ingress example and a non-default transfer profile. Release artifacts should be
produced from pinned toolchains and checked checksums, while the runtime server must keep
working with existing environment-only deployments.

## Decision

- Implement `bdrive setup` and `bdrive serve` inside the native binary:
  - `setup` validates port, host, directories, public URL and tunnel mode; writes an env file
    and (for Cloudflare mode) a `cloudflared-config.yml`; initializes the database; creates the
    first administrator with an Argon2id-hashed auto-generated password printed once; persists
    the chosen transfer profile; refuses already-initialized data directories.
  - `serve` is the default command (`bdrive` with no arguments also serves). It loads
    `--config`, `BDRIVE_ENV_FILE` or `./bdrive.env`; CLI flags override process environment,
    which overrides config-file values. Missing config files are ignored unless explicitly
    requested.
- Keep setup files atomic (`Fs.write_atomic`) and avoid writing the admin password to disk.
- Pin Blood 0.0.19 and package versions via `package.lock` and archive SHA-256 sums in the
  Dockerfile and CI workflows.
- Package releases with `scripts/package-release.ps1` for Windows and the tag-triggered
  `release.yml` workflow for Linux x86-64, including checksums and third-party notices.

## Consequences

- Fresh deployments can be configured and initialized from a single command without a browser
  session, and the same generated config can be consumed directly by `bdrive serve`.
- Precedence rules must be documented and tested (`tests/cli_e2e.mjs` covers config loading,
  port overrides, generated credentials, rejection of overwrites and re-initialization).
- Config files do not contain the admin password; losing the printed password requires an
  administrator password reset through an existing admin account or a fresh data directory.
- Linux release artifacts are automated on tags; Windows packaging remains script-driven in
  this repository.
