import { ReplyText } from "../research/ReplyMarkdown";
import { DraftText } from "./DraftText";
import { SharedEvidence } from "../research/SharedEvidence";
import { MonthlyChart } from "../reports/MonthlyChart";
import { useState, type CSSProperties } from "react";
import { ChevronDown, FileText, ShieldCheck, GripVertical, UserRound, Check, AlertCircle, Clock3 } from "lucide-react";
import { Face } from "../office/Face";
import type { WorkProject } from "./taskHandoff";
import type { OfficeService } from "../../server/operations/officeService";
import "./workReview.css";
type Desk = ReturnType<OfficeService["view"]>;

export function workTitle(text: string) {
  const proposalMatch = text
    .trim()
    .match(
      /^(?:Draft a tailored client proposal and scoping brief for|Proposal for)\s+(.+?)\s*\(([^)]+)\)/i,
    );
  if (proposalMatch) {
    const label = `Proposal · ${proposalMatch[1].trim()}`;
    if (label.length <= 64) return label;
    return (
      Array.from(label)
        .slice(0, 60)
        .join("")
        .replace(/\s+\S*$/, "") + "…"
    );
  }
  const line = text.trim().split(/\n|(?<=[.!?])\s+/)[0];
  const short = line.length >= 16 ? line : text.trim();
  if (short.length <= 64) return short;
  return (
    Array.from(short)
      .slice(0, 60)
      .join("")
      .replace(/\s+\S*$/, "") + "…"
  );
}
export function projectTitle(p: WorkProject) {
  return p.ongoing
    ? p.tickets[0]?.task || `Assignment ${p.ongoing.slot}`
    : p.goal;
}

export function ProjectTitle({
  p,
  data,
  status,
}: {
  p: WorkProject;
  data: Pick<Desk, "people">;
  status: string;
}) {
  const manager = data.people.find((e) => e.id === p.manager);
  const title = workTitle(projectTitle(p));
  return (
    <>
      <h2>{title}</h2>
      <div className="reviewOwner">
        Project owner {manager && <Face index={manager.portrait} />}
        <b>{manager?.name ?? "Former manager"}</b>
        <span
          className="projectState"
          data-ready={status === "CEO reviewed" || (status === "Ready" && !!p.reviewDigest)}
        >
          {status}
        </span>
        {p.due && <span>Target {p.due}</span>}
        {title !== p.goal && (
          <details>
            <summary>Full brief</summary>
            <p>{p.goal}</p>
          </details>
        )}
      </div>
    </>
  );
}

