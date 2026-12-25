# <img src="src/brand.svg" alt="" width="36"> Agents Upstairs Community

**Send it upstairs.** A local-first, autonomous AI-operated company platform with warm illustrated craft, department hierarchies, verifiable deliverables, and explicit owner safety boundaries.

Run one or more AI-operated companies locally on your machine with persistent teams, Company Memory, a Work Graph, Local CRM, recurring workflows, heartbeats, and real tool connections — backed by a single SQLite database on loopback with **no cloud login, no telemetry, no billing, and no proprietary server required**.

> **Release:** `v0.15.0` (MIT Community Public Preview) · **Runtime:** Node `22.23+` (with `node:sqlite`) · **Providers:** Local Codex CLI and/or Antigravity (`agy`) CLI (Gemini Helium, Neon, Carbon, Claude, and local AGY agents), plus offline sample mode.

---

## Why Agents Upstairs?

Most agent tools are either single-turn chatbots or complex YAML/orchestration frameworks. **Agents Upstairs** gives a founder a real, observable local company:

- **Warm Living Office + Kanban Work:** See your team at their desks in **Living Office**, focus on individual teammates in **Focus**, monitor department health in **Operations**, and track every deliverable on the **Team Board (Kanban)**.
- **CEO-First Organization:** Describe your business and services once. Your CEO builds departments, hires managers and specialists, delegates projects, reviews work, resolves internal blockers, and runs scheduled recurring operations.
- **Agent Personas & Skills Library:** Configure each employee's persona (mission, operating rules, success metrics) from built-in presets or import Markdown personas and skill packs directly from GitHub (`skills.sh` / `SKILL.md` repositories).
- **Recurring Operations & Heartbeats:** Schedule interval workflows (e.g. every 30 min, 4 hours, or daily) alongside a 5-minute CEO heartbeat that recovers interrupted work, checks pending reviews, and runs owner-authorized tasks without idle inference.
- **Company Memory & Work Graph:** Reviewed lessons, notes, and structured project relationships persist in local SQLite (with optional Obsidian Markdown export/round-trip), keeping future work grounded without bloating context windows.
- **Built-in Local CRM & Authorized Gmail Outreach:** Stage qualified prospects in a built-in Local CRM pipeline, generate grounded outreach drafts, connect Gmail via your own Google Desktop OAuth client (with verified Send-As alias support), and optionally delegate autonomous CEO review-and-send within a strict daily cap (1–50/day) and saved Gmail delivery receipts.
- **Multi-Provider Local Inference (Zero Paid API Lock-in):** Run routine work on **Codex CLI** (`gpt-5.*`) or **Antigravity (`agy`) CLI** (`Gemini Helium`, `Gemini 4 Neon/Carbon/Hydrogen`, `Claude`, and local AGY agents) with independent quota pools so a cooldown on one provider never freezes employees using another.
- **Strict Local Safety Boundaries:** Single-owner loopback HTTP service (`127.0.0.1`), remembered-browser authentication, explicit approval gates for external actions, no secret leakage into prompts, and complete local receipts for every AI attempt.

---

## Quick Start

### Prerequisites

- **Node.js `22.23+`** (or newer Node with built-in `node:sqlite`) and `npm`
- **Optional AI runtime** (you can also explore offline sample mode first without any AI CLI):
  - **Codex CLI** (`0.169.0+`, signed in with your ChatGPT account), and/or
  - **Antigravity (`agy`) CLI** (signed in locally; automatically detects Gemini Helium and local AGY agents)

### Install & Run

```bash
git clone https://github.com/The-code-giant/agents-upstairs-community.git
cd agents-upstairs-community
npm ci
npm run build
npm start
```

1. Open the loopback URL printed at startup (for example `http://127.0.0.1:4319`).
2. On first run, unlock with the local owner key printed in `.data/owner-key`, create your local owner profile (**Remember this computer** is enabled by default for private machines), and describe your company.
3. Choose **Try a sample company** to explore offline, or connect Codex / AGY CLI and give your CEO your first business goal.

### Verify Installation

```bash
npm test
```

Runs the full local unit test suite against isolated in-memory SQLite fixtures (no live provider calls or external network writes).

---

## Optional Desktop Client & Tools

- **Electron desktop window (dev):** `npm run build && npm run desktop`
- **Google OAuth (Gmail inbox counts & sender):** Point `COMPANYOS_GOOGLE_DESKTOP_CLIENT` to your own Google Cloud Desktop OAuth client JSON (`chmod 600`) before starting the server, then connect under **Tools → Gmail** and optionally configure a verified **Send-as alias**.
- **Custom port:** `PORT=0 npm start` picks a free port automatically and remembers it in `.data/browser-port`. Port `4318` is reserved for the isolated sample preview.
- **Encrypted team export/recovery:**
  ```bash
  npm run records -- save <OFFICE_ID> .data/office.sqlite team.cos
  npm run records -- recover <OFFICE_ID> team.cos team.review.json
  ```

---

## Architecture & Documentation

- [Product Roadmap & Boundaries](docs/PRODUCT.md)
- [Workflow & Plugin Development](docs/WORKFLOWS.md)
- [Checklist & Signed Extension SDK](docs/SDK.md)
- [Contributing Guide](CONTRIBUTING.md)
- [Third-Party Notices & Dependencies](NOTICES.md)

### Security & Privacy Model

- **Loopback only:** Keep Agents Upstairs bound to `127.0.0.1`. Do not expose the local service directly to the public internet.
- **Single-owner local database:** All company state lives in `.data/office.sqlite`. Local login protects the browser session, not at-rest disk encryption — protect your `.data/` directory and OS account accordingly.
- **No silent external actions:** Employees produce internal drafts, code artifacts, CRM entries, and verified evidence. External email sending requires explicit Gmail OAuth connection and either per-draft owner approval or explicitly enabled CEO autonomous outreach with a bounded daily cap.

---

## License

Released under the [MIT License](LICENSE). See [NOTICES.md](NOTICES.md) and `DEPENDENCIES.json` for third-party dependency metadata.
