import { useEffect, useRef, useState } from "react";
import type { CompanyToolsView } from "../../server/extensions/companyTools";
export function OAuthConnect({
  id,
  name,
  busy,
  setBusy,
  manager,
  view,
  request,
  refresh,
}: {
  id: string;
  name: string;
  busy: boolean;
  setBusy: (value: boolean) => void;
  manager: string;
  view: CompanyToolsView;
  request: (input: object) => Promise<unknown>;
  refresh: () => Promise<void>;
}) {
  const row = view.oauth?.find((x) => x.id === id);
  const [pending, setPending] = useState(!!row?.pending);
  const [launching, setLaunching] = useState(false);
  const [error, setError] = useState("");
  const popup = useRef<Window | null>(null);
  useEffect(() => setPending(!!row?.pending), [row?.pending, id]);
  useEffect(() => {
    if (!pending || !manager) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const result = (await request({
          op: "oauth",
          action: "status",
          id,
          manager,
        })) as { pending: boolean; error?: string };
        if (stopped) return;
        if (!result.pending) {
          setPending(false);
          setError(result.error ?? "");
          await refresh();
        } else timer = setTimeout(poll, 2000);
      } catch {
        if (!stopped) {
          setPending(false);
          setError(
            "Could not check authorization. Refresh status and try again.",
          );
        }
      }
    }
    timer = setTimeout(poll, 2000);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [pending, id, manager]);
  async function start() {
    const desktop = !!(window as any).officeDesktop;
    const win = desktop ? null : window.open("about:blank", "_blank");
    if (!desktop && !win) {
      setError("Allow pop-ups and try again.");
      return;
    }
    popup.current = win;
    if (win) win.opener = null;
    setError("");
    setLaunching(true);
    setBusy(true);
    try {
      const result = (await request({
        op: "oauth",
        action: "start",
        id,
        manager,
      })) as { authorizationUrl?: string; pending: boolean; mode?: string };
      const url = new URL(result.authorizationUrl ?? "");
      const direct = result.mode === "direct";
      const host = direct
        ? id === "github"
          ? "github.com"
          : "slack.com"
        : "connect.nango.dev";
      const path =
        id === "github" ? "/login/oauth/authorize" : "/oauth/v2/authorize";
      if (
        !result.pending ||
        result.mode !== row?.mode ||
        url.protocol !== "https:" ||
        (result.mode === "managed"
          ? row?.native
            ? !(
                (id === "github" &&
                  url.href === "https://github.com/login/device") ||
                (id === "slack" &&
                  url.origin === "https://slack.com" &&
                  url.pathname === "/oauth/v2/authorize")
              )
            : url.origin !== row?.origin || url.pathname !== "/authorize"
          : url.hostname !== host) ||
        (direct && url.pathname !== path) ||
        url.port ||
        url.username ||
        url.password
      )
        throw Error();
      if (win) win.location.href = url.href;
      setPending(result.pending);
      await refresh();
    } catch {
      win?.close();
      setError("Could not start authorization. Check setup and try again.");
    } finally {
      setLaunching(false);
      setBusy(false);
    }
  }
  async function cancel() {
    try {
      await request({ op: "oauth", action: "cancel", id, manager });
      popup.current?.close();
      popup.current = null;
      setPending(false);
      await refresh();
    } catch {
      setError("Could not cancel authorization. Refresh status.");
    }
  }
  if (!view.oauth) return <p>Sign-in is unavailable on this host.</p>;
  return (
    <div>
      {row?.configured && row.mode === "nango" && (
        <p>
          Nango hosts authorization and stores provider credentials. Local
          disconnect does not revoke cloud grants. This office only reads data.
          Please review provider permissions before connecting.
        </p>
      )}

      {!row?.configured ? (
        <p role="status">
          {name} sign-in is unavailable in this build. No setup is required on
          your computer.
        </p>
      ) : pending ? (
        <>
          <p role="status">
            {row?.userCode ? (
              <>
                Enter{" "}
                <strong style={{ userSelect: "all" }}>{row.userCode}</strong> at{" "}
                <a
                  href="https://github.com/login/device"
                  target="_blank"
                  rel="noreferrer"
                >
                  GitHub
                </a>
                . Only use this code for your own sign-in.
              </>
            ) : (
              "Authorization pending. Complete it in the provider window."
            )}
          </p>
          <button className="btn" onClick={() => void cancel()}>
            Cancel
          </button>
        </>
      ) : (
        <button
          className="btn primary"
          disabled={!manager || busy || launching}
          onClick={() => void start()}
        >
          Connect {name}
        </button>
      )}
      {(error || row?.error) && <p role="alert">{error || row?.error}</p>}
      <button className="btn" onClick={() => void refresh()}>
        Refresh status
      </button>
    </div>
  );
}