export function Findings({
  p,
  i,
  data,
}: {
  p: WorkProject;
  i: number;
  data: Pick<Desk, "people">;
}) {
  const task = p.tickets[i],
    proof = p.comparisons[i],
    latest = proof.versions.at(-1);
  const author = latest && proof.current ? p.log[latest.entry] : undefined;
  const person = author && data.people.find((e) => e.id === author.person);
  const by =
    author?.person === "Owner"
      ? "You"
      : author?.actorName || person?.name || "Author unavailable";
  const reviewed =
    !!author &&
    proof.valid &&
    proof.chainCurrent &&
    !p.memory.stale &&
    p.state !== "Canceled" &&
    (p.state !== "Complete" || p.acceptedInternally) &&
    (p.state !== "Ready" || !!p.reviewDigest);
  const finding = reviewed && latest ? latest.findings.at(-1) : undefined;
  const review = finding === undefined ? undefined : p.log[finding];
  const source =
    reviewed && p.document?.state === "Released" ? p.document : undefined;
  const status = reviewed
    ? "Reviewed"
    : !author || p.memory.stale || !proof.bound || task.accepted
      ? "Check evidence"
      : latest?.findings.some((n) => p.log[n].returned)
        ? "Changes requested"
        : "Awaiting review";
  const isProposal = /\bproposal\b/i.test(p.goal);
  const isBuild =
    !isProposal &&
    /\b(?:web app|mobile app|internal app|dashboard|calculator|portal|crm)\b/i.test(
      p.goal,
    ) &&
    !/\b(?:audit|research|review customer|competitor)\b/i.test(p.goal);
  const noun = isProposal
    ? "proposal"
    : isBuild
      ? "deliverable"
      : "findings";
  const sectionLabel = isProposal
    ? "Proposal"
    : isBuild
      ? "Deliverable"
      : "Findings";
  return (
    <>
      <h3>
        {!author
          ? "Saved draft"
          : by === "You"
            ? "Review your " + noun
            : "Review " + by + "’s " + noun}
      </h3>
      <div className="reviewAuthor">
        {person ? <Face index={person.portrait} /> : <UserRound size={32} />}
        <div>
          <strong>{by}</strong>
          {person && <small>{person.specialty || person.role}</small>}
          <small>
            {author ? <time dateTime={new Date(author.at).toISOString()} title={new Date(author.at).toLocaleString()}>
              Submitted {new Date(author.at).toLocaleString(undefined, {month:"short", day:"numeric", year:"numeric", hour:"numeric", minute:"2-digit"})}
            </time> : "No matching draft record"}
          </small>
        </div>
        <span data-valid={reviewed}>
          {reviewed ? <Check aria-hidden size={15}/> : status === "Awaiting review" ? <Clock3 aria-hidden size={15}/> : <AlertCircle aria-hidden size={15}/>}
          {status}
        </span>
      </div>
      <h4>
        {author
          ? sectionLabel + " · Draft " + proof.versions.length
          : "Saved text"}
      </h4>
      <div className="workOutput">
        {task.output && (
          <DraftText key={latest?.hash} raw={task.output} evidence={p.websiteSelection?.lines} />
        )}
      </div>
      {p.websiteSelection && <SharedEvidence receipt={p.websiteSelection}/>}
      <MonthlyChart project={p} index={i} />
      {review && (
        <div className="reviewFinding">
          <b>
            {review.actorName ||
              data.people.find((e) => e.id === review.person)?.name ||
              "Reviewer"}{" "}
            · Review
          </b>
          {review.text && <ReplyText text={review.text} />}
        </div>
      )}
      {author && latest && (
        <details className="reviewSource">
          <summary>
            <b>Evidence</b>
            <span><FileText aria-hidden size={16} />
            {source
              ? source.page
                ? source.page.url
                : source.name
              : reviewed && p.attachment
                ? "Project reference"
                : "Draft record"}</span>
            <ChevronDown aria-hidden size={17} />
          </summary>
          <p>Submitted at <time dateTime={new Date(author.at).toISOString()}>{new Date(author.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "long" })}</time></p>
          <p>Draft SHA-256 · {latest.hash}</p>
          {author.revision !== undefined && (
            <small>Recorded at revision {author.revision}</small>
          )}
          {reviewed && task.dependsOn && (
            <p>
              Uses task{" "}
              {p.tickets.findIndex((t) => t.id === task.dependsOn) + 1}
            </p>
          )}
          {source && (
            <p>
              Released project source · {source.page?.url ?? source.name} ·
              Lines {source.first}–{source.last}
            </p>
          )}
          {reviewed && !p.websiteSelection && p.attachment && (
            <p>Project reference · {p.attachment}</p>
          )}
          {!reviewed && (
            <p>Check the draft and its review before relying on this result.</p>
          )}
        </details>
      )}
    </>
  );
}

export function ScopeLabel({ p }: { p: WorkProject }) {
  return (
    <div className="scopeLabel">
      <ShieldCheck size={17} />
      <div>
        <b>
          Entire project · {p.tickets.length}{" "}
          {p.tickets.length === 1 ? "task" : "tasks"} · Revision {p.revision}
        </b>
        <small>Internal only. No email or publishing.</small>
      </div>
    </div>
  );
}

const clamp = (v: number) => Math.min(60, Math.max(45, Math.round(v)));
export function useReviewWidth(practice = false) {
  const key = "work-review-split-v1";
  const [width, set] = useState(() => {
    try {
      if (practice) return 55;
      const n = Number(localStorage.getItem(key));
      return n >= 45 && n <= 60 ? clamp(n) : 55;
    } catch {
      return 55;
    }
  });
  function change(n: number, save = true) {
    const value = clamp(n);
    set(value);
    if (save && !practice)
      try {
        localStorage.setItem(key, String(value));
      } catch {}
  }
  return {
    style: { "--task-width": width + "%" } as CSSProperties,
    divider: (
      <div
        className="reviewDivider"
        role="separator"
        aria-orientation="vertical"
        aria-label="Task list width"
        aria-valuemin={45}
        aria-valuemax={60}
        aria-valuenow={width}
        aria-valuetext={width + " percent"}
        tabIndex={0}
        onKeyDown={(e) => {
          const target = (
            {
              ArrowLeft: width - 1,
              ArrowRight: width + 1,
              Home: 45,
              End: 60,
              Enter: 55,
            } as Record<string, number>
          )[e.key];
          if (typeof target === "number") {
            e.preventDefault();
            change(target);
          }
        }}
        onDoubleClick={() => change(55)}
        onPointerDown={(e) => {
          if (e.button === 0) e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
          const box = e.currentTarget.parentElement!.getBoundingClientRect();
          change((100 * (e.clientX - box.left)) / box.width, false);
        }}
        onLostPointerCapture={() => change(width)}
      >
        <GripVertical size={15} />
      </div>
    ),
  };
}
