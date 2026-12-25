# Build and revoke a read-only extension

Use the supported, security-patched Node.js versions listed in the Community quick start. Run npm ci and npm run build once. Run PORT=0 npm start, unlock the printed local address with the private .data/owner-key, create a practice company and make sure it has an active researcher. Keep the service on loopback. Use a second terminal in the same installation. This walkthrough uses no live data, API key or model.

## Build a checklist and sign it

The following POSIX shell commands create temporary example files outside the installation. Use a fresh ID for each publisher. Keep real signing keys private.

    umask 077
    demo=$(mktemp -d)
    demo=$(cd "$demo" && pwd -P)
    node -e 'const {publicKey,privateKey}=require("node:crypto").generateKeyPairSync("ed25519");const save=require("node:fs").writeFileSync;save(process.argv[1]+"/key.pem",privateKey.export({type:"pkcs8",format:"pem"}));save(process.argv[1]+"/public.pem",publicKey.export({type:"spki",format:"pem"}))' "$demo"
    npm run --silent sdk -- new traffic-review > "$demo/check.json"
    npm run --silent sdk -- check "$demo/check.json"
    npm run --silent sdk -- sign "$demo/check.json" "$demo/key.pem" > "$demo/v1.json"
    npm run --silent sdk -- verify "$demo/v1.json" "$demo/public.pem"
    npm run --silent sdk -- fingerprint "$demo/public.pem"
    echo "$demo"

For a real publisher obtain the public key independently through a trusted channel. Verify against that key. Stop on any error. The 64-character fingerprint identifies the signing key. A valid signature alone cannot establish the author's identity. Re-sign prototype packages with the current SDK.

In Extensions select a researcher. Preview v1.json, read the instructions and enter the independently computed fingerprint. Choose Install for the selected person. The grant belongs to that company and person. Another company must verify its own publisher. A local unsigned checklist is also allowed under an unpinned ID. A minimal SKILL.md has this form.

    ---
    name: source-review
    description: Review evidence
    ---
    Check each source against the original record.

Use regular UTF-8 files up to 8 KB, plain text, no links in the filesystem or parent traversal. Keep titles under 71 characters and skills under 901. No executable code, credentials or arbitrary URLs belong in the manifest. Treat the text as untrusted reference material.

## Read and revoke the installed checklist

Keep the practice office unpaused. In the researcher's Focus profile, choose **Manage skills**. The address contains the company ID after `/workspace/` and the employee ID in the `person` parameter. From the source installation folder that holds `.data/office.sqlite`, replace both uppercase placeholders below with those IDs and run this command. It uses the package's installed MCP client and the local checklist bridge.

```sh
node --input-type=module - OFFICE_ID EMPLOYEE_ID <<'JS'
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const [office, employee] = process.argv.slice(2);
const client = new Client({ name: "community-checklist-review", version: "1.0.0" });
try {
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: ["--import", "tsx", "server/extensions/mcp.ts", office, employee],
  }));
  const result = await client.callTool({
    name: "read_checklist",
    arguments: { id: "traffic-review" },
  });
  console.log(JSON.stringify(result, null, 2));
} finally {
  await client.close();
}
JS
```

The assigned researcher should receive “Check the source and record the evidence.” Repeat with an active researcher in a second, unpaused fictional company and expect `isError: true`. In the original company, choose **Remove grant** for the installed checklist in Extensions. Run the same read again with the original IDs and expect `isError: true`. Record the three outcomes in your private review. To continue to the optional upgrade example below, reinstall v1 for the original researcher first.

## Change permissions

Create a second version with the same ID and signing key.

    node -e 'const m=require(process.argv[1]); console.log(JSON.stringify({...m,version:"2.0.0",title:"Traffic review",skill:"Review the four aggregate counts.",permission:"analytics.summary",tool:"analytics_report"}))' "$demo/check.json" > "$demo/report.json"
    npm run --silent sdk -- sign "$demo/report.json" "$demo/key.pem" > "$demo/v2.json"
    npm run --silent sdk -- verify "$demo/v2.json" "$demo/public.pem"

