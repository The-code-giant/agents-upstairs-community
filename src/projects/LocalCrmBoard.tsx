import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Columns3,
  Download,
  ExternalLink,
  FileText,
  List,
  Mail,
  Pencil,
  Plus,
  Search,
  Send,
  Sparkles,
  Upload,
  UserRound,
  X,
} from "lucide-react";
import type {
  CompanyToolsView,
  CrmBoardAction,
  CrmCsvBatch,
  CrmCsvPreview,
} from "../../server/extensions/companyTools";
import {
  CRM_CSV_BYTES,
  CRM_CSV_PREVIEW_MS,
  CRM_DEFAULT_NEXT as DEFAULT_NEXT_STEP,
  CRM_STAGES as STAGES,
  CrmCsvError,
  crmCsvBatches,
  crmLeadTextLimit,
  parseCrmCsv,
} from "../../server/extensions/crmCsv";
import type {
  RecurringOperationView,
  RecurringOutreachDraftView,
} from "../../server/operations/recurringOperations";
import { serializeCrmLeadsCsv } from "./localCrmCsv";
import "./localCrmBoard.css";

export type LeadStage = (typeof STAGES)[number];
type Lead = CompanyToolsView["leads"][number];

type LinkedDraft = RecurringOutreachDraftView & {
  operationTitle: string;
};

type Props = {
  view: CompanyToolsView;
  recurringOperations: RecurringOperationView[];
  projects?: Array<{ id: string; goal: string; state: string }>;
  request: {
    (input: CrmCsvBatch): Promise<CrmCsvPreview>;
    (input: CrmBoardAction): Promise<CompanyToolsView>;
  };
  onSynced: (next: CompanyToolsView) => void;
  openAutomations: () => void;
  openWork?: () => void;
  openProject?: (projectId: string) => void;
  gmailReady?: boolean;
  onSendDraft?: (draftId: string) => Promise<void>;
  onDismissDraft?: (draftId: string) => Promise<void>;
  onDraftProposal?: (lead: Lead) => Promise<boolean>;
};

const EXPIRED_PREVIEW = "This preview expired. Choose the CSV file again.";

function CsvImport({
  version,
  request,
  onSynced,
  close,
}: Pick<Props, "request" | "onSynced"> & {
  version: string;
  close: (added?: number) => void;
}) {
  const [preview, setPreview] = useState<CrmCsvPreview & { expires: number }>();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const panel = useRef<HTMLElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const summary = useRef<HTMLDivElement>(null);
  const stale = preview && preview.version !== version;

  const resetPreview = useCallback((message: string, focusPicker = true) => {
    setPreview(undefined);
    setError(message);
    if (focusPicker) window.requestAnimationFrame(() => picker.current?.focus());
  }, []);

  useEffect(() => {
    if (!preview || busy) return;
    const timer = window.setTimeout(() => {
      const focused = panel.current?.contains(document.activeElement);
      resetPreview(EXPIRED_PREVIEW, !!focused);
    }, Math.max(0, preview.expires - Date.now()));
    return () => window.clearTimeout(timer);
  }, [preview, busy, resetPreview]);

  async function checkFile(file: File) {
    setError("");
    setBusy("Checking leads…");
    try {
      if (file.size > CRM_CSV_BYTES)
        throw new CrmCsvError("Choose a CSV file of 500 KB or less.");
      const text = new TextDecoder("utf-8", { fatal: true }).decode(
        await file.arrayBuffer(),
      );
      const rows = parseCrmCsv(text);
      // Start before sending the first batch. The server checks its own
      // deadline, so the two clocks never have to agree.
      const expires = Date.now() + CRM_CSV_PREVIEW_MS;
      let result: CrmCsvPreview | undefined;
      for (const batch of crmCsvBatches(rows)) {
        if (!picker.current) return;
        result = await request({
          op: "previewCsv",
          version,
          id: result?.id,
          total: rows.length,
          rows: batch,
        });
      }
      if (result) setPreview({ ...result, expires });
      window.requestAnimationFrame(() => summary.current?.focus());
    } catch (err) {
      resetPreview(
        err instanceof CrmCsvError
          ? err.message
          : "Could not preview the file. Check UTF-8 encoding and refresh Local CRM.",
      );
    } finally {
      setBusy("");
    }
  }

  function cancel() {
    if (preview && !stale && Date.now() < preview.expires) {
      // The short-lived server preview also expires if this tab goes away.
      void request({
        op: "cancelCsv",
        version: preview.version,
        id: preview.id,
      }).catch(() => {});
    }
    close();
  }

  async function confirm() {
    if (!preview || !preview.add || stale || busy) return;
    if (Date.now() >= preview.expires) return resetPreview(EXPIRED_PREVIEW);
    setBusy("Importing leads…");
    try {
      const next = await request({
        op: "importCsv",
        version,
        id: preview.id,
        confirm: true,
      });
      if (!picker.current) return;
      onSynced(next);
      close(preview.add);
    } catch {
      resetPreview(
        Date.now() >= preview.expires
          ? EXPIRED_PREVIEW
          : "Could not confirm this preview. Refresh Local CRM and check the file again.",
      );
    } finally {
      setBusy("");
    }
  }

  return (
    <section
      ref={panel}
      className="crmLeadForm"
      aria-label="Import leads from CSV"
    >
      <div className="crmLeadFormHead">
        <div>
          <h3>Import leads from CSV</h3>
          <p>
            Choose a UTF-8 CSV with a domain column. Optional columns include
            company, stage, serviceFit, next (or nextStep) and source. The
            contact column is ignored.
          </p>
          <p>Up to 500 rows and 500 KB. Existing leads stay unchanged.</p>
        </div>
      </div>
      <input
        ref={picker}
        autoFocus
        type="file"
        className="crmCsvPicker"
        aria-label="Choose CSV file"
        accept=".csv,text/csv"
        hidden={!!preview}
        disabled={!!busy || !!preview}
        onChange={(e) => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = "";
          if (file) void checkFile(file);
        }}
      />
      <div ref={summary} className="crmCsvSummary" role="status" tabIndex={-1}>
        {busy || (preview && (
          <>
            <strong>
              {preview.add} new {preview.add === 1 ? "lead" : "leads"} to add
            </strong>
            <span>
              Skipped rows · {preview.duplicates} duplicate · {preview.invalid}{" "}
              invalid · {preview.suppressed} suppressed
            </span>
            {preview.overflow > 0 && (
              <span>{preview.overflow} more skipped at the 500-lead limit.</span>
            )}
            {preview.add > 0 && (
              <span>
                Preview expires at {new Date(preview.expires).toLocaleTimeString()}.
              </span>
            )}
          </>
        ))}
      </div>
      {(error || stale) && (
        <p className="crmAlert" role="alert">
          {error || "Local CRM changed. Cancel and preview the file again."}
        </p>
      )}
      <div className="crmFormActions">
        {preview && (
          <button
            type="button"
            className="caPrimaryBtn"
            disabled={Boolean(busy || stale || !preview.add)}
            onClick={confirm}
          >
            Confirm import
          </button>
        )}
        <button
          type="button"
          className="caSecondaryBtn"
          disabled={!!busy}
          onClick={cancel}
        >
          Cancel
        </button>
      </div>
    </section>
  );
}

