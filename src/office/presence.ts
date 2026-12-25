import { destination, home, type Room } from "../../sdk/office.ts";
import type { Host } from "../../server/operations/workflows.ts";
export type View = ReturnType<Host["view"]>;
export type Presence = {
  room: Room;
  status: string;
  detail?: string;
  projectId?: string;
  busy?: boolean;
  partner?: string;
  recipient?: string;
  senderId?: string;
  recipientId?: string;
};
export function presence(v: View, id: string, i: number): Presence {
  const live = v.missions.filter(
    (m) => m.state === "Running" || m.state === "Queued",
  );
  const m = live.find((m) => m.grant.employees[m.artifacts.length] === id);
  const person = v.roster[i];
  const job = v.activities.find(
    (j) => j.employee === id && j.state === "Running",
  );
  if (v.paused) return { room: home[i] ?? 5, status: "Office paused" };
  if (v.heldEmployees?.[id])
    return { room: home[i] ?? 5, status: "Paused", detail: "Resume in Team" };
  const project = v.projects?.find(
    (p) =>
      (p.actor === id || p.readers?.includes(id)) &&
      !["Ready", "Needs input"].includes(p.state),
  );
  if (project && job)
    return {
      room: destination(project.goal),
      status: project.readers?.includes(id)
        ? "Researching"
        : project.state === "Assigned"
          ? "Working"
          : project.state,
      detail: project.goal,
      projectId: project.id,
      busy: true,
    };
  if (project?.checkpointWaiting && !m)
    return {
      room: home[i] ?? 5,
      status: "Waiting for you",
      detail: "Review checkpoint · " + project.goal,
      projectId: project.id,
    };
  if (project && !m)
    return {
      room: home[i] ?? 5,
      status: v.available?.reason ? "Budget paused" : "Queued",
      detail: project.goal,
      projectId: project.id,
    };
  if (m) {
    const n = m.artifacts.length,
      step = m.grant.spec.steps[n]?.title ?? "Assignment";
    const previous = m.artifacts.at(-1)?.employee;
    const from =
      previous !== id ? v.roster.find((p) => p.id === previous) : undefined;
    return {
      room: m.state === "Queued" ? 1 : destination(step + " " + m.objective),
      busy: true,
      status: m.state === "Queued" ? "Queued" : step,
      detail: m.objective,
      senderId: from?.id,
      partner: from ? "Received from " + from.name : undefined,
    };
  }
  if (job)
    return {
      room: destination(job.goal ?? ""),
      busy: true,
      status: "Working",
      detail: job.goal,
    };
  const handoff = live.find((m) => m.artifacts.at(-1)?.employee === id);
  if (handoff) {
    const next = v.roster.find(
      (x) => x.id === handoff.grant.employees[handoff.artifacts.length],
    );
    if (next)
      return {
        room: 1,
        status: "Handed off",
        partner: "Passed to " + next.name,
        recipient: next.name,
        recipientId: next.id,
        detail: handoff.objective,
        busy: true,
      };
  }
  if (person.role === "Manager" && live.length)
    return {
      room: 0,
      status: "Team active",
      detail: live[0].objective,
      busy: true,
    };
  const waiting = v.projects?.find(
    (p) => p.actor === id && p.state === "Needs input",
  );
  if (waiting)
    return { room: home[i] ?? 5, status: "Needs input", detail: waiting.goal, projectId: waiting.id };
  const wait = v.missions.find(
    (m) =>
      ["Waiting for quota", "Budget paused"].includes(m.state) &&
      m.grant.employees[m.artifacts.length] === id,
  );
  if (wait) return { room: 6, status: wait.state, detail: wait.objective };
  const latestActivity = v.activities.find((j) => j.employee === id);
  const interrupted =
    latestActivity &&
    /^(Waiting for quota|Budget paused|Interrupted|Stopped|Blocked)/.test(
      latestActivity.state,
    )
      ? latestActivity
      : undefined;
  if (interrupted)
    return { room: 6, status: interrupted.state, detail: interrupted.goal };
  const blocked = v.missions.find(
    (m) =>
      /^(Needs reassignment|Blocked|Interrupted|Stopped)/.test(m.state) &&
      m.grant.employees[m.artifacts.length] === id,
  );
  if (blocked)
    return { room: 6, status: blocked.state, detail: blocked.objective };
  const pending = v.missions.find(
    (m) =>
      m.state === "Ready for owner" &&
      m.artifacts.some(
        (a) => a.employee === id && v.reviews[a.event] === "Awaiting review",
      ),
  );
  const review =
    latestActivity?.state === "Awaiting review" ? latestActivity : undefined;
  if (pending || review)
    return {
      room: 1,
      status: "Awaiting review",
      detail: pending?.objective ?? review?.goal,
    };
  return { room: home[i] ?? 5, status: "Available" };
}