Preview v2.json. Enter sample property 123 and choose Test offline. This checks report parsing using synthetic totals. It does not authenticate with Google. Choose Update, then review the paused grant. The old checklist is inaccessible. Approve access only after checking the property and researcher. The Analytics adapter is fixture-only in this interface. Its host contract is in server/extensions/extensions.ts and tests/unit/extensions/grants.test.ts. No Analytics credential is embedded or requested.

Export package downloads the current definition without credentials or permission to run. Roll back restores one prior version. A changed property or permission pauses access again. Remove grant deletes both installed versions immediately. The publisher pin stays to prevent substitution. Previously exported files and historical task evidence remain. Reload the library if another window changed the grant.

## Check the connector boundary

Run npm test for the in-memory grant tests and local MCP session. With Chrome installed, npm run qa builds signed examples and exercises the owner flow at two widths. For a local MCP client set the working directory to this installation and run npm run --silent mcp -- OFFICE_ID EMPLOYEE_ID with the actual IDs. Restrict access to trusted local processes with access to the database. The read_checklist tool accepts the installed ID. After removal the same call returns an error. The CRM pipeline_summary tool additionally requires a configured HTTPS origin and company credentials, which this walkthrough omits. No send tool is registered.

## Simulate locally

Run the command below after signing the example. The simulator uses an in-memory office and a disposable trust decision for the supplied package. It checks install, suspend, resume and removal, then closes the database. It never contacts a publisher or verifies identity. For real installations always verify separately.

    npm run --silent sdk -- simulate "$demo/v2.json"

Read the six flags under `checks`. The assigned employee must have access, while a coworker and another company are denied. Suspension must block access. Resuming must issue a fresh grant, and removal must deny access again. The simulator checks these conditions against the local registry and returns no grant values. It stops on any failed check. This exercise does not contact an analytics account.

The host derives the V1 descriptor from validated content. The package cannot supply different capabilities. The descriptor reports a canonical SHA-256 content digest, signer or local source, exact host API version 1, permission and rollback policy. Direct network access, dependencies, event subscriptions, UI slots and executable entrypoints are unavailable in this profile. Use the host-side typed client in sdk/extensions/extensions.ts and the examples in tests/unit/extensions/grants.test.ts for conformance. The registry and database stay inside the host.

Pause access blocks new reads and invalidates the current grant. Resume issues a fresh grant. Rollback keeps a manual pause in place. If permissions change, approve the change and then resume separately. To keep the current package during removal, select Keep a copy. This replaces the previous saved copy for this ID and office. The copy cannot be invoked. Export it or use Delete saved copy to erase it. Removing another installation does not delete a previously saved copy.

## Optional MCP read bridge

The sample browser always uses synthetic data. An operator may explicitly enable discovery on a private non-sample installation. An operator can connect the local stdio host separately to a trusted HTTPS gateway. The gateway must implement the stateless JSON response subset of [MCP 2025-06-18](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports). This is a constrained adapter for an operator-controlled gateway. It does not implement Google's OAuth flow, session management, streaming or generic remote tools.

The host reads environment variables with the prefix COMPANYOS_ followed by the uppercased office ID and _ANALYTICS_. Set ID, EMPLOYEE, PUBLISHER, PROPERTY and NONCE from the approved entry in the local authenticated Extensions response. These correspond to spec.id, employee, publisher, property and hash. Pin ENDPOINT to the approved HTTPS URL with no embedded credentials, query or fragment. Provide TOKEN from host secret storage only. Use an audience-bound, read-only credential issued for that endpoint and property. Keep these settings out of manifests, task prompts and exported packages. Restart the bridge with the new grant hash after an approval or resume. Revoke upstream credentials separately when decommissioning.

The employee calls analytics_summary with no arguments. Discovery must return a read-only analytics_summary tool whose sole input is the required string property, with additional properties forbidden. The host supplies the property. The response must have structuredContent with that property and metrics containing four integer strings in order of active users, events, page views and key events. Only those counts return to the employee. See tests/unit/extensions/remoteAnalytics.test.ts for the synthetic gateway and denial cases.

