import { workPath } from "../projects/workLinks";
import type { Office } from "../contracts";
import { useState } from "react";
import type { ReceiptHooks } from "../../server/extensions/receiptHooks";
type Preview = ReturnType<ReceiptHooks["preview"]>;
type Journals = ReturnType<ReceiptHooks["list"]>;
type Props = {
  office: Office;
  data: Journals;
  busy: boolean;
  request: (input: object) => Promise<any>;
  update: (lib: any) => void;
  run: (fn: () => Promise<void>) => Promise<void>;
};
const accents = { sage: "#52725a", clay: "#a34b27", ink: "#343642" };
export function Journals({ office, data, busy, request, update, run }: Props) {
  const [draft, set] = useState<{ file: unknown; info: Preview }>();
  const [trusted, trust] = useState("");
  const [error, warn] = useState("");
  function action(fn: () => Promise<void>) {
    void run(async () => {
      warn("");
      try {
        await fn();
      } catch (e) {
        warn(e instanceof Error ? e.message : "Refresh and try again.");
      }
    });
  }
  function preview(source?: File) {
    action(async () => {
      set(undefined);
      trust("");
      if (source && source.size > 8192)
        throw Error("Choose a journal file under 8 KB.");
      let file: unknown = "starter";
      if (source)
        try {
          file = JSON.parse(await source.text());
        } catch {
          throw Error("Choose a valid JSON journal file.");
        }
      const info = await request({ kind: "previewJournal", file });
      set({ file, info });
    });
  }
  function apply(input: object) {
    action(async () => {
      update(await request({ kind: "journal", input }));
      set(undefined);
      trust("");
    });
  }
  return (
    <details className="readHistory" style={{ overflowWrap: "anywhere" }}>
      <summary>
        Decision journals · {data.items.filter((i) => i.enabled).length} enabled
      </summary>
      <p>
        Save a local receipt when you accept work in this office. Only the
        project reference, revision and date appear here. No drafts, network
        access or AI runs.
      </p>
      {data.held && <p>Office paused. New receipts wait until you resume.</p>}
      {error && <p role="alert">{error}</p>}
      <div
        style={{
          display: "flex",
          gap: 12,
          flexWrap: "wrap",
          alignItems: "center",
        }}
      >
        {!data.items.some((i) => i.id === "office-receipts") && (
          <button className="btn" disabled={busy} onClick={() => preview()}>
            Preview Office journal
          </button>
        )}
        <label>
          Import signed journal{" "}
          <input
            style={{ maxWidth: "100%", width: 210 }}
            type="file"
            accept=".json"
            disabled={busy}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) preview(f);
              e.target.value = "";
            }}
          />
        </label>
      </div>
      {draft && (
        <article>
          <h3>
            {draft.info.spec.title} · {draft.info.spec.version}
          </h3>
          <p>
            Sample receipt · {draft.info.spec.filter.density} ·{" "}
            {draft.info.spec.filter.accent}
          </p>
          <p
            style={{
              borderLeft: "4px solid " + accents[draft.info.spec.filter.accent],
              padding: draft.info.spec.filter.density === "compact" ? 6 : 16,
            }}
          >
            Internal acceptance · Sample project · Revision 3
          </p>
          <p>Publisher · {draft.info.publisher}</p>
          <small>Package SHA-256 · {draft.info.digest}</small>
          {draft.file !== "starter" && (
            <label>
              <span id="journal-trust">
                Paste the fingerprint obtained separately from the publisher. A
                valid signature alone does not establish trust.
              </span>
              <input
                aria-label="Publisher fingerprint"
                aria-describedby="journal-trust"
                style={{ maxWidth: "100%" }}
                value={trusted}
                onChange={(e) => trust(e.target.value.trim())}
              />
            </label>
          )}
          {trusted && trusted !== draft.info.publisher && (
            <p role="alert">
              Fingerprint does not match. Check with the publisher.
            </p>
          )}
          <p>
            Install disabled. Enable separately to start recording future
            decisions.
          </p>
          <button
            className="btn"
            disabled={
              busy ||
              (draft.file !== "starter" && trusted !== draft.info.publisher)
            }
            onClick={() =>
              apply({
                op: "install",
                file: draft.file,
                digest: draft.info.digest,
                publisher: draft.info.publisher,
              })
            }
          >
            Install disabled
          </button>
          <button
            className="btn"
            disabled={busy}
            onClick={() => set(undefined)}
          >
            Cancel preview
          </button>
        </article>
      )}
      {data.items.map((i) => {
        const style = i.info?.spec.filter;
        return (
          <article key={i.id}>
            <h3>
              {i.info?.spec.title ?? i.id} ·{" "}
              {i.enabled ? "Enabled" : "Disabled"}
            </h3>
            {!i.info && (
              <p role="alert">
                Could not verify journal. Remove it and check your file.
              </p>
            )}
            <p role="status">
              {i.total} delivered · {i.pending} waiting · {i.failed} failed
            </p>
            {i.deferred > 0 && (
              <p>
                {i.deferred === 1 ? "One entry is" : i.deferred + " entries are"} on recovery hold.
                Open Run controls and run a local check to choose which entries to release.
              </p>
            )}
            {i.info && (
              <details>
                <summary>Package details</summary>
                <p>
                  {i.id} · {i.info.spec.version}
                </p>
                <p>Publisher · {i.info.publisher}</p>
                <p>SHA-256 · {i.info.digest}</p>
              </details>
            )}
            {i.failed > 0 && i.info && data.held && (
              <p>Resume the office before retrying.</p>
            )}
            {i.failed > 0 && i.enabled && i.info && !data.held && (
              <p>Work is safe. Retry to create the missing receipts.</p>
            )}
            <div
              style={{
                display: "flex",
                gap: 8,
                flexWrap: "wrap",
                marginBlock: 12,
              }}
            >
              {i.failed > 0 && i.enabled && (
                <button
                  className="btn"
                  disabled={busy || data.held || !i.info}
                  onClick={() =>
                    apply({ op: "retry", generation: i.generation })
                  }
                >
                  Retry failed receipts
                </button>
              )}
              <button
                className="btn"
                disabled={!i.enabled && (data.held || !i.info)}
                aria-disabled={busy || (!i.enabled && (data.held || !i.info))}
                onClick={() => {
                  if (busy) return;
                  if (
                    i.enabled &&
                    i.failed + i.pending > 0 &&
                    !confirm(
                      "Discard pending and failed receipts? Delivered receipts stay here.",
                    )
                  )
                    return;
                  apply({
                    op: i.enabled ? "disable" : "enable",
                    generation: i.generation,
                  });
                }}
              >
                {i.enabled ? "Disable journal" : "Enable journal"}
              </button>
              <button
                className="btn"
                disabled={busy}
                onClick={() => {
                  if (
                    confirm(
                      "Remove this journal and all its receipts? Original decisions stay in Work.",
                    )
                  )
                    apply({ op: "remove", generation: i.generation });
                }}
              >
                Remove journal
              </button>
            </div>
            {i.total > 10 && <small>Latest 10 receipts</small>}
            {i.recent.map((r) => (
              <p
                key={r.project + r.revision}
                style={{
                  borderLeft: "4px solid " + accents[style?.accent ?? "ink"],
                  padding: style?.density === "compact" ? 6 : 16,
                }}
              >
                Internal acceptance · {new Date(r.at).toLocaleString()}
                <br />
                <small>
                  <a href={workPath(office, r.project)}>
                    Open project {r.project.slice(0, 8)}
                  </a>{" "}
                  · Revision {r.revision}
                </small>
              </p>
            ))}
          </article>
        );
      })}
    </details>
  );
}
