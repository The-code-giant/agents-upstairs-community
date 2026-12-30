import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import {
  CRM_CSV_BYTES,
  CrmCsvError,
  crmCsvBatches,
  parseCrmCsv,
} from "../../../server/extensions/crmCsv.ts";
import type {
  CrmCsvBatch,
  CrmCsvPreview,
} from "../../../server/extensions/companyTools.ts";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { serializeCrmLeadsCsv } from "../../../src/projects/localCrmCsv.ts";

test("CRM CSV reads the local export, escaped quotes, CRLF and embedded line breaks", () => {
  const original = {
    company: 'Finch, "Fox" Café',
    domain: "WWW.Finch.Example",
    stage: "Proposal ready" as const,
    serviceFit: "Plan\r\nand build",
    next: "Review\nfit",
    source: "Referral",
  };
  const csv = serializeCrmLeadsCsv([original]);
  assert.deepEqual(parseCrmCsv("\uFEFF" + csv), [
    {
      ...original,
      domain: "finch.example",
      serviceFit: "Plan and build",
      next: "Review fit",
    },
  ]);
  assert.deepEqual(
    parseCrmCsv("Stage,domain\nqualified,https://www.Finch.Example.:443/path"),
    [{ stage: "Qualified", domain: "finch.example" }],
  );
});

test("CRM CSV neutralizes formula prefixes, including whitespace, without double escaping", () => {
  const [row] = parseCrmCsv(
    'domain,company,serviceFit,next,source\nfox.example,"=SUM(1,2)", +2,-3,\t@team',
  );
  assert.deepEqual(row, {
    domain: "fox.example",
    company: "'=SUM(1,2)",
    serviceFit: "'+2",
    next: "'-3",
    source: "'@team",
  });
  assert.deepEqual(
    parseCrmCsv("company,domain\n'=text,fox.example\nA+B,finch.example"),
    [
      { company: "'=text", domain: "fox.example" },
      { company: "A+B", domain: "finch.example" },
    ],
  );
});

test("CRM CSV rejects ambiguous headers and quoting, but skips malformed individual rows", () => {
  for (const input of [
    "",
    "company\nFinch",
    "domain\n",
    "domain,DOMAIN\nfinch.example,x",
    "domain,next,nextStep\nfinch.example,y,z",
    "domain,owner\nfinch.example,x",
    'domain\n"unclosed',
    'domain\na"b.example',
    'domain\n"finch.example"x',
  ]) {
    assert.throws(() => parseCrmCsv(input), CrmCsvError);
  }
  const rows = parseCrmCsv([
    "domain,stage", "missing.example", "extra.example,,", "bad.example,Other",
    "invalid,", "-bad.example,", "user@fox.example,", "fox.example:88888,",
    "fox.example,Research",
  ].join("\n"));
  assert.deepEqual(rows, [
    ...Array(7).fill(null),
    { domain: "fox.example", stage: "Research" },
  ]);
  assert.throws(
    () => parseCrmCsv("domain\n" + "a.example\n".repeat(501)),
    /500 leads/,
  );
  assert.throws(
    () => parseCrmCsv("domain\n" + "é".repeat(CRM_CSV_BYTES / 2)),
    /500 KB/,
  );
});

function setup(t: TestContext) {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  const runner = new Runner(lab);
  const tools = runner.companyTools;
  for (const office of ["studio", "cloud"] as const) {
    const manager = tools.view(office).managers[0].id;
    tools.grantLocalCrm(office, manager, false);
    tools.apply(office, manager, tools.view(office).version, "", {
      createCrm: true,
    });
  }
  return {
    tools,
    db: lab.db,
    holds: runner.holds,
    version: tools.view("studio").version,
  };
}

function confirm({ id, version }: CrmCsvPreview) {
  return { op: "importCsv", id, version, confirm: true } as const;
}

