// Provider-neutral continuation policy. No clients or credentials here.
export type Checkpoint = {
  approved: string[];
  tried: string[];
  portable: boolean;
  effect: "none" | "uncertain" | "confirmed";
};
export function continuation(
  c: Checkpoint,
  failure: "auth" | "quota" | "denied" | "unknown",
) {
  if (c.effect === "confirmed") return { state: "complete" } as const;
  if (c.effect === "uncertain")
    return { state: "needs_reconciliation" } as const;
  if (!c.portable || (failure !== "auth" && failure !== "quota"))
    return { state: "blocked" } as const;
  const next = c.approved.find((id) => !c.tried.includes(id));
  return next
    ? ({ state: "resume", next } as const)
    : ({ state: "paused" } as const);
}
