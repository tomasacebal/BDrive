# Security Policy

## Reporting a vulnerability

Do not open a public issue for security vulnerabilities.

Use GitHub's private vulnerability reporting for this repository (the **Security** tab on
<https://github.com/tomasacebal/BDrive> -> **Report a vulnerability**). If private reporting is
unavailable in your browser, contact the repository owner directly through GitHub and request a
private channel before sharing details.

Please include:

- affected commit or release version and deployment mode (standard or Cloudflare Tunnel);
- affected component (HTTP API, upload/download protocol, authentication, sharing/ACL, web
  client, CLI/config loading, container or deployment examples);
- a minimal reproduction or proof of concept and the observed impact;
- relevant logs or HTTP requests with cookies, passwords, tokens and personal data removed.

## Supported versions

Security fixes are applied to the latest release tag and the `main` branch when practical.
Older releases and forks are not guaranteed to receive fixes. Check the latest release at
<https://github.com/tomasacebal/BDrive/releases>.

## Scope and upstream caveat

In scope: BDrive's Blood backend, web client, CLI/config handling, upload/download protocol,
authentication, authorization and deployment examples in this repository.

Out of scope: vulnerabilities in the Blood compiler/language/runtime itself (report those to
<https://github.com/anomalyco/blood>), vulnerabilities requiring a compromised host or browser,
and findings that rely on a deliberately insecure deployment (for example plain HTTP exposed
directly to the internet).

Blood 0.0.19 is a pre-alpha language and its cryptography is explicitly marked unaudited by
the Blood project. BDrive mitigates this by terminating TLS in a reverse proxy and documenting
the bounds of its security controls in [`docs/SECURITY.md`](docs/SECURITY.md). Review that
document before exposing an instance to untrusted networks.

## Disclosure

Reports are reviewed on a best-effort basis. Please allow time for confirmation and a fix before
public disclosure; coordinated disclosure timing can be discussed in the private report.
There is no bug bounty program.
