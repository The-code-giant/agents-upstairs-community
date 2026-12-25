import { test } from "node:test";
import assert from "node:assert/strict";
import { scenes } from "../../../src/office/scenes.ts";
import type { View } from "../../../src/office/presence.ts";
function office(n = 4) {
  return {
    roster: Array.from({ length: n }, (_, i) => ({
      id: "id" + i,
      name: "Teammate " + i,
      role: i ? "Researcher" : "Manager",
    })),
    missions: [],
    activities: [],
    reviews: {},
    paused: false,
  } as unknown as View;
}
test("a conversation alternates the speaker and listener, without scheduling jobs", () => {
  const v = office();
  const before = JSON.stringify(v);
  const a = scenes(v, 0),
    b = scenes(v, 1);
  assert.deepEqual(
    a.slice(0, 2).map((p) => p.pose),
    ["talk", "listen"],
  );
  assert.deepEqual(
    b.slice(0, 2).map((p) => p.pose),
    ["listen", "talk"],
  );
  assert.equal(a[0].peer, v.roster[1].name);
  assert.equal(a[0].face, -a[1].face);
  assert.equal(JSON.stringify(v), before);
});
test("breaks stay in the lounge and each team member rotates through", () => {
  const v = office(12),
    seen = new Set<number>();
  for (let t = 0; t < 72; t += 6) {
    const crew = scenes(v, t);
    const i = crew.findIndex((p) => p.room === 7 && p.ambient);
    seen.add(i);
    assert.equal(crew[i].pose, t % 12 === 0 ? "lunch" : "nap");
    assert.equal(crew[i].status, "Available");
  }
  assert.equal(seen.size, 12);
});
test("a live job supersedes a lunch, later waiting, review and pause suppress breaks", () => {
  const v = office(),
    state = () => scenes(v, 0)[2];
  assert.equal(state().pose, "lunch");
  v.activities = [
    {
      employee: "id2",
      goal: "Test prototype",
      state: "Running",
    } as View["activities"][number],
  ];
  assert.equal(state().pose, "work");
  assert.equal(state().room, 8);
  v.activities[0].state = "Waiting for quota";
  assert.equal(state().pose, "wait");
  v.activities[0].state = "Awaiting review";
  assert.equal(state().pose, "review");
  v.paused = true;
  assert(scenes(v, 0).every((p) => !p.ambient && p.status === "Office paused"));
});
test("real handoffs link the actual partners and keep the receiving task intact", () => {
  const v = office();
  v.missions = [
    {
      state: "Running",
      objective: "Review sources",
      artifacts: [{ employee: "id1" }],
      grant: {
        employees: ["id1", "id2"],
        spec: { steps: [{}, { title: "Check sources" }] },
      },
    } as unknown as View["missions"][number],
  ];
  const a = scenes(v, 0);
  assert.equal(a[1].room, a[2].room);
  assert.equal(a[2].peer, v.roster[1].name);
  assert.equal(a[2].status, "Check sources");
  assert.equal(scenes(v, 0, new Set(["id1"]))[2].pose, "work");
  assert.equal(scenes(v, 3)[2].pose, "work");
});
