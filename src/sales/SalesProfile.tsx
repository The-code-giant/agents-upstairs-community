import { useState, useEffect, useRef } from "react";
import { BookOpen, ArrowDownRight } from "lucide-react";
import type { Positioning } from "../../plugins/prospects/positioning";
import { api } from "../api";
type View = Awaited<ReturnType<Positioning["run"]>>;
type Draft = NonNullable<View["preview"]>;
type Field = Draft["offer"];
function Receipt({ source }: { source: Draft["source"] }) {
  return (
    <p className="profileReceipt">
      {source.sample ? "Offline example" : "Static page"} ·{" "}
      {new Date(source.at).toLocaleString()}
      <br />
      {source.url} · {source.hash.slice(0, 12)}
    </p>
  );
}
function Review({
  draft,
  busy,
  run,
}: {
  draft: Draft;
  busy: boolean;
  run: (body: object) => Promise<void>;
}) {
  const [offer, setOffer] = useState(draft.offer),
    [audience, setAudience] = useState(draft.audience),
    [now, tick] = useState(Date.now);
  useEffect(() => {
    const id = setInterval(() => tick(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  const left = Math.ceil((draft.expires - now) / 1000);
  function field(title: string, f: Field | null, change: (f: Field) => void) {
    const original = draft.lines.find((x) => x.line === f?.line);
    return (
      <section>
        <h3>{title}</h3>
        <label>
          Source for {title.toLowerCase()}
          <select
            disabled={busy}
            value={f?.line ?? ""}
            onChange={(e) => {
              const item = draft.lines.find(
                (x) => x.line === Number(e.target.value),
              );
              if (item)
                change({ line: item.line, text: item.text.slice(0, 160) });
            }}
          >
            <option value="" disabled>
              Choose a source line
            </option>
            {draft.lines.map((x) => (
              <option key={x.line} value={x.line}>
                {x.line} · {x.text.slice(0, 65)}
              </option>
            ))}
          </select>
        </label>
        {original && f ? (
          <>
            <blockquote>“{original.text}”</blockquote>
            <label>
              Your {title.toLowerCase()}
              <textarea
                disabled={busy}
                rows={3}
                required
                minLength={2}
                maxLength={160}
                value={f.text}
                onChange={(e) =>
                  change({
                    ...f,
                    text: e.target.value.replace(/[\r\n\t]+/g, " "),
                  })
                }
              />
            </label>
            {title === "Audience" && (
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => setAudience(null)}
              >
                Leave audience unknown
              </button>
            )}
          </>
        ) : (
          <p>Unknown. Choose a line if the page identifies your customers.</p>
        )}
      </section>
    );
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void run({
          kind: "save",
          token: draft.token,
          offer,
          audience,
          confirm: true,
        });
      }}
    >
      <div className="profileIntro">
        <strong>Review your draft</strong> ·{" "}
        {left > 0
          ? "Expires in " +
            Math.floor(left / 60) +
            ":" +
            String(left % 60).padStart(2, "0")
          : "Expired · discard and read again"}
        <Receipt source={draft.source} />
        <p>
          These suggestions use page text. Check each quote and correct the
          wording. Changing the source replaces that field.
        </p>
      </div>
      <div className="profilePair">
        {field("Offer", offer, setOffer)}
        {field("Audience", audience, setAudience)}
      </div>
      <div className="salesChoices">
        <button className="primary" disabled={busy || left <= 0}>
          Confirm sales profile
        </button>
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() => run({ kind: "discard", token: draft.token })}
        >
          Discard draft
        </button>
      </div>
    </form>
  );
}
export function SalesProfile({
  office,
  useAudience,
}: {
  office: string;
  useAudience: (value: string) => void;
}) {
  const [data, set] = useState<View>(),
    [busy, pending] = useState(false),
    [error, warn] = useState(""),
    [url, choose] = useState("");
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), [office]);
  async function run(body: object) {
    if (busy) return;
    const controller = new AbortController();
    request.current = controller;
    pending(true);
    warn("");
    try {
      const res = await api("/api/" + office + "/positioning", {
        method: "POST",
        signal: controller.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw Error();
      const result: View = await res.json();
      if (controller.signal.aborted) return;
      set(result);
      choose(result.urls[0] ?? "");
      if (result.copy) useAudience(result.copy);
    } catch {
      if (controller.signal.aborted) return;
      warn(
        "Couldn’t finish. Check the page, permissions and wording. Refresh to load the latest saved version and discard unsaved changes.",
      );
    } finally {
      if (!controller.signal.aborted) pending(false);
    }
  }
  const saved = data?.profile;
  return (
    <details
      className="salesDay researchKeys productBrief"
      onToggle={(e) => {
        if (e.currentTarget.open && !data) void run({ kind: "view" });
      }}
    >
      <summary>
        <BookOpen size={17} /> What you sell &amp; who it helps
      </summary>
      {busy && <p role="status">Loading sales profile…</p>}
      {error && (
        <div role="alert">
          {error}{" "}
          <button className="btn" onClick={() => run({ kind: "view" })}>
            Refresh profile
          </button>
        </div>
      )}
      {data?.held && (
        <p>
          Research paused. Resume this workspace before reading or using a
          profile.{" "}
          <button className="btn" onClick={() => run({ kind: "view" })}>
            Refresh profile
          </button>
        </p>
      )}
      {data &&
        (data.preview ? (
          <Review
            key={data.preview.token}
            draft={data.preview}
            run={run}
            busy={busy}
          />
        ) : (
          <>
            {saved ? (
              <section>
                <strong>Confirmed for Sales</strong> ·{" "}
                {new Date(saved.at).toLocaleString()}
                <Receipt source={saved.source} />
                <div className="profilePair">
                  {(["offer", "audience"] as const).map((k) => {
                    const f = saved[k];
                    return (
                      <section key={k}>
                        <h3>{k === "offer" ? "Offer" : "Audience"}</h3>
                        <p>{f?.text ?? "Unknown"}</p>
                        {f && f.text !== f.original && (
                          <small>
                            Owner wording · compare with the source below
                          </small>
                        )}
                        {f && (
                          <blockquote>
                            Line {f.line} · “{f.original}”
                          </blockquote>
                        )}
                      </section>
                    );
                  })}
                </div>
                <div className="salesChoices">
                  {saved.audience && (
                    <button
                      className="btn"
                      disabled={busy || data.held}
                      onClick={() =>
                        run({ kind: "copy", revision: data.revision })
                      }
                    >
                      Use audience in assessment <ArrowDownRight size={16} />
                    </button>
                  )}
                  <button
                    className="btn"
                    disabled={busy}
                    onClick={() => {
                      if (
                        confirm(
                          "Remove this profile from Sales? Existing prospect records stay unchanged.",
                        )
                      )
                        void run({ kind: "remove", revision: data.revision });
                    }}
                  >
                    Remove profile
                  </button>
                </div>
              </section>
            ) : (
              <p>
                Start with one page. Review the suggested offer and audience
                before saving anything to Sales.
              </p>
            )}
            {!data.urls.length ? (
              <p>
                No pages approved. Ask the workspace host to add an exact public
                HTTPS address to COMPANYOS_PUBLIC_PAGES.
              </p>
            ) : (
              <>
                <p>
                  {data.sample
                    ? "Try a fictional business offline. No network requests or AI runs."
                    : "Only the selected URL is requested. The site sees the server address. No AI runs."}{" "}
                  {saved && "Confirming another draft replaces this profile."}
                </p>
                <div className="salesChoices">
                  <label>
                    Product page
                    <select
                      disabled={busy || data.held}
                      value={url}
                      onChange={(e) => choose(e.target.value)}
                    >
                      {data.urls.map((x) => (
                        <option key={x}>{x}</option>
                      ))}
                    </select>
                  </label>
                  <button
                    className="btn"
                    disabled={busy || data.held}
                    onClick={() => {
                      if (
                        data.sample ||
                        confirm("Read this public page once? " + url)
                      )
                        void run({
                          kind: "preview",
                          revision: data.revision,
                          url,
                          confirm: true,
                        });
                    }}
                  >
                    {data.sample ? "Try sample page" : "Read product page once"}
                  </button>
                </div>
              </>
            )}
          </>
        ))}
    </details>
  );
}
