# ADR 0001: Native Blood server with SQLite metadata and filesystem blobs

- Status: Accepted
- Date: 2026-12-23

## Context

BDrive is a self-hosted file storage service intended to be deployed as a small number of
artifacts on a single node. The implementation language is Blood. The deployment must work
without a separate database server, application runtime, cache or object-storage service, and
must keep user-supplied names out of filesystem paths.

## Decision

- Compile the HTTP server, routing, domain logic, persistence access and CLI into one native
  Blood executable using the pinned Blood packages `sql`, `sql.sqlite`, `http` and `zip`.
- Store metadata in a local SQLite database (`$BDRIVE_DATA_DIR/bdrive.db`) in WAL mode with
  foreign keys enabled. Use additive schema migrations so existing data directories remain
  readable.
- Store file content as immutable, randomly named blobs under `$BDRIVE_DATA_DIR/blobs/`, with a
  new blob for every version, copy, restore and text edit.
- Serve the browser client as static ES modules from `$BDRIVE_WEB_DIR`; there is no browser
  build pipeline or external CDN.
- Run HTTP, SQLite and blob I/O on a single-threaded reactor. Completion and settings updates
  that touch multiple rows use SQLite write transactions.

## Consequences

- Deployment is a binary, the `web/` directory and a writable data directory. No Node.js,
  external database or cache is required at runtime.
- The single-threaded reactor keeps ACL checks, chunk writes and quota validation free of
  cross-thread races, but CPU-bound work (Argon2id, SHA-256, ZIP assembly) is serialized.
- Horizontal scaling is not provided; deployments are single-node and scale by increasing
  resources on that node. Backup procedures must capture SQLite and `blobs/` together.
- Blood 0.0.19 is pre-alpha and its cryptographic library is unaudited. TLS termination is
  delegated to a reverse proxy; the caveat is documented in `docs/SECURITY.md`.
