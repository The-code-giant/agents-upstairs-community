import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Director } from "../../../server/operations/director.ts";
import assert from "node:assert/strict";
import test from "node:test";

const GOAL = "Review inventory stock and reorder demand";

test("temp staffing is disabled by default, enforces policy revisions on enqueue, and never authorizes temps", () => {
  const r = new Runner(new Lab(":memory:"));
  const d = new Director(r);

  const disabled = d.plan("studio", "manager", GOAL);
  assert.equal(disabled.temporary, undefined);

  d.temps.configure("studio", { limit: 1, hours: 4, revision: 0 });
  const stale = d.plan("studio", "manager", GOAL);
  assert.ok(stale.temporary);
  assert.equal(stale.temporary.revision, 1);
  assert.equal(r.team.authorized("studio", stale.temporary.employee), false);

  d.temps.configure("studio", { limit: 1, hours: 1, revision: 1 });
  assert.throws(() => d.enqueue(stale));

  const current = d.plan("studio", "manager", GOAL);
  assert.ok(current.temporary);
  assert.equal(current.temporary.revision, 2);
  assert.equal(r.team.authorized("studio", current.temporary.employee), false);

  d.temps.configure("studio", { limit: 0, hours: 4, revision: 2 });
  assert.throws(() => d.enqueue(current));
  assert.equal(d.plan("studio", "manager", GOAL).temporary, undefined);
});

test("temp seat limit blocks concurrent enqueue until cancellation releases the slot", () => {
  const r = new Runner(new Lab(":memory:"));
  const d = new Director(r);
  d.temps.configure("studio", { limit: 1, hours: 4, revision: 0 });

  const first = d.plan("studio", "manager", GOAL);
  const second = d.plan("studio", "manager", GOAL + " second");
  assert.ok(first.temporary);
  assert.ok(second.temporary);

  d.enqueue(first);
  assert.throws(() => d.enqueue(second));
  assert.equal(r.team.authorized("studio", first.temporary.employee), false);

  d.cancel("studio", first.id);
  d.enqueue(second);
  assert.equal(r.team.authorized("studio", second.temporary.employee), false);
});

test("duplicate enqueue is rejected without consuming a seat and duplicate cancel does not over-release", () => {
  const r = new Runner(new Lab(":memory:"));
  const d = new Director(r);
  d.temps.configure("studio", { limit: 2, hours: 4, revision: 0 });

  const m1 = d.plan("studio", "manager", GOAL);
  const m2 = d.plan("studio", "manager", GOAL + " m2");
  const m3 = d.plan("studio", "manager", GOAL + " m3");
  const m4 = d.plan("studio", "manager", GOAL + " m4");
  assert.ok(m1.temporary && m2.temporary);

  d.enqueue(m1);
  assert.throws(() => d.enqueue(m1));

  d.enqueue(m2);
  assert.throws(() => d.enqueue(m3));

  d.cancel("studio", m1.id);
  assert.throws(() => d.cancel("studio", m1.id));

  d.enqueue(m3);
  assert.throws(() => d.enqueue(m4));
  assert.equal(r.team.authorized("studio", m1.temporary.employee), false);
  assert.equal(r.team.authorized("studio", m2.temporary.employee), false);
});

test("enqueue starts temp expiry and expire pauses mission with Needs reassignment", () => {
  const r = new Runner(new Lab(":memory:"));
  const d = new Director(r);
  d.temps.configure("studio", { limit: 1, hours: 4, revision: 0 });

  const planned = d.plan("studio", "manager", GOAL);
  assert.ok(planned.temporary);
  assert.equal(r.team.authorized("studio", planned.temporary.employee), false);

  const before = Date.now();
  d.enqueue(planned);
  const enqueued = d.list("studio").missions[0];
  const after = Date.now();
  const temp = enqueued.temporary!;
  const fourHoursMs = 4 * 60 * 60 * 1000;

  assert.ok(
    temp.expires >= before + fourHoursMs &&
      temp.expires <= after + fourHoursMs + 1000,
  );
  d.temps.expire(temp.expires - 1);
  assert.equal(d.list("studio").missions[0].state, "Queued");
  d.temps.expire(temp.expires);
  const next = new Director(r);
  assert.equal(next.list("studio").missions[0].state, "Needs reassignment");
  assert.equal(next.temps.policy("studio").active, 0);
  next.temps.expire(temp.expires + 1000);
  assert.equal(
    next.list("studio").missions[0].temporary?.ended,
    "Time expired",
  );
  assert.equal(r.team.authorized("studio", temp.employee), false);

  const replacement = d.plan("studio", "manager", GOAL + " replacement");
  assert.ok(replacement.temporary);
  d.enqueue(replacement);
  assert.equal(
    r.team.authorized("studio", replacement.temporary.employee),
    false,
  );
});

