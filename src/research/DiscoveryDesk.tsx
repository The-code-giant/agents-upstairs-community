import { useLayoutEffect, useEffect, useRef, useState } from "react";
import { Search, FileSearch, Inbox } from "lucide-react";
import type { Discovery } from "../../plugins/prospects/discovery";
import { WebsiteReview } from "./WebsiteReview";
import type { Staged } from "../../plugins/prospects/discovery";
import { api } from "../api";
import "./discovery.css";
type View = ReturnType<Discovery["run"]>;
const fmt = (at: number) => new Date(at).toLocaleString();
export function DiscoveryDesk(props: { office: string; sales: () => void }) {
  return <DiscoverySession key={props.office} {...props} />;
}
function DiscoverySession({
  office,
  sales,
}: {
  office: string;
  sales: () => void;
}) {
  const [site, inspect] = useState<Staged>();
  const [data, set] = useState<View>(),
    [busy, pending] = useState(false),
    [error, warn] = useState(""),
    [picked, pick] = useState<string[]>([]),
    [removing, remove] = useState(""),
    [note, announce] = useState("");
  const source = useRef<File | null>(null),
    request = useRef<AbortController | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  // Move focus in the commit that reveals the result. A later animation
  // frame could steal focus from a keyboard user already on the next action.
  const focusResult = useRef(false);
  useLayoutEffect(() => {
    if (!busy && focusResult.current) {
      focusResult.current = false;
      heading.current?.focus();
    }
  }, [busy, data, error]);
  const q = data?.quote,
    h = data?.hits;
  async function run(body: { kind: string; [key: string]: unknown }) {
    if (busy) return;
    const controller = new AbortController();
    request.current = controller;
    pending(true);
    warn("");
    announce("");
    try {
      if (body.kind === "quote" && !data?.sampleOnly) {
        const file = source.current;
        if (!file || file.size === 0 || file.size > 262144)
          throw Error("Choose a non-empty CSV up to 256 KB.");
        const bytes = await file.arrayBuffer();
        const hash = Array.from(
          new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
          (n) => n.toString(16).padStart(2, "0"),
        ).join("");
        body.file = { label: file.name, bytes: bytes.byteLength, hash };
      }
      if (body.kind === "search" && !data?.sampleOnly) {
        if (!source.current) throw Error("Choose your CSV again.");
        body.csv = new TextDecoder("utf-8", {
          fatal: true,
          ignoreBOM: true,
        }).decode(await source.current.arrayBuffer());
      }
      const res = await api("/api/" + office + "/discovery", {
        method: "POST",
        signal: controller.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok)
        throw Error(
          [409, 413].includes(res.status)
            ? await res.text()
            : "Reload the workspace to check your access.",
        );
      const next: View = await res.json();
      if (controller.signal.aborted) return;
      set(next);
      pick([]);
      remove("");
      if (!next?.quote) source.current = null;
      if (body.kind === "stage")
        announce(
          picked.length + " saved for research. No assessments were changed.",
        );
      if (body.kind === "remove") announce("Removed from the research tray.");
      if (body.kind !== "view") focusResult.current = true;
    } catch (e) {
      if (controller.signal.aborted) return;
      if (body.kind === "search" || body.kind === "stage") {
        source.current = null;
        pick([]);
        set((last) => (last ? { ...last, quote: null, hits: null } : last));
        focusResult.current = true;
      }
      if (!controller.signal.aborted)
        warn(
          e instanceof TypeError
            ? "Check the connection and use a UTF-8 CSV."
            : (e as Error).message,
        );
    } finally {
      if (!controller.signal.aborted) pending(false);
    }
  }
  useEffect(() => {
    void run({ kind: "view" });
    return () => {
      request.current?.abort();
      source.current = null;
    };
  }, [office]);
  const restart = () => run({ kind: "discard", token: q?.token ?? h?.token });
  return (
    <section className="panel salesDay findDesk">
      <div className="top">
        <h2 tabIndex={-1} ref={heading}>
          {q ? "Review search" : h ? "Choose businesses" : "Find businesses"}
        </h2>
        <button className="btn" onClick={sales}>
          Open Sales
        </button>
      </div>
      {site && (
        <WebsiteReview
          key={site.id}
          office={office}
          item={site}
          close={() => inspect(undefined)}
        />
      )}
      {busy && <p role="status">Checking your local directory…</p>}
      {error && <p role="alert">{error}</p>}
      {note && <p role="status">{note}</p>}
      {data === null && (
        <p>Enable research in Sales to search an approved directory.</p>
      )}
      {data && (
        <>
          {data.held ? (
            <p>
              Research is paused. Resume this workspace and reload to continue.
            </p>
          ) : q ? (
            <section className="sourceQuote">
              <span className="kicker">One local search · $0 · No AI runs</span>
              <h3>
                {q.category} · {q.region}
              </h3>
              <p>
                {q.file.label} · {q.file.bytes.toLocaleString()} bytes · File ID{" "}
                {q.file.hash.slice(0, 12)}
              </p>
              <p>
                Up to 10 new businesses. Only this local service will read the
                directory. No websites, CRM accounts or paid services will be
                contacted. Approval expires {fmt(q.expires)}.
              </p>
              <div className="salesChoices">
                <button
                  disabled={busy}
                  className="primary"
                  onClick={() =>
                    run({
                      kind: "search",
                      token: q.token,
                      cost: 0,
                      confirm: true,
                    })
                  }
                >
                  Approve search · $0
                </button>
                <button className="btn" disabled={busy} onClick={restart}>
                  Cancel
                </button>
              </div>
            </section>
          ) : h ? (
            <section>
              <div className="salesCallout">
                <div>
                  <span className="kicker">
                    {h.origin.category} · {h.origin.region}
                  </span>
                  <h2>
                    {h.rows.length} new · {h.scanned} rows checked
                  </h2>
                  <p>
                    {h.duplicates} duplicates or already known · {h.invalid}{" "}
                    invalid · {h.extra} beyond limit ·{" "}
                    {h.scanned -
                      h.invalid -
                      h.duplicates -
                      h.rows.length -
                      h.extra}{" "}
                    outside search
                  </p>
                </div>
                <button className="btn" disabled={busy} onClick={restart}>
                  New search
                </button>
              </div>
              <p>
                Temporary results from {h.origin.file.label}. Reopening
                Discovery or starting a new search clears unsaved results. Save
                selected businesses by {fmt(h.expires)}.
              </p>
              {!h.rows.length && (
                <p>
                  Try a broader category or region. Check the file headings and
                  HTTPS addresses.
                </p>
              )}
              <div className="directoryResults">
                {h.rows.map((r) => (
                  <label key={r.domain}>
                    <input
                      type="checkbox"
                      checked={picked.includes(r.domain)}
                      disabled={busy}
                      onChange={(e) =>
                        pick(
                          e.target.checked
                            ? [...picked, r.domain]
                            : picked.filter((x) => x !== r.domain),
                        )
                      }
                    />
                    <span>
                      <strong>{r.name}</strong>
                      <br />
                      {r.domain}
                      <br />
                      <small>
                        {r.category} · {r.region} · Row {r.line}
                      </small>
                    </span>
                  </label>
                ))}
              </div>
              {!!h.rows.length && (
                <div className="salesChoices">
                  <button
                    disabled={!picked.length || busy}
                    className="primary"
                    onClick={() =>
                      run({
                        kind: "stage",
                        token: h.token,
                        domains: picked,
                        confirm: true,
                      })
                    }
                  >
                    Add to research tray ({picked.length})
                  </button>
                  <small>
                    Only selected rows are saved. The rest will be discarded.
                  </small>
                </div>
              )}
            </section>
          ) : (
            <form
              className="directorySearch"
              onSubmit={(e) => {
                e.preventDefault();
                const fields = new FormData(e.currentTarget);
                source.current = fields.get("directory") as File | null;
                void run({
                  kind: "quote",
                  file: null,
                  category: fields.get("category"),
                  region: fields.get("region"),
                });
              }}
            >
              <div className="sourceIntro">
                <FileSearch size={26} />
                <div>
                  <h3>
                    {data.sampleOnly
                      ? "Fictional local directory"
                      : "Your business directory"}
                  </h3>
                  <p>
                    {data.sampleOnly
                      ? "Try ten dental clinics or a bookshop in Vancouver. This preview uses fictional data only."
                      : "Choose a CSV you are authorized to use. Review the source and cost before searching."}
                  </p>
                </div>
              </div>
              {!data.sampleOnly && (
                <>
                  <label>
                    Directory CSV
                    <input
                      required
                      disabled={busy}
                      type="file"
                      name="directory"
                      accept=".csv,text/csv"
                    />
                  </label>
                  <details>
                    <summary>CSV format and example</summary>
                    <p>
                      UTF-8 · up to 256 KB and 3,000 rows · one business per
                      line. Use only these four columns. Quote fields containing
                      commas. Leave out personal and contact information.
                    </p>
                    <code>
                      name,website,category,region
                      <br />
                      Juniper Dental,https://juniper.example,Dental
                      clinic,Vancouver
                    </code>
                  </details>
                </>
              )}
              <div className="findInputs">
                <label>
                  Category
                  <input
                    name="category"
                    required
                    minLength={2}
                    maxLength={100}
                    disabled={busy}
                    placeholder="Dental clinic"
                    defaultValue={data.sampleOnly ? "Dental" : ""}
                  />
                </label>
                <label>
                  Region
                  <input
                    name="region"
                    required
                    minLength={2}
                    maxLength={100}
                    disabled={busy}
                    placeholder="Vancouver"
                    defaultValue={data.sampleOnly ? "Vancouver" : ""}
                  />
                </label>
                <button className="primary" disabled={busy}>
                  <Search size={16} />
                  Review search
                </button>
              </div>
            </form>
          )}
          <section className="tray">
            <h3>
              <Inbox size={18} /> Research tray · {data.tray.length}
            </h3>
            <p>
              {data.tray.length
                ? "Directory entries are unverified. Fit, contact history and permission remain unknown until checked."
                : "Save businesses here to research later. Adding a business never authorizes contact."}
            </p>
            {data.tray.map((r) => (
              <article key={r.id}>
                <div>
                  <strong>{r.name}</strong> · {r.domain}
                  <p>
                    {r.category} · {r.region}
                  </p>
                  <small>
                    {r.existing
                      ? "Already assessed · " + r.existing
                      : "Awaiting research"}
                  </small>
                  {!r.existing && !data.held && !q && !h && (
                    <div>
                      <button
                        className="btn"
                        disabled={busy}
                        onClick={() => inspect(r)}
                      >
                        Website evidence
                      </button>
                    </div>
                  )}
                  <details>
                    <summary>Source details</summary>
                    <p>
                      {r.website}
                      <br />
                      {r.origin.file.label} · Row {r.line} ·{" "}
                      {r.origin.file.hash.slice(0, 12)}
                      <br />
                      Searched {fmt(r.origin.at)} · Added {fmt(r.added)}
                    </p>
                  </details>
                </div>
                {!data.held &&
                  !h &&
                  !q &&
                  (removing === r.id ? (
                    <div className="salesChoices">
                      <button
                        disabled={busy}
                        className="btn"
                        onClick={() =>
                          run({ kind: "remove", id: r.id, confirm: true })
                        }
                      >
                        Remove entry and evidence
                      </button>
                      <button className="btn" onClick={() => remove("")}>
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      disabled={busy}
                      className="btn"
                      onClick={() => remove(r.id)}
                    >
                      Remove
                    </button>
                  ))}
              </article>
            ))}
          </section>
        </>
      )}
    </section>
  );
}
