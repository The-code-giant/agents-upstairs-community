import assert from "node:assert/strict";
import test from "node:test";
import { draftBody } from "../../../src/projects/draftBody";

test("only decode a complete draft delivery, once", () => {
  const text = '# Delivery\n\n## Timing\n1. Ask "when".\n2. Keep \\n as a literal.';
  assert.equal(draftBody(JSON.stringify({ returnedDraft: text, action: "deliver" })), text);
  const mixed = JSON.stringify({ action: "deliver", returnedDraft: text }, null, 2)
    .replace("\\n2.", "\r\n\t2.");
  assert.equal(draftBody(mixed), text.replace("\n2.", "\r\n\t2."));
});

test("unrelated, ambiguous or incomplete drafts stay intact", () => {
  const delivery = '{"action":"deliver","returnedDraft":"# Sample"}';
  for (const raw of [
    "## Heading\n\nA normal draft",
    "Example\n" + delivery,
    delivery + "\nAdditional evidence",
    delivery.slice(0, -1),
    delivery.replace("deliver", "ask"),
    delivery.replace('"# Sample"', '""'),
    delivery.replace('"# Sample"', '["first", "second"]'),
    delivery.replace("# Sample", "bad\\qescape"),
    delivery.replace("}", ',"evidence":"not optional"}'),
    delivery.replace("}", ',"returnedDraft":"another"}'),
    delivery.replace("}", ',"action":"deliver"}'),
    "   ",
  ]) assert.equal(draftBody(raw), raw);
});
