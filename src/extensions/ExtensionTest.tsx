import { useEffect, useState } from "react";
import type { ExtensionTrials } from "../../server/extensions/extensionTrials";
type Trial = Awaited<ReturnType<ExtensionTrials["test"]>>;
export function ExtensionTest({
  change,
  name,
  disabled,
  busy,
  test,
  approve,
  consent = true,
  actionLabel,
}: {
  consent?: boolean;
  actionLabel?: string;
  change: { kind: string };
  name: string;
  disabled: boolean;
  busy: boolean;
  test: () => Promise<Trial>;
  approve: (
    ticket: string,
    onFailure: (message: string) => void,
  ) => Promise<void> | undefined;
}) {
  const [receipt, set] = useState<Trial>();
  const [error, fail] = useState("");
  const [waiting, wait] = useState(false);
  useEffect(() => {
    if (!receipt) return;
    const timer = setTimeout(
      () => {
        set(undefined);
        fail("Test expired. Test offline again.");
      },
      Math.max(0, receipt.expires - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [receipt]);
  return (
    <div className="extensionTest">
      <strong>
        {name} · {change.kind === "install" ? "New access" : "Update access"}
      </strong>
      <p>Test in a temporary office first. No AI runs or live data.</p>
      <button
        type="button"
        className="btn"
        disabled={busy || disabled || waiting}
        onClick={async () => {
          wait(true);
          fail("");
          set(undefined);
          try {
            set(await test());
          } catch (e) {
            fail(e instanceof Error ? e.message : "Test failed. Try again.");
          } finally {
            wait(false);
          }
        }}
      >
        {waiting ? "Testing…" : receipt ? "Test again" : "Test offline"}
      </button>
      <button
        className="primary"
        disabled={busy || disabled || !consent || !receipt || waiting}
        onClick={() => {
          if (!receipt) return;
          const pending = approve(receipt.ticket, fail);
          if (pending) set(undefined);
        }}
      >
        {actionLabel ??
          (change.kind === "install" ? "Install for " : "Update for ")}
        {name}
      </button>
      {error && <p role="alert">{error}</p>}
      {receipt && (
        <div role="status">
          <b>{receipt.result}</b>
          <br />
          Install, pause, resume and removal passed in the temporary office.
          Confirm by {new Date(receipt.expires).toLocaleTimeString()}.<br />
          Saved settings · {receipt.model} · {receipt.effort}. Model responses
          and live access remain untested.
        </div>
      )}
    </div>
  );
}
