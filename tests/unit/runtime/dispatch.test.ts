import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { OfficeService } from "../../../server/operations/officeService.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { Host } from "../../../server/operations/workflows.ts";
import { serve } from "../../../server/http.ts";

function request(office: string, goal: string) {
  return {
    kind: "start",
    goal,
    id: randomUUID(),
    employee: office + "-researcher",
    limit: 1,
    due: "",
    recall: false,
  };
}
const result = {
  status: "ok" as const,
  tokens: 2,
  text: JSON.stringify({
    deliverable: "Evidence checked with remaining risks documented.",
    lesson: "Confirm source",
    nextStep: "Review this report",
    uncertainty: "Unconfirmed",
  }),
};
test("a second office commits during a final budget-blocked pass without losing its wake", async () => {
  const lab = new Lab(":memory:");
  let calls = 0;
  const r = new Runner(lab, async () => {
    calls++;
    return result;
  });
  const desk = new OfficeService(new Conversations(r));
  try {
    r.limits("studio", 0, 0);
    desk.start("studio", request("studio", "Budget held"));
    const pass = desk.resume();
    assert(desk.busy);
    const a = request("cloud", "Check inventory");
    const commit = desk.act("cloud", a);
    await Promise.all([pass, commit]);
    assert.equal(calls, 1);
    assert.equal(desk.list("cloud")[0].used, 1);
    assert.equal(desk.list("studio")[0].used, 0);
    await desk.resume();
    assert.equal(calls, 1);
  } finally {
    lab.db.close();
  }
});
test("workflow arrivals during a running job and beyond the first ten drain once", async () => {
  const lab = new Lab(":memory:");
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let calls = 0;
  const r = new Runner(
    lab,
    async () => {
      if (++calls === 1) await gate;
      return result;
    },
    50,
    1500000,
  );
  const host = new Host(r, () => false);
  try {
    const m = host.manager.plan("studio", "manager", "Review first inventory");
    host.manager.enqueue(m);
    const pass = host.resume();
    assert.equal(calls, 1);
    for (let n = 0; n < 12; n++) {
      const objective = "Review inventory list " + n;
      const plan = host.manager.plan("studio", "manager", objective);
      const queue = {
        kind: "queue",
        generation: "manager",
        objective,
        digest: plan.id,
        confirm: true,
      };
      await host.handle("studio", queue);
      await host.handle("studio", queue);
    }
    release();
    await pass;
    assert.equal(calls, 26);
    assert.equal(
      lab.db
        .prepare(
          "SELECT count(*) n FROM missions WHERE json_extract(body,'$.state')='Ready for owner'",
        )
        .get()?.n,
      13,
    );
    await host.resume();
    assert.equal(calls, 26);
  } finally {
    release();
    lab.db.close();
  }
});

test("owner release rereads only its company, respects global hold and stale requests", async () => {
  const lab = new Lab(":memory:");
  let calls = 0;
  const server = serve(
    lab,
    "fixture",
    "dist",
    undefined,
    undefined,
    undefined,
    async () => {
      calls++;
      return result;
    },
  );
  const r = new Runner(lab);
  const desk = new OfficeService(new Conversations(r));
  const host = new Host(r, () => false);
  const m = host.manager.plan("studio", "manager", "Review fulfillment");
  host.manager.enqueue(m);
  desk.start("cloud", request("cloud", "Check other account"));
  desk.start("studio", request("studio", "Check new request"));
  r.holds.change("studio", true, 0);
  const active = r.holds.current("studio");
  r.holds.change("*", true, 0);
  const global = r.holds.current("*");
  r.holds.change("cloud", true, 0);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  try {
    const addr = server.address();
    assert(addr && typeof addr !== "string");
    const origin = "http://127.0.0.1:" + addr.port;
    const resume = (scope: string, revision: number) =>
      fetch(origin + "/api/holds", {
        method: "POST",
        headers: {
          authorization: "Bearer fixture",
          origin,
          "content-type": "application/json",
        },
        body: JSON.stringify({ scope, revision, held: false }),
      });
    assert.equal((await resume("studio", active.revision)).status, 200);
    assert.equal(calls, 0);
    assert.equal((await resume("studio", active.revision)).status, 409);
    r.holds.change("studio", true, r.holds.current("studio").revision);
    assert.equal((await resume("*", global.revision)).status, 200);
    assert.equal(calls, 0);
    r.holds.change("cloud", false, r.holds.current("cloud").revision);
    assert.equal(
      (await resume("studio", r.holds.current("studio").revision)).status,
      200,
    );
    for (let i = 0; i < 100 && calls < 3; i++)
      await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(calls, 3);
    assert.equal(desk.list("cloud")[0].used, 0);
    assert.equal(desk.list("studio")[0].used, 1);
    assert.equal(
      host.manager.list("studio").missions[0].state,
      "Ready for owner",
    );
  } finally {
    await server.drain();
    lab.db.close();
  }
});

