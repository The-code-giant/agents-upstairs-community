import { MessageReview } from "../conversation/MessageReview";
import { SalesPlaybook } from "./SalesPlaybook";
import { ProspectExport } from "./ProspectExport";
import { ContactReview } from "./ContactReview";
import { useRef, useState } from "react";
import {
  ArrowUpRight,
  CalendarCheck,
  ClipboardCheck,
  MessageSquare,
  Target,
} from "lucide-react";
import type { prospects } from "../../plugins/prospects/prospects";
import "./salesToday.css";
type Row = ReturnType<typeof prospects>["rows"][number];
type Send = (body: {
  kind: string;
  [key: string]: unknown;
}) => Promise<boolean>;
const money = (n: number) =>
  new Intl.NumberFormat("en-CA", {
    style: "currency",
    currency: "CAD",
    maximumFractionDigits: 0,
  }).format(n);
const filters = [
  "All",
  "Decisions",
  "Replies",
  "Contacted",
  "Meetings",
  "Qualified",
  "Shortlist",
  "Approved contacts",
  "Suppressed",
] as const;
type Filter = (typeof filters)[number];
function match(r: Row, f: Filter) {
  switch (f) {
    case "Decisions":
      return r.decision;
    case "Replies":
      return r.pending;
    case "Contacted":
      return !!r.sale.contact;
    case "Meetings":
      return !!r.sale.meeting;
    case "Qualified":
      return !!r.sale.qualification;
    case "Approved contacts":
      return !!r.contacts.approved;
    case "Shortlist":
      return r.sale.decision === "Shortlist" && r.state === "Ready for review";
    case "Suppressed":
      return r.history === "suppressed";
    default:
      return true;
  }
}
export function SalesToday({
  office,
  rows,
  send,
  plan,
  busy,
  add,
}: {
  office: string;
  rows: Row[];
  send: Send;
  plan: (r: Row) => void;
  busy: boolean;
  add: () => void;
}) {
  const [filter, choose] = useState<Filter>(() => location.search === "?review=replies" ? "Replies" : location.search === "?review=decisions" ? "Decisions" : "All"),
    [campaign, select] = useState(""),
    [selected, pick] = useState(""),
    [search, query] = useState("");
  const detail = useRef<HTMLHeadingElement>(null);
  const campaigns = [
    ...new Set(
      rows.flatMap((r) => (r.sale.contact ? [r.sale.contact.campaign] : [])),
    ),
  ].sort();
  const scope = rows.filter(
    (r) => !campaign || r.sale.contact?.campaign === campaign,
  );
  const count = (f: Filter) => scope.filter((r) => match(r, f)).length;
  const next =
    scope.find((r) => r.pending && !r.sale.category) ??
    scope.find((r) => r.pending) ??
    scope.find((r) => r.decision);
  const visible = scope.filter(
    (r) => match(r, filter) && r.domain.includes(search.trim().toLowerCase()),
  );
  const active = visible.find((r) => r.domain === selected) ?? visible[0];
  const amounts = scope.flatMap((r) =>
    typeof r.sale.qualification?.value === "number"
      ? [r.sale.qualification.value]
      : [],
  );
  const actions = [
    {
      name: "Decisions",
      amount: count("Decisions"),
      icon: ClipboardCheck,
      label: "Fit checks waiting",
    },
    {
      name: "Replies",
      amount: count("Replies"),
      icon: MessageSquare,
      label: "Awaiting review",
    },
    {
      name: "Meetings",
      amount: count("Contacted")
        ? count("Meetings") + " / " + count("Contacted")
        : "—",
      icon: CalendarCheck,
      label: "Booked / contacted",
    },
    {
      name: "Qualified",
      amount: amounts.length ? money(amounts.reduce((a, b) => a + b, 0)) : "—",
      icon: Target,
      label:
        count("Qualified") +
        " of " +
        count("Contacted") +
        " qualified · " +
        (count("Qualified") - amounts.length) +
        " unpriced",
    },
  ] as const;
  function focus(domain: string) {
    pick(domain);
    requestAnimationFrame(() => detail.current?.focus());
  }
  function apply(f: Filter) {
    choose(f);
    pick("");
    query("");
  }
  return (
    <div className="salesDay">
      <div className="salesCallout">
        <div>
          <div className="kicker">Today · Next step</div>
          <h2>
            {next
              ? next.next + " · " + next.domain
              : scope.length
                ? "No pending replies or fit decisions"
                : campaign
                  ? "No contacts in this campaign"
                  : "Start with one business"}
          </h2>
          <p>
            {next?.pending
              ? "Follow-ups are on hold. Check the original reply before deciding."
              : next
                ? "Compare the signal and verified role against your customer profile."
                : "Record evidence here. No messages will be sent."}
          </p>
        </div>
        {next ? (
          <button
            className="primary"
            onClick={() => {
              apply(next.pending ? "Replies" : "Decisions");
              focus(next.domain);
            }}
          >
            Review now <ArrowUpRight size={16} />
          </button>
        ) : (
          <button className="primary" onClick={add}>
            Add prospect
          </button>
        )}
      </div>
      <div className="salesScope">
        <label>
          Campaign{" "}
          <select
            aria-label="Campaign"
            value={campaign}
            onChange={(e) => {
              select(e.target.value);
              apply("All");
            }}
          >
            <option value="">All businesses</option>
            {campaigns.map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
        </label>
        <small>
          All time · Unique businesses with a recorded contact · Estimates in
          CAD
        </small>
      </div>
      <div className="salesCards">
        {actions.map((a) => (
          <button
            key={a.name}
            aria-pressed={filter === a.name}
            onClick={() => apply(a.name)}
          >
            <span>
              <a.icon size={16} />
              {a.name}
            </span>
            <strong>{a.amount}</strong>
            <small>{a.label}</small>
          </button>
        ))}
      </div>
      {filter === "Approved contacts" && visible.length > 0 && (
        <ProspectExport
          office={office}
          rows={visible}
          key={JSON.stringify([
            office,
            ...visible.map((r) => r.contacts.revision),
          ])}
        />
      )}
      <div className="salesGrid">
        <div className="salesList">
          <label>
            View
            <select
              aria-label="Sales view"
              value={filter}
              onChange={(e) => apply(e.target.value as Filter)}
            >
              {filters.map((x) => (
                <option key={x} value={x}>
                  {x} ({count(x)})
                </option>
              ))}
            </select>
          </label>
          <input
            aria-label="Search businesses"
            placeholder="Search domains"
            value={search}
            onChange={(e) => query(e.target.value)}
          />
          {visible.map((r) => (
            <button
              key={r.domain}
              aria-pressed={active === r}
              onClick={() => focus(r.domain)}
            >
              <strong>{r.domain}</strong>
              <small>
                {r.history === "suppressed"
                  ? "Suppressed"
                  : (r.next ??
                    (r.sale.closed
                      ? "Reply reviewed"
                      : r.sale.decision === "Shortlist" &&
                          r.state === "Ready for review"
                        ? "Shortlisted"
                        : r.sale.decision === "Pass"
                          ? "Passed"
                          : r.state))}
              </small>
            </button>
          ))}
          {!visible.length && <p>No businesses in this view.</p>}
        </div>
        <div className="salesDetail">
          <h3 ref={detail} tabIndex={-1}>
            {active?.domain ?? "Nothing selected"}
          </h3>
          {active ? (
            <SalesRecord
              office={office}
              key={
                active.domain +
                ":" +
                active.sale.revision +
                ":" +
                active.history +
                ":" +
                active.contacts.revision
              }
              row={active}
              send={async (body) => {
                const saved = await send(body);
                if (saved) {
                  const event = body.event as
                    { kind?: string; category?: string } | undefined;
                  if (
                    body.kind === "suppress" ||
                    (body.kind === "reviewContact" && !body.token) ||
                    event?.category === "Opt-out" ||
                    event?.kind === "close" ||
                    event?.kind === "disqualify"
                  ) {
                    choose("All");
                    pick(active.domain);
                  }
                }
                return saved;
              }}
              plan={plan}
              busy={busy}
            />
          ) : (
            <p>
              {rows.length
                ? "Choose another view or campaign."
                : "Add a business with a dated signal and contact history below."}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
function SalesRecord({
  office,
  row: r,
  send,
  busy,
  plan,
}: {
  office: string;
  row: Row;
  send: Send;
  busy: boolean;
  plan: (r: Row) => void;
}) {
  const s = r.sale;
  const [category, chooseCategory] = useState<string>(s.category ?? "");
  const dirty = category !== (s.category ?? "");
  function record(event: object) {
    return send({
      kind: "sales",
      domain: r.domain,
      revision: s.revision,
      event,
    });
  }
  const decision = (choice: string) => record({ kind: "decision", choice });
  const evidence = (
    kind: "contact" | "reply" | "meeting" | "qualify",
    title: string,
  ) => (
    <details>
      <summary>{title}</summary>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const values = Object.fromEntries(new FormData(e.currentTarget));
          void record({
            kind,
            ...values,
            ...(kind === "qualify"
              ? { value: values.value === "" ? null : Number(values.value) }
              : {}),
          });
        }}
      >
        {kind === "contact" && (
          <label>
            Campaign name
            <input
              name="campaign"
              required
              minLength={2}
              maxLength={48}
              placeholder="Spring research"
            />
          </label>
        )}
        {kind === "qualify" && (
          <label>
            Estimate in CAD · blank if unknown
            <input type="number" min="0" max="100000000" name="value" />
          </label>
        )}
        <label>
          Evidence date
          <input
            required
            type="date"
            name="date"
            max={new Date().toLocaleDateString("sv-SE")}
          />
        </label>
        <label>
          Record ID
          <input
            required
            name="reference"
            pattern="[A-Za-z0-9_\-]{2,60}"
            placeholder="CRM-204"
            title="Letters, numbers, underscores or dashes only"
          />
        </label>
        <small>
          Use a reference ID only. Keep messages and private contact details
          out.
        </small>
        <button className="btn" disabled={busy}>
          Save record
        </button>
      </form>
    </details>
  );
  return (
    <>
      <p>
        {r.signal} · {r.observed}
      </p>
      <p>
        {r.role} · {r.verified ? "Role checked by owner" : "Role unverified"} ·{" "}
        {r.matches ? "Matches profile" : "Fit unconfirmed"}
      </p>
      <small>{r.profile}</small>
      <small>{r.source}</small>
      <div className="salesStatus">
        {r.state}
        {s.category ? " · " + s.category : ""}
        {s.closed ? " · Closed" : ""}
      </div>
      {r.contacts.needsReview &&
        (s.decision !== "Shortlist" || r.state !== "Ready for review") && (
          <p role="status">
            Removed from Approved contacts.{" "}
            {r.history !== "clear"
              ? "Contact history is now " + r.history + "."
              : s.decision !== "Shortlist"
                ? "This business left the shortlist."
                : "The business assessment needs a fresh check."}{" "}
            The earlier decision stays in the local history.
          </p>
        )}
      {s.contact && (
        <p>
          {s.contact.campaign} · Contacted {s.contact.date} ·{" "}
          {s.contact.reference}
        </p>
      )}
      {s.reply && (
        <p>
          Reply received {s.reply.date} · {s.reply.reference}
        </p>
      )}
      {s.meeting && (
        <p>
          Meeting booked {s.meeting.date} · {s.meeting.reference}
        </p>
      )}
      {s.qualification && (
        <p>
          Qualified ·{" "}
          {s.qualification.value === null
            ? "Estimate unknown"
            : money(s.qualification.value)}{" "}
          · {s.qualification.date} · {s.qualification.reference}
        </p>
      )}
      <div className="salesChoices">
        <MessageReview
          key={JSON.stringify([office, r.domain, r.contacts.revision])}
          office={office}
          domain={r.domain}
        />
      </div>
      {r.history !== "suppressed" && (
        <>
          <div className="salesChoices">
            {r.decision ? (
              <>
                <button
                  disabled={busy}
                  className="primary"
                  onClick={() => decision("Shortlist")}
                >
                  Shortlist for research
                </button>
                <button
                  disabled={busy}
                  className="btn"
                  onClick={() => decision("Pass")}
                >
                  Pass
                </button>
              </>
            ) : (
              r.state === "Ready for review" && (
                <button
                  className="btn"
                  disabled={busy}
                  onClick={() => decision("Reopen")}
                >
                  Reopen decision
                </button>
              )
            )}
            {r.state === "Ready for review" && s.decision === "Shortlist" && (
              <button className="primary" onClick={() => plan(r)}>
                Preview research goal
              </button>
            )}
          </div>
          {s.decision === "Shortlist" && r.state === "Ready for review" && (
            <ContactReview
              data={r.contacts}
              busy={busy}
              save={(token) =>
                send({
                  kind: "reviewContact",
                  domain: r.domain,
                  revision: r.contacts.revision,
                  token,
                  confirm: true,
                })
              }
            />
          )}
          <SalesPlaybook
            key={JSON.stringify([office, r.domain, r.contacts.revision])}
            office={office}
            domain={r.domain}
          />
          {r.pending && s.reply && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const category = new FormData(e.currentTarget).get("category");
                if (
                  category !== "Opt-out" ||
                  confirm("Suppress " + r.domain + " and stop follow-ups?")
                )
                  void record({ kind: "classify", category });
              }}
            >
              <label>
                Reply type
                <select
                  name="category"
                  required
                  value={category}
                  onChange={(e) => chooseCategory(e.target.value)}
                >
                  <option value="">Select a category</option>
                  {[
                    "Interested",
                    "Objection",
                    "Away",
                    "Unclear",
                    "Opt-out",
                  ].map((x) => (
                    <option key={x}>{x}</option>
                  ))}
                </select>
              </label>
              <button
                disabled={busy || !category || !dirty}
                className="primary"
              >
                Save reply type
              </button>
            </form>
          )}
          {dirty ? (
            <p>Save the reply type before recording another outcome.</p>
          ) : (
            <>
              {s.closed && s.reply && (
                <button
                  className="btn"
                  disabled={busy}
                  onClick={() => record({ kind: "reopen" })}
                >
                  Reopen reply review
                </button>
              )}
              {!s.contact && evidence("contact", "Record a past contact")}
              {evidence(
                "reply",
                s.reply ? "Record another reply" : "Record a reply",
              )}
              {s.category === "Interested" &&
                (!s.contact || !r.verified || !r.matches ? (
                  <p>
                    Meeting and qualification require recorded contact, a
                    verified role and confirmed fit.
                  </p>
                ) : (
                  <>
                    {!s.meeting && evidence("meeting", "Record booked meeting")}
                    {evidence(
                      "qualify",
                      s.qualification
                        ? "Update estimate"
                        : "Record qualified opportunity",
                    )}
                  </>
                ))}
              {s.qualification && (
                <button
                  className="btn"
                  disabled={busy}
                  onClick={() => {
                    if (
                      confirm("Remove this opportunity from qualified totals?")
                    )
                      void record({ kind: "disqualify" });
                  }}
                >
                  Remove qualification
                </button>
              )}
              {r.pending && s.category && (
                <button
                  disabled={busy}
                  className="btn"
                  onClick={() => record({ kind: "close" })}
                >
                  Finish review · keep follow-ups on hold
                </button>
              )}
            </>
          )}
          <button
            className="subtle"
            disabled={busy}
            onClick={() => {
              if (
                confirm(
                  "Suppress " + r.domain + "? This blocks further outreach.",
                )
              )
                void send({ kind: "suppress", domain: r.domain });
            }}
          >
            Suppress prospect
          </button>
        </>
      )}
    </>
  );
}
