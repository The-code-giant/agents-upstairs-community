import { useRef, useState, useEffect, useLayoutEffect } from "react";
import { MessageCircleQuestion, ShieldCheck, ChevronRight } from "lucide-react";
import type { OfficeService } from "../../server/operations/officeService";
import {
  PrivateReview,
  DocumentPicker,
  forgetReport,
  type Selection,
} from "../research/PrivateDocument";
import { workTitle } from "./WorkReview";
import "./projectRequests.css";
type Desk = ReturnType<OfficeService["view"]>;
type Project = Desk["projects"][number];
type Send = (a: object) => Promise<Desk | undefined>;
import {requestToken,requestsFor} from "../operations/officeDecisions";
export {requestToken,requestsFor} from "../operations/officeDecisions";
function RequestTitle({ goal }: { goal: string }) {
  const title = workTitle(goal);
  if (title === goal) return <strong>{goal}</strong>;
  return (
    <details className="requestBrief">
      <summary><strong>{title}</strong> <span>Full brief</span></summary>
      <p>{goal}</p>
    </details>
  );
}

export function OwnerAnswer({
  p,
  name,
  busy,
  send,
  blocked,
  desk,
  office,
  defer,
}: {
  desk: Desk;
  office: import("../contracts").Office;
  defer?: () => void;
  p: Project;
  name: string;
  busy: boolean;
  send: Send;
  blocked?: string;
}) {
  const q = p.question!;
  const month = q.reportMonth;
  const key = JSON.stringify([
    office,
    p.id,
    p.revision,
    q.id,
    q.actor,
    p.reportRevision,
  ]);
  const processor = desk.excerptSimulation
    ? "Offline simulation"
    : "Codex · " + p.effective.model + " · " + desk.connectionLabel;
  const recipient = desk.people.find((e) => e.id === q.actor);
  const scope = JSON.stringify([
    key,
    name,
    processor,
    recipient?.availability.held,
    !!blocked,
  ]);
  const [reviewScope, setReviewScope] = useState("");
  const reviewing = scope === reviewScope;
  const [report, select] = useState<Selection | null>();
  useEffect(() => {
    setReviewScope("");
    select(undefined);
  }, [scope]);
  const [peerProof, choosePeer] = useState("");
  const peer = p.peerChoices?.options.find(e => e.proof === peerProof);
  const [replacement, pick] = useState("");
  const [later, hide] = useState(false);
  const [text, write] = useState("");
  const [extra, increase] = useState(1);
  const [approved, allow] = useState(false);
  const [sending, wait] = useState(false);
  const [failed, error] = useState(false);
  const lock = useRef(false);
  const spent = p.used >= p.limit;
  const ceiling = spent && p.limit >= 20;
  const target =
    q.stage === "Planning"
      ? "planning"
      : q.stage === "Assigned"
        ? "drafting"
        : "review";
  const enabled =
    !busy &&
    !sending &&
    !ceiling &&
    (!spent || approved) &&
    (month
      ? reviewing &&
        report?.employee === q.actor &&
        !!recipient &&
        !recipient.availability.held
      : !!text.trim());
  const reviews=p.tickets.at(-1)?.reviewRoute?.length??1;
  const requiredExtra=p.limit-p.used<1+reviews ? 2+reviews-(p.limit-p.used) : 0;
  const teamDecision=q.stage==="Assigned" && !month && !p.document && !p.direction &&
    requiredExtra<=3 && p.limit+requiredExtra<=20;
  const manager=desk.people.find(person=>person.id===p.manager)?.name??"manager";
  async function answer(reassign?: string, consult = false, delegate = false) {
    if (busy || sending || (delegate ? !teamDecision || !!text : consult ? !peer || !!text : !reassign && !enabled) || lock.current) return;
    lock.current = true;
    wait(true);
    error(false);
    try {
      const next = await send({
        kind: "answerQuestion",
        id: p.id,
        revision: p.revision,
        actor: q.actor,
        question: q.id,
        ...(delegate ? {manager:true} : consult && peer ? {peer:{id:peer.id,proof:peer.proof,confirm:true}} : reassign
          ? { reassign }
          : month
            ? {
                report: report && { ...report, name: "monthly-report.txt" },
                excerptRevision: p.reportRevision,
              }
            : { text }),
        extra: delegate ? requiredExtra || undefined : spent && !reassign ? extra : undefined,
      });
      if (!next) error(true);
      else if (month) forgetReport(key);
    } catch {
      error(true);
    } finally {
      lock.current = false;
      wait(false);
    }
  }
  return (
    <div
      className="ownerAnswer"
      data-report={!!month}
      data-reviewing={reviewing}
      tabIndex={-1}
      id={"question-" + q.id}
    >
      <strong>
        {month ? "Report for " + name : name + " asks before " + target}
      </strong>
      <blockquote>{q.text}</blockquote>
      <small>
        {new Date(q.asked).toLocaleString()} · {p.used} of {p.limit} project
        runs used
      </small>
      {teamDecision && !text && !later && (
        <div className="teamDecision">
          <button type="button" className="primary" disabled={sending || busy}
            onClick={()=>answer(undefined,false,true)}>
            {requiredExtra ? "Allow "+requiredExtra+" more runs and let "+manager+" decide" : p.limit-p.used===1+reviews ? "Continue with team defaults" : "Let "+manager+" decide"}
          </button>
          <small>{requiredExtra ? "This project only. Covers manager guidance, the draft and review. Unused extra runs expire when the project stops." : p.limit-p.used===1+reviews
            ? "Keep the remaining runs for the draft and review. "+manager+" will review the result."
            : "The manager can answer within the existing brief and run allowance."}</small>
        </div>
      )}
      {ceiling ? (
        <p role="status">
          Project limit reached. Start a new project in Work if you want to
          continue.
        </p>
      ) : (
        <>
          {month ? (
            later ? (
              <button
                className="secondary"
                type="button"
                onClick={() => hide(false)}
              >
                Return to report request
              </button>
            ) : (
              <fieldset disabled={sending || busy} className="inlineExcerpt">
                <legend>Private report · {month}</legend>
                {!defer && <p>{p.goal}</p>}
                <DocumentPicker
                  key={scope}
                  office={office}
                  employee={q.actor}
                  name={name}
                  pages={desk.publicPages}
                  report={{
                    key,
                    month,
                    reviewing,
                    review: (open) => {
                      select(undefined);
                      setReviewScope(open ? scope : "");
                    },
                  }}
                  localOnly
                  change={select}
                  processor={processor}
                />
                {!reviewing && (
                  <>
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => {
                        select(undefined);
                        if (defer) defer();
                        else hide(true);
                      }}
                    >
                      Decide later
                    </button>
                    <small>
                      Selection stays in this tab until reload or lock. Confirm
                      the lines again when you return.
                    </small>
                    <details className="reportHandoff">
                      <summary>Ask the manager to reassign</summary>
                      <small>
                        Local team match · Moves the assignment and opens a
                        fresh request. No file, approval or AI run transfers.
                      </small>
                      {p.reportAlternates?.length ? (
                        <>
                          <label>
                            New specialist
                            <select
                              value={replacement}
                              onChange={(e) => pick(e.target.value)}
                            >
                              <option value="">Choose a teammate</option>
                              {p.reportAlternates.map((e) => (
                                <option key={e.id} value={e.id}>
                                  {e.name} · {e.specialty || "Specialist"}
                                  {e.recommended ? " · Recommended" : ""}
                                </option>
                              ))}
                            </select>
                          </label>
                          <button
                            type="button"
                            disabled={
                              !p.reportAlternates.some(
                                (a) => a.id === replacement,
                              )
                            }
                            onClick={() => answer(replacement)}
                          >
                            Reassign without file
                          </button>
                        </>
                      ) : (
                        <small>
                          No eligible replacement for this assignment. Check
                          availability in Team and permissions in Work.
                        </small>
                      )}
                    </details>
                  </>
                )}
                {!recipient && (
                  <p role="alert">
                    This specialist is unavailable. Ask the manager to reassign.
                  </p>
                )}
                {recipient?.availability.held && (
                  <p role="alert">
                    The specialist is paused. Resume in Team or reassign in
                    Work.
                  </p>
                )}
              </fieldset>
            )
          ) : (
            <>
              {p.peerChoices && !text && (
                <details className="reportHandoff peerQuestion">
                  <summary>Ask another specialist</summary>
                  <label>Who should check the reference?
                    <select disabled={busy || sending} value={peer?.proof ?? ""} onChange={e=>choosePeer(e.target.value)}>
                      <option value="">Choose a teammate</option>
                      {p.peerChoices.options.map(e=><option key={e.id} value={e.proof}>
                        {e.name} · {e.specialty || "Specialist"}{e.recommended ? " · Suggested" : ""}
                      </option>)}
                    </select>
                  </label>
                  {peer && <>
                    <p>{peer.name} receives the question above and these two items. Their answer goes to {name} and the project reviewers. Chat history and saved notes stay private.</p>
                    <strong>Goal</strong>
                    <p>{p.goal}</p>
                    <strong>Shared reference</strong>
                    <p className="peerReference">{p.attachment}</p>
                    <small>{peer.model === "default" ? "Default model" : peer.model} · {peer.effort} effort. The check, {name}’s draft and review take at least {p.peerChoices.runs} runs. The project limit stays at {p.limit}.</small>
                    <button type="button" className="btn" disabled={busy||sending} onClick={()=>answer(undefined,true)}>
                      Share and ask {peer.name}
                    </button>
                  </>}
                </details>
              )}
              <label>
                Your answer
                <textarea
                  disabled={sending}
                  maxLength={1500}
                  value={text}
                  rows={3}
                  placeholder="Give the missing detail…"
                  onChange={(e) => write(e.target.value)}
                />
              </label>
              <small>
                Your answer stays in project history and goes to the team. It
                grants no new permissions.
              </small>
            </>
          )}
          {spent && (
            <div className="answerLimit">
              <small>
                One run is needed to continue. Unused extra runs expire at the
                next project stop.
              </small>
              <label>
                Additional project runs
                <select
                  value={extra}
                  disabled={sending}
                  onChange={(e) => {
                    allow(false);
                    increase(Number(e.target.value));
                  }}
                >
                  {Array.from({ length: Math.min(3, 20 - p.limit) }, (_, i) => (
                    <option key={i} value={i + 1}>
                      {i + 1} · New limit {p.limit + i + 1}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <input
                  disabled={sending}
                  type="checkbox"
                  checked={approved}
                  onChange={(e) => allow(e.target.checked)}
                />
                Allow this increase. Daily limits still apply.
              </label>
            </div>
          )}
          {blocked && (
            <small>
              {blocked} Work can resume automatically when capacity returns.
            </small>
          )}
          <button
            className="btn"
            type="button"
            hidden={later || (!!month && !reviewing)}
            disabled={!enabled}
            onClick={() => answer()}
          >
            {sending
              ? "Saving…"
              : month
                ? blocked
                  ? "Queue report for " + name
                  : "Share report with " + name
                : blocked
                  ? "Answer and queue"
                  : "Answer and resume"}
          </button>
          {failed && (
            <p role="alert">
              Couldn’t confirm your answer. Check the current question in Work
              before retrying.
            </p>
          )}
        </>
      )}
    </div>
  );
}
export function RequestPanel({
  office,
  person,
  desk,
  busy,
  send,
  go,
  selected,
  select,
}: {
  office: import("../contracts").Office;
  person: string;
  desk: Desk;
  busy: boolean;
  send: Send;
  go: (id: string) => void;
  selected?: string;
  select: (id?: string) => void;
}) {
  const choices = desk.projects.filter((p) => requestsFor(p, person));
  const token = requestToken;
  const current = choices.find((p) => token(p) === selected);
  const name = (id: string) =>
    desk.people.find((t) => t.id === id)?.name ?? "Former employee";
  const trigger = useRef<HTMLButtonElement>(null);
  const top = useRef<HTMLButtonElement>(null);
  const [receipt, report] = useState<{ token: string; text: string }>();
  const outcome = receipt?.token === selected ? receipt?.text : undefined;
  useEffect(() => {
    if (selected) {
      top.current?.focus({ preventScroll: true });
      const desk = top.current?.closest(".hqDesk");
      if (desk && window.innerWidth <= 1020)
        desk.scrollIntoView({ block: "start" });
    }
  }, [selected]);
  const returnToRequest = useRef(false);
  useLayoutEffect(() => {
    if (selected || !returnToRequest.current) return;
    returnToRequest.current = false;
    trigger.current?.focus();
  }, [selected]);
  const close = () => {
    returnToRequest.current = true;
    select();
    report(undefined);
  };
  if (!selected && !choices.length) return null;
  if (!selected)
    return (
      <button
        ref={trigger}
        className="requestBar"
        type="button"
        onClick={() =>
          select(choices.length === 1 ? token(choices[0]) : "list")
        }
      >
        <MessageCircleQuestion size={18} />
        <span>
          <strong>
            {choices.length === 1
              ? choices[0].question
                ? choices[0].question.reportMonth
                  ? "Review report request"
                  : "Answer a project question"
                : "Review sharing request"
              : choices.length + " requests need you"}
          </strong>
          <small>Chat messages won’t resume these tasks.</small>
        </span>
        <ChevronRight size={16} />
      </button>
    );
  const linked = desk.projects.find((p) => p.id === selected.split(".")[0]);
  const respond: Send = async (action) => {
    const result = await send(action);
    const op = (action as { op?: string }).op;
    if (result || op === "releaseDraft" || op === "revokeDocument")
      report({
        token: selected,
        text: !result
          ? "Couldn’t confirm this decision. Check Work before trying again."
          : op === "revokeDocument"
            ? "Access revoked. Private text removed."
            : op === "releaseDraft"
              ? "Edited text shared for internal review."
              : "reassign" in action
                ? "Reassigned. Open the new request to choose a file."
                : "report" in action
                  ? "Received · Awaiting specialist validation. Open Work to check progress."
                  : "Answer recorded in project history.",
      });
    return result;
  };
  return (
    <div
      className="requestPanel"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          close();
        }
      }}
    >
      <div className="requestTop">
        {current?.question?.reportMonth && !outcome
          ? <RequestTitle key={current.id} goal={current.goal} />
          : <strong>Project requests</strong>}
        <button type="button" ref={top} onClick={close}>
          Back to chat
        </button>
      </div>
      {selected === "list" ? (
        choices.length ? (
          choices.map((p) => (
            <button
              key={p.id}
              className="requestRow"
              type="button"
              onClick={() => select(token(p))}
            >
              {p.goal}
              <small>
                {name(p.actor)} · {p.question ? "Question" : "Sharing request"}
              </small>
            </button>
          ))
        ) : (
          <p>No requests waiting.</p>
        )
      ) : current && !outcome ? (
        <div className="requestBody" key={selected}>
          {!current.question?.reportMonth && <RequestTitle goal={current.goal} />}
          {current.question ? (
            <OwnerAnswer
              p={current}
              key={JSON.stringify([
                current.id,
                current.revision,
                current.question.id,
                current.reportRevision,
              ])}
              office={office}
              desk={desk}
              defer={close}
              busy={busy}
              name={name(current.question.actor)}
              blocked={desk.budget.reason}
              send={respond}
            />
          ) : (
            <>
              <p>
                <ShieldCheck size={16} /> Only you can inspect the private text
                here. Sharing starts internal review. Revoking removes access.
              </p>
              <PrivateReview
                office={office}
                p={current}
                name={name(current.document!.employee)}
                busy={busy}
                send={respond}
              />
            </>
          )}
        </div>
      ) : (
        <>
          <p role="status">
            {outcome && linked?.question?.reportMonth
              ? linked.question.text
              : outcome &&
                  linked?.document?.reportMonth &&
                  linked.document.state === "Private draft"
                ? "Report checked · Private draft ready for your review."
                : outcome ||
                  "This request changed or was resolved elsewhere. Check Work for the latest decision."}
          </p>
          {linked && choices.includes(linked) && token(linked) !== selected && (
            <button type="button" onClick={() => select(token(linked))}>
              Open updated request
            </button>
          )}
        </>
      )}
      {linked && (
        <button type="button" onClick={() => go(linked.id)}>
          Open project in Work ↗
        </button>
      )}
      {selected !== "list" && choices.some((p) => token(p) !== selected) && (
        <button
          type="button"
          onClick={() => {
            report(undefined);
            select("list");
          }}
        >
          Other requests
        </button>
      )}
    </div>
  );
}
