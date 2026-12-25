import { useMapCamera } from "./useMapCamera";
import { visitManager } from "../app/routes";
import type { Office } from "../contracts";
import type { AssignmentInfo } from "../operations/officeDecisions";
import { visitWork } from "../projects/workLinks";
import {
  useLayoutEffect,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type CSSProperties,
} from "react";
import {
  Cat,
  Laptop,
  MessageCircle,
  Clock3,
  Moon,
  Utensils,
  ClipboardCheck,
  Ear,
  Minus,
  Plus,
  RotateCcw,
  X,
  ArrowUpRight,
  Palette,
} from "lucide-react";
import { rooms, type Room, type Spot, route, zones } from "../../sdk/office";
import type { View } from "./presence";
import { scenes, type Scene } from "./scenes";
import "./life.css";
const symbols = {
  stand: null,
  work: Laptop,
  talk: MessageCircle,
  listen: Ear,
  nap: Moon,
  lunch: Utensils,
  review: ClipboardCheck,
  wait: Clock3,
};
import { skills } from "../team/specialties";
import { ThemePanel, ThemedArt } from "../app/ThemePanel";
import "./map.css";
// Joint anchors in the original 256 x 512 atlas cells. The seam passes
// between the trouser legs, then between the shoes at ankle height.
const joints = [
  [164, 155, 142, 283],
  [169, 156, 140, 238],
  [152, 130, 120, 250],
  [141, 129, 116, 265],
  [142, 123, 108, 283],
  [135, 118, 110, 250],
  [161, 147, 128, 245],
  [151, 140, 120, 286],
  [140, 130, 123, 265],
  [134, 125, 106, 259],
  [130, 123, 104, 246],
  [133, 121, 104, 289],
];
function PaintedFigure({ i, face }: { i: number; face: number }) {
  const [hip, knee, ankle, waist] = joints[i];
  const texture = {
    backgroundPosition: (i % 6) * 20 + "% " + (i >= 6 ? 100 : 0) + "%",
  };
  const path =
    hip / 2.56 +
    "% " +
    (waist - 12) / 5.12 +
    "%," +
    knee / 2.56 +
    "% 72%," +
    ankle / 2.56 +
    "% 89%," +
    ankle / 2.56 +
    "% 100%";
  return (
    <span
      className="figure"
      aria-hidden="true"
      style={{ transform: "scaleX(var(--face," + face + "))" }}
    >
      <i className="restPose" style={texture} />
      <span className="stride">
        {[1, -1].map((side) => {
          const edge = side === 1 ? "100%" : "0%";
          const clip =
            "polygon(" +
            edge +
            " " +
            (waist - 12) / 5.12 +
            "%," +
            path +
            "," +
            edge +
            " 100%)";
          return (
            <span
              key={side}
              className={side === 1 ? "limb far" : "limb near"}
              style={{
                transformOrigin:
                  (hip + side * 24) / 2.56 + "% " + waist / 5.12 + "%",
              }}
            >
              <span style={{ clipPath: "inset(0 0 26% 0)" }}>
                <i style={{ ...texture, clipPath: clip }} />
              </span>
              <span
                className="calf"
                style={{ transformOrigin: (knee + side * 26) / 2.56 + "% 72%" }}
              >
                <span style={{ clipPath: "inset(70% 0 0 0)" }}>
                  <i style={{ ...texture, clipPath: clip }} />
                </span>
              </span>
            </span>
          );
        })}
        <i
          style={{
            ...texture,
            clipPath: "inset(0 0 " + (100 - waist / 5.12) + "% 0)",
          }}
        />
      </span>
    </span>
  );
}
export function Actor({
  p,
  i,
  place,
  x,
  y,
  height,
  studio,
  inspect,
  still,
  direct,
  moving,
  walking,
}: {
  p: View["roster"][number];
  i: number;
  place: Scene;
  x: number;
  y: number;
  height: number;
  studio: boolean;
  inspect: () => void;
  still: boolean;
  direct?: boolean;
  moving: (id: string, value: boolean) => void;
  walking: boolean;
}) {
  const Icon = symbols[place.pose];
  const el = useRef<HTMLButtonElement>(null),
    position = useRef({ x, y, room: place.room });
  useLayoutEffect(() => {
    const node = el.current!,
      start = position.current;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    const points = studio
      ? start.x === x && start.y === y ? [start] : [start, { x, y }]
      : route(start, { x, y });
    let frame = 0;
    const reset = () => {
      moving(p.id, false);
      node.classList.remove("walking");
      node.style.removeProperty("--face");
      node.style.removeProperty("--step");
      node.style.removeProperty("--swing");
    };
    const draw = (px: number, py: number) => {
      node.style.left = px + "%";
      node.style.top = py + "%";
      node.style.zIndex = String(Math.round(py * 10));
      position.current = {
        x: px,
        y: py,
        room: px === x && py === y ? place.room : 5,
      };
    };
    const finish = () => {
      cancelAnimationFrame(frame);
      draw(x, y);
      reset();
    };
    if (still || reduced.matches || points.length < 2) {
      finish();
      return;
    }
    const lengths = points
      .slice(1)
      .map((p, i) => Math.hypot(p.x - points[i].x, (p.y - points[i].y) / 1.5));
    const total = lengths.reduce((a, b) => a + b, 0);
    const cycles = Math.max(1, Math.round(total / (studio ? 13 : 7)));
    const duration = Math.max(650, cycles * 785);
    const begin = performance.now() + (i % 3) * 110;
    moving(p.id, true);
    node.classList.add("walking");
    node.style.setProperty("--step", duration / cycles + "ms");
    draw(start.x, start.y);
    function travel(now: number) {
      const t = Math.max(0, (now - begin) / duration);
      if (t >= 1 || reduced.matches) {
        finish();
        return;
      }
      // Blend into and out of a steady stride over the first and last 250 ms.
      const ramp = Math.min(0.24, 250 / duration);
      const velocity = Math.min(1, t / ramp, (1 - t) / ramp);
      const progress =
        (t < ramp
          ? (t * t) / (2 * ramp)
          : t > 1 - ramp
            ? 1 - ramp - (1 - t) ** 2 / (2 * ramp)
            : t - ramp / 2) /
        (1 - ramp);
      let distance = total * progress,
        index = 0;
      while (index < lengths.length - 1 && distance > lengths[index])
        distance -= lengths[index++];
      const a = points[index],
        b = points[index + 1],
        s = distance / lengths[index];
      const direction = (b.x - a.x) / lengths[index];
      node.style.setProperty(
        "--swing",
        String(velocity * (0.59 + 0.41 * Math.abs(direction))),
      );
      if (Math.abs(direction) > 0.22)
        node.style.setProperty("--face", b.x > a.x ? "1" : "-1");
      draw(a.x + (b.x - a.x) * s, a.y + (b.y - a.y) * s);
      frame = requestAnimationFrame(travel);
    }
    frame = requestAnimationFrame(travel);
    return () => {
      cancelAnimationFrame(frame);
      reset();
    };
  }, [x, y, place.room, still, studio]);
  return (
    <button
      ref={el}
      data-portrait={p.portrait}
      className={
        "colleague pose-" +
        place.pose +
        (walking ? " walking" : "") +
        (place.busy ? " occupied" : "") +
        (place.status === "Handed off" ? " passing" : "")
      }
      style={
        {
          left: x + "%",
          top: y + "%",
          height: height + "%",
          width: height / 3 + "%",
          zIndex: Math.round(y * 10),
          "--look": place.face,
          "--tempo": 2.3 + ((i * 7) % 13) * 0.13 + "s",
          "--sprite": (i % 6) * 20 + "% " + (i >= 6 ? 100 : 0) + "%",
        } as CSSProperties
      }
      aria-label={(direct ? "Chat with " : "Inspect ") + p.name}
      data-room={rooms[place.room][0]}
      data-pose={place.pose}
      aria-description={place.status + " · " + place.action}
      title={
        p.name +
        " · " +
        (walking ? "Walking to " + rooms[place.room][0] : place.action)
      }
      onClick={inspect}
    >
      <span aria-hidden="true" className="badgeName">
        {p.name} · <span className="atRest">{place.action}</span>
        <span className="enRoute">Walking to {rooms[place.room][0]}</span>
      </span>
      {Icon && (
        <span className="mood" aria-hidden="true">
          <Icon />
        </span>
      )}
      {["work", "nap", "lunch", "talk"].includes(place.pose) && (
        <span className="lifePose" aria-hidden="true">
          <span className="lower" />
          <span className="upper" />
        </span>
      )}

      <PaintedFigure i={i} face={place.face} />
    </button>
  );
}
export function Pop({
  drawer = false,
  title,
  close,
  children,
}: {
  drawer?: boolean;
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const d = ref.current!;
    const previous = document.activeElement;
    if (!d.open) d.showModal();
    const desk = drawer && document.getElementById("officeDesk");
    const position = () => {
      if (!desk) return;
      const rect = desk.getBoundingClientRect();
      const width = Math.min(580,Math.max(354,rect.width));
      const top = Math.max(14,Math.min(rect.top,innerHeight - 540));
      const right = rect.width ? Math.max(12,innerWidth - rect.right) : 18;
      d.style.setProperty("--drawer-edge",right+"px");
      d.style.setProperty("--drawer-top",top+"px");
      d.style.setProperty("--drawer-width",width+"px");
      d.style.setProperty("--drawer-height",Math.min(innerHeight-top-16,Math.max(510,rect.bottom-top))+"px");
    };
    const observer = new ResizeObserver(position);
    if (desk) {
      observer.observe(desk);
      window.addEventListener("resize",position);
      position();
    }
    return () => {
      observer.disconnect();
      window.removeEventListener("resize",position);
      d.close();
      const launcher =
        previous instanceof HTMLElement && previous.isConnected && previous !== document.body
          ? previous
          : document.querySelector<HTMLElement>(".panOffice");
      launcher?.focus({ preventScroll: true });
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={drawer ? "roomCard roomDrawer" : "roomCard"}
      aria-label={title}
      onCancel={(event) => { event.preventDefault(); close(); }}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
    >
      <div>
        <div className="top">
          <h2>{title}</h2>
          <button aria-label="Close" onClick={close}>
            <X />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}
// Positions are foot anchors in percentages of the 3:2 studio. Each
// employee has a clear lane even when a new task interrupts a walk.
function studioPlace(places: Scene[], names: string[], index: number) {
  const a = places[index];
  const lanes = [[48], [35, 65], [46, 73, 17], [39, 60, 15, 84]][places.length - 1];
  const edge = index >= 2;
  const peer = a.peer ? names.indexOf(a.peer) : -1;
  const face = lanes[index] < (peer >= 0 ? lanes[peer] : 50) ? 1 : -1;
  const seated = ["nap", "work", "lunch"].includes(a.pose);
  const x = lanes[index] + face * (seated ? -2 : peer >= 0 ? 1 : 0);
  const y = (edge ? 88 : 76) + (seated ? 6 : peer >= 0 ? -5 : 0);
  return { ...a, x, y, face };
}

export function OfficeMap({
  floor,
  smallTeam, building, overview,
  talk,
  v,
  office,
  assignments,
  open,
}: {
  floor: number;
  smallTeam: boolean;
  building: boolean;
  overview: (floorsView: boolean,beat:number)=>ReactNode;
  v: View;
  office: Office;
  assignments: AssignmentInfo[];
  talk: (id: string) => void;
  open: (n: number) => void;
}) {
  const [room, enter] = useState<Room>(),
    [person, inspect] = useState(""),
    [beat, tick] = useState(0),
    [theme, customize] = useState(false),
    [pet, purr] = useState(0),
    [revision, bump] = useState(0);
  const choice = "office-camera-" + office;
  const [camera, selectCamera] = useState(() => localStorage.getItem(choice));
  const [custom, setCustom] = useState(false);
  const studio = smallTeam && camera !== "teams" && (camera === "studio" || (camera !== "floor" && !custom));
  const overviewMode = camera === "teams" || (!smallTeam && camera !== "floor" && (!custom || camera === "building"));
  const floorsView = building && camera !== "teams";
  function switchCamera(next: string) {
    localStorage.setItem(choice, next);
    selectCamera(next);
    if (overviewMode && (next === "teams" || next === "building")) resize(1);
  }
  const { stage, zoom, resize } = useMapCamera(office, floor, overviewMode ? "" : studio ? "studio" : "rooms");
  const drag = useRef<{
    x: number;
    y: number;
    l: number;
    t: number;
    moving: boolean;
  } | null>(null);
  useEffect(() => {
    const timer = setInterval(() => {
      if (
        !document.hidden &&
        !matchMedia("(prefers-reduced-motion: reduce)").matches
      )
        tick((b) => b + 1);
    }, 3900);
    return () => clearInterval(timer);
  }, []);
  const [walking, setWalking] = useState<Set<string>>(() => new Set());
  function moving(id: string, value: boolean) {
    setWalking((previous) => {
      if (previous.has(id) === value) return previous;
      const next = new Set(previous);
      if (value) next.add(id);
      else next.delete(id);
      return next;
    });
  }
  const cast = scenes(v, beat, walking);
  const names = v.roster.map(p => p.name);
  // Walking hides conversation poses. It must never move the destination itself.
  const destinations = studio && walking.size ? scenes(v, beat) : cast;
  const places = studio ? cast.map((scene, i) => {
    const {x,y,face}=studioPlace(destinations,names,i);
    return {...scene,x,y,face};
  }) : cast;
  const member = v.roster.findIndex((p) => p.id === person);
  const close = () => {
    enter(undefined);
    inspect("");
    customize(false);
  };
  const people = places.map((a, i) => ({ ...a, i, p: v.roster[i] }));
  const here = people.filter((a) => a.room === room);
  const idle = people.filter((a) => a.status === "Available");
  const jump = (n: number) => {
    close();
    open(n);
    window.scrollTo(0, 0);
  };
  return (
    <>
      <div className="mapTitle">
        <h1 className="cameraTitle">Headquarters</h1>
        <div className="cameraSwitch" role="group" aria-label="Office view">
          {smallTeam && <button aria-pressed={studio} onClick={() => switchCamera("studio")}>Studio</button>}
            <button aria-pressed={overviewMode && !floorsView} onClick={() => switchCamera("teams")}>Departments</button>
            {building && <button aria-pressed={overviewMode && floorsView} onClick={() => switchCamera("building")}>Floors</button>}
          <button aria-pressed={!studio && !overviewMode} onClick={() => switchCamera("floor")}>All rooms</button>
        </div>
        <div className="mapTools">
          <button
            aria-label="Office artwork"
            title="Office artwork"
            onClick={() => customize(true)}
          >
            <Palette />
          </button>
          <button
            aria-label="Zoom out"
            disabled={zoom <= 1}
            onClick={() => resize(zoom - 0.25)}
          >
            <Minus />
          </button>
          <button aria-label={"Reset zoom · "+zoom*100+"%"} onClick={() => resize(1)}>
            {zoom === 1 ? (
              "100%"
            ) : (
              <>
                <RotateCcw />
                {zoom * 100}%
              </>
            )}
          </button>
          <button
            aria-label="Zoom in"
            disabled={zoom >= 3}
            onClick={() => resize(zoom + 0.25)}
          >
            <Plus />
          </button>
        </div>
      </div>
      <div className="mapFrame">
        <div
          className="panOffice"
          ref={stage}
          tabIndex={0}
          aria-label="Office map"
          onPointerDown={(e) => {
            drag.current = null;
            if (e.pointerType === "mouse" && e.button === 0)
              drag.current = {
                x: e.clientX,
                y: e.clientY,
                l: e.currentTarget.scrollLeft,
                t: e.currentTarget.scrollTop,
                moving: false,
              };
          }}
          onPointerMove={(e) => {
            const d = drag.current;
            if (!d || !e.buttons) return;
            const dx = d.x - e.clientX,
              dy = d.y - e.clientY;
            if (!d.moving && Math.hypot(dx, dy) > 5) {
              d.moving = true;
              e.currentTarget.setPointerCapture(e.pointerId);
            }
            if (d.moving) e.currentTarget.scrollTo(d.l + dx, d.t + dy);
          }}
          onClickCapture={(e) => {
            if (drag.current?.moving && e.detail) {
              e.stopPropagation();
              drag.current = null;
            }
          }}
        >
          <div className={overviewMode ? "officeWorld buildingWorld" : studio ? "officeWorld sharedStudio" : "officeWorld"} style={{ width: zoom * 100 + "%" }}>
            <ThemedArt office={office} revision={revision} onCustom={setCustom} />
            {overviewMode ? overview(floorsView,beat) : <>
            <div className="sunlit" aria-hidden="true" />
            {!studio && rooms.map(([label], k) => {
              const [left, top, w, h] = zones[k];
              return (
                <button
                  key={label}
                  aria-label={label}
                  className="roomZone"
                  style={{
                    left: left + "%",
                    top: top + "%",
                    width: w + "%",
                    height: h + "%",
                  }}
                  onClick={() => enter(k as Room)}
                />
              );
            })}
            <span className="coffeeSteam" />
            <span className="coffeeSteam second" />
            <button
              className="officeCat"
              aria-label="Pet the office cat"
              onClick={() => purr((x) => x + 1)}
            >
              <Cat size={16} aria-hidden="true" />
              {pet > 0 && (
                <span
                  key={pet}
                  onAnimationEnd={() => purr(0)}
                  aria-hidden="true"
                >
                  ♥
                </span>
              )}
            </button>
            {people.map(({ p, i, ...a }) => {
              const { x, y } = a;
              const height = studio ? (i >= 2 ? 56 : 47) : 17;
              return (
                <Actor
                  key={String(studio) + p.id}
                  studio={studio}
                  p={p}
                  i={p.portrait}
                  place={a}
                  x={x}
                  y={y}
                  height={height}
                  inspect={() => inspect(p.id)}
                  still={v.paused}
                  moving={moving}
                  walking={walking.has(p.id)}
                />
              );
            })}
          </>}
          </div>
        </div>
      </div>
      {people
        .filter((a) => a.status === "Handed off")
        .map((a) => (
          <div key={a.p.id} className="transfer" role="status">
            <strong>{a.p.name}</strong> handed the work to {a.recipient}.
          </div>
        ))}
      {theme && (
        <Pop title="Office artwork" close={close}>
          <ThemePanel
            office={office}
            saved={() => {
              switchCamera("floor");
              bump((n) => n + 1);
              close();
            }}
          />
        </Pop>
      )}
      {member >= 0 && (
        <Pop title={people[member].p.name} close={close}>
          {(() => {
            const a = people[member];
            const assignment = assignments.find((row) => row.id === a.projectId)?.assignment;
            const waiting = a.status === "Needs input";
            const decision = waiting && (assignment?.questionId || assignment?.sharingRequest);
            const status = decision
              ? assignment?.sharingRequest ? "Approval needed" : "Waiting for your answer"
              : waiting ? "Assignment paused" : a.status;
            return (
              <>
                <small>
                  {a.p.specialty ?? a.p.role} · {rooms[a.room][0]}
                </small>
                <section className="memberAssignment" aria-label="Work status">
                  <h3>{status}</h3>
                  {waiting && (
                    <p>{assignment?.ownerPause
                      ? "You paused this assignment. You can resume it in Work."
                      : assignment?.reason || (decision ? "Open the request in Work to respond." : "Open Work for the pause details.")}</p>
                  )}
                  {assignment?.manager && <small>Managed by {assignment.manager}</small>}
                  {assignment && <small>Runs used: {assignment.used} of {assignment.limit}</small>}
                  {a.partner && <p>{a.partner}</p>}
                  {(assignment?.task || a.detail) && (
                    <p className="memberTask">{assignment?.task || a.detail}</p>
                  )}
                </section>
                {a.projectId ? (
                  <button className="primary" onClick={() => {
                    close();
                    visitWork(office, a.projectId, undefined, false, decision ? assignment?.questionId : undefined);
                  }}>
                    {decision ? "View request" : "View assignment"} <ArrowUpRight />
                  </button>
                ) : a.detail && (
                  <button onClick={() => jump(
                    v.activities.some((j) => j.employee === a.p.id && j.goal === a.detail) ? 4 : 9,
                  )}>See assignment <ArrowUpRight /></button>
                )}
                <button className={a.detail ? "btn" : "primary"} onClick={() => {
                  sessionStorage.setItem("chat-" + office, a.p.id);
                  close();
                  talk(a.p.id);
                }}>
                  Message {a.p.name}
                </button>
                <details className="memberDetails">
                  <summary>Skills and permissions</summary>
                  <p><strong>Starter skills</strong> {skills(a.p).join(" · ")}</p>
                  <p><strong>Permissions</strong> {a.p.role === "Manager"
                    ? v.allowHiring
                      ? "Specialist hiring enabled within seat limit"
                      : "Hiring requires your approval"
                    : "Prepare internal work only"}</p>
                  <button onClick={() => jump(3)}>Manage team</button>
                </details>
              </>
            );
          })()}
        </Pop>
      )}
      {room !== undefined && (
        <Pop title={rooms[room][0]} close={close}>
          {room === 0 && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                sessionStorage.setItem(
                  "draft-" + office,
                  String(new FormData(e.currentTarget).get("goal")),
                );
                close();
                visitManager(office,"workflows");
              }}
            >
              <label>
                Brief your manager
                <textarea name="goal" minLength={8} maxLength={1200} required />
              </label>
              <button className="primary">Prepare plan</button>
            </form>
          )}
          {room === 1 && (
            <>
              <h3>Handoffs and decisions</h3>
              {v.missions.length ? (
                v.missions.slice(0, 5).map((m) => (
                  <p key={m.id}>
                    {m.objective}
                    <small>
                      {m.state} · {m.artifacts.length} of{" "}
                      {m.grant.employees.length} steps delivered
                    </small>
                  </p>
                ))
              ) : (
                <p>Shared assignments and results will appear here.</p>
              )}
              <button onClick={() => jump(6)}>
                Open decisions <ArrowUpRight />
              </button>
            </>
          )}
          {room === 2 && (
            <p>Find, import and review the sources your team can recall.</p>
          )}
          {room === 3 && (
            <>
              <h3>Recent decisions</h3>
              {v.activities
                .filter((j) => ["Accepted", "Rejected"].includes(j.state))
                .map((j) => (
                  <p key={j.event}>
                    {j.goal ?? j.event}
                    <small>{j.state}</small>
                  </p>
                ))}
              {!v.activities.some((j) =>
                ["Accepted", "Rejected"].includes(j.state),
              ) && <p>No reviewed work in recent history.</p>}
            </>
          )}
          {room === 4 && (
            <p>
              {v.roster.length} team members · Manager hiring{" "}
              {v.allowHiring ? "enabled" : "off"}. Choose specialties and review
              starter skills before adding someone.
            </p>
          )}
          {room === 5 && <h3>Everyone · {v.roster.length}</h3>}
          {room === 6 && (
            <>
              <h3>
                {v.available.unlimited && !v.available.reason
                  ? "Local daily limits off"
                  : v.available.slots + " AI attempts available"}
              </h3>
              <p>
                {v.paused
                  ? "Paused"
                  : v.missions.filter((m) => m.state === "Running").length +
                    " running missions"}
              </p>
              <button onClick={() => jump(4)}>
                Manage capacity <ArrowUpRight />
              </button>
            </>
          )}
          {room === 7 && <h3>Available teammates · {idle.length}</h3>}
          {room === 8 && (
            <>
              <h3>Suggested lessons</h3>
              {v.activities
                .filter((a) => a.lesson)
                .slice(0, 3)
                .map((a) => (
                  <p key={a.event}>
                    {a.lesson}
                    <small>{a.approved ? "Approved" : "Proposed"}</small>
                  </p>
                ))}
              <button onClick={() => jump(4)}>
                Review lessons <ArrowUpRight />
              </button>
            </>
          )}
          {room === 9 && (
            <p>
              Review skills, plugin permissions and installed workflows.{" "}
              {v.grants.length} workflow grants.
            </p>
          )}
          {(room === 5 ? people : room === 7 ? idle : here).map((a) => (
            <button
              key={a.p.id}
              onClick={() => {
                enter(undefined);
                inspect(a.p.id);
              }}
            >
              {a.p.name} · {a.status}
              {a.action !== a.status ? " · " + a.action : ""} <ArrowUpRight />
            </button>
          ))}
          <button className="primary" onClick={() => jump(rooms[room][6])}>
            {rooms[room][5]} <ArrowUpRight />
          </button>
        </Pop>
      )}
    </>
  );
}
