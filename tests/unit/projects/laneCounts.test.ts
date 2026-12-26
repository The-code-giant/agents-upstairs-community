import assert from "node:assert/strict";
import test from "node:test";
import { countByLane } from "../../../src/projects/kanban.ts";

const cards = [
  { lane: "Queued", member: "Alex", title: "Draft" },
  { lane: "Closed", member: "Alex", title: "Review" },
  { lane: "Queued", member: "Sam", title: "Draft" },
  { lane: "Blocked", member: "Alex", title: "Draft" },
] as const;

test("an empty board has no lane counts", () => {
  assert.equal(countByLane([]).size, 0);
});

test("counts repeated assignments across multiple lanes", () => {
  assert.deepEqual([...countByLane(cards)], [
    ["Queued", 2],
    ["Closed", 1],
    ["Blocked", 1],
  ]);
});

test("only counts cards remaining after member and search filters", () => {
  const matches = cards.filter(
    (card) => card.member === "Alex" && card.title.includes("Draft"),
  );
  assert.deepEqual([...countByLane(matches)], [
    ["Queued", 1],
    ["Blocked", 1],
  ]);
});
