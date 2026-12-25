# Workflow SDK v1

Use the typed contract in sdk/workflows/workflow.ts. Generate an example and review it.

    npm run --silent workflow -- new editorial-review > editorial.json
    umask 077
    openssl genpkey -algorithm Ed25519 -out "$HOME/companyos-signing.pem"
    npm run --silent workflow -- sign editorial.json "$HOME/companyos-signing.pem" > signed.json
    npm run --silent workflow -- verify signed.json

Keep the private key outside the checkout and use a new filename if the example path already exists. Publish the fingerprint through a separate trusted channel. The verify command checks integrity. It does not vouch for publisher identity. Treat each installation as a new trust decision.

An installation is scoped to one business, publisher and workflow ID. Every step has a named employee and a required list of output headings. The bundle declares a numeric API version, semantic release version, publisher, ID, title, internal.prepare capability, empty network list, manual, event or pipeline.changed trigger and one to three steps. No shell, external URL, credential, executable script or write scope is supported. On upgrade, revoke and re-review every step. To roll back, revoke and reinstall the previous verified bundle. Revocation stops queued work. Receipts remain for audit.

The included example fingerprint is 396ef0d96873f319fef0040b00799754884b1749f32cc9a0bad5152989a86f9b. Use it only for the demo. The private example key was never saved.

Use the Manager screen to preview a signed JSON file, check the fingerprint, assign employees and install. Manual assignments require review. Enabling the optional pipeline.changed trigger authorizes future aggregate changes from an operator-configured connector. Repeated events reuse the same receipt for an installation. Only Codex can execute live inference. A pending task waits for capacity and rechecks permissions before each step.

For a different connector, write a trusted adapter outside the data manifest. Normalize external data to a bounded internal objective, use Director.plan with the approved grant and a stable source ID, then enqueue the returned mission. Never pass raw secrets, database handles or network access to uploaded workflows. The reference adapters in plugins are first-party source modules. They are not a general third-party execution sandbox.

Run the conformance checks with npm test. The SDK tests cover signature tampering, cross-company installation, role retirement, grant removal, duplicate delivery, a paused handoff, independent output checks and regression rollback.

## Connect any local application

Generate a workflow as above. Before signing, change the trigger to "event" and add the following top-level property.

    "event": {"topic":"stock.low","fields":["remaining","threshold"]}

Review the instructions and required headings. Sign and install in Manager. Pin the public PEM of a separate Ed25519 connector key and copy the office and installation identifiers. Keep the connector private key with the local adapter. Installation authorizes recurring internal work and may consume quota.

Example TypeScript adapter run with tsx from the package root

    import { publish } from "./sdk/workflows/event.ts"
    import { createPrivateKey } from "node:crypto"
    import { readFileSync } from "node:fs"
    const [office, installation, keyFile] = process.argv.slice(2)
    const key = createPrivateKey(readFileSync(keyFile))
    const payload = publish({
      office, installation, topic: "stock.low", id: "change_1702",
      at: Date.now(), values: [4, 10]
    }, key)
    const result = await fetch("http://127.0.0.1:4318/api/events", {
      method: "POST", headers: {"content-type":"application/json"},
      body: JSON.stringify(payload)
    })
    if (result.status !== 202) throw Error("Delivery rejected")

Use one stable opaque ID per change. Retries must preserve the metrics and ID. Sign within five minutes of delivery. The service accepts up to 60 new events per installation per rolling hour. Values follow declared field order. Send only numeric aggregates, never credentials or personal data. Acceptance means queued or duplicate. Inspect Manager for completion. Revoking and reinstalling creates a new installation ID.

### Automatic workflow quiet hours

In Manager, expand Workflow templates and simulations, then Automatic workflow quiet hours. Choose two different times and the office time zone. Confirm to save. The rule repeats daily, including overnight. It follows the local clock during daylight saving changes. Both occurrences of a repeated time use the same rule. The end minute is outside the quiet period.

Signed deliveries still enter the queue. New event steps, pipeline monitor checks and automatic retries wait. Manual assignments, employee reminders and steps already running are unaffected. The local host checks pending workflows each minute while active. Pipeline reads require the monitor to be running. Existing approvals, revocations and budgets still apply.
