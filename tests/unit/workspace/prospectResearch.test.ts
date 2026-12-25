import { GoogleTools } from "../../../server/extensions/googleTools.ts";
import { scopedProspectChecks } from "../../../server/team/supervisor.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { createCompany } from "../../../server/team/companies.ts";
import { CompanyTools } from "../../../server/extensions/companyTools.ts";
import {
  publishedInboxes,
  inspectProspect,
} from "../../../server/extensions/prospectResearch.ts";

const page = "https://www.example.org/contact";
test("only visible same-domain public role inboxes are retained with separate routing evidence", async () => {
  const lines = [
    "Info@Example.org, info@example.org, beth@example.org, a+info@example.org, info@other.org, sales@example.org.invalid",
  ];
  assert.deepEqual(publishedInboxes(lines, "example.org"), [
    "info@example.org",
  ]);
  const html = async () =>
    Buffer.from(
      "<p>Email info@example.org</p><script>partners@example.org</script><p hidden>contact@example.org</p>",
    );
  const check = () => {};
  const item = await inspectProspect(page, check, html, async () => [
    { exchange: "mx.example.org" },
  ]);
  assert.equal(item.mx, true);
  assert.deepEqual(item.emails, ["info@example.org"]);
  assert.equal(
    (await inspectProspect(page, check, html, async () => [{ exchange: "." }]))
      .mx,
    false,
  );
  assert.equal(
    (
      await inspectProspect(page, check, html, async () => {
        throw Error();
      })
    ).mx,
    null,
  );
  assert.equal(
    (
      await inspectProspect(page, check, async () => {
        throw Error();
      })
    ).status,
    "unavailable",
  );
});
test("manager research uses only approved URLs, respects revocation, and never overwrites a prior lead", async (t) => {
  const lab = new Lab(":memory:", false);
  t.after(() => lab.db.close());
  const r = new Runner(lab);
  lab.db.exec(
    "CREATE TABLE IF NOT EXISTS profiles(office TEXT PRIMARY KEY,name TEXT,objective TEXT)",
  );
  const make = (name: string) =>
    createCompany(r, {
      name,
      type: "Agency",
      job: "Identify companies",
      employee: "Sam",
      role: "Researcher",
      signal: "Intent",
      contact: "Verified",
    });
  const o = make("Test Co"),
    other = make("Other Co");
  let count = 0,
    revoking = false;
  const tools: CompanyTools = new CompanyTools(
    r,
    async (url, check) => {
      count++;
      if (revoking)
        tools.act(o, { op: "revoke", version: tools.view(o).version });
      check();
      return {
        url,
        domain: "example.org",
        status: "read",
        emails: ["info@example.org"],
        mx: true,
        checked: Date.now(),
      };
    },
    JSON.stringify({ [o]: [page, page + "s"] }),
  );
  const manager = tools.view(o).managers[0].id;
  const grant = tools.act(o, { op: "allow", manager, version: "new" });
  tools.apply(o, manager, grant.version, "", { createCrm: true });
  const config = tools.view(o),
    raw = { research: [page, page] };
  assert.deepEqual(tools.view(other).research?.pages, []);
  assert.deepEqual(
    await tools.research(o, manager, config.version, raw, () => true),
    [],
  );
  assert.throws(() =>
    tools.act(o, {
      op: "research",
      version: config.version,
      enabled: true,
      pages: [page],
    }),
  );
  const approved = tools.act(o, {
    op: "research",
    version: config.version,
    enabled: true,
    pages: config.research!.pages,
  });
  assert.deepEqual(
    await tools.research(
      o,
      manager,
      approved.version,
      { research: ["https://unlisted.org/"] },
      () => true,
    ),
    [],
  );
  assert.equal(count, 0);
  const rows = await tools.research(
    o,
    manager,
    approved.version,
    raw,
    () => true,
  );
  tools.apply(o, manager, approved.version, "", raw, rows);
  assert.equal(count, 1);
  const view = tools.view(o);
  assert.equal(view.leads.length, 1);
  assert.equal(view.research?.results.length, 1);
  assert(!JSON.stringify(tools.available(o, manager)).includes("info@"));
  assert.equal(
    tools.available(o, manager)?.publicResearch?.results[0].staged,
    true,
  );
  tools.google = new GoogleTools(() => true);
  const copy = "A possible technology collaboration";
  tools.apply(
    o,
    manager,
    view.version,
    "",
    {
      outreach: [{ domain: "example.org", subject: "Partnership", body: copy }],
    },
    [],
    "project-one",
  );
  assert.equal(
    tools.available(o, manager, "project-one")?.outbox?.[0]?.body,
    copy,
  );
  assert.equal(
    tools.available(o, manager, "project-two")?.outbox?.[0]?.body,
    undefined,
  );
  assert.equal(tools.available(o, manager)?.outbox?.[0]?.body, undefined);
  assert(
    !JSON.stringify(tools.available(o, manager, "project-one")).includes(
      "info@",
    ),
  );
  const saved = tools.act(o, {
    op: "save",
    version: view.version,
    domain: "example.org",
    next: "Do not contact",
    stage: "Closed",
  });
  assert.deepEqual(
    await tools.research(o, manager, saved.version, raw, () => true),
    [],
  );
  tools.apply(o, manager, saved.version, "", raw, rows);
  assert.equal(tools.view(o).leads[0].stage, "Closed");
  revoking = true;
  assert.deepEqual(
    await tools.research(
      o,
      manager,
      tools.view(o).version,
      { research: [page + "s"] },
      () => true,
    ),
    [],
  );
  assert.equal(tools.view(o).research?.enabled, false);
  assert.equal(tools.view(o).manager, null);
});

