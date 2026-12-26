import {
  ArrowUpRight,
  ChevronDown,
  CircleCheck,
  CirclePause,
  Clock3,
  Eye,
  Flag,
  PencilLine,
  Search,
  UserRound,
} from "lucide-react";
import { Face } from "../office/Face";
import { countByLane, kanbanMeta, kanbanStatus } from "./kanban";
import { projectTitle, workTitle } from "./WorkReview";
import type { WorkProject } from "./taskHandoff";
import "./teamBoard.css";

const lanes = [
  ["Queued", Clock3],
  ["In progress", PencilLine],
  ["In review", Eye],
  ["Blocked", CirclePause],
  ["Closed", CircleCheck],
] as const;

export const emptyFilters = { query: "", member: "", lane: "" };

export type BoardOngoingGoal = {
  goal: string;
  status: string;
  reason?: string;
  maxAssignments?: number;
  projects?: string[];
  departmentCards?: string[];
  managerRuns?: boolean;
};

function sameCue(a: string, b: string) {
  const norm = (s: string) =>
    s
      .toLowerCase()
      .replace(/\b(a|the)\b/g, "")
      .replace(/\s+/g, " ")
      .trim();
  return norm(a) === norm(b);
}

function goalStatusLabel(status: string) {
  if (!status) return "Active";
  return status.charAt(0).toUpperCase() + status.slice(1);
}

