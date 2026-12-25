import { useId, useEffect, useRef, useState } from "react";
import { MailCheck, X, Clock3, ShieldCheck } from "lucide-react";
import type { MailDesk } from "../../plugins/outreach/mailDesk";
import { api } from "../api";
import "./messageReview.css";
type View = ReturnType<MailDesk["run"]>;
export function MessageReview({
  office,
  domain,
}: {
  office: string;
  domain: string;
}) {
  const heading = useId();
  const dialog = useRef<HTMLDialogElement>(null),
    controller = useRef<AbortController | null>(null);
  const [v, set] = useState<View>(),
    [busy, lock] = useState(false),
    [editing, edit] = useState(false),
    [issue, warn] = useState(""),
    [note, say] = useState("");
  const [subject, title] = useState(""),
    [body, write] = useState(""),
    [after, time] = useState("");
  const requested = useRef(0);
  const [expired, expire] = useState(false);
  useEffect(() => {
    if (!v?.approvalUntil || (!v.approved && !v.canApprove)) return;
    const delay =
      v.approvalUntil - v.now - (performance.now() - requested.current);
    const timer = window.setTimeout(() => expire(true), Math.max(0, delay));
    return () => window.clearTimeout(timer);
  }, [v]);
  useEffect(() => () => controller.current?.abort(), []);
  function close() {
    controller.current?.abort();
    controller.current = null;
    lock(false);
    dialog.current?.close();
    set(undefined);
    title("");
    write("");
    time("");
    warn("");
    say("");
  }
  async function act(kind: string) {
    if (controller.current) return;
    if (
      kind === "view" &&
      editing &&
      v &&
      !confirm("Reload and discard your unsaved edits?")
    )
      return;
    if (kind === "save" && after && new Date(after).getTime() <= Date.now()) {
      warn("Choose a future time or leave it blank.");
      return;
    }
    const started = performance.now();
    const c = new AbortController();
    controller.current = c;
    lock(true);
    warn("");
    say("");
    try {
      const cmd = {
        domain,
        kind,
        ...(kind === "view" ? {} : { revision: v?.revision }),
        ...(kind === "save"
          ? {
              source: v?.source,
              subject,
              body,
              after: after ? new Date(after).getTime() : null,
            }
          : kind === "view"
            ? {}
            : { confirm: true }),
        ...(["approve", "exercise"].includes(kind)
          ? { digest: v?.digest }
          : kind === "reconcile"
            ? { receipt: v?.receipt }
            : {}),
      };
      const res = await api("/api/" + office + "/message-review", {
        method: "POST",
        signal: c.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(cmd),
      });
      if (!res.ok) throw Error();
      const next: View = await res.json();
      if (c.signal.aborted) return;
      requested.current = started;
      expire(false);
      set(next);
      title(next.subject);
      write(next.body);
      time("");
      edit(
        next.canEdit &&
          ["new", "deferred", "stale", "not_delivered", "invalidated"].includes(
            next.state,
          ),
      );
      if (kind === "save") say("Saved. Review the exact message below.");
      if (kind === "approve" && next.approved)
        say("Approved locally. No email was sent.");
      if (kind === "defer") say("On hold. Save a new version to resume.");
      dialog.current?.scrollTo(0, 0);
    } catch {
      if (!c.signal.aborted) {
        warn(
          kind === "save"
            ? "Check for unresolved fields, links, private values or a time more than seven days away. Reload if the record changed."
            : "Review unavailable or changed. Reload before making another decision.",
        );
        dialog.current?.scrollTo(0, 0);
      }
    } finally {
      if (!c.signal.aborted) {
        lock(false);
        controller.current = null;
      }
    }
  }
  const slot = v?.slot,
    locked = busy || !!issue;
  return (
    <>
      <button
        className="btn"
        onClick={() => {
          dialog.current?.showModal();
          void act("view");
        }}
      >
        <MailCheck size={16} />
        Review one message
      </button>
      <dialog
        className="messageReview"
        aria-labelledby={heading}
        ref={dialog}
        onCancel={(e) => {
          e.preventDefault();
          close();
        }}
      >
        <header>
          <div>
            <small>
              {office} · {domain}
            </small>
            <h2 id={heading}>Message review</h2>
          </div>
          <button className="btn" aria-label="Close review" onClick={close}>
            <X size={17} />
          </button>
        </header>
        {issue && <p role="alert">{issue}</p>}
        {busy && <p role="status">Checking the current record…</p>}
        {note && <p role="status">{note}</p>}
        {v && (
          <>
            <div className="mailMode">
              <ShieldCheck size={17} />
              {v.sample ? "Offline CRM exercise" : "Local decision only"} · No
              live delivery · $0
            </div>
            <h3>
              {
                {
                  first: "First contact",
                  reply: "Reply",
                  followup: "Follow-up",
                }[v.kind]
              }{" "}
              ·{" "}
              {v.state === "approved" && (!v.approved || expired)
                ? "approval inactive"
                : v.state.replace("_", " ")}
            </h3>
            <p>
              {v.signal} · {v.observed}
              <small>{v.evidence}</small>
            </p>
            {v.fit && (
              <p>
                {v.fit}
                <small>Confirmed offer · {v.offer}</small>
              </p>
            )}
            {v.account && (
              <dl>
                <div>
                  <dt>CRM account</dt>
                  <dd>
                    {v.account} · Thread {v.thread}
                  </dd>
                </div>
                <div>
                  <dt>From</dt>
                  <dd>
                    {v.alias}
                    <small>
                      Verified ·{" "}
                      {v.override ? "Client override" : "Business default"}
                    </small>
                  </dd>
                </div>
                <div>
                  <dt>To</dt>
                  <dd>
                    {v.to}
                    <small>No copies or attachments</small>
                  </dd>
                </div>
              </dl>
            )}
            {!slot && editing && (
              <p role="status">
                Confirm the recipient’s time zone in the CRM before approval.
              </p>
            )}
            {slot && (
              <div className="mailSlot">
                <Clock3 size={18} />
                <div>
                  <strong>
                    {slot.open ? "Eligible from" : "Next weekday window"} ·{" "}
                    {slot.label}
                  </strong>
                  <small>{slot.zone} · Monday–Friday 9 am to 5 pm</small>
                  <small>Recipient now · {v.current?.local}</small>
                </div>
              </div>
            )}
            {v.archived && (
              <details>
                <summary>Earlier version · approval no longer applies</summary>
                <strong>{v.archived.subject}</strong>
                <p className="letter">{v.archived.body}</p>
              </details>
            )}
            {editing && v.canEdit ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void act("save");
                }}
              >
                <label>
                  Subject
                  <input
                    value={subject}
                    required
                    disabled={busy}
                    maxLength={160}
                    onChange={(e) => title(e.target.value)}
                  />
                </label>
                <label>
                  Message
                  <textarea
                    rows={5}
                    required
                    disabled={busy}
                    maxLength={4000}
                    value={body}
                    onChange={(e) => write(e.target.value)}
                  />
                </label>
                <label>
                  Earliest time on your device{" "}
                  <input
                    type="datetime-local"
                    value={after}
                    disabled={busy}
                    onChange={(e) => time(e.target.value)}
                  />
                </label>
                <small>
                  Optional · Within seven days. Leave blank for the next
                  eligible time. Plain text only, without links or placeholders.
                </small>
                <button className="primary" disabled={busy}>
                  Save for review
                </button>
              </form>
            ) : (
              v.subject && (
                <div className="mailLetter">
                  <small>
                    Draft · {v.author} · {v.version?.slice(0, 8)}
                  </small>
                  <h3>{v.subject}</h3>
                  <p className="letter">{v.body}</p>
                </div>
              )
            )}
            {!editing && v.blocks.length > 0 && (
              <ul>
                {v.blocks.map((x) => (
                  <li key={x}>{x}</li>
                ))}
              </ul>
            )}
            {v.state === "invalidated" && (
              <p role="status">
                Approval expired or permissions changed. Save a new version to
                review it again.
              </p>
            )}
            {!editing &&
              slot &&
              v.approvalUntil &&
              (v.canApprove || v.approved) && (
                <div className="mailScope" role="status">
                  <strong>
                    {expired ? "Review window closed" : "This message only"}
                  </strong>
                  {expired ? (
                    <p>Reload checks to review a new version.</p>
                  ) : (
                    <>
                      <p>
                        Approval expires {v.cutoffLabel} · {slot.zone}
                      </p>
                      <small>
                        No automatic delivery. Follow-ups need separate
                        approval.
                      </small>
                    </>
                  )}
                </div>
              )}
            {v.receipt && <small>Sample receipt · {v.receipt}</small>}
            <div className="salesChoices">
              {!editing && v.canEdit && (
                <>
                  {!expired && v.canApprove && (
                    <button
                      disabled={locked}
                      className="primary"
                      onClick={() => act("approve")}
                    >
                      Approve this version locally
                    </button>
                  )}
                  {!expired && v.canExercise && (
                    <button
                      disabled={locked}
                      className="primary"
                      onClick={() => act("exercise")}
                    >
                      Simulate CRM handoff
                    </button>
                  )}
                  {v.state === "approved" || v.state === "review" ? (
                    <>
                      <button
                        className="btn"
                        disabled={locked}
                        onClick={() => act("defer")}
                      >
                        {v.state === "approved"
                          ? "Withdraw & edit"
                          : "Defer or edit"}
                      </button>
                      <button
                        className="btn"
                        disabled={locked}
                        onClick={() => act("decline")}
                      >
                        Decline
                      </button>
                    </>
                  ) : (
                    <button
                      className="btn"
                      disabled={locked}
                      onClick={() => edit(true)}
                    >
                      Revise
                    </button>
                  )}
                </>
              )}
              {v.state === "unknown" && v.sample && (
                <button
                  className="primary"
                  disabled={locked || !v.canReconcile}
                  onClick={() => act("reconcile")}
                >
                  Check sample receipt
                </button>
              )}
            </div>
          </>
        )}
        <button className="btn" disabled={busy} onClick={() => act("view")}>
          Reload checks
        </button>
      </dialog>
    </>
  );
}
