# Contributing to Agents Upstairs Community

Welcome! **Agents Upstairs Community** is an MIT-licensed, local-first AI company platform — and we welcome high-quality contributions from **both human developers and well-behaved AI coding agents**.

Whether you're fixing a bug, improving accessibility, adding a unit test, building a signed workflow/extension, or pointing an autonomous coding agent (like Google Jules, Codex, Claude Code, OpenHands, or Copilot) at an [`agent-ready`](https://github.com/The-code-giant/agents-upstairs-community/labels/agent-ready) issue, this guide sets the ground rules.

---

## 1. Quick Start for Contributors

### Prerequisites
- **Node.js `22.23+`** (with built-in `node:sqlite`) and `npm`

### Fork & Support the Project
1. **Fork** [`The-code-giant/agents-upstairs-community`](https://github.com/The-code-giant/agents-upstairs-community) to your GitHub account and create a focused feature branch off `main`.
2. **⭐ Star the repo (optional, genuinely appreciated!):** If you enjoy building with Agents Upstairs, leaving a star helps other developers discover the project and unlocks free community tooling (such as automated CodeRabbit PR reviews once we pass 10 stars). Every merged contributor is also credited in our README **Contributors** section.

### Local Development Loop
```bash
git clone https://github.com/<your-username>/agents-upstairs-community.git
cd agents-upstairs-community
npm ci
npx tsc --noEmit
npm run build
npm test
```

Start the local server with `npm start` (binds to `127.0.0.1` only; uses `.data/office.sqlite` which is gitignored).

---

## 2. Pull Request Standards

Every PR — human or AI-authored — must meet these minimum gates:

1. **One focused scope per PR:** Link to an existing issue (`Closes #<number>`) or explain the user-facing problem clearly. Do not bundle unrelated refactors, formatting sweeps, or dependency bumps.
2. **All local checks pass before opening a PR:**
   - `npx tsc --noEmit` — zero TypeScript errors
   - `npm run build` — clean Vite client bundle
   - `npm test` — all unit tests pass, plus **at least one new/updated regression test** covering your change
3. **UI craft & accessibility:** For frontend changes (`src/`), preserve the warm illustrated Agents Upstairs aesthetic, verify keyboard navigation and both desktop (`1440px`) and mobile (`375px`) layouts, and respect our strict Content Security Policy (**zero** `data:image/svg+xml` in CSS/HTML, no inline scripts).
4. **Local-first safety boundaries:**
   - Never weaken loopback-only binding (`127.0.0.1`), authentication, secret screening (`screenNote`), or approval gates for external actions.
   - Never commit `.data/`, `.env*`, SQLite files, personal emails, API keys, or real business records.
   - Always use fictional/synthetic names and `.example` domains in tests and docs.

---

## 3. AI-Assisted & Autonomous Agent Contribution Policy

Because Agents Upstairs is an autonomous AI company platform, we embrace AI coding agents — **under strict quality and anti-spam guardrails**:

### Where AI Agents Are Welcome
- Issues explicitly labeled **`agent-ready`** (or **`good first issue`**) with clear scope, file boundaries, and acceptance checks.
- Writing isolated unit/regression tests, fixing reproducible bugs, adding CLI/export ergonomics, and improving documentation accuracy.

### Mandatory Rules for AI-Assisted & Autonomous PRs
1. **Read `AGENTS.md` first:** Every coding agent must follow the repository contract in [`AGENTS.md`](AGENTS.md).
2. **Disclose AI involvement:** Check the appropriate box in the PR template (`Human + AI-assisted` or `Autonomous AI agent`) and name the tool/model used.
3. **Never submit unverified code:** The agent (or supervising human) must actually run `npx tsc --noEmit`, `npm run build`, and `npm test` and include exact results. PRs that fail GitHub Actions CI or lack tests for behavioral changes may be closed without review.
4. **No autonomous spam or drive-by rewrites:**
   - Do **not** run mass-PR bots across issues without human supervision or an explicit `agent-ready` / `jules` label.
   - Do **not** touch **`security-sensitive`** issues (authentication, OAuth token handling, database migrations, sandbox/CSP enforcement, or outbound email safety gates) with fully autonomous agents — those require human design and maintainer review.
5. **Respect maintainer review time:** Keep diffs small, readable, and strictly scoped. Explain *why* the change works in plain language — do not paste walls of auto-generated boilerplate.

---

## 4. Reporting Bugs & Requesting Features

- **Bugs:** Use the [Bug Report](https://github.com/The-code-giant/agents-upstairs-community/issues/new?template=bug_report.yml) template with Node version, OS, exact steps to reproduce in a fictional sample office, and expected vs. actual behavior.
- **Features:** Use the [Feature Request](https://github.com/The-code-giant/agents-upstairs-community/issues/new?template=feature_request.yml) template.
- **Agent-ready tasks:** Maintainers use the [Agent-Ready Task](https://github.com/The-code-giant/agents-upstairs-community/issues/new?template=agent_ready_task.yml) template to scope clean tasks for community agents and first-time contributors.

---

## 5. Security & Conduct

- **Security vulnerabilities:** Do **not** open a public issue. Follow [`SECURITY.md`](SECURITY.md) to report privately via GitHub Security Advisories.
- **Community standards:** All participants must follow our [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md).
- **Licensing:** By submitting a contribution, you agree that your original work is licensed under the repository's [MIT License](LICENSE).
