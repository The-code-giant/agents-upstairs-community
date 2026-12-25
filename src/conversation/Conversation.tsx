import { quotaWaitText } from "../execution/quotaWait";
import { ChatResult } from "./ChatResult";
import { DraftText } from "../projects/DraftText";
import { ReplyText } from "../research/ReplyMarkdown";
import { workTitle } from "../projects/WorkReview";
import { managerReviewed } from "../projects/taskHandoff";
import { dutySnapshot,matchingDuties } from "../operations/dutyLookup";
import { ScheduleLinks } from "../operations/ScheduleLinks";
import { workspacePath } from "../app/routes";
import { SharedEvidence } from "../research/SharedEvidence";
import {ResearchPage, ResearchReply, ResearchInterruption} from "../research/ResearchPage";
import { StaffingAnswer } from "../team/StaffingAnswer";
import { Face } from "../office/Face";
import { useStickToBottom } from "use-stick-to-bottom";
import { ReplyReceipt } from "../execution/Connection";
import { visitWork } from "../projects/workLinks";
import { InquiryProposal } from "./InquiryProposal";
import { OwnerBrief } from "../operations/OwnerBrief";
import { snapshot, workQuery } from "../projects/workLookup";
import { MemoryReceipt } from "../knowledge/MemoryReceipt";
import { WorkSnapshot } from "../projects/WorkSnapshot";
import { RequestPanel } from "../projects/ProjectRequests";
import { ChatProposal } from "./ChatProposal";
import { RecallReview, type Choice } from "../knowledge/RecallReview";
import { chatIntent, staleNotes } from "./chatIntent";
import { bareGreeting, rosterLookup } from "../team/specialties";
import {
  Fragment,
  createContext,
  useContext,
  type ReactNode,
  useRef,
  useState,
  useEffect,
} from "react";
import type { Office } from "../contracts";
import { Send, ArrowDown, ClipboardList } from "lucide-react";
import type { OfficeService } from "../../server/operations/officeService";
import "./conversation.css";
type Desk = ReturnType<OfficeService["view"]>;
type Person = Desk["people"][number];
type Pending = { previousTurn?: string; person: string; text: string; id: string; recall: boolean; selection?: Pick<Choice, "digest" | "ids"> };
export class ChatRejection extends Error {}
type OfficeThreads = {
  drafts: Record<string, string>;
  anchors?: Record<string, string | undefined>;
  notes: Record<string, { choice?: Choice } | undefined>;
  pending?: Pending;
  uncertain: Record<string, Pending | undefined>;
  rejected: Record<string, string | undefined>;
};
function useThreads(office: Office) {
  // Per-office in-memory buckets. A late response closes over its original company.
  const [byOffice, set] = useState<Map<Office, OfficeThreads>>(() => new Map());
  const empty: OfficeThreads = { drafts: {}, notes: {}, uncertain: {}, rejected: {} };
  const update = (change: (bucket: OfficeThreads) => OfficeThreads) =>
    set((old) => new Map(old).set(office, change(old.get(office) ?? empty)));
  return {
    ...(byOffice.get(office) ?? empty),
    recover: (person: string, attempt?: Pending, reason?: string) =>
      update((b) => ({
        ...b,
        uncertain: { ...b.uncertain, [person]: attempt },
        rejected: { ...b.rejected, [person]: reason },
      })),
    setNotes: (id: string, enabled: boolean, choice?: Choice) =>
      update((b) => ({
        ...b,
        rejected: { ...b.rejected, [id]: undefined },
        notes: { ...b.notes, [id]: enabled ? { choice } : undefined },
      })),
    mark: (pending: Pending) => update((b) => ({ ...b, pending })),
    finish: (requestId: string) =>
      update((b) => b.pending?.id === requestId ? { ...b, pending: undefined } : b),
    write: (id: string, text: string, anchor?: string) =>
      update((b) => ({
        ...b,
        drafts: { ...b.drafts, [id]: text },
        anchors: { ...b.anchors, [id]: !text.trim() ? undefined : b.drafts[id]?.trim() ? b.anchors?.[id] : anchor },
        rejected: { ...b.rejected, [id]: undefined },
      })),
  };
}
const Threads = createContext<ReturnType<typeof useThreads> | null>(null);
export function ConversationProvider({
  children,
  office,
}: {
  children: ReactNode;
  office: Office;
}) {
  const state = useThreads(office);
  return <Threads.Provider value={state}>{children}</Threads.Provider>;
}
export function useConversation() {
  return useContext(Threads)!;
}
export function beginChatWork(
  office: Office,
  person: Person,
  text: string,
  open: (n: number) => void,
  message?: string,
) {
  sessionStorage.setItem("assign-" + office, text);
  sessionStorage.setItem(
    "assign-" + office + "-person",
    person.role === "Manager" ? "" : person.id,
  );
  sessionStorage.setItem(
    "new-" + office,
    JSON.stringify({ person: person.id, message }),
  );
  open(12);
}
export function Conversation({
  office,
  desk,
  open,
  person,
  chat,
  send,
  blocked,
  nextCheck,
  capacity,
  requestRoute,
  recovery,
  compact = false,
  busy = false,
}: {
  office: Office;
  desk: Desk;
  open: (n: number) => void;
  person: Person;
  chat: ReturnType<typeof useConversation>;
  send: (action?: object) => Promise<Desk | undefined>;
  blocked?: string;
  nextCheck: number;
  capacity: () => void;
  requestRoute?: { token?: string; select: (token?: string) => void };
  recovery?: React.ReactNode;
  compact?: boolean;
  busy?: boolean;
}) {
  const { id, name, history } = person;
  const usesAgy = (desk.defaults[id]?.model || "").startsWith("agy-");
  const activeBlocked = usesAgy
    ? desk.agyBudget?.reason || ""
    : (desk.codexBudget?.reason ?? blocked ?? "");
  const activeNextCheck = usesAgy
    ? desk.agyBudget?.nextCheck || 0
    : (desk.codexBudget?.nextCheck ?? nextCheck);
  const [target, untarget] = useState(() =>
    sessionStorage.getItem("return-" + office + "-" + id),
  );
  const linked = desk.projects.filter(
    (p) =>
      p.origin?.person === id &&
      !p.goal.startsWith("Recurring Operation:") &&
      (!!p.origin?.message || p.id === target),
  );
  const messages = new Map(linked.map((p) => [p.origin?.message, p]));
  const [localRequest, setLocalRequest] = useState<string>();
  const autoStartKey = "auto-start-work-" + office;
  const [autoStartWork, setAutoStartWork] = useState<boolean>(() => {
    try {
      const stored = localStorage.getItem(autoStartKey);
      if (stored === "1") return true;
      if (stored === "0") return false;
    } catch {}
    return Boolean(desk.autoStartChatDefault);
  });
  useEffect(() => {
    try {
      const stored = localStorage.getItem(autoStartKey);
      if (stored === "1") setAutoStartWork(true);
      else if (stored === "0") setAutoStartWork(false);
      else setAutoStartWork(Boolean(desk.autoStartChatDefault));
    } catch {
      setAutoStartWork(Boolean(desk.autoStartChatDefault));
    }
  }, [autoStartKey, desk.autoStartChatDefault]);
  const request = requestRoute ? requestRoute.token : localRequest;
  const selectRequest = requestRoute?.select ?? setLocalRequest;
  const reviewTrigger = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (request || !reviewTrigger.current) return;
    const source = reviewTrigger.current;
    reviewTrigger.current = null;
    const frame = requestAnimationFrame(() => {
      if (source.isConnected && !source.disabled) source.focus();
      else scrollRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [request]);
  const [pendingProposal, prepare] = useState<{id:string;candidate?:string}>();
  const propose = (id?:string,candidate?:string) => prepare(id ? {id,candidate} : undefined);
  const proposal = request ? undefined : pendingProposal?.id;
  useEffect(() => {
    if (request) propose(undefined);
  }, [request]);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const [more, show] = useState(false);
  const lastActivity = (p: Desk["projects"][number]) => p.log.at(-1)?.at ?? 0;
  const cards = linked.sort(
    (a, b) =>
      Number(b.id === target) - Number(a.id === target) ||
      lastActivity(b) - lastActivity(a),
  );
  const insertBefore =
    cards.length && !target
      ? history.findIndex((m) => m.at > lastActivity(cards[0]))
      : -1;
  const go = (project: string) => {
    visitWork(office, project);
  };
  const text = chat.drafts[id] || "";
  const pending = chat.pending?.person === id ? chat.pending : undefined;
  const waiting = !!pending || history.at(-1)?.state === "Thinking";
  const { duty, status, lookup, report, local, research } = chatIntent(
    text,
    person.role === "Manager",
    desk.localChatOnly || desk.publicPages.sample ? [] : desk.publicPages.urls,
  );
  const using = !!chat.notes[id];
  const choice = chat.notes[id]?.choice;
  const selected =
    using && !local && choice?.person === id && choice.office === office
      ? choice
      : undefined;
  const recall = !local && using;
  const selection = selected
    ? { digest: selected.digest, ids: selected.ids }
    : undefined;
  const disabled =
    (!!selected && (selected.stale || selected.text !== text.trim())) ||
    person.availability.held ||
    ((!!activeBlocked || desk.localChatOnly) && !local) ||
    !!chat.pending ||
    waiting ||
    busy;
  const { scrollRef, contentRef, isAtBottom, scrollToBottom, stopScroll } =
    useStickToBottom({ initial: "instant", resize: "instant" });
  const latest = history.at(-1);
  const follow = status?.mode === "owner" && status.follow;
  const previousTurn = follow ? chat.anchors?.[id] : undefined;
  const contextChanged = follow && previousTurn !== latest?.id;
  const subject = follow && !contextChanged && latest?.targetProject && desk.projects.find(p=>p.id===latest.targetProject);
  const showFromTop = latest?.state === dutySnapshot || !!latest?.targetProject || !!latest?.ranking || !!(latest?.reply && latest.local && rosterLookup(latest.question)==="capacity");
  const awaitingList = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!latest || !showFromTop || latest.id !== awaitingList.current) return;
    stopScroll();
    remember(latest.id + "-" + latest.state);
    const frame = requestAnimationFrame(() => {
      awaitingList.current = undefined;
      const log = scrollRef.current;
      const entry = log?.querySelector(latest.targetProject && workQuery(latest.question,true)?.follow!=="usage" ? ".currentHandoff" : latest.ranking ? "[data-shortlist='latest']" : "[data-shortlist='latest'] .answer");
      if (log && entry)
        log.scrollTop += entry.getBoundingClientRect().top - log.getBoundingClientRect().top - 6;
    });
    return () => cancelAnimationFrame(frame);
  }, [latest?.id, showFromTop]);
  const lastKey = latest?.id + "-" + latest?.state;
  const [seen, remember] = useState(lastKey);
  useEffect(() => remember(lastKey), [id, office]);
  useEffect(() => {
    if (isAtBottom) remember(lastKey);
  }, [isAtBottom, lastKey]);
  const attempt = chat.uncertain[id];
  const recovered = attempt && history.find((m) => m.id === attempt.id);
  const unchanged =
    attempt && attempt.text === text.trim() &&
    attempt.recall === recall &&
    JSON.stringify(attempt.selection) === JSON.stringify(selection);
  const retry = unchanged && !recovered ? attempt : undefined;
  useEffect(() => {
    if (!recovered || !attempt || recovered.state === "Thinking") return;
    if (recovered.reply && unchanged) {
      chat.write(id, "");
      chat.setNotes(id, false);
    }
    chat.recover(id);
  }, [recovered, attempt, id, unchanged]);
  const input = useRef<HTMLTextAreaElement>(null);
  const guard = useRef(false);

  const write = (value: string) => chat.write(id, value, latest?.id);
  const fill = (value: string) => {
    write(value);
    input.current?.focus();
  };
  useEffect(() => {
    if (target && linked.some((p) => p.id === target))
      sessionStorage.removeItem("return-" + office + "-" + id);
  }, [id, history.at(-1)?.id, history.at(-1)?.state, pending]);
  const returned = useRef<HTMLElement>(null);
  const activeReturn = target && cards[0]?.id === target;
  useEffect(() => {
    if (activeReturn)
      returned.current
        ?.querySelector<HTMLElement>("summary:not(.briefSummary), button")
        ?.focus();
  }, [activeReturn, target]);
  const ceoAutonomousChat = person.role === "Manager" && autoStartWork;
  const work = linked.length > 0 && (!ceoAutonomousChat || !!target) && (
    <section className="threadWork" aria-label="Work from this chat">
      <small>
        <ClipboardList size={14} /> Work from this chat · {linked.length}
      </small>
      {cards.length > 1 && (
        <button
          className="messageAction"
          type="button"
          onClick={() => show(!more)}
        >
          {more ? "Show one" : "Show all " + cards.length}
        </button>
      )}
      {(more ? cards : cards.slice(0, 1)).map((p) => {
        const completed =
          p.state === "Complete" && p.acceptedInternally;
        const ceoReviewed = managerReviewed(p);
        const prior = history.find((m) => m.id === p.origin?.message);
        return (
          <article
            className="returnedProject" tabIndex={-1}
            key={p.id}
            ref={target === p.id ? returned : undefined}
          >
            <small>
              {p.checkpointWaiting
                ? "Delivery checkpoint · Needs you"
                : completed
                  ? "Accepted for internal use"
                  : ceoReviewed
                    ? "CEO reviewed"
                    : p.state === "Ready"
                      ? "Ready for your review"
                      : p.ownerPause
                        ? "Paused by you"
                        : p.afterStep
                          ? "Instructions queued"
                          : p.state}{" "}
              · {p.used+(p.quotaWait?.attempts??0)} {p.ongoing?.managerRuns ? "" : "of "+p.limit} runs
            </small>
            <strong>{workTitle(p.goal)}</strong>
            {workTitle(p.goal) !== p.goal && (
              <details>
                <summary className="briefSummary">Full brief</summary>
                <p>{p.goal}</p>
              </details>
            )}
            {p.success && <small>Done when · {p.success}</small>}
            {prior && prior.question !== p.goal && (
              <small>From your message “{prior.question.slice(0, 120)}”</small>
            )}
            {p.state==="Complete" && !completed && <p role="alert">The saved approval no longer matches this result. Check the evidence in Work.</p>}
            {completed ? (
              <>
                {p.summary && <ReplyText text={p.summary} />}
                <details>
                  <summary>View accepted work</summary>
                  {p.websiteSelection && <SharedEvidence receipt={p.websiteSelection}/>}
                  {p.document?.state === "Released" && p.document.page && (
                    <div className="sourceStamp">
                      <small>
                        {p.document.page.sample
                          ? "Offline sample"
                          : "Public page"}{" "}
                        · Static text ·{" "}
                        {p.document.first === p.document.last
                          ? "Line " + p.document.first
                          : "Lines " + p.document.first + "–" + p.document.last}
                        <br />
                        Captured {new Date(
                          p.document.page.at,
                        ).toLocaleString()}{" "}
                        · SHA-256 {p.document.page.hash.slice(0, 12)}…
                      </small>
                      <details>
                        <summary>Source address</summary>
                        <small>{p.document.page.url}</small>
                      </details>
                    </div>
                  )}
                  {p.document?.state === "Released" && !p.document.page && (
                    <div className="sourceStamp">
                      <small>
                        Local file · {p.document.name.replace(/^.*[\\/]/, "")}
                        {p.document.reportMonth
                          ? " · " + p.document.reportMonth
                          : ""}{" "}
                        ·{" "}
                        {p.document.first === p.document.last
                          ? "Line " + p.document.first
                          : "Lines " + p.document.first + "–" + p.document.last}
                        <br />
                        One-use recipient:{" "}
                        {desk.people.find((x) => x.id === p.document!.employee)
                          ?.name || "Former teammate"}{" "}
                        · Approved {new Date(p.document.at).toLocaleString()}
                        <br />
                        Excerpt and private draft removed on release.
                      </small>
                      <details>
                        <summary>Source receipt</summary>
                        <small>
                          File SHA-256 · {p.document.fileHash}
                          <br />
                          Excerpt SHA-256 · {p.document.excerptHash}
                          {p.document.releasedHash && (
                            <>
                              <br />
                              Released text SHA-256 · {p.document.releasedHash}
                            </>
                          )}
                        </small>
                      </details>
                    </div>
                  )}
                  {p.reads?.map((t) => (
                    <details key={t.step}>
                      <summary>{t.question}</summary>
                      <p>{t.result}</p>
                    </details>
                  ))}
                  {p.tickets.map((t) => (
                    <div key={t.id}>
                      <small>
                        {desk.people.find((x) => x.id === t.employee)?.name ||
                          "Former teammate"}{" "}
                        · {t.task === p.goal ? "Reviewed draft" : t.task}
                      </small>
                      {t.output && <DraftText raw={t.output} evidence={p.websiteSelection?.lines} />}
                    </div>
                  ))}
                </details>
              </>
            ) : p.state === "Needs input" ? (
              <p>
                {p.question
                  ? "Use Answer a project question above to continue."
                  : p.reason}
              </p>
            ) : (
              p.state !== "Canceled" &&
              p.state !== "Complete" && (
                <small>
                  {p.checkpointWaiting
                    ? "Review the checkpoint in Work"
                    : p.quotaWait && !p.running && !p.waitingFor && !p.recoveryHeld && !desk.schedulerPaused && desk.budget.reason!=="AI runs paused by owner."
                      ? quotaWaitText(p,desk.budget)
                    : ceoReviewed
                      ? "Completed · CEO reviewed"
                      : p.state === "Ready"
                        ? "Waiting for your decision"
                        : "Next · " +
                          (desk.people.find((x) => x.id === p.actor)?.name ||
                            "Check assignment")}
                </small>
              )
            )}
            <ChatResult p={p} desk={desk} busy={busy || !!chat.pending} send={send} go={()=>go(p.id)}/>
            <button type="button" onClick={() => go(p.id)}>
              {p.state === "Ready" && !ceoReviewed ? "Review in Work" : "Open in Work"} ↗
            </button>
          </article>
        );
      })}
    </section>
  );
  return (
    <div
      className={
        "conversation" +
        (compact ? " compact" : "") +
        (proposal ? " proposing" : request ? " responding" : "")
      }
    >
      {!proposal && (
        <RequestPanel
          office={office}
          person={id}
          desk={desk}
          busy={busy || !!chat.pending}
          send={send}
          go={go}
          selected={request}
          select={selectRequest}
        />
      )}
      {proposal && (
        <ChatProposal
          office={office}
          key={id + "." + proposal}
          desk={desk}
          person={person}
          draft={text}
          candidate={pendingProposal?.candidate}
          message={proposal === "draft" ? undefined : proposal}
          busy={busy}
          send={send}
          hire={() => open(3)}
          close={(project) => {
            propose(undefined);
            if (project) {
              if (proposal === "draft") write("");
              untarget(project);
            } else requestAnimationFrame(() => trigger.current?.focus());
          }}
          advanced={(b) => {
            sessionStorage.setItem("assign-" + office, b.goal);
            sessionStorage.setItem("assign-" + office + "-person", b.employee);
            sessionStorage.setItem(
              "new-" + office,
              JSON.stringify({
                person: id,
                message: proposal === "draft" ? undefined : proposal,
                brief: { success: b.success, due: b.due, limit: b.limit },
              }),
            );
            open(12);
          }}
        />
      )}
      <div
        className="thread"
        ref={scrollRef}
        tabIndex={0}
        role="log"
        aria-label={"Conversation with " + name}
        aria-live="polite"
      >
        <div ref={contentRef} className="threadContent">
          {!history.length && !pending && !linked.length && (
            <div className="suggestions">
              <strong>Chat with {name}</strong>
              <p>
                Ask a question or talk through an idea. Messages stay in this
                chat.
              </p>
              {(person.role === "Manager"
                ? ["What needs my attention?", "How is the team doing?", "What’s scheduled?"]
                : ["What are you working on?", "What do you need from me?", "What’s scheduled?"]
              ).map((q) => (
                <button
                  key={q}
                  type="button"
                  disabled={!!text.trim()}
                  onClick={() => fill(q)}
                >
                  {q}
                </button>
              ))}
            </div>
          )}
          {history.map((m, index) => (
            <Fragment key={m.id}>
              {index === insertBefore && work}
              <div className="exchange" data-shortlist={m === latest && showFromTop ? "latest" : undefined}>
                <strong className="senderLabel">{m.research ? "Website research" : "You"}</strong>
                <div className="question">{m.question}</div>
                {m.state !== "Thinking" && (
                  <>
                    <small className="replyBy">
                      <Face index={person.portrait} />
                      <strong>{name}</strong> ·{" "}
                      {m.state === snapshot &&
                        "Work projects only · Snapshot as of "}
                      {m.reply &&
                      bareGreeting(m.question) &&
                      m.reply.startsWith("Hi! I’m " + name + ". ")
                        ? "Local greeting · "
                        : ""}
                      {new Date(m.at).toLocaleString(undefined, {
                        dateStyle: "short",
                        timeStyle: "short",
                      })}
                    </small>
                    <div className={m.research && m.reply ? "answer researchAnswer" : "answer"}>
                      {m.ranking ? <StaffingAnswer ranking={m.ranking} people={desk.people}
                        locked={!!request||!!busy||!!chat.pending} linked={messages.has(m.id)}
                        assign={(candidate,button)=>{trigger.current=button;propose(m.id,candidate)}}/> : m.research && m.reply ? <ResearchReply reply={m.reply} evidence={m.research.evidence} source={m.question.slice("Research from ".length)}/> : m.research ?
                        <ResearchInterruption state={m.state} original={history.find(t=>t.id===m.research?.origin && !t.research)?.question}
                          restore={fill} disabled={!!text || waiting || !!busy}/> : m.reply ? <ReplyText text={m.reply}/> : (
                        <>
                          No reply · {m.state}{" "}
                          <button
                            type="button"
                            disabled={!!text.trim() || waiting}
                            onClick={() => fill(m.question)}
                          >
                            Copy to draft
                          </button>
                        </>
                      )}
                    </div>
                    <ReplyReceipt turn={m} openRunner={capacity} />
                    {m.research && m.reply && <details className="inquiryPlan"><summary>View selected source lines</summary>{m.research.evidence.map(({line,text})=><p key={line} style={{overflowWrap:"anywhere"}}><strong>[L{line}]</strong> {text}</p>)}</details>}
                    {m.reply && !history.some(t=>t.research?.origin===m.id) && !m.memory.length && !desk.localChatOnly && !desk.publicPages.sample && person.role==="Manager" && !m.question.startsWith("Research from https://") && <ResearchPage blocked={activeBlocked ? String(activeBlocked) : undefined} person={id} turn={m} urls={desk.publicPages.urls} send={send} busy={busy||waiting}/>}
                    {m.state==="Inquiry proposal" && <InquiryProposal key={office+m.id} desk={desk} office={office} manager={id} busy={busy||waiting} send={send}/>}
                    {m.state === "Report suggestion" && (
                      <button
                        className="messageAction"
                        type="button"
                        onClick={() => {
                          sessionStorage.setItem("open-report", office);
                          open(5);
                        }}
                      >
                        Review sales report in Extensions ↗
                      </button>
                    )}
                    {!!m.memory?.length && (
                      <MemoryReceipt
                        key={[office, id, m.id, ...m.memory].join(":")}
                        office={office}
                        person={id}
                        message={m.id}
                        statuses={m.memory}
                      />
                    )}
                    {m.state === dutySnapshot && m===latest && (
                      <ScheduleLinks key={m.id} rows={matchingDuties(desk.dutyRows,m.question,person)} visit={row=>{
                        window.history.pushState(null,"",workspacePath(office,16)+"?"+new URLSearchParams({person:row.person,review:row.kind}));
                        window.dispatchEvent(new PopStateEvent("popstate"));
                      }}/>
                    )}
                    {m.state === snapshot && (
                      <WorkSnapshot
                        inspectHold={(target) => {
                          if (target === "Runner") capacity();
                          else if (target === "Team") open(3);
                          else window.dispatchEvent(new CustomEvent("companyos:inspect-controls", {detail:office}));
                        }}
                        desk={desk}
                        person={person}
                        question={m.question}
                        target={m.targetProject}
                        latest={m === latest}
                        locked={!!request || !!proposal || !!chat.pending || busy}
                        refresh={() => send()}
                        review={(token, source) => {
                          reviewTrigger.current = source;
                          selectRequest(token);
                        }}
                        go={go}
                      />
                    )}
                    {m === latest && m.state === snapshot && person.role === "Manager" &&
                      workQuery(m.question, true)?.mode === "attention" &&
                      <OwnerBrief key={office + m.id} office={office} />}
                    {m.reply &&
                      m.state === "Answered" &&
                      person.role !== "Reviewer" &&
                      !bareGreeting(m.question) &&
                      !(m.local && rosterLookup(m.question)==="capacity") &&
                      (messages.has(m.id) ? (() => {
                        const linkedProject = messages.get(m.id)!;
                        const statusLabel =
                          linkedProject.state === "Complete"
                            ? "Completed"
                            : managerReviewed(linkedProject)
                              ? "CEO reviewed"
                              : linkedProject.state === "Needs input"
                                ? "Needs attention"
                                : linkedProject.state === "Ready"
                                  ? "Ready for review"
                                  : linkedProject.state === "Canceled"
                                    ? "Canceled"
                                    : "In progress";
                        return (
                          <button
                            type="button"
                            className="messageAction"
                            onClick={() => go(linkedProject.id)}
                          >
                            {ceoAutonomousChat
                              ? `Delegated · ${statusLabel} ↗`
                              : "View linked project ↗"}
                          </button>
                        );
                      })() : !ceoAutonomousChat ? (
                        <button
                          type="button"
                          className="messageAction"
                          disabled={!!request || busy || !!chat.pending}
                          onClick={(e) => {
                            trigger.current = e.currentTarget;
                            propose(m.id);
                          }}
                        >
                          Turn into work
                        </button>
                      ) : null)}
                  </>
                )}
              </div>
            </Fragment>
          ))}
          {insertBefore < 0 && work}
          {pending && !history.some((m) => m.id === pending.id) && (
            <div className="question">{pending.text}</div>
          )}
          {waiting && (
            <div className="replying" role="status">
              <i />
              {name} is replying…
            </div>
          )}
        </div>
      </div>
      {!isAtBottom && (
        <button
          type="button"
          className="jumpLatest"
          onClick={() => {
            void scrollToBottom("instant");
            scrollRef.current?.focus({ preventScroll: true });
          }}
        >
          <ArrowDown size={14} />
          {seen !== lastKey && latest?.reply ? "New reply · " : ""}Jump to
          latest
        </button>
      )}
      {recovery}
      {chat.rejected[id] && !pending && (
        <small role="alert" className="deliveryIssue">
          Message declined. {chat.rejected[id]} Your draft is saved here.
        </small>
      )}
      {attempt && !recovered && !pending && (
        <small role="alert" className="deliveryIssue">
          {retry
            ? "We couldn’t confirm delivery. Retry checks for the original before sending again."
            : "An earlier message is unconfirmed. Changing the message or its notes starts a new message."}
        </small>
      )}
      {chat.pending && !pending && (
        <small role="status">
          Waiting for{" "}
          {desk.people.find((p) => p.id === chat.pending?.person)?.name ??
            "another teammate"}
          . You can draft a message here.
        </small>
      )}
      {person.availability.held ? (
        <div className="chatLimit" role="status">
          {name} is paused. Resume in Team to send messages.
        </div>
      ) : desk.localChatOnly ? (
        <div className="chatLimit" role="status" id="chat-limit">
          {local
            ? "Local reply · No AI run"
            : person.role === "Manager"
              ? "Sample office · AI is off. Try “Team status” or “Weekly sales review”."
              : "Sample office · AI is off. Try “Hi”."}
          {!text && !waiting && person.role==="Manager" && <button type="button" className="messageAction" onClick={()=>fill("Review new inquiries during office hours and give me a Friday summary.")}>Try inquiry reviews</button>}
        </div>
      ) : (
        activeBlocked && (
          <div className="chatLimit" role="status" id="chat-limit">
            AI replies paused · {activeBlocked}{" "}
            {local && "This can be answered locally. "}
            {activeNextCheck > 0 && (
              <>Next check {new Date(activeNextCheck).toLocaleString()}. </>
            )}
            <button type="button" onClick={capacity}>
              View limits ↗
            </button>
          </div>
        )
      )}
      {report && (
        <small role="status">
          Preview a report · Nothing will be scheduled
        </small>
      )}
      {duty && <small role="status">{person.role==="Manager"?"Team":"Personal"} reports and heartbeats · No AI runs or changes</small>}
      {status && (
        <small role="status">
          {follow ? (subject ? "Project · "+subject.goal.slice(0,70) : contextChanged ? "Chat changed. Name the project again" : "Name a project first") : status.mode === "attention" ? "Projects and local reviews" : "Work projects only"} · No AI runs or saved notes
        </small>
      )}
      {research && <small role="status">Review the website first · No AI usage until you approve</small>}
      {lookup && (
        <small role="status">Team lookup · No AI runs or assignments</small>
      )}
      {compact && request && (
        <small className="reviewChatHint">
          Messages stay in chat. Close the request to plan a task.
        </small>
      )}
      <form
        key={id}
        className="composer"
        onSubmit={async (e) => {
          e.preventDefault();
          if (disabled || !text.trim() || guard.current) return;
          const originalField = input.current;
          guard.current = true;
          untarget(null);
          void scrollToBottom("instant");
          const request = {
            id: retry?.id ?? crypto.randomUUID(),
            person: id,
            previousTurn: retry ? retry.previousTurn : previousTurn,
            text: text.trim(),
            recall,
            selection,
            ...(person.role === "Manager" && !desk.localChatOnly
              ? { autoStart: autoStartWork }
              : {}),
          };
          awaitingList.current = duty || lookup || status?.mode === "owner" ? request.id : undefined;
          chat.mark(request);
          write("");
          try {
            const result = await send({
              ...request,
              kind: "ask",
            });
            const receipt = result?.people
              .find((x) => x.id === id)
              ?.history.find((m) => m.id === request.id);
            chat.recover(id, receipt ? undefined : request);
            if (!receipt?.reply && receipt?.state !== "Thinking") write(text);
            else chat.setNotes(id, false);
          } catch (error) {
            write(text);
            if (error instanceof ChatRejection) {
              if (selected && error.message === staleNotes)
                chat.setNotes(id, true, { ...selected, stale: true });
              chat.recover(id, undefined, error.message);
            } else chat.recover(id, request);
          } finally {
            chat.finish(request.id);
            guard.current = false;
            const field = input.current;
            if (
              field &&
              field === originalField &&
              field.isConnected &&
              field.getClientRects().length &&
              (document.activeElement === document.body ||
                field.form?.contains(document.activeElement))
            )
              field.focus({ preventScroll: true });
          }
        }}
      >
        <textarea
          ref={input}
          aria-label={compact ? "Message " + name : "Message"}
          placeholder={"Message " + name + "…"}
          value={text}
          maxLength={1500}
          readOnly={!!pending}
          onChange={(e) => write(e.target.value)}
          onKeyDown={(e) => {
            if (
              e.key === "Enter" &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing &&
              (!matchMedia("(pointer: coarse)").matches ||
                e.ctrlKey ||
                e.metaKey)
            ) {
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            }
          }}
        />
        {using && !local && !pending && (
          <RecallReview
            key={JSON.stringify([office, id, text])}
            office={office}
            text={text.trim()}
            name={name}
            person={id}
            choice={selected}
            save={(value) => chat.setNotes(id, true, value)}
          />
        )}
        <div>
          <label>
            <input
              type="checkbox"
              name="recall"
              checked={using}
              disabled={!!pending}
              onChange={(e) => chat.setNotes(id, e.target.checked)}
            />
            Use saved notes
          </label>
          {person.role === "Manager" && !desk.localChatOnly && !request && (
            <label title="Let CEO automatically start internal projects in Work when you ask for action in chat">
              <input
                type="checkbox"
                name="autoStartWork"
                checked={autoStartWork}
                disabled={!!pending}
                onChange={(e) => {
                  const next = e.target.checked;
                  setAutoStartWork(next);
                  try {
                    localStorage.setItem(autoStartKey, next ? "1" : "0");
                  } catch {}
                }}
              />
              Auto-start work
            </label>
          )}
          {!request && person.role !== "Reviewer" && (
            <button
              className="planTask"
              type="button"
              disabled={busy || !!chat.pending || waiting}
              onClick={(e) => {
                trigger.current = e.currentTarget;
                propose("draft");
              }}
            >
              <ClipboardList size={14} />
              Plan a task
            </button>
          )}
          <button
            type="submit"
            aria-describedby={
              blocked || desk.localChatOnly ? "chat-limit" : undefined
            }
            disabled={disabled || !text.trim()}
            title={
              local
                ? "Answer locally without an AI run"
                : usesAgy
                  ? "Send one message using one AGY run"
                  : "Send one message using one Codex run"
            }
          >
            <Send size={15} /> {retry ? "Retry" : "Send"}
          </button>
        </div>
      </form>
    </div>
  );
}
