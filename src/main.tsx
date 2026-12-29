import {signOut} from "./app/browserSignIn";
import "./app/browserValidation";
import { ManagerViews } from "./conversation/ManagerViews";
import { managerSection, readAppsQuery, visitApps, visitManager } from "./app/routes";
import type { InternalAppEntry } from "./projects/CompanyAppsPage";
import { Component, type ReactNode } from "react";
import { UsageOverview } from "./execution/UsageOverview";
import {PreviewUpdate,previewName} from "./app/PreviewUpdate";
import { Finder } from "./research/Finder";
import { KeyboardShortcuts } from "./app/KeyboardShortcuts";
import { RunControls } from "./execution/RunControls";
import "./app/views.css";
import { LearningReport } from "./knowledge/LearningReport";
import { TemplatePractice } from "./templates/TemplatePractice";
import { Prototype } from "./templates/Prototype";
import { ConversationProvider } from "./conversation/Conversation";
import { WorkspaceDesk } from "./app/WorkspaceDesk";
import { Welcome, Unlock } from "./app/Welcome";
import {
  clearLaunchRecovery,
  fetchManagerLaunchStatus,
  loadLaunchRecovery,
  matchesLaunchDraft,
  saveLaunchRecovery,
  type ManagerLaunchRecovery,
} from "./app/managerLaunchRecovery";
import { DiscoveryDesk } from "./research/DiscoveryDesk";
import { ProspectLists } from "./sales/ProspectLists";
import { Prospects } from "./sales/Prospects";
import { Workflows } from "./operations/Workflows";
import { Progress } from "./operations/Progress";
import { Portfolio, type Profile } from "./app/Portfolio";
import {
  HostConnection,
  HOST_REFRESH_INTERVAL_MS,
  HOST_STALE_AFTER_MS,
  initialHostStatus,
  type HostStatus,
} from "./app/HostConnection";
import { Library } from "./knowledge/Library";
import { Desk } from "./office/Desk";
import { api } from "./api";
import { ToolsPage } from "./extensions/ToolsPage";
import { Market } from "./extensions/Market";
import { Crew } from "./team/Crew";
import { Plug, CalendarDays, ClipboardCheck, Users, ListFilter, FileSearch } from "lucide-react";
import { createRoot } from "react-dom/client";
import { useState, useEffect, useEffectEvent, useRef } from "react";
import {
  Activity,
  AppWindow,
  ArrowRight,
  BookOpen,
  Boxes,
  Target,
  ChevronDown,
  ChevronRight,
  Check,
  CircleDashed,
  Download,
  FlaskConical,
  FolderCode,
  Layers3,
  LayoutGrid,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldCheck, LogOut,
  Workflow,
  ArrowUpRight,
  Database,
  PanelLeft,
  PauseCircle,
  Terminal,
  GitBranch,
  X,
} from "lucide-react";
import {
  offices,
  providers,
  type Action,
  type Office,
  type State,
  type Mode,
} from "./contracts";
import "./app/style.css";
import "./office/office.css";
import "./execution/providerReadiness.css";
import { Brand } from "./app/Welcome";
import { Headquarters } from "./office/Headquarters";
import "./app/studioShell.css";
import "./app/studioControls.css";
import {
  House,
  MessagesSquare,
  Inbox,
  BookOpenText,
  BadgeCheck,
  PanelLeftOpen,
  PanelLeftClose,
  MessageCircle,
  Menu,
} from "lucide-react";

const scenarios = {
  handoff: "Provider handoff",
  normal: "Standard run",
  exhausted: "All providers limited",
};
import { destinations, readRoute, workspacePath } from "./app/routes";
const tabs = destinations.map(([, label]) => label);
type OfficeTemplate = {
  name: string;
  type: string;
  job: string;
  employee: string;
  role: string;
  signal: string;
  contact: string;
};

