import test from "node:test";
import assert from "node:assert/strict";
import { Vault } from "../../../server/workspace/vault.ts";
import { Lab } from "../../../server/lab.ts";
import { CodeGraph } from "../../../server/knowledge/codeGraph.ts";
const check = () => {};
const action = { kind: "codeGraph", confirm: true };
const fake = { nodes: [{ name: "f", line: 1 }], edges: [] };
function setup() {
  const lab = new Lab(":memory:");
  const vault = new Vault(lab);
  vault.handle("studio", {
    kind: "save",
    draft: { source: "example.py", text: "def f(): pass" },
  });
  const id = vault.read("studio")[0].id;
  return { vault, lab, id };
}
test("call map is off by default and rejects non-current, unshared and multi-source requests", async () => {
  const { vault, id, lab } = setup();
  try {
    for (const [a, b] of [
      [false, false],
      [true, false],
      [false, true],
    ]) {
      const off = new CodeGraph(vault, a, b, "");
      await assert.rejects(off.inspect("studio", { ...action, id }, check));
    }
    let count = 0;
    const graph = new CodeGraph(
      vault,
      false,
      false,
      "/fixture",
      async (_, s) => {
        count++;
        assert.equal(s, "def f(): pass");
        return fake;
      },
    );
    vault.handle("studio", {
      kind: "save",
      draft: { source: "example.md", text: "def f(): pass" },
    });
    const md = vault.read("studio").find((n) => n.source.endsWith(".md"))!;
    for (const extra of [
      { id, confirm: false },
      { id: md.id },
      { id: [id] },
      { id, source: "x" },
      { id, sample: true },
      { sample: true },
      { id: "f".repeat(64) },
    ])
      await assert.rejects(
        graph.inspect("studio", { ...action, ...extra }, check),
      );
    await assert.rejects(graph.inspect("cloud", { ...action, id }, check));
    assert.equal(count, 0);
    assert.deepEqual(
      (await graph.inspect("studio", { ...action, id }, check)).nodes,
      fake.nodes,
    );
    const sample = new CodeGraph(
      vault,
      true,
      true,
      "/fixture",
      async () => fake,
    );
    await assert.rejects(sample.inspect("studio", { ...action, id }, check));
    await assert.rejects(
      new CodeGraph(vault, false, false, "/missing-python").inspect(
        "studio",
        { ...action, id },
        check,
      ),
    );
  } finally {
    lab.db.close();
  }
});
test("call map rejects stale, interrupted, malformed and concurrent extra work", async () => {
  const { vault, id, lab } = setup();
  try {
    const request = { ...action, id };
    const invalid = new CodeGraph(
      vault,
      false,
      false,
      "/fixture",
      async () => ({
        ...fake,
        edges: [{ caller: "f", callee: "other", line: 1 }],
      }),
    );
    await assert.rejects(invalid.inspect("studio", request, check));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const graph = new CodeGraph(vault, false, false, "/fixture", async () => {
      await gate;
      return fake;
    });
    let paused = false;
    const first = graph.inspect("studio", request, () => {
      if (paused) throw Error("paused");
    });
    const second = graph.inspect("studio", request, check);
    await assert.rejects(graph.inspect("studio", request, check));
    paused = true;
    vault.handle("studio", { kind: "forget", id });
    release();
    await assert.rejects(first, /paused/);
    await assert.rejects(second);
  } finally {
    lab.db.close();
  }
});
