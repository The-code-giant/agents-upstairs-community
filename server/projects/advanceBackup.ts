import { randomUUID } from "node:crypto";
import { screenNote } from "../workspace/vault.ts";
import { z } from "zod";
import { hashLocal, LocalError } from "../runtime/lmStudio.ts";
import type { Project } from "./projects.ts";
import type { Office } from "../../src/contracts.ts";
import type { OfficeService } from "../operations/officeService.ts";
import type { projectOffer } from "./portableProject.ts";

export const consent = z.strictObject({
  ticket: z.string().uuid(),
  seal: z.string().regex(/^[a-f0-9]{64}$/),
  brief: z.string().trim().min(8).max(600),
  nonSensitive: z.literal(true),
  automatic: z.literal(true),
});
export function proposalBrief(p: Project) {
  const plan = p.proposal;
  if (!plan || !p.planFirst || p.state !== "Needs input" || p.tickets.length ||
    p.document || p.attachment || p.websiteSelection || p.origin || p.reads ||
    p.recall || p.loan || p.grants || p.checklist || p.lessonIds || p.followUp ||
    p.managerPermission || p.afterStep || p.watch || p.writerChoice || p.queuedRevisions ||
    p.receipts?.some(r=>r.memory?.length) || Object.keys(p.settings ?? {}).length ||
    Object.values(p.routing ?? {}).some(s=>Object.keys(s ?? {}).length)) return;
  const brief = [plan.task, "Criteria: " + plan.criteria, p.success].filter(Boolean).join("\n");
  if (brief.length > 600 || brief.length < 8 || brief.trim() !== brief) return;
  try { screenNote(brief); } catch { return; }
  return brief;
}

export function assignment(
  d: OfficeService,
  o: Office,
  a: Record<string, unknown>,
  employee: string,
  chain: NonNullable<ReturnType<typeof projectOffer>>,
  label: string,
  expires: number,
) {
  const approval = consent.parse(a.backup);
  screenNote(approval.brief);
  if (approval.seal !== chain.seal) throw new LocalError("Review the current backup destination.");
  const delegated = a.kind === "change" && a.op === "approvePlan";
  if (!delegated) {
    if (
      a.employee !== employee ||
      approval.brief !== String(a.goal).trim() ||
      a.success ||
      a.inline ||
      a.document ||
      a.attachment ||
      a.recall ||
      a.skills ||
      a.loan ||
      a.reads ||
      a.managerPermission ||
      a.watch ||
      a.lessonId ||
      a.planFirst ||
      a.followUp ||
      a.checklist ||
      a.origin ||
      Object.keys(a.settings ?? {}).length ||
      Object.values(a.routing ?? {}).some((s) => Object.keys(s ?? {}).length) ||
      typeof a.limit !== "number" ||
      !Number.isSafeInteger(a.limit) ||
      a.limit < 2 + chain.ids.length
    )
      throw new LocalError(
        "Use one short assignment, employee defaults and enough runs for two attempts and the review team.",
      );
  }
  const r = d.c.r;
  return r.transaction(() => {
    if (delegated) {
      const proposal = d.list(o).find(x=>x.id===a.id);
      if (!proposal || proposal.proposal?.employee !== employee ||
          proposalBrief(proposal) !== approval.brief || a.increase !== undefined ||
          proposal.limit - proposal.used < 2 + chain.ids.length || r.attemptsLeft(o) < 2 ||
          r.holds.recovery.blocked(o,"project",proposal.id) ||
          JSON.stringify(proposal.proposal.reviewers) !== JSON.stringify(chain.ids))
        throw new LocalError("Review the assignment, available runs and review team again.");
      const {backup: _consent, ...decision} = a;
      d.change(o,decision);
    } else {
      if (typeof a.id !== "string" ||
          r.db.prepare("SELECT 1 FROM projects WHERE office=? AND id=?").get(o, a.id))
        throw new LocalError("This project already exists. Open it in Work.");
      d.start(o, a);
    }
    const p = d.list(o).find((x) => x.id === a.id)!;
    if (
      (!delegated && p.limit !== a.limit) ||
      !Number.isSafeInteger(p.limit) ||
      p.limit - p.used < 2 + chain.ids.length ||
      p.state !== "Assigned" ||
      p.actor !== employee ||
      p.tickets.length !== 1 ||
      JSON.stringify(p.tickets[0].reviewRoute) !== JSON.stringify(chain.ids)
    )
      throw new LocalError(
        "The reviewer list changed. Check the backup again.",
      );
    d.log(
      p,
      "Owner",
      "Approved one " +
        label +
        " backup for the first draft after confirmed Codex quota. Expires " +
        new Date(expires).toISOString() +
        " or at host restart. Review pauses after a transfer.",
      "settings",
    );
    p.backupApproval = { id: randomUUID(), step: p.step, expires };
    d.save(o, p, true);
    return p;
  });
}
export function fingerprint(o: Office, p: Project) {
  return hashLocal([o, p]);
}
