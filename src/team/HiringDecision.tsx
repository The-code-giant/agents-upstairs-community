import { DepartmentBoard } from "./DepartmentBoard";
import { api } from "../api";
import type { Office } from "../contracts";
import { useRef, useEffect, useState } from "react";
import {
  ArrowLeft,
  Users,
  Lock,
  CalendarDays,
  Cpu,
  Check,
  Pencil,
} from "lucide-react";
import type { OfficeService } from "../../server/operations/officeService";
import type { Seat } from "../../server/team/organization";
import { Face } from "../office/Face";
import { starter } from "./roleGuide";
import { skills, presets } from "./specialties";
import "./hiringDecision.css";
type Desk = ReturnType<OfficeService["view"]>;

export function HiringDecision({
  office,
  request,
  data,
  rows,
  paths,
  approve,
  label,
  edit,
  keep,
  busy,
  error,
}: {
  office: Office;
  request: string;
  data: Desk;
  rows: Seat[];
  paths: Map<string, string[]>;
  approve: (ticket: string) => Promise<void>;
  label: string;
  edit: (index: number) => void;
  keep: () => void;
  busy: boolean;
  error: string;
}) {
  const [approval, authorize] = useState<{
    ticket: string;
    expires: number;
    request: string;
  }>();
  const [problem, warn] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    authorize(undefined);
    warn("");
    void (async () => {
      try {
        const response = await api("/api/" + office + "/desk", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            kind: "reviewStructure",
            proposal: JSON.parse(request),
          }),
        });
        if (response.status === 403)
          throw Error(
            "You don’t have permission to review this team. Keep your draft and ask the office owner for access.",
          );
        if (!response.ok)
          throw Error(
            (await response.text()).trim() ||
              "Could not review this proposal. Keep your draft and try again.",
          );
        const { ticket, expires } = await response.json();
        if (controller.signal.aborted) return;
        if (typeof ticket !== "string" || !Number.isFinite(expires))
          throw Error("Reload the app before reviewing this team.");
        if (expires <= Date.now())
          throw Error("This review expired. Your draft is still here.");
        authorize({ ticket, expires, request });
        timer = window.setTimeout(
          () => warn("This review expired. Your draft is still here."),
          Math.max(0, expires - Date.now()),
        );
      } catch (err) {
        if (!controller.signal.aborted) warn((err as Error).message);
      }
    })();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [office, request]);
  const issue = error || problem;
  const first = data.seats.length;
  const hires = rows.slice(first);
  const [index, select] = useState(0);
  const seat = hires[index];
  const [projected, preview] = useState(true);
  const [showChart, toggleChart] = useState(false);
  const consent = useRef<HTMLHeadingElement>(null);
  const before = data.people.length + data.temporarySeats;
  const after = before + hires.length;
  const changed = rows
    .slice(0, first)
    .filter(
      (s, i) =>
        s.department !== data.seats[i].department ||
        s.lead !== data.seats[i].lead ||
        s.specialty !== data.seats[i].specialty,
    );
  const requests = hires.flatMap((s) => s.requests ?? []);
  const heading = useRef<HTMLHeadingElement>(null);
  const failure = useRef<HTMLParagraphElement>(null);
  const submitting = useRef(false);
  useEffect(() => {
    heading.current?.focus();
    window.scrollTo(0, 0);
  }, []);
  useEffect(() => {
    if (issue) failure.current?.focus();
  }, [issue]);
  const role = seat?.role ?? "Researcher";
  const profile = seat && (seat.hire ?? starter(role, seat.specialty));
  const names = profile && [
    ...new Set([
      ...skills({ role, specialty: seat.specialty }),
      ...profile.packs.flatMap((k) => presets[k as keyof typeof presets] ?? []),
    ]),
  ];
  const settings = seat?.settings;
  const back = () => edit(seat ? first + index : 0);
  function focusHire(i: number) {
    select(i);
    preview(true);
    toggleChart(false);
    requestAnimationFrame(() => {
      heading.current?.focus();
      heading.current?.scrollIntoView({ block: "start" });
    });
  }
  return (
    <div
      className={"workspace hiringDecision" + (seat ? " withProposal" : "")}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !busy) {
          e.preventDefault();
          back();
        }
      }}
    >
      {seat && (
        <button
          className="compareMobile"
          aria-expanded={showChart}
          aria-controls="reviewChart"
          onClick={() => toggleChart(!showChart)}
        >
          {showChart ? "Hide team comparison" : "Compare teams"}
        </button>
      )}
      {seat && (
        <aside
          id="reviewChart"
          aria-label="Team comparison"
          className={"reviewCanvas" + (showChart ? " expanded" : "")}
        >
          <div className="compareBar">
            <h2>Team canvas</h2>
            <div role="group" aria-label="Compare team">
              <button aria-pressed={!projected} onClick={() => preview(false)}>
                Current
              </button>
              <button aria-pressed={projected} onClick={() => preview(true)}>
                Proposed
              </button>
            </div>
          </div>
          <p className="comparisonStatus" role="status">
            {projected
              ? "Preview only · " +
                hires.length +
                " proposed " +
                (hires.length === 1 ? "hire" : "hires")
              : "Current team · No changes applied"}
          </p>
          <DepartmentBoard
            key={projected ? index : "current"}
            data={data}
            rows={projected ? rows : data.seats}
            proposed={projected ? { index, select: focusHire } : undefined}
          />
        </aside>
      )}
      <div className="decisionPanel">
        <button disabled={busy} onClick={back}>
          <ArrowLeft /> Edit proposal
        </button>
        <h2 tabIndex={-1} ref={heading}>
          {hires.length === 1
            ? "Review hire"
            : hires.length
              ? "Review " + hires.length + " hires"
              : "Review team changes"}
        </h2>
        {hires.length > 1 && (
          <label className="reviewPick">
            Inspect a hire
            <select
              value={index}
              onChange={(e) => {
                select(Number(e.target.value));
                preview(true);
              }}
            >
              {hires.map((s, i) => (
                <option key={i} value={i}>
                  {i + 1}. {s.name} · {s.specialty}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="hireGrid">
          {seat && profile && (
            <>
              <div className="hireBio">
                <Face index={data.people.length + data.former.length + index} />
                <h3>{seat.name}</h3>
                <strong>
                  {seat.specialty} · {seat.department || "No department"}
                </strong>
                <button
                  className="jumpConsent"
                  onClick={() => {
                    consent.current?.focus();
                    consent.current?.scrollIntoView({ block: "start" });
                  }}
                >
                  Check seats and access ↓
                </button>
                <p>{profile.remit}</p>
                <h4>Communication style</h4>
                <p>{profile.voice}</p>
              </div>
              <section>
                <h3>Role &amp; reporting</h3>
                <dl>
                  <dt>Department</dt>
                  <dd>{seat.department || "None"}</dd>
                  <dt>Reports to</dt>
                  <dd>{paths.get(seat.name.trim())?.join(" → ")}</dd>
                  <dt>Assignment</dt>
                  <dd>
                    {role === "Reviewer"
                      ? "Independent review"
                      : "Internal drafts"}
                  </dd>
                </dl>
                <p>{profile.deliverable}</p>
                <h4>Starting skills</h4>
                <ul>
                  {names?.map((n) => (
                    <li key={n}>
                      <Check />
                      {n}
                    </li>
                  ))}
                </ul>
                <h4>Working preferences</h4>
                <dl>
                  <dt>Model</dt>
                  <dd>
                    {settings?.model && settings.model !== "default"
                      ? settings.model
                      : "Codex default"}
                  </dd>
                  <dt>Effort</dt>
                  <dd>{settings?.effort || "low"}</dd>
                  <dt>Priority</dt>
                  <dd>{settings?.priority || "normal"}</dd>
                </dl>
                <button disabled={busy} onClick={back}>
                  <Pencil /> Edit {seat.name}
                </button>
              </section>
            </>
          )}
          {(!seat || changed.length > 0 || hires.length > 1) && (
            <section className="hireChanges">
              <h3>All proposed changes</h3>
              {rows.map((s, i) =>
                i >= first || changed.includes(s) ? (
                  <div key={i}>
                    <strong>
                      {s.name} · {i >= first ? "New hire" : "Existing employee"}
                    </strong>
                    <p>
                      {s.specialty} · {s.department || "No department"} ·
                      Reports to {s.lead}
                    </p>
                    {i >= first && (
                      <button
                        disabled={busy}
                        onClick={() => focusHire(i - first)}
                      >
                        Inspect {s.name}
                      </button>
                    )}
                  </div>
                ) : null,
              )}
              {!changed.length && !hires.length && (
                <p>No changes to approve.</p>
              )}
            </section>
          )}
          <section className="hireConsent">
            <h3 ref={consent} tabIndex={-1}>
              Before you approve
            </h3>
            <div>
              <Users />
              <strong>Seats in use</strong>
              <p>
                {before} → {after} seats
                {data.temporarySeats
                  ? " including " + data.temporarySeats + " temporary"
                  : ""}
              </p>
              {after > data.teamLimit && (
                <p>
                  Approval raises your seat limit from {data.teamLimit} to{" "}
                  {after}.
                </p>
              )}
              {!!hires.length && <p>New hires stay until you remove them.</p>}
            </div>
            <div>
              <Lock />
              <strong>Access</strong>
              <p>No extra permissions granted.</p>
              {hires.map((s, i) =>
                s.requests?.length ? (
                  <p key={i}>
                    {s.name} requested{" "}
                    {s.requests
                      .map(
                        (r) =>
                          data.access.choices.find(
                            (c) => c.id === r.id && c.revision === r.revision,
                          )?.title || "Needs review",
                      )
                      .join(", ")}
                    . Review separately in Extensions.
                  </p>
                ) : null,
              )}
              {!requests.length && <p>No tools requested.</p>}
            </div>
            <div>
              <CalendarDays />
              <strong>Schedules</strong>
              <p>No schedules start on approval.</p>
            </div>
            <div>
              <Cpu />
              <strong>0 AI runs to approve</strong>
              <p>
                Future work uses the shared office allowance. Usage depends on
                the assignment.
              </p>
            </div>
            {issue ? (
              <>
                <p
                  tabIndex={-1}
                  ref={failure}
                  role={error ? "alert" : "status"}
                >
                  {issue}
                </p>
                <button disabled={busy} onClick={back}>
                  Review again
                </button>
              </>
            ) : approval?.request === request ? (
              <>
                <p>
                  <small>
                    Review valid until{" "}
                    {new Date(approval.expires).toLocaleTimeString()}.
                  </small>
                </p>
                <button
                  className="btn"
                  disabled={busy || (!hires.length && !changed.length)}
                  onClick={async () => {
                    if (submitting.current) return;
                    submitting.current = true;
                    try {
                      await approve(approval.ticket);
                    } finally {
                      submitting.current = false;
                    }
                  }}
                >
                  {busy ? "Saving…" : label}
                </button>
              </>
            ) : (
              <p role="status">Checking this proposal…</p>
            )}
            <button disabled={busy} onClick={keep}>
              Keep as draft
            </button>
            <small>Drafts stay in this browser tab.</small>
          </section>
        </div>
      </div>
    </div>
  );
}