### Changing an installed extension

Read the current installation immediately before proposing a change. Include its hash and shareDigest in updates, rollback, suspension or removal. Show all additional recipients and explain that the operation clears their assignments. A changed snapshot requires fresh review. With an active signed Analytics extension use the configure action with the new property ID, current receipt and confirm set to true. This replaces the single rollback point and pauses access until a separate approval. Rollback across a property boundary also pauses access. Rebind any external gateway separately. No live property was tested by saving a configuration.

### Standalone tool activity

Each authorized local MCP read gets a host-generated run ID and action ID, a 15-second limit and one employee grant. The host checks the installation, action and employee before a read and before accepting the result. A pause followed immediately by a resume still invalidates earlier work. If the client disconnects, pending reads are canceled. Already submitted network requests cannot be recalled.

Open Extensions → Connected tool activity and choose Refresh activity for the last 20 attempts in this office with matching grants. Completed means the host accepted the result. It cannot confirm delivery to a client. Stopped includes changed permissions, cancellation and transport errors. Interrupted indicates a read without a terminal record after its deadline. Results and credentials are excluded. These records cover the local MCP read host only. No standalone read can send a message.

## Decision journal plugin v1

A journal listens to `project.accepted@1` in one office. The host applies the `local-receipt` action and renders its own project link, accepted timestamp, revision and total. The only filter fields are density (`compact`, `roomy`) and accent (`sage`, `clay`, `ink`). Additional operations, content fields and executable code are rejected. There is no network, employee access or separate model. One plugin cannot style another.

From the checkout, generate a starter and edit its title, lower-case ID, semantic version or filter.

```sh
node_modules/.bin/tsx sdk/sign-receipts.ts > journal.json
```

Use a private Ed25519 key stored outside the checkout. Keep the key private and distribute only the signed file. Provide the printed public fingerprint through a separate trusted channel.

```sh
node_modules/.bin/tsx sdk/sign-receipts.ts "$HOME/.config/companyos/publisher.pem" journal.json > signed-journal.json
```

The signature covers canonical JSON of the API tag and validated specification as a two-element array. The package digest binds publisher and specification. The built-in ID is reserved. An owner can install up to eight journals per office. No upgrade in place or historic replay. Removing a version clears its receipt history. Disable and keep it if retaining receipts matters.

The host transaction queues one receipt per enabled installation when a ready project becomes internally accepted. Pending receipts are checked after office actions, on server restart and on the existing minute tick in batches of up to 32 per office. A hold delays delivery. Retry resets failed rows for that exact enabled installation. Disabling drops its pending and failed rows and replaces its generation. Only the host can mark a receipt delivered. A successful retry cannot increment the same receipt twice. The most recent ten are shown. Use `npm run qa:hooks` after building for the synthetic owner journey.

### One-shot browser review for a signed Analytics installation

The browser gateway uses the same operator-pinned HTTPS contract described above. In a private non-sample process set the additional fields ACCOUNT (a short, non-secret account label) and DESK=1 under that same office prefix. Leave DESK unset to keep the browser gateway offline. Sample offices ignore these variables and use local responses. An account label is operator-provided and cannot verify a remote identity. Only configure a trusted read-only gateway with an audience-bound credential for exactly one property. One gateway per company is supported.

Inspection sends the handshake and tools/list. Discovery accepts up to 32 uniquely named operations and up to 4,096 characters for each input and output schema. The host never executes a discovered schema. Only the fixed analytics_summary read with the exact property input and explicit read-only hint is eligible. Other names never gain permission. A two-minute single-use ticket pins the catalog, installation, account, employee and current hold revisions. Reading lists the tools again before sending the one host-supplied property argument. Any change requires fresh review. Only the four validated metrics are returned, with a provenance label and operation ID. No gateway prose enters chat or authorization.

