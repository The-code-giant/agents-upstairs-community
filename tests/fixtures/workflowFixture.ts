import { Host } from "../../server/operations/workflows.ts";
import { Lab } from "../../server/lab.ts";
import { Runner } from "../../server/runtime/runner.ts";
export async function sampleWorkflow(lab: Lab) {
  const h = new Host(
    new Runner(lab, async () => ({
      status: "ok",
      tokens: 1,
      text: JSON.stringify({
        deliverable: "Evidence reviewed. Risks are unverified.",
        lesson: "Check stock",
        nextStep: "Review stock",
        uncertainty: "Unknown",
      }),
    })),
    () => false,
  );
  const m = h.manager.plan("studio", "manager", "Review inventory and stock");
  h.manager.enqueue(m);
  await h.resume();
  return { h, m };
}
