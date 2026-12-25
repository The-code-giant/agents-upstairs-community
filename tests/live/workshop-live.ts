import assert from "node:assert/strict";
import { Lab } from "../../server/lab";
import { Runner } from "../../server/runtime/runner";
import { Registry } from "../../server/extensions/extensions";
import { SkillWorkshop } from "../../server/extensions/skillWorkshop";
if (!process.argv.includes("--use-subscription"))
  throw Error("Explicit subscription approval required.");
const lab = new Lab(":memory:");
try {
  const r = new Runner(lab, undefined, 2, 64000);
  const w = new SkillWorkshop(r),
    employee = "studio-researcher";
  const draft = await w.act("studio", {
    op: "save",
    employee,
    fields: {
      title: "Invoice review",
      purpose:
        "For an invoice without a due date start the review with Date needed and ask for the date. Never invent one.",
      steps: "",
      sample: "Invoice 22. Amount 210 CAD. No payment deadline was specified.",
      required: "Date needed",
      forbidden: "tomorrow",
    },
  });
  const authored = await w.act("studio", {
    op: "suggest",
    employee,
    id: draft.id,
    revision: draft.revision,
    confirm: true,
  });
  assert(
    authored.author?.engine === "codex" && authored.fields.steps.length > 20,
  );
  console.log(
    "Author",
    authored.author.tokens,
    "tokens",
    authored.fields.steps.length,
    "characters",
  );
  const result = await w.act("studio", {
    op: "test",
    employee,
    id: draft.id,
    revision: authored.revision,
    confirm: true,
  });
  console.log(
    "Test",
    result.proof?.tokens,
    "tokens",
    result.proof?.present,
    result.proof?.excluded,
  );
  assert(result.proof?.passed && result.proof.engine === "codex");
  assert.equal(new Registry(lab.db, r.team).list("studio").installed.length, 0);
  console.log("No activation");
} finally {
  lab.db.close();
}