The local queue permits four outstanding checks per office, serializes each installation and gives a job up to 15 seconds including its wait. Disconnect suspends the installation. Stale handles cannot resume after a new grant. Upstream credentials must be revoked separately. Restart discards pending reviews and never retries calls. Active browser checks use transport cancellation. A remote server may still process a request already received. The separate stdio bridge has its own host configuration and does not consume browser tickets.

### Company blueprint fields

The closed company draft v1 format accepts an optional public template on a non-root role, a departmentLead marker on one named department member and an unassigned marker for the Unassigned placeholder. When present the markers must be true. Public templates preserve repeated specialties without reusing IDs. Review identifies an independent reviewer. Additional skills are proposals only.

All duties have enabled set to false. A heartbeat may request 15, 60 or 240 minutes in minutes. An assignment-report may request a time string (24-hour HH:MM), a named zone, a days array of unique integers from Sunday 0 through Saturday 6, and one missed-report policy in policy (review, skip, merge or replay). Provide all four report fields together. Event-only duties remain inactive descriptions. Older parsers can reject unfamiliar optional fields. Use the importer from the same release.

Use npm run qa:blueprint against a local build. The fixture creates an isolated company in memory. The automated round trip also exercises 50 people, 100 inactive duties, failed writes, a database reopen and release of the company hold. No owner credentials or live services are required.

### Build a report pack

Use Node and the private Ed25519 key from the signing walkthrough. Keep the private key outside the report and out of the repository.

    npm run --silent report -- new > "$demo/report-spec.json"
    npm run --silent report -- sign "$demo/report-spec.json" "$demo/key.pem" > "$demo/weekly.json"
    npm run --silent report -- verify "$demo/weekly.json"
    npm run qa:report

Customize the starter ID, title, numeric version, ordered columns and fictional statuses. The host accepts only companyos/report@1, pipeline-summary 1.0.0 with crm.summary and a disabled Friday proposal. The host owns all rendering and network operations. The example list accepts only due, later and missing. Real records and executable code have no place in this file. Verify checks the signature, exact dependency and sample totals. Compare the fingerprint independently. The browser test signs its own disposable example.

In Extensions choose a specialist, open Weekly sales review and select the signed file. Review the practice report and confirm the independent publisher fingerprint. One report per workspace. To update, keep the same ID, specialist and signing key and increment the version. Updates and one-step rollback leave the report disabled. Removing a grant invalidates pending reads. Imported files contain no account settings or permissions.

A host operator can opt into one-shot reads for an existing CRM connection. Keep COMPANYOS_CRM_ORIGIN at an approved HTTPS origin. Under COMPANYOS_ followed by the uppercase office ID and _CRM_ configure REPORT=1, KEY (read-only business credential), NAME (exact business name), EMPLOYEE (specialist ID) and NONCE (current pipeline-summary installation hash from the authenticated Extensions response). Restart after configuring. Rotation or revocation requires a fresh review. The sample host ignores these settings. No live CRM verification is implied.

### Local recall

The host supplies authorized rows to sdk/knowledge/recall.ts. The matcher returns at most three IDs with positive whole-word overlap in the first 480 characters. Related company notes come only from direct co-citations in accepted work by that employee in the same office. Chat checks the office, employee, exact query, current revisions and links before using a reviewed selection and accepting the answer. Run `npm run bench:recall` for a synthetic comparison of excerpt counts, characters and elapsed time. No provider token usage is measured.

### Antigravity compatibility check

The development command `npm run qa:antigravity -- --use-subscription` sends one fixed fictional question through the installed Antigravity CLI. It uses the signed-in CLI configuration and can consume account quota. Confirm your billing settings first. The explicit flag acknowledges the request. The command cannot verify the billing method or isolation, and is excluded from ordinary test runs.

