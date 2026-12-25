import type { Office } from "../../src/contracts.ts";
import type { OfficeService } from "../operations/officeService.ts";
import type { Job } from "../runtime/runner.ts";
import { hashLocal } from "../runtime/lmStudio.ts";

export function projectOffer(
  desk: OfficeService | undefined,
  o: Office,
  employee: string,
  seal: string,
) {
  if (!desk) return;
  try {
    const manager = desk.c.people(o).find((e) => e.role === "Manager")!;
    const ids = desk.reviewRoute(o, employee, manager.id);
    if (
      !ids.length ||
      ids.length > 18 ||
      new Set([employee, ...ids]).size !== ids.length + 1
    )
      return;
    const r = desk.c.r;
    const route = ids.map((id) => {
      r.holds.requireAvailable(o, id);
      return [
        id,
        desk.person(o, id).name,
        r.holds.employee(o, id),
        r.settings.policy(o, id),
        r.settings.get(o, id),
      ] as const;
    });
    return {
      seal: hashLocal(["tracked-v1", o, seal, route]),
      ids,
      reviewers: route.map((x) => x[1]),
    };
  } catch {
    return;
  }
}

// Inside the receipt transaction. A failed attachment must never lose the
// provider charges or leave a second runnable job behind.
export function attachDraft(
  desk: OfficeService,
  o: Office,
  job: Job,
  tokens: number | undefined,
  tracking: NonNullable<ReturnType<typeof projectOffer>>,
) {
  const {ids, reviewers} = tracking;
  const db = desk.c.r.db;
  db.exec("SAVEPOINT attach_note");
  try {
    const used = job.attempts.length;
    const employee = job.employee;
    if (
      !employee ||
      !job.output ||
      ![1, 2].includes(used) ||
      db
        .prepare("SELECT 1 FROM projects WHERE office=? AND id=?")
        .get(o, job.id)
    )
      throw Error("Invalid draft");
    desk.start(o, {
      id: job.id,
      employee,
      goal: job.goal,
      due: "",
      limit: used + reviewers.length,
      recall: false,
    });
    const p = desk.list(o).find((x) => x.id === job.id)!;
    if (
      p.state !== "Assigned" ||
      p.actor !== employee ||
      JSON.stringify(p.tickets[0].reviewRoute) !== JSON.stringify(ids)
    )
      throw Error("Assignment changed");
    p.used = used;
    const result =
      used === 2
        ? "Draft saved locally after Codex reached its limit"
        : "Draft saved from Codex";
    p.receipts = [
      {
        stage: "Assigned",
        actor: employee,
        at: Date.now(),
        tokens,
        result,
        event: job.event,
        settings: used === 1 ? job.settings : undefined,
      },
    ];
    desk.decide(o, p, job.output);
    if (String(p.state) !== "Review" || p.tickets[0].output !== job.output)
      throw Error("Invalid response");
    p.log.at(-1)!.event = job.event;
    p.ownerPause = "Review";
    p.state = "Needs input";
    p.reason =
      result +
      ". Resume to share the brief and draft with " +
      reviewers.join(" → ") +
      " for review using Codex. No review has started.";
    desk.log(p, "Owner", p.reason, "blocked");
    desk.save(o, p);
    db.exec("RELEASE attach_note");
    return true;
  } catch {
    db.exec("ROLLBACK TO attach_note; RELEASE attach_note");
    return false;
  }
}
