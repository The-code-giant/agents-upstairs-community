import { useEffect, useState } from "react";
import type { CompanyToolsView } from "../../server/extensions/companyTools";
import type { GoogleView } from "../../server/extensions/googleTools";

export function GoogleTools({
  views,
  serviceFilter,
  managers,
  version,
  senderAlias,
  businessName,
  request,
  refresh,
}: {
  views: GoogleView[];
  serviceFilter: "gmail" | "calendar" | "drive" | "analytics" | "searchConsole";
  managers: { id: string; name: string }[];
  version?: string;
  senderAlias?: string;
  businessName?: string;
  request: (input: object) => Promise<CompanyToolsView>;
  refresh: () => Promise<void>;
}) {
  const [manager, setManager] = useState(managers[0]?.id ?? "");
  const [aliasInput, setAliasInput] = useState(senderAlias ?? "");
  const [aliasSaved, setAliasSaved] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    setAliasInput(senderAlias ?? "");
  }, [senderAlias]);
  async function saveAlias(nextAlias: string) {
    if (!version) return;
    setBusy(true);
    setError("");
    setAliasSaved("");
    try {
      await request({
        op: "senderAlias",
        version,
        alias: nextAlias.trim(),
      });
      await refresh();
      setAliasSaved(
        nextAlias.trim()
          ? `Send-as alias saved (${nextAlias.trim()}).`
          : "Using primary connected Gmail address.",
      );
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Enter a valid Send-as alias email address.",
      );
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    if (!views.some((v) => v.pending)) return;
    const timer = window.setInterval(() => {
      void refresh();
    }, 3000);
    return () => window.clearInterval(timer);
  }, [views, refresh]);
  async function act(
    service: GoogleView["service"],
    action: "start" | "refresh" | "disconnect" | "reauthorize",
  ) {
    const desktop = !!(window as any).officeDesktop;
    const popup =
      (action === "start" || action === "reauthorize") && !desktop
        ? window.open("about:blank", "_blank")
        : null;
    if (
      (action === "start" || action === "reauthorize") &&
      !desktop &&
      !popup
    ) {
      setError("Allow pop-ups to connect Google, then try again.");
      return;
    }
    if (popup) popup.opener = null;
    setBusy(true);
    setError("");
    try {
      const target = views.find((v) => v.service === service);
      const result = await request({
        op: "google",
        service,
        action,
        manager: action === "disconnect" ? target?.manager : manager,
      });
      if (popup) {
        const url = new URL(
          (result as CompanyToolsView & { authorizationUrl?: string })
            .authorizationUrl ?? "",
        );
        if (
          url.protocol !== "https:" ||
          (url.origin !== "https://accounts.google.com" &&
            (url.origin !== target?.managedOrigin ||
              url.pathname !== "/authorize")) ||
          url.port ||
          url.username ||
          url.password
        )
          throw Error("Invalid Google authorization address.");
        popup.location.href = url.href;
      }
      await refresh();
    } catch (e) {
      popup?.close();
      setError(
        e instanceof Error ? e.message : "Could not update Google connection.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <section>
      {!views.some((v) => v.configured) && (
        <div className="shelfNote googleSetup">
          <strong>Connect Google directly from this computer</strong>
          <p>
            No third-party OAuth proxy required. To enable Gmail, Calendar,
            Drive, Analytics, and Search Console locally:
          </p>
          <ol className="googleSetupSteps">
            <li>
              In Google Cloud Console → <em>APIs &amp; Services → Credentials</em>,
              create an OAuth client ID of type <strong>Desktop app</strong> and
              download the JSON file.
            </li>
            <li>
              Restrict permissions (<code>chmod 600 client_secret.json</code>)
              and set <code>COMPANYOS_GOOGLE_DESKTOP_CLIENT</code> to that file
              path before starting Agents Upstairs.
            </li>
            <li>
              Reload <strong>Tools</strong> to connect your business Google
              account. (GitHub and Slack connect natively from the sidebar
              without a local JSON file.)
            </li>
          </ol>
        </div>
      )}
      <p>
        Choose who can use the summaries. Confirm the business account in Google
        when you connect.{" "}
        {views.some((v) => v.native)
          ? "This computer stores access and renews it as needed."
          : "Agents Upstairs stores managed grants on its authorization service and refreshes access when needed."}{" "}
        Summaries expire after 15 minutes.
      </p>
      <label>
        Google manager{" "}
        <select value={manager} onChange={(e) => setManager(e.target.value)}>
          <option value="">Choose a manager</option>
          {managers.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
      </label>
      {(serviceFilter === "gmail"
        ? (["gmail", "history", "sender"] as const)
        : [serviceFilter]
      ).map((service: GoogleView["service"]) => {
        const v = views.find((x) => x.service === service);
        return (
          <div className="googleGrant" key={service}>
            <h4>
              {service === "gmail"
                ? "Gmail inbox counts"
                : service === "history"
                  ? "Gmail correspondence check"
                  : service === "sender"
                    ? "Gmail sender"
                    : service === "drive"
                      ? "Recent file types"
                      : service === "analytics"
                        ? "Account and property counts"
                        : service === "searchConsole"
                          ? "Site access"
                          : "Calendar availability"}
            </h4>
            {service === "sender" && (
              <p>
                Connect for owner-approved messages or an enabled partnership
                rule. This requests Gmail send and email identity permissions
                and requires a matching Gmail correspondence connection.
              </p>
            )}
            {service === "gmail" && (
              <p>
                Share total and unread inbox counts. Google’s label permission
                also allows label changes. This tool only reads counts.
              </p>
            )}
            {service === "calendar" && (
              <p>
                Share busy minutes on the primary calendar for the next 24
                hours. Event names and guests stay private.
              </p>
            )}
            {service === "drive" && (
              <p>
                Allow read-only file metadata access. The office requests only
                file types for up to 100 recently modified items, without names
                or contents.
              </p>
            )}
            {service === "analytics" && (
              <p>
                Allow read-only Analytics access. Count properties across the
                first ten accounts. This check does not load traffic reports.
              </p>
            )}
            {service === "searchConsole" && (
              <p>
                Allow read-only Search Console access. Check property access
                levels without sharing URLs or search terms.
              </p>
            )}
            {service === "history" && (
              <p>
                Google grants mailbox read access. This check searches for prior
                correspondence, including spam and trash, and retrieves only a
                matching ID and estimated count per address. The manager sees
                domain results only. A match needs review. A missing match never
                clears a send.{" "}
                {v?.candidates && v.candidates.manager === manager
                  ? "Check these published addresses with Google upon connection and refresh — " +
                    v.candidates.addresses.join(", ")
                  : "Select the local CRM manager and enable research with one to five published role addresses."}
              </p>
            )}
            <p>
              {v?.pending
                ? "Authorization pending"
                : v?.account
                  ? `Connected as ${v.account}`
                  : v?.persistent && v.manager
                    ? "Connected · refresh to check status"
                    : v?.configured
                      ? "Ready to connect"
                      : "Unavailable"}
              {v?.manager &&
                !v.error &&
                " · " +
                  (managers.find((m) => m.id === v.manager)?.name ??
                    "Former manager")}
              {v?.checked &&
                " · Checked " + new Date(v.checked).toLocaleString()}
              {v?.summary && ` · ${v.summary}`}
            </p>
            {v?.error && <p role="alert">{v.error}</p>}
            <button
              className="btn primary"
              disabled={
                busy ||
                !manager ||
                (service === "history" && v?.candidates?.manager !== manager) ||
                !v?.configured ||
                v.pending ||
                !!v.account ||
                !!v.persistent
              }
              onClick={() => void act(service, "start")}
            >
              Connect
            </button>
            <button
              className="btn"
              disabled={
                busy ||
                (!v?.account && !(v?.persistent && v.manager)) ||
                v.manager !== manager
              }
              onClick={() => void act(service, "refresh")}
            >
              Refresh
            </button>
            {service === "sender" &&
              v?.native &&
              v.account &&
              v.manager === manager && (
                <button
                  className="btn"
                  disabled={busy || v.pending}
                  onClick={() => void act(service, "reauthorize")}
                >
                  Reauthorize sender
                </button>
              )}
            {(v?.account || v?.pending || (v?.persistent && v.manager)) && (
              <button
                className="btn"
                disabled={busy}
                onClick={() => void act(service, "disconnect")}
              >
                {v?.pending ? "Cancel" : "Disconnect"}
              </button>
            )}
            {service === "sender" && version && (
              <div className="gmailAliasBox">
                <label>
                  <span>Send-as alias (optional)</span>
                  <input
                    type="email"
                    maxLength={120}
                    placeholder="e.g. hello@codegiant.com"
                    value={aliasInput}
                    disabled={busy}
                    onChange={(e) => {
                      setAliasInput(e.target.value);
                      setAliasSaved("");
                    }}
                  />
                </label>
                <p className="gmailAliasHint">
                  Active From:{" "}
                  <code>
                    {businessName || "Agents Upstairs"} &lt;
                    {senderAlias || v?.account || "connected Gmail address"}&gt;
                  </code>
                  . Any alias must be verified under Gmail → Settings → Accounts
                  → <em>Send mail as</em> on your connected Google account.
                </p>
                <div className="gmailAliasActions">
                  <button
                    type="button"
                    className="btn"
                    disabled={
                      busy || aliasInput.trim() === (senderAlias ?? "").trim()
                    }
                    onClick={() => void saveAlias(aliasInput)}
                  >
                    Save alias
                  </button>
                  {senderAlias && (
                    <button
                      type="button"
                      className="btn"
                      disabled={busy}
                      onClick={() => void saveAlias("")}
                    >
                      Use primary address
                    </button>
                  )}
                </div>
                {aliasSaved && (
                  <p className="gmailAliasStatus" role="status">
                    {aliasSaved}
                  </p>
                )}
              </div>
            )}
          </div>
        );
      })}
      <button className="btn" disabled={busy} onClick={() => void refresh()}>
        Refresh status after authorization
      </button>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