test("canceled workflows stay canceled and pending work stays idle across a host pause", async () => {
  const lab = new Lab(":memory:");
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let calls = 0,
    paused = false;
  const r = new Runner(
    lab,
    async () => {
      if (++calls === 1) await gate;
      return result;
    },
    20,
    500000,
  );
  const host = new Host(r, () => paused);
  try {
    const add = (title: string) => {
      const m = host.manager.plan("studio", "manager", title);
      host.manager.enqueue(m);
      return m;
    };
    add("First analysis");
    const second = add("Do not execute");
    const pass = host.resume();
    assert.equal(calls, 1);
    host.manager.cancel("studio", second.id);
    const third = add("Wait until unpaused");
    const joined = host.resume("studio");
    paused = true;
    release();
    await Promise.all([pass, joined]);
    assert(!host.draining);
    assert.equal(calls, 1);
    const state = (id: string) =>
      host.manager.list("studio").missions.find((x) => x.id === id)!.state;
    assert.equal(state(second.id), "Canceled");
    assert.equal(state(third.id), "Queued");
    paused = false;
    await host.resume();
    assert.equal(state(third.id), "Ready for owner");
    assert.equal(calls, 3);
  } finally {
    release();
    lab.db.close();
  }
});

test("a held or exhausted backlog cannot claim work or starve another company", async () => {
  const lab = new Lab(":memory:");
  let calls = 0;
  const r = new Runner(
    lab,
    async () => {
      calls++;
      return result;
    },
    40,
    1200000,
  );
  const host = new Host(r, () => false);
  try {
    r.limits("cloud", 0, 0);
    r.holds.change("studio", true, 0);
    for (const office of ["studio", "cloud", "apps"] as const) {
      for (let i = 0; i < (office === "apps" ? 1 : 11); i++) {
        host.manager.enqueue(
          host.manager.plan(office, "manager", "Check the new stock " + i),
        );
      }
    }
    await host.resume();
    assert.equal(calls, 2);
    assert.equal(
      lab.db.prepare("SELECT count(*) n FROM work WHERE office!='apps'").get()
        ?.n,
      0,
    );
    await Promise.all(Array.from({ length: 30 }, () => host.resume()));
    assert.equal(calls, 2);
    assert.equal(host.draining, false);
    r.limits("cloud", 40, 0);
    await host.resume("cloud");
    assert.equal(calls, 24);
    assert.equal(
      lab.db.prepare("SELECT count(*) n FROM work WHERE office='studio'").get()
        ?.n,
      0,
    );
  } finally {
    lab.db.close();
  }
});

import { Dispatch } from "../../../server/runtime/dispatch.ts";
test("burst notifications join the active drain and a recovery sweep covers all pending scopes", async () => {
  const dispatch = new Dispatch();
  const seen: string[][] = [];
  let unblock!: () => void;
  const first = new Promise<void>((r) => (unblock = r));
  const sweep = async (scopes: ReadonlySet<string>) => {
    seen.push([...scopes]);
    if (seen.length === 1) await first;
    if (seen.length === 2) {
      void dispatch.wake("studio", sweep);
      void dispatch.wake("*", sweep);
      void dispatch.wake("apps", sweep);
    }
  };
  const flight = dispatch.wake("studio", sweep);
  for (let n = 0; n < 80; n++)
    assert.equal(dispatch.wake(n % 2 ? "cloud" : "apps", sweep), flight);
  assert.equal(seen.length, 1);
  unblock();
  await flight;
  assert.deepEqual(seen, [["studio"], ["apps", "cloud"], ["*"]]);
  assert.equal(dispatch.busy, false);
});

test("canceling a later workflow during an unpaused scan skips it and runs the following assignment", async () => {
  const lab = new Lab(":memory:");
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const prompts: string[] = [];
  const r = new Runner(
    lab,
    async (_, prompt) => {
      prompts.push(prompt);
      if (prompts.length === 1) await gate;
      return result;
    },
    10,
    300000,
  );
  const host = new Host(r, () => false);
  try {
    const [first, second, third] = [
      "Review first order",
      "Review canceled order",
      "Review last order",
    ].map((goal) => {
      const m = host.manager.plan("studio", "manager", goal);
      host.manager.enqueue(m);
      return m;
    });
    const pass = host.resume();
    assert.equal(prompts.length, 1);
    host.manager.cancel("studio", second.id);
    release();
    await pass;
    const state = (id: string) =>
      host.manager.list("studio").missions.find((x) => x.id === id)!.state;
    assert.equal(state(first.id), "Ready for owner");
    assert.equal(state(second.id), "Canceled");
    assert.equal(state(third.id), "Ready for owner");
    assert.equal(prompts.length, 4);
    assert.doesNotMatch(prompts.join(" "), /Review canceled order/);
  } finally {
    release();
    lab.db.close();
  }
});