type PortfolioEntry = Profile & {
  template?: OfficeTemplate;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isOfficeTemplate(value: unknown): value is OfficeTemplate {
  return (
    isRecord(value) &&
    typeof value.name === "string" &&
    typeof value.type === "string" &&
    typeof value.job === "string" &&
    typeof value.employee === "string" &&
    typeof value.role === "string" &&
    typeof value.signal === "string" &&
    typeof value.contact === "string"
  );
}

function isPortfolioEntry(value: unknown): value is PortfolioEntry {
  if (!isRecord(value)) return false;
  if (
    typeof value.id !== "string" ||
    typeof value.name !== "string" ||
    typeof value.objective !== "string" ||
    typeof value.people !== "number" ||
    !Number.isFinite(value.people) ||
    typeof value.pending !== "number" ||
    !Number.isFinite(value.pending) ||
    typeof value.paused !== "number" ||
    !Number.isFinite(value.paused) ||
    typeof value.reviews !== "number" ||
    !Number.isFinite(value.reviews)
  ) {
    return false;
  }
  if (
    value.installedDraft != null &&
    (!isRecord(value.installedDraft) ||
      typeof value.installedDraft.name !== "string" ||
      typeof value.installedDraft.version !== "string" ||
      typeof value.installedDraft.rollback !== "boolean")
  ) {
    return false;
  }
  if (
    value.monitor != null &&
    (!isRecord(value.monitor) || typeof value.monitor.enabled !== "boolean")
  ) {
    return false;
  }
  if (value.template != null && !isOfficeTemplate(value.template)) {
    return false;
  }
  if (/^org[a-f0-9]{24}$/.test(value.id)) {
    return (
      isOfficeTemplate(value.template) ||
      Object.prototype.hasOwnProperty.call(offices, value.id)
    );
  }
  return Object.prototype.hasOwnProperty.call(offices, value.id);
}

function CompanyDirectory({name, profiles, id, page, go}: {
  name: string;
  profiles: Profile[];
  id: Office;
  page: number;
  go: (company: Office, next: number) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [target, setTarget] = useState(id);
  useEffect(() => {
    const dismiss = () => dialog.current?.close();
    window.addEventListener("popstate", dismiss);
    return () => window.removeEventListener("popstate", dismiss);
  }, []);
  const options = profiles.map(p => <option key={p.id} value={p.id}>{p.name}</option>);
  const sections = [
    ["Workspace", [10, 11, 3, 12, 6, 2, 19, 18, 5, 16, 17, 9]],
    ["Settings", [4, 7]],
    ["Advanced", [8, 0, 1]],
  ] as const;
  const names: Record<number,string> = {3:"People",2:"Knowledge",17:"Usage",4:"AI & run settings",7:"Company portfolio"};
  return <>
    <div className="office">
      <button className="directoryTrigger" aria-haspopup="dialog" title="Workspace directory"
        onClick={() => {setTarget(id); dialog.current?.showModal();}}>
        <strong>{name}</strong>
      </button>
      <label className="quickSwitch" title="Switch company">
        <ChevronDown size={16}/>
        <select aria-label="Company" value={id} onChange={e => go(e.target.value as Office,page)}>{options}</select>
      </label>
    </div>
    <dialog ref={dialog} className="companyDirectory" aria-labelledby="directoryTitle"
      onClick={e => {if(e.target===e.currentTarget) e.currentTarget.close();}}>
      <div>
        <header><h2 id="directoryTitle">Workspace directory</h2>
          <button aria-label="Close directory" onClick={() => dialog.current?.close()}><X size={18}/></button>
        </header>
        <div className="switchRow">
          <select aria-label="Choose company" value={target} onChange={e=>setTarget(e.target.value as Office)}>{options}</select>
          <button disabled={target===id} onClick={()=>{dialog.current?.close();go(target,page);}}>Switch</button>
        </div>
        {sections.map(([heading, pages]) => <section key={heading}>
          <h3>{heading} · {name}</h3>
          <div>{pages.map(n => <button key={n} aria-current={page===n?"page":undefined}
            onClick={()=>{dialog.current?.close(); if(page!==n) go(id,n);}}>
            {names[n] || tabs[n]}<ArrowUpRight size={14}/>
          </button>)}</div>
        </section>)}
      </div>
    </dialog>
  </>;
}
const HOST_REQUEST_TIMEOUT_MS = 10_000;

function App() {
  const [locked, lock] = useState(false);
  const [preview, setPreview] = useState(false);
  useEffect(() => {
    const onLock = (e: Event) => {
      for(const key of Object.keys(sessionStorage))
        if(key.startsWith("draft-") || key.startsWith("workflow-text:"))sessionStorage.removeItem(key);
      setPreview(e instanceof CustomEvent && e.detail === true);
      lock(true);
    };
    window.addEventListener("locked", onLock);
    return () => window.removeEventListener("locked", onLock);
  }, []);
  const [route, setRoute] = useState(readRoute);
  const { id, page, explicit, normalize } = route;
  useEffect(() => {
    function restore() {
      setRoute(readRoute());
    }
    window.addEventListener("popstate", restore);
    window.addEventListener("hashchange", restore);
    return () => {
      window.removeEventListener("popstate", restore);
      window.removeEventListener("hashchange", restore);
    };
  }, []);
  useEffect(() => {
    document.title = (locked ? "Unlock" : tabs[page]) + " · Agents Upstairs" + (previewName() ? " · "+previewName() : "");
  }, [locked, page]);
  function go(company: Office, next: number, replace = false) {
    const path = workspacePath(company, next);
    if (replace)
      history.replaceState(
        null,
        "",
        path +
          (company === id &&
          [2, 3, 4, 9, 10, 11, 12, 16, 19].includes(next) &&
          location.pathname.replace(/\/$/, "") === path
            ? location.search
            : ""),
      );
    else if (location.pathname !== path || location.hash || location.search)
      history.pushState(null, "", path);
    setRoute({ id: company, page: next, explicit: true, normalize: false });
  }
  if (locked) return <Unlock preview={preview} done={() => lock(false)} />;
  return (
    <ConversationProvider office={id}>
      <Workspace key={id}
        id={id}
        page={page}
        explicit={explicit}
        normalize={normalize}
        go={go}
      />
    </ConversationProvider>
  );
}
function Workspace({
  page,
  id,
  explicit,
  normalize,
  go,
}: {
  page: number;
  id: Office;
  explicit: boolean;
  normalize: boolean;
  go: (company: Office, next: number, replace?: boolean) => void;
}) {
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const [bar, setBar] = useState<HTMLDivElement | null>(null);
  const [wide, expandRail] = useState(
    () => localStorage.getItem("companyos:rail:" + id) === "wide",
  );
  const [menu, showMenu] = useState(false);
  const [logoutError,setLogoutError]=useState(false);
  useEffect(() => {
    showMenu(false);
  }, [page]);
  useEffect(() => {
    if (!menu) return;
    const dismiss = (event: PointerEvent) => {
      if (
        event.target instanceof Element &&
        !event.target.closest("#companyNav,.phoneToggle")
      )
        showMenu(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        showMenu(false);
        document.querySelector<HTMLButtonElement>(".phoneToggle")?.focus();
      }
    };
    const screen = matchMedia("(max-width:1020px)");
    const close = () => showMenu(false);
    screen.addEventListener("change", close);
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", escape);
    document
      .querySelector<HTMLButtonElement>("#companyNav [aria-current]")
      ?.focus();
    return () => {
      screen.removeEventListener("change", close);
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", escape);
    };
  }, [menu]);
  function toggleRail() {
    if (matchMedia("(max-width:1020px)").matches) {
      showMenu(!menu);
      return;
    }
    localStorage.setItem("companyos:rail:" + id, wide ? "compact" : "wide");
    expandRail(!wide);
  }
  const [s, set] = useState<State & { internalApps?: InternalAppEntry[] }>();
  const [tick, bump] = useState(0);
  const filesOpen = page === 2 && new URLSearchParams(location.search).get("tab") === "files";
  const [more, expand] = useState([13, 15, 14, 8, 4, 0, 1].includes(page));
  const [appsExpanded, setAppsExpanded] = useState(() => page === 19);
  const [appsQuery, setAppsQuery] = useState(readAppsQuery);
  const [roster, changed] = useState(0);
  useEffect(() => {
    const syncAppsQuery = () => setAppsQuery(readAppsQuery());
    window.addEventListener("popstate", syncAppsQuery);
    return () => window.removeEventListener("popstate", syncAppsQuery);
  }, []);
  useEffect(() => {
    if ([13, 15, 14, 8, 4, 0, 1].includes(page)) expand(true);
    if (page === 19) setAppsExpanded(true);
    setAppsQuery(readAppsQuery());
    window.scrollTo(0, 0);
    msg("");
  }, [page]);
  useEffect(() => {
    document
      .querySelector("nav [aria-current=page]")
      ?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [page]);
  const [event, setEvent] = useState("");
  const [pick, focus] = useState("");
  const [mode, scenario] = useState<Mode>("handoff");
  const [notice, msg] = useState("");
  const [busy, lock] = useState(false);
  const [filter, search] = useState("");
  const url = "/api/" + id;
  async function download(file: "memory" | "simulation") {
    try {
      const res = await api(url + "/" + file + ".md");
      if (!res.ok) throw Error();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(await res.blob());
      a.download = id + "-" + file + ".md";
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    } catch {
      msg("Download failed. Check your connection and try again.");
    }
  }
  async function request(a?: Action) {
    lock(true);
    msg("");
    try {
      const response = await api(
        url,
        a
          ? {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(a),
            }
          : {},
      );
      if (!response.ok) throw new Error(await response.text());
      const data: State & { internalApps?: InternalAppEntry[] } = await response.json();
      set(data);
      if (a?.kind === "run") {
        focus(a.event);
        if (s?.runs.some((r) => r.event === a.event))
          msg(
            "Duplicate event · Showing the original receipt. No additional units used.",
          );
        setEvent("");
      }
      if (a?.kind === "refresh")
        msg("New simulation window. You can resume waiting tasks.");
    } catch (e) {
      msg(e instanceof Error ? e.message : "Unable to reach workspace");
    } finally {
      lock(false);
    }
  }
  const [loaded, ready] = useState(false);
  const [profiles, profilesSet] = useState<Profile[]>([]);
  const [launchRecovery, setLaunchRecovery] =
    useState<ManagerLaunchRecovery | null>(null);
  const available = profiles.some((p) => p.id === id);
  useEffect(() => {
    if (available) void request();
  }, [available, id]);
  const [host, setHost] = useState<HostStatus>(initialHostStatus);
  const portfolioSeq = useRef(0);
  const portfolioAbort = useRef<AbortController | null>(null);
  const hostRequestStartedAt = useRef<number | null>(null);
  const keepWelcomeMounted = useRef(false);
  async function checkHost(restoringView = false) {
    const seq = ++portfolioSeq.current;
    portfolioAbort.current?.abort();
    const controller = new AbortController();
    portfolioAbort.current = controller;
    const requestStartedAt = Date.now();
    hostRequestStartedAt.current = requestStartedAt;
    let timedOut = false;
    const timeoutId = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, HOST_REQUEST_TIMEOUT_MS);
    setHost((prev) => ({
      ...prev,
      checking: true,
      stale:
        prev.lastContact !== null &&
        (restoringView || requestStartedAt - prev.lastContact >= HOST_STALE_AFTER_MS),
    }));
    try {
      const r = await api("/api/portfolio", {
        signal: controller.signal,
      });
      if (seq !== portfolioSeq.current) return;
      if (r.status === 401) {
        setHost((prev) => ({ ...prev, checking: false }));
        return;
      }
      if (!r.ok) {
        setHost((prev) => ({
          ...prev,
          unreachable: true,
          checking: false,
          issue: "server",
          statusCode: r.status,
        }));
        return;
      }
      const list: unknown = await r.json();
      if (seq !== portfolioSeq.current) return;
      if (!Array.isArray(list) || !list.every(isPortfolioEntry)) {
        setHost((prev) => ({
          ...prev,
          unreachable: true,
          checking: false,
          issue: "server",
          statusCode: null,
        }));
        return;
      }
      for (const p of list)
        if (/^org[a-f0-9]{24}$/.test(p.id) && p.template)
          Object.assign(offices, { [p.id]: p.template });
      if (!explicit && !keepWelcomeMounted.current) {
        const saved = loadLaunchRecovery();
        if (saved) {
          const lookup = await fetchManagerLaunchStatus(
            saved.requestId,
            controller.signal,
          );
          if (seq !== portfolioSeq.current) return;
          if (controller.signal.aborted && !timedOut) return;
          if (lookup.kind === "locked") {
            setHost((prev) => ({ ...prev, checking: false }));
            return;
          }
          if (lookup.kind === "error") {
            setHost((prev) => ({
              ...prev,
              unreachable: true,
              checking: false,
              issue: timedOut ? "timeout" : "server",
              statusCode: null,
            }));
            return;
          }
          if (
            lookup.kind === "invalid" ||
            !lookup.status.found ||
            !matchesLaunchDraft(saved, lookup.status)
          ) {
            clearLaunchRecovery();
          } else {
            const status = lookup.status;
            if (status.stage === "started" && status.id && status.projectId) {
              clearLaunchRecovery();
              keepWelcomeMounted.current = false;
              setLaunchRecovery(null);
              setHost({
                unreachable: false,
                checking: false,
                lastContact: Date.now(),
                issue: null,
                statusCode: null,
              });
              go(status.id, 12, true);
              return;
            }
            if (status.busy || status.recoverable) {
              const updatedDraft =
                status.stage !== "pending" && status.id && !saved.office
                  ? { ...saved, office: status.id }
                  : saved;
              if (updatedDraft !== saved) saveLaunchRecovery(updatedDraft);
              keepWelcomeMounted.current = true;
              setLaunchRecovery({ draft: updatedDraft, status });
              ready(true);
              setHost({
                unreachable: false,
                checking: false,
                lastContact: Date.now(),
                issue: null,
                statusCode: null,
              });
              return;
            }
            clearLaunchRecovery();
          }
        }
      }
      if (!keepWelcomeMounted.current) profilesSet(list);
      ready(true);
      setHost({
        unreachable: false,
        checking: false,
        lastContact: Date.now(),
        issue: null,
        statusCode: null,
      });
    } catch (e) {
      if (seq !== portfolioSeq.current) return;
      if (controller.signal.aborted && !timedOut) return;
      const isTimeout =
        timedOut || (e instanceof DOMException && e.name === "TimeoutError");
      const isOffline =
        typeof navigator !== "undefined" && navigator.onLine === false;
      const isParse = e instanceof SyntaxError;
      setHost((prev) => ({
        ...prev,
        unreachable: true,
        checking: false,
        issue: isOffline
          ? "offline"
          : isTimeout
            ? "timeout"
            : isParse
              ? "server"
              : "network",
        statusCode: null,
      }));
    } finally {
      window.clearTimeout(timeoutId);
      if (portfolioAbort.current === controller) portfolioAbort.current = null;
      if (seq === portfolioSeq.current) hostRequestStartedAt.current = null;
    }
  }
  const refresh = () => {
    void checkHost();
  };
  const checkVisibleHost = useEffectEvent(
    (trigger: "poll" | "focus" | "restore") => {
      if (document.hidden) return;
      if (trigger === "restore") {
        void checkHost(true);
        return;
      }
      const now = Date.now();
      const pendingSince = hostRequestStartedAt.current;
      if (pendingSince !== null && now - pendingSince < HOST_REQUEST_TIMEOUT_MS) return;
      if (
        trigger === "focus" &&
        pendingSince === null &&
        !host.unreachable &&
        host.lastContact !== null &&
        now - host.lastContact < HOST_STALE_AFTER_MS
      ) return;
      void checkHost(pendingSince !== null);
    },
  );
  useEffect(() => {
    if (!profiles.length) return;
    if (!explicit)
      go(profiles.find((p) => p.id === id)?.id ?? profiles[0].id, page, true);
    else if (normalize) go(id, page, true);
  }, [profiles, id, page, explicit, normalize]);
  useEffect(refresh, [tick, page]);
  useEffect(() => {
    const wake = () => checkVisibleHost("poll");
    const focus = () => checkVisibleHost("focus");
    const connectionChanged = () => checkVisibleHost("restore");
    const restorePage = (event: PageTransitionEvent) => {
      if (event.persisted) connectionChanged();
    };
    const timer = setInterval(wake, HOST_REFRESH_INTERVAL_MS);
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("focus", focus);
    window.addEventListener("online", connectionChanged);
    window.addEventListener("offline", connectionChanged);
    window.addEventListener("pageshow", restorePage);
    return () => {
      portfolioSeq.current++;
      portfolioAbort.current?.abort();
      portfolioAbort.current = null;
      hostRequestStartedAt.current = null;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("focus", focus);
      window.removeEventListener("online", connectionChanged);
      window.removeEventListener("offline", connectionChanged);
      window.removeEventListener("pageshow", restorePage);
    };
  }, []);
  const [blank, setBlank] = useState(sessionStorage.getItem("empty") === "yes");
  if (loaded && explicit && !available)
    return (
      <main className="inner">
        <h1>Workspace unavailable</h1>
        <p>This company is unavailable on this installation.</p>
        <button
          className="btn"
          onClick={() =>
            profiles.length
              ? go(profiles[0].id, 7, true)
              : location.replace("/")
          }
        >
          {profiles.length ? "Open portfolio" : "Go to setup"}
        </button>
      </main>
    );
  if (loaded && (launchRecovery || (!profiles.length && !blank)))
    return (
      <Welcome
        initialRecovery={launchRecovery}
        keepMounted={(hold) => {
          keepWelcomeMounted.current = hold;
        }}
        dismissRecovery={() => {
          clearLaunchRecovery();
          keepWelcomeMounted.current = false;
          setLaunchRecovery(null);
          void checkHost();
        }}
        finish={(o, destination) => {
          clearLaunchRecovery();
          keepWelcomeMounted.current = false;
          setLaunchRecovery(null);
          go(o, destination === "work" ? 12 : 10, true);
        }}
        blank={() => {
          clearLaunchRecovery();
          keepWelcomeMounted.current = false;
          setLaunchRecovery(null);
          sessionStorage.setItem("empty", "yes");
          setBlank(true);
        }}
      />
    );
  if (!loaded || !available)
    return (
      <main className="inner">
        <h1><Brand showTagline /></h1>
        {loaded && !profiles.length ? (
          <>
            {host.unreachable && (
              <HostConnection status={host} onRetry={refresh} />
            )}
            <h2>Portfolio</h2>
            <button
              className="btn"
              onClick={() => {
                sessionStorage.removeItem("empty");
                setBlank(false);
              }}
            >
              Open setup wizard
            </button>
            <Portfolio items={[]} open={() => {}} reload={refresh} />
          </>
        ) : host.unreachable ? (
          <HostConnection status={host} initial onRetry={refresh} />
        ) : (
          <p>{notice || "Loading workspace…"}</p>
        )}
      </main>
    );
  const o = {
    ...offices[id],
    name: profiles.find((p) => p.id === id)?.name ?? offices[id].name,
  };
  const run = s?.runs.find((r) => r.event === pick) ?? s?.runs[0];
  const rev = s?.history.at(-1);
  let seq = (s?.runs.length ?? 0) + 1;
  const makeId = () => "evt-" + String(seq).padStart(3, "0");
  while (s?.runs.some((r) => r.event === makeId())) seq++;
  const nextId = makeId();
  const waits = s?.runs.filter((r) => r.status === "Waiting").length ?? 0;
  const view = (n: number) => go(id, n);
  const internalApps = s?.internalApps ?? [];
  const sidebarWebApps = internalApps.filter((a) => a.kind === "web-app").slice(0, 8);
  const sidebarCrm = internalApps.find((a) => a.kind === "crm");
  const appsCount = internalApps.length;
  const realWorkspace = String(o.type) === "Independent workspace";
  return (
    <div
      className={
        "shell studioShell" +
        (wide ? " wideRail" : " slimRail") +
        (menu ? " menuOpen" : "")
      }
    >
      <KeyboardShortcuts />
      <aside aria-label="Workspace navigation">
        <div className="railBrand">
          <Brand />
        </div>
        <div className="kicker menu">Workspace</div>
        <nav id="companyNav" aria-label="Company pages">
          {[
            10,
            9,
            11,
            12,
            3,
            16,
            17,
            6,
            2,
            19,
            18,
            5,
            7,
            ...(more ? [8, 4, 0, 1] : []),
          ].map((i) => {
            const t = tabs[i];
            if (i === 19) {
              return (
                <div className="navGroup" key={t}>
                  <div className={"navGroupRow" + (page === 19 ? " activeRow" : "")}>
                    <button
                      type="button"
                      className={"navGroupMain" + (page === 19 ? " active" : "")}
                      aria-current={page === 19 && !appsExpanded ? "page" : undefined}
                      title={t}
                      aria-label={t}
                      onClick={() => {
                        showMenu(false);
                        setAppsExpanded(true);
                        visitApps(id);
                      }}
                    >
                      <LayoutGrid size={17} />
                      <span className="navLabel">{t}</span>
                      {appsCount > 0 && <small className="navCount">{appsCount}</small>}
                    </button>
                    <button
                      type="button"
                      className="navExpandBtn"
                      aria-expanded={appsExpanded}
                      aria-controls="apps-submenu"
                      aria-label="Toggle Apps submenu"
                      title={appsExpanded ? "Collapse Apps submenu" : "Expand Apps submenu"}
                      onClick={(e) => {
                        e.stopPropagation();
                        setAppsExpanded((prev) => !prev);
                      }}
                    >
                      <ChevronRight
                        size={15}
                        className={appsExpanded ? "navChevron open" : "navChevron"}
                        aria-hidden
                      />
                    </button>
                  </div>
                  {appsExpanded && (
                    <div
                      id="apps-submenu"
                      className="navSubmenu"
                      role="group"
                      aria-label="Built apps and tools"
                    >
                      <button
                        type="button"
                        className={
                          "navSubItem" +
                          (page === 19 && !appsQuery.app && appsQuery.tab === "overview"
                            ? " active"
                            : "")
                        }
                        aria-current={
                          page === 19 && !appsQuery.app && appsQuery.tab === "overview"
                            ? "page"
                            : undefined
                        }
                        onClick={() => {
                          showMenu(false);
                          visitApps(id);
                        }}
                      >
                        <LayoutGrid size={14} aria-hidden />
                        <span className="navSubLabel">All apps</span>
                      </button>
                      {sidebarWebApps.map((app) => {
                        const isCurrent = page === 19 && appsQuery.app === app.entry;
                        return (
                          <button
                            type="button"
                            key={app.id}
                            className={"navSubItem" + (isCurrent ? " active" : "")}
                            aria-current={isCurrent ? "page" : undefined}
                            title={`${app.title} (${app.entry})`}
                            onClick={() => {
                              showMenu(false);
                              visitApps(id, { app: app.entry });
                            }}
                          >
                            <AppWindow size={14} aria-hidden />
                            <span className="navSubLabel">{app.title}</span>
                          </button>
                        );
                      })}
                      {sidebarCrm && (
                        <button
                          type="button"
                          className={
                            "navSubItem" +
                            (page === 19 && !appsQuery.app && appsQuery.tab === "crm"
                              ? " active"
                              : "")
                          }
                          aria-current={
                            page === 19 && !appsQuery.app && appsQuery.tab === "crm"
                              ? "page"
                              : undefined
                          }
                          onClick={() => {
                            showMenu(false);
                            visitApps(id, { tab: "crm" });
                          }}
                        >
                          <Database size={14} aria-hidden />
                          <span className="navSubLabel">Local CRM</span>
                          {sidebarCrm.fileCount > 0 && (
                            <small className="navSubCount">{sidebarCrm.fileCount}</small>
                          )}
                        </button>
                      )}
                      <button
                        type="button"
                        className={
                          "navSubItem" +
                          (page === 19 && !appsQuery.app && appsQuery.tab === "files"
                            ? " active"
                            : "")
                        }
                        aria-current={
                          page === 19 && !appsQuery.app && appsQuery.tab === "files"
                            ? "page"
                            : undefined
                        }
                        onClick={() => {
                          showMenu(false);
                          visitApps(id, { tab: "files" });
                        }}
                      >
                        <FolderCode size={14} aria-hidden />
                        <span className="navSubLabel">Source files</span>
                      </button>
                    </div>
                  )}
                </div>
              );
            }
            const Icon = [
              PanelLeft,
              Activity,
              BookOpenText,
              Users,
              Terminal,
              Boxes,
              BadgeCheck,
              Layers3,
              Activity,
              MessagesSquare,
              House,
              Inbox,
              ClipboardCheck,
              Target,
              ListFilter,
              FileSearch,
              CalendarDays,
              Activity,
              Plug,
              LayoutGrid,
            ][i];
            return (
              <button
                className={page === i ? "active" : ""}
                aria-current={page === i ? "page" : undefined}
                key={t}
                title={t}
                aria-label={t}
                onClick={() => {
                  showMenu(false);
                  view(i);
                }}
              >
                <Icon size={17} />
                {t}
                {i === 1 && !!s?.runs.length && <small>{s.runs.length}</small>}
              </button>
            );
          })}
          <button
            title="Advanced"
            aria-label="Advanced"
            aria-expanded={more}
            onClick={() => expand(!more)}
          >
            <ChevronDown size={17} />
            Advanced
          </button>
          {sessionStorage.getItem("owner") && !previewName() && <button type="button" title="Sign out" aria-label="Sign out"
            onClick={()=>void signOut().catch(()=>setLogoutError(true))}>
            <LogOut size={17}/>Sign out
          </button>}
        </nav>
        {logoutError && <p role="alert">Could not sign out. Reconnect and try again.</p>}
        <div className="foot">
          <ShieldCheck size={19} />
          <div>
            <strong>{previewName() || "Agents Upstairs · Local"}</strong>
            <small>{previewName() ? "Sample workspace" : "Owner workspace"}</small>
          </div>
        </div>
      </aside>
      <main className={page === 18 ? "toolsPage extensionPage" : page === 10 ? "hqPage" : page === 11 ? "inboxPage" : (page === 16 || page === 17) ? "automationPage" : page === 5 ? "extensionPage" : page === 3 ? "teamPage" : page === 12 || page === 6 || page === 19 ? "workPage" : undefined}>
        <div className="studioBar" ref={setBar}>
          <button
            className="railToggle"
            aria-controls="companyNav"
            aria-label={wide ? "Collapse navigation" : "Expand navigation"}
            aria-expanded={wide}
            title={wide ? "Collapse navigation" : "Expand navigation"}
            onClick={toggleRail}
          >
            {wide ? <PanelLeftClose /> : <PanelLeftOpen />}
          </button>
          <button
            className="phoneToggle"
            aria-label="Company menu"
            aria-expanded={menu}
            aria-controls="companyNav"
            onClick={toggleRail}
          >
            {menu ? <X /> : <Menu />}
          </button>
          <CompanyDirectory name={o.name} profiles={profiles} id={id} page={page} go={go} />

          {[2,3,5,6,12,16,17,19].includes(page)&&(
            <div className="viewBar inboxViews">
              <div role="group" aria-label="Office view">
                {["Living Office","Focus","Operations"].map((label,i)=>
                  <button key={label} aria-pressed={i===(page===2?1:2)} onClick={()=>{
                    history.pushState(null,"",workspacePath(id,10)+"?view="+["living","focus","operations"][i]);
                    window.dispatchEvent(new PopStateEvent("popstate"));
                  }}>{label}</button>)}
              </div>
            </div>
          )}
          <div style={{ display: "contents" }} ref={setSlot} />
          <div className="studioActions">
            <Finder key={id} office={id} company={o.name} />
            <RunControls key={id} office={id} name={o.name} />
          </div>
          {page !== 10 && (
            <button
              className="askOffice"
              onClick={() => {
                history.pushState(
                  { openChat: true },
                  "",
                  workspacePath(id, 10) + "?view=focus&panel=chat",
                );
                window.dispatchEvent(new PopStateEvent("popstate"));
              }}
              title="Chat with the CEO"
              aria-label="Ask CEO"
            >
              <MessageCircle size={18} />
              <span>Ask CEO</span>
            </button>
          )}
        </div>
        <HostConnection status={host} onRetry={refresh} />
        {page !== 10 && (
          <header className="pageCrumb">
            <div className="crumb">
              <Boxes size={17} />
              {o.name} <span>/</span> {tabs[page]}
            </div>
            <span className="tag">
              <i /> {page === 4 ? "CLI receipts" : "Local workspace"}
            </span>
          </header>
        )}
        {page === 12 && <div className="workspace" id="practiceSlot" />}
        <div className="inner">
          {page !== 10 && page !== 11 && page !== 3 && page !== 9 && page !== 7 && (
            <div className="heading">
              <div>
                <div className="kicker accent">
                  Workspace{" "}
                  {String(profiles.findIndex((p) => p.id === id) + 1).padStart(
                    2,
                    "0",
                  )}{" "}
                  &nbsp; / &nbsp; {o.type}
                </div>
                <h1>{tabs[page]}</h1>
              </div>
              {page === 2 ? (
                <a
                  href={url + "/memory.md"}
                  onClick={(e) => {
                    e.preventDefault();
                    void download("memory");
                  }}
                  className="btn"
                >
                  <Download />
                  Export Markdown
                </a>
              ) : (
                <button
                  className="subtle"
                  disabled={busy}
                  onClick={() => {
                    bump((n) => n + 1);
                    void request();
                  }}
                >
                  <RefreshCw />
                  Reload
                </button>
              )}
            </div>
          )}
          {notice && (
            <div role="status" className="notice">
              {notice}
              <button aria-label="Dismiss" onClick={() => msg("")}>
                <X />
              </button>
            </div>
          )}
          {s && rev && (
            <>
              {page === 18 && <ToolsPage key={id} office={id} open={view} />}
              {page === 17 && <UsageOverview key={id} office={id} open={view} />}
              {page === 10 && (
                <Headquarters
                  bar={bar}
                  slot={slot}
                  key={id}
                  office={id}
                  open={view}
                  objective={
                    profiles.find((p) => p.id === id)?.objective ?? o.job
                  }
                />
              )}
              {page === 9 && (
                <ManagerViews
                  office={id}
                  busy={busy}
                  showWorkflows={!realWorkspace}
                  reload={() => {
                    bump((n) => n + 1);
                    void request();
                  }}
                />
              )}
              {([2, 6, 11, 12, 16, 19].includes(page) ||
                (page === 9 &&
                  (realWorkspace || managerSection() !== "workflows"))) && (
                <WorkspaceDesk
                  key={id + "-" + page + "-" + ([2,6,12,19].includes(page) ? "desk" : tick)}
                  reloadTick={page === 12 || page === 6 || page === 19 ? tick : 0}
                  office={id}
                  open={view}
                  slot={slot}
                  mode={page}
                  saved={page === 2 ? () => bump((n) => n + 1) : undefined}
                />
              )}
              {page === 9 &&
                !realWorkspace &&
                managerSection() === "workflows" && (
                  <Workflows key={id} office={id} />
                )}
              {page === 8 && (
                <Progress
                  tick={tick}
                  open={(o) => {
                    go(o, 4);
                  }}
                />
              )}
              {page === 7 && (
                <Portfolio
                  items={profiles}
                  reload={refresh}
                  open={(key, n) => {
                    go(key, n);
                  }}
                />
              )}
              {page === 6 && (!realWorkspace || s.runs.length > 0) && (
                <Desk office={id} tick={tick} />
              )}
              {page === 13 && (
                <Prospects
                  key={id + "-sales-" + tick}
                  office={id}
                  today
                  discover={() => view(15)}
                  lists={() => view(14)}
                  plan={() => visitManager(id,"workflows")}
                />
              )}
              {page === 15 && (
                <DiscoveryDesk
                  key={id + "-discovery-" + tick}
                  office={id}
                  sales={() => view(13)}
                />
              )}
              {page === 14 && (
                <ProspectLists
                  key={id + "-lists-" + tick}
                  office={id}
                  sales={() => view(13)}
                />
              )}
              {page === 5 && <Market key={id} office={id} tick={tick} />}
              {page === 3 && (
                <WorkspaceDesk
                  key={"structure-" + id + "-" + tick + "-" + roster}
                  office={id}
                  open={view}
                  mode={3}
                  saved={() => bump((n) => n + 1)}
                />
              )}
              {(page === 3 || page === 4) && (
                <Crew
                  key={id + "-" + page + (page === 4 ? location.search : "")}
                  office={id}
                  tick={tick}
                  teamPage={page === 3}
                  realWorkspace={realWorkspace}
                  changed={() => changed((n) => n + 1)}
                />
              )}
              {page === 0 && (
                <>
                  <Prototype key={id} office={id} />
                  <TemplatePractice key={"templates-" + id} />
                  <section className="stats">
                    {[
                      ["Events", s.runs.length, "Unique inputs"],
                      ["Waiting", waits, "Paused tasks"],
                      [
                        "Review",
                        s.runs.filter((r) => r.status === "Review").length,
                        "Pending lessons",
                      ],
                      [
                        "Lab units",
                        s.used + " / " + s.limit,
                        "Simulated budget",
                      ],
                    ].map(([label, n, desc]) => (
                      <div key={label}>
                        <small>{label}</small>
                        <b>{n}</b>
                        <small>{desc}</small>
                      </div>
                    ))}
                  </section>
                  <section className="panel">
                    <div className="top">
                      <h2>
                        <Workflow />
                        Execution path
                      </h2>
                      <span className="mono">SIMULATION</span>
                    </div>
                    <div className="job">
                      <div>
                        <h3>{o.job}</h3>
                        <small>
                          {o.employee} &nbsp;·&nbsp; {o.role} &nbsp;·&nbsp;
                          Policy v{rev.id}
                        </small>
                      </div>
                      <button
                        className="subtle"
                        disabled={busy}
                        onClick={() => request({ kind: "refresh" })}
                      >
                        <RotateCcw />
                        Reset lab limits
                      </button>
                    </div>
                    <div className="routes">
                      {providers.map((p, i) => {
                        const used = run?.attempts.some(
                          (a) => a.provider === p,
                        );
                        const blocked = s.blocked.includes(p);
                        return (
                          <div
                            className={
                              "node " +
                              (blocked ? "blocked" : used ? "used" : "")
                            }
                            key={p}
                          >
                            <div className="engine">
                              {i === 0 ? (
                                <Terminal />
                              ) : i === 1 ? (
                                <GitBranch />
                              ) : (
                                <FlaskConical />
                              )}
                            </div>
                            <div>
                              <strong>{p}</strong>
                              <small>
                                {blocked
                                  ? "At limit"
                                  : used
                                    ? "Used in run"
                                    : "Available"}
                              </small>
                            </div>
                            {i < 2 && <ArrowRight className="arrow" />}
                          </div>
                        );
                      })}
                    </div>
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        void request({
                          kind: "run",
                          event: event.trim() || nextId,
                          mode,
                        });
                      }}
                    >
                      <label>
                        Scenario
                        <select
                          value={mode}
                          onChange={(e) => scenario(e.target.value as Mode)}
                        >
                          {Object.entries(scenarios).map(([k, v]) => (
                            <option key={k} value={k}>
                              {v}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        Event ID
                        <input
                          maxLength={40}
                          value={event}
                          placeholder={nextId}
                          onChange={(e) => setEvent(e.target.value)}
                        />
                      </label>
                      <button className="primary" disabled={busy}>
                        <Play />
                        Run simulation
                      </button>
                    </form>
                  </section>
                  {run ? (
                    <section className="panel">
                      <div className="top">
                        <h2>
                          <Activity />
                          Run receipt · {run.event}
                        </h2>
                        <span className="tag">{run.status}</span>
                      </div>
                      <div className="columns">
                        <div>
                          {run.status === "Superseded" && (
                            <p role="status">
                              A newer policy replaced this review. Run a new
                              simulation to evaluate it.
                            </p>
                          )}
                          <div className="kicker">
                            Checkpoint {run.step}/2 · {run.units} units
                          </div>
                          {run.attempts.map((a, i) => (
                            <div className="attempt" key={i}>
                              {a.result === "Quota reached" ? (
                                <PauseCircle className="gold" />
                              ) : (
                                <Check className="accent" />
                              )}
                              <strong>{a.provider}</strong>
                              <small>{a.result}</small>
                            </div>
                          ))}
                          {run.status === "Waiting" && (
                            <>
                              <p>
                                {s.used >= s.limit
                                  ? "Workspace budget reached. Reset lab limits to start a fresh simulation window."
                                  : s.blocked.length === providers.length
                                    ? "All routes cooling down. Reset lab limits to restore the simulated routes."
                                    : "Capacity restored. Resume from the saved checkpoint."}
                              </p>
                              <button
                                className="btn"
                                disabled={
                                  busy ||
                                  s.used >= s.limit ||
                                  s.blocked.length === providers.length
                                }
                                onClick={() =>
                                  request({ kind: "resume", event: run.event })
                                }
                              >
                                Resume checkpoint
                              </button>
                            </>
                          )}
                        </div>
                        <div>
                          <div className="kicker">
                            Procedure evaluation · v{run.version}
                          </div>
                          {run.cases ? (
                            <>
                              <h3>
                                {run.score}/{run.cases.length} → {run.candidate}
                                /{run.cases.length} checks passed
                              </h3>
                              <p>
                                {run.policy === "contact"
                                  ? "Candidate adds a required signal — " +
                                    o.signal +
                                    "."
                                  : "Active policy already requires " +
                                    o.signal +
                                    "."}
                              </p>
                              <details>
                                <summary>Inspect test cases</summary>
                                {run.evaluation && (
                                  <p>
                                    All input combinations ·{" "}
                                    {run.evaluation.baseline}/
                                    {run.evaluation.total} →{" "}
                                    {run.evaluation.candidate}/
                                    {run.evaluation.total}.{" "}
                                    {run.evaluation.safety
                                      ? "Safety checks passed."
                                      : "Blocked."}{" "}
                                    Evaluation{" "}
                                    {run.evaluation.digest.slice(0, 8)}
                                  </p>
                                )}
                                {run.evaluation?.report && (
                                  <LearningReport
                                    report={run.evaluation.report}
                                  />
                                )}
                                {run.cases.map((c) => (
                                  <div className="attempt" key={c.name}>
                                    {c.name}
                                    <small>
                                      {c.baseline ? "Pass" : "Fail"} →{" "}
                                      {c.candidate ? "Pass" : "Fail"}
                                    </small>
                                  </div>
                                ))}
                              </details>
                              {run.status === "Review" ? (
                                <div className="actions">
                                  <button
                                    className="primary"
                                    disabled={busy}
                                    onClick={() =>
                                      request({
                                        kind: "adopt",
                                        event: run.event,
                                      })
                                    }
                                  >
                                    Adopt lesson
                                  </button>
                                  <button
                                    className="btn"
                                    disabled={busy}
                                    onClick={() =>
                                      request({
                                        kind: "reject",
                                        event: run.event,
                                      })
                                    }
                                  >
                                    Reject
                                  </button>
                                </div>
                              ) : (
                                <button
                                  className="subtle"
                                  onClick={() => view(2)}
                                >
                                  Company memory
                                  <ArrowUpRight />
                                </button>
                              )}
                            </>
                          ) : (
                            <p>
                              Evaluation starts once the evidence is ready and
                              capacity is available.
                            </p>
                          )}
                        </div>
                      </div>
                    </section>
                  ) : (
                    <div className="empty">
                      <CircleDashed />
                      Run a simulation to inspect the handoff and compare two
                      procedures.
                    </div>
                  )}
                </>
              )}
              {page === 1 && (
                <section className="panel">
                  <div className="top">
                    <h2>
                      <Activity />
                      Event log
                    </h2>
                    <span className="mono">{s.runs.length} EVENTS</span>
                  </div>
                  {!s.runs.length && (
                    <div className="empty">
                      No runs yet. Choose Simulation lab under Advanced to
                      start.
                    </div>
                  )}
                  {s.runs.map((r) => (
                    <button
                      key={r.event}
                      className="row"
                      onClick={() => {
                        focus(r.event);
                        view(0);
                      }}
                    >
                      <div>
                        <strong>{r.event}</strong>
                        <small>
                          {scenarios[r.mode]} ·{" "}
                          {new Date(r.at).toLocaleString()}
                        </small>
                      </div>
                      <small>{r.units} units</small>
                      <span className="tag">{r.status}</span>
                      <ArrowUpRight />
                    </button>
                  ))}
                </section>
              )}
              {page === 2 && <Library key={id} office={id} tick={tick} open={filesOpen} />}
              {page === 2 && (!realWorkspace || s.history.length > 1) && (
                <section className="panel">
                  <div className="top">
                    <h2>
                      <BookOpen />
                      Simulation policy revisions
                    </h2>
                    <input
                      aria-label="Search memory"
                      placeholder="Search notes"
                      value={filter}
                      onChange={(e) => search(e.target.value)}
                    />
                  </div>
                  <p>
                    Offline lessons only. These revisions do not change live
                    agent settings.
                  </p>
                  <button
                    className="btn"
                    onClick={() => void download("simulation")}
                  >
                    <Download />
                    Export simulation history
                  </button>
                  {s.history
                    .slice()
                    .reverse()
                    .filter((h) =>
                      (h.note + " " + h.event)
                        .toLowerCase()
                        .includes(filter.trim().toLowerCase()),
                    )
                    .map((h) => (
                      <article key={h.id}>
                        <div className="kicker">
                          v{h.id} · {h.id === rev.id ? "Active" : "Archived"} ·{" "}
                          {new Date(h.at).toLocaleString()}
                        </div>
                        <h3>{h.note}</h3>
                        <div className="actions">
                          {h.event === "baseline" ? (
                            <small>Original policy</small>
                          ) : (
                            <button
                              className="subtle"
                              onClick={() => {
                                focus(h.event);
                                view(0);
                              }}
                            >
                              Receipt · {h.event}
                              <ArrowUpRight />
                            </button>
                          )}
                          {h.id === rev.id && h.policy === "evidence" && (
                            <button
                              className="btn"
                              disabled={busy}
                              onClick={() =>
                                request({ kind: "rollback", event: h.event })
                              }
                            >
                              <RotateCcw />
                              Roll back
                            </button>
                          )}
                        </div>
                      </article>
                    ))}
                  {!s.history.some((h) =>
                    (h.note + " " + h.event)
                      .toLowerCase()
                      .includes(filter.trim().toLowerCase()),
                  ) && <p className="empty">No matching revisions</p>}
                </section>
              )}
            </>
          )}
          {page !== 10 && (
            <footer>Agents Upstairs · Private Community preview · No outbound email</footer>
          )}
        </div>
      </main>
    </div>
  );
}
class DashboardRecovery extends Component<{ children: ReactNode }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main role="alert" style={{maxWidth:540, margin:"12vh auto", padding:24}}>
        <h1>We couldn’t display this page.</h1>
        <p>Reload to reconnect. If you just started work, check its status before submitting again.</p>
        <button className="btn" onClick={() => location.reload()}>Reload page</button>{" "}
        <a href="/">Return to the office</a>
      </main>
    );
  }
}
async function startDashboard() {
  if (location.port==="4318" && ["127.0.0.1","localhost"].includes(location.hostname)
    && location.pathname==="/" && !location.search && location.hash==="#setup-preview") {
    document.title="Setup preview · Agents Upstairs";
    createRoot(document.getElementById("root")!).render(<Welcome rehearsal />);
    return;
  }
  if (location.hash.startsWith("#pair=")) {
    const ticket = location.hash.slice(6);
    history.replaceState(null, "", "/#office");
    const response = await fetch("/api/pair", {
      method: "POST",
      headers: { "X-Pair": ticket },
      redirect: "error",
    });
    if (response.ok) sessionStorage.setItem("owner", await response.text());
  }
  createRoot(document.getElementById("root")!).render(<DashboardRecovery><App /><PreviewUpdate /></DashboardRecovery>);
}
void startDashboard();
