import type { Office } from "../contracts";
import { workspacePath } from "../app/routes.ts";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function workPath(
  office: Office,
  project?: string,
  ticket?: string,
  question?: string,
) {
  const base = workspacePath(office, 12);
  if (!project) return base;
  const query = new URLSearchParams({ project });
  if (ticket) query.set("ticket", ticket);
  else if (question) query.set("question", question);
  return base + "?" + query;
}
export function parseWork(
  search: string,
):
  | { invalid?: true; project?: string; ticket?: string; question?: string }
  | undefined {
  const params = new URLSearchParams(search);
  const ids = params.getAll("project"),
    tasks = params.getAll("ticket"),
    questions = params.getAll("question");
  if (!search) return;
  if (
    [...params.keys()].some(
      (k) => k !== "project" && k !== "ticket" && k !== "question",
    )
  )
    return { invalid: true } as const;
  if (
    ids.length !== 1 ||
    !uuid.test(ids[0]) ||
    tasks.length + questions.length > 1 ||
    (questions.length && !uuid.test(questions[0])) ||
    (tasks.length && !uuid.test(tasks[0]))
  )
    return { invalid: true } as const;
  return {
    project: ids[0],
    ticket: tasks[0],
    ...(questions[0] ? { question: questions[0] } : {}),
  } as const;
}
export function visitWork(
  office: Office,
  project?: string,
  ticket?: string,
  replace = false,
  question?: string,
) {
  const path = workPath(office, project, ticket, question);
  if (path !== location.pathname + location.search + location.hash) {
    if (replace) history.replaceState(null, "", path);
    else history.pushState(null, "", path);
    window.dispatchEvent(new PopStateEvent("popstate"));
  } else {
    const target = document.getElementById(
      question
        ? "question-" + question
        : ticket
          ? "ticket-" + ticket
          : "goalProject",
    );
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "start" });
  }
}

// Scripted tickets get new IDs on every run. Only fixed sample steps are routable.
export function sampleAuditRoute(search: string) {
  const params = new URLSearchParams(search);
  if (params.getAll("sample").length !== 1 || params.get("sample") !== "audit")
    return;
  const steps = params.getAll("step");
  if (steps.length > 1 || (steps.length && !/^[1-7]$/.test(steps[0]))) return;
  params.delete("sample");
  params.delete("step");
  const underlying = params.size ? "?" + params : "";
  if (parseWork(underlying)?.invalid) return;
  return { underlying, step: Number(steps[0] ?? 3) };
}

export function visitSampleAudit(step?: number, replace = false) {
  const params = new URLSearchParams(location.search);
  if (step === undefined) {
    params.delete("sample");
    params.delete("step");
  } else {
    params.set("sample", "audit");
    if (step === 3) params.delete("step");
    else params.set("step", String(step));
  }
  const path = location.pathname + (params.size ? "?" + params : "");
  if (replace) history.replaceState(null, "", path);
  else history.pushState(null, "", path);
  window.dispatchEvent(new PopStateEvent("popstate"));
}