function normalizeDomain(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/[/?#].*$/, "")
    .replace(/:\d+$/, "")
    .replace(/^www\./, "")
    .replace(/\.+$/, "");
}

function snippet(text: string, max = 160): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  return clean.slice(0, max - 1).trimEnd() + "…";
}

type LeadSave = Extract<CrmBoardAction, { op: "save" }>;

function buildSavePayload(
  version: string,
  lead: {
    domain: string;
    stage: LeadStage;
    next: string;
    company?: string;
    serviceFit?: string;
    source?: string;
    owner?: string;
    proposalProjectId?: string;
  },
): LeadSave {
  const payload: LeadSave = {
    op: "save",
    version,
    domain: lead.domain,
    stage: lead.stage,
    next: lead.next,
  };
  const company = lead.company?.trim();
  const serviceFit = lead.serviceFit?.trim();
  const source = lead.source?.trim();
  const owner = lead.owner?.trim();
  const proposalProjectId = lead.proposalProjectId?.trim();
  if (company) payload.company = company;
  if (serviceFit) payload.serviceFit = serviceFit;
  if (source) payload.source = source;
  if (owner) payload.owner = owner;
  if (proposalProjectId) payload.proposalProjectId = proposalProjectId;
  return payload;
}

function DraftLinkBlock({
  drafts,
  expanded,
  onToggle,
  openAutomations,
  gmailReady,
  busyDraftId,
  onSendDraft,
  onDismissDraft,
}: {
  drafts: LinkedDraft[];
  expanded: boolean;
  onToggle: () => void;
  openAutomations: () => void;
  gmailReady?: boolean;
  busyDraftId: string | null;
  onSendDraft?: (draftId: string) => void;
  onDismissDraft?: (draftId: string) => void;
}) {
  if (!drafts.length) return null;

  const readyCount = drafts.filter((d) => d.status === "draft").length;
  const allSent = readyCount === 0;
  const pillLabel = allSent
    ? drafts.length === 1
      ? "Sent via Gmail"
      : `${drafts.length} sent via Gmail`
    : readyCount === 1
      ? "Draft ready for approval"
      : `${readyCount} drafts ready for approval`;

  return (
    <div className="crmDraftWrap">
      <button
        type="button"
        className="crmDraftPill"
        data-tone={allSent ? "sent" : "ready"}
        aria-expanded={expanded}
        onClick={onToggle}
      >
        {allSent ? (
          <CheckCircle2 size={12} aria-hidden />
        ) : (
          <Mail size={12} aria-hidden />
        )}
        <span>{pillLabel}</span>
        {expanded ? (
          <ChevronUp size={12} aria-hidden />
        ) : (
          <ChevronDown size={12} aria-hidden />
        )}
      </button>

      {expanded && (
        <div className="crmDraftDrawer">
          {drafts.map((draft) => {
            const isDraftBusy = busyDraftId === draft.id;
            return (
              <div key={draft.id} className="crmDraftItem">
                <div className="crmDraftMeta">
                  <span
                    className="crmDraftStatus"
                    data-tone={draft.status === "sent" ? "sent" : "ready"}
                  >
                    {draft.status === "sent"
                      ? "Sent via Gmail"
                      : "Draft ready for approval"}
                  </span>
                  {draft.operationTitle && (
                    <span className="crmDraftOp">{draft.operationTitle}</span>
                  )}
                </div>
                <dl className="crmDraftFields">
                  <div>
                    <dt>To</dt>
                    <dd>{draft.to}</dd>
                  </div>
                  <div>
                    <dt>Subject</dt>
                    <dd>{draft.subject}</dd>
                  </div>
                </dl>
                {draft.body && (
                  <p className="crmDraftSnippet">{snippet(draft.body)}</p>
                )}
                {draft.status === "draft" && (onSendDraft || onDismissDraft) && (
                  <div className="crmDraftActions">
                    {gmailReady && onSendDraft && (
                      <button
                        type="button"
                        className="crmSendDraftBtn"
                        disabled={isDraftBusy}
                        onClick={() => onSendDraft(draft.id)}
                      >
                        <Send size={12} aria-hidden />
                        <span>
                          {isDraftBusy ? "Sending…" : "Approve & send"}
                        </span>
                      </button>
                    )}
                    {onDismissDraft && (
                      <button
                        type="button"
                        className="crmDismissDraftBtn"
                        disabled={isDraftBusy}
                        onClick={() => onDismissDraft(draft.id)}
                      >
                        Dismiss
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
          <button
            type="button"
            className="crmAutomationsBtn"
            onClick={openAutomations}
          >
            Open in Automations <ArrowUpRight size={13} aria-hidden />
          </button>
        </div>
      )}
    </div>
  );
}

export function LocalCrmBoard({
  view,
  recurringOperations,
  projects = [],
  request,
  onSynced,
  openAutomations,
  openWork,
  openProject,
  gmailReady,
  onSendDraft,
  onDismissDraft,
  onDraftProposal,
}: Props) {
  const [search, setSearch] = useState("");
  const [importOpen, setImportOpen] = useState(false);
  const [importResult, setImportResult] = useState("");
  const importButton = useRef<HTMLButtonElement>(null);
  const wasImportOpen = useRef(false);

  // The button is disabled until React commits the closed panel.
  useEffect(() => {
    if (wasImportOpen.current && !importOpen) importButton.current?.focus();
    wasImportOpen.current = importOpen;
  }, [importOpen]);

  const [stageFilter, setStageFilter] = useState<"" | LeadStage>("");
  const [layout, setLayout] = useState<"pipeline" | "list">("pipeline");

  // Inline Add / Edit form state
  const [formOpen, setFormOpen] = useState(false);
  const [editingLead, setEditingLead] = useState<Lead | null>(null);
  const [formCompany, setFormCompany] = useState("");
  const [formDomain, setFormDomain] = useState("");
  const [formStage, setFormStage] = useState<LeadStage>("Research");
  const [formServiceFit, setFormServiceFit] = useState("");
  const [formSource, setFormSource] = useState("");
  const [formNext, setFormNext] = useState("");
  const [formSubmitting, setFormSubmitting] = useState(false);
  const [formError, setFormError] = useState("");
  // A native maxLength based on the old text truncates a pasted CSV guard
  // before React can see it. Validate the whole replacement instead.
  const tooLong = [
    ["Company name", formCompany],
    ["Service fit", formServiceFit],
    ["Source", formSource],
    ["Next step", formNext],
  ].find(([, value]) => value.length > crmLeadTextLimit(value));
  const leadError = tooLong
    ? `${tooLong[0]} must be ${crmLeadTextLimit(tooLong[1])} characters or fewer.`
    : formError;

  // Per-lead inline stage save state, draft dispatch & proposal kickoff state
  const [savingDomain, setSavingDomain] = useState<string | null>(null);
  const [busyDraftId, setBusyDraftId] = useState<string | null>(null);
  const [proposalBusyDomain, setProposalBusyDomain] = useState<string | null>(
    null,
  );
  const [proposalStartedDomains, setProposalStartedDomains] = useState<
    Record<string, boolean>
  >({});
  const [boardError, setBoardError] = useState("");
  const [expandedDraftDomains, setExpandedDraftDomains] = useState<
    Record<string, boolean>
  >({});

  const formRef = useRef<HTMLFormElement | null>(null);

  const allActiveDrafts = useMemo<LinkedDraft[]>(() => {
    const out: LinkedDraft[] = [];
    for (const op of recurringOperations) {
      for (const draft of op.drafts ?? []) {
        if (draft.status !== "dismissed") {
          out.push({ ...draft, operationTitle: op.title });
        }
      }
    }
    out.sort((a, b) => b.createdAt - a.createdAt);
    return out;
  }, [recurringOperations]);

  const proposalByDomain = useMemo(() => {
    const map = new Map<string, { id: string; state: string }>();
    for (const p of projects) {
      if (p.state === "Canceled") continue;
      if (
        !/^(?:Proposal for|Draft a tailored client proposal)\b/i.test(p.goal)
      )
        continue;
      const m = p.goal.match(/\(([a-z0-9.-]+\.[a-z]{2,63})\)/i);
      if (!m?.[1]) continue;
      const key = normalizeDomain(m[1]);
      if (!key) continue;
      const existing = map.get(key);
      if (!existing || (existing.state !== "Ready" && p.state === "Ready")) {
        map.set(key, { id: p.id, state: p.state });
      }
    }
    return map;
  }, [projects]);

  const draftsByDomain = useMemo(() => {
    const map = new Map<string, LinkedDraft[]>();
    for (const draft of allActiveDrafts) {
      const key = normalizeDomain(draft.domain);
      if (!key) continue;
      const list = map.get(key) ?? [];
      list.push(draft);
      map.set(key, list);
    }
    return map;
  }, [allActiveDrafts]);

  const kpis = useMemo(() => {
    let qualified = 0;
    let contacted = 0;
    let proposalReady = 0;
    for (const lead of view.leads) {
      if (lead.stage === "Qualified") qualified++;
      else if (lead.stage === "Contacted") contacted++;
      else if (lead.stage === "Proposal ready") proposalReady++;
    }
    let draftsReady = 0;
    let draftsSent = 0;
    for (const draft of allActiveDrafts) {
      if (draft.status === "sent") draftsSent++;
      else draftsReady++;
    }
    return {
      total: view.leads.length,
      qualified,
      contacted,
      proposalReady,
      draftsTotal: allActiveDrafts.length,
      draftsReady,
      draftsSent,
    };
  }, [view.leads, allActiveDrafts]);

  const filteredLeads = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return view.leads.filter((lead) => {
      if (stageFilter && lead.stage !== stageFilter) return false;
      if (!needle) return true;
      const haystack = [
        lead.company ?? "",
        lead.domain,
        lead.serviceFit ?? "",
        lead.source ?? "",
        lead.owner ?? "",
        lead.next,
        lead.stage,
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(needle);
    });
  }, [view.leads, search, stageFilter]);

  const visibleStages = useMemo(
    () => (stageFilter ? [stageFilter] : STAGES),
    [stageFilter],
  );

  const leadsByStage = useMemo(() => {
    const grouped: Record<LeadStage, Lead[]> = {
      Research: [],
      Qualified: [],
      Contacted: [],
      "Proposal ready": [],
      "On hold": [],
      Closed: [],
    };
    for (const lead of filteredLeads) {
      grouped[lead.stage].push(lead);
    }
    return grouped;
  }, [filteredLeads]);

  const hasFilters = Boolean(search.trim() || stageFilter);

  function handleExportCsv() {
    setBoardError("");
    try {
      const file = new Blob([serializeCrmLeadsCsv(filteredLeads)], {
        type: "text/csv;charset=utf-8",
      });
      const link = document.createElement("a");
      link.download = "local-crm-leads.csv";
      const url = URL.createObjectURL(file);
      // Give the browser time to start reading the file, even on slower devices.
      window.setTimeout(() => URL.revokeObjectURL(url), 5000);
      link.href = url;
      link.click();
    } catch {
      setBoardError("Could not start the CSV download.");
    }
  }

  function openAddForm() {
    if (formOpen && !editingLead) {
      setFormOpen(false);
      setFormError("");
      return;
    }
    setEditingLead(null);
    setFormCompany("");
    setFormDomain("");
    setFormStage(stageFilter || "Research");
    setFormServiceFit("");
    setFormSource("");
    setFormNext("");
    setFormError("");
    setFormOpen(true);
  }

  function openEditForm(lead: Lead) {
    setEditingLead(lead);
    setFormCompany(lead.company ?? "");
    setFormDomain(lead.domain);
    setFormStage(lead.stage);
    setFormServiceFit(lead.serviceFit ?? "");
    setFormSource(lead.source ?? "");
    setFormNext(lead.next);
    setFormError("");
    setFormOpen(true);
    window.requestAnimationFrame(() => {
      formRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
  }

  function closeForm() {
    setFormOpen(false);
    setEditingLead(null);
    setFormError("");
  }

  async function handleFormSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (tooLong) return;
    const targetDomain = editingLead
      ? editingLead.domain
      : normalizeDomain(formDomain);
    if (!targetDomain) {
      setFormError("Enter a valid company domain (for example, acmecorp.example).");
      return;
    }

    setFormSubmitting(true);
    setFormError("");
    setBoardError("");
    try {
      const payload = buildSavePayload(view.version, {
        domain: targetDomain,
        stage: formStage,
        next: formNext.trim() || DEFAULT_NEXT_STEP,
        company: formCompany,
        serviceFit: formServiceFit,
        source: formSource,
        owner: editingLead?.owner,
        proposalProjectId: editingLead?.proposalProjectId,
      });
      const nextView = await request(payload);
      onSynced(nextView);
      closeForm();
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : "Could not save this lead.",
      );
    } finally {
      setFormSubmitting(false);
    }
  }

  async function handleStageMove(lead: Lead, nextStage: LeadStage) {
    if (lead.stage === nextStage) return;
    setSavingDomain(lead.domain);
    setBoardError("");
    try {
      const payload = buildSavePayload(view.version, {
        domain: lead.domain,
        stage: nextStage,
        next: lead.next,
        company: lead.company,
        serviceFit: lead.serviceFit,
        source: lead.source,
        owner: lead.owner,
        proposalProjectId: lead.proposalProjectId,
      });
      const nextView = await request(payload);
      onSynced(nextView);
    } catch (err) {
      setBoardError(
        err instanceof Error
          ? err.message
          : `Could not move ${lead.company || lead.domain} to ${nextStage}.`,
      );
    } finally {
      setSavingDomain(null);
    }
  }

  function toggleDraftDrawer(domainKey: string) {
    setExpandedDraftDomains((prev) => ({
      ...prev,
      [domainKey]: !prev[domainKey],
    }));
  }

  async function handleSendDraftClick(draftId: string) {
    if (!onSendDraft) return;
    setBusyDraftId(draftId);
    setBoardError("");
    try {
      await onSendDraft(draftId);
    } catch (err) {
      setBoardError(
        err instanceof Error ? err.message : "Could not send outreach draft.",
      );
    } finally {
      setBusyDraftId(null);
    }
  }

  async function handleDismissDraftClick(draftId: string) {
    if (!onDismissDraft) return;
    setBusyDraftId(draftId);
    setBoardError("");
    try {
      await onDismissDraft(draftId);
    } catch (err) {
      setBoardError(
        err instanceof Error ? err.message : "Could not dismiss outreach draft.",
      );
    } finally {
      setBusyDraftId(null);
    }
  }

  async function handleDraftProposalClick(lead: Lead) {
    if (!onDraftProposal) return;
    setProposalBusyDomain(lead.domain);
    setBoardError("");
    try {
      const ok = await onDraftProposal(lead);
      if (ok) {
        setProposalStartedDomains((prev) => ({
          ...prev,
          [lead.domain]: true,
        }));
      }
    } catch (err) {
      setBoardError(
        err instanceof Error
          ? err.message
          : `Could not start a proposal brief for ${lead.company || lead.domain}.`,
      );
    } finally {
      setProposalBusyDomain(null);
    }
  }

  const creatorName = view.createdBy
    ? (view.managers.find((m) => m.id === view.createdBy)?.name ??
      view.createdBy)
    : null;

  return (
    <div className="crmBoardRoot">
      {/* KPI Summary Strip */}
      <div className="crmKpiGrid" aria-label="Local CRM metrics">
        <div className="crmKpiCard" data-kpi="total">
          <span className="crmKpiLabel">Total leads</span>
          <strong className="crmKpiValue">{kpis.total}</strong>
          <span className="crmKpiSub">
            {creatorName ? `Managed with ${creatorName}` : "Across 6 stages"}
          </span>
        </div>

        <div className="crmKpiCard" data-kpi="qualified" data-tone="ok">
          <span className="crmKpiLabel">Qualified</span>
          <strong className="crmKpiValue">{kpis.qualified}</strong>
          <span className="crmKpiSub">
            {kpis.contacted > 0
              ? `${kpis.contacted} contacted`
              : "Verified service fit"}
          </span>
        </div>

        <div className="crmKpiCard" data-kpi="proposal" data-tone="accent">
          <span className="crmKpiLabel">Proposal ready</span>
          <strong className="crmKpiValue">{kpis.proposalReady}</strong>
          <span className="crmKpiSub">Active next steps</span>
        </div>

        <div className="crmKpiCard" data-kpi="drafts">
          <span className="crmKpiLabel">Outreach drafts</span>
          <strong className="crmKpiValue">{kpis.draftsTotal}</strong>
          <span className="crmKpiSub">
            {kpis.draftsTotal === 0
              ? "None staged yet"
              : `${kpis.draftsReady} ready · ${kpis.draftsSent} sent`}
          </span>
        </div>
      </div>

      {/* Toolbar */}
      <div className="crmToolbar">
        <label className="crmSearchWrap">
          <Search className="crmSearchIcon" size={15} aria-hidden />
          <input
            type="search"
            className="crmSearchInput"
            aria-label="Search leads"
            placeholder="Search leads by company, domain, fit, or source…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {search && (
            <button
              type="button"
              className="crmSearchClear"
              aria-label="Clear search"
              onClick={() => setSearch("")}
            >
              <X size={13} aria-hidden />
            </button>
          )}
        </label>

        <div className="crmToolbarRight">
          <div className="crmSelectWrap">
            <select
              aria-label="Filter by stage"
              value={stageFilter}
              onChange={(e) => setStageFilter(e.target.value as "" | LeadStage)}
            >
              <option value="">All stages</option>
              {STAGES.map((stage) => (
                <option key={stage} value={stage}>
                  {stage}
                </option>
              ))}
            </select>
            <ChevronDown className="crmSelectChevron" size={14} aria-hidden />
          </div>

          <div
            className="crmViewSwitch"
            role="group"
            aria-label="CRM view mode"
          >
            <button
              type="button"
              className="crmViewBtn"
              aria-pressed={layout === "pipeline"}
              onClick={() => setLayout("pipeline")}
            >
              <Columns3 size={14} aria-hidden />
              <span>Pipeline</span>
            </button>
            <button
              type="button"
              className="crmViewBtn"
              aria-pressed={layout === "list"}
              onClick={() => setLayout("list")}
            >
              <List size={14} aria-hidden />
              <span>List</span>
            </button>
          </div>

          <button
            type="button"
            className="caSecondaryBtn crmExportBtn"
            disabled={filteredLeads.length === 0}
            onClick={handleExportCsv}
          >
            <Download size={15} aria-hidden />
            <span>Export CSV</span>
          </button>

          <button
            ref={importButton}
            type="button"
            className="caSecondaryBtn crmExportBtn"
            aria-expanded={importOpen}
            disabled={importOpen}
            onClick={() => {
              setImportResult("");
              setImportOpen(true);
            }}
          >
            <Upload size={15} aria-hidden />
            <span>Import CSV</span>
          </button>

          <button
            type="button"
            className="caPrimaryBtn crmAddBtn"
            aria-expanded={formOpen && !editingLead}
            onClick={openAddForm}
          >
            <Plus size={15} aria-hidden />
            <span>Add lead</span>
          </button>
        </div>
      </div>

      {importOpen && (
        <CsvImport
          version={view.version}
          request={request}
          onSynced={onSynced}
          close={(added) => {
            setImportOpen(false);
            if (added)
              setImportResult(
                `Imported ${added} ${added === 1 ? "lead" : "leads"}.`,
              );
          }}
        />
      )}
      {importResult && (
        <div className="crmFilterBar" role="status">
          {importResult}
        </div>
      )}

      {hasFilters && (
        <div className="crmFilterBar" role="status">
          <span>
            Showing {filteredLeads.length} of {view.leads.length}{" "}
            {view.leads.length === 1 ? "lead" : "leads"}
          </span>
          <button
            type="button"
            className="crmLinkBtn"
            onClick={() => {
              setSearch("");
              setStageFilter("");
            }}
          >
            Clear filters
          </button>
        </div>
      )}

      {boardError && (
        <div className="crmAlert" role="alert">
          <span>{boardError}</span>
          <button
            type="button"
            className="crmAlertClose"
            aria-label="Dismiss error"
            onClick={() => setBoardError("")}
          >
            <X size={14} aria-hidden />
          </button>
        </div>
      )}

      {/* Inline Add / Edit Lead Form */}
      {formOpen && (
        <form
          ref={formRef}
          className="crmLeadForm"
          onSubmit={(e) => void handleFormSubmit(e)}
          aria-label={editingLead ? "Edit lead" : "Add lead"}
        >
          <div className="crmLeadFormHead">
            <div>
              <h3>
                {editingLead
                  ? `Edit lead · ${editingLead.company || editingLead.domain}`
                  : "Add a lead to Local CRM"}
              </h3>
              <p>
                {editingLead
                  ? "Update stage, fit notes, source, or next step for this company."
                  : "Record a prospect domain so both you and your granted manager share the same pipeline."}
              </p>
            </div>
            <button
              type="button"
              className="caIconBtn"
              aria-label="Close lead form"
              onClick={closeForm}
            >
              <X size={16} aria-hidden />
            </button>
          </div>

          <div className="crmFormGrid">
            <label className="crmField">
              <span>Company name</span>
              <input
                type="text"
                maxLength={editingLead ? undefined : 120}
                placeholder="e.g. Acme Corp"
                value={formCompany}
                onChange={(e) => setFormCompany(e.target.value)}
                disabled={formSubmitting}
              />
            </label>

            <label className="crmField">
              <span>Company domain</span>
              <input
                type="text"
                required
                readOnly={Boolean(editingLead)}
                disabled={Boolean(editingLead) || formSubmitting}
                placeholder="e.g. acmecorp.example"
                value={formDomain}
                onChange={(e) => setFormDomain(e.target.value)}
              />
            </label>

            <label className="crmField">
              <span>Stage</span>
              <div className="crmSelectWrap crmSelectFull">
                <select
                  value={formStage}
                  onChange={(e) => setFormStage(e.target.value as LeadStage)}
                  disabled={formSubmitting}
                >
                  {STAGES.map((stage) => (
                    <option key={stage} value={stage}>
                      {stage}
                    </option>
                  ))}
                </select>
                <ChevronDown
                  className="crmSelectChevron"
                  size={14}
                  aria-hidden
                />
              </div>
            </label>

            <label className="crmField">
              <span>Service fit</span>
              <input
                type="text"
                placeholder="e.g. Custom web app & SEO modernization"
                value={formServiceFit}
                onChange={(e) => setFormServiceFit(e.target.value)}
                disabled={formSubmitting}
              />
            </label>

            <label className="crmField">
              <span>Source</span>
              <input
                type="text"
                placeholder="e.g. Founder referral or Recurring research"
                value={formSource}
                onChange={(e) => setFormSource(e.target.value)}
                disabled={formSubmitting}
              />
            </label>

            <label className="crmField">
              <span>Next step</span>
              <input
                type="text"
                placeholder={DEFAULT_NEXT_STEP}
                value={formNext}
                onChange={(e) => setFormNext(e.target.value)}
                disabled={formSubmitting}
              />
            </label>
          </div>

          {leadError && (
            <p className="crmAlert" role="alert">
              {leadError}
            </p>
          )}

          <div className="crmFormActions">
            <button
              type="submit"
              className="caPrimaryBtn"
              disabled={
                formSubmitting || Boolean(tooLong) || (!editingLead && !formDomain.trim())
              }
            >
              {formSubmitting
                ? "Saving…"
                : editingLead
                  ? "Update lead"
                  : "Save lead"}
            </button>
            <button
              type="button"
              className="caSecondaryBtn"
              disabled={formSubmitting}
              onClick={closeForm}
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {/* Empty Workspace / Empty Filter States */}
      {view.leads.length === 0 ? (
        <div className="crmEmptyBoard">
          <Sparkles size={20} aria-hidden />
          <div>
            <strong>Your Local CRM is ready for its first lead</strong>
            <p>
              Add a prospect manually or let a recurring research automation
              stage qualified domains here automatically.
            </p>
          </div>
          {!formOpen && (
            <button
              type="button"
              className="caPrimaryBtn"
              onClick={openAddForm}
            >
              <Plus size={14} aria-hidden /> Add lead
            </button>
          )}
        </div>
      ) : filteredLeads.length === 0 ? (
        <div className="crmEmptyBoard">
          <Search size={19} aria-hidden />
          <div>
            <strong>No leads match your current filters</strong>
            <p>
              Try a different company name, domain, or clear the active stage
              filter.
            </p>
          </div>
          <button
            type="button"
            className="caSecondaryBtn"
            onClick={() => {
              setSearch("");
              setStageFilter("");
            }}
          >
            Clear filters
          </button>
        </div>
      ) : layout === "pipeline" ? (
        <div
          className="crmPipelineGrid"
          data-single={visibleStages.length === 1 ? "true" : "false"}
        >
          {visibleStages.map((stage) => {
            const leads = leadsByStage[stage];
            return (
              <section
                key={stage}
                className="crmStageCol"
                data-stage={stage}
                aria-label={`${stage} stage`}
              >
                <header className="crmStageHeader">
                  <span className="crmStageDot" aria-hidden="true" />
                  <h3>{stage}</h3>
                  <span className="crmColCount">{leads.length}</span>
                </header>

                {leads.length === 0 ? (
                  <div className="crmColEmpty">No leads in this stage</div>
                ) : (
                  <div className="crmCardList">
                    {leads.map((lead) => {
                      const domainKey = normalizeDomain(lead.domain);
                      const linkedDrafts = draftsByDomain.get(domainKey) ?? [];
                      const matchedProposal = proposalByDomain.get(domainKey);
                      const proposalId =
                        lead.proposalProjectId ?? matchedProposal?.id;
                      const proposalReady =
                        Boolean(lead.proposalProjectId) ||
                        matchedProposal?.state === "Ready";
                      const isSaving = savingDomain === lead.domain;
                      const label = lead.company || lead.domain;

                      return (
                        <article
                          key={lead.domain}
                          className="crmLeadCard"
                          data-domain={lead.domain}
                        >
                          <div className="crmCardHead">
                            <h4 className="crmCardCompany">{label}</h4>
                            <a
                              className="crmDomainLink"
                              href={`https://${lead.domain}`}
                              target="_blank"
                              rel="noreferrer noopener"
                            >
                              <span>{lead.domain}</span>
                              <ExternalLink size={11} aria-hidden />
                            </a>
                          </div>

                          {lead.serviceFit && (
                            <p className="crmCardFit">{lead.serviceFit}</p>
                          )}

                          <p className="crmCardNext">
                            <span className="crmNextTag">Next</span>
                            <span>{lead.next}</span>
                          </p>

                          {(lead.source || lead.owner) && (
                            <div className="crmMetaChips">
                              {lead.source && (
                                <span className="crmMetaChip">
                                  {lead.source}
                                </span>
                              )}
                              {lead.owner && (
                                <span className="crmMetaChip">
                                  <UserRound size={11} aria-hidden />
                                  {lead.owner}
                                </span>
                              )}
                            </div>
                          )}

                          <DraftLinkBlock
                            drafts={linkedDrafts}
                            expanded={Boolean(expandedDraftDomains[domainKey])}
                            onToggle={() => toggleDraftDrawer(domainKey)}
                            openAutomations={openAutomations}
                            gmailReady={gmailReady}
                            busyDraftId={busyDraftId}
                            onSendDraft={
                              onSendDraft
                                ? (id) => void handleSendDraftClick(id)
                                : undefined
                            }
                            onDismissDraft={
                              onDismissDraft
                                ? (id) => void handleDismissDraftClick(id)
                                : undefined
                            }
                          />

                          {proposalId && proposalReady && openProject ? (
                            <div className="crmProposalRow">
                              <button
                                type="button"
                                className="crmViewProposalBtn"
                                onClick={() => openProject(proposalId)}
                              >
                                <FileText size={12} aria-hidden />
                                <span>View proposal</span>
                                <ArrowUpRight size={12} aria-hidden />
                              </button>
                            </div>
                          ) : proposalId && openProject ? (
                            <div className="crmProposalRow">
                              <button
                                type="button"
                                className="crmProposalStartedBtn"
                                onClick={() => openProject(proposalId)}
                              >
                                <CheckCircle2 size={12} aria-hidden />
                                <span>Proposal in progress · Open</span>
                                <ArrowUpRight size={12} aria-hidden />
                              </button>
                            </div>
                          ) : (
                            onDraftProposal &&
                            (lead.stage === "Qualified" ||
                              lead.stage === "Contacted") && (
                              <div className="crmProposalRow">
                                {proposalStartedDomains[lead.domain] ? (
                                  <button
                                    type="button"
                                    className="crmProposalStartedBtn"
                                    onClick={() => openWork?.()}
                                  >
                                    <CheckCircle2 size={12} aria-hidden />
                                    <span>Proposal started · Open in Work</span>
                                    <ArrowUpRight size={12} aria-hidden />
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    className="crmProposalBtn"
                                    disabled={
                                      proposalBusyDomain === lead.domain
                                    }
                                    onClick={() =>
                                      void handleDraftProposalClick(lead)
                                    }
                                  >
                                    <FileText size={12} aria-hidden />
                                    <span>
                                      {proposalBusyDomain === lead.domain
                                        ? "Starting brief…"
                                        : "Draft proposal"}
                                    </span>
                                  </button>
                                )}
                              </div>
                            )
                          )}

                          <div className="crmCardFooter">
                            <div className="crmSelectWrap crmCardStageWrap">
                              <select
                                aria-label={`Stage for ${label}`}
                                value={lead.stage}
                                disabled={isSaving}
                                onChange={(e) =>
                                  void handleStageMove(
                                    lead,
                                    e.target.value as LeadStage,
                                  )
                                }
                              >
                                {STAGES.map((optionStage) => (
                                  <option key={optionStage} value={optionStage}>
                                    {optionStage}
                                  </option>
                                ))}
                              </select>
                              <ChevronDown
                                className="crmSelectChevron"
                                size={13}
                                aria-hidden
                              />
                            </div>

                            <button
                              type="button"
                              className="crmEditBtn"
                              aria-label={`Edit ${label}`}
                              onClick={() => openEditForm(lead)}
                            >
                              <Pencil size={12} aria-hidden />
                              <span>Edit</span>
                            </button>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      ) : (
        <div className="crmListView" role="list" aria-label="CRM leads list">
          {filteredLeads.map((lead) => {
            const domainKey = normalizeDomain(lead.domain);
            const linkedDrafts = draftsByDomain.get(domainKey) ?? [];
            const matchedProposal = proposalByDomain.get(domainKey);
            const proposalId = lead.proposalProjectId ?? matchedProposal?.id;
            const proposalReady =
              Boolean(lead.proposalProjectId) ||
              matchedProposal?.state === "Ready";
            const isSaving = savingDomain === lead.domain;
            const label = lead.company || lead.domain;

            return (
              <article
                key={lead.domain}
                role="listitem"
                className="crmListRow"
                data-stage={lead.stage}
                data-domain={lead.domain}
              >
                <div className="crmListMain">
                  <div className="crmListTitleRow">
                    <h4 className="crmCardCompany">{label}</h4>
                    <a
                      className="crmDomainLink"
                      href={`https://${lead.domain}`}
                      target="_blank"
                      rel="noreferrer noopener"
                    >
                      <span>{lead.domain}</span>
                      <ExternalLink size={11} aria-hidden />
                    </a>
                  </div>

                  {lead.serviceFit && (
                    <p className="crmCardFit">{lead.serviceFit}</p>
                  )}

                  <p className="crmCardNext">
                    <span className="crmNextTag">Next</span>
                    <span>{lead.next}</span>
                  </p>

                  {(lead.source || lead.owner) && (
                    <div className="crmMetaChips">
                      {lead.source && (
                        <span className="crmMetaChip">{lead.source}</span>
                      )}
                      {lead.owner && (
                        <span className="crmMetaChip">
                          <UserRound size={11} aria-hidden />
                          {lead.owner}
                        </span>
                      )}
                    </div>
                  )}

                  <DraftLinkBlock
                    drafts={linkedDrafts}
                    expanded={Boolean(expandedDraftDomains[domainKey])}
                    onToggle={() => toggleDraftDrawer(domainKey)}
                    openAutomations={openAutomations}
                    gmailReady={gmailReady}
                    busyDraftId={busyDraftId}
                    onSendDraft={
                      onSendDraft
                        ? (id) => void handleSendDraftClick(id)
                        : undefined
                    }
                    onDismissDraft={
                      onDismissDraft
                        ? (id) => void handleDismissDraftClick(id)
                        : undefined
                    }
                  />
                </div>

                <div className="crmListControls">
                  {proposalId && proposalReady && openProject ? (
                    <button
                      type="button"
                      className="crmViewProposalBtn"
                      onClick={() => openProject(proposalId)}
                    >
                      <FileText size={12} aria-hidden />
                      <span>View proposal</span>
                      <ArrowUpRight size={12} aria-hidden />
                    </button>
                  ) : proposalId && openProject ? (
                    <button
                      type="button"
                      className="crmProposalStartedBtn"
                      onClick={() => openProject(proposalId)}
                    >
                      <CheckCircle2 size={12} aria-hidden />
                      <span>Open brief</span>
                      <ArrowUpRight size={12} aria-hidden />
                    </button>
                  ) : (
                    onDraftProposal &&
                    (lead.stage === "Qualified" ||
                      lead.stage === "Contacted") &&
                    (proposalStartedDomains[lead.domain] ? (
                      <button
                        type="button"
                        className="crmProposalStartedBtn"
                        onClick={() => openWork?.()}
                      >
                        <CheckCircle2 size={12} aria-hidden />
                        <span>Open in Work</span>
                        <ArrowUpRight size={12} aria-hidden />
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="crmProposalBtn"
                        disabled={proposalBusyDomain === lead.domain}
                        onClick={() => void handleDraftProposalClick(lead)}
                      >
                        <FileText size={12} aria-hidden />
                        <span>
                          {proposalBusyDomain === lead.domain
                            ? "Starting…"
                            : "Draft proposal"}
                        </span>
                      </button>
                    ))
                  )}
                  <div className="crmSelectWrap crmCardStageWrap">
                    <select
                      aria-label={`Stage for ${label}`}
                      value={lead.stage}
                      disabled={isSaving}
                      onChange={(e) =>
                        void handleStageMove(lead, e.target.value as LeadStage)
                      }
                    >
                      {STAGES.map((optionStage) => (
                        <option key={optionStage} value={optionStage}>
                          {optionStage}
                        </option>
                      ))}
                    </select>
                    <ChevronDown
                      className="crmSelectChevron"
                      size={13}
                      aria-hidden
                    />
                  </div>

                  <button
                    type="button"
                    className="crmEditBtn"
                    aria-label={`Edit ${label}`}
                    onClick={() => openEditForm(lead)}
                  >
                    <Pencil size={12} aria-hidden />
                    <span>Edit</span>
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
