# Architecture Decision Records

Architecture Decision Records (ADRs) capture significant technical decisions, the context and
constraints behind them, and their consequences. They describe the current system; old decisions
are superseded by new ADRs rather than rewritten silently.

| ADR | Title | Status |
|---|---|---|
| [0001](0001-native-blood-sqlite-blob-store.md) | Native Blood server with SQLite metadata and filesystem blobs | Accepted |
| [0002](0002-resumable-chunk-uploads-and-cloudflare-profile.md) | Resumable indexed chunk uploads and Cloudflare Tunnel deployment profile | Accepted |
| [0003](0003-request-scoped-access-cache-and-web-client.md) | Request-scoped access cache and dependency-free virtualized web client | Accepted |
| [0004](0004-cli-config-and-release-packaging.md) | Native CLI configuration and reproducible release packaging | Accepted |

## Adding an ADR

Copy the structure below into `NNNN-short-title.md`, use the next sequential number, link it from
this index and from related documentation, and keep it to one or two pages.

```markdown
# ADR NNNN: Title

- Status: Proposed | Accepted | Superseded by ADR-XXXX
- Date: YYYY-MM-DD

## Context
What problem and constraints require a decision?

## Decision
What was chosen?

## Consequences
What becomes easier, what trade-offs are accepted, and what must future changes preserve?
```
