import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  Accessibility,
  FileText,
  ListChecks,
  TrendingUp,
  PanelLeft,
  PanelRight,
  Search,
  Download,
  RefreshCw,
  FileUp,
  GitBranch,
  NotebookPen,
  ClipboardCheck,
  ChartColumn,
  ShieldCheck,
  ArrowRight,
  History,
} from "lucide-react";
import { usePanelWidths } from "../app/PanelWidths";
import type { Manifest, Registry } from "../../server/extensions/extensions";
import "./extensionShelf.css";

type Installed = ReturnType<Registry["list"]>["installed"][number];
export type Entry = {
  key: string;
  spec: Manifest;
  installed?: Installed;
  draft: boolean;
  sourceType: string;
  origin: string;
  permission: string;
  owner?: string;
};
export function capability(spec: Manifest) {
  if (spec.tool === "pipeline_leads") return "CRM connector · Reads pipeline counts. No permission to contact leads.";
  if (spec.tool === "analytics_report") return "Analytics connector · Reads four totals for the selected property.";
  return "Checklist · Uses supplied information. It cannot fetch reports.";
}

const artwork: Record<string, [typeof ClipboardCheck, string, string]> = {
  "intake-review": [
    ClipboardCheck,
    "Check the source and flag missing evidence",
    "ochre",
  ],
  "pipeline-summary": [
    ChartColumn,
    "Find leads that need a follow-up",
    "olive",
  ],
  "companyos--traffic": [
    TrendingUp,
    "Compare visits and conversions by channel",
    "olive",
  ],
  "companyos--report": [
    FileText,
    "Turn findings into a decision brief",
    "clay",
  ],
  "companyos--quality": [
    ListChecks,
    "Spot gaps, duplicates and invalid values",
    "ochre",
  ],
  "companyos--accessibility": [
    Accessibility,
    "Identify barriers and plan hands-on tests",
    "clay",
  ],
};
function jump(target: HTMLElement | null) {
  if (!target) return;
  if (target instanceof HTMLDetailsElement) target.open = true;
  const el =
    target.querySelector<HTMLElement>("summary,input") &&
    target.matches("details,label")
      ? target.querySelector<HTMLElement>("summary,input")!
      : target;
  el.focus({ preventScroll: true });
  el.scrollIntoView({ block: "start" });
}
export function ExtensionShelf({
  office,
  readiness,
  renderCard,
  entries,
  picker,
  busy,
  refresh,
  canImport,
}: {
  office: string;
  readiness: (app: Installed) => ReactNode;
  renderCard: (spec: Manifest) => ReactNode;
  entries: Entry[];
  picker: ReactNode;
  busy: boolean;
  refresh: () => void;
  canImport: boolean;
}) {
  const panels = usePanelWidths("extensions:" + office);
  const layoutKey = "extensions-fold-v1:" + office;
  const [folded, fold] = useState(() => {
    try {
      const value = localStorage.getItem(layoutKey);
      if (value && /^[0-3]$/.test(value)) return Number(value);
    } catch {}
    return 0;
  });
  function setFold(value: number) {
    fold(value);
    try {
      localStorage.setItem(layoutKey, String(value));
    } catch {}
  }
  const navHidden = !!(folded & 1);
  const detailHidden = !!(folded & 2);
  const [view, setView] = useState("Discover");
  const [query, search] = useState("");
  const [category, changeCategory] = useState("All types");
  const [source, bySource] = useState("");
  const [sort, order] = useState(false);
  const [selected, select] = useState("");
  const detail = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const views = [
    { label: "Discover", icon: Search, items: entries },
    {
      label: "Installed",
      icon: Download,
      items: entries.filter((e) => !e.draft && e.installed),
    },
    {
      label: "Updates",
      icon: RefreshCw,
      items: entries.filter((e) => e.draft && e.installed),
    },
  ];
  const matching = views.find(x => x.label === view)!.items.filter(e =>
    [e.spec.title, e.spec.id, e.origin, e.sourceType, e.permission, e.spec.skill]
      .join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  const sources = [...new Set([...entries.map(e => e.sourceType), ...(source ? [source] : [])])];
  const byType = (e: Entry, type: string) => type === "All types" ||
    (type === "Checklists") === (e.spec.tool === "local_checklist");
  const filtered = matching.filter(e => !source || source === e.sourceType);
  const results = filtered.filter(e => byType(e, category));
  if (sort) results.sort((a, b) => a.spec.title.localeCompare(b.spec.title));
  const item = results.find((e) => e.key === selected) ?? results[0];
  const [review, showReview] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const inline = !!item && !item.installed && !item.draft;
  const open = inline && review === item.key;
  useLayoutEffect(() => {
    if (review && !open) showReview("");
    if (open) {
      detail.current?.scrollIntoView({ block: "start" });
      document.getElementById(review)?.focus({ preventScroll: true });
    }
  }, [review, open]);
  function closeReview() {
    showReview("");
    trigger.current?.focus();
  }
  const tools = [
    { label: "Preview file", icon: FileUp, target: ".skillfile" },
    ...(canImport
      ? [
          { label: "Repository", icon: GitBranch, target: ".repoPicker" },
          {
            label: "Create skill",
            icon: NotebookPen,
            target: ".skillWorkshop",
          },
        ]
      : []),
    { label: "Tool activity", icon: History, target: "#extensionReads" },
  ];
  return (
    <div className="extensionShelf">
      <div
        className="shelfGrid"
        data-nav-hidden={navHidden}
        data-detail-hidden={detailHidden}
        style={panels.style}
      >
        <div className="shelfNav" id="extensionNav">
          <h1>Extension library</h1>
          {views.map(({ label, icon: Icon, items }) => (
            <button
              key={label}
              aria-pressed={view === label}
              onClick={() => {
                showReview("");
                if (detailHidden) setFold(folded & 1);
                setView(label);
                changeCategory("All types");
                bySource("");
                search("");
                select("");
              }}
            >
              <Icon size={17} />
              {label}
              <span>{items.length}</span>
            </button>
          ))}
          <hr />
          <label className="shelfSource">Source
            <select aria-label="Filter by source" value={source} onChange={event=>{
              showReview("");
              bySource(event.target.value);
            }}>
              <option value="">All sources</option>
              {sources.map(name=><option key={name} value={name}>{name} ({matching.filter(e=>e.sourceType===name && byType(e,category)).length})</option>)}
            </select>
          </label>
          <hr />
          {tools.map(({ label, icon: Icon, target }) => (
            <button
              key={label}
              disabled={busy}
              onClick={() => jump(document.querySelector<HTMLElement>(target))}
            >
              <Icon size={17} />
              {label}
            </button>
          ))}
          <button onClick={refresh} disabled={busy}>
            <RefreshCw size={17} />
            Reload library
          </button>
        </div>
        {!navHidden && panels.first}
        <div className="shelfList" tabIndex={-1} ref={list}>
          <div className="shelfTitle">
            <h2>
              {view === "Discover"
                ? "Discover skills"
                : view === "Installed"
                  ? "Installed extensions"
                  : "Updates to review"}
            </h2>
            <div className="shelfToggles">
              <button
                aria-controls="extensionNav"
                aria-expanded={!navHidden}
                aria-label="Library navigation"
                title={navHidden ? "Show navigation" : "Hide navigation"}
                onClick={() => setFold(folded ^ 1)}
              >
                <PanelLeft size={17} />
              </button>
              <button
                aria-controls="extensionDetail"
                aria-expanded={!detailHidden}
                aria-label="Skill details"
                disabled={busy || open}
                title={
                  open
                    ? "Close the permission review first"
                    : detailHidden
                      ? "Show details"
                      : "Hide details"
                }
                onClick={() => {
                  const alert =
                    detail.current?.querySelector<HTMLElement>("[role=alert]");
                  if (!detailHidden && alert) {
                    alert.tabIndex = -1;
                    jump(alert);
                    return;
                  }
                  setFold(folded ^ 2);
                }}
              >
                <PanelRight size={17} />
              </button>
            </div>
          </div>
          <p>
            {view === "Updates"
              ? "Preview a replacement file to compare versions. Repository updates are checked from each installed item."
              : "Choose a skill to see who can use it and what it reads."}
          </p>
          <div className="shelfSearch">
            <Search size={16} aria-hidden="true" />
            <input
              type="search"
              aria-label="Search extensions"
              placeholder="Search skills"
              value={query}
              onChange={(e) => {
                showReview("");
                search(e.target.value);
              }}
            />
            <select
              aria-label="Sort extensions"
              value={sort ? "Name" : "Default"}
              onChange={(e) => {
                showReview("");
                order(e.target.value === "Name");
              }}
            >
              <option>Default</option>
              <option>Name</option>
            </select>
          </div>
          <div className="shelfTypes">
            {["All types", "Checklists", "Connectors"].map((type) => (
              <button
                key={type}
                aria-pressed={type === category}
                onClick={() => {
                  showReview("");
                  changeCategory(type);
                }}
              >
                {type} <span aria-hidden="true">{filtered.filter(e=>byType(e,type)).length}</span>
              </button>
            ))}
          </div>
          <p role="status">
            {results.length} {results.length === 1 ? "result" : "results"}
          </p>
          {results.map((e) => {
            const art =
              !e.draft && !e.installed ? artwork[e.spec.id] : undefined;
            const Icon =
              art?.[0] ??
              (e.spec.tool === "local_checklist"
                ? ClipboardCheck
                : ChartColumn);
            return (
              <button
                className="shelfItem"
                key={e.key}
                aria-pressed={item === e}
                onClick={() => {
                  if (detailHidden) setFold(folded & 1);
                  select(e.key);
                  if (
                    getComputedStyle(list.current!.parentElement!).display !==
                    "grid"
                  )
                    jump(detail.current);
                }}
              >
                <Icon size={36} data-ink={art?.[2]} />
                <span>
                  <b>{e.spec.title}</b>
                  <small>{art?.[1] ?? e.permission}</small>
                  <small>{e.origin}</small>
                </span>
                <small>v{e.spec.version}</small>
                <em>
                  {e.draft
                    ? "Preview"
                    : !e.installed
                      ? "Available"
                      : e.installed.enabled
                        ? "Installed"
                        : "Inactive"}
                </em>
              </button>
            );
          })}
          {!item &&
            (query || source || category !== "All types" ? (
              <button
                className="btn"
                onClick={() => {
                  search("");
                  changeCategory("All types");
                bySource("");
                }}
              >
                {!source && category === "All types" ? "Clear search" : "Clear filters"}
              </button>
            ) : (
              <button className="btn" onClick={() => setView("Discover")}>
                Browse skills
              </button>
            ))}
        </div>
        {!detailHidden && panels.second}
        <div
          id="extensionDetail"
          className="shelfDetail"
          ref={detail}
          tabIndex={-1}
        >
          {!open && <div className="shelfArt" aria-hidden="true" />}
          {item ? (
            <>
              {open ? (
                <div className="reviewPerson">
                  <strong>Grant access to</strong>
                  {picker}
                </div>
              ) : (
                <>
                  <h2>
                    {item.spec.title} <small>v{item.spec.version}</small>
                  </h2>
                  <p className="shelfOrigin">{item.origin}</p>
                  <p>{item.spec.skill}</p>
                  <dl>
                    <dt>
                      {item.installed ? "Current owner" : "Grant access to"}
                    </dt>
                    <dd>
                      {item.installed
                        ? (item.owner ?? "Former employee")
                        : picker}
                    </dd>
                    <dt>Requested access</dt>
                    <dd>{item.permission}</dd>
                    <dt>How it works</dt>
                    <dd>{capability(item.spec)}</dd>
                    <dt>Scripts</dt>
                    <dd>No package scripts run</dd>
                  </dl>
                  {item.installed && !item.draft ? (
                    readiness(item.installed)
                  ) : (
                    <p className="shelfNote">
                      <ShieldCheck size={19} />
                      Offline test required before installation.
                    </p>
                  )}
                </>
              )}
              <button
                className={open ? "closeReview" : "primary"}
                disabled={busy}
                ref={trigger}
                aria-expanded={inline ? open : undefined}
                onClick={() => {
                  if (!inline) return jump(document.getElementById(item.key));
                  if (open) return closeReview();
                  setFold(folded & 1);
                  showReview(item.key);
                }}
              >
                {open ? "Close review" : "Review permissions"}{" "}
                <ArrowRight size={16} />
              </button>
              {open && (
                <div
                  className="shelfReview"
                  onKeyDown={(event) => {
                    if (event.key === "Escape" && !event.defaultPrevented) {
                      event.stopPropagation();
                      closeReview();
                    }
                  }}
                >
                  {renderCard(item.spec)}
                </div>
              )}
            </>
          ) : (
            <p>
              {query
                ? "No matches. Try a different name."
                : "Nothing here yet."}
            </p>
          )}
          {(!item || item.installed) && (
            <div className="shelfOther">For new imports {picker}</div>
          )}
          <button className="shelfBack" onClick={() => jump(list.current)}>
            Back to results
          </button>
        </div>
      </div>
    </div>
  );
}
