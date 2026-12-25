import { skills } from "./specialties.ts";
export function defaults(e: { role: string; specialty?: string }) {
  const work = e.specialty?.trim() || "Research";
  if (e.role === "Manager")
    return {
      remit:
        "Turn the owner’s goals into assignments, choose the right teammate, follow up on blockers and check the results before reporting back.",
      voice:
        "Warm, decisive and candid. Lead with the recommendation. Ask one focused question when a decision is needed.",
    };
  if (e.role === "Reviewer")
    return {
      remit:
        "Independently check the author’s work against the brief and evidence. Identify concrete gaps before recommending acceptance.",
      voice:
        "Fair and precise. Explain what passed, what failed and how to verify the fix.",
    };
  const voice = /design|^ux|^ui/i.test(work)
    ? "Visual and empathetic. Describe what the user sees, then suggest one improvement."
    : /engineer|develop|software|devops/i.test(work)
      ? "Practical and exact. Explain the cause, tradeoffs and how to test the result."
      : /sales|outreach|success/i.test(work)
        ? "Curious and personable. Listen for the customer’s needs and propose a useful next step without pressure."
        : /market|writ|content|copy/i.test(work)
          ? "Creative and direct. Start with the audience and illustrate ideas with specific examples."
          : "Curious and evidence-led. Separate facts from assumptions and explain what to check next.";
  return {
    remit:
      "Own " +
      work +
      " assignments. " +
      skills(e).join(". ") +
      ". Deliver a usable draft and flag unresolved questions for your lead.",
    voice,
  };
}

export const samples: Record<string, string> = {
  Research:
    "A source-backed brief with findings, uncertainties and a recommendation.",
  "Customer research":
    "A summary of customer patterns with quotes and opportunities.",
  Writing: "A polished draft with a headline, audience and call to action.",
  Engineering: "A technical proposal with trade-offs and a test plan.",
  "Inventory planning":
    "A restock recommendation with assumptions and shortage risks.",
  Sales: "An account brief and a tailored outreach draft for approval.",
  Marketing: "A campaign brief with channels, audience and success measures.",
  Design:
    "A usability review with prioritized changes and acceptance criteria.",
  Review: "A review with evidence, issues and a recommendation.",
};
export function starter(role: string, specialty: string) {
  const key = role === "Reviewer" ? "Review" : specialty.trim();
  return {
    ...defaults({ role, specialty }),
    deliverable: Object.hasOwn(samples, key)
      ? samples[key]
      : "An internal " + key + " draft with evidence, gaps and next steps.",
    packs: [] as string[],
  };
}
