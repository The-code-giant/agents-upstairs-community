import { OfficeService } from "../../../server/operations/officeService";
import { Conversations } from "../../../server/conversation/conversations";
import { randomUUID } from "node:crypto";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab";
import { Runner } from "../../../server/runtime/runner";
import { saveSkills } from "../../../server/extensions/employeeSkills";
import { ContactDirectory } from "../../../plugins/prospects/contactEvidence";
import { prospects } from "../../../plugins/prospects/prospects";
import { SalesPlaybook } from "../../../plugins/sales/salesPlaybook";
import { Positioning } from "../../../plugins/prospects/positioning";
const domain = "pine.invalid",
  day = new Date().toLocaleDateString("sv-SE"),
  person = "studio-researcher";
const result = {
  qualify: {
    fit: "yes",
    reason: "Target audience fits the clinic.",
    gap: "Confirm budget",
  },
  write: {
    subject: "Clinic launch",
    body: "A quick question.\n\nWould design support help with the launch?",
  },
  reply: { intent: "Interested", next: "Review requirements with owner." },
};
type Stage = keyof typeof result;
async function fixture(t: TestContext, cap = 12) {
  const lab = new Lab(":memory:");
  let before = async () => {},
    bad = false,
    forced = "",
    now = Date.now();
  const calls: string[] = [];
  const r = new Runner(
    lab,
    async (engine, prompt) => {
      assert.equal(engine, "codex");
      calls.push(prompt);
      await before();
      const stage = prompt.includes("unsent initial")
        ? "write"
        : prompt.includes("redacted summary")
          ? "reply"
          : "qualify";
      return {
        status: "ok",
        text: forced || (bad ? "invalid" : JSON.stringify(result[stage])),
        tokens: 35,
      };
    },
    cap,
    300000,
  );
  new Positioning(r);
  const book = new SalesPlaybook(r, false, () => now);
  t.after(() => {
    book.clear();
    lab.db.close();
  });
  const sales = (c: object) =>
    prospects(lab.db, "studio", c, new ContactDirectory(true)).rows[0];
  sales({ kind: "enable" });
  sales({
    kind: "assess",
    candidate: {
      domain,
      role: "Office manager",
      observed: day,
      source: "https://pine.invalid/news",
      profile: "Independent clinics",
      verified: true,
      matches: true,
      history: "clear",
      signal: "A new location",
    },
  });
  const event = (event: object) =>
    sales({
      kind: "sales",
      event,
      domain,
      revision: sales({ kind: "read" }).sale.revision,
    });
  const row = event({ kind: "decision", choice: "Shortlist" });
  sales({
    kind: "reviewContact",
    domain,
    token: row.contacts.choices[0].token,
    revision: "",
    confirm: true,
  });
  lab.db.prepare("INSERT INTO sales_profile VALUES(?,?,?)").run(
    "studio",
    "v1",
    JSON.stringify({
      source: { sample: true },
      offer: { text: "Design systems", original: "Secret unrelated quote" },
      audience: { text: "Independent clinics" },
    }),
  );
  const hire = (name: string, specialty: string) =>
    r.team
      .apply("studio", {
        kind: "ownerHire",
        role: "Researcher",
        name,
        specialty,
      })
      .employees.at(-1)!.id;
  const writer = hire("June", "Writing"),
    handler = hire("Chen", "Sales");
  const run = (c: object) => book.run("studio", { domain, ...c });
  const view = () => run({ kind: "view" });
  const assign = async (stage: Stage, id: string) =>
    run({ kind: "assign", stage, revision: "", person: id, confirm: true });
  await assign("qualify", person);
  await assign("write", writer);
  await assign("reply", handler);
  const preview = async (stage: Stage) => {
    const x = (
      await run({
        kind: "preview",
        stage,
        ...(stage === "reply" ? { summary: "Interested in a call" } : {}),
      })
    ).preview!;
    return { kind: "run", ticket: x.id, digest: x.digest, confirm: true };
  };
  const execute = async (stage: Stage) => {
    const r = await run(await preview(stage));
    return r.steps.find((x) => x.stage === stage)!.current!;
  };
  const keep = async (stage: Stage) => {
    const entry = await execute(stage);
    assert.deepEqual(entry.result, result[stage]);
    return run({
      kind: "review",
      decision: "keep",
      stage,
      revision: entry.revision,
    });
  };
  return {
    lab,
    r,
    book,
    run,
    preview,
    execute,
    keep,
    calls,
    view,
    writer,
    assign,
    sales,
    event,
    delay: (fn: () => Promise<void>) => (before = fn),
    expire: () => (now += 300001),
    invalid: () => (bad = true),
    force: (v: object) => (forced = JSON.stringify(v)),
  };
}
test("reviewed qualification passes only confirmed facts to a writer, reply cancels held draft", async (t) => {
  const f = await fixture(t);
  await assert.rejects(f.preview("write"));
  await f.keep("qualify");
  await f.keep("write");
  assert.equal(f.calls.length, 2);
  assert.match(f.calls[1], /Design systems/);
  assert.doesNotMatch(
    f.calls.join(" "),
    /Secret unrelated|jamie|Jamie Lane|@pine|demo-01/,
  );
  assert.match(f.calls[1], /June/);
  assert.doesNotMatch(
    JSON.stringify(f.lab.db.prepare("SELECT body FROM work").all()),
    /Clinic launch/,
  );
  const saved = await new SalesPlaybook(f.r, false).run("studio", {
    kind: "view",
    domain,
  });
  assert.equal(saved.steps[1].current?.state, "kept");
  f.event({ kind: "reply", date: day, reference: "msg-11" });
  assert(!(await f.view()).steps[1].current);
  await assert.rejects(f.preview("write"));
  await assert.rejects(
    f.run({
      kind: "preview",
      stage: "reply",
      summary: "Contact person@example.invalid",
    }),
  );
  await f.keep("reply");
  assert.match(f.calls[2], /Interested in a call/);
  assert.doesNotMatch(f.calls[2], /msg-11|Design systems/);
  assert.equal(f.sales({ kind: "read" }).history, "replied");
});
test("in-flight reply prevents late output and replay", async (t) => {
  const f = await fixture(t);
  await f.keep("qualify");
  let release!: () => void, started!: () => void;
  const wait = new Promise<void>((r) => (release = r)),
    caught = new Promise<void>((r) => (started = r));
  f.delay(async () => {
    started();
    await wait;
  });
  const cmd = await f.preview("write");
  const work = f.run(cmd);
  await caught;
  try {
    await assert.rejects(f.run(cmd));
    f.event({ kind: "reply", date: day, reference: "reply-11" });
  } finally {
    release();
  }
  await assert.rejects(work);
  assert.equal(f.calls.length, 2);
  assert(
    !JSON.stringify(
      f.lab.db
        .prepare("SELECT body FROM work UNION ALL SELECT body FROM sales_steps")
        .all(),
    ).includes("Clinic launch"),
  );
});
test("preview is pinned to office, duty, skills, availability, grant and digest", async (t) => {
  const f = await fixture(t);
  await assert.rejects(f.assign("qualify", f.writer));
  await assert.rejects(f.book.run("cloud", { kind: "view", domain }));
  const first = await f.preview("qualify");
  await assert.rejects(f.run({ ...first, digest: "0".repeat(64) }));
  const a = await f.preview("qualify");
  f.expire();
  await assert.rejects(f.run(a));
  const b = await f.preview("qualify");
  saveSkills(f.r, "studio", { person, revision: 0, packs: ["Sales"] });
  await assert.rejects(f.run(b));
  const c = await f.preview("qualify");
  f.r.holds.change("studio", true, 0);
  await assert.rejects(f.run(c));
  f.r.holds.change("studio", false, f.r.holds.state("studio").revision);
  const d = await f.preview("qualify");
  f.sales({ kind: "disable" });
  await assert.rejects(f.run(d));
  assert.equal(f.calls.length, 0);
});
test("limits and malformed responses cannot create reviewed work", async (t) => {
  const f = await fixture(t, 1);
  f.invalid();
  await assert.rejects(f.execute("qualify"));
  await assert.rejects(f.execute("qualify"));
  assert.equal(f.calls.length, 1);
  assert(!(await f.view()).steps[0].current);
});
test("cancel burns only its own ticket, changed evidence and formatted numbers block delivery", async (t) => {
  const f = await fixture(t);
  const first = await f.preview("qualify");
  await f.run({ kind: "cancel", ticket: first.ticket });
  await assert.rejects(f.run(first));
  const fresh = await f.preview("qualify");
  await f.run({ kind: "cancel", ticket: first.ticket });
  await f.run(fresh);
  const review = (await f.view()).steps[0].current!;
  const keep = {
    kind: "review",
    stage: "qualify",
    revision: review.revision,
    decision: "keep",
  };
  await f.run(keep);
  await assert.rejects(f.run(keep));
  const changed = await f.preview("write");
  f.lab.db
    .prepare("UPDATE sales_profile SET revision='v2' WHERE office='studio'")
    .run();
  await assert.rejects(f.run(changed));
  f.force({ subject: "Checking", body: "Please call 555-123-4567" });
  await assert.rejects(f.execute("write"));
  assert.equal(f.calls.length, 2);
  assert(!(await f.view()).steps[1].current);
  f.event({ kind: "reply", reference: "rr-12", date: day });
  await assert.rejects(
    f.run({
      kind: "preview",
      stage: "reply",
      summary: "Personal details (555) 123-4567",
    }),
  );
  const p = await f.run({
    kind: "preview",
    stage: "reply",
    summary: "Interested.\r\n\tRequests details.",
  });
  assert.match(JSON.stringify(p.preview?.data), /Interested.+Requests/);
});
test("native decline and changed settings cannot consume a run", async (t) => {
  const f = await fixture(t);
  await assert.rejects(
    f.book.run(
      "studio",
      { domain, ...(await f.preview("qualify")) },
      () => {},
      async () => false,
    ),
  );
  const cmd = await f.preview("qualify");
  f.r.settings.set("studio", person, { effort: "high" });
  await assert.rejects(f.run(cmd));
  assert.equal(f.calls.length, 0);
});

