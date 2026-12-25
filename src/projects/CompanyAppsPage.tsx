import { useEffect, useMemo, useRef, useState } from "react";
import {
  AppWindow,
  ArrowLeft,
  ArrowUpRight,
  Check,
  ChevronDown,
  CircleAlert,
  CircleCheck,
  Copy,
  Database,
  FileCode2,
  FolderCode,
  LayoutGrid,
  MessageSquare,
  Play,
  RotateCw,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import type { OfficeService } from "../../server/operations/officeService";
import type { CompanyToolsView } from "../../server/extensions/companyTools";
import type { RecurringOperationView } from "../../server/operations/recurringOperations";
import type { Office } from "../contracts";
import { api } from "../api";
import { readAppsQuery, visitApps, visitProject, type AppsTab } from "../app/routes";
import { CompanyTools } from "../extensions/CompanyTools";
import { LocalCrmBoard } from "./LocalCrmBoard";
import {
  ArtifactsPanel,
  deriveAppTitle,
  type ArtifactAppPreview,
  type ArtifactMeta,
} from "./ArtifactsPanel";
import "./companyApps.css";

type View = ReturnType<OfficeService["view"]>;

export type InternalAppEntry = {
  id: string;
  kind: "web-app" | "crm";
  title: string;
  entry: string;
  department: string;
  author: string;
  status: "verified" | "issues" | "active" | "unverified";
  summary: string;
  fileCount: number;
  updatedAt: number;
};

type LoadedSource = ArtifactMeta & { content: string };

function formatUpdatedDate(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return "";
  return new Date(ts).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}

function StatusBadge({ status }: { status: InternalAppEntry["status"] }) {
  if (status === "verified") {
    return (
      <span className="caStatusBadge" data-tone="ok">
        <CircleCheck size={13} aria-hidden /> Verified
      </span>
    );
  }
  if (status === "issues") {
    return (
      <span className="caStatusBadge" data-tone="warn">
        <CircleAlert size={13} aria-hidden /> Check issues
      </span>
    );
  }
  if (status === "active") {
    return (
      <span className="caStatusBadge" data-tone="ok">
        <CircleCheck size={13} aria-hidden /> Active
      </span>
    );
  }
  return (
    <span className="caStatusBadge" data-tone="neutral">
      Unverified
    </span>
  );
}

function SourceInspectorDrawer({
  office,
  path,
  onClose,
  onOpenFiles,
}: {
  office: Office;
  path: string;
  onClose: () => void;
  onOpenFiles: () => void;
}) {
  const [loaded, setLoaded] = useState<LoadedSource | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [copied, setCopied] = useState(false);
  const requestSeq = useRef(0);
  const copyTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    const seq = ++requestSeq.current;
    setLoading(true);
    setLoadError("");
    setLoaded(null);
    setCopied(false);

    void (async () => {
      try {
        const res = await api("/api/" + office + "/desk", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ kind: "readArtifact", path }),
        });
        if (seq !== requestSeq.current) return;
        if (!res.ok) {
          const msg = (await res.text()).trim();
          setLoadError(msg || "Couldn’t load this source file.");
          return;
        }
        const payload = (await res.json()) as {
          artifact?: LoadedSource | null;
        };
        if (seq !== requestSeq.current) return;
        if (!payload.artifact) {
          setLoadError("This source file is no longer available.");
        } else {
          setLoaded(payload.artifact);
        }
      } catch {
        if (seq !== requestSeq.current) return;
        setLoadError("Couldn’t reach the server to read this source file.");
      } finally {
        if (seq === requestSeq.current) setLoading(false);
      }
    })();

    return () => {
      requestSeq.current++;
    };
  }, [office, path]);

  useEffect(() => {
    return () => {
      if (copyTimer.current) window.clearTimeout(copyTimer.current);
    };
  }, []);

  async function copyCode() {
    if (!loaded?.content) return;
    try {
      await navigator.clipboard.writeText(loaded.content);
      setCopied(true);
      if (copyTimer.current) window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div
      className="caSourceDrawer"
      role="region"
      aria-label={`Source code: ${path}`}
    >
      <div className="caSourceDrawerBar">
        <div className="caSourceDrawerTitle">
          <FileCode2 size={15} aria-hidden />
          <code>{path}</code>
        </div>
        <div className="caSourceDrawerActions">
          <button
            type="button"
            className="caSecondaryBtn"
            disabled={!loaded?.content}
            onClick={() => void copyCode()}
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
            className="caSecondaryBtn"
            onClick={onOpenFiles}
          >
            <FolderCode size={14} aria-hidden /> All source files
          </button>
          <button
            type="button"
            className="caIconBtn"
            aria-label="Close source preview"
            onClick={onClose}
          >
            <X size={16} aria-hidden />
          </button>
        </div>
      </div>

      <div className="caSourceDrawerBody">
        {loading ? (
          <p className="caStatusMsg" role="status">
            Loading source file…
          </p>
        ) : loadError ? (
          <p className="caStatusMsg caStatusError" role="alert">
            {loadError}
          </p>
        ) : loaded ? (
          <pre className="caCodeBlock">
            <code>{loaded.content}</code>
          </pre>
        ) : null}
      </div>
    </div>
  );
}

