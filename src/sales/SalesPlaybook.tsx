import { useEffect, useRef, useState } from "react";
import {
  ClipboardCheck,
  PenLine,
  MessageSquareText,
  RotateCw,
} from "lucide-react";
import { api } from "../api";
import type { SalesPlaybook as Service } from "../../plugins/sales/salesPlaybook";
type View = Awaited<ReturnType<Service["run"]>>;
type Step = View["steps"][number];
const guides = {
  qualify: [
    "Research or Sales",
    "Check the signal against the customer profile.",
  ],
  write: [
    "Writing",
    "Draft a first note with the confirmed offer. Nothing is sent.",
  ],
  reply: [
    "Sales or Review",
    "Review a redacted summary. Follow-ups stay on hold.",
  ],
};
const captions: Record<string, string> = {
  fit: "Fit",
  reason: "Reason",
  gap: "Open question",
  body: "Draft",
  subject: "Subject",
  intent: "Intent",
  next: "Next step",
  domain: "Business",
  role: "Role",
  profile: "Customer profile",
  signal: "Signal",
  observed: "Observed",
  date: "Reply date",
  classification: "Classification",
  offer: "Offer",
  audience: "Audience",
  summary: "Your summary",
};
function Facts({ data }: { data: object }) {
  return (
    <dl>
      {Object.entries(data).map(([key, value]) => (
        <div key={key}>
          <dt>{captions[key] ?? key}</dt>
          <dd>{String(value)}</dd>
        </div>
      ))}
    </dl>
  );
}
export function SalesPlaybook({
  office,
  domain,
}: {
  office: string;
  domain: string;
}) {
  const [data, set] = useState<View>(),
    [pending, busy] = useState(false),
    [issue, warn] = useState(""),
    [status, tell] = useState("");
  const request = useRef<AbortController | null>(null),
    focus = useRef<HTMLHeadingElement>(null);
  const preview = data?.preview;
  const [changes, edit] = useState<Record<string, string>>({});
  const [summary, write] = useState("");
  const consumed = useRef("");
  const url = "/api/" + office + "/sales-playbook";
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (!preview) return;
    focus.current?.focus();
    const timeout = setTimeout(
      () => {
        set((d) =>
          d?.preview?.id === preview.id ? { ...d, preview: null } : d,
        );
        warn("Preview expired. Check the inputs again.");
      },
      Math.max(0, preview.ttl),
    );
    return () => {
      clearTimeout(timeout);
      if (consumed.current !== preview.id)
        void api(url, {
          method: "POST",
          keepalive: true,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ kind: "cancel", domain, ticket: preview.id }),
        }).catch(() => {});
    };
  }, [preview, url, domain]);
  async function act(body: { kind: string; [key: string]: unknown }) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    busy(true);
    warn("");
    tell("");
    try {
      const res = await api("/api/" + office + "/sales-playbook", {
        method: "POST",
        signal: controller.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, domain }),
      });
      if (!res.ok) throw Error();
      const view: View = await res.json();
      if (controller.signal.aborted) return;
      if (body.kind === "run" || body.kind === "cancel")
        consumed.current = String(body.ticket);
      if (body.kind === "run" && preview?.stage === "reply") write("");
      if (body.kind === "assign")
        edit((prev) => {
          const next = { ...prev };
          delete next[String(body.stage)];
          return next;
        });
      if (body.kind === "view") edit({});
      set(view);
      tell(
        body.kind === "assign"
          ? "Office duty updated."
          : body.kind === "review"
            ? "Decision recorded."
            : body.kind === "run"
              ? "Ready for your review."
              : "",
      );
    } catch {
      if (!controller.signal.aborted) {
        set((d) => (d ? { ...d, preview: null } : d));
        warn(
          "Couldn’t complete this step. Refresh to check access, evidence and available runs. Remove private details from summaries.",
        );
      }
    } finally {
      if (!controller.signal.aborted) {
        busy(false);
        request.current = null;
      }
    }
  }
  function assignment(s: Step) {
    const available = s.people.some((e) => e.id === s.person);
    const [skills, help] = guides[s.stage],
      Icon = {
        qualify: ClipboardCheck,
        write: PenLine,
        reply: MessageSquareText,
      }[s.stage];
    const current = s.current;
    const choice = changes[s.stage] ?? s.person;
    const dirty = choice !== s.person;
    return (
      <section
        className="salesDuty"
        key={s.stage + s.revision + (current?.revision ?? "")}
        aria-label={s.label}
      >
        <h4>
          <Icon size={17} />
          {s.label}
        </h4>
        <p>{help}</p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const person = new FormData(e.currentTarget).get("person");
            if (!dirty || person === s.person) return;
            void act({
              kind: "assign",
              stage: s.stage,
              revision: s.revision,
              person,
              confirm: true,
            });
          }}
        >
          <label>
            {s.label} specialist
            <select
              name="person"
              value={choice}
              onChange={(e) => edit({ ...changes, [s.stage]: e.target.value })}
              disabled={pending || !!preview}
            >
              {s.person && !available && (
                <option disabled value={s.person}>
                  Previous specialist unavailable
                </option>
              )}
              <option value="">Unassigned</option>
              {s.people.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name}
                </option>
              ))}
            </select>
          </label>
          <button className="btn" disabled={pending || !!preview || !dirty}>
            Save duty
          </button>
        </form>
        {dirty ? (
          <p>Save this change to update the office assignment.</p>
        ) : !s.people.length ? (
          <small>In Team, add {skills} skills to an active specialist.</small>
        ) : s.person && !available ? (
          <small>Previous specialist unavailable. Reassign this duty.</small>
        ) : (
          s.settings && (
            <small>
              Codex · {s.settings.model} · {s.settings.effort} effort
            </small>
          )
        )}
        {s.stale && (
          <p>
            Previous work is out of date. Check what changed before starting
            again.
          </p>
        )}
        {dirty ? null : current ? (
          <div className="stageResult">
            <strong>
              {current.actor} ·{" "}
              {current.state === "kept" ? "Kept internally" : "Needs review"}
            </strong>
            <small>{new Date(current.at).toLocaleString()}</small>
            <Facts data={current.result} />
            <div className="salesChoices">
              {current.state === "review" && (
                <button
                  className="primary"
                  disabled={pending || !!preview}
                  onClick={() =>
                    act({
                      kind: "review",
                      stage: s.stage,
                      decision: "keep",
                      revision: current.revision,
                    })
                  }
                >
                  Keep internally
                </button>
              )}
              <button
                className="btn"
                disabled={pending || !!preview}
                onClick={() => {
                  if (
                    current.state === "kept" &&
                    !confirm(
                      "Withdraw this decision? Later work that depends on it will be held.",
                    )
                  )
                    return;
                  void act({
                    kind: "review",
                    stage: s.stage,
                    decision: "discard",
                    revision: current.revision,
                  });
                }}
              >
                {current.state === "review" ? "Discard" : "Withdraw"}
              </button>
            </div>
          </div>
        ) : s.reason ? (
          <p>{s.reason}</p>
        ) : s.running ? (
          <p>Work in progress. Refresh for results.</p>
        ) : preview?.stage === s.stage ? (
          <div className="stageResult">
            <h4 ref={focus} tabIndex={-1}>
              Review inputs for {preview.self.name}
            </h4>
            <Facts data={preview.data} />
            <details>
              <summary>Employee context</summary>
              <Facts data={preview.self} />
            </details>
            <p>
              {data?.sample
                ? "Scripted exercise · No AI usage"
                : "One Codex run. These facts and employee context will be shared with Codex."}
            </p>
            <div className="salesChoices">
              <button
                className="primary"
                disabled={pending || !!data?.limit}
                onClick={() =>
                  act({
                    kind: "run",
                    ticket: preview.id,
                    digest: preview.digest,
                    confirm: true,
                  })
                }
              >
                {data?.sample ? "Try offline" : "Run once"}
              </button>
              <button
                className="btn"
                disabled={pending}
                onClick={() => act({ kind: "cancel", ticket: preview.id })}
              >
                Cancel preview
              </button>
            </div>
          </div>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const summary = new FormData(e.currentTarget).get("summary");
              void act({
                kind: "preview",
                stage: s.stage,
                ...(summary ? { summary } : {}),
              });
            }}
          >
            {s.stage === "reply" && (
              <label>
                Reply summary without names or contact details
                <textarea
                  name="summary"
                  value={summary}
                  onChange={(e) => write(e.target.value)}
                  rows={3}
                  required
                  minLength={2}
                  maxLength={500}
                  disabled={pending || !!preview}
                />
              </label>
            )}
            <button className="btn" disabled={pending || !!preview}>
              Review inputs
            </button>
          </form>
        )}
      </section>
    );
  }
  return (
    <details
      className="salesPlaybook"
      onToggle={(e) => {
        if (e.currentTarget.open) void act({ kind: "view" });
        else {
          request.current?.abort();
          request.current = null;
          busy(false);
          set(undefined);
          edit({});
          write("");
        }
      }}
    >
      <summary>Sales specialists</summary>
      <p>
        Assignments apply to this office. Review one step at a time for {domain}
        . Changing a duty invalidates work that depends on it.
      </p>
      <button
        className="btn"
        disabled={pending}
        onClick={() => act({ kind: "view" })}
      >
        <RotateCw size={15} />
        Refresh duties
      </button>
      {issue && <p role="alert">{issue}</p>}
      {data?.limit && <p role="status">{data.limit}</p>}
      {data?.sample && <p>Offline exercise · Scripted responses only</p>}
      {data?.steps.map(assignment)}
      <p role="status">{pending ? "Checking this step…" : status}</p>
    </details>
  );
}
