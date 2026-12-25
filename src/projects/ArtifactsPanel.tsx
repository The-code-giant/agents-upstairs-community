import { useEffect, useMemo, useRef, useState } from "react";
import {
  AppWindow,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  Copy,
  FileCode2,
  FileText,
  FlaskConical,
  FolderCode,
  Palette,
  Play,
  RotateCw,
  Search,
  ShieldCheck,
  X,
} from "lucide-react";
import type { OfficeService } from "../../server/operations/officeService";
import type { Office } from "../contracts";
import { api } from "../api";
import "./artifactsPanel.css";

type View = ReturnType<OfficeService["view"]>;
export type ArtifactMeta = View["artifacts"][number];
export type ArtifactVerificationReport = View["artifactVerifications"][number];
export type ArtifactAppPreview = {
  path: string;
  appRoot: string;
  title: string;
  html: string;
  url?: string;
  filesIncluded: string[];
  warnings: string[];
};
type LoadedArtifact = ArtifactMeta & { content: string };

export function isRunnableHtmlArtifact(path: string): boolean {
  return /\.html?$/i.test(path.trim());
}

export function getRunnableAppArtifacts(
  artifacts: ArtifactMeta[],
): ArtifactMeta[] {
  const htmlFiles = artifacts.filter((a) => isRunnableHtmlArtifact(a.path));
  return [...htmlFiles].sort((a, b) => {
    const aIndex = /(?:^|\/)index\.html?$/i.test(a.path) ? 0 : 1;
    const bIndex = /(?:^|\/)index\.html?$/i.test(b.path) ? 0 : 1;
    return aIndex - bIndex;
  });
}

const TITLE_ACRONYMS = new Set([
  "roi",
  "crm",
  "qa",
  "seo",
  "aeo",
  "geo",
  "api",
  "ai",
  "ui",
  "ux",
  "url",
  "html",
  "css",
  "js",
  "b2b",
  "b2c",
  "kpi",
  "sla",
]);

