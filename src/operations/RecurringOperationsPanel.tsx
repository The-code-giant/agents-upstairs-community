import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  Clock3,
  ExternalLink,
  Mail,
  Pause,
  Play,
  RefreshCw,
  Send,
  Trash2,
} from "lucide-react";
import type { OfficeService } from "../../server/operations/officeService";
import type {
  RecurringInterval,
  RecurringKind,
  RecurringOperationView,
} from "../../server/operations/recurringOperations";
import { Face } from "../office/Face";
import { gmailSentUrl } from "./gmailSentLink";
import "./recurringOperations.css";

type Person = ReturnType<OfficeService["view"]>["people"][number];

export type GmailSenderState = {
  connected: boolean;
  account?: string;
  manager?: string;
  configured: boolean;
};

type Props = {
  operations: RecurringOperationView[];
  people: Person[];
  busy: boolean;
  send: (a?: object) => Promise<unknown>;
  gmailSender?: GmailSenderState;
  openTools?: () => void;
  integrated?: boolean;
  selectedId?: string;
  onSelect?: (id: string) => void;
  createTrigger?: number;
};

const INTERVAL_OPTIONS: ReadonlyArray<{
  value: RecurringInterval;
  label: string;
}> = [
  { value: 15, label: "Every 15 min" },
  { value: 30, label: "Every 30 min" },
  { value: 60, label: "Every hour" },
  { value: 240, label: "Every 4 hours" },
  { value: 1440, label: "Daily" },
];

const KIND_OPTIONS: ReadonlyArray<{ value: RecurringKind; label: string }> = [
  { value: "lead_outreach", label: "Lead research & outreach" },
  { value: "research", label: "Market research" },
  { value: "general", label: "General operations" },
];

function formatInterval(minutes: RecurringInterval): string {
  switch (minutes) {
    case 5:
      return "Every 5 min";
    case 15:
      return "Every 15 min";
    case 30:
      return "Every 30 min";
    case 60:
      return "Every hour";
    case 240:
      return "Every 4 hours";
    case 1440:
      return "Daily";
    default:
      return `Every ${minutes} min`;
  }
}

function formatKind(kind: RecurringKind): string {
  switch (kind) {
    case "lead_outreach":
      return "Lead outreach";
    case "research":
      return "Research";
    case "general":
      return "Operations";
  }
}

