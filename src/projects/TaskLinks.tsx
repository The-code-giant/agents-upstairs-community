import { guidance } from "../knowledge/guidance.ts";
import { correctionLabel } from "../knowledge/correctionLabel.ts";
import { needsPlanReview, planReviewLabel } from "./workLookup.ts";
import { useState } from "react";
import type { Office } from "../contracts";
import type { OfficeService } from "../../server/operations/officeService";
import { visitWork, workPath } from "./workLinks";
import { Link2, ArrowUpRight, MessagesSquare } from "lucide-react";
import "./taskLinks.css";
type Project = ReturnType<OfficeService["view"]>["projects"][number];
type Target = { office: Office; project: string; ticket?: string };
export function TaskLink({
  office,
  project,
  ticket,
  children,
}: { children: React.ReactNode } & Target) {
  return (
    <a
      className="taskLink"
      href={workPath(office, project, ticket)}
      onClick={(e) => {
        if (
          e.defaultPrevented ||
          e.button !== 0 ||
          e.ctrlKey ||
          e.metaKey ||
          e.altKey ||
          e.shiftKey
        )
          return;
        e.preventDefault();
        visitWork(office, project, ticket);
      }}
    >
      {children}
      <ArrowUpRight size={14} aria-hidden />
    </a>
  );
}
export function CopyWorkLink({ office, project, ticket }: Target) {
  const [status, set] = useState("");
  const path = workPath(office, project, ticket);
  const url = new URL(path, location.origin).href;
  const label = "Copy " + (ticket ? "task" : "project") + " link";
  return (
    <span className="copyWork">
      <button
        type="button"
        aria-label={label}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(url);
            set("Link copied");
          } catch {
            set("Select and copy this local address");
          }
        }}
      >
        <Link2 size={14} aria-hidden />
        {label}
      </button>
      {status && <small role="status">{status}</small>}
      {status && status !== "Link copied" && (
        <input
          readOnly
          aria-label="Local address"
          onFocus={(e) => e.currentTarget.select()}
          value={url}
        />
      )}
    </span>
  );
}
export function RelatedTasks({
  office,
  p,
  person,
}: {
  office: Office;
  p: Project;
  person: string;
}) {
  const tasks = [...p.tickets, ...(p.queuedRevisions ?? [])]
    .map((t, i) => ({ ...t, n: i + 1 }))
    .filter(
      (t) =>
        p.manager === person ||
        p.actor === person ||
        t.employee === person ||
        t.reviewers?.includes(person),
    );
  if (!tasks.length) return null;
  return (
    <details className="relatedTasks">
      <summary>
        <MessagesSquare size={14} aria-hidden /> Task threads · {tasks.length}
      </summary>
      {tasks.map((t) => (
        <TaskLink key={t.id} office={office} project={p.id} ticket={t.id}>
          Task {t.n} · {t.task}
          {t.n > p.tickets.length &&
            p.state !== "Canceled" &&
            " · Waiting for revision"}
        </TaskLink>
      ))}
    </details>
  );
}

export function involved(p: Project, id: string) {
  return (
    (p.checkpointWaiting && p.watch?.lead === id) ||
    p.manager === id ||
    p.actor === id ||
    p.reads?.some((t) => t.employee === id) ||
    [...p.tickets, ...(p.queuedRevisions ?? [])].some(
      (t) => t.employee === id || t.reviewers?.includes(id),
    )
  );
}
export function compactGoalTitle(goal: string): string {
  const cleaned = goal
    .split(/\n\s*\n\s*Business brief\s*:/i)[0]
    .split(/\n\s*\n/)[0]
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || goal.replace(/\s+/g, " ").trim();
}

export function projectStatusTone(
  p: Project,
  opts?: { escalated?: boolean; correction?: boolean; plan?: boolean },
): "ready" | "attention" | "active" | "muted" {
  if (
    opts?.escalated ||
    opts?.correction ||
    opts?.plan ||
    p.checkpointWaiting ||
    p.ownerPause ||
    p.state === "Needs input"
  ) {
    return "attention";
  }
  if (p.state === "Ready" || p.state === "Complete") return "ready";
  if (p.state === "Canceled") return "muted";
  return "active";
}

