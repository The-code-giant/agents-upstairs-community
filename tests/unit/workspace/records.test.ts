import test from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab.ts";
import { serve } from "../../../server/http.ts";
import { snapshot, inspectRecords, recoverRecords } from "../../../server/workspace/records.ts";
import { unlinkSync, readFileSync, statSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
test("company recovery authenticates bytes and isolates inert records", async () => {
  const lab = new Lab(":memory:"),
    host = serve(lab, "fixture"),
    pass = "synthetic test passphrase",
    path = join(tmpdir(), randomUUID() + ".review.json");
  try {
    lab.db
      .prepare("INSERT OR REPLACE INTO profiles VALUES(?,?,?)")
      .run("studio", "Fixture company", "Sample objective");
    const add = lab.db.prepare("INSERT INTO knowledge VALUES(?,?,?,?,?)");
    add.run("apps", "a", "other", "excluded", "now");
    add.run("studio", "b", "mine", "included", "now");
    lab.db.exec("DROP TABLE named_departments");
    const bytes = snapshot(lab.db, "studio", pass);
    assert(!bytes.includes("included"));
    assert.throws(() => inspectRecords(bytes, "studio", pass + "!"));
    assert.throws(() => inspectRecords(bytes, "apps", pass));
    const broken = Buffer.from(bytes);
    broken[40] ^= 1;
    assert.throws(() => recoverRecords(broken, "studio", pass, path));
    recoverRecords(bytes, "studio", pass, path);
    assert.throws(() => recoverRecords(bytes, "studio", pass, path));
    const result = JSON.parse(readFileSync(path, "utf8"));
    assert.equal(result.quarantined, true);
    assert.equal(result.notes.length, 1);
    assert.equal(result.notes[0].text, "included");
    assert.equal(result.employees[0].active, true);
    assert.equal(result.allowHiring, undefined);
    assert.equal(statSync(path).mode & 0o777, 0o600);
  } finally {
    await host.drain();
    lab.db.close();
    try {
      unlinkSync(path);
    } catch {}
  }
});