function formatNextRun(nextDue: number): string {
  if (!nextDue || !Number.isFinite(nextDue)) return "Scheduled";
  const diffMs = nextDue - Date.now();
  if (diffMs <= 30_000) return "Due now";
  if (diffMs < 3_600_000) {
    const mins = Math.max(1, Math.round(diffMs / 60_000));
    return `in ${mins} min`;
  }
  if (diffMs < 86_400_000) {
    return new Date(nextDue).toLocaleTimeString(undefined, {
      hour: "2-digit",
      minute: "2-digit",
    });
  }
  return new Date(nextDue).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatTimestamp(ts: number): string {
  if (!ts || !Number.isFinite(ts)) return "";
  return new Date(ts).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function runStatusLabel(
  status: RecurringOperationView["recentRuns"][number]["status"],
): string {
  switch (status) {
    case "ok":
      return "Completed";
    case "running":
      return "Running";
    case "skipped":
      return "Skipped";
    case "error":
      return "Error";
  }
}

export function RecurringOperationsPanel({
  operations,
  people,
  busy,
  send,
  gmailSender,
  openTools,
  integrated = false,
  selectedId,
  onSelect,
  createTrigger = 0,
}: Props) {
  const activeSpecialists = people.filter(
    (p) => p.role !== "Manager" && !p.availability.held,
  );
  const allSpecialists = people.filter((p) => p.role !== "Manager");
  const candidates = activeSpecialists.length
    ? activeSpecialists
    : allSpecialists.length
      ? allSpecialists
      : people;

  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState("");
  const [assignee, setAssignee] = useState(() => candidates[0]?.id ?? "");
  const [intervalMinutes, setIntervalMinutes] =
    useState<RecurringInterval>(30);
  const [kind, setKind] = useState<RecurringKind>("lead_outreach");
  const [maxOutreach, setMaxOutreach] = useState(2);
  const [prompt, setPrompt] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [pendingOp, setPendingOp] = useState<string | null>(null);
  const [pendingDraft, setPendingDraft] = useState<{
    id: string;
    action: "send" | "dismiss";
  } | null>(null);
  const [draftErrors, setDraftErrors] = useState<Record<string, string>>({});
  const [panelError, setPanelError] = useState("");
  const lock = useRef(false);
  const lastCreateTrigger = useRef(createTrigger);

  useEffect(() => {
    if (createTrigger !== lastCreateTrigger.current) {
      lastCreateTrigger.current = createTrigger;
      setCreating(true);
      setPanelError("");
    }
  }, [createTrigger]);

  const effectiveAssignee = candidates.some((p) => p.id === assignee)
    ? assignee
    : (candidates[0]?.id ?? "");

  const hasRunning = operations.some((op) => op.lastStatus === "running");

  useEffect(() => {
    if (!hasRunning || busy) return;
    const timer = window.setInterval(() => {
      if (!document.hidden && !lock.current) {
        void send();
      }
    }, 1200);
    return () => window.clearInterval(timer);
  }, [hasRunning, busy, send]);

  const portraitById = new Map(people.map((p) => [p.id, p.portrait]));

  function handleKindChange(nextKind: RecurringKind) {
    setKind(nextKind);
    if (nextKind === "lead_outreach") {
      if (maxOutreach === 0) setMaxOutreach(2);
    } else {
      setMaxOutreach(0);
    }
  }

  function resetForm() {
    setTitle("");
    setAssignee(candidates[0]?.id ?? "");
    setIntervalMinutes(30);
    setKind("lead_outreach");
    setMaxOutreach(2);
    setPrompt("");
  }

  async function handleCreate(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (
      busy ||
      lock.current ||
      title.trim().length < 3 ||
      prompt.trim().length < 12 ||
      !effectiveAssignee
    ) {
      return;
    }
    lock.current = true;
    setSubmitting(true);
    setPanelError("");
    try {
      const result = await send({
        kind: "recurringOperation",
        op: "create",
        operation: {
          title: title.trim(),
          assignee: effectiveAssignee,
          intervalMinutes,
          kind,
          maxOutreach,
          prompt: prompt.trim(),
        },
      });
      if (result) {
        resetForm();
        setCreating(false);
      } else {
        setPanelError(
          "Couldn’t create the recurring operation. Check the connection and try again.",
        );
      }
    } finally {
      lock.current = false;
      setSubmitting(false);
    }
  }

  async function handleOpAction(
    id: string,
    op: "runNow" | "pause" | "resume" | "delete" | "runCeoOutreach",
  ) {
    if (busy || lock.current) return;
    lock.current = true;
    setPendingOp(id);
    setPanelError("");
    try {
      const result = await send({
        kind: "recurringOperation",
        op,
        id,
      });
      if (!result) {
        setPanelError(
          "Couldn’t update this recurring operation. Check the connection and try again.",
        );
      }
    } finally {
      lock.current = false;
      setPendingOp(null);
    }
  }

  async function handleAutoSendChange(
    id: string,
    enabled: boolean,
    dailySendCap: number,
  ) {
    if (busy || lock.current) return;
    lock.current = true;
    setPendingOp(id);
    setPanelError("");
    try {
      const result = await send({
        kind: "recurringOperation",
        op: "setAutoSend",
        id,
        enabled,
        dailySendCap,
      });
      if (!result) {
        setPanelError(
          "Couldn’t update CEO sending authority. Make sure Gmail sender is connected in Tools.",
        );
      }
    } finally {
      lock.current = false;
      setPendingOp(null);
    }
  }

  async function handleSendDraft(draftId: string) {
    if (busy || lock.current) return;
    lock.current = true;
    setPendingDraft({ id: draftId, action: "send" });
    setPanelError("");
    setDraftErrors((prev) => {
      if (!(draftId in prev)) return prev;
      const next = { ...prev };
      delete next[draftId];
      return next;
    });
    try {
      const result = await send({
        kind: "recurringOperation",
        op: "sendDraft",
        draftId,
      });
      if (!result) {
        setDraftErrors((prev) => ({
          ...prev,
          [draftId]:
            "Couldn’t send this draft via Gmail. Check your Gmail connection in Tools and try again.",
        }));
      }
    } catch (err) {
      setDraftErrors((prev) => ({
        ...prev,
        [draftId]:
          err instanceof Error && err.message
            ? err.message
            : "Couldn’t send this draft via Gmail. Check your Gmail connection in Tools and try again.",
      }));
    } finally {
      lock.current = false;
      setPendingDraft(null);
    }
  }

  async function handleDismissDraft(draftId: string) {
    if (busy || lock.current) return;
    lock.current = true;
    setPendingDraft({ id: draftId, action: "dismiss" });
    setPanelError("");
    setDraftErrors((prev) => {
      if (!(draftId in prev)) return prev;
      const next = { ...prev };
      delete next[draftId];
      return next;
    });
    try {
      const result = await send({
        kind: "recurringOperation",
        op: "dismissDraft",
        draftId,
      });
      if (!result) {
        setDraftErrors((prev) => ({
          ...prev,
          [draftId]:
            "Couldn’t dismiss the outreach draft. Check the connection and try again.",
        }));
      }
    } catch (err) {
      setDraftErrors((prev) => ({
        ...prev,
        [draftId]:
          err instanceof Error && err.message
            ? err.message
            : "Couldn’t dismiss the outreach draft. Check the connection and try again.",
      }));
    } finally {
      lock.current = false;
      setPendingDraft(null);
    }
  }

  return (
    <section
      className={integrated ? "recOpsPanel recOpsIntegrated" : "recOpsPanel"}
      aria-label="Recurring operations"
    >
      <div className="recOpsHead">
        <div className="recOpsTitleBlock">
          <div className="recOpsTitleRow">
            <h2>Recurring operations</h2>
            <span
              className="recOpsCount"
              aria-label={`${operations.length} recurring ${operations.length === 1 ? "operation" : "operations"}`}
            >
              {operations.length}
            </span>
          </div>
          <p className="recOpsSubtitle">
            Interval workflows created by your CEO or owner. Internal research
            and CRM outreach drafts run on schedule; external sends always stay
            gated.
          </p>
        </div>
        <button
          type="button"
          className="recOpsNewBtn"
          aria-expanded={creating}
          disabled={busy || submitting}
          onClick={() => {
            setCreating((open) => !open);
            setPanelError("");
          }}
        >
          + New recurring operation
        </button>
      </div>

      {panelError && (
        <p className="recOpsAlert" role="alert">
          <AlertCircle size={15} aria-hidden="true" />
          <span>{panelError}</span>
        </p>
      )}

      {creating && (
        <form
          className="recOpsForm"
          aria-label="New recurring operation"
          onSubmit={(e) => void handleCreate(e)}
        >
          <div className="recOpsFormGrid">
            <label className="recOpsField recOpsFieldFull">
              <span>Title</span>
              <input
                type="text"
                required
                minLength={3}
                maxLength={90}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="30-min Lead Research & Outreach"
              />
            </label>

            <label className="recOpsField">
              <span>Assigned employee</span>
              <span className="recOpsSelectWrap">
                <select
                  value={effectiveAssignee}
                  onChange={(e) => setAssignee(e.target.value)}
                >
                  {candidates.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                      {p.role === "Manager" ? " (CEO)" : ""}
                    </option>
                  ))}
                </select>
                <ChevronDown
                  size={14}
                  aria-hidden="true"
                  className="recOpsSelectChevron"
                />
              </span>
            </label>

            <label className="recOpsField">
              <span>Cadence</span>
              <span className="recOpsSelectWrap">
                <select
                  value={String(intervalMinutes)}
                  onChange={(e) =>
                    setIntervalMinutes(
                      Number(e.target.value) as RecurringInterval,
                    )
                  }
                >
                  {INTERVAL_OPTIONS.map((opt) => (
                    <option key={opt.value} value={String(opt.value)}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                <ChevronDown
                  size={14}
                  aria-hidden="true"
                  className="recOpsSelectChevron"
                />
              </span>
            </label>

            <label className="recOpsField">
              <span>Type</span>
              <span className="recOpsSelectWrap">
                <select
                  value={kind}
                  onChange={(e) =>
                    handleKindChange(e.target.value as RecurringKind)
                  }
                >
                  {KIND_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                <ChevronDown
                  size={14}
                  aria-hidden="true"
                  className="recOpsSelectChevron"
                />
              </span>
            </label>

            <label className="recOpsField">
              <span>Max outreach drafts per run</span>
              <span className="recOpsSelectWrap">
                <select
                  value={String(maxOutreach)}
                  onChange={(e) => setMaxOutreach(Number(e.target.value))}
                >
                  {[0, 1, 2, 3, 4, 5].map((n) => (
                    <option key={n} value={String(n)}>
                      {n === 0
                        ? "0 (internal only)"
                        : `${n} ${n === 1 ? "draft" : "drafts"} / run`}
                    </option>
                  ))}
                </select>
                <ChevronDown
                  size={14}
                  aria-hidden="true"
                  className="recOpsSelectChevron"
                />
              </span>
            </label>

            <label className="recOpsField recOpsFieldFull">
              <span>Instructions</span>
              <textarea
                required
                minLength={12}
                rows={3}
                maxLength={1200}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="Find 2 potential clients, validate their websites and fit, save qualified leads to Local CRM, and prepare 2 personalized intro emails."
              />
            </label>
          </div>

          <div className="recOpsFormActions">
            <button
              type="submit"
              className="recOpsPrimary"
              disabled={
                busy ||
                submitting ||
                title.trim().length < 3 ||
                prompt.trim().length < 12 ||
                !effectiveAssignee
              }
            >
              Create recurring operation
            </button>
            <button
              type="button"
              className="recOpsSecondary"
              disabled={submitting}
              onClick={() => {
                setCreating(false);
                setPanelError("");
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {operations.length === 0 && !creating ? (
        <div className="recOpsEmpty">
          <p>
            No recurring operations yet. Ask your CEO to set up an interval
            workflow (for example, researching and validating leads every 30
            minutes) or click <strong>+ New recurring operation</strong>.
          </p>
        </div>
      ) : (
        operations.length > 0 && (
          <div className="recOpsGrid">
            {operations.map((op) => {
              const isRunning = op.lastStatus === "running";
              const statusTone = isRunning
                ? "running"
                : op.status === "paused"
                  ? "paused"
                  : "active";
              const statusLabel = isRunning
                ? "Running"
                : op.status === "paused"
                  ? "Paused"
                  : "Active";
              const portrait = portraitById.get(op.assignee) ?? 0;
              const visibleDrafts = op.drafts.filter(
                (d) =>
                  d.status !== "dismissed" ||
                  Boolean(d.reviewNote?.startsWith("CEO rejected:")),
              );
              const sentDrafts = op.sentDrafts ?? visibleDrafts.filter((d) => d.status === "sent");
              const queuedDrafts = visibleDrafts.filter((d) => d.status !== "sent");
              const pendingDraftCount =
                op.pendingDraftCount ??
                queuedDrafts.filter((d) => d.status === "draft").length;
              const totalSentCount = op.totalSentCount ?? sentDrafts.length;
              const hasHistory =
                queuedDrafts.length > 0 ||
                sentDrafts.length > 0 ||
                op.recentRuns.length > 0;
              const opBusy = busy || pendingOp === op.id;
              const isSelected = selectedId === op.id;

              return (
                <article
                  key={op.id}
                  className="recOpsCard"
                  data-status={statusTone}
                  data-selected={isSelected ? "true" : undefined}
                  onClick={(e) => {
                    if (!onSelect) return;
                    const target = e.target as HTMLElement | null;
                    if (
                      target?.closest(
                        "button, a, input, select, textarea, summary",
                      )
                    )
                      return;
                    onSelect(op.id);
                  }}
                >
                  <div className="recOpsCardHead">
                    <h3>{op.title}</h3>
                    <div className="recOpsPills">
                      <span className="recOpsPill" data-tone={statusTone}>
                        {isRunning && (
                          <RefreshCw
                            size={12}
                            aria-hidden="true"
                            className="recOpsSpin"
                          />
                        )}
                        {statusLabel}
                      </span>
                      <span className="recOpsPill" data-tone="neutral">
                        <Clock3 size={12} aria-hidden="true" />
                        {formatInterval(op.intervalMinutes)}
                      </span>
                      <span className="recOpsPill" data-tone="kind">
                        {formatKind(op.kind)}
                      </span>
                    </div>
                  </div>

                  <div className="recOpsMeta">
                    <span className="recOpsAssignee">
                      <Face index={portrait} />
                      <span className="recOpsAssigneeText">
                        <strong>{op.assigneeName}</strong>
                        {op.department ? ` · ${op.department}` : ""}
                      </span>
                    </span>
                    <span className="recOpsChip">
                      Set up by {op.createdByName}
                    </span>
                    {op.maxOutreach > 0 && (
                      <span
                        className={
                          op.autoSend
                            ? "recOpsChip recOpsAutoChip"
                            : "recOpsChip recOpsSafetyChip"
                        }
                      >
                        <Mail size={13} aria-hidden="true" />
                        {op.autoSend
                          ? op.sentToday >= (op.dailySendCap || 10) && op.nextSendWindowAt
                            ? `CEO autonomous · ${op.sentToday}/${op.dailySendCap} sent (24h cap) · Next batch ${new Date(op.nextSendWindowAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`
                            : `CEO autonomous · ${op.sentToday}/${op.dailySendCap} sent (last 24h)`
                          : `Up to ${op.maxOutreach} email ${op.maxOutreach === 1 ? "draft" : "drafts"} / run · Approval required`}
                      </span>
                    )}
                  </div>

                  {(op.kind === "lead_outreach" || op.maxOutreach > 0) && (
                    <div
                      className="recOpsAutoSendBox"
                      data-enabled={op.autoSend ? "true" : "false"}
                    >
                      <label className="recOpsAutoToggle">
                        <input
                          type="checkbox"
                          checked={op.autoSend}
                          disabled={
                            opBusy || (!op.autoSend && !gmailSender?.connected)
                          }
                          onChange={(e) =>
                            void handleAutoSendChange(
                              op.id,
                              e.target.checked,
                              op.dailySendCap || 10,
                            )
                          }
                        />
                        <span>
                          <strong>
                            Let CEO approve, reject &amp; send autonomously
                          </strong>
                          <small>
                            {gmailSender?.connected
                              ? op.autoSend
                                ? "CEO evaluates each lead, rejects weak or duplicate fits, and sends approved emails via Gmail automatically."
                                : "Off · Every outreach email waits for your manual approval."
                              : "Connect Gmail sender in Tools first to delegate sending."}
                          </small>
                        </span>
                      </label>
                      <div className="recOpsAutoControls">
                        <label className="recOpsCapLabel">
                          Daily cap
                          <select
                            aria-label="Daily send cap"
                            disabled={opBusy}
                            value={op.dailySendCap || 10}
                            onChange={(e) =>
                              void handleAutoSendChange(
                                op.id,
                                op.autoSend,
                                Number(e.target.value),
                              )
                            }
                          >
                            {[5, 10, 20, 30, 50].map((n) => (
                              <option key={n} value={n}>
                                {n} / day
                              </option>
                            ))}
                          </select>
                        </label>
                        {op.autoSend && pendingDraftCount > 0 && (
                          <button
                            type="button"
                            className="recOpsAutoRunBtn"
                            disabled={
                              opBusy || op.sentToday >= (op.dailySendCap || 10)
                            }
                            onClick={() =>
                              void handleOpAction(op.id, "runCeoOutreach")
                            }
                          >
                            <Send size={13} aria-hidden="true" />
                            Review &amp; send batch now
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  <div className="recOpsStatusBox">
                    <div className="recOpsStats">
                      {op.status === "active" ? (
                        <span>
                          <strong>Next run:</strong>{" "}
                          {formatNextRun(op.nextDue)}
                        </span>
                      ) : (
                        <span>
                          <strong>Schedule:</strong> Paused
                        </span>
                      )}
                      <span>
                        <strong>Runs:</strong> {op.runCount}
                      </span>
                      {op.lastStatus === "error" && (
                        <span className="recOpsErrFlag">
                          <AlertCircle size={13} aria-hidden="true" />
                          Last run failed
                        </span>
                      )}
                    </div>
                    {op.lastSummary && (
                      <p className="recOpsSummary">{op.lastSummary}</p>
                    )}
                  </div>

                  <div className="recOpsActions">
                    <button
                      type="button"
                      className="recOpsPrimary"
                      disabled={opBusy || isRunning}
                      onClick={() => void handleOpAction(op.id, "runNow")}
                    >
                      <Play size={14} aria-hidden="true" />
                      {isRunning ? "Running…" : "Run now"}
                    </button>
                    {op.status === "active" ? (
                      <button
                        type="button"
                        className="recOpsSecondary"
                        disabled={opBusy}
                        onClick={() => void handleOpAction(op.id, "pause")}
                      >
                        <Pause size={14} aria-hidden="true" />
                        Pause
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="recOpsSecondary"
                        disabled={opBusy}
                        onClick={() => void handleOpAction(op.id, "resume")}
                      >
                        <Play size={14} aria-hidden="true" />
                        Resume
                      </button>
                    )}
                    <button
                      type="button"
                      className="recOpsDanger"
                      disabled={opBusy}
                      onClick={() => void handleOpAction(op.id, "delete")}
                    >
                      <Trash2 size={14} aria-hidden="true" />
                      Remove
                    </button>
                  </div>

                  {hasHistory && (
                    <details
                      className="recOpsDetails"
                      key={`${op.id}-${visibleDrafts.length > 0 ? "drafts" : "runs"}`}
                      open={visibleDrafts.length > 0}
                    >
                      <summary>
                        <span>Outreach drafts &amp; run history</span>
                        <span className="recOpsSummaryCounts">
                          {totalSentCount > 0
                            ? `${totalSentCount} sent via Gmail · `
                            : ""}
                          {pendingDraftCount > 0
                            ? `${pendingDraftCount} pending`
                            : "0 pending"}
                          {" · "}
                          {op.recentRuns.length}{" "}
                          {op.recentRuns.length === 1 ? "run" : "runs"}
                        </span>
                      </summary>

                      <div className="recOpsDetailsBody">
                        {sentDrafts.length > 0 && (
                          <div className="recOpsSubSection">
                            <p className="recOpsSubHeading">
                              Sent via Gmail ({totalSentCount})
                            </p>
                            <div className="recOpsDraftList">
                              {sentDrafts.slice(0, 12).map((draft) => {
                                const sentHref = gmailSentUrl(
                                  draft.gmailMessageId,
                                );
                                const senderAccount =
                                  gmailSender?.account?.trim() || "";
                                const showAccountHint =
                                  Boolean(senderAccount) &&
                                  senderAccount.toLowerCase() !==
                                    (draft.fromAddress ?? "").trim().toLowerCase();
                                return (
                                <div
                                  key={draft.id}
                                  className="recOpsDraftCard"
                                >
                                  <div className="recOpsDraftHead">
                                    <div className="recOpsDraftCompany">
                                      <strong>{draft.company}</strong>
                                      {draft.domain && (
                                        <span className="recOpsDraftDomain">
                                          {draft.domain}
                                        </span>
                                      )}
                                    </div>
                                    <span
                                      className="recOpsPill"
                                      data-tone="active"
                                    >
                                      <CheckCircle2
                                        size={12}
                                        aria-hidden="true"
                                      />
                                      Sent via Gmail
                                    </span>
                                  </div>
                                  <div className="recOpsDraftMeta">
                                    <span>
                                      <strong>To:</strong> {draft.to}
                                    </span>
                                    <span>
                                      <strong>Subject:</strong> {draft.subject}
                                    </span>
                                    {(draft.fromAddress || senderAccount) && (
                                      <span>
                                        <strong>From:</strong>{" "}
                                        {draft.fromAddress || senderAccount}
                                        {showAccountHint && (
                                          <span className="recOpsDraftAccountHint">
                                            {" "}
                                            (Sent mailbox: {senderAccount})
                                          </span>
                                        )}
                                      </span>
                                    )}
                                  </div>
                                  <div className="recOpsDraftFooter">
                                    <span className="recOpsDraftHint recOpsDraftSent">
                                      <CheckCircle2
                                        size={13}
                                        aria-hidden="true"
                                      />
                                      {draft.reviewNote || "Sent via Gmail"}
                                      {draft.sentAt
                                        ? ` · ${new Date(draft.sentAt).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`
                                        : ""}
                                      {draft.gmailMessageId
                                        ? ` · ID ${draft.gmailMessageId.slice(0, 12)}`
                                        : ""}
                                    </span>
                                    {sentHref && (
                                      <a
                                        className="recOpsGmailLink"
                                        href={sentHref}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                      >
                                        Open in Gmail
                                        <ExternalLink
                                          size={12}
                                          aria-hidden="true"
                                        />
                                      </a>
                                    )}
                                  </div>
                                </div>
                                );
                              })}
                            </div>
                          </div>
                        )}
                        {queuedDrafts.length > 0 && (
                          <div className="recOpsSubSection">
                            <p className="recOpsSubHeading">
                              Pending &amp; reviewed drafts ({pendingDraftCount})
                            </p>
                            <div className="recOpsDraftList">
                              {queuedDrafts.map((draft) => (
                                <div
                                  key={draft.id}
                                  className="recOpsDraftCard"
                                >
                                  <div className="recOpsDraftHead">
                                    <div className="recOpsDraftCompany">
                                      <strong>{draft.company}</strong>
                                      {draft.domain && (
                                        <span className="recOpsDraftDomain">
                                          {draft.domain}
                                        </span>
                                      )}
                                    </div>
                                    <span
                                      className="recOpsPill"
                                      data-tone={
                                        draft.status === "sent"
                                          ? "active"
                                          : draft.status === "dismissed"
                                            ? "paused"
                                            : "running"
                                      }
                                    >
                                      {draft.status === "sent" && (
                                        <CheckCircle2
                                          size={12}
                                          aria-hidden="true"
                                        />
                                      )}
                                      {draft.status === "sent"
                                        ? "Sent via Gmail"
                                        : draft.status === "dismissed"
                                          ? "CEO rejected"
                                          : op.autoSend
                                            ? "Queued for CEO review"
                                            : "Ready for approval"}
                                    </span>
                                  </div>

                                  <div className="recOpsDraftMeta">
                                    <span>
                                      <strong>To:</strong> {draft.to}
                                    </span>
                                    <span>
                                      <strong>Subject:</strong> {draft.subject}
                                    </span>
                                  </div>

                                  <p className="recOpsDraftBody">
                                    {draft.body}
                                  </p>

                                  {draftErrors[draft.id] && (
                                    <p
                                      className="recOpsDraftError"
                                      role="alert"
                                    >
                                      <AlertCircle
                                        size={14}
                                        aria-hidden="true"
                                      />
                                      <span>{draftErrors[draft.id]}</span>
                                    </p>
                                  )}

                                  <div className="recOpsDraftFooter">
                                    {draft.status === "sent" ? (
                                      <span className="recOpsDraftHint recOpsDraftSent">
                                        <CheckCircle2
                                          size={13}
                                          aria-hidden="true"
                                        />
                                        {draft.reviewNote ||
                                          "Sent via Gmail · Owner approved"}
                                      </span>
                                    ) : draft.status === "dismissed" ? (
                                      <span className="recOpsDraftHint">
                                        {draft.reviewNote ||
                                          "Rejected during CEO review"}
                                      </span>
                                    ) : gmailSender?.connected ? (
                                      <>
                                        <span className="recOpsDraftHint">
                                          Ready to send from{" "}
                                          <strong>
                                            {gmailSender.account ||
                                              "connected Gmail"}
                                          </strong>
                                        </span>
                                        <div className="recOpsDraftActions">
                                          <button
                                            type="button"
                                            className="recOpsDraftSendBtn"
                                            disabled={
                                              busy ||
                                              pendingDraft?.id === draft.id
                                            }
                                            onClick={() =>
                                              void handleSendDraft(draft.id)
                                            }
                                          >
                                            {pendingDraft?.id === draft.id &&
                                            pendingDraft.action === "send" ? (
                                              <RefreshCw
                                                size={13}
                                                aria-hidden="true"
                                                className="recOpsSpin"
                                              />
                                            ) : (
                                              <Send
                                                size={13}
                                                aria-hidden="true"
                                              />
                                            )}
                                            {pendingDraft?.id === draft.id &&
                                            pendingDraft.action === "send"
                                              ? "Sending…"
                                              : "Approve & send via Gmail"}
                                          </button>
                                          <button
                                            type="button"
                                            className="recOpsSmallBtn"
                                            disabled={
                                              busy ||
                                              pendingDraft?.id === draft.id
                                            }
                                            onClick={() =>
                                              void handleDismissDraft(draft.id)
                                            }
                                          >
                                            Dismiss
                                          </button>
                                        </div>
                                      </>
                                    ) : (
                                      <>
                                        <span className="recOpsDraftHint">
                                          Connect Gmail sender in Tools to
                                          dispatch this draft.
                                        </span>
                                        <div className="recOpsDraftActions">
                                          <button
                                            type="button"
                                            className="recOpsDraftToolsBtn"
                                            disabled={busy || !openTools}
                                            onClick={() => openTools?.()}
                                          >
                                            <ExternalLink
                                              size={13}
                                              aria-hidden="true"
                                            />
                                            Connect Gmail in Tools
                                          </button>
                                          <button
                                            type="button"
                                            className="recOpsSmallBtn"
                                            disabled={
                                              busy ||
                                              pendingDraft?.id === draft.id
                                            }
                                            onClick={() =>
                                              void handleDismissDraft(draft.id)
                                            }
                                          >
                                            Dismiss
                                          </button>
                                        </div>
                                      </>
                                    )}
                                  </div>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}

                        {op.recentRuns.length > 0 && (
                          <div className="recOpsSubSection">
                            <p className="recOpsSubHeading">Recent runs</p>
                            <ul className="recOpsRunList">
                              {op.recentRuns.map((run) => (
                                <li key={run.id} className="recOpsRunRow">
                                  <div className="recOpsRunTop">
                                    <span
                                      className="recOpsPill"
                                      data-tone={
                                        run.status === "ok"
                                          ? "active"
                                          : run.status === "error"
                                            ? "error"
                                            : run.status === "running"
                                              ? "running"
                                              : "neutral"
                                      }
                                    >
                                      {run.status === "ok" && (
                                        <CheckCircle2
                                          size={12}
                                          aria-hidden="true"
                                        />
                                      )}
                                      {run.status === "error" && (
                                        <AlertCircle
                                          size={12}
                                          aria-hidden="true"
                                        />
                                      )}
                                      {run.status === "running" && (
                                        <RefreshCw
                                          size={12}
                                          aria-hidden="true"
                                          className="recOpsSpin"
                                        />
                                      )}
                                      {runStatusLabel(run.status)}
                                    </span>
                                    <span className="recOpsRunCounts">
                                      {`${run.leadsStaged} leads · ${run.draftsStaged} drafts`}
                                    </span>
                                    <span className="recOpsRunTime">
                                      {formatTimestamp(run.startedAt)}
                                    </span>
                                  </div>
                                  {run.summary && (
                                    <p className="recOpsRunSummary">
                                      {run.summary}
                                    </p>
                                  )}
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </div>
                    </details>
                  )}
                </article>
              );
            })}
          </div>
        )
      )}
    </section>
  );
}
