import { useState } from "react";
import { ChevronLeft, ChevronRight, MessageCircle } from "lucide-react";
import { roleDisplayTitle } from "../team/roleLabels";
import { Face } from "./Face";
import { Actor, Pop } from "./OfficeMap";
import { scenes } from "./scenes";
import type { AssignmentInfo } from "./OfficeDesk";
import type { View } from "./presence";
import "./building.css";

export function OfficeBuilding({
  v,
  beat,
  page,
  floorsView,
  selected,
  assignments,
  activeRequest,
  talk,
  review,
  project,goFloor,
}: {
  v: View;
  beat: number;
  page: number;
  floorsView: boolean;
  selected: string;
  assignments: AssignmentInfo[];
  activeRequest?: string;
  talk: (id: string) => void;
  review: (id: string, token: string) => void;
  project:(id:string)=>void;
  goFloor: (n: number) => void;
}) {
  const [offset, setOffset] = useState<number>();
  const [drawer, show] = useState<{label:string; token?:string}>();
  const open = drawer?.label;
  const [walking, walk] = useState<Set<string>>(() => new Set());
  function moving(id: string, value: boolean) {
    walk((old) => {
      if (old.has(id) === value) return old;
      const next = new Set(old);
      if (value) next.add(id);
      else next.delete(id);
      return next;
    });
  }
  // Keep the established twelve-person floor numbering even in the building view.
  const floors = Math.ceil(v.roster.length / 12);
  const entries = Array.from({ length: floors }, (_, n) => {
    const roster = v.roster.slice(n * 12, n * 12 + 12);
    return scenes({ ...v, roster }, beat, walking).map((place, i) => {
      const p = roster[i];
      const dept =
        v.reporting?.find((x) => x.id === p.id)?.department ||
        (p.role === "Manager" ? "Leadership" : "General");
      const asks = assignments.filter(
        (x) =>
          !v.paused &&
          x.person === p.id &&
          x.request &&
          v.projects.some(
            (t) => t.id === x.id && !["Canceled", "Complete"].includes(t.state),
          ),
      );
      return { p, dept, place, asks, floor: n };
    });
  }).flat();
  const groups = new Map<string, typeof entries>();
  for (const e of entries) {
    const key = floorsView ? "Floor " + (e.floor + 1) : e.dept;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(e);
  }
  const keys = [...groups.keys()];
  const step = floorsView ? 3 : 4;
  const focus = entries.find((e) => e.p.id === selected);
  const initial = floorsView
    ? page
    : Math.max(0, keys.indexOf(focus?.dept ?? ""));
  const pages = Math.ceil(keys.length / step);
  const index = Math.min(pages - 1, offset ?? Math.floor(initial / step));
  const visible = keys.slice(index * step, (index + 1) * step);
  if (floorsView) visible.reverse();
  const members = open ? groups.get(open) : undefined;
  const requests = (rows: typeof entries) => rows.flatMap(({p,asks}) =>
    asks.map(ask => ({ p, ask })));
  const current = members && requests(members).find(({ask}) => ask.request === drawer?.token);
  const wide = visible.length <= 3;
  const close = () => show(undefined);
  return (
    <>
      <div
        className={"buildingGrid " + (wide ? "stacked" : "cutaway")}
        data-count={visible.length}
        data-layout={floorsView ? "floors" : "departments"}
      >
        {visible.map((label, i) => {
          const rows = groups.get(label)!;
          const waiting = rows.reduce((s, e) => s + e.asks.length, 0);
          const capacity = [0, 4, 6, 8, 4][visible.length];
          const actors = rows.slice(0, capacity);
          // Keep roster order in the directory. Offset the seats on successive
          // floors so repeating portrait sets do not form vertical columns.
          if (floorsView)
            actors.push(
              ...actors.splice(0, (rows[0].floor * 3) % actors.length),
            );
          if (rows.length > capacity) {
            const chosen = rows.find((e) => e.p.id === selected);
            if (chosen && !actors.includes(chosen))
              actors[actors.length - 1] = chosen;
          }
          const summary = floorsView
            ? [...new Set(rows.map((e) => e.dept))].join(" · ")
            : "";
          const active = floorsView
            ? rows[0].floor === page
            : rows.some((e) => e.p.id === selected);
          return (
            <section
              key={label}
              className="buildingRoom"
              data-active={active}
              data-open={label === open}
              style={{
                backgroundPosition: wide
                  ? "50% " + i * 50 + "%"
                  : (i % 2) * 100 + "% " + (i > 1 ? 100 : 0) + "%",
              }}
            >
              <button
                className="roomAccess"
                aria-haspopup="dialog"
                onClick={() => {
                  const pending = requests(rows);
                  const tokens = new Set(pending.map(x => x.ask.request));
                  const token = activeRequest && tokens.has(activeRequest) ? activeRequest :
                    assignments.find(x => x.request && tokens.has(x.request))?.request;
                  show({label, token});
                }}
                title={
                  label + " · " + rows.length + (summary ? " · " + summary : "")
                }
                aria-label={
                  "View " +
                  label +
                  " · " +
                  rows.length +
                  (rows.length === 1 ? " person" : " people") +
                  (waiting ? " · " + waiting + " waiting" : "")
                }
              >
                <span className="roomSign">
                  <strong>{label}</strong> · {rows.length}
                  {waiting > 0 && <b>{waiting} waiting</b>}
                </span>
                {summary && <span className="roomTeams">{summary}</span>}
              </button>
              {actors.map(({ p, place, asks }, k) => {
                const x = wide
                  ? 32 + (59 * (k + 0.5)) / actors.length
                  : 5 + (90 * (k + 0.5)) / actors.length;
                const seated = ["work", "nap", "lunch"].includes(place.pose);
                const y = 80 + ((k + i) % 2) * 7 + (seated ? 5 : 0);
                const peer = actors.findIndex((e) => e.p.name === place.peer);
                const face =
                  peer >= 0
                    ? peer > k
                      ? 1
                      : -1
                    : x > (wide ? 61 : 50)
                      ? -1
                      : 1;
                const scene = {
                  ...place,
                  ...(place.ambient && place.peer && peer < 0
                    ? { pose: "stand" as const, action: place.status }
                    : {}),
                  face,
                  ...(asks.length
                    ? { pose: "wait" as const, action: "Waiting for you" }
                    : {}),
                };
                return (
                  <Actor
                    key={p.id}
                    p={p}
                    i={p.portrait}
                    place={scene}
                    x={x}
                    y={y}
                    studio
                    direct
                    height={[0, 45, 55, 65, 54][visible.length]}
                    inspect={() => talk(p.id)}
                    still={v.paused}
                    moving={moving}
                    walking={walking.has(p.id)}
                  />
                );
              })}
            </section>
          );
        })}
      </div>
      {pages > 1 && (
        <div
          role="group"
          className="buildingPages"
          aria-label={floorsView ? "Building floors" : "Department pages"}
        >
          <button
            aria-label="Previous rooms"
            disabled={!index}
            onClick={() =>
              floorsView ? goFloor((index - 1) * step) : setOffset(index - 1)
            }
          >
            <ChevronLeft size={17} />
          </button>
          <span aria-live="polite">
            {index * step + 1}–{Math.min((index + 1) * step, keys.length)} of{" "}
            {keys.length}
          </span>
          <button
            aria-label="Next rooms"
            disabled={index === pages - 1}
            onClick={() =>
              floorsView ? goFloor((index + 1) * step) : setOffset(index + 1)
            }
          >
            <ChevronRight size={17} />
          </button>
        </div>
      )}
      {open && (
        <Pop drawer title={open} close={close}>
          {!members ? (
            <p role="status">
              This group has changed. Close to see the latest team.
            </p>
          ) : (
            <>
              {drawer?.token && (current ? (
                <section className="roomDecision" aria-label="Selected request">
                  <div className="roomOwner">
                    <Face index={current.p.portrait}/>
                    <div><h3>{current.p.name}</h3><small>{current.p.specialty || current.p.role}</small></div>
                  </div>
                  <div className="roomNeed">
                    <h3>{current.ask.goal}</h3>
                    <span>Waiting on you</span>
                    <p>{current.ask.workReason || current.ask.question || "Review the document before sharing it."}</p>
                    {current.ask.reportMonth && <strong>Report · {current.ask.reportMonth}</strong>}
                  </div>
                  <button className="primary" onClick={() => {
                    close();
                    if(current.ask.workReason) project(current.ask.id); else review(current.p.id, current.ask.request!);
                  }}>{current.ask.workReason?"Open in Work":"Review in Focus"}</button>
                  <button onClick={() => { close(); talk(current.p.id); }}>Message {current.p.name}</button>
                </section>
              ) : <p role="status">This request changed or is unavailable. Check the current list below.</p>)}
              <details className="roomDirectory" open={!current}>
                <summary>{members.length === 1 ? "View team member" : "View all " + members.length + " people"}</summary>
              {members.map(({ p, place, dept, floor, asks }) => (
                <div key={p.id} className="buildingMember">
                  <button
                    aria-label={"Message " + p.name}
                    onClick={() => {
                      close();
                      talk(p.id);
                    }}
                  >
                    <Face index={p.portrait} />
                    <span>
                      <strong>{p.name}</strong>
                      <small>
                        {roleDisplayTitle(p, {
                          department: dept,
                          reporting: v.reporting,
                        })}{" "}
                        · {floorsView ? dept : "Floor " + (floor + 1)}
                      </small>
                      <small>
                        {asks.length ? "Waiting for you" : place.status}
                      </small>
                    </span>
                    <MessageCircle size={18} />
                  </button>
                  {asks.map((a) => (
                    <button
                      key={a.id}
                      className="roomReview"
                      onClick={() => {
                        close();
                        if(a.workReason)project(a.id);else review(p.id, a.request!);
                      }}
                    >
                      {a.workReason??"Review"} · {a.goal}
                    </button>
                  ))}
                </div>
              ))}
              </details>
            </>
          )}
        </Pop>
      )}
    </>
  );
}
