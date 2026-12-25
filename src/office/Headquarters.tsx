import { visitManager } from "../app/routes";
import { createPortal } from "react-dom";
import { visitDesk, visitInbox } from "../app/routes";
import { visitWork } from "../projects/workLinks";
import { OfficeViews, ViewSwitch, modes, type Mode } from "./OfficeViews";
import { OfficeDesk, type AssignmentInfo, type FocusProfile, type Panel } from "./OfficeDesk";
import { OfficeBuilding } from "./OfficeBuilding";
import { OfficeMap } from "./OfficeMap";
import { useEffect, useState, useRef, type CSSProperties } from "react";
import {
  ArrowRight,
  ArrowUpRight,
  PanelRightClose,
  PanelRightOpen,
  Search,
} from "lucide-react";
import { api } from "../api";
import type { Host } from "../../server/operations/workflows";
import type { Office } from "../contracts";
type View = ReturnType<Host["view"]>;
export function Headquarters({
  bar,
  slot,
  office,
  open,
  objective,
}: {
  slot: HTMLElement | null;
  bar: HTMLElement | null;
  office: Office;
  open: (n: number) => void;
  objective: string;
}) {
  const modeKey = "office-view-" + office;
  const params = new URLSearchParams(location.search);
  const views = ["living", "focus", "operations"];
  const panels: Panel[] = ["Chat", "Tasks", "Activity"];
  const linkedMode = modes[views.indexOf(params.get("view") ?? "")];
  const mode =
    linkedMode ??
    modes.find((m) => m === localStorage.getItem(modeKey)) ??
    modes[0];
  const linkedTab = panels.find((t) => t.toLowerCase() === params.get("panel"));
  const tab = linkedTab ?? "Chat";
  const selected = params.get("person");
  const floor = params.get("floor");
  const request = params.get("request") ?? undefined;
  const [queue, setQueue] = useState<HTMLDivElement | null>(null);
  const [chosen, select] = useState("");
  const [profile, showProfile] = useState<FocusProfile>();
  const [assignments, summarize] = useState<AssignmentInfo[]>([]);
  const [groupState, changeGroup] = useState<
    Map<string, "closed" | "full" | "compact">
  >(new Map());
  function group(name: string, value: "closed" | "full" | "compact") {
    changeGroup((old) => new Map(old).set(name, value));
  }
  const [jumpTo, jump] = useState("");
  const [query, search] = useState("");
  useEffect(() => {
    search("");
  }, [location.search]);
  function switchTo(m: Mode) {
    search("");
    navigate(current.id, tab, page, m);
    localStorage.setItem(modeKey, m);
  }
  const size = () =>
    innerWidth <= 640 ? "phone" : innerWidth <= 1020 ? "tablet" : "desktop";
  const [device, setDevice] = useState(size);
  useEffect(() => {
    const resize = () => setDevice(size());
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  const storage =
    "office-split-" +
    office +
    (mode === "Living Office" ? "" : mode) +
    (device === "desktop" ? "" : ":" + device);
  const [hidden, setHidden] = useState<Record<string, boolean>>(() =>
    linkedTab || selected ? { [storage]: false } : {},
  );
  const preference = localStorage.getItem(storage + ":hidden");
  const collapsed = hidden[storage] ?? (preference === null
    ? mode === "Operations" && !request
    : preference === "yes");
  function hideDesk(hide: boolean, key = storage) {
    localStorage.setItem(key + ":hidden", hide ? "yes" : "no");
    setHidden((old) => ({ ...old, [key]: hide }));
  }
  const [focusIntent, focusNext] = useState(0);
  function reveal() {
    focusNext((n) => n + 1);
    requestAnimationFrame(() => {
      const desk = frame.current?.querySelector<HTMLElement>(".hqDesk");
      if (device !== "desktop") desk?.scrollIntoView({ block: "start" });
    });
  }
  const [sizes, move] = useState<Record<string, number>>({});
  const [frameWidth,measure]=useState(0);
  const [profileOpen, expandProfile] = useState(false);
  const wideFocus=mode==="Focus"&&!query&&!collapsed&&frameWidth>=1140;
  const duo = wideFocus && !profileOpen;
  const triple = wideFocus && profileOpen;
  const splitKey = duo ? storage + ":conversation" : storage;
  const minimum=duo ? Math.max(35, Math.ceil(46500/frameWidth)) : triple?Math.ceil(26000/frameWidth):35;
  const saved =
    sizes[splitKey] ??
    (Number(localStorage.getItem(splitKey)) || (duo?46:triple?24:mode === "Focus" ? 40 : 64));
  const [limit, setLimit] = useState(78);
  const reviewWidth = Math.min(510, Math.max(344, frameWidth * 0.31));
  const maximum = duo ? Math.min(65, Math.floor(100 - 44500/frameWidth)) : triple
    ? Math.min(38, Math.floor(100 * (1 - (420 + reviewWidth) / frameWidth)))
    : limit;
  const split = Math.max(minimum, Math.min(saved, maximum));
  function address(
    id: string,
    panel: Panel,
    index: number,
    view: Mode,
    token?: string,
  ) {
    return new URLSearchParams({
      ...(token ? { request: token } : {}),
      person: id,
      panel: panel.toLowerCase(),
      floor: String(index + 1),
      view: views[modes.indexOf(view)],
    }).toString();
  }
  function navigate(
    id: string,
    panel: Panel,
    index: number,
    view: Mode,
    token: string | null | undefined = panel === "Chat" && id === selected
      ? request
      : undefined,
  ) {
    visitDesk(
      address(current.id, tab, page, mode, request),
      address(id, panel, index, view, token ?? undefined),
    );
  }
  function pick(person: string, token?: string, focus = false) {
    const index = v?.roster.findIndex((p) => p.id === person) ?? -1;
    if (index < 0) return;
    const target = focus ? "Focus" : mode;
    if (focus) {
      hideDesk(
        false,
        "office-split-" +
          office +
          "Focus" +
          (device === "desktop" ? "" : ":" + device),
      );
      localStorage.setItem(modeKey, target);
    }
    navigate(
      person,
      "Chat",
      focus ? Math.floor(index / 12) : page,
      target,
      token ?? null,
    );
    if (focus)
      requestAnimationFrame(() => {
        const top =
          frame.current?.querySelector<HTMLButtonElement>(".requestTop button");
        top?.focus({ preventScroll: true });
        top?.closest(".hqDesk")?.scrollIntoView({ block: "nearest" });
      });
  }
  useEffect(() => {
    const restore = (e: PopStateEvent) => {
      if (!e.isTrusted) return;
      const link = new URLSearchParams(location.search);
      if (link.has("panel") || link.has("person")) {
        const view = modes[views.indexOf(link.get("view") ?? "")] ?? mode;
        const key =
          "office-split-" +
          office +
          (view === "Living Office" ? "" : view) +
          (device === "desktop" ? "" : ":" + device);
        if (location.pathname.endsWith("/" + office + "/office"))
          hideDesk(false, key);
      }
    };
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, [office, device, mode]);
  const frame = useRef<HTMLDivElement>(null);
  const finder = useRef<HTMLInputElement>(null);
  const searchStatus = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const status = searchStatus.current;
    if (!status || !frame.current) return;
    const count = frame.current.querySelectorAll("[data-office-match]").length;
    const message = query
      ? count ? count + (count === 1 ? " person found" : " people found") : "No matches. Try another name, role or skill."
      : "";
    if (status.textContent !== message) status.textContent = message;
  });
  function browsePeople(e: React.KeyboardEvent<HTMLDivElement>) {
    if (!query || e.nativeEvent.isComposing || e.defaultPrevented ||
        e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const target = e.target;
    const typing = target === finder.current;
    if (!typing && !(target instanceof HTMLButtonElement && target.hasAttribute("data-office-match"))) return;
    if (e.key === "Escape") {
      e.preventDefault();
      search("");
      finder.current?.focus();
      return;
    }
    if (e.key !== "ArrowDown" && !(typing && e.key === "Enter") &&
        !(e.key === "ArrowUp" && !typing)) return;
    const people = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("[data-office-match]"));
    const index = people.findIndex(button => button === target);
    e.preventDefault();
    if (e.key === "ArrowUp" && index === 0) finder.current?.focus();
    else people[index + (e.key === "ArrowUp" ? -1 : 1)]?.focus();
  }
  function adjust(value: number) {
    const val = Math.min(maximum, Math.max(minimum, Math.round(value)));
    move((old) => ({ ...old, [splitKey]: val }));
    localStorage.setItem(splitKey, String(val));
  }
  function talk(id: string) {
    const index = v?.roster.findIndex((p) => p.id === id) ?? -1;
    if (index < 0) return;
    hideDesk(
      false,
      query
        ? "office-split-" +
            office +
            "Focus" +
            (device === "desktop" ? "" : ":" + device)
        : storage,
    );
    navigate(id, "Chat", Math.floor(index / 12), query ? "Focus" : mode, null);
    if (query) {
      localStorage.setItem(modeKey, "Focus");
      search("");
    }
    reveal();
  }
  const [locked, setLocked] = useState(false);
  const [v, set] = useState<View>(),
    [err, warn] = useState(false);
  useEffect(() => {
    let alive = true;
    const refresh = async () => {
      try {
        const r = await api("/api/" + office + "/workflows");
        if (r.status === 423 && alive) {
          setLocked(true);
          set((old) => (old ? { ...old, paused: true } : old));
          return;
        }
        if (!r.ok) throw Error();
        const data = await r.json();
        if (alive) {
          setLocked(false);
          set(data);
          warn(false);
        }
      } catch {
        if (alive) warn(true);
      }
    };
    void refresh();
    const timer = setInterval(() => {
      if (!document.hidden) void refresh();
    }, 3000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [office]);
  const ready = !!v && !err;
  useEffect(() => {
    if (!ready || !history.state?.openChat) return;
    const { openChat, ...rest } = history.state;
    history.replaceState(rest, "");
    hideDesk(false);
    reveal();
  }, [ready, location.search]);
  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => {
      measure(entry.contentRect.width);
      // Leave a usable composer plus the 18px divider.
      setLimit(
        Math.max(
          35,
          Math.min(78, Math.floor(100 * (1 - 346 / entry.contentRect.width))),
        ),
      );
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ready]);
  if (locked && !v)
    return (
      <p role="status">
        Office access paused. Check run controls. We’ll retry automatically.
      </p>
    );
  if (err || !v)
    return (
      <p>
        {err ? "Office unavailable. Reload to retry." : "Opening your office…"}
      </p>
    );
  if (!v.roster.length)
    return (
      <section>
        <h1>Headquarters</h1>
        <button className="btn" onClick={() => open(3)}>
          Set up your team
        </button>
      </section>
    );
  const manager = v.roster.find((p) => p.role === "Manager") || v.roster[0];
  const current = v.roster.find((p) => p.id === selected) || manager;
  const living = mode === "Living Office";
  const map = living && !query;
  const floors = Math.ceil(v.roster.length / 12);
  const page =
    floor === null
      ? Math.floor(v.roster.indexOf(current) / 12)
      : Number(floor) - 1;
  if (
    (request !== undefined &&
      (!selected ||
        linkedTab !== "Chat" ||
        !/^(?:list|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.\d{1,16})$/i.test(
          request,
        ))) ||
    (selected !== null && selected !== current.id) ||
    (params.has("view") && !linkedMode) ||
    (params.has("panel") && !linkedTab) ||
    (floor !== null && (!/^[1-9]\d*$/.test(floor) || page >= floors)) ||
    [...params.keys()].some(
      (k) =>
        !["person", "panel", "floor", "view", "request"].includes(k) ||
        params.getAll(k).length !== 1,
    )
  )
    return (
      <section>
        <p role="alert">
          This office view is unavailable. Check the company or choose another
          teammate.
        </p>
        {selected && v.formerIds.includes(selected) && (
          <button className="formerLink" onClick={() => visitInbox(office, selected)}>
            View archived chat & unfinished work
          </button>
        )}
        <button className="btn" onClick={() => open(10)}>
          Open Headquarters
        </button>
      </section>
    );
  const jobs = v.missions;
  const pending = jobs.filter(
    (m) =>
      m.artifacts.some((a) => v.reviews[a.event] === "Awaiting review") &&
      m.state === "Ready for owner",
  );
  const tools = (
    <div className="deskTools">
      <span ref={searchStatus} className="officeSearchStatus" role="status" aria-atomic="true" />
      <label>
        <Search size={16} />
        <input
          type="search"
          ref={finder}
          aria-describedby={query ? "officeSearchKeys" : undefined}
          aria-label="Find anyone"
          placeholder="Find anyone"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
      </label>
      <button
        type="button"
        aria-expanded={!collapsed}
        aria-controls="officeDesk"
        title={collapsed ? "Show conversation" : "Hide conversation"}
        aria-label={collapsed ? "Show conversation" : "Hide conversation"}
        onClick={() => {
          hideDesk(!collapsed);
          if (collapsed) reveal();
        }}
      >
        {collapsed ? (
          <PanelRightOpen size={19} />
        ) : (
          <PanelRightClose size={19} />
        )}
      </button>
    </div>
  );
  return (
    <>
      {bar &&
        createPortal(
          <ViewSwitch
            slot={device === "desktop" ? slot : null}
            mode={mode}
            change={switchTo}
            manager={manager.name}
            ask={() => {
              talk(manager.id);
              search("");
            }}
          />,
          bar,
        )}
      {!living && <div ref={setQueue} />}
      <div
        className={
          "officeLayout" +
          (mode === "Focus" && !query ? " focusLayout" : "") +
          (map ? "" : " directoryLayout") +
          (duo ? " focusWide focusDuo" : triple ? " focusWide" : "") + (collapsed ? " deskHidden" : "")
        }
        ref={frame}
        onKeyDown={browsePeople}
        style={{ "--split": split + "%", "--review-width": reviewWidth + "px" } as CSSProperties}
      >
        {tools}
        {map ? (
          <OfficeMap
            floor={page}
            key={office + ":" + page}
            smallTeam={v.roster.length <= 4}
            building={v.roster.length > 24}
            overview={(floorsView,beat) => <OfficeBuilding key={floorsView?"floors":"teams"}
              v={v} beat={beat} page={page} floorsView={floorsView} selected={current.id}
              project={id=>visitWork(office,id)}
              assignments={assignments} activeRequest={request} talk={talk}
              review={(id, token) => pick(id,token,true)}
              goFloor={n=>navigate(current.id,tab,n,mode)}
            />}
            v={
              floors > 1
                ? { ...v, roster: v.roster.slice(page * 12, page * 12 + 12) }
                : v
            }
            office={office}
            assignments={assignments}
            open={open}
            talk={talk}
          />
        ) : (
          <>
            <div className="mapTitle">
              {wideFocus ? <button type="button" className="btn profileToggle" aria-expanded={profileOpen} onClick={() => expandProfile(!profileOpen)}>{profileOpen ? "Hide profile" : "View profile"}</button> : <h1>
                {query
                  ? "Directory"
                  : mode === "Focus"
                    ? "Employee profile"
                    : "Operations"}
              </h1>}
              <button className="btn" onClick={() => open(3)}>
                Manage team
              </button>
            </div>
            <OfficeViews
              office={office}
              profile={profile}
              key={office}
              v={v}
              mode={mode}
              activeRequest={request}
              assignments={assignments}
              groupState={groupState}
              group={group}
              jumpTo={jumpTo}
              clearJump={() => jump("")}
              department={(name) => {
                select(name);
                group(name, "full");
                jump(name);
                switchTo("Operations");
              }}
              review={(person, token) => pick(person, token, true)}
              chosen={chosen}
              select={select}
              query={query}
              id={current.id}
              open={open}
              project={(id) => {
                visitWork(office, id);
              }}
              choose={talk}
            />
          </>
        )}
        {map && floors > 1 && (
          <div className="floorPicker">
            {Array.from({ length: floors }, (_, n) => (
              <button
                className="btn"
                key={n}
                aria-pressed={n === page}
                onClick={() => navigate(current.id, tab, n, mode)}
              >
                Floor {n + 1}
              </button>
            ))}
          </div>
        )}
        <div
          className="officeDivider"
          tabIndex={0}
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize office and chat"
          aria-valuenow={split}
          aria-valuemin={minimum}
          aria-valuemax={maximum}
          title="Drag to resize · Double-click to reset"
          onDoubleClick={() => adjust(duo?46:triple?24:mode === "Focus" ? 40 : 64)}
          onPointerDown={(e) => {
            e.preventDefault();
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
            const rect = frame.current!.getBoundingClientRect();
            adjust(((e.clientX - rect.left - 9) * 100) / rect.width);
          }}
          onKeyDown={(e) => {
            if (["ArrowRight", "ArrowLeft", "Home", "End"].includes(e.key)) {
              e.preventDefault();
              adjust(
                e.key === "Home"
                  ? minimum
                  : e.key === "End"
                    ? 78
                    : split + (e.key === "ArrowRight" ? 3 : -3),
              );
            }
          }}
        />
        <OfficeDesk
          focus={mode==="Focus"&&!query} wide={wideFocus} illustrated={duo}
          summarize={summarize}
          showProfile={showProfile}
          focusIntent={focusIntent}
          queue={living ? null : queue}
          request={request}
          pick={pick}
          office={office}
          v={v}
          selected={current.id}
          choose={talk}
          tab={tab}
          change={(panel) => navigate(current.id, panel, page, mode)}
          open={open}
        >
          <div className="headquarters">
            <div>
              <form
                className="goalBar"
                onSubmit={(e) => {
                  e.preventDefault();
                  sessionStorage.setItem(
                    "assign-" + office,
                    String(new FormData(e.currentTarget).get("goal")),
                  );
                  sessionStorage.removeItem("assign-" + office + "-person");
                  sessionStorage.setItem("new-" + office, "yes");
                  open(12);
                }}
              >
                <input
                  aria-label="Give your team a goal"
                  placeholder="Give your team a goal…"
                  name="goal"
                  minLength={8}
                  maxLength={1200}
                  required
                />
                <button aria-label="Plan in Manager">
                  <ArrowRight />
                </button>
              </form>
            </div>
            <section className="officePulse">
              <h2>Office pulse</h2>
              {v.projects?.slice(0, 4).map((p) => (
                <button
                  key={p.id}
                  onClick={() => {
                    visitWork(office, p.id);
                  }}
                >
                  {p.state} · {p.goal.slice(0, 60)} <ArrowUpRight />
                </button>
              ))}
              <small>
                {v.roster.length} team members ·{" "}
                {jobs.filter((m) => m.state === "Running").length} running
              </small>
              {!v.projects?.length && !jobs.length && (
                <>
                  <strong>First objective</strong>
                  <p>{objective}</p>
                  <button
                    onClick={() => {
                      sessionStorage.setItem("draft-" + office, objective);
                      visitManager(office,"workflows");
                    }}
                  >
                    Plan this goal <ArrowUpRight />
                  </button>
                </>
              )}
              {jobs.slice(0, 4).map((m) => (
                <button key={m.id} onClick={() => visitManager(office,"workflows")}>
                  <span>
                    {m.grant.spec.title}
                    <small>{m.state}</small>
                  </span>
                  <ArrowUpRight />
                </button>
              ))}
              {pending.length > 0 && (
                <button className="primary" onClick={() => visitManager(office,"workflows")}>
                  Review work ({pending.length})
                </button>
              )}
              {v.available.reason ? (
                <div role="status" className="capacityNote">
                  <strong>AI runs paused</strong>
                  <p>{v.available.reason}</p>
                  {v.available.nextCheck > 0 && (
                    <small>
                      Next check{" "}
                      {new Date(v.available.nextCheck).toLocaleString(
                        undefined,
                        {
                          month: "short",
                          day: "numeric",
                          hour: "numeric",
                          minute: "2-digit",
                        },
                      )}
                    </small>
                  )}
                </div>
              ) : (
                <>
                  <strong>Available today</strong>
                  <p>
                    {v.available.unlimited
                      ? "Local daily limits off"
                      : v.available.slots +
                        " AI attempts within current limits"}
                  </p>
                </>
              )}
              <button onClick={() => open(4)}>
                Manage capacity <ArrowUpRight />
              </button>
            </section>
          </div>
        </OfficeDesk>
      </div>
    </>
  );
}
