import { useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, ChevronDown, UsersRound } from "lucide-react";
import type { OfficeService } from "../../server/operations/officeService";
import type { Seat } from "../../server/team/organization";
import { roleDisplayTitle } from "./roleLabels";
import { Face } from "../office/Face";
import "./departmentBoard.css";

type Desk = ReturnType<OfficeService["view"]>;
type Person = Desk["people"][number];

export function DepartmentBoard({
  data,
  rows = data.seats,
  groups,
  inspect,
  hire,
  supervisor,
  proposed,
  status,
  reorder,
}: {
  data: Desk;
  rows?: Seat[];
  groups?: string[];
  hire?: (department: string) => void;
  inspect?: (name: string) => void;
  supervisor?: { selected: string; choose: (name: string) => void };
  proposed?: { index: number; select: (index: number) => void };
  status?: (p: Person) => string;
  reorder?: (department: string, delta: -1 | 1) => void;
}) {
  const [expanded, expand] = useState(new Set<string>());
  const [collapsed, collapse] = useState(new Set<string>());
  const boardRef = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef<{
    department: string;
    direction: "earlier" | "later";
  } | null>(null);
  function toggle(list: Set<string>, name: string) {
    const next = new Set(list);
    if (!next.delete(name)) next.add(name);
    return next;
  }
  const boss = data.people.find((p) => p.role === "Manager")!;
  const departments = groups
    ? [...groups]
    : [...new Set([...data.departments, ...rows.map((s) => s.department)])];
  const hires = proposed ? rows.slice(data.seats.length) : [];
  const selected = proposed && hires[proposed.index];
  if (selected)
    departments.sort(
      (a, b) =>
        Number(b === selected.department) - Number(a === selected.department),
    );
  const canReorder = Boolean(
    reorder && !proposed && !supervisor && departments.length > 1,
  );
  const orderKey = departments.join("\0");
  useLayoutEffect(() => {
    if (!canReorder) {
      pendingFocus.current = null;
      return;
    }
    const target = pendingFocus.current;
    if (!target) return;
    pendingFocus.current = null;
    const root = boardRef.current;
    if (!root) return;
    const controls = Array.from(
      root.querySelectorAll<HTMLButtonElement>("button.unitMove"),
    );
    const nextButton =
      controls.find(
        (btn) =>
          btn.dataset.department === target.department &&
          btn.dataset.direction === target.direction &&
          !btn.disabled,
      ) ??
      controls.find(
        (btn) => btn.dataset.department === target.department && !btn.disabled,
      ) ??
      Array.from(
        root.querySelectorAll<HTMLButtonElement>("button.unitToggle"),
      ).find((btn) => btn.dataset.department === target.department);
    if (nextButton) {
      nextButton.focus();
      nextButton.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }, [orderKey, canReorder]);
  function move(department: string, index: number, delta: -1 | 1) {
    if (!canReorder || !reorder) return;
    const nextIndex = index + delta;
    if (nextIndex < 0 || nextIndex >= departments.length) return;
    const atStart = delta === -1 && nextIndex === 0;
    const atEnd = delta === 1 && nextIndex === departments.length - 1;
    pendingFocus.current = {
      department,
      direction: atStart
        ? "later"
        : atEnd
          ? "earlier"
          : delta === -1
            ? "earlier"
            : "later",
    };
    reorder(department, delta);
  }
  function tile(p: Person, s?: Seat) {
    const state = status?.(p);
    const content = (
      <>
        <Face index={p.portrait} />
        <span>
          <b>{p.name}</b>
          <span>
            {roleDisplayTitle(p, {
              department: s?.department,
              departmentLeads: data.departmentLeads,
              seats: rows,
              includeSpecialty: !!s,
            })}
          </span>
          <small>Reports to {s?.lead || "you"}</small>
          {state && <em data-state={state}>{state}</em>}
        </span>
      </>
    );
    if (supervisor)
      return (
        <button
          key={p.id}
          className="unitPerson"
          aria-description="Choose as supervisor"
          aria-pressed={supervisor.selected === p.name}
          onClick={() => supervisor.choose(p.name)}
        >
          {content}
        </button>
      );
    return inspect ? (
      <button
        key={p.id}
        className="unitPerson"
        onClick={() => inspect(p.name)}
        aria-label={"Inspect " + p.name + " · Reports to " + (s?.lead || "you")}
      >
        {content}
      </button>
    ) : (
      <div key={p.id} className="unitPerson">
        {content}
      </div>
    );
  }
  return (
    <div className="unitBoard" ref={boardRef}>
      <div className="unitManager">{tile(boss)}</div>
      {departments.length === 0 ? (
        <p>Add a department to start organizing your team.</p>
      ) : (
        <div
          className="unitGrid"
          style={{ maxWidth: Math.min(4, departments.length) * 320 }}
        >
          {departments.map((d, index) => {
            const seats = rows.filter((s) => s.department === d);
            const label = d || "No department";
            if (proposed)
              seats.sort(
                (a, b) =>
                  Number(b === selected) - Number(a === selected) ||
                  Number(hires.includes(b)) - Number(hires.includes(a)),
              );
            const lead = data.people.find(
              (p) => p.id === data.departmentLeads[d]?.person,
            );
            return (
              <div key={d} className="unitColumn" data-department={d}>
                <div className="unitHeader">
                  <button
                    type="button"
                    className="unitToggle"
                    data-department={d}
                    aria-expanded={!collapsed.has(d)}
                    onClick={() => collapse(toggle(collapsed, d))}
                  >
                    <UsersRound size={17} aria-hidden />
                    <span>
                      {label} · {seats.length}
                    </span>
                    <ChevronDown size={16} aria-hidden />
                  </button>
                  {canReorder && (
                    <div
                      className="unitOrder"
                      role="group"
                      aria-label={"Reorder " + label}
                    >
                      <button
                        type="button"
                        className="unitMove"
                        data-department={d}
                        data-direction="earlier"
                        disabled={index === 0}
                        aria-label={"Move " + label + " earlier"}
                        title={"Move " + label + " earlier"}
                        onClick={() => move(d, index, -1)}
                      >
                        <ArrowLeft size={15} aria-hidden />
                      </button>
                      <button
                        type="button"
                        className="unitMove"
                        data-department={d}
                        data-direction="later"
                        disabled={index === departments.length - 1}
                        aria-label={"Move " + label + " later"}
                        title={"Move " + label + " later"}
                        onClick={() => move(d, index, 1)}
                      >
                        <ArrowRight size={15} aria-hidden />
                      </button>
                    </div>
                  )}
                </div>
                {!collapsed.has(d) && (
                  <>
                    {lead && seats.some((s) => s.name === lead.name) && (
                      <small>Department lead · {lead.name}</small>
                    )}
                    {!seats.length && <small>No members yet</small>}
                    {seats
                      .slice(0, expanded.has(d) ? undefined : 2)
                      .map((s) => {
                        const i = hires.indexOf(s);
                        if (proposed && i >= 0)
                          return (
                            <button
                              key={"new-" + i}
                              className="unitPerson pendingHire"
                              aria-description="Inspect this proposed hire"
                              aria-pressed={i === proposed.index}
                              onClick={() => proposed.select(i)}
                            >
                              <Face
                                index={
                                  data.people.length + data.former.length + i
                                }
                              />
                              <span>
                                <b>{s.name}</b>
                                <span>{s.specialty}</span>
                                <small>Reports to {s.lead}</small>
                                <em>Proposed</em>
                              </span>
                            </button>
                          );
                        const p = data.people.find((x) => x.name === s.name);
                        return p && tile(p, s);
                      })}
                    {seats.length > 2 && (
                      <button
                        className="unitMore"
                        aria-label={
                          (expanded.has(d)
                            ? "Show fewer in "
                            : "Show all in ") + label
                        }
                        aria-expanded={expanded.has(d)}
                        onClick={() => expand(toggle(expanded, d))}
                      >
                        {expanded.has(d)
                          ? "Show fewer"
                          : "+ " + (seats.length - 2) + " more"}
                      </button>
                    )}
                    {hire && d && <button className="unitHire" aria-label={"Hire in " + d} onClick={()=>hire(d)}>+ Hire here</button>}
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
