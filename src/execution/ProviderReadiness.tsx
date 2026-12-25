import { useEffect, useRef, useState } from "react";
import { ShieldCheck, Monitor, FlaskConical, Inbox } from "lucide-react";
import type { Readiness } from "../../server/runtime/readiness";
import { api } from "../api";


type Info = NonNullable<ReturnType<Readiness["view"]>>;
type Receipt = Awaited<ReturnType<Readiness["act"]>>;
const when = (stamp: number) => new Date(stamp).toLocaleString();
function history(row: Info["trial"]) {
  if (!row) return "No record here";
  return (
    (row.model === "default" ? "Default model" : row.model) +
    " · " +
    row.effort +
    " effort"
  );
}
export function ProviderReadiness({
  info,
  office,
  refresh,
  checking,
  mark,
}: {
  info: Info;
  office: string;
  refresh: () => void;
  checking: boolean;
  mark: (value: boolean) => void;
}) {
  const [pick, select] = useState("");
  const person = info.available.find((p) => p.id === pick) ?? info.available[0];
  const [response, show] = useState<Receipt>();
  const [busy, wait] = useState(false);
  const [error, warn] = useState("");
  const active = useRef<AbortController | null>(null);
  const [, tick] = useState(0);
  const check = info.check;
  const preview =
    response?.kind === "preview" && response.checkedAt === check?.at
      ? response
      : null;
  const until = Math.min(
    check ? check.at + 600000 : Infinity,
    preview && preview.expires > Date.now() ? preview.expires : Infinity,
  );
  useEffect(() => {
    if (!Number.isFinite(until) || until <= Date.now()) return;
    const t = setTimeout(() => tick((x) => x + 1), until - Date.now() + 50);
    return () => clearTimeout(t);
  }, [until]);
  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => {
    if (checking) {
      show(undefined);
      warn("");
    }
  }, [checking]);
  const fresh = check && check.at + 600000 > Date.now() ? check : null;
  const reason =
    info.reason || (!fresh ? "Check Codex again to refresh the sign-in." : "");
  const antigravity = info.programs.find(
    (entry) => entry.name === "Antigravity",
  );
  const claude = info.programs.find((entry) => entry.name === "Claude Code");
  const detectedClis = [
    info.programs[0]?.installed ? "Codex" : null,
    antigravity?.installed ? "Antigravity (agy)" : null,
    claude?.installed ? "Claude Code (claude)" : null,
  ].filter(Boolean);
  async function send(input: object) {
    if (active.current) return;
    const c = new AbortController();
    active.current = c;
    wait(true);
    mark(true);
    warn("");
    show(undefined);
    try {
      const res = await api("/api/" + office + "/codex-trial", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
        signal: c.signal,
      });
      if (!res.ok)
        throw Error(
          res.status === 409
            ? await res.text()
            : "Test unavailable. Reload Runner.",
        );
      const next: Receipt = await res.json();
      show(next);
      if (next.kind === "receipt") refresh();
    } catch (e) {
      warn(
        c.signal.aborted
          ? "Stop requested. Check work receipts for usage."
          : e instanceof Error
            ? e.message
            : "Check work receipts.",
      );
      refresh();
    } finally {
      active.current = null;
      wait(false);
      mark(false);
    }
  }
  return (
    <div className="providerProof">
      <div className="proofGrid">
        <div>
          <Monitor size={17} />
          Codex CLI
          <strong>
            {info.programs[0].installed ? "Detected" : "Not found"}
          </strong>
          <small>
            {fresh?.version ?? info.connection} · {when(info.observedAt)}
          </small>
          <small>
            {detectedClis.length > 0
              ? `Local CLIs: ${detectedClis.join(", ")}`
              : "No local CLIs detected"}
          </small>
        </div>
        <div>
          <ShieldCheck size={17} />
          ChatGPT sign-in
          <strong>
            {fresh?.login
              ? fresh.result === "ok"
                ? "Confirmed"
                : "Signed in · checks failed"
              : fresh
                ? "Unconfirmed"
                : "Unchecked"}
          </strong>
          <small>{fresh ? when(fresh.at) : "Check lasts 10 minutes"}</small>
        </div>
        <div>
          <FlaskConical size={17} />
          Fictional test
          <strong>{info.trial?.state ?? "No test recorded"}</strong>
          <small>
            {info.trial && history(info.trial) + " · " + when(info.trial.at)}
          </small>
        </div>
        <div>
          <Inbox size={17} />
          Last task delivered<strong>{history(info.delivery)}</strong>
          <small>
            {info.delivery
              ? when(info.delivery.at)
              : "In this office on this setup"}
          </small>
        </div>
      </div>
      <p role="status">
        {reason ||
          "ChatGPT sign-in and CLI checks passed. Each assignment still needs permission and available capacity."}
      </p>
      <details>
        <summary>Test a researcher’s settings</summary>
        <p>
          Use a fictional delivery question. The test sends no office records. A
          pass checks the reply format and decision. Model names are requested
          settings.
        </p>
        <div className="testActions">
          <label>
            Researcher
            <select
              disabled={busy || checking || !person}
              value={person?.id ?? ""}
              onChange={(e) => {
                select(e.target.value);
                show(undefined);
                warn("");
              }}
            >
              {!person && <option value="">No available researcher</option>}
              {info.available.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="btn"
            disabled={!!reason || !person || checking || busy}
            onClick={() => send({ kind: "prepare", employee: person?.id })}
          >
            Preview test
          </button>
          {busy && (
            <button
              type="button"
              className="btn"
              onClick={() => active.current?.abort()}
            >
              Stop
            </button>
          )}
        </div>
        {preview && preview.employee === person?.id && (
          <div className="testReview">
            <strong>
              {person.name} · {preview.settings.model} ·{" "}
              {preview.settings.effort} effort
            </strong>
            <blockquote>{preview.prompt}</blockquote>
            <p>
              {preview.connection} · One ChatGPT subscription run. Agents Upstairs
              reserves {preview.reservation.toLocaleString()} tokens. Actual
              usage can exceed the estimate. No paid fallback.
            </p>
            {Date.now() >= preview.expires ? (
              <p>Preview expired. Preview the test again.</p>
            ) : (
              <button
                className="primary"
                type="button"
                disabled={checking || busy || !!reason}
                onClick={() =>
                  send({ kind: "run", ticket: preview.ticket, confirm: true })
                }
              >
                Approve one test
              </button>
            )}
          </div>
        )}
        <div role="status">
          {busy
            ? "Waiting for the test…"
            : response?.kind === "receipt"
              ? response.state +
                " · " +
                (response.tokens == null
                  ? "Usage unknown"
                  : response.tokens.toLocaleString() + " tokens")
              : ""}
        </div>
        {error && <p role="alert">{error}</p>}
      </details>
      <details>
        <summary>Other providers · No automatic fallback</summary>
        <p>
          Only executable files were checked. No sign-in, test or permission to
          receive employee work.
        </p>
        {info.programs.slice(1).map((item) => (
          <div className="otherProgram" key={item.name}>
            <strong>{item.name}{item.name==="Ollama"?" CLI":""}</strong>
            <span>{item.installed ? "Detected" : "Not found"} · Disabled</span>
          </div>
        ))}
        <p>
          Paid APIs are disabled. An explicitly configured local server has a
          separate approval flow.
        </p>
      </details>
    </div>
  );
}
