import { ProviderReadiness } from "./ProviderReadiness";
import { useState } from "react";
import { HandoffPractice } from "../templates/HandoffPractice";
import { TokenDetails } from "./TokenDetails";
import { api } from "../api";
import type { Conversations } from "../../server/conversation/conversations";

export const quotaHelp: Record<string, string> = {
  "quota-invalid-usage":
    "The provider reported a limit with an invalid token count. No reply was kept.",
  "quota-partial":
    "An answer started before the limit was reached. The unfinished reply was discarded.",
  "quota-conflicting":
    "The provider reported a limit alongside another failure. Check access and provider activity.",
  "quota-unconfirmed":
    "The provider mentioned a limit without confirming it. Check the account’s remaining allowance.",
};
const help: Record<string, string> = {
  ...quotaHelp,
  ok: "ChatGPT sign-in and CLI checks passed. Model access is confirmed only by a successful run.",
  auth: "Run codex login in Terminal with your ChatGPT account, then check again.",
  incompatible:
    "Update the Codex CLI and check again. This version could not confirm the required restrictions.",
  unsafe:
    "Restart Agents Upstairs without OpenAI or Codex API keys to use your subscription.",
  unavailable:
    "Install the Codex CLI or make it available on the server’s PATH.",
  timeout: "Codex took too long. Check that the CLI responds, then try again.",
  sample: "This sample only supports local questions.",
  quota:
    "Check the next available time in Runner. Changing local limits won’t reset a provider quota.",
};
export function Connection({
  mode,
  office,
  info,
  refresh,
}: {
  mode: string;
  office: string;
  info: ReturnType<import("../../server/runtime/readiness").Readiness["view"]>;
  refresh: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [result, set] = useState("");
  const [testing, mark] = useState(false);
  async function check() {
    if (busy || testing) return;
    setBusy(true);
    set("");
    try {
      const res = await api("/api/setup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "check" }),
      });
      if (res.status === 401 || res.status === 403) {
        set("Unlock the owner session before checking Codex.");
        return;
      }
      if (!res.ok) throw Error();
      const { result } = await res.json();
      refresh();
      set(
        info && (result === "ok" || ["auth", "incompatible", "timeout"].includes(result))
          ? ""
          : help[result] || "Check incomplete. Try again.",
      );
    } catch {
      set("Couldn’t check this device. Reconnect and try again.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel providerPanel" aria-label="AI connection">
      <div className="top" style={{ flexWrap: "wrap", gap: 12 }}>
        <h2>AI connection</h2>
        {mode === "codex" && (
          <button
            className="btn"
            disabled={busy || testing}
            type="button"
            onClick={check}
          >
            {busy ? "Checking…" : "Check Codex"}
          </button>
        )}
      </div>
      {mode === "codex" ? (
        <>
          <p>
            Codex · ChatGPT subscription. AI questions send the message and
            selected context to Codex. No API fallback.
          </p>
          <p role="status">
            {busy
              ? "Checking this device without an AI run…"
              : result ||
                (info?.check
                  ? ""
                  : "Check sign-in and CLI compatibility without sending a prompt or using tokens.")}
          </p>
        </>
      ) : (
        <p>
          {mode === "sample"
            ? help.sample
            : mode === "simulation"
              ? "Simulation · Replies are test data."
              : "Connection checks are disabled on this server."}
        </p>
      )}
      {mode === "codex" && info && (
        <ProviderReadiness
          info={info}
          mark={mark}
          office={office}
          refresh={refresh}
          checking={busy}
        />
      )}
      {mode === "sample" && (
        <div className="providerProof">
          <div className="proofGrid">
            <div>
              Codex CLI<strong>Sample office</strong>
              <small>Device check skipped</small>
            </div>
            <div>
              ChatGPT sign-in<strong>Unchecked</strong>
              <small>No account required</small>
            </div>
            <div>
              Fictional test<strong>Off</strong>
              <small>No subscription use</small>
            </div>
            <div>
              Employee AI<strong>Off</strong>
              <small>Local replies only</small>
            </div>
          </div>
          <p>
            Practice a switch below with fictional data. No provider receives a
            request.
          </p>
        </div>
      )}
      {mode !== "unavailable" && <HandoffPractice />}
    </section>
  );
}
type Turn = ReturnType<Conversations["history"]>[number];
export function ReplyReceipt({
  turn,
  openRunner,
}: {
  turn: Turn;
  openRunner: () => void;
}) {
  const a = turn.receipt;
  if (!a)
    return turn.reply ? (
      <small>
        {turn.local || turn.state === "Report suggestion"
          ? "Local reply · No AI run"
          : "No run receipt available"}
      </small>
    ) : null;
  if (
    turn.state === "Thinking" ||
    turn.state === "Running" ||
    a.status === "running"
  )
    return <small role="status">Waiting for a reply…</small>;
  const waiting = [
    "Waiting for quota",
    "Budget paused",
    "Quiet hours",
  ].includes(turn.state);
  if (waiting && !a.attempts)
    return (
      <small>
        {turn.state} · No run started.{" "}
        <button className="messageAction" type="button" onClick={openRunner}>
          Open Runner ↗
        </button>
      </small>
    );
  if (!a.attempts) return <small>No AI attempt recorded</small>;
  const path = a.delivery ?? a.path;
  const agy = typeof a.model === "string" && a.model.startsWith("agy-");
  const label =
    path === "simulation"
      ? "Simulation"
      : path === "codex-cli"
        ? agy
          ? "AGY CLI"
          : "Codex CLI"
        : "Route unconfirmed";
  return (
    <details
      open={quotaHelp[a.status ?? ""] ? true : undefined}
      style={{ fontSize: "0.86em", overflowWrap: "anywhere", paddingBlock: 4 }}
    >
      <summary style={{ cursor: "pointer" }}>
        {label} ·{" "}
        {a.tokens == null
          ? "Usage unknown"
          : a.tokens.toLocaleString() + " tokens"}
        {a.manual ? " (owner entered)" : ""}
        {a.attempts > 1 ? " · Latest of " + a.attempts : ""}
      </summary>
      <p>
        Requested ·{" "}
        {a.model === "default" ? "Codex default" : a.model || "Model unknown"} ·{" "}
        {a.effort || "unknown"} effort
      </p>
      <p>
        {a.delivery && turn.reply
          ? "Reply received"
          : quotaHelp[a.status ?? ""]
            ? "Stopped · No automatic retry"
            : "Attempt · " + (a.status || "Unknown")}
      </p>
      {a.status === "quota-invalid-usage" && (
        <p>{a.manual
          ? "You verified the token count. The provider limit is separate."
          : "The allowance stays reserved. Verify usage in Runner."}</p>
      )}
      <TokenDetails usage={a.usage ?? undefined} />
      {!turn.reply && (
        <p>
          {a.status === "unsafe"
            ? "The run didn’t pass safety checks. Check the connection before retrying."
            : a.status === "ok"
              ? "The result was withheld. Check the original request and permissions."
              : help[a.status || ""] ||
                "Review the connection and limits before trying again."}
        </p>
      )}
      <button type="button" className="messageAction" onClick={openRunner}>
        Open Runner ↗
      </button>
    </details>
  );
}
