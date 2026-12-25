export type Milestone = {
  id: string;
  target: "draft" | "ready";
  deadline: number;
  lead: string;
  raised?: number;
  delivered?: number;
  released?: number;
};
export function missed(w: Milestone | undefined, now = Date.now()) {
  return (
    !!w &&
    !w.released &&
    (!!w.raised ||
      (now >= w.deadline && (!w.delivered || w.delivered > w.deadline)))
  );
}
export function milestoneLabel(target: Milestone["target"]) {
  return target === "draft" ? "First shared draft" : "Ready for your review";
}
