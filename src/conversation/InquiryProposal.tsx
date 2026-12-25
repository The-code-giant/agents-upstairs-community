import { api } from "../api";
import { useState } from "react";
import { upcoming } from "../../server/operations/calendar";
import type { OfficeService } from "../../server/operations/officeService";
import type { Office } from "../contracts";
import { workspacePath } from "../app/routes";
import "./inquiryProposal.css";
type Desk = ReturnType<OfficeService["view"]>;
export function InquiryProposal({
  office,
  desk,
  manager,
  busy,
  send,
}: {
  office: Office;
  desk: Desk;
  manager: string;
  busy: boolean;
  send: (a?: object) => Promise<Desk | undefined>;
}) {
  const [practice, show] = useState<
    { at: number; report: string }[] | "busy" | "error"
  >();
  const [person, choose] = useState(manager);
  const [saving, wait] = useState(false);
  const [message, say] = useState("");
  const rule = {
    zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    time: "16:00",
    days: [5],
  };
  const dates = upcoming(rule, Date.now());
  const entry = desk.routines[person];
  const paused =
    desk.schedulerPaused ||
    desk.people.find((p) => p.id === person)?.availability.held;
  return (
    <section className="inquiryPlan" aria-label="Inquiry schedule preview">
      <label>
        Responsible employee
        <select
          value={person}
          disabled={saving || busy}
          onChange={(e) => {
            choose(e.target.value);
            say("");
          }}
        >
          {desk.people.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} · {p.role}
            </option>
          ))}
        </select>
      </label>
      {entry && entry.status !== "Archived" ? (
        <p>
          {entry.inquiries ? "Inquiry reviews" : "Existing report"} ·{" "}
          {entry.status}. Open Automations to review or edit it.
        </p>
      ) : (
        <>
          <b>When a reply arrives</b>
          <p>
            Local Sales only. Count new replies and flag unclassified ones at
            the next host check, daily 09:00–17:00. Late arrivals wait until
            opening.
          </p>
          <b>Friday digest · 16:00</b>
          <p>Even if nothing changed. Next dates in {rule.zone}</p>
          <ul>
            {dates.map((at) => (
              <li key={at}>
                {new Date(at).toLocaleString(undefined, {
                  dateStyle: "medium",
                  timeStyle: "short",
                  timeZone: rule.zone,
                })}
              </li>
            ))}
          </ul>
          <p>
            You review both in Automations. This host must be awake. A day late
            pauses reports for your review. No inbox access, AI tokens, spending
            or messages.
          </p>
          {paused && <p>Run controls are paused.</p>}
          <button
            type="button"
            className="messageAction"
            disabled={busy || saving}
            onClick={async () => {
              wait(true);
              say("");
              try {
                const result = await send({
                  kind: "routine",
                  op: "draft",
                  person,
                  revision: entry?.revision ?? 0,
                  rule,
                  hours: { start: "09:00", end: "17:00" },
                  inquiries: true,
                  policy: "review",
                });
                if (!result) throw Error();
                say("Saved off. Review and enable in Automations.");
              } catch {
                say(
                  "Couldn’t confirm the draft. Check Automations before trying again.",
                );
              } finally {
                wait(false);
              }
            }}
          >
            {saving ? "Saving…" : "Save disabled draft"}
          </button>
        </>
      )}
      <button
        type="button"
        className="messageAction"
        disabled={practice === "busy"}
        onClick={async () => {
          show("busy");
          try {
            const res = await api("/api/inquiry-practice", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: "{}",
              signal: AbortSignal.timeout(10000),
            });
            if (!res.ok) throw Error();
            show(await res.json());
          } catch {
            show("error");
          }
        }}
      >
        {practice === "busy" ? "Trying example…" : "Try a fictional week"}
      </button>
      {practice === "error" && (
        <p role="alert">Practice unavailable. Try again.</p>
      )}
      {Array.isArray(practice) && (
        <div role="status">
          <b>Practice · No office changes</b>
          <p>
            One fictional reply waits overnight. Here’s the first check and two
            Fridays, in UTC.
          </p>
          {practice.map((x) => (
            <div key={x.at}>
              <b>
                {new Date(x.at).toLocaleString(undefined, {
                  timeZone: "UTC",
                  dateStyle: "medium",
                  timeStyle: "short",
                })}
              </b>
              <p style={{ whiteSpace: "pre-line" }}>{x.report}</p>
            </div>
          ))}
        </div>
      )}
      {message && <p role="status">{message}</p>}
      <button
        type="button"
        className="messageAction"
        onClick={() => {
          history.pushState(
            null,
            "",
            workspacePath(office, 16) + "?" + new URLSearchParams({ person }),
          );
          window.dispatchEvent(new PopStateEvent("popstate"));
        }}
      >
        Open Automations ↗
      </button>
    </section>
  );
}