test("CRM CSV keeps a full-length field and its single formula guard through import and export", (t) => {
  const { tools, version } = setup(t);
  const tail = "x".repeat(219);
  const original = {
    domain: "limit.example",
    stage: "Research" as const,
    company: "=" + tail,
    serviceFit: "+" + tail,
    next: "-" + tail,
    source: "@" + tail,
  };
  const csv = serializeCrmLeadsCsv([original]);
  const rows = parseCrmCsv(csv);
  assert.deepEqual(rows, [{
    ...original,
    company: "'=" + tail,
    serviceFit: "'+" + tail,
    next: "'-" + tail,
    source: "'@" + tail,
  }]);
  assert.deepEqual(parseCrmCsv("domain,company\nlimit.example,=" + tail), [
    { domain: original.domain, company: "'=" + tail },
  ]);
  const preview = tools.act("studio", {
    op: "previewCsv", version, rows, total: rows.length,
  });
  assert.equal(preview.add, 1);
  const saved = tools.act("studio", confirm(preview));
  assert.deepEqual(saved.leads, rows);
  assert.equal(serializeCrmLeadsCsv(saved.leads), csv);
  const edited = tools.act("studio", {
    op: "save", version: saved.version, ...saved.leads[0],
  });
  assert.deepEqual(edited.leads, rows);
  assert.equal(serializeCrmLeadsCsv(edited.leads), csv);
});

test("CRM CSV never grants an extra character to the underlying phrase", (t) => {
  const { tools, version } = setup(t);
  const tail = "x".repeat(220);
  for (const company of ["x" + tail, "'" + tail, "=" + tail, "'=" + tail]) {
    assert.deepEqual(parseCrmCsv("domain,company\nlong.example," + company), [null]);
    assert.throws(() => tools.act("studio", {
      op: "save", version, domain: "long.example", stage: "Research", next: "Call", company,
    }));
  }
});

test("preview is read-only and counts same-office duplicates, suppressed and invalid rows once", (t) => {
  const { tools, db, version } = setup(t);
  const before = tools.act("studio", {
    op: "save", version, domain: "kept.example", stage: "Closed", next: "Keep",
  });
  const suppress = db.prepare("INSERT INTO crm_suppression VALUES(?, ?)");
  suppress.run("studio", "WWW.Held.Example");
  suppress.run("cloud", "new.example");
  const rows = parseCrmCsv([
    "domain,next", "www.KEPT.example,Replace", "held.example,Ignore",
    "new.example,First", "new.example,Second", "bad,", "secret.example,private key",
    "file.js,", "missing.example",
  ].join("\n"));
  const preview = tools.act("studio", {
    op: "previewCsv", version: before.version, rows, total: rows.length,
  });
  assert.deepEqual(preview, {
    version: before.version,
    id: preview.id,
    add: 1,
    duplicates: 2,
    invalid: 4,
    suppressed: 1,
    overflow: 0,
  });
  assert.deepEqual(tools.view("studio"), before);
  const cloud = tools.view("cloud");
  assert.throws(() =>
    tools.act("cloud", { ...confirm(preview), version: cloud.version }),
  );
  const after = tools.act("studio", confirm(preview));
  assert.deepEqual(after.leads, [
    before.leads[0],
    { domain: "new.example", stage: "Research", next: "First" },
  ]);
  assert.equal(after.staging, false);
  assert.deepEqual(tools.view("cloud"), cloud);
  assert.equal(db.prepare("SELECT count(*) AS n FROM crm_outbox").get()?.n, 0);
  assert.throws(() => tools.act("studio", confirm(preview)));
});

