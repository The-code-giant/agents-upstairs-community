import { CrmOutbox } from "./CrmOutbox";
import { GoogleTools } from "./GoogleTools";
import { useEffect, useState } from "react";
import type { CompanyToolsView } from "../../server/extensions/companyTools";
import "./companyTools.css";

export function CompanyTools({
  initial,
  section,
  request,
  refresh,
}: {
  initial: CompanyToolsView;
  section:
    | "gmail"
    | "calendar"
    | "drive"
    | "analytics"
    | "searchConsole"
    | "crm"
    | "research"
    | "requests";
  request: (input: object) => Promise<CompanyToolsView>;
  refresh: () => Promise<void>;
}) {
  const [view, setView] = useState(initial);
  const [manager, setManager] = useState(initial.manager ?? "");
  const [domain, setDomain] = useState("");
  const [stage, setStage] = useState<
    | "Research"
    | "Qualified"
    | "Contacted"
    | "Proposal ready"
    | "On hold"
    | "Closed"
  >("Research");
  const [next, setNext] = useState("");
  const [error, setError] = useState("");
  const sender = view.google?.find(
    (g) =>
      g.service === "sender" &&
      g.manager === view.manager &&
      g.account &&
      !g.error,
  )?.account;
  const paired =
    sender &&
    view.google?.some(
      (g) =>
        g.service === "history" &&
        g.account === sender &&
        g.manager === view.manager &&
        !g.error,
    );
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setView(initial);
    setManager(initial.manager ?? "");
  }, [initial]);
  async function act(input: object) {
    setBusy(true);
    setError("");
    try {
      setView(await request({ version: view.version, ...input }));
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not update tools.");
    } finally {
      setBusy(false);
    }
  }
  if (section !== "crm" && section !== "research" && section !== "requests") {
    return (
      <section className="companyTools">
        {view.google ? (
          <GoogleTools
            serviceFilter={section}
            views={view.google}
            managers={view.managers}
            version={view.version}
            senderAlias={view.senderAlias}
            businessName={view.business ?? undefined}
            request={request}
            refresh={refresh}
          />
        ) : (
          <p>
            Google connections require a private local office with owner access.
            They are unavailable on this host.
          </p>
        )}
        {section === "gmail" && view.manager && (
          <section>
            <h3>Partnership inquiries</h3>
            <p>
              One integration inquiry per qualified company and one follow-up
              after 72 hours. Only verified partnership inboxes on approved
              pages qualify. Replies and prior contact stop delivery. Keep this
              computer awake for checks every 15 minutes.
            </p>
            {error && <p role="alert">{error}</p>}
            {view.partnership ? (
              <>
                <p>
                  Enabled for{" "}
                  {
                    view.managers.find(
                      (x) => x.id === view.partnership?.manager,
                    )?.name
                  }{" "}
                  · {view.partnership.sender}
                </p>
                {!paired && (
                  <p>Check both Gmail connections before the next delivery.</p>
                )}
                <details>
                  <summary>{view.partnership.subject}</summary>
                  <p>{view.partnership.body}</p>
                  <p>{view.partnership.followUpBody}</p>
                </details>
                <button
                  className="btn"
                  disabled={busy}
                  onClick={() =>
                    void act({ op: "partnership", action: "stop" })
                  }
                >
                  Disable automatic sends
                </button>
                <button
                  className="btn"
                  disabled={busy || !paired}
                  onClick={() =>
                    void act({ op: "partnership", action: "check" })
                  }
                >
                  Check and send eligible mail now
                </button>
              </>
            ) : paired && view.research?.enabled ? (
              <details>
                <summary>Set up automatic sends</summary>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const template = Object.fromEntries(
                      new FormData(e.currentTarget),
                    );
                    void act({
                      op: "partnership",
                      action: "enable",
                      manager: view.manager,
                      sender,
                      template,
                    });
                  }}
                >
                  <label>
                    Integration subject
                    <input name="subject" required maxLength={150} />
                  </label>
                  <label>
                    First email
                    <textarea
                      name="body"
                      required
                      minLength={10}
                      maxLength={3500}
                    />
                  </label>
                  <label>
                    Follow-up
                    <textarea
                      name="followUpBody"
                      required
                      minLength={10}
                      maxLength={3500}
                    />
                  </label>
                  <p>
                    These messages replace eligible unsent drafts. Include your
                    contact details and how to opt out.
                  </p>
                  <button className="btn" disabled={busy}>
                    Enable automatic sends from {sender}
                  </button>
                </form>
              </details>
            ) : (
              <p>
                Connect sender and correspondence for the same manager and
                enable public research to set up this rule.
              </p>
            )}
          </section>
        )}
        {section === "gmail" && view.outbox && (
          <CrmOutbox
            managers={view.managers}
            items={view.outbox}
            request={request}
            refresh={refresh}
          />
        )}
      </section>
    );
  }
  return (
    <section className="companyTools">
      <button
        className="btn companyToolsRefresh"
        disabled={busy}
        onClick={() => void refresh()}
      >
        Refresh status
      </button>
      {section === "requests" && !view.requests.length && (
        <p>No manager requests are waiting.</p>
      )}
      {section === "requests" && view.requests.length > 0 && (
        <section>
          <h3>Manager requests</h3>
          <p>These are requests, not granted access.</p>
          {view.requests.map((r) => (
            <div key={r.tool}>
              <strong>{r.tool}</strong>
              <p>{r.reason}</p>
              <button
                className="btn"
                disabled={busy}
                onClick={() => void act({ op: "dismiss", tool: r.tool })}
              >
                Dismiss request
              </button>
            </div>
          ))}
        </section>
      )}

      {section === "crm" && (
        <>
          <h3>Owner permissions</h3>
          <p>
            Allow a manager to create a local CRM during project planning when
            needed, or use the existing local CRM. The granted manager sees lead
            counts and a summary of up to 15 leads. Revoking access does not
            delete records. Staging company domains grounded in the owner’s
            project goal or reviewed deliverables/artifacts (never outbound
            email) requires the separate permission below.
          </p>
          <label>
            Manager{" "}
            <select
              value={manager}
              onChange={(e) => setManager(e.target.value)}
            >
              <option value="">Choose a manager</option>
              {view.managers.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </label>
          <p>
            Current access:{" "}
            {view.managers.find((m) => m.id === view.manager)?.name ?? "None"}
          </p>
          <button
            className="btn"
            disabled={busy || !manager}
            onClick={() => void act({ op: "allow", manager })}
          >
            Allow manager
          </button>
          {view.manager && (
            <button
              className="btn"
              disabled={busy}
              onClick={() => void act({ op: "revoke" })}
            >
              Revoke access
            </button>
          )}
          <label className="companyToolsCheck">
            <input
              type="checkbox"
              checked={view.staging}
              disabled={busy}
              onChange={(e) =>
                void act({ op: "staging", enabled: e.target.checked })
              }
            />{" "}
            Allow the manager to stage company domains grounded in the owner’s
            project goal or reviewed deliverables/artifacts in the local CRM
            (never outbound email)
          </label>
        </>
      )}
      {section === "research" && !view.research && (
        <p>Public research is unavailable on this host.</p>
      )}
      {section === "research" && view.research && (
        <section className="publicProspectResearch">
          <p>
            This separate permission lets the granted manager read the approved
            public pages listed below, check domain MX records, and stage
            unverified research candidates in the local CRM during project
            planning. It is independent of the project-goal domain staging
            permission in the local CRM.
          </p>
          {view.research.pages.length ? (
            <>
              <strong>Approved pages</strong>
              <ul>
                {view.research.pages.map((url) => (
                  <li key={url}>
                    <a href={url} target="_blank" rel="noreferrer">
                      {url}
                    </a>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p>
              No public pages configured. Configure the COMPANYOS_PUBLIC_PAGES
              office map on the host to list approved URLs.
            </p>
          )}
          {view.mode !== "local" && (
            <p>The manager must create the local CRM first.</p>
          )}
          {!view.manager && (
            <p>Grant a manager local CRM access before enabling research.</p>
          )}
          <label className="companyToolsCheck">
            <input
              type="checkbox"
              checked={view.research.enabled}
              disabled={
                busy ||
                (!view.research.enabled &&
                  (!view.manager ||
                    view.mode !== "local" ||
                    !view.research.pages.length))
              }
              onChange={(e) =>
                void act({
                  op: "research",
                  enabled: e.target.checked,
                  pages: view.research?.pages,
                })
              }
            />{" "}
            Allow public prospect research
          </label>
          {view.research.results.length > 0 && (
            <>
              <h4>Research results</h4>
              <p>
                Published role inboxes and mail routing are unverified research.
                An MX record does not establish mailbox existence, delivery, or
                consent.
              </p>
              <ul>
                {view.research.results.map((result) => (
                  <li key={result.url}>
                    <strong>{result.domain}</strong> ·{" "}
                    {result.status === "read" ? "Read" : "Unavailable"} ·{" "}
                    {new Date(result.checked).toLocaleString()}
                    <br />
                    <a href={result.url} target="_blank" rel="noreferrer">
                      {result.url}
                    </a>
                    <br />
                    {result.partnershipInquiry && (
                      <>
                        <strong>
                          Possible invitation for technology partnership
                          inquiries
                        </strong>
                        <br />
                        Review the source before contacting this business. This
                        signal does not establish consent.
                        <br />
                      </>
                    )}
                    Published role inboxes:{" "}
                    {result.emails.length
                      ? result.emails.join(", ")
                      : "None found"}
                    <br />
                    Mail routing (MX):{" "}
                    {result.mx === null
                      ? "Unknown"
                      : result.mx
                        ? "Present"
                        : "Not found"}
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}
      {section === "crm" && view.mode === "local" && (
        <>
          <p>
            Local CRM {view.business && `· ${view.business}`}{" "}
            {view.createdBy &&
              `· Created by ${view.managers.find((m) => m.id === view.createdBy)?.name ?? view.createdBy}`}
          </p>
          <ul>
            {view.leads.map((l) => (
              <li key={l.domain}>
                {l.company ? (
                  <>
                    <strong>{l.company}</strong> ({l.domain})
                  </>
                ) : (
                  l.domain
                )}{" "}
                · {l.stage}
                {l.serviceFit ? ` · ${l.serviceFit}` : ""}
                {l.owner ? ` · Owner: ${l.owner}` : ""}
                {l.source ? ` · Source: ${l.source}` : ""} · {l.next}{" "}
                <button
                  className="btn"
                  onClick={() => {
                    setDomain(l.domain);
                    setStage(l.stage);
                    setNext(l.next);
                  }}
                >
                  Edit
                </button>
              </li>
            ))}
          </ul>
          <h4>Add or update a lead</h4>
          <label>
            Company domain{" "}
            <input value={domain} onChange={(e) => setDomain(e.target.value)} />
          </label>
          <label>
            Stage{" "}
            <select
              value={stage}
              onChange={(e) => setStage(e.target.value as typeof stage)}
            >
              {[
                "Research",
                "Qualified",
                "Contacted",
                "Proposal ready",
                "On hold",
                "Closed",
              ].map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </label>
          <label>
            Next step{" "}
            <input value={next} onChange={(e) => setNext(e.target.value)} />
          </label>
          <button
            className="btn"
            disabled={busy || !domain.trim()}
            onClick={() => void act({ op: "save", domain, stage, next })}
          >
            Save lead
          </button>
        </>
      )}
      {section === "crm" && view.outbox && (
        <CrmOutbox
          managers={view.managers}
          items={view.outbox}
          request={request}
          refresh={refresh}
        />
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
