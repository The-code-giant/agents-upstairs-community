import { readAllowance } from "../../src/research/readAllowance.ts";
import { randomUUID, createHash } from "node:crypto";
import { z } from "zod";
import type { Office } from "../../src/contracts.ts";
import type { Runner, Job } from "../runtime/runner.ts";
import type { Project, Projects } from "../projects/projects.ts";
import { validate } from "../runtime/runSettings.ts";
import { screenNote } from "../workspace/vault.ts";
export const requests = z
  .array(
    z
      .object({
        employee: z.string().min(1),
        question: z.string().trim().min(3).max(500),
      })
      .strict(),
  )
  .min(2).max(3);
export type ReadTask = z.infer<typeof requests>[number] & {
  step: string;
  pin: string;
  processor?: string;
  requestedBy?: string;
  result?: string;
  digest?: string;
  retries?: number;
};
const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const pin = (
  o: Office,
  p: Project,
  t: Pick<ReadTask, "employee" | "question" | "requestedBy">,
  count = p.reads?.length,
) => {
  // Keep existing two-reader receipts valid. A third report cannot be silently dropped.
  const fields = [o, p.id, p.goal, p.attachment, t.employee, t.question];
  if (t.requestedBy)
    return hash([
      ...fields,
      "team-input",
      1,
      t.requestedBy,
      p.tickets[0]?.id,
      p.manager,
    ]);
  return hash(count === 1 ? [...fields, "peer"] : count === 3 ? [...fields, count] : fields);
};
export function createReads(
  r: Runner,
  o: Office,
  p: Project,
  writer: string,
  items: z.infer<typeof requests>,
) {
  if (!p.attachment?.trim() || p.limit < 4)
    throw Error("Add a shared reference and allow at least four runs.");
  screenNote(p.attachment);
  screenNote(p.goal);
  const ids = [writer, ...items.map((x) => x.employee)];
  for (const id of ids) r.holds.requireAvailable(o, id);
  if (new Set(ids).size !== items.length + 1 || ids.some((id) => !r.team.authorized(o, id)))
    throw Error("Choose different readers and a separate writer.");
  if (
    new Set(items.map((x) => x.question.toLowerCase().replace(/\s+/g, " ")))
      .size !== items.length
  )
    throw Error("Give each reader a different question.");
  p.reads = items.map((t) => {
    screenNote(t.question);
    return newRead(o, p, t, items.length);
  });
}
export function newRead(
  o: Office,
  p: Project,
  t: Pick<ReadTask, "employee" | "question" | "requestedBy">,
  count = p.reads?.length,
): ReadTask {
  return {
    employee: t.employee,
    question: t.question,
    ...(t.requestedBy?{requestedBy:t.requestedBy}:{}),
    step: randomUUID(),
    pin: pin(o, p, t, count),
  };
}
export const reading = (p: Project) => !!p.reads?.some((t) => !t.result);
export function intact(o: Office, p: Project) {
  return (
    !p.reads ||
    ((p.reads.length === 1 || p.reads.length === 2 || p.reads.length === 3) &&
      (p.reads.every((t) => !!t.requestedBy) ||
        new Set(p.reads.map((t) => t.employee)).size === p.reads.length) &&
      new Set(p.reads.map((t) => t.step)).size === p.reads.length &&
      p.reads.every(
        (t) =>
          t.pin === pin(o, p, t) &&
          (!t.result || t.digest === hash([t.pin, t.step, t.result])),
      ))
  );
}
function job(r: Runner, o: Office, t: ReadTask): Job | undefined {
  const row = r.db
    .prepare("SELECT body FROM work WHERE office=? AND event=?")
    .get(o, "talk-" + t.step);
  if (row) return JSON.parse(String(row.body));
}
export function readStatus(r: Runner, o: Office, p: Project) {
  const valid = intact(o,p);
  return p.reads?.map((t) => {
    const j = t.result ? undefined : job(r, o, t);
    const captured =
      j?.state === "Answered" &&
      j.employee === t.employee &&
      valid &&
      j.output?.trim();
    return {
      state: !valid ? "Evidence changed" :
        t.result || captured
          ? "Collected"
          : (j?.state ??
            (p.state === "Canceled"
              ? "Canceled"
              : p.state === "Needs input"
                ? "Paused"
                : "Waiting")),
      output: valid ? t.result || captured || undefined : undefined,
      attempts: j?.attempts.length || 0,
      tokens:
        j?.attempts.length && j.attempts.every((a) => a.tokens !== undefined)
          ? j.attempts.reduce((sum, a) => sum + a.tokens!, 0)
          : p.receipts?.find((x) => x.event === "talk-" + t.step)?.tokens,
    };
  });
}
export function settleReads(
  board: Projects,
  o: Office,
  p: Project,
  interrupt = false,
) {
  const r = board.c.r;
  let failed = false;
  for (const t of p.reads ?? []) {
    if (t.result) continue;
    const j = job(r, o, t);
    if (!j) continue;
    const pending = ["Running", "Waiting for quota", "Budget paused"].includes(
      j.state,
    );
    if (pending && !interrupt) continue;
    const ok =
      j.state === "Answered" &&
      j.employee === t.employee &&
      intact(o, p) &&
      !!j.output?.trim();
    if (j.attempts.length && !p.receipts?.some((x) => x.event === j.event)) {
      p.used += j.attempts.length;
      (p.receipts ??= []).push({
        actor: t.employee,
        stage: "Research",
        event: j.event,
        at: Date.now(),
        result: ok
          ? "Observation collected"
          : pending
            ? "Interrupted"
            : j.state === "Answered"
              ? "Discarded"
              : j.state,
        settings: j.settings,
        tokens: j.attempts.every((a) => a.tokens !== undefined)
          ? j.attempts.reduce((sum, a) => sum + a.tokens!, 0)
          : undefined,
        usage: j.attempts.length === 1 ? j.attempts[0].usage : undefined,
      });
    }
    if (ok) {
      t.result = j.output!.trim();
      t.digest = hash([t.pin, t.step, t.result]);
      board.log(p, t.employee, t.question, "research", t.digest);
      p.log.at(-1)!.event = j.event;
    } else {
      const lastFailure = String(j.attempts.at(-1)?.failure ?? "");
      const retryable =
        !interrupt &&
        (j.state === "Stopped · timeout" ||
          (j.state === "Stopped · error" &&
            (lastFailure === "provider-transient" ||
              lastFailure === "malformed-output" ||
              lastFailure === "output-too-long")));
      const pendingCount = (p.reads ?? []).filter((x) => !x.result).length;
      const managedUnenforced = !!(
        p.ongoing?.managerRuns && !r.capacity(o).enforced
      );
      const hasBudget =
        managedUnenforced ||
        p.used + readAllowance(pendingCount, p.tickets[0]?.reviewRoute) <=
          p.limit;
      if (retryable && (t.retries ?? 0) < 2 && hasBudget) {
        t.retries = (t.retries ?? 0) + 1;
        t.step = randomUUID();
        if (managedUnenforced)
          p.limit = Math.max(
            p.limit,
            p.used + readAllowance(pendingCount, p.tickets[0]?.reviewRoute) + 2,
          );
        const name =
          board.c.people(o).find((e) => e.id === t.employee)?.name ?? t.employee;
        board.log(
          p,
          "System",
          `Retrying internal observation from ${name} after ${j.state === "Stopped · timeout" ? "timeout" : lastFailure} (attempt ${t.retries} of 2).`,
          "settings",
        );
      } else {
        failed = true;
        t.step = randomUUID();
      }
    }
  }
  return failed;
}
export function readEvents(p: Project) {
  return p.reads?.filter((t) => !t.result).map((t) => "talk-" + t.step) ?? [];
}
export async function advanceReads(board: Projects, o: Office, p: Project) {
  const r = board.c.r;
  if (p.state !== "Assigned" || !reading(p)) return;
  const halt = (reason: string) => {
    p.state = "Needs input";
    p.reason = reason;
    board.log(p, "System", reason, "blocked");
    board.save(o, p);
  };
  const missing = p.reads!.filter((t) => !t.result);
  if (missing.some((t) => job(r, o, t)?.state === "Running")) return;
  const recovered = p.afterStep;
  if (recovered) {
    board.log(p, "Owner", recovered.text, "queued");
    delete p.afterStep;
  }
  const stale = () => {
    settleReads(board, o, p, true);
    return halt(
      "The reference changed. Start a new project to authorize the updated material.",
    );
  };
  const writer = p.reads!.find((t) => t.requestedBy)?.requestedBy;
  const validRequest = () =>
    !writer ||
    (!!p.reads?.length &&
      p.reads.length <= 3 &&
      p.reads.every((t) => t.requestedBy === writer) &&
      !!p.ongoing?.managerRuns &&
      p.actor === p.manager &&
      p.clarification?.worker === writer &&
      p.tickets[0]?.employee === writer &&
      !p.attachment &&
      !p.document &&
      r.team.authorized(o, writer) &&
      !r.holds.employee(o, writer).held &&
      !r.holds.employee(o, p.manager).held &&
      !r.holds.state(o).held &&
      !r.holds.recovery.blocked(o, "project", p.id) &&
      p.reads
        .filter((t) => !t.result)
        .every(
          (t) =>
            t.employee !== writer &&
            !p.tickets[0]?.reviewRoute?.includes(t.employee) &&
            r.team.authorized(o, t.employee) &&
            !r.holds.employee(o, t.employee).held &&
            t.processor === board.peerProcessor(o, p, t.employee),
        ));
  if (!intact(o, p) || !validRequest()) return stale();
  const retriesBefore = p.reads!.reduce((sum, t) => sum + (t.retries ?? 0), 0);
  if (settleReads(board, o, p))
    return halt(
      "A reader stopped. Check Run history. Resume to retry only missing observations.",
    );
  const retriedBeforeDispatch =
    p.reads!.reduce((sum, t) => sum + (t.retries ?? 0), 0) > retriesBefore;
  const pending = missing.filter((t) => !t.result);
  if (!pending.length) {
    board.save(o, p);
    return;
  }
  if (
    !r.team.authorized(o, writer ?? p.actor) ||
    pending.some((t) => !r.team.authorized(o, t.employee))
  )
    return halt("Choose an active writer and replace any unavailable reader.");
  if (
    !writer &&
    p.reads!.length === 1 &&
    pending.some(
      (t) =>
        t.processor !== board.peerProcessor(o, p, t.employee) ||
        p.tickets[0]?.reviewRoute?.includes(t.employee) ||
        t.employee === p.actor,
    )
  ) {
    settleReads(board, o, p, true);
    return halt(
      "The specialist or processing settings changed. Review before resuming.",
    );
  }
  const spent =
    p.used +
    pending.reduce((n, t) => n + (job(r, o, t)?.attempts.length ?? 0), 0);
  const neededForReads = readAllowance(
    pending.length,
    p.tickets[0]?.reviewRoute,
  );
  if (writer && p.ongoing?.managerRuns && !r.capacity(o).enforced) {
    p.limit = Math.max(p.limit, spent + neededForReads + 2);
  } else if (spent + neededForReads > p.limit) {
    settleReads(board, o, p, true);
    return halt(
      "More runs are needed for the remaining reads, draft and review. Review the project allowance.",
    );
  }
  const poolSlots = new Map<string, number>();
  const batch: typeof pending = [];
  for (const t of pending) {
    const pool = r.poolFor(o, t.employee, p.settings);
    const left = poolSlots.has(pool)
      ? poolSlots.get(pool)!
      : r.admission(o, pool).slots;
    if (left > 0) {
      batch.push(t);
      poolSlots.set(pool, left - 1);
    }
  }
  if (!batch.length) {
    if (recovered || retriedBeforeDispatch || pending.length !== missing.length)
      board.save(o, p);
    return;
  }
  try {
    for (const t of batch) {
      const desired=r.settings.get(o,t.employee,p.settings)
      const paused = job(r,o,t)
      const conflict = r.settings.conflict(o,t.employee,desired) ||
        (paused?.settings && r.settings.conflict(o,t.employee,paused.settings,paused.chain,paused.routeRevision??0))
      if(conflict){
        settleReads(board,o,p,true)
        return halt(conflict)
      }
      validate(desired)
    }
  } catch {
    return halt("Review the readers’ model settings before resuming.");
  }
  const answers = await Promise.allSettled(
    batch.map((t) =>
      board.c.infer(
        o,
        t.employee,
        t.step,
        writer ? "Prepare your own dated internal assessment for your teammate. Use only the supplied goal and your expertise. Give concrete findings, proposed verification steps and missing evidence. No claims of external research or measured results. Plain text under 1200 words." :
        "Independently inspect only the supplied reference. Answer your question with specific evidence and gaps. No tools, actions or final draft. Use at most 120 words.",
        { ...(writer?{date:new Date().toISOString().slice(0,10)}:{}), goal: p.goal, reference: p.attachment, question: t.question },
        p.settings,
      ),
    ),
  );
  const row = r.db
    .prepare(
      "SELECT revision,body,json_extract(body,'$.afterStep') note FROM projects WHERE office=? AND id=?",
    )
    .get(o, p.id);
  if (row?.revision !== p.revision)
    throw Error("Work changed. Refresh before editing.");
  if (row.note && !recovered) {
    const note = JSON.parse(String(row.note));
    board.log(p, "Owner", note.text, "queued");
    delete p.afterStep;
  }
  const stored: Project = JSON.parse(String(row.body));
  if (
    !intact(o, p) ||
    !intact(o, stored) || !validRequest() ||
    stored.attachment !== p.attachment ||
    stored.goal !== p.goal
  ) {
    p.attachment = stored.attachment;
    p.goal = stored.goal;
    for (const t of p.reads!) t.pin = "";
    return stale();
  }
  const retriesAfterDispatch = p.reads!.reduce(
    (sum, t) => sum + (t.retries ?? 0),
    0,
  );
  const failed = settleReads(board, o, p);
  const retriedNow =
    p.reads!.reduce((sum, t) => sum + (t.retries ?? 0), 0) >
    retriesAfterDispatch;
  if (failed || answers.some((x) => x.status === "rejected")) {
    settleReads(board, o, p, true);
    return halt(
      "A reader stopped. Check Run history. Resume to retry only missing observations.",
    );
  }
  if (
    batch.some((t) => t.result) ||
    retriedBeforeDispatch ||
    retriedNow ||
    row.note ||
    pending.length !== missing.length
  )
    board.save(o, p);
}
