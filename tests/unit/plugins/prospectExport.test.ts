import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab";
import { Runner } from "../../../server/runtime/runner";
import { ContactDirectory } from "../../../plugins/prospects/contactEvidence";
import { prospects } from "../../../plugins/prospects/prospects";
import { ProspectExport } from "../../../plugins/prospects/prospectExport";
function setup(t: TestContext) {
  const lab = new Lab(":memory:"),
    r = new Runner(lab);
  const day = new Date().toISOString().slice(0, 10);
  let now = Date.now();
  const domains = ["pine.invalid", "lake.invalid"];
  const source = domains.map((domain, i) => ({
    domain,
    name: i ? "=SUM(1,2)" : 'Max "A"',
    role: "Owner",
    basis: "confirmed",
    email: "owner@" + domain,
    source: "https://" + domain + "/team",
    observed: day,
    check: {
      provider: "Lab",
      reference: "result-" + i,
      result: "valid",
      date: day,
    },
  }));
  const directory = () =>
    new ContactDirectory(false, JSON.stringify({ studio: source }), "studio");
  const service = new ProspectExport(r, () => now, directory);
  t.after(() => {
    service.clear();
    lab.db.close();
  });
  const sales = (c: object) => prospects(lab.db, "studio", c, directory()).rows;
  sales({ kind: "enable" });
  const ids = domains.map((domain) => {
    sales({
      kind: "assess",
      candidate: {
        domain,
        role: "Owner",
        profile: "Dental",
        signal: "New clinic",
        observed: day,
        source: "https://" + domain + "/news",
        matches: true,
        verified: true,
        history: "clear",
      },
    });
    const current = sales({
      kind: "sales",
      domain,
      revision: "",
      event: { kind: "decision", choice: "Shortlist" },
    })[0];
    return sales({
      kind: "reviewContact",
      domain,
      revision: "",
      token: current.contacts.choices[0].token,
      confirm: true,
    })[0].contacts.revision;
  });
  const run = (cmd: object) => service.run("studio", cmd, "fixture");
  const preview = (patch = {}) => {
    const file = run({
      kind: "preview",
      fields: ["domain", "name"],
      format: "csv",
      ids,
      ...patch,
    });
    assert(file && "ticket" in file);
    return {
      file,
      cmd: {
        kind: "download",
        ticket: file.ticket,
        digest: file.digest,
        confirm: true,
      },
    };
  };
  return {
    r,
    lab,
    source,
    sales,
    domains,
    ids,
    run,
    preview,
    service,
    expire: () => (now += 300001),
  };
}
test("CSV neutralizes formulas, quotes cells and releases the identical selection once", async (t) => {
  const { preview, run, lab, service } = setup(t);
  const { file, cmd } = preview();
  assert.equal(
    file.text,
    '"domain","name"\r\n"pine.invalid","Max ""A"""\r\n"lake.invalid","\'=SUM(1,2)"\r\n',
  );
  assert.throws(() => service.run("studio", cmd, "different"));
  assert.throws(() => service.run("cloud", cmd, "fixture"));
  const pair = await Promise.allSettled([cmd, cmd].map(async (c) => run(c)));
  const ok = pair.filter((x) => x.status === "fulfilled");
  assert.equal(ok.length, 1);
  assert.equal(ok[0].value?.text, file.text);
  const previews = lab.db.prepare("SELECT * FROM prospect_previews").all();
  assert.equal(previews.length, 1);
  assert.equal(previews[0].digest, file.digest);
  assert.doesNotMatch(JSON.stringify(previews), /Max|pine/);
  assert.equal(file.ttl, 300000);
  const audit = lab.db.prepare("SELECT * FROM prospect_exports").all();
  assert.equal(audit.length, 1);
  assert.doesNotMatch(JSON.stringify(audit), /Max|pine/);
  const json = preview({ format: "json", fields: ["domain"] });
  assert.deepEqual(JSON.parse(run(json.cmd)!.text), [
    { domain: "pine.invalid" },
    { domain: "lake.invalid" },
  ]);
});
test("one stale, suppressed, revoked or contacted record cancels the whole batch", async (t) => {
  for (const which of [
    "suppression",
    "changed",
    "reply",
    "access",
    "reapproval",
  ]) {
    await t.test(which, (tt) => {
      const { preview, sales, domains, source, run, lab } = setup(tt);
      const { cmd } = preview();
      const domain = domains[0];
      const r = sales({ kind: "read" }).find((x) => x.domain === domain)!;
      if (which === "suppression") sales({ kind: "suppress", domain });
      if (which === "changed") source[0].check.result = "unknown";
      if (which === "reply")
        sales({
          kind: "sales",
          domain,
          revision: r.sale.revision,
          event: {
            kind: "reply",
            date: new Date().toLocaleDateString("sv-SE"),
            reference: "new-reply",
          },
        });
      if (which === "access") {
        sales({ kind: "disable" });
        sales({ kind: "enable" });
      }
      if (which === "reapproval") {
        const c = { kind: "reviewContact", domain, confirm: true };
        const rev = sales({
          ...c,
          revision: r.contacts.revision,
          token: null,
        }).find((x) => x.domain === domain)!.contacts.revision;
        sales({ ...c, revision: rev, token: r.contacts.approved });
      }
      assert.throws(() => run(cmd));
      assert.equal(
        lab.db.prepare("SELECT * FROM prospect_exports").all().length,
        0,
      );
    });
  }
});
test("strict fields, expiry, cancellation, change of preview, pause and restart", (t) => {
  const { preview, run, r, expire, ids, service } = setup(t);
  for (const fields of [["name", "name"], ["token"], []])
    assert.throws(() => preview({ fields }));
  assert.throws(() => preview({ ids: [ids[0], ids[0]] }));
  const a = preview(),
    b = preview();
  assert.throws(() => run(a.cmd));
  run({ kind: "discard", ticket: b.cmd.ticket });
  assert.throws(() => run(b.cmd));
  const c = preview();
  expire();
  assert.throws(() => run(c.cmd));
  const d = preview();
  r.holds.change("studio", true, 0);
  assert.throws(() => run(d.cmd));
  r.holds.change("studio", false, r.holds.state("studio").revision);
  assert.throws(() => run(d.cmd));
  const e = preview();
  assert.throws(() => run({ ...e.cmd, digest: "0".repeat(64) }));
  assert.throws(() => run(e.cmd));
  const f = preview();
  service.clear();
  assert.throws(() => run(f.cmd));
});
