import { useState } from "react";
import { api } from "../api";
import "./verifier.css";
type View = {
  sample?: boolean;
  practice?: {
    result: string;
    blocked: boolean;
    ack: string;
    resumed: boolean;
  };
  held?: boolean;
  host?: string;
  device?: {
    fingerprint: string;
    revision: number;
    pending: boolean;
    outcome: string;
    last: number;
    request?: { body: { until: number; kind: string } };
  };
  history?: { stamp: number; action: string; fingerprint: string }[];
};
export function Verifier({ office }: { office: string }) {
  const [data, set] = useState<View>();
  const [busy, lock] = useState(false);
  const [error, warn] = useState("");
  const [fingerprint, typeFingerprint] = useState("");
  const [input, write] = useState("");
  const [expected, expect] = useState("");
  const [confirm, ask] = useState(false);
  const d = data?.device;
  async function run(kind: string) {
    if (busy) return;
    lock(true);
    warn("");
    ask(false);
    try {
      let body: unknown;
      if (kind === "pair")
        body = { kind, fingerprint, binding: JSON.parse(input) };
      else if (kind === "receive") body = { kind, answer: JSON.parse(input) };
      else if (kind === "request" || kind === "revoke")
        body = {
          kind,
          revision: d!.revision,
          fingerprint: d!.fingerprint,
          expected: kind === "request" && !d!.pending ? expected : undefined,
        };
      else if (kind !== "refresh") body = { kind };
      const res = await api(
        "/api/" + office + "/verifier",
        body
          ? {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(body),
            }
          : {},
      );
      if (!res.ok) {
        warn((await res.text()).slice(0, 180));
        return;
      }
      set(await res.json());
      write("");
      typeFingerprint("");
      expect("");
    } catch (e) {
      warn(
        e instanceof SyntaxError
          ? "Paste the complete JSON printed by the verifier."
          : "Couldn’t confirm the action. Refresh the verifier.",
      );
    } finally {
      lock(false);
    }
  }
  return (
    <details
      className="panel verifier"
      onToggle={(e) => {
        if (e.currentTarget.open && !data) void run("refresh");
      }}
    >
      <summary>Verify a file on another device</summary>
      <p>
        Compare one file’s SHA-256 fingerprint without transferring its
        contents. This checks a signed report from a device you trust.
      </p>
      {error && <p role="alert">{error}</p>}
      {busy && <p role="status">Checking…</p>}
      {data?.sample ? (
        <>
          <p>
            Practice with a fictional file and two temporary identities. Your
            office stays unchanged.
          </p>
          <button
            className="primary"
            disabled={busy}
            onClick={() => run("practice")}
          >
            Try an offline stop
          </button>
          {data.practice && (
            <ol role="status">
              <li>{data.practice.result}</li>
              <li>
                {data.practice.blocked
                  ? "Late result refused during pause"
                  : "Stop unverified"}
              </li>
              <li>
                {data.practice.ack}
                {data.practice.resumed ? " · Practice resumed" : ""}
              </li>
            </ol>
          )}
        </>
      ) : (
        <>
          <button disabled={busy} onClick={() => run("refresh")}>
            Refresh verifier
          </button>
          {data && (
            <fieldset disabled={busy}>
              {!d ? (
                data.held ? (
                  <p>Pairing is unavailable during a pause.</p>
                ) : !data.host ? (
                  <>
                    <p>
                      Set up one dedicated verifier for this office. You’ll need
                      the Agents Upstairs package on the device. Keep its private
                      state there.
                    </p>
                    <button className="primary" onClick={() => run("start")}>
                      Create office identity
                    </button>
                  </>
                ) : (
                  <>
                    <h3>Connect a trusted device</h3>
                    <p>
                      On the device, choose a new private state filename.
                      Replace FILE with the exact absolute path of a trusted
                      UTF-8 text file up to 1 MiB. Confirm the host key before
                      running.
                    </p>
                    <pre>
                      npm run --silent verifier -- init verifier.sqlite{" "}
                      {data.host} {office} FILE
                    </pre>
                    <label>
                      Public registration JSON
                      <textarea
                        rows={3}
                        value={input}
                        onChange={(e) => write(e.target.value)}
                      />
                    </label>
                    <label>
                      Registration fingerprint from the trusted device
                      <input
                        value={fingerprint}
                        onChange={(e) => typeFingerprint(e.target.value.trim())}
                      />
                    </label>
                    <button
                      disabled={!input || !/^[0-9a-f]{64}$/.test(fingerprint)}
                      className="primary"
                      onClick={() => run("pair")}
                    >
                      Confirm device and file
                    </button>
                  </>
                )
              ) : (
                <>
                  <h3 role="status">{d.outcome}</h3>
                  <small>Device registration · {d.fingerprint}</small>
                  {d.last > 0 && (
                    <p>
                      Last signed response · {new Date(d.last).toLocaleString()}
                    </p>
                  )}
                  {d.pending ? (
                    <p>
                      This device must acknowledge the pause before resume. Send
                      the stop request even if it was offline. An acknowledgment
                      covers this verifier only.
                    </p>
                  ) : data.held ? (
                    <p>Checks are paused.</p>
                  ) : (
                    <label>
                      Expected SHA-256 from a trusted copy
                      <input
                        value={expected}
                        onChange={(e) =>
                          expect(e.target.value.trim().toLowerCase())
                        }
                      />
                    </label>
                  )}
                  {(d.pending || !data.held) && (
                    <button
                      disabled={!d.pending && !/^[0-9a-f]{64}$/.test(expected)}
                      className={d.request ? "" : "primary"}
                      onClick={() => run("request")}
                    >
                      {d.request ? "Replace" : "Create"}{" "}
                      {d.pending ? "stop request" : "file check"}
                    </button>
                  )}
                  {d.request && (
                    <>
                      <p>
                        Expires{" "}
                        {new Date(d.request.body.until).toLocaleTimeString()}. A
                        replacement invalidates this request.
                      </p>
                      <label>
                        Save this request as request.json
                        <textarea
                          readOnly
                          rows={3}
                          value={JSON.stringify(d.request)}
                          onFocus={(e) => e.target.select()}
                        />
                      </label>
                      <button
                        onClick={() => {
                          const link = document.createElement("a");
                          const url = URL.createObjectURL(
                            new Blob([JSON.stringify(d.request)], {
                              type: "application/json",
                            }),
                          );
                          link.href = url;
                          link.download = "request.json";
                          link.click();
                          setTimeout(() => URL.revokeObjectURL(url), 30000);
                        }}
                      >
                        Download request
                      </button>
                      <ResponseCommand key={JSON.stringify(d.request)} />
                      <label>
                        Signed response JSON
                        <textarea
                          rows={3}
                          value={input}
                          onChange={(e) => write(e.target.value)}
                        />
                      </label>
                      <button
                        className="primary"
                        disabled={!input}
                        onClick={() => run("receive")}
                      >
                        Check response
                      </button>
                    </>
                  )}
                  {confirm ? (
                    <>
                      <p>
                        Future results will be refused. The device might still
                        run an outstanding check. Revoking clears its resume
                        block and requires a new pairing.
                      </p>
                      <button onClick={() => ask(false)}>Keep device</button>
                      <button onClick={() => run("revoke")}>
                        Confirm revocation
                      </button>
                    </>
                  ) : (
                    <button onClick={() => ask(true)}>Revoke verifier</button>
                  )}
                </>
              )}
              {!!data.history?.length && (
                <details>
                  <summary>Recent device events</summary>
                  {data.history.map((h, i) => (
                    <p key={i}>
                      {h.action} · {h.fingerprint.slice(0, 10)} ·{" "}
                      {new Date(h.stamp).toLocaleString()}
                    </p>
                  ))}
                </details>
              )}
            </fieldset>
          )}
        </>
      )}
    </details>
  );
}

function ResponseCommand() {
  const [recover, setRecover] = useState(false);
  return (
    <section aria-label="Device command">
      <p aria-live="polite">
        {recover
          ? "Use the same device, state file and request. This retrieves the last signed reply without repeating the check. If unavailable or expired, replace the request in Runner."
          : "Transfer the request to the same device. Use the original state file."}
      </p>
      <pre>
        npm run --silent verifier -- {recover ? "recover" : "respond"}{" "}
        verifier.sqlite &lt; request.json
      </pre>
      <button type="button" onClick={() => setRecover(!recover)}>
        {recover ? "Show original command" : "Recover a lost reply"}
      </button>
    </section>
  );
}