test("direct owner actions require screened, complete, explicitly confirmed previews", (t) => {
  const { tools, version } = setup(t);
  const page = { op: "previewCsv", version, total: 3 } as const;
  const row = { domain: "www.New.example", company: "=1" };
  assert.throws(
    () => tools.act("gateway", { ...page, version: "new", rows: [row] }),
    /No CRM/,
  );
  assert.throws(() =>
    tools.act("studio", { ...page, rows: [{ ...row, owner: "Manager" }] }),
  );
  assert.throws(() =>
    tools.act("studio", { ...page, total: 501, rows: [row] }),
  );
  const firstBatch: CrmCsvBatch = { ...page, rows: [row] };
  const first = tools.act("studio", firstBatch);
  assert.throws(() => tools.act("studio", confirm(first)));
  const lastBatch: CrmCsvBatch = {
    ...page,
    id: first.id,
    rows: [
      { domain: "new.example" },
      { domain: "bad.example", source: "private key" },
    ],
  };
  const last = tools.act("studio", lastBatch);
  assert.equal(last.duplicates, 1);
  assert.equal(last.invalid, 1);
  assert.throws(() =>
    tools.act("studio", { ...page, id: first.id, rows: [row] }),
  );
  assert.throws(() =>
    tools.act("studio", { op: "cancelCsv", version, id: first.id }),
  );
  assert.throws(() => tools.act("studio", { ...confirm(last), confirm: false }));
  assert.throws(() => tools.act("studio", { ...confirm(last), rows: [row] }));
  assert.deepEqual(tools.act("studio", confirm(last)).leads, [
    {
      domain: "new.example",
      company: "'=1",
      stage: "Research",
      next: "Review fit and next action",
    },
  ]);
});

test("cancellation, suppression, pause/resume and changes to CRM invalidate confirmation", (t) => {
  const { tools, version, db, holds } = setup(t);
  const preview = () =>
    tools.act("studio", {
      op: "previewCsv",
      version,
      total: 2,
      rows: [{ domain: "a.example" }, { domain: "b.example" }],
    });
  const cancelled = preview();
  tools.act("studio", { op: "cancelCsv", version, id: cancelled.id });
  assert.throws(() => tools.act("studio", confirm(cancelled)));
  const paused = preview();
  holds.change("studio", true, holds.current("studio").revision);
  assert.throws(preview, /paused/);
  assert.throws(() => tools.act("studio", confirm(paused)), /paused/);
  holds.change("studio", false, holds.current("studio").revision);
  assert.throws(() => tools.act("studio", confirm(paused)));
  const held = preview();
  db.prepare("INSERT INTO crm_suppression VALUES(?, ?)").run(
    "studio",
    "a.example",
  );
  assert.throws(() => tools.act("studio", confirm(held)));
  assert.deepEqual(tools.view("studio").leads, []);
  const stale = preview();
  tools.act("studio", {
    op: "save",
    version,
    domain: "b.example",
    stage: "Closed",
    next: "Keep",
  });
  assert.throws(() => tools.act("studio", confirm(stale)));
  assert.equal(tools.view("studio").leads[0].next, "Keep");
});

test("the first batch sets the deadline and an expired preview can be retried", (t) => {
  const { tools, version } = setup(t);
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const page = (domain: string, id?: string) =>
    tools.act("studio", {
      op: "previewCsv",
      version,
      id,
      total: 2,
      rows: [{ domain }],
    });

  const first = page("alpha.example");
  now += 5 * 60_000 - 1;
  const last = page("beta.example", first.id);
  assert.equal(last.add, 2);
  now += 1;
  assert.throws(() => tools.act("studio", confirm(last)), /Preview changed/);
  assert.equal(tools.view("studio").leads.length, 0);

  const retry = page("alpha.example");
  const ready = page("beta.example", retry.id);
  assert.equal(tools.act("studio", confirm(ready)).leads.length, 2);
});

test("late actions cannot consume a replacement or another office's preview", (t) => {
  const { tools, version } = setup(t);
  const preview = (office: "studio" | "cloud", domain: string) =>
    tools.act(office, {
      op: "previewCsv",
      version: tools.view(office).version,
      total: 1,
      rows: [{ domain }],
    });

  const first = preview("studio", "old.example");
  const other = preview("cloud", "other.example");
  const current = preview("studio", "new.example");
  assert.throws(() => tools.act("studio", confirm(first)));
  assert.throws(() =>
    tools.act("studio", { op: "cancelCsv", version, id: first.id }),
  );
  const studio = tools.act("studio", confirm(current));
  const cloud = tools.act("cloud", confirm(other));
  assert.deepEqual(studio.leads.map((lead) => lead.domain), ["new.example"]);
  assert.deepEqual(cloud.leads.map((lead) => lead.domain), ["other.example"]);
});

