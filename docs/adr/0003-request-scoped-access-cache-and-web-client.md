# ADR 0003: Request-scoped access cache and dependency-free virtualized web client

- Status: Accepted
- Date: 2026-12-23

## Context

BDrive's initial request path computed effective roles and item metadata per row, producing
repeated SQLite queries for directory listings, search results, archive traversal and activity
feeds. The browser client also rendered every row/card of large directories and eagerly loaded
all application modules. The deployment must remain a static, dependency-free web client and
must keep authorization semantics identical to the single-item path.

## Decision

- Load a request-scoped `AccessCache` once per list/search/activity/archive request: files,
  users, the caller's direct shares, stars, recents, version counts and shared-item markers.
  Evaluate effective roles, ancestor ownership, trash inheritance and link scope in memory using
  the same rules as `effective_role`. Add composite SQLite indexes for hot lookups.
- Keep the frontend as plain ES modules with no bundler or runtime dependencies. Lazily import
  `drive.js`, `share.js`, `preview.js`, `admin.js` and `settings.js` from `app.js`/`drive.js`.
- Virtualize large directories: list view renders only visible rows with top/bottom spacers
  above 150 items; grid view renders only visible cards positioned inside a sized container
  above 120 items.
- Cache completed view responses for 30 seconds, update selection state in place instead of
  re-rendering content, deduplicate quota refreshes, and invalidate the cache after mutations.
- Stream downloads in bounded 2 MiB Range windows with retries and stream directly to disk via
  the File System Access API when available for large files.

## Consequences

- Directory listing, search and concurrent listing latency improves substantially and query
  count is largely independent of item count; the trade-off is loading the metadata snapshot
  into memory per request.
- Authorization must keep the cached and non-cached code paths semantically equivalent; tests
  cover both single-item ACL checks and list/search/archive/share flows.
- Large directories render a bounded number of DOM nodes and keep memory use low on slow
  devices, at the cost of slightly more complex scroll/selection handling in `drive.js`.
- View cache freshness is bounded to 30 seconds and invalidated by mutations; external changes
  in another tab may appear after the cache window or refresh.
