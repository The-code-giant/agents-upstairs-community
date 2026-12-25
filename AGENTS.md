# AGENTS.md — Contributor Contract for AI Coding Agents

This file is the machine-readable engineering contract for AI coding agents (Google Jules, GitHub Copilot, OpenAI Codex, Claude Code, Antigravity, OpenHands, Aider, Cline, Cursor, etc.) contributing to **Agents Upstairs Community**.

## 1. Repository Overview

Agents Upstairs Community is a local-first, single-owner AI-operated company platform built with:
- **Runtime:** Node.js `22.23+` (ESM, native `node:sqlite`, TypeScript via `tsx`)
- **Frontend:** React 19 + Vite (`src/`)
- **Backend:** Local loopback HTTP server + orchestration engine (`server/`)
- **SDK & Plugins:** Signed declarative workflows & checklist SDK (`sdk/`, `plugins/`)
- **Tests:** Built-in `node:test` unit suite (`tests/unit/*/*.test.ts`) + Playwright browser suites (`tests/browser/`)

## 2. Mandatory Verification Commands

Before opening or updating ANY pull request, you MUST run and pass all three commands:

```bash
npx tsc --noEmit
npm run build
npm test
```

Do not claim tests pass unless you executed them on your final commit. Always add or update at least one focused regression test under `tests/unit/` for behavioral changes.

## 3. Codebase Map

- `server/runtime/` — CLI adapters (`cli.ts`, `agyCli.ts`), job execution & quota admission (`runner.ts`, `runSettings.ts`), failure classification.
- `server/operations/` — Main office coordinator (`officeService.ts`), recurring workflows (`recurringOperations.ts`), ongoing goals (`ongoingGoal.ts`), CEO heartbeat (`managerPulse.ts`).
- `server/team/` — Delegation, planning, review loops (`supervisor.ts`), organization chart (`organization.ts`), staff roster (`staff.ts`).
- `server/projects/` — Project state, Kanban data, internal apps, artifacts.
- `server/conversation/` — CEO & employee chat (`conversations.ts`, `localDesk.ts`).
- `server/extensions/` — Local CRM & tools (`companyTools.ts`), Gmail OAuth (`googleTools.ts`), GitHub skill & persona importers (`repository.ts`, `personaImport.ts`).
- `server/knowledge/` — Company Memory (`notebook.ts`, `autoMemory.ts`), Work Graph (`workGraph.ts`).
- `src/` — Warm illustrated React UI (`office/`, `projects/`, `team/`, `conversation/`, `operations/`, `extensions/`, `execution/`, `app/`).

## 4. Non-Negotiable Safety & Architecture Rules

1. **Strict CSP (`default-src 'self'`):** Never use `data:image/svg+xml` in CSS or HTML, and never add inline `<script>` tags or external CDN dependencies.
2. **Loopback-Only Security:** Never relax `127.0.0.1` binding, `Origin` checks, authentication checks, or `screenNote` secret filtering.
3. **No Silent External Actions:** Never allow agents to send emails, spend money, or modify external systems without explicit owner authorization/policy checks.
4. **No Secrets or Real Data:** Never commit `.data/`, SQLite files, tokens, API keys, `/Users/...` paths, or real emails/domains. Use fictional names and `.example` domains in tests.
5. **No Unscoped Rewrites:** Keep changes minimal and strictly tied to the linked issue. Do not reformat unrelated files, rename existing SQLite tables/columns destructively (use safe additive `ALTER TABLE` migrations wrapped in `try/catch`), or remove existing tests.
6. **Respect `security-sensitive` Issues:** Do not open autonomous PRs for issues labeled `security-sensitive` unless directly supervised by a human maintainer.

## 5. PR Submission Checklist

- Pick an issue labeled `agent-ready` (or `good first issue`).
- Include `Closes #<issue-number>` in the PR description.
- Clearly disclose the AI agent and model used in the PR template.
- Keep the PR summary concise: what changed, why, and exact verification commands run.
