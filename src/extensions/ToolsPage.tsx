import { useEffect, useMemo, useState } from "react";
import {
  AppWindow,
  CircleAlert,
  CircleCheck,
  Database,
  FolderCode,
  Play,
  Search,
  Globe,
  MessageSquare,
  Puzzle,
  Mail,
  CalendarDays,
  Hash,
  MessagesSquare,
  GitBranch,
  GitMerge,
  Layers,
  Notebook,
  ListChecks,
  CheckSquare,
  Users,
  CreditCard,
  Triangle,
  Table2,
  Folder,
  Cloud,
  Bug,
} from "lucide-react";
import { api } from "../api";
import { workspacePath } from "../app/routes";
import type { Office } from "../contracts";
import type { CompanyToolsView } from "../../server/extensions/companyTools";
import {
  ArtifactAppRunner,
  deriveAppTitle,
  getRunnableAppArtifacts,
  type ArtifactMeta,
  type ArtifactVerificationReport,
} from "../projects/ArtifactsPanel";
import { services } from "./serviceCatalog";
import { ServiceConnection } from "./ServiceConnection";
import { CompanyTools } from "./CompanyTools";
import "./toolsPage.css";

type Builtin =
  | "gmail"
  | "calendar"
  | "drive"
  | "analytics"
  | "searchConsole"
  | "crm"
  | "research"
  | "requests";
