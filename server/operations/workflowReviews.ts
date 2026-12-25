import type { Runner, Job } from "../runtime/runner.ts";
import type { Director } from "./director.ts";
import type { Office } from "../../src/contracts.ts";
import { sha } from "../../sdk/workflows/workflow.ts";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
type Mission = ReturnType<Director["list"]>["missions"][number];
const pending = ` FROM missions m WHERE m.office=? AND json_extract(m.body,'$.state')='Ready for owner'
 AND EXISTS (SELECT 1 FROM json_each(m.body,'$.artifacts') a JOIN work w
 ON w.office=m.office AND w.event=json_extract(a.value,'$.event')
 WHERE json_extract(w.body,'$.state')='Awaiting review')`;
export function reviewCount(r: Runner, o: Office) {
  return Number(r.db.prepare("SELECT count(*) n" + pending).get(o)?.n);
}
function results(r: Runner, o: Office, id: string, body: string) {
  const m: Mission = JSON.parse(body);
  if (m.office !== o || m.id !== id || m.state !== "Ready for owner")
    throw Error();
  return m.artifacts.flatMap((a, i) => {
    const raw = r.db
      .prepare("SELECT body FROM work WHERE office=? AND event=?")
      .get(o, a.event)?.body;
    if (typeof raw !== "string") throw Error();
    const job: Job = JSON.parse(raw);
    if (job.state !== "Awaiting review") return [];
    if (
      !a.event.startsWith("flow-") ||
      job.office !== o ||
      job.event !== a.event ||
      job.employee !== a.employee ||
      !job.answer ||
      !isDeepStrictEqual(job.answer, a.answer)
    )
      throw Error();
    return [
      {
        event: a.event,
        employee: a.employee,
        title: m.grant.spec.steps[i].title,
        answer: a.answer,
        revision: sha(JSON.stringify([o, id, body, raw])),
      },
    ];
  });
}
export function reviewPage(r: Runner, o: Office, after: number) {
  if (!Number.isSafeInteger(after) || after < 0) throw Error();
  const rows = r.db
    .prepare(
      "SELECT m.rowid cursor,m.id,m.body" +
        pending +
        " AND m.rowid>? ORDER BY m.rowid LIMIT 6",
    )
    .all(o, after);
  const items = rows.slice(0, 5).map((row) => {
    const body = String(row.body),
      id = String(row.id);
    const m: Mission = JSON.parse(body);
    return {
      id,
      objective: m.objective,
      created: m.created,
      steps: results(r, o, id, body),
    };
  });
  return { items, next: rows.length > 5 ? Number(rows[4].cursor) : null };
}
const decision = z
  .object({
    id: z.string().min(1),
    event: z.string().min(1),
    revision: z.string().length(64),
    choice: z.enum(["reject", "accept", "learn"]),
  })
  .strict();
export function decide(r: Runner, o: Office, input: unknown) {
  const d = decision.parse(input);
  reviewResult(
    r,
    o,
    d.id,
    d.event,
    d.choice !== "reject",
    d.choice === "learn",
    d.revision,
  );
}
export function reviewResult(
  r: Runner,
  o: Office,
  id: string,
  event: string,
  accept: boolean,
  learn: boolean,
  revision?: string,
) {
  r.review(o, event, accept, learn, () => {
    const row = r.db
      .prepare("SELECT body FROM missions WHERE office=? AND id=?")
      .get(o, id);
    if (!row) throw Error();
    const result = results(r, o, id, String(row.body)).find(
      (x) => x.event === event,
    );
    if (!result || (revision !== undefined && result.revision !== revision))
      throw Error();
  });
}