export function PersonProjects({
  office,
  projects,
  person,
  name,
}: {
  office: Office;
  projects: Project[];
  person: string;
  name?: (id: string) => string;
}) {
  const [filter, setFilter] = useState<"all" | "active" | "attention" | "ready">("all");
  const closed = (p: Project) => ["Complete", "Canceled"].includes(p.state);
  const correction = (p: Project) => p.manager === person ? p.managerCorrection?.extra : undefined;
  const escalated = (p: Project) => p.manager === person && !!p.reviewReturns;
  const active = projects
      .filter((p) => !closed(p))
      .sort((a, b) => Number(escalated(b) || !!correction(b)) - Number(escalated(a) || !!correction(a))),
    past = projects.filter(closed);

  const counts = {
    all: active.length,
    active: active.filter((p) => !["Ready", "Needs input"].includes(p.state) && !p.ownerPause && !p.checkpointWaiting).length,
    attention: active.filter((p) => p.state === "Needs input" || !!p.ownerPause || !!p.checkpointWaiting || escalated(p) || !!correction(p)).length,
    ready: active.filter((p) => p.state === "Ready").length,
  };

  const visible = active.filter((p) => {
    if (filter === "all") return true;
    if (filter === "ready") return p.state === "Ready";
    if (filter === "attention") {
      return p.state === "Needs input" || !!p.ownerPause || !!p.checkpointWaiting || escalated(p) || !!correction(p);
    }
    return !["Ready", "Needs input"].includes(p.state) && !p.ownerPause && !p.checkpointWaiting;
  });

  function render(p: Project) {
    const activeGuidance = guidance(p);
    const relay = activeGuidance && (p.manager === person || activeGuidance.worker === person) &&
      !p.recoveryHeld && !p.memory.stale && !p.checkpointWaiting && !p.waitingFor ? activeGuidance : undefined;
    const plan = !relay && !correction(p) && !escalated(p) && needsPlanReview(p, person);
    const stateLabel = relay
      ? relay.label + (p.deadlines[relay.ticket]?.late ? " · Overdue" : "")
      : correction(p)
        ? correctionLabel(correction(p)!) + " · Decision"
        : escalated(p)
          ? "Escalated · " + p.reviewReturns + " returns"
          : p.checkpointWaiting
            ? "Review checkpoint"
            : p.ownerPause
              ? "Paused"
              : p.afterStep
                ? "Queued"
                : plan
                  ? planReviewLabel
                  : p.state === "Ready"
                    ? "Ready"
                    : p.state;
    const tone = projectStatusTone(p, {
      escalated: escalated(p),
      correction: !!correction(p),
      plan,
    });
    const dept = p.ongoing?.department?.split(" · ")[0]?.trim();
    const title = compactGoalTitle(p.goal);
    return (
      <div className="personProject" key={p.id}>
        <button
          type="button"
          className="hqProject"
          title={p.goal}
          onClick={() => visitWork(office, p.id, relay?.ticket || undefined)}
        >
          <span className="hqProjectMeta">
            <span className={"hqStatusPill tone-" + tone}>{stateLabel}</span>
            {dept && <span className="hqDeptChip">{dept}</span>}
            <small className="hqMetaTrail">
              {name && !correction(p) && !escalated(p) ? name(p.actor) + " · " : ""}#{p.id.slice(0, 8)}
            </small>
          </span>
          <span className="hqProjectTitle">{title}</span>
        </button>
        <RelatedTasks office={office} p={p} person={person} />
      </div>
    );
  }
  return (
    <>
      {active.length >= 2 && (
        <div className="hqFilterBar" role="group" aria-label="Filter tasks">
          {([
            ["all", "All", counts.all],
            ["active", "In progress", counts.active],
            ["attention", "Needs input", counts.attention],
            ["ready", "Ready", counts.ready],
          ] as const)
            .filter(([key, , count]) => key === "all" || count > 0)
            .map(([key, label, count]) => (
              <button
                key={key}
                type="button"
                className="hqFilterPill"
                aria-pressed={filter === key}
                onClick={() => setFilter(key)}
              >
                {label} <small>{count}</small>
              </button>
            ))}
        </div>
      )}
      {visible.length === 0 && active.length > 0 && (
        <p className="hqEmptyFilter">No tasks in this filter.</p>
      )}
      {visible.slice(0, 6).map(render)}
      {visible.length > 6 && (
        <details className="hqMoreProjects">
          <summary>Show {visible.length - 6} more</summary>
          {visible.slice(6).map(render)}
        </details>
      )}
      {!!past.length && (
        <details className="hqMoreProjects">
          <summary>Past projects · {past.length}</summary>
          {past.map(render)}
        </details>
      )}
    </>
  );
}