import { MailDesk } from "../../../plugins/outreach/mailDesk";
import {
  getPolicy,
  checkPolicy,
  contentIssues,
  deliveryWindow,
} from "../../../plugins/outreach/mailPolicy";
const monday = Date.parse("2026-12-14T18:00Z");
async function desk(
  t: TestContext,
  fake?: ConstructorParameters<typeof MailDesk>[4],
) {
  const f = await fixture(t);
  await f.keep("qualify");
  await f.keep("write");
  let at = monday;
  const policy = getPolicy("studio", domain, true)!;
  const open = (cb?: typeof fake) =>
    new MailDesk(
      f.r,
      f.book,
      () => at,
      () => policy,
      cb,
    );
  const m = open(fake);
  const run = (cmd: object) => m.run("studio", { domain, ...cmd });
  const view = () => run({ kind: "view" });
  const save = (after: number | null = null) => {
    const v = view();
    return run({
      kind: "save",
      source: v.source,
      revision: v.revision,
      ...result.write,
      after,
    });
  };
  const decide = (kind: string, v = view()) =>
    run({
      kind,
      revision: v.revision,
      confirm: true,
      ...(["exercise", "approve"].includes(kind) ? { digest: v.digest } : {}),
    });
  return {
    ...f,
    open,
    policy,
    run,
    view,
    save,
    decide,
    advance: (ms: number) => (at += ms),
  };
}
test("recipient hours cross DST and validate local CRM authority", () => {
  assert.deepEqual(contentIssues("Quote", "Budget $500\r\nIs that right?"), []);
  assert(contentIssues("Quote", "Dear $name").length);
  const p = getPolicy("studio", domain, true)!;
  assert.deepEqual(
    getPolicy("studio", domain, false, JSON.stringify({ studio: [p] })),
    p,
  );
  assert.equal(
    getPolicy("studio", domain, false, JSON.stringify({ studio: [p, p] })),
    null,
  );
  for (const change of [
    { override: { ...p.override!, approved: false } },
    { verified: [p.defaultAlias] },
    { consent: false },
    { validUntil: monday },
    { history: "unknown" as const },
    { suppressed: true },
    { office: "other" },
  ])
    assert(
      checkPolicy(
        { ...p, ...change },
        "studio",
        domain,
        p.recipient,
        "first",
        monday,
      ),
    );
  for (const body of [
    "{{first}}",
    "company.invalid",
    "https://x",
    "a@b",
    "<b>",
    "192.168.1.1",
    "\u200b",
  ])
    assert(contentIssues("Hello", body).length);
  assert.equal(
    deliveryWindow("America/New_York", true, Date.parse("2026-03-06T22:00Z"))
      ?.at,
    Date.parse("2026-03-09T13:00Z"),
  );
  assert.equal(deliveryWindow("America/Vancouver", false, monday), null);
  assert.equal(deliveryWindow("Wrong/Place", true, monday), null);
});
test("owner pins exact sender, version and slot, one simulated receipt", async (t) => {
  const f = await desk(t);
  const v = f.save();
  assert(v.canApprove, JSON.stringify(v.blocks));
  assert.equal(v.alias, "care@alder.invalid");
  assert.throws(() => f.decide("approve", { ...v, digest: "a".repeat(64) }));
  const approved = f.decide("approve");
  assert(approved.canExercise);
  assert.throws(() => f.decide("approve", v));
  f.decide("defer");
  assert.throws(() => f.decide("exercise", approved));
  f.save();
  f.decide("decline");
  assert(!f.view().canApprove);
  f.save();
  const again = f.decide("approve");
  const done = f.decide("exercise");
  assert.equal(done.state, "confirmed");
  assert.throws(() => f.decide("exercise", again));
  assert.throws(() => f.save());
  assert.doesNotMatch(
    JSON.stringify(f.lab.db.prepare("SELECT * FROM message_log").all()),
    /Clinic launch|jamie/,
  );
});
test("missing sample acknowledgment stays locked across restart until matching evidence", async (t) => {
  let calls = 0;
  const f = await desk(t, (_, op, envelope) => {
    calls++;
    assert.equal(op, "reserve");
    assert.equal(envelope?.subject, result.write.subject);
    throw Error();
  });
  f.save();
  f.decide("approve");
  const v = f.decide("exercise");
  assert.equal(v.state, "unknown");
  assert.throws(() => f.save());
  assert.equal(calls, 1);
  const check = {
    domain,
    kind: "reconcile",
    revision: v.revision,
    receipt: v.receipt,
    confirm: true,
  };
  assert.throws(() => f.run({ ...check, receipt: crypto.randomUUID() }));
  assert.equal(f.open().run("studio", check).state, "unknown");
  assert.equal(
    f
      .open((id, op) =>
        id === v.receipt && op === "check" ? "confirmed" : "unknown",
      )
      .run("studio", check).state,
    "confirmed",
  );
});
test("scheduling and changed authority stop a previously approved handoff", async (t) => {
  const f = await desk(t);
  assert.throws(() => f.save(monday + 8 * 86400000));
  f.save(monday + 60000);
  const v = f.decide("approve");
  assert(!v.canExercise);
  f.advance(60000);
  assert(f.view().canExercise);
  f.policy.suppressed = true;
  assert.throws(() => f.decide("exercise", v));
  assert.equal(f.view().archived, null);
  f.policy.suppressed = false;
  f.policy.override = null;
  assert.throws(() => f.decide("exercise", v));
  f.policy.zoneConfirmed = false;
  assert(!f.save().canApprove);
  f.policy.zoneConfirmed = true;
  f.save();
  f.decide("approve");
  f.advance(900000);
  assert(!f.view().approved);
  f.save();
  const a = f.decide("approve");
  f.r.holds.change("*", true, 0);
  assert.throws(() => f.decide("exercise", a));
  f.r.holds.change("*", false, f.r.holds.current("*").revision);
  assert(!f.view().approved);
  f.event({ kind: "reply", date: day, reference: "msg-23" });
  assert.throws(() => f.decide("exercise", a));
});
test("follow-up changes to a new reply review then opt-out defeats approval", async (t) => {
  const f = await desk(t);
  f.event({
    kind: "contact",
    campaign: "Sample",
    date: day,
    reference: "contact-1",
  });
  f.policy.history = "contacted";
  assert.equal(f.view().kind, "followup");
  assert(f.save().canApprove);
  const old = f.decide("approve");
  f.event({ kind: "reply", date: day, reference: "reply-1" });
  f.policy.history = "replied";
  assert(!f.view().canEdit);
  assert.throws(() => f.decide("exercise", old));
  f.event({ kind: "classify", category: "Interested" });
  assert.equal(f.view().kind, "reply");
  f.save();
  const v = f.decide("approve");
  f.event({ kind: "classify", category: "Opt-out" });
  f.policy.suppressed = true;
  assert.throws(() => f.decide("exercise", v));
  assert(!f.view().canEdit);
});

