import type { Office } from "../../src/contracts.ts";
import type { OfficeService } from "../operations/officeService.ts";
import type { Project } from "./projects.ts";
import type { Job } from "../runtime/runner.ts";
import { projectOffer } from "./portableProject.ts";
import { hashLocal, LocalError } from "../runtime/lmStudio.ts";
import { perAttempt } from "../runtime/officeUsage.ts";

type Chain = NonNullable<ReturnType<typeof projectOffer>>;
export type Recovery = {
  id: string;
  seal: string;
  brief: string;
  title: string;
  left: number;
};
const changed =
  "This assignment changed. Check Work and the local model again.";
export function eligible(
  d: OfficeService,
  o: Office,
  p: Project,
  employee: string,
  chain: Chain,
) {
  const t = p.tickets.at(-1),
    r = d.c.r;
  if (
    p.state !== "Assigned" ||
    p.actor !== employee ||
    t?.employee !== employee ||
    t.output ||
    t.original ||
    t.feedback ||
    t.automaticCorrection ||
    t.accepted ||
    p.document ||
    p.reads ||
    p.attachment ||
    p.loan ||
    p.grants ||
    p.recall ||
    p.lessonIds ||
    p.managerPermission ||
    p.afterStep ||
    p.staleSkills ||
    p.handoffRequired ||
    p.watch ||
    Object.keys(p.settings ?? {}).length ||
    Object.keys(p.routing?.Assigned ?? {}).length ||
    p.queuedRevisions ||
    p.websiteSelection ||
    p.used + 2 + chain.ids.length > p.limit ||
    JSON.stringify(t.reviewRoute) !== JSON.stringify(chain.ids) ||
    r.holds.recovery.blocked(o, "project", p.id) ||
    d.waitingFor(o, p)
  )
    return;
  const brief =
    !p.planFirst && t.task === p.goal && !p.success
      ? t.task
      : [t.task, "Criteria: " + t.criteria, p.success]
          .filter(Boolean)
          .join("\n");
  if (brief.length < 8 || brief.length > 600 || brief.trim() !== brief) return;
  const event = "talk-" + p.step;
  const row = r.db
    .prepare(
      "SELECT body FROM work WHERE office=? AND event=? AND NOT EXISTS(SELECT 1 FROM conflicts WHERE office=? AND event=?)",
    )
    .get(o, event, o, event);
  if (!row) return;
  const job: Job = JSON.parse(String(row.body));
  const a = job.attempts[0];
  if (
    job.office !== o ||
    job.employee !== employee ||
    job.event !== event ||
    job.state !== "Waiting for quota" ||
    !job.supervised ||
    !r.workers.matchesCheckpoint(job) ||
    r.workers.canceled(job) ||
    r.staleConnection(job) ||
    job.attempts.length !== 1 ||
    a.engine !== "codex" ||
    a.status !== "quota" ||
    job.output ||
    job.answer ||
    (a.tokens !== undefined &&
      (!Number.isSafeInteger(a.tokens) ||
        a.tokens < 0 ||
        a.tokens > perAttempt)) ||
    !job.settings ||
    job.alternate ||
    job.draftGrant ||
    job.memory ||
    job.sources?.length ||
    p.receipts?.some((x) => x.event === event)
  )
    return;
  r.settings.requireMatch(
    o,
    employee,
    job.settings,
    job.chain,
    job.routeRevision ?? 0,
  );
  return {
    id: p.id,
    seal: hashLocal(["quota-v1", chain.seal, p, job, brief]),
    brief,
    title: p.goal,
    left: p.limit - p.used - 2,
  };
}
export function recoveries(
  d: OfficeService,
  o: Office,
  employee: string,
  chain: Chain,
): Recovery[] {
  return d.list(o).flatMap((p) => {
    try {
      const value = eligible(d, o, p, employee, chain);
      return value ? [value] : [];
    } catch {
      return [];
    }
  });
}
export function reserveRecovery(
  d: OfficeService,
  o: Office,
  job: Job,
  choice: Recovery,
  chain: Chain,
) {
  const r = d.c.r,
    p = d.list(o).find((x) => x.id === choice.id);
  if (!p || eligible(d, o, p, job.employee, chain)?.seal !== choice.seal)
    throw new LocalError(changed);
  const prior = "talk-" + p.step;
  // Pause charges the old attempt and rotates the step before any local dispatch.
  d.change(o, { id: p.id, revision: p.revision, op: "pause" });
  const paused = d.list(o).find((x) => x.id === p.id)!;
  if (
    paused.ownerPause !== "Assigned" ||
    paused.used !== p.used + 1 ||
    paused.receipts?.at(-1)?.event !== prior
  )
    throw new LocalError(changed);
  const updated = r.db
    .prepare(
      "UPDATE work SET body=json_set(body,'$.state','Transferred to local draft') WHERE office=? AND event=? AND json_extract(body,'$.state')='Waiting for quota'",
    )
    .run(o, prior);
  if (!updated.changes) throw new LocalError(changed);
  paused.used++;
  paused.receipts!.push({
    event: job.event,
    stage: "Assigned",
    actor: p.actor,
    at: job.created,
    result: "Local attempt reserved",
  });
  paused.reason =
    "Local backup requested. Check Runner before resuming. If interrupted, the attempt still counts and no draft will be sent for review.";
  d.log(paused, "Owner", paused.reason, "settings");
  d.save(o, paused);
  const fingerprint = hashLocal(paused);
  const current = () => {
    const row = r.db
      .prepare("SELECT body FROM projects WHERE office=? AND id=?")
      .get(o, p.id);
    return (
      !!row &&
      hashLocal(JSON.parse(String(row.body))) === fingerprint &&
      !r.holds.recovery.blocked(o, "project", p.id)
    );
  };
  return {
    current,
    finish(output: string | undefined, tokens: number | undefined) {
      if (!current()) return false;
      const receipt = paused.receipts!.at(-1)!;
      receipt.tokens = tokens;
      if (!output) {
        receipt.result = "Local backup stopped";
        paused.reason =
          "No local draft was saved. Check Runner before resuming with Codex. The backup attempt counted.";
      } else {
        paused.state = "Assigned";
        delete paused.reason;
        d.decide(o, paused, output);
        if (
          String(paused.state) !== "Review" ||
          paused.tickets.at(-1)?.output !== output
        )
          throw new LocalError(changed);
        paused.log.at(-1)!.event = job.event;
        receipt.result = "Local draft saved after Codex quota";
        paused.state = "Needs input";
        paused.ownerPause = "Review";
        paused.reason =
          "Backup draft saved. Resume to share it with " +
          chain.reviewers.join(" → ") +
          " using Codex. No review has started.";
      }
      d.log(paused, "System", paused.reason, "blocked");
      d.save(o, paused);
      return true;
    },
  };
}
