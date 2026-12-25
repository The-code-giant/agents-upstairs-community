import { visitWork } from "../projects/workLinks";
import { useEffect, useState, useRef } from "react";
import { api } from "../api";
import type { LocalState as State } from "../../server/conversation/localDesk";
import "./localModel.css";

export function LocalModel({
  office,
  info,
  refresh,
}: {
  office: import("../contracts").Office;
  info: NonNullable<
    ReturnType<import("../../server/conversation/localDesk").LocalDesk["status"]>
  >;
  refresh: () => void;
}) {
  const [result, set] = useState<State>();
  const [error, warn] = useState("");
  const [busy, wait] = useState(false);
  const [track, setTrack] = useState(false);
  const [backup, approve] = useState(false);
  const [brief, write] = useState("");
  const [expired, expire] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const expires = result?.expires;
  useEffect(() => {
    expire(false);
    if (!expires) return;
    const id = setTimeout(
      () => expire(true),
      Math.max(0, expires - Date.now()),
    );
    return () => clearTimeout(id);
  }, [expires]);
  async function run(
    kind: "check" | "trial" | "draft",
    recovery?: NonNullable<State["recoveries"]>[number],
  ) {
    if (active.current || info.blocked) return;
    const route =
      kind === "draft" && !recovery && backup ? result?.offer : undefined;
    const tracking = route && track ? result?.tracking : undefined;
    if (
      kind !== "check" &&
      !window.confirm(
        [
          ...(route
            ? [
                "Approve this non-sensitive draft for both destinations?",
                "Codex subscription · " +
                  route.connection +
                  " · " +
                  route.settings.model +
                  " · " +
                  route.settings.effort +
                  " effort first. Only after confirmed quota, use the local model without an effort setting. Up to two attempts, 24,000 tokens reserved each.",
              ]
            : [
                "Send one " +
                  kind +
                  " to " +
                  result?.model +
                  " for " +
                  result?.employee +
                  "?",
              ]),
          info.label +
            " · " +
            info.address +
            " · " +
            result?.model +
            " · " +
            result?.employee,
          ...(info.digest ? ["Pinned SHA256 " + info.digest] : []),
          ...(tracking
            ? [
                "Save the draft in Work. You decide when to send it to " +
                  tracking.reviewers.join(" → ") +
                  " for review using Codex.",
              ]
            : []),
          ...(recovery
            ? [
                "Continue " +
                  recovery.title +
                  "? Confirm the text below is non-sensitive. This replaces the Codex retry with one local attempt. Manager review will wait for your approval.",
              ]
            : []),
          "Only proceed with a trusted offline server.",
          kind === "trial"
            ? "Fictional shipment approval check. No company data."
            : (recovery?.brief ?? brief),
        ].join("\n\n"),
      )
    )
      return;
    approve(false);
    setTrack(false);
    const controller = new AbortController();
    active.current = controller;
    warn("");
    wait(true);
    try {
      const res = await api(
        "/api/" +
          office +
          (info.engine === "ollama" ? "/ollama" : "/lm-studio"),
        {
          method: "POST",
          signal: controller.signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            kind === "check"
              ? { kind }
              : {
                  kind,
                  confirm: true,
                  ticket: result?.ticket,
                  ...(kind === "draft"
                    ? { brief: recovery?.brief ?? brief }
                    : {}),
                  ...(recovery
                    ? { recovery: { seal: recovery.seal, nonSensitive: true } }
                    : {}),
                  ...(route
                    ? {
                        handoff: {
                          seal: route.seal,
                          project: tracking?.seal,
                          nonSensitive: true,
                          approveBoth: true,
                        },
                      }
                    : {}),
                },
          ),
        },
      );
      if (!res.ok) {
        set(undefined);
        warn((await res.text()).slice(0, 190));
        return;
      }
      const next: State = await res.json();
      set(next);
      if (next.state === "draft" && !recovery) write("");
    } catch {
      set(undefined);
      warn("Request interrupted. Check Work receipts before retrying.");
    } finally {
      wait(false);
      active.current = null;
      if (kind !== "check") refresh();
    }
  }
  const stage = result?.state;
  const project = new URLSearchParams(location.search).get("backup");
  const options = result?.recoveries?.filter(
    (item) => !project || item.id === project,
  );
  const panel = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (project && panel.current) {
      panel.current.open = true;
      panel.current.querySelector("summary")?.focus();
      panel.current.scrollIntoView({ block: "center" });
    }
  }, [project]);
  return (
    <details ref={panel} className="panel localModel">
      <summary>
        {info.label} · {info.blocked ? "Unavailable" : "Optional local drafts"}
      </summary>
      {project && (
        <p>
          Continue a waiting draft ·{" "}
          <button
            type="button"
            className="btn"
            onClick={() => visitWork(office, project)}
          >
            Back to Work
          </button>
        </p>
      )}
      {info.blocked ? (
        <p role="status">{info.blocked}</p>
      ) : (
        <>
          <dl>
            <div>
              <dt>Researcher</dt>
              <dd>{info.name}</dd>
            </div>
            <div>
              <dt>Model</dt>
              <dd>
                {info.model}
                {info.digest && (
                  <small>Pinned digest {info.digest.slice(0, 12)}</small>
                )}
              </dd>
            </div>
            <div>
              <dt>Access</dt>
              <dd>No sign-in or key</dd>
            </div>
            <div>
              <dt>Billing</dt>
              <dd>Unverified</dd>
            </div>
            <div>
              <dt>Connection</dt>
              <dd>{info.address}</dd>
            </div>
            <div>
              <dt>Scope</dt>
              <dd>One internal draft</dd>
            </div>
          </dl>
          <small>
            Only use a trusted offline server. Agents Upstairs cannot verify where it
            runs or what it costs. Employee defaults and chat stay unchanged.
          </small>
          <div role="status">
            {result?.model && (
              <strong>
                {info.digest
                  ? "Loaded model matches the pinned digest"
                  : "Loaded model · Snapshot " + result.revision}
              </strong>
            )}
            {busy ? (
              <p>Waiting for the approved response…</p>
            ) : error ? (
              <p>{error}</p>
            ) : expired ? (
              <p>This check expired. Check the model again.</p>
            ) : stage === "detected" ? (
              <p>
                Loaded model detected. Test whether it holds a fictional
                shipment with missing approval. No business data. Up to 64
                output tokens.
              </p>
            ) : stage === "passed" ? (
              <p>
                Compatibility passed · The model chose WAIT. One draft is
                available until{" "}
                {new Date(result!.expires!).toLocaleTimeString()}.
              </p>
            ) : stage === "draft" ? (
              <>
                {result?.deliveredBy && (
                  <strong>Delivered by {result.deliveredBy}</strong>
                )}
                {result?.project ? (
                  <>
                    <p>
                      Draft ready. Review is paused until you resume in Work.
                    </p>
                    <button
                      className="primary"
                      onClick={() => visitWork(office, result.project)}
                    >
                      Open draft in Work
                    </button>
                  </>
                ) : (
                  <p>
                    Draft ready.{" "}
                    {result?.reason ?? "Accept or reject it in Work receipts."}
                  </p>
                )}
                <blockquote>{result?.output}</blockquote>
              </>
            ) : stage === "failed" ? (
              <p>{result?.reason}</p>
            ) : (
              <p>
                Check the model list without sending a prompt or using an AI
                run.
              </p>
            )}
            {result?.event && (
              <small>
                {result.tokens === undefined
                  ? "Usage unknown · Check Runner"
                  : result.tokens.toLocaleString() + " reported tokens"}
              </small>
            )}
          </div>
          {busy ? (
            <button className="btn" onClick={() => active.current?.abort()}>
              Stop waiting
            </button>
          ) : !expired && stage === "detected" ? (
            <button className="primary" onClick={() => run("trial")}>
              Test with fictional data · 1 run
            </button>
          ) : !expired && stage === "passed" ? (
            <>
              {options?.length ? (
                <section className="noteChoice">
                  <strong>Continue work waiting for Codex</strong>
                  {options.map((item) => (
                    <section key={item.id}>
                      <h4>{item.title}</h4>
                      {item.brief !== item.title && (
                        <p style={{ whiteSpace: "pre-wrap" }}>{item.brief}</p>
                      )}
                      <p>
                        Send only this text and drafting instructions to{" "}
                        {info.label}. This replaces the Codex retry. You’ll have{" "}
                        {item.left} project {item.left === 1 ? "run" : "runs"}{" "}
                        left. Review stays paused.
                      </p>
                      <button
                        className="primary"
                        onClick={() => run("draft", item)}
                      >
                        Review local backup · 1 run
                      </button>
                    </section>
                  ))}
                  {!project && <strong>Or start a separate draft</strong>}
                </section>
              ) : null}
              {project && !options?.length && (
                <p role="status">
                  This project is no longer eligible. Check its latest status in
                  Work.
                </p>
              )}
              {!project && (
                <>
                  <label>
                    Non-sensitive brief
                    <textarea
                      rows={4}
                      maxLength={600}
                      value={brief}
                      onChange={(e) => write(e.target.value)}
                    />
                  </label>
                  {result?.offer && (
                    <div className="noteChoice">
                      <label>
                        <input
                          type="checkbox"
                          checked={backup}
                          disabled={busy}
                          onChange={(e) => {
                            approve(e.target.checked);
                            setTrack(false);
                          }}
                        />{" "}
                        Try Codex first and use {info.label} only if Codex hits
                        its limit
                      </label>
                      {backup && (
                        <p role="status">
                          I confirm this brief is non-sensitive and may go to
                          both destinations. Codex uses{" "}
                          {result.offer.connection} ·{" "}
                          {result.offer.settings.model} ·{" "}
                          {result.offer.settings.effort} effort. {info.label}{" "}
                          has no effort setting. Up to 2 attempts, 24,000 tokens
                          reserved each. No switch after a partial answer or
                          error.
                        </p>
                      )}
                      {backup && result.tracking && (
                        <>
                          <label>
                            <input
                              type="checkbox"
                              checked={track}
                              onChange={(e) => setTrack(e.target.checked)}
                            />{" "}
                            Save as a project in Work
                          </label>
                          {track && (
                            <p>
                              Review stays paused. Resume in Work to share the
                              brief and draft with{" "}
                              {result.tracking.reviewers.join(" → ")} using
                              Codex. Up to {result.tracking.reviewers.length}{" "}
                              additional review{" "}
                              {result.tracking.reviewers.length === 1
                                ? "run"
                                : "runs"}
                              .
                            </p>
                          )}
                        </>
                      )}
                    </div>
                  )}
                  <small>
                    Only your text and fixed drafting instructions are sent. No
                    memory, tools or attachments. The brief and reply are saved
                    in this office.{" "}
                    {backup
                      ? "Codex usage may exceed the estimate."
                      : "Up to 384 output tokens."}
                  </small>
                  <button
                    className="primary"
                    disabled={brief.trim().length < 8}
                    onClick={() => run("draft")}
                  >
                    {backup
                      ? "Review both destinations"
                      : "Review and send · 1 run"}
                  </button>
                </>
              )}
            </>
          ) : (
            <button className="btn" onClick={() => run("check")}>
              Check loaded model
            </button>
          )}
        </>
      )}
    </details>
  );
}