test("only the first eligible new domain takes the final CRM slot", (t) => {
  const { tools, db, version } = setup(t);
  const seedBatch: CrmCsvBatch = {
    op: "previewCsv",
    version,
    total: 499,
    rows: Array.from({ length: 499 }, (_, i) => ({ domain: `r${i}.example` })),
  };
  const seed = tools.act("studio", seedBatch);
  const before = tools.act("studio", confirm(seed));
  assert.equal(before.leads.length, 499);
  db.prepare("INSERT INTO crm_suppression VALUES(?, ?)").run(
    "studio",
    "held.example",
  );

  const preview = tools.act("studio", {
    op: "previewCsv",
    version: before.version,
    total: 5,
    rows: [
      { domain: "www.r0.example" },
      { domain: "held.example" },
      { domain: "last.example", next: "Verify fit" },
      { domain: "extra.example" },
      { domain: "www.EXTRA.example" },
    ],
  });
  assert.equal(preview.add, 1);
  assert.equal(preview.duplicates, 2);
  assert.equal(preview.suppressed, 1);
  assert.equal(preview.overflow, 1);
  assert.equal(preview.invalid, 0);
  assert.deepEqual(tools.act("studio", confirm(preview)).leads, [
    ...before.leads,
    { domain: "last.example", stage: "Research", next: "Verify fit" },
  ]);
});

test("a full 500 KB file fits bounded owner requests and the 500-lead capacity", (t) => {
  const { tools, version } = setup(t);
  const text = "a".repeat(190);
  const header = "domain,company,serviceFit,next,source,contact\r\n";
  const file = header + Array.from({ length: 500 }, (_, i) =>
    [`lead${i}.example`, "é".repeat(200), text, text, text, ""].join(","),
  ).join("\r\n");
  const rows = parseCrmCsv(
    file + " ".repeat(CRM_CSV_BYTES - Buffer.byteLength(file)),
  );
  const batches = [...crmCsvBatches(rows)];
  assert.ok(batches.length > 1);
  let preview: CrmCsvPreview | undefined;
  for (const batch of batches) {
    const input: CrmCsvBatch = {
      op: "previewCsv",
      version,
      total: rows.length,
      rows: batch,
      id: preview?.id,
    };
    const body = JSON.stringify({ kind: "companyTools", input });
    assert.ok(Buffer.byteLength(body) <= 16_384);
    preview = tools.act("studio", input);
  }
  assert.ok(preview && preview.add === 500);
  assert.equal(tools.view("studio").leads.length, 0);
  const after = tools.act("studio", confirm(preview));
  assert.equal(after.leads.length, 500);
  assert.equal(after.leads[0].company, "é".repeat(200));
  const full = tools.act("studio", {
    op: "previewCsv",
    version: after.version,
    total: 1,
    rows: [{ domain: "extra.example" }],
  });
  assert.equal(full.overflow, 1);
  assert.equal(full.add, 0);
  assert.throws(() => tools.act("studio", confirm(full)));
});

test("direct preview batches share a cumulative UTF-8 byte budget", (t) => {
  const { tools, version } = setup(t);
  const text = "é".repeat(220);
  const row = {
    domain: "new.example",
    company: text,
    serviceFit: text,
    next: text,
    source: text,
  };
  let id: string | undefined;
  assert.throws(() => {
    for (const rows of crmCsvBatches(Array(300).fill(row))) {
      id = tools.act("studio", {
        op: "previewCsv",
        version,
        rows,
        total: 300,
        id,
      }).id;
    }
  }, /limits/);
  assert.equal(tools.view("studio").version, version);
});
