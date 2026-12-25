import { Lab } from "../lab.ts";
import { Runner } from "../runtime/runner.ts";
import { Vault } from "../workspace/vault.ts";
import { Director } from "../operations/director.ts";
export async function walkthrough() {
  const lab = new Lab(":memory:");
  try {
    let n = 0;
    const r = new Runner(lab, async (_, text) => {
      const input = JSON.parse(text.split("\n")[1]);
      if (
        !input.references.some((x: { text: string }) =>
          x.text.includes("buffer of 5"),
        )
      )
        throw Error("Missing policy");
      if (n === 1 && !input.prior[0].includes("24 units"))
        throw Error("Missing handoff");
      const deliverable =
        n++ === 0
          ? "Evidence · 8 units a day for 3 days means 24 units of demand. Risks · supplier delays."
          : "Evidence · 24 units plus a buffer of 5 minus 17 on hand leaves 12 units to request. Risks · check pending deliveries first.";
      return {
        status: "ok",
        tokens: 0,
        text: JSON.stringify({
          deliverable,
          uncertainty: "Delivery timing unconfirmed",
          lesson: "Include the safety buffer in stock calculations.",
          nextStep:
            n === 1
              ? "Calculate the shortage after the safety buffer."
              : "Confirm incoming units with purchasing.",
        }),
      };
    });
    const o = "studio";
    const vault = new Vault(lab);
    vault.handle(o, {
      kind: "save",
      draft: { source: "Stock policy", text: "Keep a buffer of 5 units." },
    });
    r.team.apply(o, { kind: "policy", allowHiring: true });
    r.team.apply(o, {
      kind: "hire",
      role: "Researcher",
      name: "Restock specialist",
    });
    const d = new Director(r);
    const m = d.plan(
      o,
      "manager",
      "Inventory review. We have 17 units in stock and sell 8 per day. Delivery takes 3 days. What should we reorder?",
      true,
    );
    d.enqueue(m);
    await d.drain(o);
    const result = d.list(o).missions[0];
    if (result.state !== "Ready for owner" || n !== 2)
      throw Error("Incomplete walkthrough");
    return {
      objective: m.objective,
      policy: m.refs[0].text,
      steps: result.artifacts.map((a, i) => ({
        employee: i === 0 ? "Inventory analyst" : "Restock specialist",
        title: m.grant.spec.steps[i].title,
        output: a.answer.deliverable,
        next: a.answer.nextStep,
      })),
    };
  } finally {
    lab.db.close();
  }
}
