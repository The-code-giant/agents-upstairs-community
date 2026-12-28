import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

// Skip the view's side-effect stylesheets only while importing it in Node.
const styles = registerHooks({
  load(url, context, next) {
    if (url.endsWith(".css"))
      return { format: "module", source: "", shortCircuit: true };
    return next(url, context);
  },
});
const { filterNotebook } = await import("../../../src/knowledge/KnowledgeDesk.tsx")
  .finally(() => styles.deregister());

const sketch = {
  title: "Sketch",
  body: "Use blue ink",
  shelf: "Departments",
  note: { scope: "department", target: "Studio", source: "Handover" },
};
const print = {
  ...sketch,
  title: "Print",
  note: { ...sketch.note, target: "Studio East" },
};
const personal = {
  title: "Studio visit",
  body: "Bring blue ink",
  shelf: "Personal",
  note: { scope: "owner", target: "owner", source: "Owner note" },
};
const lesson = {
  title: "Inventory",
  body: "Verify counts",
  shelf: "Lessons",
  person: { name: "Mira Finch" },
  lesson: { goal: "Restock paper" },
};
const records = [sketch, personal, print, lesson];
const departments = ["Studio", "Archive"];

test("blank search keeps every record in order and counts no filters", () => {
  const result = filterNotebook(records, "   ", "", departments);
  assert.deepEqual(result.filtered, records);
  assert.equal(result.filterCount, 0);
});

test("notebook search still covers notes, people, shelves and lesson goals", () => {
  const search = (term: string) => filterNotebook(records, term, "", departments).filtered;
  assert.equal(filterNotebook(records, "blue", "", departments).filterCount, 1);
  assert.deepEqual(search("studio"), [sketch, personal, print]);
  assert.deepEqual(search("handover"), [sketch, print]);
  assert.deepEqual(search("personal"), [personal]);
  assert.deepEqual(search("finch"), [lesson]);
  assert.deepEqual(search("paper"), [lesson]);
});

test("a department requires an exact department note target", () => {
  const result = filterNotebook(records, "", "Studio", departments);
  assert.deepEqual(result.filtered, [sketch]);
  assert.equal(result.filterCount, 1);
  assert.deepEqual(filterNotebook(records, "", "owner", departments).filtered, []);
});

test("search and department filters must both match", () => {
  const result = filterNotebook(records, "  BLUE ink ", "Studio East", departments);
  assert.deepEqual(result.filtered, [print]);
  assert.equal(result.filterCount, 2);
  assert.deepEqual(result.departments, ["Archive", "Studio", "Studio East"]);
  assert.deepEqual(filterNotebook(records, "print", "Studio", departments).filtered, []);
});

test("an empty result keeps department choices from notes and the current selection", () => {
  const result = filterNotebook(records, "missing", "Retired", departments);
  assert.deepEqual(result.filtered, []);
  assert.deepEqual(result.departments, ["Archive", "Retired", "Studio", "Studio East"]);
});
