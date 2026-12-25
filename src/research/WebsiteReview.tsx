import { useEffect, useRef, useState } from "react";
import { X, Globe } from "lucide-react";
import { api } from "../api";
import type { WebsiteEvidence } from "../../plugins/prospects/websiteEvidence";
import type { Staged } from "../../plugins/prospects/discovery";
type View = Awaited<ReturnType<WebsiteEvidence["run"]>>;
export function WebsiteReview({
  office,
  item,
  close,
}: {
  office: string;
  item: Staged;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null),
    controller = useRef<AbortController | null>(null);
  const [data, set] = useState<View>(),
    [busy, pending] = useState(false),
    [error, warn] = useState(""),
    [url, choose] = useState(""),
    [picked, pick] = useState<Record<string, number>>({}),
    [removing, remove] = useState(false),
    [notice, say] = useState("");
  const preview = data?.preview,
    evidence = preview ?? data?.saved;
  const [seconds, left] = useState(600);
  useEffect(() => {
    if (!preview) return;
    const tick = () =>
      left(Math.max(0, Math.ceil((preview.expires - Date.now()) / 1000)));
    tick();
    const timer = setInterval(tick, 1000);
    return () => {
      clearInterval(timer);
      void api("/api/" + office + "/website-evidence", {
        method: "POST",
        keepalive: true,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "discard",
          id: item.id,
          token: preview.token,
        }),
      }).catch(() => {});
    };
  }, [preview, office, item.id]);
  useEffect(() => {
    if (preview && seconds === 0 && !busy) {
      set((d) => d && { ...d, preview: null });
      pick({});
      warn("Preview expired. Read the page again to choose new quotes.");
    }
  }, [seconds, busy, preview]);
  async function run(body: { kind: string; [key: string]: unknown }) {
    if (busy) return;
    const signal = (controller.current = new AbortController()).signal;
    pending(true);
    warn("");
    say("");
    try {
      const res = await api("/api/" + office + "/website-evidence", {
        method: "POST",
        signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, id: item.id }),
      });
      if (!res.ok) throw Error();
      const next: View = await res.json();
      if (signal.aborted) return;
      left(600);
      set(next);
      choose(next.allowed[0] ?? "");
      pick({});
      remove(false);
      if (body.kind === "save") say("Selected quotes saved to this business.");
      if (body.kind === "remove") say("Saved quotes removed.");
      dialog.current?.scrollTo(0, 0);
    } catch {
      if (!signal.aborted)
        warn(
          "Page or assignment unavailable. Check the approved URL and refresh if this entry changed, was paused or expired.",
        );
    } finally {
      if (!signal.aborted) pending(false);
    }
  }
  useEffect(() => {
    const d = dialog.current!;
    d.showModal();
    void run({ kind: "view" });
    return () => {
      controller.current?.abort();
      d.close();
    };
  }, []);
  const choices = Object.entries(picked)
    .filter(([, line]) => line)
    .map(([topic, line]) => ({ topic, line }));
  return (
    <dialog
      ref={dialog}
      aria-labelledby="reviewWebsite"
      className="reviewWebsite"
      onCancel={close}
    >
      <header>
        <div>
          <small>Website evidence · {item.domain}</small>
          <h2 id="reviewWebsite">{item.name}</h2>
        </div>
        <button
          className="btn"
          aria-label="Close website evidence"
          onClick={close}
        >
          <X size={18} />
        </button>
      </header>
      {error && (
        <p role="alert">
          {error}{" "}
          <button className="btn" onClick={() => run({ kind: "view" })}>
            Refresh evidence
          </button>
        </p>
      )}
      {busy && <p role="status">Checking access and evidence…</p>}
      {notice && <p role="status">{notice}</p>}
      {data && !preview && (
        <>
          {!data.allowed.length ? (
            <p>
              {data.sample
                ? "The sample pages are available for Juniper Dental and Cedar Dental."
                : "No approved page for this business. Ask your host to configure an exact address in COMPANYOS_PUBLIC_PAGES."}{" "}
              Unchecked topics stay unknown.
            </p>
          ) : (
            <>
              <label>
                Approved page
                <select
                  disabled={busy}
                  value={url}
                  onChange={(e) => choose(e.target.value)}
                >
                  {data.allowed.map((x) => (
                    <option key={x}>{x}</option>
                  ))}
                </select>
              </label>
              <p>
                {data.sample
                  ? "This fictional page is stored offline."
                  : "One public request. The website sees the server address and requested path. No cookies, redirects or linked pages."}{" "}
                $0 · No AI runs.
              </p>
              <button
                disabled={busy}
                className="primary"
                onClick={() =>
                  run({
                    kind: "preview",
                    office,
                    url,
                    confirm: true,
                    revision: data.revision,
                  })
                }
              >
                <Globe size={17} />
                {data.sample ? "Read sample website" : "Approve one page read"}
              </button>
            </>
          )}
        </>
      )}
      {data?.unavailable && (
        <p>
          Previous source is no longer approved. Remove the tray entry to erase
          its saved quotes.
        </p>
      )}
      {data?.stale && data.saved && (
        <p>
          Saved quotes are at least 30 days old. Check the page again before
          relying on them.
        </p>
      )}
      {preview && data?.saved && (
        <details>
          <summary>Previous quotes · {data.saved.source.url}</summary>
          {data.saved.signals.flatMap((s) =>
            s.quotes.map((q) => (
              <p key={s.topic}>
                {s.topic} · {q.text}
              </p>
            )),
          )}
        </details>
      )}
      {preview && !preview.signals.some((s) => s.quotes.length) && (
        <p>No matching quotes on this page. Discard this preview to return.</p>
      )}
      {evidence && (
        <section>
          <h3>{preview ? "Choose quotes to keep" : "Saved evidence"}</h3>
          <small>
            {evidence.source.sample ? "Offline sample" : "Static HTML"} ·{" "}
            {new Date(evidence.source.at).toLocaleString()} ·{" "}
            {evidence.source.hash.slice(0, 12)}
            <br />
            {evidence.source.url}
          </small>
          <p>
            These are phrase matches. A mention may refer to someone else or
            deny a claim. Check the exact wording. Missing information stays
            unknown.
          </p>
          {preview && (
            <p>
              Keep one quote per topic. {Math.floor(seconds / 60)}m{" "}
              {seconds % 60}s left.{" "}
              {data?.saved && "Saving replaces the previous set."}
            </p>
          )}
          <div className="topics">
            {evidence.signals.map((s) => (
              <section key={s.topic}>
                <h4>{s.topic}</h4>
                {!s.quotes.length && <p>Unknown</p>}
                {s.quotes.map((q) => (
                  <label key={q.line}>
                    {preview && (
                      <input
                        type="radio"
                        name={s.topic}
                        aria-label={"Keep " + s.topic + " line " + q.line}
                        checked={picked[s.topic] === q.line}
                        disabled={busy}
                        onChange={(e) =>
                          pick({
                            ...picked,
                            [s.topic]: e.target.checked ? q.line : 0,
                          })
                        }
                      />
                    )}
                    <span>
                      <small
                        className={
                          q.confidence === "Ambiguous" ? "uncertain" : ""
                        }
                      >
                        {q.confidence} · Line {q.line}
                      </small>
                      <br />“{q.text}”
                    </span>
                  </label>
                ))}
                {preview && s.quotes.length > 0 && (
                  <label>
                    <input
                      type="radio"
                      name={s.topic}
                      checked={!picked[s.topic]}
                      disabled={busy}
                      onChange={() => pick({ ...picked, [s.topic]: 0 })}
                    />
                    Skip {s.topic.toLowerCase()}
                  </label>
                )}
              </section>
            ))}
          </div>
          {preview ? (
            <div className="salesChoices">
              <button
                disabled={busy || !seconds || !choices.length}
                className="primary"
                onClick={() =>
                  run({
                    kind: "save",
                    choices,
                    token: preview.token,
                    confirm: true,
                  })
                }
              >
                Save selected quotes
              </button>
              <button
                disabled={busy}
                className="btn"
                onClick={() => run({ kind: "discard", token: preview.token })}
              >
                Discard preview
              </button>
            </div>
          ) : (
            data && (
              <div className="salesChoices">
                {removing ? (
                  <>
                    <button
                      className="btn"
                      disabled={busy}
                      onClick={() =>
                        run({
                          kind: "remove",
                          revision: data.revision,
                          confirm: true,
                        })
                      }
                    >
                      Confirm clearing quotes
                    </button>
                    <button className="btn" onClick={() => remove(false)}>
                      Cancel
                    </button>
                  </>
                ) : (
                  <button
                    className="btn"
                    disabled={busy}
                    onClick={() => remove(true)}
                  >
                    Clear evidence
                  </button>
                )}
              </div>
            )
          )}
        </section>
      )}
    </dialog>
  );
}
