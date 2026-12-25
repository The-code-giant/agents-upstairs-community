import { SharedEvidence } from "../research/SharedEvidence";
import { useRunIncrease } from "../execution/RunIncrease";
import { approveBackup } from "../execution/AdvanceBackup";
import { useState, useEffect, useRef } from "react";
import type { OfficeService } from "../../server/operations/officeService";
type View = ReturnType<OfficeService["view"]>;
export function PlanReview({
  p,
  office, info, attempts,
  name,
  busy,
  send,
  waiting,
}: {
  p: View["projects"][number];
  office: import("../contracts").Office;
  info: View["draftBackup"];
  attempts: number;
  name: (id: string) => string;
  busy: boolean;
  send: (a: object) => Promise<View | undefined>;
  waiting?: string;
}) {
  const [note, write] = useState("");
  const proposal = p.proposal!;
  const allowance = useRunIncrease(p);
  const left = p.limit - p.used,
    needed = proposal.reviewers.length + 1;
  const [selected, select] = useState(false);
  const [checking, check] = useState(false);
  const [error, warn] = useState("");
  const active = useRef(false);
  useEffect(()=>{
    active.current=true;
    return ()=>{active.current=false;};
  },[office,p.revision,proposal.digest]);
  const available = info?.employee === proposal.employee && !info.blocked && p.planBackupBrief && !p.planBlock;
  const shortage = left < needed+1 ? "Backup unavailable. The remaining project runs are needed for the writer and reviewers."
    : attempts < 3 ? "Backup needs three available attempts for the test, writer and backup. Check AI usage or approve without backup."
    : waiting ? "Wait for Codex capacity before checking a backup." : "";
  const decide = async (op: "approvePlan" | "replan") => {
    let backup;
    if (selected && op==="approvePlan") {
      if (!available || !info || !p.planBackupBrief || shortage) return;
      check(true);
      warn("");
      try {
        backup = await approveBackup(office, info, p.planBackupBrief, left, ()=>active.current);
        if (!backup || !active.current) return;
      } catch (e) {
        warn(e instanceof Error ? e.message : "Check the backup and try again.");
        return;
      } finally {
        check(false);
      }
    }
    return send({
      ...(backup ? {backup} : {}),
      kind: "change",
      op,
      id: p.id,
      revision: p.revision,
      digest: proposal.digest,
      increase: op === "approvePlan" ? allowance.increase : undefined,
      ...(op === "replan" ? { text: note.trim() } : {}),
    });
  };
  return (
    <section className="planReview" aria-label="Manager proposal">
      <small>{name(p.manager)} recommends</small>
      <h3>{name(proposal.employee)} · Internal draft</h3>
      <p>{proposal.task}</p>
      <strong>Done when</strong>
      <p>{proposal.criteria}</p>
      <strong>Why this person</strong>
      <p>{proposal.reason}</p>
      {p.websiteSelection && (
        <>
          <p>The specialist and reviewers will receive these public lines.</p>
          <SharedEvidence receipt={p.websiteSelection} />
        </>
      )}
      <p>Review by {proposal.reviewers.map(name).join(" → ")}, then you.</p>
      {!p.runOffer ? (
        <small>
          At least {needed} runs to draft and review · {left} of {p.limit} left.
          No new access, spending, publishing or sending.
        </small>
      ) : (
        <small>No new access, spending, publishing or sending.</small>
      )}
      {p.planBlock && <p role="status">{p.planBlock}</p>}
      {!p.planBlock && allowance.control}
      {waiting && <p>{waiting} Approved work waits for capacity.</p>}
      {available && info && (
        <div className="planBackup">
          <label>
            <input type="checkbox" checked={selected} disabled={checking || busy || (!!shortage && !selected)}
              onChange={e=>{select(e.target.checked);warn("");}}/>
            Use {info.label} if Codex reaches its limit
          </label>
          <small>{shortage ||
            "One fictional test uses an office run. A switch uses one extra project run and pauses review."}</small>
          {selected && <>
            <strong>Only this text and fixed drafting instructions go to {info.model}</strong>
            <p>{p.planBackupBrief}</p>
            <small>Confirm only if the text is safe for this local model. No tools or saved notes are shared.</small>
          </>}
          {error && <p role="alert">{error}</p>}
        </div>
      )}
      {selected && !available && <button className="btn" disabled={checking} onClick={()=>select(false)}>Clear unavailable backup</button>}
      {note.trim() && (
        <small>Clear your feedback to approve this version.</small>
      )}
      <button
        className="btn"
        disabled={busy || checking || (selected && (!available || !!shortage)) || allowance.blocked || !!p.planBlock || !!note.trim()}
        onClick={() => decide("approvePlan")}
      >
        {checking ? "Checking backup…" : selected ? "Check backup and approve" : waiting ? "Approve and queue draft" : "Approve assignment"}
      </button>
      <details>
        <summary>Ask for a different plan</summary>
        <label>
          What should change in the plan?
          <textarea
            disabled={checking} maxLength={1500}
            value={note}
            onChange={(e) => write(e.target.value)}
          />
        </label>
        <button
          disabled={busy || checking || !note.trim() || left < 1}
          onClick={() => decide("replan")}
        >
          Request new plan · 1 run
        </button>
        {left < 1 && (
          <p>Cancel and start with a new allowance to plan again.</p>
        )}
      </details>
    </section>
  );
}
