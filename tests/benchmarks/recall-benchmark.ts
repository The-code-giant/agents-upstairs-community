// Deterministic local recall comparison. No provider, embedding or external index.
import { strict as assert } from "node:assert";
import { performance } from "node:perf_hooks";
import { Lab } from "../../server/lab.ts";
import type { Invoke } from "../../server/runtime/cli.ts";
import { Runner } from "../../server/runtime/runner.ts";
import { Conversations } from "../../server/conversation/conversations.ts";
import { Notebook } from "../../server/knowledge/notebook.ts";
import { Vault } from "../../server/workspace/vault.ts";
import { reviewNotes } from "../../server/knowledge/recallReview.ts";
const o = "studio",
  person = "studio-researcher";
let providerCalls = 0;
const failFastInvoke: Invoke = async (engine) => {
  providerCalls++;
  throw new Error(`Unexpected provider call during recall benchmark: ${engine}`);
};
const lab = new Lab(":memory:"),
  c = new Conversations(new Runner(lab, failFastInvoke)),
  notes = new Notebook(c),
  v = new Vault(lab);
const save = (source: string, text: string) =>
  v.handle(o, { kind: "save", draft: { text, source } })[0].id;
const orchard = save("Harvest", "Orchard opens Monday");
const freight = save("Shipping", "Freight arrives Thursday");
const legal = save("Policy", "Legal reviews close Friday");
const event = "task-fixture";
lab.db
  .prepare("INSERT INTO work VALUES(?,?,?,?)")
  .run(
    "fixture",
    o,
    event,
    JSON.stringify({
      event,
      employee: person,
      state: "Accepted",
      memory: { notes: [orchard, freight], lessons: [] },
    }),
  );
for (let i = 0; i < 120; i++)
  notes.edit(o, {
    scope: "person",
    target: person,
    text:
      "Internal payroll guidance " +
      i +
      ". Use the handbook for reimbursement.",
  });