function DirectAppRunner({
  office,
  appEntry,
  matchedApp,
  matchedArtifact,
}: {
  office: Office;
  appEntry: string;
  matchedApp?: InternalAppEntry;
  matchedArtifact?: ArtifactMeta;
}) {
  const [preview, setPreview] = useState<ArtifactAppPreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [reloadNonce, setReloadNonce] = useState(0);
  const [sourceOpen, setSourceOpen] = useState(false);
  const requestSeq = useRef(0);

  useEffect(() => {
    setSourceOpen(false);
  }, [office, appEntry]);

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
          body: JSON.stringify({ kind: "previewArtifactApp", path: appEntry }),
        });
        if (seq !== requestSeq.current) return;
        if (!res.ok) {
          const msg = (await res.text()).trim();
          setLoadError(msg || "Couldn’t load this internal app.");
          return;
        }
        const payload = (await res.json()) as {
          preview?: ArtifactAppPreview | null;
        };
        if (seq !== requestSeq.current) return;
        if (!payload.preview) {
          setLoadError("This internal app is no longer available to preview.");
        } else {
          setPreview(payload.preview);
        }
      } catch {
        if (seq !== requestSeq.current) return;
        setLoadError("Couldn’t reach the server to launch this app.");
      } finally {
        if (seq === requestSeq.current) setLoading(false);
      }
    })();

    return () => {
      requestSeq.current++;
    };
  }, [office, appEntry, reloadNonce]);

  const displayTitle =
    matchedApp?.title || preview?.title || deriveAppTitle(appEntry);
  const displayPath = preview?.path || appEntry;
  const author = matchedApp?.author || matchedArtifact?.author || "";
  const department =
    matchedApp?.department || matchedArtifact?.department || "";
  const authorMeta =
    author && department
      ? `${author} (${department})`
      : author || department || "";

  return (
    <div
      className="caRunnerCard"
      role="region"
      aria-label={`Live internal app: ${displayTitle}`}
    >
      <div className="caAppHeader">
        <div className="caAppHeaderLeft">
          <button
            type="button"
            className="caBackBtn"
            onClick={() => visitApps(office)}
          >
            <ArrowLeft size={15} aria-hidden /> All apps
          </button>
          <span className="caHeaderDivider" aria-hidden="true" />
          <div className="caAppTitleBlock">
            <div className="caAppTitleRow">
              <span className="caAppMiniIcon" aria-hidden="true">
                <AppWindow size={16} />
              </span>
              <h2 className="caAppTitle">{displayTitle}</h2>
              {matchedApp && <StatusBadge status={matchedApp.status} />}
            </div>
            <div className="caAppMetaPills">
              <code className="caEntryPill">{displayPath}</code>
              {(matchedApp || preview) && (
                <span className="caCountChip">
                  {matchedApp
                    ? `${matchedApp.fileCount} ${matchedApp.fileCount === 1 ? "file" : "files"}`
                    : `${preview!.filesIncluded.length} ${preview!.filesIncluded.length === 1 ? "file" : "files"}`}
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="caAppHeaderActions">
          <button
            type="button"
            className={
              sourceOpen ? "caSecondaryBtn caSecondaryActive" : "caSecondaryBtn"
            }
            aria-expanded={sourceOpen}
            onClick={() => setSourceOpen((open) => !open)}
          >
            <FileCode2 size={14} aria-hidden /> View source
          </button>
          <button
            type="button"
            className="caSecondaryBtn"
            disabled={loading}
            onClick={() => setReloadNonce((n) => n + 1)}
          >
            <RotateCw size={14} aria-hidden /> Reload app
          </button>
        </div>
      </div>

      {preview && preview.warnings.length > 0 && (
        <div className="caPreviewNotes" role="note">
          <CircleAlert size={14} aria-hidden />
          <div>
            <strong>Preview notes:</strong> {preview.warnings.join(" · ")}
          </div>
        </div>
      )}

      {sourceOpen && (
        <SourceInspectorDrawer
          office={office}
          path={displayPath}
          onClose={() => setSourceOpen(false)}
          onOpenFiles={() => visitApps(office, { tab: "files" })}
        />
      )}

      <div className="caAppFrameWrap">
        {loading ? (
          <div className="caLoadingSkeleton" role="status">
            <div className="caSkelBar caSkelWide" />
            <div className="caSkelBar caSkelMed" />
            <div className="caSkelGrid">
              <div className="caSkelBox" />
              <div className="caSkelBox" />
            </div>
            <p className="caStatusMsg">Launching sandboxed app preview…</p>
          </div>
        ) : loadError ? (
          <div className="caErrorState" role="alert">
            <CircleAlert size={22} aria-hidden />
            <p>{loadError}</p>
            <div className="caErrorActions">
              <button
                type="button"
                className="caPrimaryBtn"
                onClick={() => setReloadNonce((n) => n + 1)}
              >
                <RotateCw size={14} aria-hidden /> Retry
              </button>
              <button
                type="button"
                className="caSecondaryBtn"
                onClick={() => visitApps(office)}
              >
                Back to all apps
              </button>
            </div>
          </div>
        ) : preview ? (
          <iframe
            key={`${office}:${preview.path}:${reloadNonce}`}
            className="caAppFrame"
            sandbox="allow-scripts allow-forms"
            src={preview.url}
            srcDoc={preview.url ? undefined : preview.html}
            title={displayTitle}
          />
        ) : null}
      </div>

      <div className="caAppFooter">
        <ShieldCheck size={14} aria-hidden />
        <span>
          Offline sandbox · No external network, cookies, or host API access
          {authorMeta ? ` · Built by ${authorMeta}` : ""}
        </span>
      </div>
    </div>
  );
}

function LocalCrmPanel({
  office,
  recurringOperations,
  projects,
  openAutomations,
  openWork,
  openProject,
  sendDesk,
  onSyncDesk,
}: {
  office: Office;
  recurringOperations: RecurringOperationView[];
  projects: Array<{ id: string; goal: string; state: string }>;
  openAutomations: () => void;
  openWork: () => void;
  openProject: (projectId: string) => void;
  sendDesk: (action?: object) => Promise<View | undefined>;
  onSyncDesk: () => void;
}) {
  const [toolsView, setToolsView] = useState<CompanyToolsView>();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const seqRef = useRef(0);

  async function requestTools(input?: object) {
    const res = await api(
      "/api/" + office + "/extensions",
      input
        ? {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              ...((window as unknown as { officeDesktop?: unknown })
                .officeDesktop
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

  async function refreshTools() {
    const seq = ++seqRef.current;
    setLoading(true);
    setLoadError("");
    try {
      const lib = (await requestTools()) as {
        companyTools?: CompanyToolsView;
      };
      if (seq !== seqRef.current) return;
      if (lib.companyTools) {
        setToolsView(lib.companyTools);
      } else {
        setToolsView(undefined);
        setLoadError("Local CRM is unavailable in this workspace.");
      }
    } catch (e) {
      if (seq !== seqRef.current) return;
      setToolsView(undefined);
      setLoadError(
        e instanceof Error ? e.message : "Could not load Local CRM.",
      );
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }

  useEffect(() => {
    setToolsView(undefined);
    void refreshTools();
    return () => {
      seqRef.current++;
    };
  }, [office]);

  const toolsMode = toolsView?.mode;
  useEffect(() => {
    if (toolsMode) {
      setSettingsOpen(toolsMode !== "local");
    }
  }, [office, toolsMode]);

  const gmailReady = Boolean(
    toolsView?.google?.some(
      (g) =>
        g.service === "sender" &&
        !g.error &&
        Boolean(g.manager) &&
        Boolean(g.account || g.persistent),
    ),
  );

  async function handleSendDraft(draftId: string) {
    const res = await sendDesk({
      kind: "recurringOperation",
      op: "sendDraft",
      draftId,
    });
    if (!res) {
      throw new Error(
        "Could not dispatch outreach draft. Check Gmail sender in Tools.",
      );
    }
    await refreshTools();
  }

  async function handleDismissDraft(draftId: string) {
    const res = await sendDesk({
      kind: "recurringOperation",
      op: "dismissDraft",
      draftId,
    });
    if (!res) {
      throw new Error("Could not dismiss outreach draft.");
    }
  }

  async function handleDraftProposal(
    lead: CompanyToolsView["leads"][number],
  ): Promise<boolean> {
    const companyName = (lead.company || lead.domain).trim();
    const fitLine = lead.serviceFit?.trim()
      ? ` Service fit: ${lead.serviceFit.trim()}.`
      : "";
    const nextLine = lead.next?.trim()
      ? ` Current next step: ${lead.next.trim()}.`
      : "";
    const goal =
      `Proposal for ${companyName} (${lead.domain}) — tailored client proposal and scoping brief.` +
      fitLine +
      nextLine +
      " Prepare a concise, client-ready proposal outline covering problem framing, recommended solution scope, phased timeline, deliverables, and discovery call agenda using internal context only (no external email or spending).";
    const success = `A concrete, tailored client proposal and scoping brief for ${companyName} (${lead.domain}) ready for owner review.`;
    const res = await sendDesk({
      kind: "start",
      id: crypto.randomUUID(),
      goal: goal.slice(0, 1400),
      success: success.slice(0, 1400),
      due: "",
      limit: 20,
      employee: "",
      recall: true,
    });
    return Boolean(res);
  }

  return (
    <div className="caCrmWrap">
      <div className="caPanelHeader">
        <div className="caPanelHeading">
          <span className="caCardIcon caCardIconCrm" aria-hidden="true">
            <Database size={18} />
          </span>
          <div>
            <h2>Local CRM</h2>
            <p>
              Track prospects across pipeline stages, link outreach drafts, and
              manage local records shared with your granted manager.
            </p>
          </div>
        </div>
        {toolsView && (
          <StatusBadge
            status={toolsView.mode === "local" ? "active" : "unverified"}
          />
        )}
      </div>

      {loading && !toolsView ? (
        <p className="caStatusMsg" role="status">
          Loading Local CRM…
        </p>
      ) : loadError ? (
        <div className="caErrorState" role="alert">
          <CircleAlert size={20} aria-hidden />
          <p>{loadError}</p>
          <button
            type="button"
            className="caSecondaryBtn"
            onClick={() => void refreshTools()}
          >
            <RotateCw size={14} aria-hidden /> Retry
          </button>
        </div>
      ) : toolsView ? (
        <>
          {toolsView.mode === "local" && (
            <LocalCrmBoard
              view={toolsView}
              recurringOperations={recurringOperations}
              projects={projects}
              request={(input) => requestTools(input)}
              onSynced={(next) => {
                setToolsView(next);
                onSyncDesk();
              }}
              openAutomations={openAutomations}
              openWork={openWork}
              openProject={openProject}
              gmailReady={gmailReady}
              onSendDraft={handleSendDraft}
              onDismissDraft={handleDismissDraft}
              onDraftProposal={handleDraftProposal}
            />
          )}
          <details
            className="caCrmSettings"
            open={settingsOpen}
            onToggle={(e) => setSettingsOpen(e.currentTarget.open)}
          >
            <summary>
              <span>CRM permissions, manager access &amp; outbox settings</span>
              <ChevronDown
                className="caCrmSettingsChevron"
                size={15}
                aria-hidden
              />
            </summary>
            <div className="caCrmSettingsBody">
              <CompanyTools
                key={office + ":crm"}
                initial={toolsView}
                section="crm"
                request={(input) => requestTools(input)}
                refresh={async () => {
                  await refreshTools();
                  onSyncDesk();
                }}
              />
            </div>
          </details>
        </>
      ) : null}
    </div>
  );
}

export function CompanyAppsPage({
  office,
  data,
  send,
  busy,
  error,
  open,
}: {
  office: Office;
  data: View & { internalApps?: InternalAppEntry[] };
  send: (action?: object) => Promise<View | undefined>;
  busy: boolean;
  error: string;
  open: (page: number) => void;
}) {
  const [query, setQuery] = useState(readAppsQuery);
  const [overviewSourcePath, setOverviewSourcePath] = useState<string | null>(
    null,
  );

  useEffect(() => {
    const sync = () => setQuery(readAppsQuery());
    sync();
    window.addEventListener("popstate", sync);
    return () => window.removeEventListener("popstate", sync);
  }, [office]);

  useEffect(() => {
    setOverviewSourcePath(null);
  }, [office, query.app, query.tab]);

  const internalApps = useMemo<InternalAppEntry[]>(
    () => data.internalApps ?? [],
    [data.internalApps],
  );
  const webApps = useMemo(
    () => internalApps.filter((entry) => entry.kind === "web-app"),
    [internalApps],
  );
  const crmApp = useMemo(
    () => internalApps.find((entry) => entry.kind === "crm"),
    [internalApps],
  );
  const artifacts = data.artifacts ?? [];
  const verifications = data.artifactVerifications ?? [];

  const activeTab: AppsTab | "runner" = query.app ? "runner" : query.tab;

  const matchedApp = query.app
    ? webApps.find((a) => a.entry === query.app)
    : undefined;
  const matchedArtifact = query.app
    ? artifacts.find((a) => a.path === query.app)
    : undefined;

  return (
    <div className="companyAppsRoot">
      {error && (
        <div className="caErrorBanner" role="alert">
          <CircleAlert size={16} aria-hidden />
          <span>{error}</span>
          <button
            type="button"
            className="caSecondaryBtn"
            disabled={busy}
            onClick={() => void send()}
          >
            Retry
          </button>
        </div>
      )}

      <div className="caSubnavRow">
        <div
          className="caSubnav"
          role="group"
          aria-label="Apps and internal tools views"
        >
          <button
            type="button"
            className="caTabBtn"
            aria-pressed={activeTab === "overview"}
            onClick={() => visitApps(office, { tab: "overview" })}
          >
            <LayoutGrid size={15} aria-hidden />
            <span>All apps</span>
            <span className="caTabBadge">{webApps.length}</span>
          </button>

          <button
            type="button"
            className="caTabBtn"
            aria-pressed={activeTab === "crm"}
            onClick={() => visitApps(office, { tab: "crm" })}
          >
            <Database size={15} aria-hidden />
            <span>Local CRM</span>
            {crmApp && (
              <span
                className="caStatusDot"
                title="Local CRM active"
                aria-hidden="true"
              />
            )}
          </button>

          <button
            type="button"
            className="caTabBtn"
            aria-pressed={activeTab === "files"}
            onClick={() => visitApps(office, { tab: "files" })}
          >
            <FolderCode size={15} aria-hidden />
            <span>Source files</span>
            <span className="caTabBadge">{artifacts.length}</span>
          </button>
        </div>
      </div>

      {query.app ? (
        <DirectAppRunner
          office={office}
          appEntry={query.app}
          matchedApp={matchedApp}
          matchedArtifact={matchedArtifact}
        />
      ) : query.tab === "crm" ? (
        <LocalCrmPanel
          office={office}
          recurringOperations={data.recurringOperations ?? []}
          projects={data.projects ?? []}
          openAutomations={() => open(16)}
          openWork={() => open(12)}
          openProject={(projectId) => visitProject(office, projectId)}
          sendDesk={send}
          onSyncDesk={() => {
            if (!busy) void send();
          }}
        />
      ) : query.tab === "files" ? (
        <div className="workspace caFilesWrap">
          <ArtifactsPanel
            office={office}
            artifacts={artifacts}
            verifications={verifications}
          />
        </div>
      ) : (
        <div className="caOverview">
          <div className="caHero">
            <div className="caHeroCopy">
              <div className="caHeroEyebrow">
                <Sparkles size={13} aria-hidden /> Shared studio workspace
              </div>
              <h2>Apps &amp; internal tools</h2>
              <p>
                Web apps and internal tools built by your team appear here and
                in the sidebar sub-menu — ready for both you and your AI team to
                open and use.
              </p>
            </div>
            <div className="caHeroStats" aria-label="Workspace app summary">
              <div className="caHeroStat">
                <strong>{webApps.length}</strong>
                <span>{webApps.length === 1 ? "Web app" : "Web apps"}</span>
              </div>
              <div className="caHeroStat">
                <strong>{crmApp ? crmApp.fileCount : 0}</strong>
                <span>{crmApp ? "CRM leads" : "Local CRM"}</span>
              </div>
              <div className="caHeroStat">
                <strong>{artifacts.length}</strong>
                <span>
                  {artifacts.length === 1 ? "Source file" : "Source files"}
                </span>
              </div>
            </div>
          </div>

          {overviewSourcePath && (
            <SourceInspectorDrawer
              office={office}
              path={overviewSourcePath}
              onClose={() => setOverviewSourcePath(null)}
              onOpenFiles={() => visitApps(office, { tab: "files" })}
            />
          )}

          {webApps.length === 0 && !crmApp ? (
            <div className="caEmptyState">
              <span className="caEmptyIcon" aria-hidden="true">
                <LayoutGrid size={26} />
              </span>
              <h3>No internal apps built yet</h3>
              <p>
                When your team builds a web app, calculator, dashboard, or Local
                CRM for a goal, it will appear here and under Apps in the
                sidebar automatically.
              </p>
              <div className="caEmptyActions">
                <button
                  type="button"
                  className="caPrimaryBtn"
                  onClick={() => open(12)}
                >
                  Open Work board <ArrowUpRight size={15} aria-hidden />
                </button>
                <button
                  type="button"
                  className="caSecondaryBtn"
                  onClick={() => open(9)}
                >
                  <MessageSquare size={14} aria-hidden /> Message CEO
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="caSection">
                <div className="caSectionHeader">
                  <h3>Built web apps</h3>
                  <span className="caSectionCount">
                    {webApps.length} {webApps.length === 1 ? "app" : "apps"}
                  </span>
                </div>

                {webApps.length === 0 ? (
                  <div className="caInlineEmpty">
                    <AppWindow size={18} aria-hidden />
                    <div>
                      <strong>No web apps built yet</strong>
                      <p>
                        Ask your team in Work to build an HTML/JS prototype,
                        calculator, or dashboard and it will launch here in an
                        offline sandbox.
                      </p>
                    </div>
                    <button
                      type="button"
                      className="caSecondaryBtn"
                      onClick={() => open(12)}
                    >
                      Open Work board
                    </button>
                  </div>
                ) : (
                  <div className="caGrid" role="list">
                    {webApps.map((app) => (
                      <div key={app.id} role="listitem" className="caCard">
                        <div className="caCardTop">
                          <span className="caCardIcon" aria-hidden="true">
                            <AppWindow size={18} />
                          </span>
                          <div className="caCardTitleWrap">
                            <h4>{app.title}</h4>
                            <code className="caEntryPill">{app.entry}</code>
                          </div>
                          <StatusBadge status={app.status} />
                        </div>

                        {app.summary && (
                          <p className="caCardSummary">{app.summary}</p>
                        )}

                        <div className="caCardMeta">
                          {app.department && (
                            <span className="caDeptPill">{app.department}</span>
                          )}
                          {app.author && <span>{app.author}</span>}
                          <span>
                            {app.fileCount}{" "}
                            {app.fileCount === 1 ? "file" : "files"}
                          </span>
                          {app.updatedAt > 0 && (
                            <span>{formatUpdatedDate(app.updatedAt)}</span>
                          )}
                        </div>

                        <div className="caCardActions">
                          <button
                            type="button"
                            className="caPrimaryBtn"
                            onClick={() =>
                              visitApps(office, { app: app.entry })
                            }
                          >
                            <Play size={13} aria-hidden /> Open app
                          </button>
                          <button
                            type="button"
                            className="caSecondaryBtn"
                            onClick={() => setOverviewSourcePath(app.entry)}
                          >
                            <FileCode2 size={14} aria-hidden /> View source
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="caSection">
                <div className="caSectionHeader">
                  <h3>Internal tools</h3>
                </div>

                <div className="caToolCard">
                  <div className="caToolCardLead">
                    <span
                      className="caCardIcon caCardIconCrm"
                      aria-hidden="true"
                    >
                      <Database size={18} />
                    </span>
                    <div className="caToolCardBody">
                      <div className="caToolCardTitleRow">
                        <h4>Local CRM</h4>
                        {crmApp ? (
                          <StatusBadge status={crmApp.status} />
                        ) : (
                          <span className="caStatusBadge" data-tone="neutral">
                            Not set up
                          </span>
                        )}
                      </div>
                      <p className="caCardSummary">
                        {crmApp?.summary ||
                          "Store prospect domains, pipeline stages, and next steps locally with explicit owner permissions."}
                      </p>
                      {crmApp && (
                        <div className="caCardMeta">
                          {crmApp.department && (
                            <span className="caDeptPill">
                              {crmApp.department}
                            </span>
                          )}
                          <span>
                            {crmApp.fileCount}{" "}
                            {crmApp.fileCount === 1 ? "lead" : "leads"}
                          </span>
                          {crmApp.author && <span>{crmApp.author}</span>}
                          {crmApp.updatedAt > 0 && (
                            <span>{formatUpdatedDate(crmApp.updatedAt)}</span>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="caToolCardAction">
                    <button
                      type="button"
                      className="caSecondaryBtn"
                      onClick={() => visitApps(office, { tab: "crm" })}
                    >
                      Open Local CRM <ArrowUpRight size={14} aria-hidden />
                    </button>
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