test("an identical resave needs its own decision and late approval cannot extend the reviewed cutoff", async (t) => {
  const f = await desk(t);
  const old = f.save(),
    v = f.save();
  assert.notEqual(v.digest, old.digest);
  assert.throws(() => f.decide("approve", { ...v, digest: old.digest }));
  assert.equal(v.approvalUntil, monday + 900000);
  f.advance(840000);
  const a = f.decide("approve", v);
  assert.equal(a.version, v.version);
  assert.equal(a.expires, v.approvalUntil);
  f.advance(60000);
  assert.throws(() => f.decide("exercise", a));
  assert.equal(f.view().state, "invalidated");
});
test("evidence expiry, recipient closing time and observed suppression retire authority", async (t) => {
  const f = await desk(t);
  f.policy.validUntil = monday + 90000;
  assert.equal(f.save().approvalUntil, f.policy.validUntil);
  f.decide("approve");
  f.policy.suppressed = true;
  assert(!f.view().approved);
  f.policy.suppressed = false;
  assert.equal(f.view().state, "invalidated");
  assert(!f.view().canExercise);
  f.policy.validUntil = Number.MAX_SAFE_INTEGER;
  // Vancouver winter offsets differ across shipped ICU releases. The
  // authority always ends at 17:00 local, independent of the UTC offset.
  assert(f.policy.zone);
  const hour = new Intl.DateTimeFormat("en-GB", {
    timeZone: f.policy.zone,
    hour: "2-digit",
    hourCycle: "h23",
  });
  const close = monday + (17 - Number(hour.format(monday))) * 3600000;
  assert.equal(hour.format(close), "17");
  const v = f.save(close - 30001);
  assert.equal(v.approvalUntil, close);
  f.decide("approve", v);
  f.advance(close - monday);
  assert(!f.view().approved);
});
test("accepting a project never releases a private reference or authorizes a message", async (t) => {
  const f = await desk(t);
  const mail = f.save();
  let calls = 0;
  const service = new OfficeService(
    new Conversations(
      new Runner(
        f.lab,
        async () => ({
          status: "ok",
          tokens: 1,
          text:
            ++calls === 1
              ? "Internal project findings"
              : JSON.stringify({ action: "finish", reason: "Checked" }),
        }),
        f.r.cap,
        300000,
      ),
    ),
  );
  service.start("studio", {
    id: randomUUID(),
    goal: "Audit site visits",
    due: "",
    attachment: "PRIVATE_CANARY",
    employee: person,
    limit: 3,
    recall: false,
  });
  await service.resume("studio");
  const view = () => service.view("studio").projects[0];
  const project = view();
  assert.equal(project.state, "Ready");
  assert.equal(calls, 2);
  assert(project.reviewDigest);
  await service.act("studio", {
    kind: "change",
    op: "accept",
    id: project.id,
    revision: project.revision,
    digest: project.reviewDigest,
  });
  assert.equal(view().state, "Complete");
  assert.throws(() =>
    f.decide("approve", { ...mail, digest: project.reviewDigest! }),
  );
  const after = f.view();
  assert.equal(after.digest, mail.digest);
  assert.equal(after.revision, mail.revision);
  assert(!after.approved && !after.canExercise && after.canApprove);
  assert.doesNotMatch(
    JSON.stringify(after),
    /PRIVATE_CANARY|Internal project findings/,
  );
  assert.equal(
    f.lab.db.prepare("SELECT COUNT(*) AS n FROM sample_receipts").get()!.n,
    0,
  );
});