notes.edit(o, {
  scope: "owner",
  target: "owner",
  text: "Hidden orchard discussion",
});
notes.edit(o, {
  scope: "person",
  target: "studio-manager",
  text: "Hidden legal memo",
});
const cases: [string, string[]][] = [
  ["When does the orchard open?", [orchard]],
  ["Legal reviews", [legal]],
  ["Freight arrives", [freight]],
  ["When is the next eclipse?", []],
  ["Can you help me with this?", []],
  ["Orchard freight", [orchard, freight]],
  ["How is the weather?", []],
  ["What is the freight policy for orchard?", [orchard, freight]],
];
// Previous non-preference ranking for the exact scopes used above.
function baseline(q: string) {
  const scoped = notes.visible(o, person),
    company = v.read(o, q).map((n) => ({ id: n.id, note: n.text }));
  const words =
    q
      .toLowerCase()
      .match(/[\p{L}\p{N}]{3,}/gu)
      ?.slice(0, 12) ?? [];
  return [...scoped, ...company]
    .map((n) => ({
      reference: n.id,
      text: n.note.slice(0, 480),
      score: words.filter((w) => n.note.toLowerCase().includes(w)).length,
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);
}
const modes = {
  baseline,
  lexical: (q: string) => notes.recall(o, person, q),
  preview: (q: string) =>
    reviewNotes(c, o, person, q).items.filter((n) => !n.linkedFrom),
};
for (const [name, read] of Object.entries(modes)) {
  let relevant = 0,
    total = 0,
    characters = 0;
  const elapsed: number[] = [];
  for (let i = 0; i < 21; i++) {
    const start = performance.now();
    for (const [q, expected] of cases) {
      const found = read(q);
      for (const n of found) {
        assert(!n.text.includes("Hidden"));
        if (i === 0) {
          total++;
          characters += n.text.length;
          if (expected.includes(n.reference)) relevant++;
        }
      }
      if (name !== "baseline")
        assert.deepEqual(
          new Set(found.map((n) => n.reference)),
          new Set(expected),
        );
    }
    elapsed.push(performance.now() - start);
  }
  const first = elapsed.shift()!;
  console.log({
    name,
    questions: cases.length,
    relevant,
    total,
    characters,
    firstMs: first.toFixed(2),
    warmMedianMs: elapsed.sort((a, b) => a - b)[9].toFixed(2),
  });
}
const related = reviewNotes(c, o, person, cases[0][0]).items.filter(
  (n) => n.linkedFrom,
);
assert.deepEqual(
  related.map((n) => n.reference),
  [freight],
);
console.log({
  explicitRelatedChoices: related.length,
  peakProcessRSSKiB: process.resourceUsage().maxRSS,
  providerCalls,
});

// Compare the same tasks and corpus, changing only the quotes.
const accounts = [
  "Orion North",
  "Orion South",
  "Orion Northeast",
  "North Orion",
  "Orion West",
  "Orion Central",
];
const ids = accounts.map((name, i) =>
  save(name, name + " renewal deadline is May " + (i + 1) + "."),
);
const before = ids[0];
v.handle(o, {
  kind: "save",
  previous: before,
  draft: {
    source: accounts[0],
    text: "Orion North renewal deadline moved to June 6.",
  },
});
ids[0] = notes.recall(o, person, '"Orion North"')[0].reference;
assert.notEqual(ids[0], before);
v.handle(o, { kind: "forget", id: ids[1] });
notes.edit(o, {
  scope: "owner",
  target: "owner",
  text: "Orion South renewal deadline is private.",
});
const datePattern =
  /\b(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+(?:3[01]|[12]\d|[1-9])(?:,\s*\d{4})?\b|\b\d{4}-\d{2}-\d{2}\b/gi;
function readDeadline(account: string, excerpts: readonly string[]): string | null {
  const esc = account.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const subject = new RegExp(`^${esc}(?:'s)?\\s+renewal\\s+deadline\\b(.*)$`, "i");
  const predicate = new RegExp(`^(?:the\\s+)?renewal\\s+deadline\\s+for\\s+${esc}\\s+(?:is|was|moved\\s+to|:)\\s*(.*)$`, "i");
  const dates = new Set<string>();
  for (const excerpt of excerpts)
    for (const part of excerpt.split(/[.!?;\n]+/)) {
      const match = part.trim().match(subject) ?? part.trim().match(predicate);
      if (!match?.[1]) continue;
      for (const hit of match[1].matchAll(datePattern)) {
        const d = hit[0].replace(/\s+/g, " ");
        dates.add(d.charAt(0).toUpperCase() + d.slice(1).toLowerCase());
      }
    }
  return dates.size === 1 ? ([...dates][0] ?? null) : null;
}
assert.equal(readDeadline("Orion North", ["Orion North renewal deadline is May 1.", "Orion North renewal deadline moved to June 6."]), null);
assert.equal(readDeadline("Orion North", ["Orion North renewal deadline is May 1 or June 6."]), null);
assert.equal(readDeadline("Orion North", ["Orion Northeast renewal deadline is May 3.", "North Orion renewal deadline is May 4."]), null);
const expectedDates: Record<string, string | null> = {
  "Orion North": "June 6",
  "Orion South": null,
  "Orion Northeast": "May 3",
  "North Orion": "May 4",
  "Orion West": "May 5",
  "Orion Central": "May 6",
  "Orion East": null,
};
for (const quoted of [false, true]) {
  const start = performance.now();
  let relevant = 0,
    unrelated = 0,
    characters = 0;
  const returned: [string, string[]][] = [];
  for (const [i, name] of [...accounts, "Orion East"].entries()) {
    const q =
      "When is the renewal deadline for " +
      (quoted ? '"' + name + '"' : name) +
      "?";
    const expected = i === 1 || i === accounts.length ? [] : [ids[i]];
    const found = notes.recall(o, person, q);
    returned.push([name, found.map((n) => n.text)]);
    for (const hit of found) {
      assert(![before, ids[1]].includes(hit.reference));
      assert(!hit.text.includes("private"));
      characters += hit.text.length;
      if (expected.includes(hit.reference)) relevant++;
      else unrelated++;
    }
    if (quoted) {
      assert.deepEqual(
        found.map((n) => n.reference),
        expected,
      );
      if (i === 0) assert.match(found[0].text, /June 6/);
    }
  }
  const lookupMs = (performance.now() - start).toFixed(2);
  const scores = { correctDates: 0, correctAbstentions: 0, wrongDates: 0, falseAnswers: 0, misses: 0 };
  for (const [name, excerpts] of returned) {
    assert(name in expectedDates);
    const expectedDate = expectedDates[name] ?? null;
    const answer = readDeadline(name, excerpts);
    assert.equal(answer, expectedDate);
    if (expectedDate === null) scores[answer === null ? "correctAbstentions" : "falseAnswers"]++;
    else if (answer === expectedDate) scores.correctDates++;
    else scores[answer === null ? "misses" : "wrongDates"]++;
  }
  assert.deepEqual(scores, { correctDates: 5, correctAbstentions: 2, wrongDates: 0, falseAnswers: 0, misses: 0 });
  assert.equal(relevant, 5);
  if (quoted) assert.equal(unrelated, 0);
  else assert(unrelated <= 16);
  console.log({
    quoted,
    queries: accounts.length + 1,
    relevant,
    unrelated,
    characters,
    lookupMs,
    ...scores,
  });
}
assert.equal(providerCalls, 0);
lab.db.close();