test("specialist receipts are scoped to exact task domains and normalize www", () => {
  const checks = [{ domain: "example.org" }, { domain: "other.org" }];
  assert.deepEqual(
    scopedProspectChecks(checks, "Research https://www.example.org/contact"),
    [checks[0]],
  );
  assert.deepEqual(
    scopedProspectChecks(checks, "Research example.org.evil.com"),
    [],
  );
  assert.deepEqual(scopedProspectChecks(checks, "Research this company"), []);
  assert.deepEqual(scopedProspectChecks(checks, "Review OTHER.ORG"), [
    checks[1],
  ]);
});

test("partnership inquiry requires a visible explicit same-domain invitation", async () => {
  const inspect = (html: string) =>
    inspectProspect(
      page,
      () => {},
      async () => Buffer.from(html),
      async () => [],
    );
  assert.equal(
    (
      await inspect(
        "<h1>Technology Partnership</h1><p>Send us a message or email us at</p><p>partners@example.org</p>",
      )
    ).partnershipInquiry,
    true,
  );
  const longer =
    "<h1>Technology Partnership</h1><p>Integrate our products</p>" +
    "<p>Benefits</p>".repeat(20) +
    "<h2>How do I get involved?</h2><p>Email us at partners@example.org</p>";
  assert.equal((await inspect(longer)).partnershipInquiry, true);
  for (const html of [
    longer + "<p>No solicitations</p>",
    "<h1>Technology Partnership</h1><p>Email us at sales@example.org</p><p>partners@example.org</p>",
    "<h1>Technology Partnership</h1><p>Careers</p><p>Email us at partners@example.org</p>",
    "<h1>Technology Partnership</h1><p>partners@example.org</p>",
    "<h1>Technology Partnership</h1><p>Do not email us at partners@example.org</p>",
    "<h1>Technology Partnership</h1><p>Email us at partners@other.org</p>",
    "<h1>Technology Partnership</h1><p hidden>Email us at partners@example.org</p>",
    "<h1>Technology Partnership</h1><p>Use our form</p>",
    "<h1>Contact</h1><p>Email us at partners@example.org</p>",
    "<h1>Technology Partnership</h1><p>No solicitation. Email us at partners@example.org</p>",
  ])
    assert.equal((await inspect(html)).partnershipInquiry, false, html);
});