test("pause during a sample handoff fences late confirmation and locks the original destination", async (t) => {
  let calls = 0;
  const f = await desk(t, (_, op) => {
    calls++;
    if (op === "reserve") {
      f.r.holds.change("*", true, 0);
      f.r.holds.change("*", false, f.r.holds.current("*").revision);
    }
    return "confirmed";
  });
  f.save();
  const approved = f.decide("approve");
  const pending = f.decide("exercise");
  assert.equal(pending.state, "unknown");
  assert.throws(() => f.decide("exercise", approved));
  const cmd = {
    kind: "reconcile",
    revision: pending.revision,
    receipt: pending.receipt,
    confirm: true,
  };
  for (const k of ["account", "lead", "thread", "recipient"] as const) {
    const old = f.policy[k];
    f.policy[k] = "other";
    assert.throws(() => f.run(cmd));
    f.policy[k] = old;
  }
  f.policy.granted = false;
  assert.throws(() => f.run(cmd));
  f.policy.granted = true;
  f.r.holds.change("studio", true, f.r.holds.current("studio").revision);
  assert.throws(() => f.run(cmd));
  f.r.holds.change("studio", false, f.r.holds.current("studio").revision);
  assert.equal(calls, 1);
  assert.equal(f.run(cmd).state, "confirmed");
  assert.equal(calls, 2);
  assert.throws(() => f.run(cmd));
});
