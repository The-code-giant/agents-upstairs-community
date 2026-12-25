import test from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab.ts";
import { serve } from "../../../server/http.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { installDraft } from "../../../server/workspace/installDraft.ts";
import { companyDraftDigest, sampleDraft } from "../../../server/team/companyDraft.ts";
test("imports once, paused with reporting and no active duties", async () => {
  const l = new Lab(":memory:", false),
    server = serve(l, "fixture"),
    r = new Runner(l);
  try {
    const digest = companyDraftDigest(sampleDraft);
    assert.throws(() =>
      installDraft(r, { ...sampleDraft, name: "Edited" }, digest),
    );
    const id = installDraft(r, sampleDraft, digest);
    assert.equal(r.holds.state(id).held, true);
    assert.equal(r.team.get(id).employees.length, 4);
    assert.equal(r.team.get(id).allowHiring, false);
    assert.equal(
      l.db
        .prepare("SELECT lead FROM reporting WHERE office=? AND id=?")
        .get(id, id + "-researcher2")?.lead,
      id + "-researcher",
    );
    assert.equal(installDraft(r, sampleDraft, digest), id);
    const collision = { ...sampleDraft, name: "juniper  studio" };
    assert.throws(() =>
      installDraft(r, collision, companyDraftDigest(collision)),
    );
    const cycle = structuredClone(sampleDraft);
    cycle.roles[1].reportsTo = "researcher";
    assert.throws(() => installDraft(r, cycle, digest));
    const altered = structuredClone(sampleDraft);
    altered.roles[1].skills = ["new-request"];
    assert.throws(() => installDraft(r, altered, digest), /Draft changed/);
    assert.equal(Object.keys(l.templates()).length, 1);
    assert.equal(l.db.prepare("SELECT count(*) n FROM work").get()?.n, 0);
  } finally {
    await server.drain();
    l.db.close();
  }
});
