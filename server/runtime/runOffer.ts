import { createHmac, randomBytes } from "node:crypto";
import { z } from "zod";
import type { Project, Projects } from "../projects/projects.ts";
import type { Office } from "../../src/contracts.ts";
import { missed } from "../../src/projects/milestone.ts";
import { MANAGER_CONTINUATION_RUN_CAP } from "../../src/operations/ongoingRunCaps.ts";

const key = randomBytes(32);
const windowMs = 15 * 60 * 1000;
export const consent = z
  .object({
    expires: z.number().int().positive(),
    signature: z.string().length(64),
    amount: z.number().int().min(1).max(20),
  })
  .strict();
export function runOffer(
  board: Projects,
  o: Office,
  p: Project,
  now = Date.now(),
) {
  if (
    p.state !== "Needs input" ||
    p.question ||
    p.reviewPause ||
    p.handoffRequired ||
    p.afterStep ||
    p.document?.state === "Private draft" ||
    p.reads?.some((r) => !r.result)
  )
    return;
  let needed = 1,
    stage = "manager planning",
    correctionRunway = 0;
  if (p.proposal) {
    needed = 1 + p.proposal.reviewers.length;
    stage = "the proposed draft and review";
  } else {
    const task = p.tickets.at(-1);
    const draftShortfall =
      p.reason === "The remaining runs cannot cover drafting and the required reviews. Check the project allowance." &&
      task && !task.accepted && !task.output;
    if (p.used < p.limit && !draftShortfall) return;
    if (draftShortfall && p.ongoing)
      correctionRunway = MANAGER_CONTINUATION_RUN_CAP - p.used;
    if (task && !task.accepted) {
      stage = task.output ? "the remaining review" : "the draft and review";
      needed = task.output ? 0 : 1;
      let id = task.output
        ? (task.reviewers?.at(-1) ?? task.employee)
        : task.employee;
      const seen = new Set<string>();
      while (id !== p.manager) {
        if (seen.has(id)) return;
        seen.add(id);
        const person = board.c.people(o).find((x) => x.id === id);
        if (!person) return;
        id = board.supervisor(o, id);
        needed++;
      }
      needed = Math.max(1, needed);
    }
  }
  if (p.used + needed <= p.limit) return;
  const amount = p.used + Math.max(needed, correctionRunway) - p.limit;
  const expires = now + windowMs;
  // Stable across polls, different on service restart or a changed office/team.
  const scope = createHmac("sha256", key)
    .update(JSON.stringify([o, board.planRoster(o)]))
    .digest("hex");
  const signature = createHmac("sha256", key)
    .update(
      JSON.stringify([
        o,
        p.id,
        p.revision,
        p.step,
        p.actor,
        p.proposal?.digest,
        scope,
        p.used,
        p.limit,
        stage,
        amount,
        expires,
      ]),
    )
    .digest("hex");
  return {
    needed,
    scope,
    stage,
    amount,
    expires,
    signature,
    ceiling: p.limit + amount > 20,
  };
}
export function authorizeRuns(
  board: Projects,
  o: Office,
  p: Project,
  approval: z.infer<typeof consent> | undefined,
  now = Date.now(),
) {
  const offer = runOffer(
    board,
    o,
    p,
    approval ? approval.expires - windowMs : now,
  );
  if (!offer && !approval) return;
  if (!offer || offer.ceiling)
    throw Error("Check the current project allowance and the 20-run ceiling.");
  if (
    !approval ||
    approval.amount !== offer.amount ||
    approval.signature !== offer.signature ||
    approval.expires <= now ||
    approval.expires > now + windowMs
  )
    throw Error(
      "Review the latest project allowance and approve the increase first.",
    );
  if (missed(p.watch) || board.c.r.holds.state(o).held)
    throw Error("Resolve the project checkpoint or office pause first.");
  addRuns(p, offer.amount);
  board.log(
    p,
    "Owner",
    "Approved " +
      offer.amount +
      " additional project runs for " +
      offer.stage +
      " · " +
      p.limit +
      " total. Unused runs expire at the next project stop.",
    "settings",
  );
}
export function addRuns(p: Project, n: number) {
  if (!n) return;
  if (p.limit + n > 20) throw Error("Project ceiling reached.");
  p.baseLimit ??= p.limit;
  p.limit += n;
}
export function closeGrant(board: Projects, p: Project) {
  if (p.baseLimit === undefined) return;
  const unused = p.limit - Math.max(p.used, p.baseLimit);
  if (unused > 0) {
    p.limit -= unused;
    board.log(
      p,
      "System",
      "Released " + unused + " unused additional project runs.",
      "settings",
    );
  }
  delete p.baseLimit;
}
