# Security Policy

## Supported Versions

Security fixes apply to the latest Community release on `main` (`v0.15.x`).

## Reporting a Vulnerability

**Please do not report security vulnerabilities in public GitHub issues or pull requests.**

Use GitHub's built-in private vulnerability reporting:
1. Open the repository's **Security** tab (`https://github.com/The-code-giant/agents-upstairs-community/security/advisories`).
2. Click **Report a vulnerability** to submit a private advisory.

Include:
- The commit SHA or release tag (`SOURCE.json` revision)
- Affected component and clear minimal reproduction steps using **fictional/synthetic data only**
- Impact assessment (e.g., loopback bypass, secret leakage, unauthorized external dispatch, SQLite injection, XSS/CSP bypass)

**Never include** real owner keys, local passwords, OAuth tokens, `.data/office.sqlite` files, or private company data in any report.

## Security Model Boundaries

- Agents Upstairs Community is designed as a **single-owner loopback (`127.0.0.1`) service**. Exposing the local port to the public internet is unsupported.
- Local login protects the browser session, not at-rest disk encryption of `.data/office.sqlite`. Protect your OS account and `.data/` directory accordingly.