export function deriveAppTitle(path: string): string {
  const clean = path.trim().replace(/^\/+|\/+$/g, "");
  const parts = clean.split("/").filter(Boolean);
  const file = parts[parts.length - 1] ?? clean;
  const stem = file.replace(/\.html?$/i, "");
  if (parts.length <= 1 && /^index$/i.test(stem)) {
    return "Internal App";
  }
  const raw =
    /^index$/i.test(stem) && parts.length >= 2
      ? parts[parts.length - 2]
      : stem;
  const words = raw
    .replace(/[_-]+/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return clean || "Internal App";
  return words
    .map((w) => {
      const lower = w.toLowerCase();
      if (TITLE_ACRONYMS.has(lower)) return lower.toUpperCase();
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join(" ");
}

const FILTERS = [
  { id: "all", label: "All" },
  { id: "code", label: "Code" },
  { id: "design", label: "Design" },
  { id: "test", label: "Tests" },
  { id: "spec", label: "Specs" },
  { id: "deliverable", label: "Deliverables" },
] as const;

type FilterId = (typeof FILTERS)[number]["id"];

type ArtifactCheck = ArtifactVerificationReport["checks"][number];

function checkKindLabel(kind: ArtifactCheck["check"]): string {
  switch (kind) {
    case "syntax":
      return "Syntax";
    case "html-a11y":
      return "HTML & accessibility";
    case "json-yaml":
      return "JSON / YAML";
    case "unit-test":
      return "Unit tests";
    default:
      return String(kind);
  }
}

function matchesFilter(kind: ArtifactMeta["kind"], filter: FilterId): boolean {
  if (filter === "all") return true;
  if (filter === "spec") return kind === "spec" || kind === "data";
  return kind === filter;
}

function kindLabel(kind: ArtifactMeta["kind"]): string {
  switch (kind) {
    case "code":
      return "Code";
    case "design":
      return "Design";
    case "test":
      return "Test";
    case "spec":
      return "Spec";
    case "data":
      return "Data";
    case "deliverable":
      return "Deliverable";
    default:
      return kind;
  }
}

function KindIcon({ kind }: { kind: ArtifactMeta["kind"] }) {
  if (kind === "code") return <FileCode2 size={15} aria-hidden />;
  if (kind === "design") return <Palette size={15} aria-hidden />;
  if (kind === "test") return <FlaskConical size={15} aria-hidden />;
  return <FileText size={15} aria-hidden />;
}

function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDate(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return "";
  return new Date(ts).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}

function VerificationChecksList({
  report,
  id,
}: {
  report: ArtifactVerificationReport;
  id?: string;
}) {
  return (
    <div id={id}>
      {report.summary && (
        <p className="artifactVerifySummary">{report.summary}</p>
      )}
      {report.checks.length > 0 && (
        <ul className="artifactChecksList" aria-label="Verification checks">
          {report.checks.map((chk, idx) => (
            <li
              key={`${chk.check}-${chk.path}-${idx}`}
              className="artifactCheckItem"
              data-ok={chk.ok}
            >
              {chk.ok ? (
                <CircleCheck size={14} aria-hidden />
              ) : (
                <CircleAlert size={14} aria-hidden />
              )}
              <div className="artifactCheckBody">
                <span className="artifactCheckTitle">
                  {checkKindLabel(chk.check)}
                </span>
                {chk.path && (
                  <span className="artifactCheckPath">{chk.path}</span>
                )}
                {chk.detail && (
                  <span className="artifactCheckDetail">{chk.detail}</span>
                )}
                {chk.issues && chk.issues.length > 0 && (
                  <ul className="artifactCheckIssues">
                    {chk.issues.map((issue, issueIdx) => (
                      <li key={issueIdx}>{issue}</li>
                    ))}
                  </ul>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function ArtifactAppRunner({
  office,
  appPath,
  fallbackTitle,
  onClose,
  onViewSource,
}: {
  office: Office;
  appPath: string;
  fallbackTitle?: string;
  onClose: () => void;
  onViewSource?: (path: string) => void;
}) {
  const [preview, setPreview] = useState<ArtifactAppPreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [reloadNonce, setReloadNonce] = useState(0);

  const requestSeq = useRef(0);
  const runnerRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const seq = ++requestSeq.current;
    setLoading(true);
    setLoadError("");
    setPreview(null);

    void (async () => {
      try {
        const res = await api("/api/" + office + "/desk", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ kind: "previewArtifactApp", path: appPath }),
        });
        if (seq !== requestSeq.current) return;
        if (!res.ok) {
          const msg = (await res.text()).trim();
          setLoadError(msg || "Couldn’t load this internal app.");
          return;
        }
        const data = (await res.json()) as {
          preview?: ArtifactAppPreview | null;
        };
        if (seq !== requestSeq.current) return;
        if (!data.preview) {
          setLoadError("This internal app is no longer available to preview.");
        } else {
          setPreview(data.preview);
        }
      } catch {
        if (seq !== requestSeq.current) return;
        setLoadError("Couldn’t reach the server to preview this app.");
      } finally {
        if (seq === requestSeq.current) setLoading(false);
      }
    })();

    return () => {
      requestSeq.current++;
    };
  }, [office, appPath, reloadNonce]);

  useEffect(() => {
    runnerRef.current?.scrollIntoView?.({ block: "nearest" });
    runnerRef.current?.focus?.();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onCloseRef.current();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [office, appPath]);

  const displayTitle =
    preview?.title || fallbackTitle || deriveAppTitle(appPath);
  const displayPath = preview?.path || appPath;

  return (
    <section
      ref={runnerRef}
      tabIndex={-1}
      className="artifactAppRunner"
      aria-label={`Live internal app preview: ${displayTitle}`}
    >
      <header className="artifactAppRunnerHeader">
        <div className="artifactAppRunnerTitleWrap">
          <div className="artifactAppRunnerHeading">
            <AppWindow size={18} aria-hidden />
            <h3>{displayTitle}</h3>
          </div>
          <div className="artifactAppRunnerMeta">
            <span className="artifactAppRunnerPath">{displayPath}</span>
            {preview && (
              <span className="artifactAppFilesBadge">
                {preview.filesIncluded.length}{" "}
                {preview.filesIncluded.length === 1 ? "file" : "files"}
              </span>
            )}
            <span className="artifactAppSandboxBadge">
              <ShieldCheck size={13} aria-hidden /> Sandboxed preview · Offline
            </span>
          </div>
        </div>
        <div className="artifactAppRunnerActions">
          <button
            type="button"
            className="artifactActionBtn"
            disabled={loading}
            onClick={() => setReloadNonce((n) => n + 1)}
          >
            <RotateCw size={14} aria-hidden /> Reload
          </button>
          {onViewSource && (
            <button
              type="button"
              className="artifactActionBtn"
              onClick={() => onViewSource(displayPath)}
            >
              <FileCode2 size={14} aria-hidden /> View source
            </button>
          )}
          <button
            type="button"
            className="artifactActionBtn artifactRunnerCloseBtn"
            onClick={() => onCloseRef.current()}
          >
            <X size={14} aria-hidden /> Close
          </button>
        </div>
      </header>

      {preview && preview.warnings.length > 0 && (
        <div className="artifactAppWarnings" role="note">
          <CircleAlert size={14} aria-hidden />
          <div className="artifactAppWarningsText">
            <strong>Preview notes:</strong> {preview.warnings.join(" · ")}
          </div>
        </div>
      )}

      <div className="artifactAppRunnerBody">
        {loading ? (
          <p className="artifactStatusMsg" role="status">
            Building sandboxed app preview…
          </p>
        ) : loadError ? (
          <div className="artifactAppError" role="alert">
            <p className="artifactStatusMsg">{loadError}</p>
            <button
              type="button"
              className="artifactActionBtn"
              onClick={() => setReloadNonce((n) => n + 1)}
            >
              <RotateCw size={14} aria-hidden /> Try again
            </button>
          </div>
        ) : preview ? (
          <iframe
            key={`${office}:${preview.path}:${reloadNonce}`}
            className="artifactAppFrame"
            sandbox="allow-scripts allow-forms"
            src={preview.url}
            srcDoc={preview.url ? undefined : preview.html}
            title={preview.title}
          />
        ) : null}
      </div>
    </section>
  );
}

export function ArtifactsPanel({
  office,
  artifacts,
  verifications,
}: {
  office: Office;
  artifacts: ArtifactMeta[];
  verifications: ArtifactVerificationReport[];
}) {
  const [filter, setFilter] = useState<FilterId>("all");
  const [query, setQuery] = useState("");
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [runningAppPath, setRunningAppPath] = useState<string | null>(null);
  const [loadedArtifact, setLoadedArtifact] = useState<LoadedArtifact | null>(
    null,
  );
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [copied, setCopied] = useState(false);
  const [expandedCards, setExpandedCards] = useState<Record<string, boolean>>(
    {},
  );
  const [viewerChecksOpen, setViewerChecksOpen] = useState(true);

  const requestSeq = useRef(0);
  const copyTimer = useRef<number | undefined>(undefined);
  const viewerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    requestSeq.current++;
    setSelectedPath(null);
    setRunningAppPath(null);
    setLoadedArtifact(null);
    setLoadError("");
    setLoading(false);
    setCopied(false);
    setExpandedCards({});
  }, [office]);

  useEffect(() => {
    return () => {
      if (copyTimer.current) window.clearTimeout(copyTimer.current);
    };
  }, []);

  useEffect(() => {
    if (!selectedPath || runningAppPath) return;
    viewerRef.current?.scrollIntoView?.({ block: "nearest" });
    viewerRef.current?.focus?.();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        closeViewer();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedPath, runningAppPath]);

  const verificationByProject = useMemo(() => {
    const map = new Map<string, ArtifactVerificationReport>();
    for (const report of verifications) {
      if (!map.has(report.projectId)) {
        map.set(report.projectId, report);
      }
    }
    return map;
  }, [verifications]);

  const runnableApps = useMemo(
    () => getRunnableAppArtifacts(artifacts),
    [artifacts],
  );

  const filterCounts = useMemo(() => {
    const counts: Record<FilterId, number> = {
      all: artifacts.length,
      code: 0,
      design: 0,
      test: 0,
      spec: 0,
      deliverable: 0,
    };
    for (const a of artifacts) {
      if (a.kind === "code") counts.code++;
      else if (a.kind === "design") counts.design++;
      else if (a.kind === "test") counts.test++;
      else if (a.kind === "spec" || a.kind === "data") counts.spec++;
      else if (a.kind === "deliverable") counts.deliverable++;
    }
    return counts;
  }, [artifacts]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return artifacts.filter((a) => {
      if (!matchesFilter(a.kind, filter)) return false;
      if (!q) return true;
      const haystack = [
        a.path,
        a.kind,
        a.department,
        a.author,
        a.summary,
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [artifacts, filter, query]);

  const selectedMeta = useMemo(
    () => artifacts.find((a) => a.path === selectedPath) ?? null,
    [artifacts, selectedPath],
  );

  const selectedReport = selectedMeta
    ? verificationByProject.get(selectedMeta.projectId)
    : undefined;

  async function openArtifact(item: ArtifactMeta) {
    setRunningAppPath(null);
    setSelectedPath(item.path);
    setLoadedArtifact(null);
    setLoadError("");
    setLoading(true);
    setCopied(false);
    setViewerChecksOpen(true);

    const seq = ++requestSeq.current;
    try {
      const res = await api("/api/" + office + "/desk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "readArtifact", path: item.path }),
      });
      if (seq !== requestSeq.current) return;
      if (!res.ok) {
        const msg = (await res.text()).trim();
        setLoadError(msg || "Couldn’t load this artifact.");
        setLoading(false);
        return;
      }
      const data = (await res.json()) as { artifact?: LoadedArtifact | null };
      if (seq !== requestSeq.current) return;
      if (!data.artifact) {
        setLoadError("This artifact is no longer available.");
      } else {
        setLoadedArtifact(data.artifact);
      }
    } catch {
      if (seq !== requestSeq.current) return;
      setLoadError("Couldn’t reach the server to read this artifact.");
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }

  function closeViewer() {
    requestSeq.current++;
    setSelectedPath(null);
    setLoadedArtifact(null);
    setLoadError("");
    setLoading(false);
    setCopied(false);
  }

  function openApp(path: string) {
    closeViewer();
    setRunningAppPath(path);
  }

  function closeApp() {
    setRunningAppPath(null);
  }

  async function copyContent() {
    if (!loadedArtifact?.content) return;
    try {
      await navigator.clipboard.writeText(loadedArtifact.content);
      setCopied(true);
      if (copyTimer.current) window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  function toggleCardChecks(key: string) {
    setExpandedCards((prev) => ({ ...prev, [key]: !prev[key] }));
  }

  const hasFilters = filter !== "all" || query.trim().length > 0;

  return (
    <div
      className="artifactsPanel"
      role="region"
      aria-label="Company artifacts library"
    >
      {runningAppPath && (
        <ArtifactAppRunner
          office={office}
          appPath={runningAppPath}
          onClose={closeApp}
          onViewSource={(path) => {
            const match = artifacts.find((a) => a.path === path);
            if (match) {
              void openArtifact(match);
            } else {
              closeApp();
            }
          }}
        />
      )}

      {runnableApps.length > 0 && (
        <section
          className="artifactAppsSection"
          aria-label="Internal apps built by your team"
        >
          <header className="artifactAppsHeader">
            <div className="artifactAppsHeading">
              <span className="artifactAppsIcon" aria-hidden="true">
                <AppWindow size={18} />
              </span>
              <div>
                <h3>Internal apps built by your team</h3>
                <p>
                  Launch interactive HTML &amp; JS prototypes directly inside an
                  offline sandbox.
                </p>
              </div>
            </div>
            <span className="artifactAppsCount">
              {runnableApps.length}{" "}
              {runnableApps.length === 1 ? "app" : "apps"}
            </span>
          </header>

          <div className="artifactAppsGrid" role="list">
            {runnableApps.map((app) => {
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
                    {app.createdAt > 0 && (
                      <span>{formatDate(app.createdAt)}</span>
                    )}
                  </div>
                  <div className="artifactAppCardActions">
                    <button
                      type="button"
                      className="artifactPrimaryBtn"
                      onClick={() => openApp(app.path)}
                    >
                      <Play size={13} aria-hidden /> Open app
                    </button>
                    <button
                      type="button"
                      className="artifactActionBtn"
                      onClick={() => void openArtifact(app)}
                    >
                      <FileCode2 size={14} aria-hidden /> View source
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      )}

      <div className="artifactsToolbar">
        <div className="artifactsSearchRow">
          <label>
            <Search size={16} aria-hidden />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search path, department, author, or summary"
              aria-label="Search company artifacts"
            />
          </label>
          {hasFilters && (
            <button
              type="button"
              className="artifactsClearBtn"
              onClick={() => {
                setFilter("all");
                setQuery("");
              }}
            >
              Reset filters
            </button>
          )}
          <span className="artifactsCount">
            {filtered.length}{" "}
            {filtered.length === 1 ? "artifact" : "artifacts"}
          </span>
        </div>

        <div
          className="artifactsFilters"
          role="group"
          aria-label="Filter artifacts by kind"
        >
          {FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              className="artifactsFilterBtn"
              aria-pressed={filter === f.id}
              onClick={() => setFilter(f.id)}
            >
              {f.label}
              <span className="artifactsFilterCount">{filterCounts[f.id]}</span>
            </button>
          ))}
        </div>
      </div>

      {artifacts.length === 0 ? (
        <div className="artifactsEmpty">
          <FolderCode size={28} aria-hidden />
          <h3>No saved artifacts yet</h3>
          <p>
            When your team finishes assignments with code, UI prototypes, tests,
            specs, or deliverables, every saved file and host verification check
            appears here.
          </p>
        </div>
      ) : filtered.length === 0 ? (
        <div className="artifactsEmpty">
          <Search size={24} aria-hidden />
          <h3>No matching artifacts</h3>
          <p>Try a different keyword or switch back to all artifact kinds.</p>
          <button
            type="button"
            className="artifactsClearBtn"
            onClick={() => {
              setFilter("all");
              setQuery("");
            }}
          >
            Show all artifacts
          </button>
        </div>
      ) : (
        <div
          className="artifactsLayout"
          data-inspecting={selectedPath ? "true" : "false"}
        >
          <div className="artifactsList" role="list">
            {filtered.map((item) => {
              const report = verificationByProject.get(item.projectId);
              const isSelected = selectedPath === item.path;
              const checksOpen = !!expandedCards[item.id];
              const checksPanelId = "artifact-checks-" + item.id;
              return (
                <article
                  key={item.id}
                  role="listitem"
                  className="artifactCard"
                  data-selected={isSelected ? "true" : "false"}
                >
                  <button
                    type="button"
                    className="artifactCardMain"
                    aria-current={isSelected ? "true" : undefined}
                    aria-label={`Inspect artifact ${item.path}`}
                    onClick={() => void openArtifact(item)}
                  >
                    <div className="artifactCardTop">
                      <span className="artifactPath">
                        <KindIcon kind={item.kind} />
                        {item.path}
                      </span>
                      <span className="artifactKind" data-kind={item.kind}>
                        {kindLabel(item.kind)}
                      </span>
                    </div>
                    {item.summary && (
                      <p className="artifactSummary">{item.summary}</p>
                    )}
                    <div className="artifactMetaRow">
                      <span className="artifactDept">{item.department}</span>
                      <span>{item.author}</span>
                      <span>{formatSize(item.size)}</span>
                      {item.createdAt > 0 && (
                        <span>{formatDate(item.createdAt)}</span>
                      )}
                    </div>
                  </button>

                  {isRunnableHtmlArtifact(item.path) && (
                    <div className="artifactCardAppBar">
                      <button
                        type="button"
                        className="artifactPrimaryBtn artifactCardOpenAppBtn"
                        onClick={() => openApp(item.path)}
                      >
                        <Play size={13} aria-hidden /> Open app
                      </button>
                    </div>
                  )}

                  {report && (
                    <div className="artifactVerifyRow">
                      <button
                        type="button"
                        className="artifactVerifyToggle"
                        data-ok={report.ok ? "true" : "false"}
                        aria-expanded={checksOpen}
                        aria-controls={checksPanelId}
                        onClick={() => toggleCardChecks(item.id)}
                      >
                        {report.ok ? (
                          <CircleCheck size={14} aria-hidden />
                        ) : (
                          <CircleAlert size={14} aria-hidden />
                        )}
                        {report.ok
                          ? `Verified (${report.passed})`
                          : `${report.failed} check ${report.failed === 1 ? "issue" : "issues"}`}
                        {checksOpen ? (
                          <ChevronDown size={14} aria-hidden />
                        ) : (
                          <ChevronRight size={14} aria-hidden />
                        )}
                      </button>
                      {checksOpen && (
                        <VerificationChecksList
                          report={report}
                          id={checksPanelId}
                        />
                      )}
                    </div>
                  )}
                </article>
              );
            })}
          </div>

          {selectedPath && (
            <aside
              ref={viewerRef}
              tabIndex={-1}
              className="artifactViewer"
              aria-label={`Artifact viewer: ${selectedPath}`}
            >
              <header className="artifactViewerHeader">
                <div className="artifactViewerTitleWrap">
                  <h3>{selectedPath}</h3>
                  {selectedMeta && (
                    <div className="artifactMetaRow">
                      <span
                        className="artifactKind"
                        data-kind={selectedMeta.kind}
                      >
                        {kindLabel(selectedMeta.kind)}
                      </span>
                      <span className="artifactDept">
                        {selectedMeta.department}
                      </span>
                      <span>{selectedMeta.author}</span>
                      <span>{formatSize(selectedMeta.size)}</span>
                    </div>
                  )}
                </div>
                <div className="artifactViewerActions">
                  {isRunnableHtmlArtifact(selectedPath) && (
                    <button
                      type="button"
                      className="artifactPrimaryBtn"
                      onClick={() => openApp(selectedPath)}
                    >
                      <Play size={13} aria-hidden /> Open app
                    </button>
                  )}
                  <button
                    type="button"
                    className="artifactActionBtn"
                    disabled={!loadedArtifact?.content}
                    aria-label={
                      copied ? "Copied artifact content" : "Copy artifact content"
                    }
                    onClick={() => void copyContent()}
                  >
                    {copied ? (
                      <>
                        <Check size={14} aria-hidden /> Copied
                      </>
                    ) : (
                      <>
                        <Copy size={14} aria-hidden /> Copy
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    className="artifactCloseBtn"
                    aria-label="Close artifact viewer"
                    onClick={closeViewer}
                  >
                    <X size={16} aria-hidden />
                  </button>
                </div>
              </header>

              {selectedReport && (
                <div className="artifactViewerVerify">
                  <button
                    type="button"
                    className="artifactVerifyToggle"
                    data-ok={selectedReport.ok ? "true" : "false"}
                    aria-expanded={viewerChecksOpen}
                    aria-controls="artifact-viewer-checks"
                    onClick={() => setViewerChecksOpen((v) => !v)}
                  >
                    {selectedReport.ok ? (
                      <CircleCheck size={14} aria-hidden />
                    ) : (
                      <CircleAlert size={14} aria-hidden />
                    )}
                    {selectedReport.ok
                      ? `Verified · ${selectedReport.passed} passed`
                      : `${selectedReport.failed} check ${selectedReport.failed === 1 ? "issue" : "issues"} (${selectedReport.passed} passed)`}
                    {viewerChecksOpen ? (
                      <ChevronDown size={14} aria-hidden />
                    ) : (
                      <ChevronRight size={14} aria-hidden />
                    )}
                  </button>
                  {viewerChecksOpen && (
                    <VerificationChecksList
                      report={selectedReport}
                      id="artifact-viewer-checks"
                    />
                  )}
                </div>
              )}

              <div className="artifactViewerBody">
                {loading ? (
                  <p className="artifactStatusMsg" role="status">
                    Loading artifact…
                  </p>
                ) : loadError ? (
                  <p className="artifactStatusMsg" role="alert">
                    {loadError}
                  </p>
                ) : loadedArtifact ? (
                  <pre className="artifactCode">
                    <code>{loadedArtifact.content}</code>
                  </pre>
                ) : null}
              </div>
            </aside>
          )}
        </div>
      )}
    </div>
  );
}
