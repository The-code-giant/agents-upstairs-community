import { useRef, useState } from "react";
import {
  ArrowUpRight,
  ChevronDown,
  MessageCircleQuestion,
  LockKeyhole,
  ClipboardCheck,
  Search,
  X,
} from "lucide-react";
import type { AssignmentInfo } from "./officeDecisions";
import type { View } from "../office/presence";

import "./officeRequests.css";

export function OfficeRequests({
  assignments,
  work,
  v,
  pick,
  current,
}: {
  assignments: AssignmentInfo[];
  work: (id: string) => void;
  v: View;
  pick: (person: string, token: string) => void;
  current?: string;
}) {
  const [expanded, show] = useState(false);
  const [filter, setFilter] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const anchor = useRef<HTMLButtonElement>(null);
  const rows = assignments.flatMap((item) => {
    if (!item.request || !item.label) return [];
    const index = v.roster.findIndex((e) => e.id === item.person);
    const employee = v.roster[index];
    return [
      {
        id: item.person,
        employee,
        index,
        token: item.request,
        goal: item.goal,
        question: !!item.question,
        kind: item.label,
        project: item.id,
        work: !!item.workReason,
      },
    ];
  });
  if (!rows.length) return null;
  const terms = filter.trim().toLowerCase().split(/\s+/);
  const matches = rows.filter((row) => {
    const fields = [row.goal, row.kind];
    if (row.employee)
      fields.push(
        row.employee.name,
        row.employee.role,
        row.employee.specialty || "",
      );
    const text = fields.join(" ").toLowerCase();
    const numbers: string[] = text.match(/\d+/g) ?? [];
    return terms.every((term) =>
      /^\d+$/.test(term) ? numbers.includes(term) : text.includes(term),
    );
  });
  const clear = () => {
    setFilter("");
    search.current?.focus();
  };
  const first = rows.find((row) => row.token === current) ?? rows[0];
  const close = () => {
    setFilter("");
    show(false);
    anchor.current?.focus();
  };
  return (
    <section
      className="officeRequests"
      aria-label="Pending office requests"
      onKeyDown={(e) => {
        if (e.key === "Escape" && expanded) {
          e.stopPropagation();
          e.preventDefault();
          if (filter) clear();
          else close();
        }
      }}
    >
      <button
        type="button"
        className="officeQueueHead"
        ref={anchor}
        aria-expanded={expanded}
        aria-controls="officeQueue"
        onClick={() => (expanded ? close() : show(true))}
      >
        <MessageCircleQuestion size={18} />
        <strong>
          {rows.length === 1
            ? "1 request needs you"
            : rows.length + " requests need you"}
        </strong>
        <span>
          {filter.trim()
            ? "Filtered requests"
            : (first.employee?.name ?? "Former employee") + " · " + first.goal}
        </span>
        <ChevronDown size={17} />
      </button>
      <div id="officeQueue" hidden={!expanded}>
        {(rows.length > 3 || filter) && (
          <div className="queueFilter">
            <label>
              <Search size={16} aria-hidden />
              <input
                ref={search}
                type="search"
                autoComplete="off"
                maxLength={120}
                aria-label="Filter pending requests"
                placeholder="Name, role or task"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
              />
            </label>
            {filter && (
              <button
                aria-label="Clear request filter"
                onClick={clear}
                type="button"
              >
                <X size={16} />
              </button>
            )}
            <output aria-live="polite">
              {matches.length} of {rows.length}
            </output>
          </div>
        )}
        {!matches.length && (
          <p>No matches. Try another name or clear the filter.</p>
        )}
        {matches.map((row) => (
          <button
            key={row.token}
            type="button"
            disabled={!row.employee}
            aria-current={row.token === current ? "true" : undefined}
            onClick={() => {
              setFilter("");
              show(false);
              if (row.work) work(row.project);
              else pick(row.id, row.token);
            }}
          >
            {row.work ? (
              <ClipboardCheck size={19} />
            ) : row.question ? (
              <MessageCircleQuestion size={19} />
            ) : (
              <LockKeyhole size={19} />
            )}
            <span>
              <strong>{row.goal}</strong>
              {row.work && <small className="reason">{row.kind}</small>}
              <small>
                {row.employee
                  ? row.employee.name +
                    " · " +
                    (row.employee.specialty || row.employee.role) +
                    " · Floor " +
                    (1 + Math.floor(row.index / 12))
                  : "Employee unavailable · Check this project in Work"}
              </small>
            </span>
            <span>{!row.employee ? "Waiting" : row.work ? "Work" : row.kind}</span>
            <ArrowUpRight size={16} />
          </button>
        ))}
      </div>
    </section>
  );
}
