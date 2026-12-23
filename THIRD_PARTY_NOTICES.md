# Third-Party Notices

This file records third-party components used by BDrive and the licensing status of the
repository. It does not change or replace any upstream license.

## BDrive project licensing

No project-level `LICENSE` file is currently included in this repository. Unless and until the
copyright holder adds one, no license is granted for copying, modifying, or redistributing
BDrive's original source code or brand assets. Contributors must not add license headers or
change the project's licensing terms without maintainer approval.

## Blood compiler, standard library and packages

BDrive is built with **Blood 0.0.19** (<https://github.com/anomalyco/blood>). Blood and the Blood
packages pinned in [`package.lock`](package.lock) — `sql`, `sql.sqlite`, `bsqlite`, `http`, `zip`,
`tls` and `schedule` — are Copyright (c) 2026 Anomaly and distributed under the MIT License.
A copy of the upstream Blood license is included at
[`third_party/blood/LICENSE`](third_party/blood/LICENSE).

Blood also incorporates or derives from third-party works whose notices are included upstream:
Unicode License V3, notcurses (Apache-2.0), Project Wycheproof (Apache-2.0) and Zstandard (BSD).
The upstream notices and Unicode license text are included at
[`third_party/blood/THIRD-PARTY-NOTICES.md`](third_party/blood/THIRD-PARTY-NOTICES.md) and
[`third_party/blood/UNICODE-LICENSE.txt`](third_party/blood/UNICODE-LICENSE.txt). Release
archives that contain a compiled Binary of BDrive should retain these files.

Blood's cryptography is marked pre-alpha and unaudited by the Blood project; see
[`SECURITY.md`](SECURITY.md) and [`docs/SECURITY.md`](docs/SECURITY.md).

## Brand and platform assets

The BDrive name, logo, icon and platform asset pack under [`assets/`](assets/) are project
branding assets and are not covered by an independent open-source license. See
[`assets/README.md`](assets/README.md) for usage notes. Before any commercial use of the mark,
verify that the required authorization exists.

## Deployment examples

The container and deployment examples reference external images and packages that are not
vendored in this repository: `ubuntu:24.04` and packages installed through `apt`, and
`caddy:2.8-alpine`. Their respective image and package licenses apply when those examples are
used. `tests/requirements.txt` pins Playwright for test-only browser automation (Apache-2.0);
it is not part of the BDrive runtime.
