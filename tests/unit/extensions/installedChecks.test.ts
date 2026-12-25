import { tmpdir } from "node:os";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { join } from "node:path";
import { unlinkSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab.ts";
import { InstalledChecks } from "../../../server/extensions/installedChecks.ts";
import { Registry, catalog } from "../../../server/extensions/extensions.ts";
import { ExtensionTrials } from "../../../server/extensions/extensionTrials.ts";
import { Staff } from "../../../server/team/staff.ts";
import { signCatalog } from "../../../server/extensions/publish.ts";
import { RunSettings } from "../../../server/runtime/runSettings.ts";
const employee = "studio-researcher",
  spec = catalog[0],
  id = spec.id;
async function fixture(t: import("node:test").TestContext) {
  const lab = new Lab(":memory:", true);
  t.after(() => lab.db.close());
  const staff = new Staff(lab.db),
    registry = new Registry(lab.db, staff);
  const other = staff
    .apply("studio", {
      kind: "ownerHire",
      name: "Jordan",
      role: "Researcher",
      specialty: "Design",
    })
    .employees.at(-1)!.id;
  let scope = "sample";
  const runner = { settings: new RunSettings(lab.db), scope: () => scope };
  const trials = new ExtensionTrials(registry, runner);
  const checks = new InstalledChecks(lab.db, registry, runner);
  const change = { employee, kind: "install", id, spec };
  const receipt = await trials.test("studio", change);
  const tested = trials.consume("studio", change, receipt.ticket);
  checks.install("studio", id, tested, () => registry.apply("studio", change));
  const view = () => checks.list("studio", registry.list("studio").installed);
  const app = () => registry.list("studio").installed[0];
  const act = (kind: string) =>
    registry.apply("studio", {
      kind,
      id,
      employee: other,
      hash: app().hash,
      confirm: true,
      nonce: app().shares[0]?.nonce,
      shareDigest: app().shareDigest,
    });
  return {
    checks,
    view,
    act,
    registry,
    lab,
    runner,
    app,
    replace: () => (scope = "other"),
  };
}
test("stored checks follow the exact office, connection, employee and revision", async (t) => {
  const { checks, view, registry, act, lab, runner, replace } =
    await fixture(t);
  assert.equal(view()[0].status, "Tested offline");
  const reopened = new InstalledChecks(lab.db, registry, runner);
  assert.equal(
    reopened.list("studio", registry.list("studio").installed)[0].status,
    "Tested offline",
  );
  const target = view()[0];
  await assert.rejects(checks.retest("cloud", target, () => {}));
  await assert.rejects(
    checks.retest("studio", { ...target, revision: "stale" }, () => {}),
  );
  runner.settings.set("studio", employee, { effort: "medium" });
  assert.equal(view()[0].status, "Needs retest");
  await assert.rejects(
    checks.retest("studio", view()[0], () => {
      throw Error("Locked");
    }),
    /Locked/,
  );
  assert.equal(view()[0].status, "Needs retest");
  await checks.retest("studio", view()[0], () => {});
  assert.equal(view()[0].status, "Tested offline");
  replace();
  assert.equal(view()[0].status, "Needs retest");
  act("suspend");
  assert.equal(view()[0].status, "Disabled");
  await assert.rejects(checks.retest("studio", view()[0], () => {}));
  act("resume");
  assert.equal(view()[0].status, "Needs retest");
  act("remove");
  assert.equal(
    lab.db.prepare("select * from extension_checks").all().length,
    0,
  );
});
test("revocation while a test runs cannot revive a grant or certify a replacement", async (t) => {
  const { checks, view, act, app } = await fixture(t);
  act("share");
  const target = view()[1];
  assert.equal(target.status, "Needs test");
  const pending = checks.retest("studio", target, () => {});
  act("unshare");
  await assert.rejects(pending);
  assert.equal(app().shares.length, 0);
  act("share");
  await assert.rejects(checks.retest("studio", target, () => {}));
  await checks.retest("studio", view()[1], () => {});
  assert.deepEqual(
    view().map((x) => x.status),
    ["Tested offline", "Tested offline"],
  );
  act("unshare");
  act("share");
  assert.equal(view()[1].status, "Needs test");
  assert.equal(view()[0].status, "Tested offline");
});
test("failure saving evidence rolls the installation back", async (t) => {
  const { checks, registry, lab } = await fixture(t);
  lab.db.exec(
    "CREATE TRIGGER fail_check BEFORE INSERT ON extension_checks BEGIN SELECT RAISE(ABORT,'offline storage failure'); END",
  );
  assert.throws(
    () =>
      checks.install("studio", catalog[1].id, 1, () =>
        registry.apply("studio", {
          kind: "install",
          employee,
          spec: catalog[1],
        }),
      ),
    /offline storage/,
  );
  assert.deepEqual(
    registry.list("studio").installed.map((a) => a.spec.id),
    [id],
  );
});
test("offline checks survive SQLite reopen without keeping file contents or conferring a new grant", async () => {
  const file = join(tmpdir(), randomUUID() + ".sqlite");
  const open = () => {
    const lab = new Lab(file, true);
    const registry = new Registry(lab.db, new Staff(lab.db));
    const checks = new InstalledChecks(lab.db, registry, {
      settings: new RunSettings(lab.db),
      scope: () => "fixed",
    });
    return { lab, registry, checks };
  };
  let context = open();
  try {
    context.registry.apply("studio", { kind: "install", employee, spec });
    const [proof] = context.checks.list(
      "studio",
      context.registry.list("studio").installed,
    );
    await context.checks.retest("studio", proof, () => {});
    context.lab.db.close();
    context = open();
    const [restored] = context.checks.list(
      "studio",
      context.registry.list("studio").installed,
    );
    assert.equal(restored.status, "Tested offline");
    assert.equal(restored.revision, proof.revision);
    assert.equal(context.registry.list("cloud").installed.length, 0);
    const row = context.lab.db.prepare("select * from extension_checks").get()!;
    assert.deepEqual(Object.keys(row).sort(), [
      "employee",
      "id",
      "office",
      "revision",
      "tested",
    ]);
  } finally {
    if (context.lab.db.isOpen) context.lab.db.close();
    unlinkSync(file);
  }
});

test("offline checks, failed reads and replacement grants never inherit completed use", async (t) => {
  const { view, act, registry, lab, checks } = await fixture(t);
  const { ToolReads } = await import("../../../server/extensions/toolReads.ts");
  const reads = new ToolReads(lab.db, registry);
  act("share");
  const other = view()[1].employee;
  const read = (fail = false) =>
    reads.read(
      "studio",
      other,
      id,
      "local_checklist",
      new AbortController().signal,
      async () => {
        if (fail) throw Error("stop");
        return "private text";
      },
    );
  await assert.rejects(read(true), /stop/);
  assert.equal(view()[1].lastUse, undefined);
  await read();
  const used = view()[1];
  assert.equal(used.lastUse?.kind, "read");
  assert.equal(used.status, "Needs test");
  assert.equal(view()[0].lastUse, undefined);
  await checks.retest("studio", used, () => {});
  assert.deepEqual(view()[1].lastUse, used.lastUse);
  assert(
    !JSON.stringify(lab.db.prepare("select * from package_use").all()).includes(
      "private text",
    ),
  );
  act("unshare");
  assert.equal(view().length, 1);
  act("share");
  assert.equal(view()[1].lastUse, undefined);
  assert.equal(lab.db.prepare("select * from package_use").all().length, 0);
});

test("a shared checklist survives restart but rollback cannot restore revoked grants or their proof", async () => {
  const file = join(tmpdir(), randomUUID()+".sqlite");
  const office = "studio";
  const base = {...spec,id:"editorial-check",title:"Editorial review"};
  const open = () => {
    const lab = new Lab(file,true);
    const staff = new Staff(lab.db);
    const registry = new Registry(lab.db,staff);
    const checks = new InstalledChecks(lab.db,registry,{settings:new RunSettings(lab.db),scope:()=>"fixture"});
    return {lab, staff, registry, checks};
  };
  let ctx = open();
  try {
    const peer = ctx.staff.apply(office,{kind:"ownerHire",name:"Jordan",role:"Researcher"}).employees.at(-1)!.id;
    const app = ()=>ctx.registry.list(office).installed[0];
    const proofs = ()=>ctx.checks.list(office,[app()]);
    const target = ()=>({id:base.id,hash:app().hash,shareDigest:app().shareDigest});
    const share = ()=>ctx.registry.apply(office,{...target(),kind:"share",employee:peer,confirm:true});
    ctx.registry.apply(office,{kind:"install",spec:base,employee});
    share();
    for (const proof of proofs()) await ctx.checks.retest(office,proof,()=>{});
    const original = proofs();
    assert.deepEqual(original.map(p=>p.status),["Tested offline","Tested offline"]);
    const oldShare = ctx.registry.check(office,base.id,peer);
    ctx.lab.db.close();
    ctx=open();
    assert.deepEqual(proofs(),original);
    ctx.registry.apply(office,{...target(),kind:"unshare",employee:peer,nonce:oldShare.nonce,confirm:true});
    assert.deepEqual(proofs(),[original[0]]);
    const upgrade = {...target(),kind:"upgrade",spec:{...base,version:"2.0.0",skill:"Check dates before writing."}};
    ctx.registry.apply(office,upgrade);
    assert.equal(app().spec.version,"2.0.0");
    share();
    const updated = proofs()[1];
    await ctx.checks.retest(office,updated,()=>{});
    ctx.registry.apply(office,{...target(),kind:"rollback"});
    ctx.lab.db.close();
    ctx=open();
    assert.deepEqual(app().spec,base);
    assert.notEqual(app().hash,upgrade.hash);
    assert.equal(proofs().length,1);
    assert.notEqual(proofs()[0].status,"Tested offline");
    assert.throws(()=>ctx.registry.check(office,base.id,peer));
    share();
    assert.notEqual(ctx.registry.check(office,base.id,peer).nonce,oldShare.nonce);
    await assert.rejects(ctx.checks.retest(office,original[1],()=>{}));
    await assert.rejects(ctx.checks.retest(office,updated,()=>{}));
    assert.equal(proofs()[1].status,"Needs test");
  } finally {
    if(ctx.lab.db.isOpen)ctx.lab.db.close();
    unlinkSync(file);
  }
});

function catalogFixture(t: import("node:test").TestContext) {
  const office = "studio" as const;
  const lab = new Lab(":memory:", true);
  t.after(() => lab.db.close());
  const staff = new Staff(lab.db);
  const registry = new Registry(lab.db, staff);
  const runner = { settings: new RunSettings(lab.db), scope: () => "sample" };
  const trials = new ExtensionTrials(registry, runner);
  const checks = new InstalledChecks(lab.db, registry, runner);
  const specs = ["review-one","review-two"].map(id => ({...catalog[0], id}));
  const key = generateKeyPairSync("ed25519");
  const signed = signCatalog(specs, key.privateKey);
  const input = { catalog: signed, employee, trusted: signed.items[0].publisher };
  const installed = () => registry.list(office).installed;
  const view = () => checks.list(office, installed());
  const install = (ticket: string, request = input) =>
    checks.installCatalog(office, request, ticket, trials);
  const assertEmpty = () => {
    assert.deepEqual(installed(), []);
    assert.deepEqual(lab.db.prepare("SELECT * FROM extension_pins").all(), []);
    assert.deepEqual(lab.db.prepare("SELECT * FROM extension_checks").all(), []);
  };
  return { office, lab, staff, registry, trials, specs, key, input, installed, view, install, assertEmpty };
}

test("a tested private catalog installs both checklists disabled and resumes them independently", async (t) => {
  const { office, registry, trials, specs, input, installed, view, install } = catalogFixture(t);
  const { ticket } = await trials.testCatalog(office, input);
  assert.deepEqual(installed(), []);
  install(ticket);
  assert.deepEqual(installed().map((app) => app.spec.id).sort(), specs.map((item) => item.id).sort());
  assert.deepEqual(view().map((proof) => proof.status), ["Disabled", "Disabled"]);
  assert.throws(() => install(ticket));

  const first = installed().find((app) => app.spec.id === specs[0].id)!;
  registry.apply(office, {
    kind: "resume",
    id: first.spec.id,
    employee,
    hash: first.hash,
    confirm: true,
  });
  assert.ok(registry.check(office, first.spec.id, employee));
  assert.throws(() => registry.check(office, specs[1].id, employee));
  assert.equal(view().filter((proof) => proof.status === "Disabled").length, 1);
});

test("failure on the second catalog insert rolls back extensions, pins and checks", async (t) => {
  const { office, lab, trials, input, install, assertEmpty } = catalogFixture(t);
  const { ticket } = await trials.testCatalog(office, input);
  lab.db.exec(`
    CREATE TRIGGER fail_second_catalog_insert BEFORE INSERT ON extensions
    WHEN EXISTS (SELECT 1 FROM extensions WHERE office = NEW.office)
    BEGIN
      SELECT RAISE(ABORT, 'second catalog insert failed');
    END
  `);
  assert.throws(() => install(ticket), /second catalog insert failed/);
  assertEmpty();
});

test("a catalog ticket is employee-bound and cannot be reused after a mismatch", async (t) => {
  const { office, staff, trials, input, install, assertEmpty } = catalogFixture(t);
  const peer = staff
    .apply(office, { kind: "ownerHire", name: "Jordan", role: "Researcher" })
    .employees.at(-1)!.id;
  const { ticket } = await trials.testCatalog(office, input);
  assert.throws(() => install(ticket, { ...input, employee: peer }));
  assert.throws(() => install(ticket));
  assertEmpty();
});

test("catalog trials reject connector entries and untrusted publishers", async (t) => {
  const { office, trials, specs, key, input, assertEmpty } = catalogFixture(t);
  const mixed = signCatalog([specs[0], {...specs[1],tool:"analytics_report",permission:"analytics.summary"}], key.privateKey);
  await assert.rejects(trials.testCatalog(office, { ...input, catalog: mixed }));
  const other = signCatalog(specs, generateKeyPairSync("ed25519").privateKey);
  await assert.rejects(trials.testCatalog(office, { ...input, trusted: other.items[0].publisher }));
  assertEmpty();
});

test("a new installation collision invalidates the catalog before any checklist is added", async (t) => {
  const { office, lab, registry, trials, specs, input, installed, install } = catalogFixture(t);
  const { ticket } = await trials.testCatalog(office, input);
  registry.apply(office, { kind: "install", spec: specs[1], employee });
  await assert.rejects(trials.testCatalog(office, input));
  assert.throws(() => install(ticket));
  assert.deepEqual(installed().map((app) => app.spec.id), [specs[1].id]);
  assert.deepEqual(lab.db.prepare("SELECT * FROM extension_pins").all(), []);
  assert.deepEqual(lab.db.prepare("SELECT * FROM extension_checks").all(), []);
});

test("catalog tests reject stale publishers, expired tickets, changed catalogs and foreign offices",async t=>{
  const {office,lab,registry,specs,input,key,trials,install,assertEmpty} = catalogFixture(t);
  const reversed = signCatalog([...specs].reverse(),key.privateKey);
  const first = await trials.testCatalog(office,input);
  assert.throws(()=>install(first.ticket,{...input,catalog:reversed}));
  const second = await trials.testCatalog(office,input);
  assert.throws(()=>trials.consumeCatalog("cloud",input,second.ticket));
  let clock = Date.now();
  const temporary = new ExtensionTrials(registry,{settings:new RunSettings(lab.db),scope:()=>"sample"},()=>clock);
  const third = await temporary.testCatalog(office,input);
  clock=third.expires;
  assert.throws(()=>temporary.consumeCatalog(office,input,third.ticket));
  assertEmpty();
  const old = signCatalog(specs,generateKeyPairSync("ed25519").privateKey);
  const app = registry.apply(office,{kind:"install",employee,bundle:old.items[1],trusted:old.items[1].publisher}).installed[0];
  registry.apply(office,{kind:"remove",id:app.spec.id,hash:app.hash});
  await assert.rejects(trials.testCatalog(office,input),/saved publisher/);
});
