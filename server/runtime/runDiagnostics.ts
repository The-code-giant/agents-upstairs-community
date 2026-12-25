import type { Runner, Job } from "./runner.ts";
import type { Office } from "../../src/contracts.ts";
import { summarizeAttempt } from "../projects/projectAttempts.ts";
import { runnerFailureDetails } from "./runnerFailures.ts";

const actions: Record<string, string> = {
  analytics_inspect:"Analytics connection check", analytics_report:"Analytics report",
  local_checklist:"Checklist read", pipeline_leads:"Pipeline read",
};
const states = new Set(["Completed","Queued","Reading","Interrupted","Cancelled","Stopped"]);
const validTime = (n: number) => Number.isSafeInteger(n) && n >= 0 && n <= 8640000000000000;
export function diagnostics(r: Runner, office: Office, person: string) {
  if (!r.team.get(office).employees.some(x => x.id === person))
    throw Error("Employee unavailable");
  const db = r.db;
  const tools = db.prepare(
    `SELECT started,action,state FROM tool_reads WHERE office=? AND employee=?
    ORDER BY started DESC,rowid DESC LIMIT 30`
  ).all(office, person);
  const attempts = db.prepare(
    `SELECT json_extract(a.value,'$.at') at_ms, json_extract(a.value,'$.elapsedMs') elapsed,
    json_extract(a.value,'$.engine') engine, json_extract(a.value,'$.status') status,
    json_extract(a.value,'$.path') path,json_extract(a.value,'$.delivery') delivery,
    json_extract(a.value,'$.tokens') tokens,
    json_extract(a.value,'$.failure') failure,
    json_extract(w.body,'$.state') job_state,a.key=json_array_length(w.body,'$.attempts')-1 last_attempt
    FROM work w JOIN json_each(w.body,'$.attempts') a
    WHERE w.office=? AND json_extract(w.body,'$.employee')=? AND a.type='object'
    ORDER BY at_ms DESC,w.rowid DESC,a.key DESC LIMIT 30`
  ).all(office,person);
  const rows = [
    ...tools.map(t=>{
      const at=Number(t.started);
      const state=String(t.state);
      const result=!states.has(state) ? "Status unknown"
        : (state==="Reading" || state==="Queued") && at<=Date.now()-15000 ? "Interrupted" : state;
      return {
        at, kind:"Tool", label:Object.hasOwn(actions,String(t.action)) ? actions[String(t.action)] : "Other tool",
        result, failed:["Stopped","Interrupted"].includes(result),
      };
    }),
    ...attempts.map(a=>{
      const attempt=summarizeAttempt({
        at:a.at_ms, engine:a.engine, status:a.status, path:a.path, delivery:a.delivery,
        elapsedMs:a.elapsed, tokens:a.tokens,
      } as Job["attempts"][number]);
      const canceled = a.last_attempt===1 && a.job_state==="Canceled";
      const failure = runnerFailureDetails(a.failure);
      return {
        at:attempt.at ?? -1,kind:attempt.simulated?"Simulation":"Model",label:attempt.provider,
        result:canceled?"Canceled · result blocked":failure?.label ?? attempt.outcome,
        failed:!canceled && (!!failure || (!["ok","running","canceled"].includes(String(a.status)) && attempt.outcome!=="Status unknown")),
        durationMs:attempt.duration,tokens:attempt.tokens,
      };
    }),
  ].filter(x=>validTime(x.at)).sort((a,b)=>b.at-a.at);
  return { rows, checked:Date.now() };
}