export function TeamBoard({
  projects,
  people,
  name,
  open,
  filters,
  change,
  hold,
  ongoingGoal,
  departments,
}: {
  projects: WorkProject[];
  people: { id: string; name: string; portrait: number }[];
  name: (id: string) => string;
  open: (id: string) => void;
  filters: typeof emptyFilters;
  change: (filters: typeof emptyFilters) => void;
  hold?: string;
  ongoingGoal?: BoardOngoingGoal | null;
  departments?: Record<string, string>;
}) {
  const { query, member, lane } = filters;
  const cards = projects.flatMap((p) => {
    const task = p.tickets.at(-1);
    const status = kanbanStatus(p, name);
    const meta = kanbanMeta(p, name, departments);
    const participants = [
      p.manager,
      p.actor,
      ...(p.reads ?? []).map((r) => r.employee),
      ...p.tickets.flatMap((t) => [t.employee, ...(t.reviewRoute ?? [])]),
    ];
    if (member && !participants.includes(member)) return [];
    const detail =
      hold &&
      !p.running &&
      ["Queued", "In review"].includes(status.lane) &&
      p.state !== "Ready"
        ? hold
        : status.detail;
    const rawTitle = projectTitle(p);
    const waitingDeps = (
      p as WorkProject & {
        waitingOnProjects?: { id: string; label: string; state: string }[];
      }
    ).waitingOnProjects;
    const deptName = meta.department?.split("·")[0]?.trim();
    const title =
      /^Assignment \d+$/.test(rawTitle) && deptName
        ? waitingDeps?.length
          ? `Pending ${deptName} review`
          : p.state === "Planning"
            ? `Queued for ${deptName}`
            : `${deptName} assignment`
        : rawTitle;
    const text = [
      title,
      rawTitle,
      p.goal,
      ...p.tickets.map((t) => t.task),
      detail,
      p.reason,
      status.owner,
      meta.department,
      meta.dependency,
      meta.nextAction,
      meta.writerName,
      meta.evidence,
      ...(waitingDeps ?? []).map((w) => w.label),
      ...participants.map(name),
    ]
      .filter(Boolean)
      .join(" ");
    if (!text.toLowerCase().includes(query.trim().toLowerCase())) return [];
    return [{ p, task, title, ...status, detail, meta }];
  });
  // Keep other columns discoverable when a single lane is selected.
  const counts = countByLane(cards);
  const count = lane ? (counts.get(lane) ?? 0) : cards.length;

  const assignedCount = ongoingGoal
    ? (ongoingGoal.projects?.length ?? 0) +
      (ongoingGoal.departmentCards?.length ?? 0)
    : 0;
  const goalProjectIds = new Set([
    ...(ongoingGoal?.projects ?? []),
    ...(ongoingGoal?.departmentCards ?? []),
  ]);
  const goalDepts = ongoingGoal
    ? new Set(
        projects
          .filter((p) => goalProjectIds.size === 0 || goalProjectIds.has(p.id))
          .map((p) =>
            kanbanMeta(p, name, departments)
              .department?.split("·")[0]
              ?.trim(),
          )
          .filter(Boolean),
      )
    : new Set<string>();
  const departmentCount =
    goalDepts.size > 0
      ? goalDepts.size
      : (ongoingGoal?.departmentCards?.length ?? 0);
  const totalSlots = ongoingGoal?.maxAssignments
    ? Math.max(ongoingGoal.maxAssignments, assignedCount)
    : undefined;
  const goalStatus = ongoingGoal ? goalStatusLabel(ongoingGoal.status) : "";

  return (
    <div className="teamBoard">
      {ongoingGoal && (
        <section className="kbGoal" aria-label="Company objective">
          <div className="kbGoalHead">
            <span className="kbGoalLabel">
              <Flag size={14} aria-hidden />
              Company objective
            </span>
            <span className="kbGoalStatus" data-status={goalStatus}>
              {goalStatus}
            </span>
            <span className="kbGoalProgress">
              {totalSlots != null
                ? `${assignedCount}/${totalSlots} assignments`
                : `${assignedCount} ${assignedCount === 1 ? "assignment" : "assignments"}`}
              {departmentCount > 0 &&
                ` · ${departmentCount} ${departmentCount === 1 ? "department" : "departments"}`}
              {ongoingGoal.managerRuns && " · CEO controlled"}
            </span>
          </div>
          <p className="kbGoalTitle" title={ongoingGoal.goal}>
            {ongoingGoal.goal}
          </p>
          {ongoingGoal.reason && (
            <p className="kbGoalReason">{ongoingGoal.reason}</p>
          )}
        </section>
      )}
      <div className="kbTools">
        <label>
          <Search aria-hidden size={16} />
          <input
            type="search"
            aria-label="Search assignments"
            placeholder="Search assignments"
            value={query}
            onChange={(e) => change({ ...filters, query: e.target.value })}
          />
        </label>
        <div className="kbSelectWrap">
          <select
            aria-label="Team member"
            value={member}
            onChange={(e) => change({ ...filters, member: e.target.value })}
          >
            <option value="">Everyone</option>
            {people.map((person) => (
              <option key={person.id} value={person.id}>
                {person.name}
              </option>
            ))}
          </select>
          <ChevronDown className="kbSelectChevron" size={14} aria-hidden />
        </div>
        <div className="kbSelectWrap">
          <select
            aria-label="Column"
            value={lane}
            onChange={(e) => change({ ...filters, lane: e.target.value })}
          >
            <option value="">All columns</option>
            {lanes.map(([label]) => (
              <option key={label}>{label}</option>
            ))}
          </select>
          <ChevronDown className="kbSelectChevron" size={14} aria-hidden />
        </div>
        <span role="status">
          {count} {count === 1 ? "assignment" : "assignments"}
        </span>
        {(query || member || lane) && (
          <button type="button" onClick={() => change(emptyFilters)}>
            Clear filters
          </button>
        )}
      </div>
      <div className="kbSummary" role="group" aria-label="Filter by column">
        {lanes.map(([label]) => {
          const active = lane === label;
          const total = counts.get(label) ?? 0;
          const action = active ? "Clear column filter" : "Show only this column";
          return (
            <button
              key={label}
              type="button"
              aria-pressed={active}
              title={`${label}: ${total} matching assignment${total === 1 ? "" : "s"}. ${action}`}
              onClick={() => change({ ...filters, lane: active ? "" : label })}
            >
              {label} <strong>{total}</strong>
            </button>
          );
        })}
      </div>
      {!count ? (
        <p className="pause">
          {projects.length
            ? "No matching assignments. Try another name or clear the filters."
            : "Start a project to see its first assignment here."}
        </p>
      ) : (
        <div className="kbGrid" data-single={!!lane}>
          {lanes.map(([label, Icon]) => {
            if (lane && label !== lane) return null;
            const group = cards.filter((c) => c.lane === label);
            return (
              <section
                className="kbLane"
                key={label}
                data-stage={label}
                aria-label={label}
              >
                <h3>
                  <Icon size={16} aria-hidden />
                  {label}
                  <span>{group.length}</span>
                </h3>
                {!group.length && <div className="kbEmpty">No assignments</div>}
                {group.map(({ p, task, title, detail, owner, meta }) => {
                  const responsible = meta.responsibleId
                    ? people.find((person) => person.id === meta.responsibleId)
                    : undefined;
                  const isOwnerAction = owner === "Owner";
                  const showAction =
                    !!meta.nextAction &&
                    !sameCue(meta.nextAction, detail) &&
                    !(
                      meta.nextAction === "Waiting for capacity" &&
                      detail === "Waiting for provider capacity"
                    ) &&
                    !(
                      meta.nextAction.startsWith("Auto-recovering") &&
                      detail.startsWith("Retrying automatically")
                    );
                  const showDependency =
                    !!meta.dependency &&
                    !sameCue(meta.dependency, detail) &&
                    !(
                      showAction &&
                      meta.nextAction?.includes("return") &&
                      meta.dependency.includes("return")
                    );
                  return (
                    <button
                      type="button"
                      className="kbCard"
                      key={p.id}
                      onClick={() =>
                        open(
                          p.moduleSuccessor &&
                            label === "Closed" &&
                            projects.some((x) => x.id === p.moduleSuccessor)
                            ? p.moduleSuccessor
                            : p.id,
                        )
                      }
                      title={title}
                    >
                      <span className="kbMeta">
                        <span className="kbMetaLeft">
                          {meta.department && (
                            <span className="kbDept">{meta.department}</span>
                          )}
                          <span>
                            {p.ongoing
                              ? "Assignment " + p.ongoing.slot
                              : task
                                ? "Task " + p.tickets.length
                                : "Planning"}
                          </span>
                        </span>
                        <ArrowUpRight size={15} aria-hidden />
                      </span>
                      <strong>{workTitle(title)}</strong>
                      <span
                        className="kbPerson"
                        data-owner={isOwnerAction || undefined}
                      >
                        {!isOwnerAction && responsible ? (
                          <Face index={responsible.portrait} />
                        ) : (
                          <span className="kbOwnerIcon" aria-hidden>
                            <UserRound size={15} />
                          </span>
                        )}
                        <span>
                          {isOwnerAction
                            ? "Owner"
                            : (responsible?.name ?? owner)}
                        </span>
                      </span>
                      {meta.writerName && (
                        <span className="kbWriter">
                          Writer: {meta.writerName}
                        </span>
                      )}
                      <span className="kbDetail">{detail}</span>
                      {showDependency && (
                        <span className="kbCue">{meta.dependency}</span>
                      )}
                      {showAction && (
                        <span className="kbAction">{meta.nextAction}</span>
                      )}
                      <span className="kbFooter">
                        <span>{meta.runsLabel}</span>
                        {meta.evidence && (
                          <span className="kbEvidence">{meta.evidence}</span>
                        )}
                        {(p.overdue || p.lateTasks > 0) && <b>Overdue</b>}
                      </span>
                    </button>
                  );
                })}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