The check targets CLI 1.5.30 and 1.5.31 with gemini-4-neon-high. Other versions stop before the prompt. The CLI revision is included in the result. The 1.5.31 probe reported 27,287 tokens for this one question. Keep this check manual. It requests a sandbox, disables slash expansion, sets session-only [permission denials](https://antigravity.google/docs/permissions/?tab=cli), and validates the event sequence, model, session, response schema, output consistency and usage. The CLI may retain its own session. The receipt only reports compatibility with this fictional question. An unknown failure, refusal or quota signal never triggers a retry or provider switch. Employee routing remains Codex-only.

## Monthly report arrivals

In Automations, choose an employee, a monthly comparison and when to compare it. Use manual totals alone or pin the sender’s Ed25519 public key in PEM format. Keep the private key with the sender. Preview, save the disabled draft, confirm the fingerprint and enable explicitly. Each new draft issues a new installation ID. A pause rejects deliveries. An office or employee hold prevents intake and scheduled checks.

For an approved loopback connector use the existing SDK signature format. This example constructs a fictional payload in memory. Replace the example office and installation with the exact approved pair when integrating.

```ts
import { publish } from "./sdk/workflows/event.ts";

const signed = publish({
  office: "studio",
  installation: "ef48d3c9-007d-4285-9235-146eaea46ac3",
  topic: "report.arrived",
  id: "visits-202603-r1",
  at: Date.now(),
  values: [202603, 1, 1000, 1120]
}, senderPrivateKey);
```

Send JSON to the local host at `POST /api/report-events` with Content-Type `application/json`. No owner token is required. The host checks the installation, office, signature, topic, active employee and five-minute signature window. The four integers are YYYYMM, positive revision, previous month total and current month total. Counts range from zero through ten billion. The approved metric comes from the saved installation. Never send names, message bodies, credentials or raw records.

- HTTP 202 with Recorded means the host saved a comparison for internal review. Pending waits for a scheduled check. Duplicate leaves the original outcome intact.
- Reuse the same delivery ID and payload for a retry. Re-sign with a fresh timestamp when necessary. Corrected totals require a higher revision and a new delivery ID. Each office and employee can accept up to 60 new revisions per rolling hour, across all metrics. Keep at most twelve distinct months pending per metric.
- A rejected delivery requires checking the signature, schedule, limits and latest revision before resubmission. There is no remote queue while this computer sleeps. Keep undelivered revisions upstream.
- On arrival compares immediately unless optional daily working hours are closed. Hours use the schedule time zone, include opening and exclude closing. Overnight windows can cross midnight. While closed, arrivals wait for the next eligible host check. A pause stops automatic comparisons. Manual checks remain available. Scheduled mode compares the latest pending revision for each month together. An empty check writes a skip. Revisions remain scoped to the office, employee, metric and month across key rotation and schedule edits. Changing a draft does not erase prior inputs or receipts. Re-enabling arrival mode consumes pending revisions for that metric when hours permit. Archiving stops the schedule and retains history.
- No model, CRM retrieval, publisher code, outbound message or payment runs here. This endpoint is separate from workflow events at `/api/events`.

## Share a private catalog offline

With the keys from the checklist example, put one to twelve reviewed extension manifests in a JSON array in manifests.json. Use distinct IDs. Review every instruction before signing. The compact signed result must fit in 8 KB.

    npm run --silent sdk -- catalog manifests.json "$demo/key.pem" > "$demo/catalog.json"
    npm run --silent sdk -- verify-catalog "$demo/catalog.json" "$demo/public.pem"

Only share catalog.json. Distribute the public key or fingerprint independently. The collection signature covers each signed package and its position. A complete older catalog can still verify. Confirm the latest version independently. A selected package is individually signed so it can use the same trial and installation steps as a standalone package.

A catalog containing only new local checklists supports combined installation for one employee. The catalog signature pins the ordered list and each signed package. After verification the host tests every component against temporary local data and issues one single-use receipt for ten minutes. Reordering, switching employee or office, changing provider settings, or installing one of the items separately requires another test. The host commits publisher pins, disabled installations and check records together. A failed install consumes the receipt. Activation, updates, additional assignments and removal remain independent per checklist. Mixed catalogs still support individual review. A catalog never authorizes a connector.