type Selection = string;
const tools: {
  id: string;
  name: string;
  group: string;
  icon: React.ReactNode;
}[] = [
  {
    id: "gmail",
    name: "Gmail",
    group: "Google",
    icon: <Mail />,
  },
  {
    id: "calendar",
    name: "Google Calendar",
    group: "Google",
    icon: <CalendarDays />,
  },
  {
    id: "drive",
    name: "Google Drive · Docs, Sheets & Slides",
    group: "Google",
    icon: <Folder />,
  },
  {
    id: "analytics",
    name: "Google Analytics",
    group: "Google",
    icon: <Layers />,
  },
  {
    id: "searchConsole",
    name: "Google Search Console",
    group: "Google",
    icon: <Search />,
  },
  { id: "crm", name: "Local CRM", group: "Company tools", icon: <Database /> },
  {
    id: "apps",
    name: "Internal apps",
    group: "Company tools",
    icon: <AppWindow />,
  },
  {
    id: "research",
    name: "Public prospect research",
    group: "Company tools",
    icon: <Globe />,
  },
  {
    id: "requests",
    name: "Manager requests",
    group: "Company tools",
    icon: <MessageSquare />,
  },
];
const icons = {
  slack: Hash,
  discord: MessagesSquare,
  github: GitBranch,
  gitlab: GitMerge,
  linear: Layers,
  notion: Notebook,
  asana: ListChecks,
  todoist: CheckSquare,
  hubspot: Users,
  stripe: CreditCard,
  vercel: Triangle,
  airtable: Table2,
  dropbox: Folder,
  cloudflare: Cloud,
  sentry: Bug,
};
const allTools = [
  ...tools,
  ...services.map((service) => {
    const Icon = icons[service.id];
    return { ...service, icon: <Icon /> };
  }),
];
function InternalAppsTool({
  office,
  onCountChange,
}: {
  office: Office;
  onCountChange: (count: number | null) => void;
}) {
  const [artifacts, setArtifacts] = useState<ArtifactMeta[]>([]);
  const [verifications, setVerifications] = useState<
    ArtifactVerificationReport[]
  >([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [runningAppPath, setRunningAppPath] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError("");
    setRunningAppPath(null);

    void (async () => {
      try {
        const res = await api("/api/" + office + "/desk");
        if (cancelled) return;
        if (!res.ok) {
          const msg = (await res.text()).trim();
          setLoadError(msg || "Couldn’t load internal apps.");
          onCountChange(null);
          return;
        }
        const data = (await res.json()) as {
          artifacts?: ArtifactMeta[];
          artifactVerifications?: ArtifactVerificationReport[];
        };
        if (cancelled) return;
        const runnable = getRunnableAppArtifacts(data.artifacts ?? []);
        setArtifacts(runnable);
        setVerifications(data.artifactVerifications ?? []);
        onCountChange(runnable.length);
      } catch {
        if (cancelled) return;
        setLoadError("Couldn’t reach the server to load internal apps.");
        onCountChange(null);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [office, reloadKey]);

  const verificationByProject = useMemo(() => {
    const map = new Map<string, ArtifactVerificationReport>();
    for (const report of verifications) {
      if (!map.has(report.projectId)) {
        map.set(report.projectId, report);
      }
    }
    return map;
  }, [verifications]);

  const artifactsHref = workspacePath(office, 12) + "?board=artifacts";

  return (
    <section className="toolsAppsSection" aria-label="Internal apps">
      <div className="toolsAppsIntro">
        <p>
          Web apps built by your team run inside a local offline sandbox right
          here in your dashboard.
        </p>
        <a
          className="artifactActionBtn toolsAppsWorkLink"
          href={artifactsHref}
          onClick={(e) => {
            if (
              e.defaultPrevented ||
              e.button !== 0 ||
              e.metaKey ||
              e.ctrlKey ||
              e.shiftKey ||
              e.altKey
            )
              return;
            e.preventDefault();
            history.pushState(null, "", artifactsHref);
            window.dispatchEvent(new PopStateEvent("popstate"));
          }}
        >
          <FolderCode size={14} aria-hidden /> Work → Artifacts
        </a>
      </div>

      {runningAppPath && (
        <ArtifactAppRunner
          office={office}
          appPath={runningAppPath}
          onClose={() => setRunningAppPath(null)}
        />
      )}

      {loading ? (
        <p className="artifactStatusMsg" role="status">
          Loading internal apps…
        </p>
      ) : loadError ? (
        <div className="artifactAppError" role="alert">
          <p className="artifactStatusMsg">{loadError}</p>
          <button
            type="button"
            className="artifactActionBtn"
            onClick={() => setReloadKey((k) => k + 1)}
          >
            Retry
          </button>
        </div>
      ) : artifacts.length === 0 ? (
        <div className="artifactsEmpty">
          <FolderCode size={28} aria-hidden />
          <h3>No internal apps built yet</h3>
          <p>
            When your team delivers an HTML/JS app in Work, it appears here
            automatically so you can launch it in a local offline sandbox.
          </p>
        </div>
      ) : (
        <div className="artifactAppsGrid" role="list">
          {artifacts.map((app) => {
            const report = verificationByProject.get(app.projectId);
            const isRunning = runningAppPath === app.path;
            return (
              <article
                key={app.id}
                role="listitem"
                className="artifactAppCard"
                data-active={isRunning ? "true" : "false"}
              >
                <div className="artifactAppCardTop">
                  <div className="artifactAppTitleGroup">
                    <h4>{deriveAppTitle(app.path)}</h4>
                    <span className="artifactAppPath">{app.path}</span>
                  </div>
                  {report && (
                    <span
                      className="artifactAppVerifyBadge"
                      data-ok={report.ok ? "true" : "false"}
                    >
                      {report.ok ? (
                        <CircleCheck size={13} aria-hidden />
                      ) : (
                        <CircleAlert size={13} aria-hidden />
                      )}
                      {report.ok
                        ? `Verified (${report.passed})`
                        : `${report.failed} check ${report.failed === 1 ? "issue" : "issues"}`}
                    </span>
                  )}
                </div>
                <div className="artifactMetaRow">
                  <span className="artifactDept">{app.department}</span>
                  <span>{app.author}</span>
                </div>
                <div className="artifactAppCardActions">
                  <button
                    type="button"
                    className="artifactPrimaryBtn"
                    onClick={() => setRunningAppPath(app.path)}
                  >
                    <Play size={13} aria-hidden /> Open app
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}

export function ToolsPage({
  office,
  open,
}: {
  office: Office;
  open: (page: number) => void;
}) {
  const [view, setView] = useState<CompanyToolsView>();
  const [selection, select] = useState<Selection>("gmail");
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [appsCount, setAppsCount] = useState<number | null>(null);
  async function request(input?: object) {
    const res = await api(
      "/api/" + office + "/extensions",
      input
        ? {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              ...((window as any).officeDesktop
                ? { "x-office-desktop": "1" }
                : {}),
            },
            body: JSON.stringify({ kind: "companyTools", input }),
          }
        : {},
    );
    if (!res.ok) throw Error(await res.text());
    return res.json();
  }
  async function refresh() {
    try {
      const lib = await request();
      setView(lib.companyTools);
      setError(lib.companyTools ? "" : "Tools are unavailable in this office.");
    } catch (e) {
      setView(undefined);
      setError(e instanceof Error ? e.message : "Could not load tools.");
    }
  }
  useEffect(() => {
    setView(undefined);
    setAppsCount(null);
    void refresh();
  }, [office]);
  useEffect(() => {
    const times = [...(view?.services ?? []), ...(view?.google ?? [])]
      .flatMap((row) => [row.expires ?? 0, (row.checked ?? 0) + 900000])
      .filter((x) => x > Date.now());
    if (!times.length) return;
    const timer = setTimeout(
      () => void refresh(),
      Math.max(1, Math.min(...times) - Date.now() + 10),
    );
    return () => clearTimeout(timer);
  }, [view]);
  const status = (id: Selection) => {
    if (id === "apps") {
      if (appsCount === null) return "Local sandbox";
      if (appsCount === 0) return "No apps yet";
      return appsCount === 1 ? "1 app" : `${appsCount} apps`;
    }
    if (!view) return "Unavailable";
    if (id === "crm") return view.mode === "local" ? "Ready" : "Not set up";
    if (id === "research")
      return view.research?.enabled ? "Allowed" : "Not allowed";
    if (id === "requests")
      return view.requests.length === 1
        ? "1 request"
        : `${view.requests.length} requests`;
    if (services.some((service) => service.id === id)) {
      if (id !== "vercel" && !view.oauth) return "Unavailable";
      if (!view.services) return "Unavailable";
      const oauth = view.oauth?.find((row) => row.id === id);
      if (oauth?.error) return "Check access";
      if (oauth?.pending) return "Pending";

      const rows = view.services.filter((row) => row.id === id);
      if (rows.some((row) => row.error)) return "Check access";
      if (rows.some((row) => row.mode === "managed")) return "Connected";
      if (rows.some((row) => row.expires > Date.now()))
        return rows.some(
          (row) =>
            row.expires > Date.now() && Date.now() - row.checked <= 900000,
        )
          ? "Connected"
          : "Stale";
      if (id === "vercel" || (oauth && !oauth.configured)) return "Unavailable";
      return "Not connected";
    }
    const entries =
      view.google?.filter(
        (x) =>
          x.service === id ||
          (id === "gmail" &&
            (x.service === "history" || x.service === "sender")),
      ) ?? [];
    if (!entries.length) return "Unavailable";
    if (entries.some((x) => x.error)) return "Check access";
    if (entries.some((x) => x.pending)) return "Pending";
    if (entries.some((x) => x.persistent))
      return entries.every((x) => x.persistent)
        ? "Connected"
        : "Partly connected";
    if (!entries.some((x) => x.configured)) return "Unavailable";
    return entries.some((x) => x.account && (x.expires ?? 0) > Date.now())
      ? entries.every((x) => x.account)
        ? "Connected"
        : "Partly connected"
      : entries.some((x) => x.pending)
        ? "Pending"
        : "Not connected";
  };
  const active = allTools.find((t) => t.id === selection)!;
  const visible = allTools.filter((t) =>
    (t.name + " " + t.group).toLowerCase().includes(query.toLowerCase()),
  );
  return (
    <div className="extensionShelf">
      <div className="toolsLayout shelfGrid">
        <div className="toolsPageNav shelfList">
          <h1>Tools &amp; connections</h1>
          <label className="toolsPageSearch shelfSearch">
            <Search size={17} />
            <span className="toolsPageSr">Search tools</span>
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search tools"
            />
          </label>
          {[
            "Google",
            "Company tools",
            ...new Set(services.map((service) => service.group)),
          ].map((group) => (
            <div key={group}>
              {visible.some((t) => t.group === group) && (
                <p className="kicker accent">{group}</p>
              )}
              {visible
                .filter((t) => t.group === group)
                .map((t) => (
                  <button
                    key={t.id}
                    className={
                      selection === t.id
                        ? "toolsPageItem shelfItem active"
                        : "toolsPageItem shelfItem"
                    }
                    onClick={() => {
                      select(t.id);
                      if (window.matchMedia("(max-width: 760px)").matches)
                        requestAnimationFrame(() =>
                          document
                            .getElementById("tools-detail")
                            ?.scrollIntoView({
                              behavior: "instant",
                              block: "start",
                            }),
                        );
                    }}
                    aria-pressed={selection === t.id}
                  >
                    {t.icon}
                    <span>
                      {t.name}
                      <small>{status(t.id)}</small>
                    </span>
                  </button>
                ))}
            </div>
          ))}
          {!visible.length && <p>No tools match your search.</p>}
          <button className="toolsPageExtensions" onClick={() => open(5)}>
            <Puzzle size={17} /> Extensions &amp; GitHub imports
          </button>
        </div>
        <div className="toolsPageMain shelfDetail" id="tools-detail">
          <button
            className="toolsBack btn"
            onClick={() =>
              document
                .querySelector(".toolsPageNav")
                ?.scrollIntoView({ behavior: "smooth" })
            }
          >
            Back to tools
          </button>
          <div className="shelfArt" aria-hidden="true" />
          <div className="toolTitle">
            {active.icon}
            <div>
              <small>{active.group}</small>
              <h2>{active.name}</h2>
              <span className="toolsPageStatus">{status(selection)}</span>
            </div>
          </div>
          {selection === "apps" ? (
            <InternalAppsTool
              key={office}
              office={office}
              onCountChange={setAppsCount}
            />
          ) : (
            <>
              {error && (
                <div role="alert">
                  {error}{" "}
                  <button className="btn" onClick={() => void refresh()}>
                    Retry
                  </button>
                </div>
              )}
              {!view && !error && <p role="status">Loading tools…</p>}
              {view && services.some((service) => service.id === selection) ? (
                <ServiceConnection
                  key={office + ":" + selection}
                  service={
                    services.find((service) => service.id === selection)!
                  }
                  view={view}
                  request={request}
                  refresh={refresh}
                />
              ) : (
                view && (
                  <CompanyTools
                    key={office + ":" + selection}
                    initial={view}
                    request={(input) => request(input)}
                    refresh={refresh}
                    section={selection as Builtin}
                  />
                )
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
