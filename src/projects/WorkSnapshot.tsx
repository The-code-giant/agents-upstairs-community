import { useRef, useState } from "react";
import type { OfficeService } from "../../server/operations/officeService";
import { handoff } from "./taskHandoff";
import { Face } from "../office/Face";
import { requestsFor, requestToken } from "./ProjectRequests";
import { normalize, workReport, workQuery } from "./workLookup";
type Desk = ReturnType<OfficeService["view"]>;
export function WorkSnapshot({
  desk,
  person,
  question,
  target,
  go,
  latest,
  locked,
  refresh,
  inspectHold,
  review,
}: {
  desk: Desk;
  person: Desk["people"][number];
  question: string;
  target?: string | null;
  go: (id: string) => void;
  latest: boolean;
  locked: boolean;
  inspectHold: (target: "Team" | "Runner" | "Run controls") => void;
  refresh: () => Promise<Desk | undefined>;
  review: (token: string, source: HTMLButtonElement) => void;
}) {
  const [expanded, show] = useState(false);
  const [limit, more] = useState(6);
  const [checking, check] = useState(false);
  const [error, warn] = useState("");
  const inFlight = useRef(false);
  const q = workQuery(question, person.role === "Manager");
  if (!q || (q.follow && !target)) return null;
  const pinned =
    q.mode === "owner" && target
      ? desk.projects.find((p) => p.id === target)
      : undefined;
  const direct =
    latest && (q.mode === "attention" || q.mode === "needs" || !!pinned);
  const name = (id: string) =>
    desk.people.find((p) => p.id === id)?.name ?? "Check staffing";
  const index = pinned ? pinned.tickets.length - 1 : -1;
  const current =
    pinned && index >= 0 && latest
      ? handoff(pinned, index, name, desk.budget.reason || "")
      : undefined;
  const closed =
    pinned && (pinned.state === "Canceled" || pinned.state === "Complete");
  const matches =
    q.mode === "owner" && target && !pinned
      ? []
      : expanded || direct
        ? workReport(
            pinned ? { mode: "owner", title: normalize(pinned.goal) } : q,
            person,
            desk.people,
            pinned ? [pinned] : desk.projects,
            Date.now(),
            { reason: desk.budget.reason, paused: desk.schedulerPaused, nextCheck: desk.budget.nextCheck },
          )
        : [];
  const destination = matches[0]?.inspect;
  const requests = direct
    ? desk.projects.filter((p) => requestsFor(p, person.id))
    : [];
  const byId = new Map(requests.map((p) => [p.id, p]));
  const ordered = matches.flatMap((row) => byId.get(row.id) ?? []);
  async function inspect(token: string, source: HTMLButtonElement) {
    if (inFlight.current || locked) return;
    inFlight.current = true;
    check(true);
    warn("");
    try {
      const fresh = await refresh();
      if (!fresh) throw Error();
      if (
        !fresh.projects.some(
          (p) => requestToken(p) === token && requestsFor(p, person.id),
        )
      ) {
        warn(
          "That request changed or closed. Check the current list before choosing again.",
        );
        return;
      }
      if (source.isConnected && !source.closest(".responding,.proposing"))
        review(token, source);
    } catch {
      warn("Couldn’t check this request. Try again when connected.");
    } finally {
      check(false);
      inFlight.current = false;
    }
  }
  return (
    <>
      {latest && q.mode === "owner" && target && !pinned && (
        <p role="status">The original project is no longer available.</p>
      )}
      {latest && pinned && (
        <div className="currentHandoff">
          <button
            type="button"
            aria-label={"Open project " + pinned.goal}
            onClick={() => go(pinned.id)}
          >
            {pinned.goal} ↗
          </button>
          <small>
            Current ·{" "}
            {closed
              ? pinned.state
              : desk.schedulerPaused
                ? "Office paused"
                : pinned.state}{" "}
            · {pinned.used+(pinned.quotaWait?.attempts??0)} of {pinned.limit} runs used
          </small>
          {person.id === pinned.manager && person.role === "Manager" &&
            pinned.state !== "Canceled" && !!pinned.reads?.length &&
            pinned.readStatus?.length === pinned.reads.length &&
            !pinned.readStatus.some(r => r.state === "Evidence changed") && (
            <details className="readerBrief" key={pinned.id + question} open={q.follow === "reports"}>
              <summary>Reader reports · {pinned.readStatus.filter(r => r.output).length} of {pinned.reads.length}</summary>
              {pinned.reads.map((t,i) => {
                const result = pinned.readStatus![i];
                return <div key={t.step}>
                  <strong>{name(t.employee)}</strong> · {result.state}
                  <small>{t.question}</small>
                  {result.output && <p>{result.output}</p>}
                </div>;
              })}
            </details>
          )}
          {current && (
            <span>
              Task {index + 1} · {current.evidence}
            </span>
          )}
          {!closed && (
            <span>
              {pinned.state === "Needs input" || matches[0]?.owner || matches[0]?.wait || !current
                ? matches[0]?.step
                : current.next}
            </span>
          )}
          {destination && (
            <button type="button" disabled={locked} onClick={() => inspectHold(destination)}>
              Open {destination} ↗
            </button>
          )}
        </div>
      )}
      {direct && (ordered.length > 0 || checking || error) && (
        <div className="inlineRequests">
          {ordered.length > 0 && <strong>Waiting for you now</strong>}
          {ordered.slice(0, 3).map((p) => {
            const actor = desk.people.find((e) => e.id === p.actor);
            return (
              <button
                type="button"
                key={requestToken(p)}
                disabled={locked || checking}
                onClick={(e) => void inspect(requestToken(p), e.currentTarget)}
              >
                {actor && <Face index={actor.portrait} />}
                <span>{p.goal}</span>
                <small>
                  {actor?.name ?? "Check staffing"} · #{p.id.slice(0, 8)}
                </small>
                <b>
                  {p.question?.reportMonth
                    ? "Review report request"
                    : p.question
                      ? "Review question"
                      : "Review sharing"}{" "}
                  →
                </b>
              </button>
            );
          })}
          {ordered.length > 3 && (
            <button
              type="button"
              disabled={locked || checking}
              onClick={(e) => review("list", e.currentTarget)}
            >
              See all {ordered.length} requests
            </button>
          )}
          {checking && (
            <small role="status">Checking the latest request…</small>
          )}
          {error && <small role="alert">{error}</small>}
        </div>
      )}
      {!(latest && pinned) && (
        <details
          className="workSnapshot"
          onToggle={(e) => show(e.currentTarget.open)}
        >
          <summary>Check current projects</summary>
          {expanded && (
            <>
              <small>
                Work projects only · excludes goals, sales and workflows
              </small>
              {!matches.length && (
                <p role="status">
                  No current matches. The earlier reply is a snapshot.
                </p>
              )}
              {matches.slice(0, limit).map((r) => (
                <button type="button" key={r.id} onClick={() => go(r.id)}>
                  <strong>{r.goal} ↗</strong>
                  <span>{r.step}</span>
                  <small>
                    Coordinator · {r.manager}
                    {r.due &&
                      " · " + (r.targetLate ? "Overdue " : "Due ") + r.due}{" "}
                    · #{r.id.slice(0, 8)}
                  </small>
                </button>
              ))}
              {matches.length > limit && (
                <button type="button" onClick={() => more(limit + 6)}>
                  Show more · {matches.length - limit} left
                </button>
              )}
            </>
          )}
        </details>
      )}
    </>
  );
}
