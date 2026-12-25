import { OAuthConnect } from "./OAuthConnect";
import { useState } from "react";
import type { CompanyToolsView } from "../../server/extensions/companyTools";

export function ServiceConnection({
  service,
  view,
  request,
  refresh,
}: {
  service: {
    id: string;
    name: string;
    action: string;
    scope: string;
    guide: string;
  };
  view: CompanyToolsView;
  request: (input: object) => Promise<unknown>;
  refresh: () => Promise<void>;
}) {
  const [manager, setManager] = useState(
    view.oauth?.find((x) => x.id === service.id && x.pending)?.manager ??
      view.services?.find((x) => x.id === service.id)?.manager ??
      view.managers[0]?.id ??
      "",
  );

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const entry = view.services?.find(
    (x) => x.id === service.id && x.manager === manager,
  );
  async function act(action: "refresh" | "disconnect") {
    setError("");
    setBusy(true);
    try {
      await request({
        op: "service",
        action,
        id: service.id,
        manager,
      });
      await refresh();
    } catch (e) {
      await refresh();
      setError(
        "Could not update access. Refresh status and check the provider permissions.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="serviceConnection">
      <p>{service.action}</p>
      <p>{service.scope}</p>
      <p>
        <a href={service.guide} target="_blank" rel="noreferrer">
          {service.name} API guide ↗
        </a>
      </p>
      <p>
        {view.oauth?.some((x) => x.id === service.id && x.native)
          ? "This computer stores access and renews it when your manager needs a fresh check. Disconnect here to remove local access. "
          : entry?.mode === "managed" ||
              view.oauth?.some(
                (x) => x.id === service.id && x.mode === "managed",
              )
            ? "Agents Upstairs stores your grant securely on its authorization service. Your manager can check this account when planning until you disconnect or revoke access. "
            : entry ||
                view.oauth?.some((x) => x.id === service.id && x.configured)
              ? "Temporary connections end after one hour or when the host restarts. "
              : ""}
        Summaries are fresh for 15 minutes. This connection does not make
        writes.
      </p>
      {!view.services ? (
        <p>Service connections are unavailable on this host.</p>
      ) : (
        <>
          <label>
            Manager{" "}
            <select
              disabled={
                busy ||
                !!view.oauth?.find((x) => x.id === service.id && x.pending)
              }
              value={manager}
              onChange={(e) => {
                setManager(e.target.value);
              }}
            >
              <option value="">Choose a manager</option>
              {view.services
                ?.filter(
                  (x) =>
                    x.id === service.id &&
                    !view.managers.some((m) => m.id === x.manager),
                )
                .map((x) => (
                  <option key={x.manager} value={x.manager}>
                    Former manager · disconnect
                  </option>
                ))}
              {view.managers.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </label>
          {entry && (
            <p>
              {entry.error
                ? `Check access: ${entry.error}`
                : entry.mode === "managed" &&
                    (!entry.checked ||
                      entry.expires <= Date.now() ||
                      Date.now() - entry.checked >= 900000)
                  ? "Connected. Your manager will check again when planning."
                  : entry.expires <= Date.now()
                    ? "Connection expired"
                    : Date.now() - entry.checked > 900000
                      ? "Summary stale. Refresh to update"
                      : entry.summary}
            </p>
          )}
          {!entry && service.id !== "vercel" && (
            <OAuthConnect
              busy={busy}
              setBusy={setBusy}
              id={service.id}
              name={service.name}
              manager={manager}
              view={view}
              request={request}
              refresh={refresh}
            />
          )}
          {!entry && service.id === "vercel" && (
            <p>Vercel sign-in is unavailable in this build.</p>
          )}
          {entry && (
            <>
              {entry.mode === "nango" && (
                <p>
                  Disconnect ends local access. Revoke the cloud grant
                  separately in Nango and at the provider.
                </p>
              )}
              <button
                className="btn"
                disabled={busy || !manager}
                onClick={() => void act("refresh")}
              >
                Refresh
              </button>
              <button
                className="btn"
                disabled={busy || !manager}
                onClick={() => void act("disconnect")}
              >
                Disconnect
              </button>
            </>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
