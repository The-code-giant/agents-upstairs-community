import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { OfficeService } from "../../../server/operations/officeService.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";

test("owner permission, staging, isolation, revocation and retained records", (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  const tools = new Runner(lab).companyTools;
  const o = "studio",
    m = tools.view(o).managers[0].id;
  const proposal = {
    createCrm: true,
    domains: ["example.org", "unrelated.org"],
  };
  assert.deepEqual(tools.apply(o, m, "new", "Find example.org", proposal), []);
  assert.throws(() =>
    tools.act(o, { op: "allow", version: "new", manager: "studio-researcher" }),
  );
  const grant = tools.act(o, { op: "allow", version: "new", manager: m });
  tools.apply(o, m, grant.version, "Review example.org", proposal);
  assert.equal(tools.view(o).mode, "local");
  assert.equal(tools.view(o).leads.length, 0);
  assert.equal(tools.view("cloud").mode, "none");
  const ready = tools.act(o, {
    op: "staging",
    enabled: true,
    version: tools.view(o).version,
  });
  tools.apply(o, m, ready.version, "Review example.org", proposal);
  const staged = tools.view(o);
  assert.deepEqual(
    staged.leads.map((l) => l.domain),
    ["example.org"],
  );
  const edited = tools.act(o, {
    op: "save",
    domain: "www.example.org",
    stage: "On hold",
    next: "Check identity",
    version: staged.version,
  });
  assert.equal(edited.leads.length, 1);
  assert.throws(() => tools.act(o, { op: "revoke", version: staged.version }));
  const revoked = tools.act(o, { op: "revoke", version: edited.version });
  assert.equal(revoked.staging, false);
  assert.deepEqual(
    tools.apply(o, m, edited.version, "Review unrelated.org", proposal),
    [],
  );
  assert.equal(tools.view(o).leads[0].stage, "On hold");
  assert.equal(tools.available(o, m)?.leadCount, undefined);
});
test("manager chooses CRM while assigning, requests are not grants", async (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  const runner = new Runner(lab, async () => ({
    status: "ok",
    tokens: 4,
    text: JSON.stringify({
      action: "assign",
      employee: name,
      task: "Identify target segments",
      criteria: "Support recommendations",
      reason: "Research fit",
      tools: {
        createCrm: true,
        requests: [
          { tool: "Mailbox", reason: "Follow up with eligible prospects" },
        ],
      },
    }),
  }));
  const desk = new OfficeService(new Conversations(runner));
  const name = runner.team
    .get("studio")
    .employees.find((e) => e.role === "Researcher")!.name;
  const tools = runner.companyTools;
  const m = tools.view("studio").managers[0].id;
  tools.act("studio", { op: "allow", manager: m, version: "new" });
  desk.start("studio", {
    goal: "Build a sales pipeline",
    id: randomUUID(),
    employee: "",
    due: "",
    limit: 5,
    recall: false,
  });
  await desk.advance("studio", desk.list("studio")[0]);
  const view = tools.view("studio");
  assert.equal(view.createdBy, m);
  assert.equal(view.requests[0].tool, "Mailbox");
  assert.equal(desk.list("studio")[0].state, "Assigned");
  assert.equal(
    tools.act("studio", {
      op: "dismiss",
      tool: "Mailbox",
      version: view.version,
    }).requests.length,
    0,
  );
});
