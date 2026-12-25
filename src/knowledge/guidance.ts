import type { Project } from "../../server/projects/projects.ts";

// A read-only snapshot for status surfaces. The actual question and reply
// belong to the current task, never to an employee's chat history.
export function guidance(p: Project) {
  const task = p.tickets.at(-1);
  const lead = p.leadConsultation ?? p.leadDirection;
  if (lead) {
    const pending = !!p.leadConsultation;
    if (p.state !== lead.stage || p.actor !== (pending ? p.manager : lead.lead) ||
        p.ownerPause || p.handoffRequired || p.question || lead.lead === p.manager ||
        (lead.stage === "Review" && (!task?.output || task.accepted || task.needsReplacement)))
      return;
    const source = pending ? "question" : p.leadDirection?.source;
    return {
      source,
      label: pending ? "Lead waiting for manager guidance" :
        source === "standing" ? "Lead using team defaults" : "Manager replied to lead",
      ticket: lead.stage === "Review" ? task!.id : "",
      worker: lead.lead,
      responder: p.actor,
      at: lead.at,
    };
  }
  if (
    p.state !== "Assigned" ||
    !task ||
    task.output ||
    task.accepted ||
    task.needsReplacement ||
    p.document ||
    p.question ||
    p.handoffRequired ||
    p.ownerPause ||
    task.employee === p.manager
  )
    return;
  const pending = p.clarification;
  const message = pending ?? p.direction;
  if (
    !message ||
    message.ticket !== task.id ||
    message.worker !== task.employee ||
    p.actor !== (pending ? p.manager : task.employee)
  )
    return;
  const source = pending ? "question" : p.direction?.source;
  if (!source || source === "owner") return;
  return {
    source,
    label: pending
      ? "Waiting for manager guidance"
      : source === "standing"
        ? "Using team defaults"
        : "Manager guidance received",
    ticket: task.id,
    worker: task.employee,
    responder: p.actor,
    at: message.at,
  };
}