test("only one step receives the temporary identity, selected settings and reviewed skills", async () => {
  const prompts: string[] = [];
  const r = new Runner(
    new Lab(":memory:"),
    async (_engine, prompt, _s, settings) => {
      prompts.push(prompt);
      assert.equal(settings?.effort, prompts.length === 2 ? "high" : "low");
      return {
        status: "ok",
        tokens: 5,
        text: JSON.stringify({
          deliverable: "Evidence: 6 available. Risks: count errors.",
          lesson: "Count carefully",
          nextStep: "Review stock",
          uncertainty: "No receipt",
        }),
      };
    },
  );
  const d = new Director(r);
  d.temps.configure("studio", {
    limit: 1,
    hours: 4,
    revision: 0,
    settings: { effort: "high" },
  });
  assert.equal(d.plan("cloud", "manager", GOAL).temporary, undefined);
  assert.equal(d.plan("studio", "manager", GOAL, true).temporary, undefined);
  const m = d.plan("studio", "manager", GOAL);
  const temp = m.temporary!;
  d.enqueue(m);
  await assert.rejects(
    r.run("studio", {
      employee: temp.employee,
      event: "extra",
      chain: ["codex"],
    }),
  );
  await d.drain("studio");
  const finished = d.list("studio").missions[0];
  assert.equal(finished.state, "Ready for owner");
  assert.equal(finished.artifacts[1].employee, temp.employee);
  assert.match(prompts[1], /Find contradictions/);
  assert.equal(d.temps.policy("studio").active, 0);
  assert.throws(() => d.enqueue(m));
  assert.throws(() => r.local("studio", temp.employee));
  assert.equal(
    d.plan("studio", "manager", GOAL + " new").temporary?.employee ===
      temp.employee,
    false,
  );
});
test("policy revocation aborts in-flight temporary work and blocks reuse", async () => {
  let start!: () => void, release!: () => void, signal: AbortSignal | undefined;
  const started = new Promise<void>((a) => (start = a)),
    gate = new Promise<void>((a) => (release = a));
  let count = 0;
  const r = new Runner(new Lab(":memory:"), async (_e, _p, s) => {
    if (++count === 2) {
      signal = s;
      start();
      await gate;
    }
    return {
      status: "ok",
      tokens: 5,
      text: JSON.stringify({
        deliverable: "Evidence: 6 available. Risks: count errors.",
        lesson: "Count carefully",
        nextStep: "Review stock",
        uncertainty: "No receipt",
      }),
    };
  });
  const d = new Director(r);
  d.temps.configure("studio", { limit: 1, hours: 4, revision: 0 });
  const m = d.plan("studio", "manager", GOAL);
  d.enqueue(m);
  const work = d.drain("studio");
  await started;
  d.temps.configure("studio", { limit: 0, hours: 4, revision: 1 });
  assert.ok(signal?.aborted);
  release();
  await work;
  assert.equal(d.list("studio").missions[0].artifacts.length, 1);
  assert.equal(d.list("studio").missions[0].state, "Needs reassignment");
  assert.throws(() => d.reassign("studio", m.id, m.temporary!.employee));
  d.reassign("studio", m.id, "studio-researcher");
  await d.drain("studio");
  assert.equal(d.list("studio").missions[0].state, "Ready for owner");
});

import { unlinkSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
test("two database connections honor the same staffing reservation and restart expires it without dispatch", async () => {
  const path = join(tmpdir(), "companyos-" + randomUUID() + ".sqlite");
  const lab = new Lab(path);
  const other = new Lab(path);
  let calls = 0;
  try {
    const d = new Director(new Runner(lab));
    const peer = new Director(new Runner(other));
    d.temps.configure("studio", { limit: 1, revision: 0, hours: 1 });
    const a = d.plan("studio", "manager", GOAL),
      b = peer.plan("studio", "manager", GOAL + " tomorrow");
    d.enqueue(a);
    assert.throws(() => peer.enqueue(b), /seat/);
    assert.equal(peer.temps.policy("studio").active, 1);
    lab.db.close();
    other.db.close();
    const reopened = new Lab(path);
    try {
      const recovered = new Director(
        new Runner(reopened, async () => {
          calls++;
          return { status: "error" };
        }),
      );
      recovered.temps.expire(Date.now() + 3600001);
      await recovered.drain("studio");
      assert.equal(calls, 0);
      assert.equal(
        recovered.list("studio").missions[0].state,
        "Needs reassignment",
      );
      assert.equal(recovered.temps.policy("studio").available, 1);
    } finally {
      reopened.db.close();
    }
  } finally {
    if (lab.db.isOpen) lab.db.close();
    if (other.db.isOpen) other.db.close();
    unlinkSync(path);
  }
});
test("a second permanent researcher takes precedence and workflow hires cannot exceed reserved seats", () => {
  const r = new Runner(new Lab(":memory:"));
  const d = new Director(r);
  d.temps.configure("studio", { limit: 2, hours: 4, revision: 0 });
  const m = d.plan("studio", "manager", GOAL);
  d.enqueue(m);
  r.team.apply("studio", { kind: "policy", allowHiring: true });
  r.team.managerHire("studio", {
    kind: "hire",
    role: "Researcher",
    name: "Jules",
  });
  assert.throws(
    () =>
      r.team.managerHire("studio", {
        kind: "hire",
        role: "Researcher",
        name: "Jo",
      }),
    /limit/,
  );
  assert.equal(
    d.plan("studio", "manager", GOAL + " more").temporary,
    undefined,
  );
  d.cancel("studio", m.id);
  r.team.managerHire("studio", {
    kind: "hire",
    role: "Researcher",
    name: "Jo",
  });
});
