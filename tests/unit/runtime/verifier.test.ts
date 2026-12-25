import { tmpdir } from "node:os";
import { realpathSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { writeFileSync, unlinkSync, symlinkSync, existsSync } from "node:fs";
import { Holds } from "../../../server/workspace/holds.ts";
import { Devices, practiceVerifier } from "../../../server/workspace/devices.ts";
import {
  register,
  recoverReply,
  respond,
  digest,
  identity,
  practiceText,
} from "../../../server/runtime/verifierProtocol.ts";
import { waiting } from "../../../server/workspace/deviceSchema.ts";

const o = "studio";
function fixture(t: { after: (fn: () => void) => void }) {
  const db = new DatabaseSync(":memory:"),
    device = new DatabaseSync(":memory:");
  t.after(() => {
    db.close();
    device.close();
  });
  db.exec("CREATE TABLE work(office TEXT,body TEXT)");
  const h = new Holds(db),
    d = new Devices(db, h, true);
  const binding = register(
    device,
    d.run(o, { kind: "start" }).host!,
    o,
    "practice",
    true,
  );
  const fingerprint = identity(binding);
  const pair = () => d.run(o, { kind: "pair", binding, fingerprint });
  const request = () =>
    d.run(o, {
      kind: "request",
      revision: d.view(o).device!.revision,
      fingerprint,
      ...(h.state(o).held ? {} : { expected: digest(practiceText) }),
    }).device!.request;
  return { db, device, h, d, binding, fingerprint, pair, request };
}
test("registration, purpose, signature, replay, expiry and office binding", (t) => {
  const { db, d, device, binding, fingerprint, pair, request } = fixture(t);
  assert.throws(() =>
    d.run(o, { kind: "pair", binding, fingerprint: digest("wrong") }),
  );
  assert.throws(() => d.run("cloud", { kind: "pair", binding, fingerprint }));
  assert.throws(() =>
    new Devices(db, new Holds(db)).run(o, {
      kind: "pair",
      binding,
      fingerprint,
    }),
  );
  pair();
  const first = request();
  assert.throws(() =>
    respond(device, { ...first, body: { ...first.body, kind: "stop" } }),
  );
  const answer = respond(device, first);
  assert.throws(() => respond(device, first));
  assert.throws(() =>
    d.run(o, {
      kind: "receive",
      answer: {
        ...answer,
        body: { ...answer.body, result: digest("changed") },
      },
    }),
  );
  assert.throws(() => d.run("cloud", { kind: "receive", answer }));
  const original = Date.now;
  try {
    Date.now = () => first.body.until;
    assert.throws(() => d.run(o, { kind: "receive", answer }));
  } finally {
    Date.now = original;
  }
  assert.equal(
    d.run(o, { kind: "receive", answer }).device?.outcome,
    "Fingerprint matched",
  );
  assert.throws(() => d.run(o, { kind: "receive", answer }));
  const mismatch = d.run(o, {
    kind: "request",
    revision: d.view(o).device!.revision,
    fingerprint,
    expected: digest("unexpected"),
  }).device!.request;
  assert.match(
    d.run(o, { kind: "receive", answer: respond(device, mismatch) }).device!
      .outcome,
    /rejected/,
  );
  assert(!JSON.stringify(d.view(o)).includes("secret"));
});
test("newer global stop supersedes a company stop and revocation never pretends to acknowledge", (t) => {
  const { db, d, h, device, pair, request, fingerprint } = fixture(t);
  pair();
  const old = request();
  h.change(o, true, 0);
  assert.equal(waiting(db, "cloud"), 0);
  const ack = respond(device, request());
  h.change("*", true, 0);
  assert.equal(h.evidence(o)[0].state, "Newer stop pending");
  assert.equal(h.evidence("*")[0].state, "Pending");
  assert.deepEqual(h.evidence("cloud"), []);
  assert.throws(() => d.run(o, { kind: "receive", answer: ack }));
  assert.throws(() => h.change("*", false, h.current("*").revision));
  const latest = request();
  const answer = respond(device, latest);
  assert.throws(() => respond(device, old));
  d.run(o, {
    kind: "revoke",
    revision: d.view(o).device!.revision,
    fingerprint,
  });
  assert.throws(() => d.run(o, { kind: "receive", answer }));
  assert.throws(pair);
  assert.equal(h.evidence("*")[0].state, "Access revoked");
  assert.equal(h.evidence(o)[0].state, "Access revoked");
  assert.match(String(d.view(o).history[0].action), /unconfirmed/);
  h.change("*", false, h.current("*").revision);
  assert(h.state(o).held);
  assert.equal(practiceVerifier().resumed, true);
});
test("independent verifier process, persistent pause, signed stop and stale writer after restart", (t) => {
  const base = resolve(realpathSync(tmpdir()), randomUUID());
  const file = base + ".txt",
    state = base + ".sqlite",
    store = base + "-host.sqlite";
  const link = base + ".link";
  writeFileSync(file, "fixture only");
  symlinkSync(file, link);
  let db = new DatabaseSync(store);
  t.after(() => {
    db.close();
    for (const f of [link, file, state, store])
      if (existsSync(f)) unlinkSync(f);
  });
  db.exec("CREATE TABLE work(office TEXT,body TEXT)");
  const h = new Holds(db),
    d = new Devices(db, h);
  const host = d.run(o, { kind: "start" }).host!;
  const fake = new DatabaseSync(":memory:");
  assert.throws(() => register(fake, host, o, link));
  assert.throws(() => register(fake, host, o, base + "/../x"));
  writeFileSync(file, Buffer.from([0xff]));
  assert.throws(() => register(fake, host, o, file));
  fake.close();
  writeFileSync(file, "fixture only");
  const cli = (args: string[], input?: unknown) => {
    const r = spawnSync(
      process.execPath,
      ["--import", "tsx", "sdk/verifier.ts", ...args],
      { input: JSON.stringify(input), encoding: "utf8", timeout: 12000 },
    );
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  for (const bad of [link, base + "/../x"]) {
    const refused = spawnSync(process.execPath, [
      "--import",
      "tsx",
      "sdk/verifier.ts",
      "init",
      state,
      host,
      o,
      bad,
    ]);
    assert.equal(refused.status, 1);
    assert(!existsSync(state));
  }
  const binding = cli(["init", state, host, o, file]);
  const preserved = spawnSync(process.execPath, [
    "--import",
    "tsx",
    "sdk/verifier.ts",
    "init",
    state,
    host,
    o,
    file,
  ]);
  assert.equal(preserved.status, 1);
  assert(existsSync(state));
  const fingerprint = identity(binding);
  d.run(o, { kind: "pair", binding, fingerprint });
  const initial = d.run(o, {
    kind: "request",
    revision: 0,
    fingerprint,
    expected: digest("fixture only"),
  }).device!.request;
  assert(!JSON.stringify(initial).includes(digest("fixture only")));
  const stale = cli(["respond", state], initial);
  unlinkSync(file);
  assert.deepEqual(cli(["recover", state], initial), stale);
  h.change(o, true, 0);
  db.close();
  db = new DatabaseSync(store);
  const next = new Holds(db),
    office = new Devices(db, next);
  assert.throws(
    () => next.change(o, false, next.current(o).revision),
    /pending/,
  );
  assert.throws(() => office.run(o, { kind: "receive", answer: stale }));
  assert.equal(next.evidence(o)[0].state, "Pending");
  const stop = office.run(o, {
    kind: "request",
    revision: office.view(o).device!.revision,
    fingerprint,
  }).device!.request;
  const ack = cli(["respond", state], stop);
  assert.deepEqual(cli(["recover", state], stop), ack);
  assert.equal(
    office.run(o, { kind: "receive", answer: ack }).device?.outcome,
    "Stop acknowledged",
  );
  assert.deepEqual(next.evidence(o), [
    {
      office: o,
      kind: "Verifier",
      reference: fingerprint.slice(0, 10),
      state: "Signed stop",
    },
  ]);
  next.change(o, false, next.current(o).revision);
  assert.deepEqual(next.evidence(o), []);
  assert.throws(() => office.run(o, { kind: "receive", answer: stale }));
  assert(!next.state(o).held);
});
test("slow verifier clock accepts a new request and fast clock never blocks stopping", (t) => {
  const { d, device, h, request, pair } = fixture(t);
  pair();
  const first = request();
  const now = Date.now;
  try {
    Date.now = () => now() - 60000;
    const answer = respond(device, first);
    Date.now = now;
    d.run(o, { kind: "receive", answer });
    h.change(o, true, 0);
    const stop = request();
    Date.now = () => now() + 7200000;
    const ack = respond(device, stop);
    assert.deepEqual(recoverReply(device, stop), ack);
    Date.now = now;
    assert.equal(
      d.run(o, { kind: "receive", answer: ack }).device?.outcome,
      "Stop acknowledged",
    );
  } finally {
    Date.now = now;
  }
});

test("lost receipt recovery uses only the exact latest signed request and unchanged response", (t) => {
  const { d, device, pair, request } = fixture(t);
  pair();
  const first = request();
  assert.throws(() => recoverReply(device, first), /No current receipt/);
  const answer = respond(device, first);
  assert.deepEqual(recoverReply(device, first), answer);
  assert.throws(() => respond(device, first));
  assert.throws(() =>
    recoverReply(device, {
      ...first,
      body: { ...first.body, nonce: randomUUID() },
    }),
  );
  assert.throws(() =>
    recoverReply(device, { ...first, signature: "A".repeat(86) }),
  );
  const original = Date.now;
  try {
    Date.now = () => first.body.until;
    assert.throws(() => recoverReply(device, first));
  } finally {
    Date.now = original;
  }
  const second = request();
  assert.throws(() =>
    d.run(o, { kind: "receive", answer: recoverReply(device, first) }),
  );
  const next = respond(device, second);
  assert.throws(() => recoverReply(device, first));
  assert.deepEqual(recoverReply(device, second), next);
  for (const bad of ["broken private json", "{}"]) {
    device.prepare("UPDATE verifier_reply SET answer=?").run(bad);
    assert.throws(() => recoverReply(device, second), {
      message: "The saved receipt changed",
    });
  }
  device
    .prepare("UPDATE verifier_reply SET answer=?")
    .run(JSON.stringify(answer));
  assert.throws(() => recoverReply(device, second));
  device.prepare("UPDATE verifier_reply SET answer=?").run(
    JSON.stringify({
      ...next,
      body: { ...next.body, result: digest("changed") },
    }),
  );
  assert.throws(() => recoverReply(device, second));
});
test("receipt storage failure leaves the previous receipt and sequence intact", (t) => {
  const { device, pair, request } = fixture(t);
  pair();
  const first = request();
  const answer = respond(device, first);
  const next = request();
  device.exec(
    "CREATE TRIGGER refuse BEFORE INSERT ON verifier_reply BEGIN SELECT RAISE(ABORT,'storage unavailable'); END",
  );
  assert.throws(() => respond(device, next), /storage unavailable/);
  assert.deepEqual(recoverReply(device, first), answer);
  device.exec("DROP TRIGGER refuse");
  assert.deepEqual(respond(device, next), recoverReply(device, next));
});
