import { test } from "node:test";
import assert from "node:assert/strict";
import { Lab, markdown } from "../../../server/lab";
import { serve } from "../../../server/http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const event = { event: "demo", kind: "run", mode: "handoff" };
const demo = () => new Lab(":memory:");
test("quota switch preserves evidence and one charge per completed step", () => {
  const lab = demo();
  const r = lab.apply("studio", event).runs[0];
  assert.deepEqual(
    r.attempts.map((a) => a.provider),
    ["Codex", "Codex", "Test slot B"],
  );
  assert.equal(r.units, 2);
  assert.equal(r.status, "Review");
  assert.equal(r.score, 5);
  assert.equal(r.candidate, 6);
});
test("100 replays are free and conflicting content fails closed", () => {
  const lab = demo();
  const original = lab.apply("studio", event);
  for (let i = 0; i < 100; i++)
    assert.deepEqual(lab.apply("studio", event), original);
  assert.throws(() => lab.apply("studio", { ...event, mode: "normal" }));
  assert.deepEqual(lab.get("studio"), original);
});
test("restart retains every quota block and checkpoint, then resumes exactly once", () => {
  const dir = mkdtempSync(join(tmpdir(), "companyos-"));
  const path = join(dir, "lab.db");
  try {
    let lab = new Lab(path);
    const paused = lab.apply("studio", { ...event, mode: "exhausted" });
    assert.equal(paused.blocked.length, 3);
    assert.equal(paused.used, 1);
    lab.db.close();
    lab = new Lab(path);
    assert.deepEqual(lab.get("studio"), paused);
    assert.deepEqual(
      lab.apply("studio", { kind: "resume", event: "demo" }),
      paused,
    );
    lab.apply("studio", { kind: "refresh" });
    const s = lab.apply("studio", { kind: "resume", event: "demo" });
    assert.equal(s.used, 1);
    assert.equal(
      s.runs[0].attempts.filter((a) => a.result === "Evidence saved").length,
      1,
    );
    assert.throws(() => lab.apply("studio", { kind: "resume", event: "demo" }));
    lab.db.close();
  } finally {
    rmSync(dir, { recursive: true });
  }
});
test("no budget expansion by switching engines or reading state", () => {
  const lab = demo();
  for (let i = 0; i < 7; i++)
    lab.apply("studio", { ...event, event: "task" + i });
  const s = lab.get("studio");
  assert.equal(s.used, 12);
  assert.equal(s.runs[0].reason, "Workspace budget reached");
  assert.equal(s.runs[0].attempts.length, 0);
  for (let i = 0; i < 30; i++) assert.deepEqual(lab.get("studio"), s);
});
test("lesson affects only future company runs, rollback adds revision and stale reviews expire", () => {
  const lab = demo();
  lab.apply("studio", event);
  lab.apply("studio", { ...event, event: "other" });
  const approved = lab.apply("studio", { kind: "adopt", event: "demo" });
  assert.equal(approved.runs[0].status, "Superseded");
  assert.throws(() => lab.apply("studio", { kind: "adopt", event: "other" }));
  const next = lab.apply("studio", { ...event, event: "new" });
  assert.equal(next.runs[0].score, 6);
  assert.equal(next.runs[0].status, "Verified");
  assert.match(markdown(next), /recent project brief/);
  assert.doesNotMatch(markdown(lab.get("cloud")), /recent project brief/);
  assert.equal(lab.apply("cloud", event).runs[0].score, 5);
  const after = lab.apply("studio", { kind: "rollback", event: "demo" });
  assert.equal(after.history.length, 3);
  assert.equal(after.history[2].policy, "contact");
  assert.throws(() => lab.apply("studio", { kind: "rollback", event: "demo" }));
});
test("denied operations cannot change the registry or other offices", () => {
  const lab = demo();
  lab.apply("studio", event);
  lab.apply("studio", { kind: "reject", event: "demo" });
  for (const kind of ["adopt", "send", "deploy", "grant"])
    assert.throws(() => lab.apply("studio", { kind, event: "demo" }));
  assert.equal(lab.get("studio").history.length, 1);
  assert.throws(() => lab.get("__proto__"));
  assert.throws(() => lab.apply("studio", { ...event, event: "../bad" }));
});
test("local HTTP boundary rejects other origins, no origin writes, unknown files and oversized bodies", async () => {
  const lab = demo();
  const server = serve(lab);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const addr = server.address();
    if (!addr || typeof addr === "string") throw Error();
    const base = "http://127.0.0.1:" + addr.port;
    const send = (origin: string, body = JSON.stringify(event)) =>
      fetch(base + "/api/studio", {
        method: "POST",
        headers: { "content-type": "application/json", origin },
        body,
      });
    assert.equal((await send("https://example.com")).status, 403);
    assert.equal((await send("")).status, 403);
    assert.equal((await send(base, "a".repeat(2200))).status, 413);
    assert.equal((await fetch(base + "/.data/office.sqlite")).status, 404);
    assert.equal((await send(base)).status, 200);
  } finally {
    server.close();
  }
});
