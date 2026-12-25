import test from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab";
import { Runner } from "../../../server/runtime/runner";
import { SalesKeys } from "../../../plugins/sales/salesKeys";
import { prospects } from "../../../plugins/prospects/prospects";

test("research keys expire, cannot outlive holds, restart, revocation or evidence changes", (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  const runner = new Runner(lab);
  let now = 1000;
  const keys = new SalesKeys(runner, () => now);
  const domain = "test.invalid",
    employee = "studio-researcher";
  const run = (cmd: object) => prospects(lab.db, "studio", cmd);
  run({ kind: "enable" });
  run({
    kind: "assess",
    candidate: {
      domain,
      verified: true,
      matches: true,
      observed: new Date().toISOString().slice(0, 10),
      source: "https://test.invalid/",
      signal: "New office",
      profile: "Retail",
      role: "Owner",
      history: "clear",
    },
  });
  const revision = run({
    kind: "sales",
    domain,
    revision: "",
    event: { kind: "decision", choice: "Shortlist" },
  }).rows[0].sale.revision;
  const grant = () =>
    keys.owner("studio", { kind: "grant", domain, revision, employee });
  assert.throws(() =>
    keys.owner("studio", {
      kind: "grant",
      employee: "studio-manager",
      domain,
      revision,
    }),
  );
  let auth = "SalesKey " + grant().secret;
  const read = () => keys.agent("studio", auth, { kind: "read" });
  assert.equal("domain" in read(), true);
  assert.throws(() =>
    new SalesKeys(runner).agent("studio", auth, { kind: "read" }),
  );
  assert.throws(() => keys.agent("cloud", auth, { kind: "read" }));
  assert.throws(() =>
    keys.agent("studio", auth, { kind: "propose", text: "no" }),
  );
  assert.throws(() => keys.agent("studio", auth, { kind: "read", employee }));
  now += 600000;
  assert.throws(read);
  auth = "SalesKey " + grant().secret;
  runner.holds.change("studio", true, 0);
  runner.holds.change("studio", false, runner.holds.state("studio").revision);
  assert.throws(read);
  const issued = grant();
  auth = "SalesKey " + issued.secret;
  keys.owner("studio", { kind: "revoke", id: issued.grants[0].id });
  assert.throws(read);
  auth = "SalesKey " + grant().secret;
  const note = keys.agent("studio", auth, {
    kind: "propose",
    text: "Check buyer scope",
  });
  assert("id" in note);
  const held = runner.holds.state("studio");
  runner.holds.change("studio", true, held.revision);
  runner.holds.change("studio", false, runner.holds.state("studio").revision);
  assert.throws(() =>
    keys.owner("studio", { kind: "review", id: note.id, choice: "Accepted" }),
  );
  assert.equal(
    keys.owner("studio", { kind: "list" }).notes[0].available,
    false,
  );
  assert.throws(read);
  auth = "SalesKey " + grant().secret;
  run({
    kind: "sales",
    domain,
    revision,
    event: { kind: "decision", choice: "Reopen" },
  });
  assert.throws(read);
  assert.throws(() =>
    keys.owner("studio", { kind: "review", id: note.id, choice: "Accepted" }),
  );
  assert.equal(
    keys.owner("studio", { kind: "review", id: note.id, choice: "Dismissed" })
      .notes[0].state,
    "Dismissed",
  );
});
