import type { Office } from "../../src/contracts.ts";
import type { Project } from "./projects.ts";
import type { Runner, Job } from "../runtime/runner.ts";

// The office-wide hold alone is not evidence that a particular step attempted work.
export function projectQuota(r: Runner, o: Office, p: Project) {
  if (!["Assigned", "Planning", "Review"].includes(p.state)) return;
  const pending = p.reads?.filter((t) => !t.result) ?? [];
  const steps = pending.length
    ? pending
    : [{ step: p.step, employee: p.actor }];
  const get = r.db
    .prepare(`SELECT json_extract(body,'$.attempts') attempts FROM work
    WHERE office=? AND event=? AND json_extract(body,'$.employee')=?
    AND json_extract(body,'$.state')='Waiting for quota'`);
  const attempts = steps.flatMap((t) => {
    const event = "talk-" + t.step;
    if (p.receipts?.some((item) => item.event === event)) return [];
    const row = get.get(o, event, t.employee);
    return row?.attempts
      ? (JSON.parse(String(row.attempts)) as Job["attempts"])
      : [];
  });
  if (
    !attempts.length ||
    attempts.some((a) => a.engine !== "codex" || a.status !== "quota")
  )
    return;
  return {
    attempts: attempts.length,
    estimated: attempts.some((a) => a.estimatedReset === true),
  };
}
