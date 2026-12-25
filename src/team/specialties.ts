export const maxTeam = 50;
export const presets = {
  Research: ["Verify sources", "Compare evidence", "Flag gaps"],
  "Customer research": [
    "Group customer feedback",
    "Identify pain points",
    "Rank opportunities",
  ],
  Writing: ["Outline copy", "Match tone", "Edit for clarity"],
  Engineering: ["Trace defects", "Assess architecture", "Design tests"],
  "Inventory planning": [
    "Estimate demand",
    "Flag shortages",
    "Plan replenishment",
  ],
  Sales: ["Qualify leads", "Identify objections", "Draft follow-ups"],
  Marketing: ["Segment audiences", "Plan campaigns", "Define success metrics"],
  Design: ["Map user flows", "Review accessibility", "Check visual hierarchy"],
  Review: ["Check claims", "Find contradictions", "Identify risks"],
  Management: ["Break down goals", "Delegate work", "Review handoffs"],
};
export const ceoSkills = [
  "CEO operations: translate owner goals into measurable business outcomes, market & competitor analysis, commercial opportunities, accountable departments and priorities",
  "Organization & staffing: determine needed departments, hire department managers and specialists, match skills to workload, establish clear reporting lines and fill capability gaps",
  "Execution discipline: distinguish plans and internal drafts from real implementation and verified outcomes; after planning, commission concrete build, content, growth and QA execution rather than stopping at a Markdown plan",
  "Production quality standard: require complete user journeys, branding/UX, onboarding, persistence, error/loading/empty states, accessibility, testing and release readiness appropriate to the product",
  "Autonomous operations: resolve internal blockers, coordinate cross-department consultations, decompose oversized tasks, reassign ineffective work and review dependencies without routine owner intervention",
  "Authority boundaries: verify customer demand, capacity, economics and risks against evidence; escalate to the owner only for genuine external sends, spending, contracts, credentials, production releases or irreversible strategic decisions",
] as const;
export const departmentLeadSkills = [
  "Department leadership: decompose department objectives into concrete specialist deliverables with observable acceptance criteria",
  "Review convergence: consolidate all material defects in one pass, distinguish blocking gaps from minor polish and avoid endless revision loops",
  "Cross-team coordination: request internal assessments from relevant specialists when evidence is missing and escalate unresolved blockers to the CEO",
] as const;
export function skills(p?: { role: string; specialty?: string }) {
  if (p?.role === "Manager") return presets.Management;
  if (p?.role === "Reviewer") return presets.Review;
  const specialty = p?.specialty?.trim();
  if (!specialty) return presets.Research;
  if (Object.hasOwn(presets, specialty))
    return presets[specialty as keyof typeof presets];
  return [
    "Scope " + specialty + " tasks",
    "Check " + specialty + " details",
    "Draft " + specialty + " summaries",
  ];
}
export function teamProblem(
  manager: string,
  staff: { name: string; specialty: string }[],
) {
  const names = new Map([[manager.trim().toLowerCase(), "the manager"]]);
  for (const [i, p] of staff.entries()) {
    const name = p.name.trim().toLowerCase(),
      label = "Employee " + (i + 1);
    if (!validField(p.name))
      return label + " needs a name with 2–42 visible characters.";
    if (names.has(name))
      return (
        label +
        " has the same name as " +
        names.get(name) +
        ". Choose another name."
      );
    if (!validField(p.specialty))
      return label + " needs a specialty with 2–42 visible characters.";
    names.set(name, label);
  }
}
export function validField(value: string) {
  return /^[^\p{C}]{2,42}$/u.test(value.trim()) && value.trim().length <= 42;
}

export function bareGreeting(text: string) {
  return /^(?:hi|hello|hey|good morning|good afternoon|good evening)[!. ]*$/i.test(
    text.trim(),
  );
}

// A narrow roster question is different from a request to perform the work.
export function rosterLookup(text: string) {
  const q = text
    .trim()
    .toLowerCase()
    .replace(/[?.!]+$/, "");
  if (
    /^(?:who(?:'s| is) (?:on|in) (?:my|our|the) team|list (?:my|our|the) team)$/.test(
      q,
    )
  )
    return "team";
  if (/^(?:who (?:has (?:the )?(?:capacity|lightest workload|fewest tasks)|is (?:free|available)|can take (?:on )?(?:more work|another task))|who['’]s (?:free|available)|(?:show me )?(?:the )?team workload)(?: right now| today)?$/.test(q))
    return "capacity";
  if (
    q.length > 220 ||
    /\b(and|then|also|assign|start|delegate|send|hire|schedule|please do)\b|[;\n,!?]/.test(
      q,
    )
  )
    return;
  const match =
    /^(?:please )?(?:(?:find|recommend|suggest)(?: me)? (?:the |a )?(?:best |right )?(?:person|teammate|employee) (?:to|for)|who (?:can|should|is best (?:to|for))) (research|write|design|review|code|market)(?:\s+.+)?$/.exec(
      q,
    );
  if (match)
    return new Map([
      ["research", "Research"],
      ["write", "Writing"],
      ["design", "Design"],
      ["review", "Review"],
      ["code", "Engineering"],
      ["market", "Marketing"],
    ]).get(match[1]);
}

// Assignment requires an outcome, even when a staffing question is outside the local picker.
export function needsOutcome(text: string) {
  return (
    !text.trim() ||
    bareGreeting(text) ||
    !!rosterLookup(text) ||
    /^(?:please\s+)?(?:who\s+(?:should|could|can|would|is best)|which (?:person|employee|teammate)|(?:find|suggest|recommend) (?:me )?(?:the |a )?(?:best |right )?(?:person|employee|teammate))\b/i.test(
      text.trim(),
    )
  );
}

export function weeklyReview(text: string) {
  return /^(?:(?:can (?:we|you)|please|i (?:want|need)) )?(?:(?:set up|prepare|create|show me|run|try|propose|add) )?(?:a |the )?weekly (?:sales|pipeline) (?:report|review)[?.!]?$/i.test(text.trim());
}

export function inquiryDuty(text:string) {
  return /^(?:(?:please|can (?:we|you)) )?(?:review|check|monitor) (?:all )?new (?:sales )?(?:inquiries|enquiries|replies) during (?:office|working|business) hours[,]? and (?:(?:give|send) me |(?:prepare|deliver|create|provide) )?(?:a |the )?(?:weekly )?friday (?:digest|summary|report)[?.!]?$/i.test(text.trim().replace(/\s+/g," "));
}
