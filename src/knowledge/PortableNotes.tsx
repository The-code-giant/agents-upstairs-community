import { useState } from "react";
import { editedNote } from "../../sdk/extensions/markdown";
import { api } from "../api";
import type { Office } from "../contracts";
import type { Obsidian } from "../../server/knowledge/obsidian";
import "./portableNotes.css";
type Proposal = ReturnType<typeof editedNote>;
type Comparison = ReturnType<Obsidian["transfer"]>;
type Review = Extract<Comparison, { state: "conflict" | "ready" }>;
type PendingFile = { label: string; proposal: Proposal };
async function fingerprint(text: string) {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return Array.from(new Uint8Array(bytes), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}
async function folderChanges(
  files: File[],
  office: Office,
  manifest: ReturnType<Obsidian["fingerprints"]>,
) {
  const known = new Map(manifest.map((m) => [m.root, m]));
  const changes: PendingFile[] = [];
  let skipped = 0,
    unchanged = 0;
  const eligible = files.filter(
    (f) =>
      /^[a-f0-9]{64}\.md$/.test(f.name) &&
      f.webkitRelativePath.split("/").length === 2,
  );
  if (
    eligible.length > 5000 ||
    eligible.reduce((sum, f) => sum + f.size, 0) > 32 * 1024 * 1024
  )
    throw Error("Choose a smaller vault or review one file at a time.");
  for (const file of eligible) {
    const root = file.name.slice(0, -3);
    if (!known.has(root) || file.size > 16000) {
      skipped++;
      continue;
    }
    try {
      const markdown = await file.text();
      const proposal = editedNote(markdown);
      if (proposal.office !== office || proposal.root !== root) {
        skipped++;
        continue;
      }
      const record = known.get(root)!;
      if (
        (await fingerprint(proposal.text)) === record.digest ||
        (record.receipt &&
          (await fingerprint(JSON.stringify(proposal))) === record.receipt)
      ) {
        unchanged++;
        continue;
      }
      changes.push({
        proposal,
        label:
          markdown
            .split(/\r\n?|\n/)
            .find((line) => line.startsWith("# "))
            ?.slice(2)
            .trim()
            .slice(0, 80) || "Untitled",
      });
    } catch {
      skipped++;
    }
  }
  return { changes, skipped, unchanged };
}
export function PortableNotes({
  office,
  refresh,
}: {
  office: Office;
  refresh: () => void;
}) {
  const [pending, lock] = useState(false),
    [queue, queueFiles] = useState<PendingFile[]>([]),
    [selected, select] = useState<Proposal>(),
    [review, show] = useState<Review>(),
    [merged, edit] = useState(""),
    [conflict, compare] = useState<Extract<Review, { state: "conflict" }>>(),
    [error, fail] = useState(""),
    [status, report] = useState("");
  async function perform(task: () => Promise<void>) {
    lock(true);
    fail("");
    report("");
    try {
      await task();
    } catch (e) {
      fail(e instanceof Error ? e.message : "Unable to read this note.");
    } finally {
      lock(false);
    }
  }
  async function transfer(body: object) {
    const res = await api("/api/" + office + "/notes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw Error(await res.text());
    return res.json();
  }
  function clear() {
    select(undefined);
    show(undefined);
    compare(undefined);
    edit("");
  }
  function finish() {
    queueFiles((q) => q.filter((f) => f.proposal !== selected));
    clear();
  }
  async function inspect(proposal: Proposal, preserve = false) {
    const draft =
      preserve && conflict && merged !== conflict.before ? merged : undefined;
    if (!preserve) clear();
    select(proposal);
    const result: Comparison = await transfer({ kind: "preview", proposal });
    if (result.state === "unchanged") {
      queueFiles((q) => q.filter((f) => f.proposal !== proposal));
      clear();
      report("No new changes. The company note was left untouched.");
    } else if (result.state === "ready" || result.state === "conflict") {
      if (result.state === "conflict") {
        compare(result);
        edit(draft ?? result.before);
        if (draft)
          report(
            "Your draft is preserved. Check it against the latest company note.",
          );
      }
      show(result);
    }
  }
  const both =
    conflict && selected ? conflict.before + "\n\n" + selected.text : "";
  function useText(value: string) {
    if (
      merged !== conflict?.before &&
      merged !== selected?.text &&
      merged !== both &&
      merged !== value &&
      !window.confirm("Replace your unsaved merge draft?")
    )
      return;
    edit(value);
  }
  return (
    <article className="portableNotes">
      <details>
        <summary>Take your notes to Obsidian</summary>
        <p>
          Download this company’s current references. Unzip the file and open
          the folder as a vault. The index links to each note. Personal notes,
          past versions and flagged content stay out.
        </p>
        <p>
          <strong>These are plaintext files.</strong> Anyone with a copy can
          read it even after you revoke access or delete the original.
        </p>
        <button
          disabled={pending}
          className="btn"
          onClick={() =>
            void perform(async () => {
              const res = await api("/api/" + office + "/obsidian.zip");
              if (!res.ok) throw Error(await res.text());
              const a = document.createElement("a");
              a.href = URL.createObjectURL(await res.blob());
              a.download = office + "-obsidian.zip";
              a.click();
              setTimeout(() => URL.revokeObjectURL(a.href), 1000);
            })
          }
        >
          Download Obsidian folder
        </button>
        <h3>Review changes</h3>
        <p>
          Edit the text between the marker lines and keep the header intact.
          Choose one note or the unzipped company folder. Only exported notes
          directly inside that folder are compared. Nothing is saved until you
          approve each change.
        </p>
        <div className="noteInputs">
          <label>
            Choose edited Markdown
            <input
              type="file"
              accept=".md"
              disabled={pending || !!selected || !!queue.length}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (!file) return;
                void perform(async () => {
                  if (file.size > 16000)
                    throw Error("Select one exported note under 16 KB.");
                  const proposal = editedNote(await file.text());
                  if (proposal.office !== office)
                    throw Error("Choose a file from this company.");
                  await inspect(proposal);
                });
              }}
            />
          </label>
          <label>
            Compare exported folder
            <input
              type="file"
              multiple
              ref={(node) => {
                node?.setAttribute("webkitdirectory", "");
              }}
              disabled={pending || !!selected || !!queue.length}
              onChange={(e) => {
                const files = Array.from(e.target.files ?? []);
                e.target.value = "";
                if (!files.length) return;
                void perform(async () => {
                  const found = await folderChanges(
                    files,
                    office,
                    await transfer({ kind: "compareFolder" }),
                  );
                  queueFiles(found.changes);
                  report(
                    found.changes.length +
                      " to review · " +
                      found.unchanged +
                      " unchanged · " +
                      found.skipped +
                      " unavailable or invalid. Other files were ignored.",
                  );
                });
              }}
            />
          </label>
        </div>
        {pending && <p role="status">Checking the library…</p>}
        {error && <p role="alert">{error}</p>}
        {status && <p role="status">{status}</p>}
        {!!queue.length && !selected && (
          <section>
            <h4>Waiting for review · {queue.length}</h4>
            <div className="noteQueue">
              {queue.slice(0, 20).map(({ proposal, label }) => (
                <button
                  key={proposal.root}
                  className="btn"
                  disabled={pending}
                  onClick={() => void perform(() => inspect(proposal))}
                >
                  Compare {label} · {proposal.root.slice(0, 8)}
                </button>
              ))}
            </div>
            {queue.length > 20 && (
              <p>Showing the first 20. Review or skip notes to see more.</p>
            )}
            <button
              className="btn"
              disabled={pending}
              onClick={() => {
                queueFiles([]);
                report("");
              }}
            >
              Close folder
            </button>
          </section>
        )}
        {selected && (
          <section>
            {review && (
              <>
                <h3>{review.source}</h3>
                <p>
                  Shared company reference ·{" "}
                  {review.expires
                    ? "Expires " + new Date(review.expires).toLocaleString()
                    : "No expiry"}
                </p>
                {review.state === "conflict" && (
                  <>
                    <h4>Both versions changed</h4>
                    <p>
                      Keep the company note or combine the edits below. Your
                      file stays untouched.
                    </p>
                    <details>
                      <summary>
                        Original version ·{" "}
                        {new Date(review.originalAt).toLocaleString()}
                      </summary>
                      <p className="noteBody">{review.original}</p>
                    </details>
                  </>
                )}
                <div className="noteCompare">
                  <div>
                    <strong>Current note</strong>
                    <small>{new Date(review.currentAt).toLocaleString()}</small>
                    <p className="noteBody">{review.before}</p>
                  </div>
                  <div>
                    <strong>
                      {review.state === "conflict"
                        ? "Edited file"
                        : conflict
                          ? "Merged preview"
                          : "Proposed edit"}
                    </strong>
                    <p className="noteBody">
                      {review.state === "conflict"
                        ? selected.text
                        : review.text}
                    </p>
                  </div>
                </div>
                {review.state === "conflict" ? (
                  <>
                    <div className="actions">
                      <button
                        className="btn"
                        disabled={pending || both.length > 1250}
                        onClick={() => useText(both)}
                      >
                        Include both texts
                      </button>
                      <button
                        className="btn"
                        disabled={pending}
                        onClick={() => useText(selected.text)}
                      >
                        Use file text
                      </button>
                    </div>
                    {both.length > 1250 && (
                      <p>
                        Both texts together exceed 1,250 characters. Merge the
                        important parts manually.
                      </p>
                    )}
                    <label>
                      Combined note
                      <textarea
                        disabled={pending}
                        rows={5}
                        maxLength={1250}
                        value={merged}
                        onChange={(e) => edit(e.target.value)}
                      />
                    </label>
                    <small>
                      {merged.length} / 1,250 · One shared note with the earlier
                      expiry
                    </small>
                    <button
                      className="primary"
                      disabled={
                        pending ||
                        !merged.trim() ||
                        merged.trim() === review.before
                      }
                      onClick={() =>
                        void perform(async () => {
                          const checked: Comparison = await transfer({
                            kind: "preview",
                            proposal: selected,
                            resolution: {
                              against: review.against,
                              text: merged,
                            },
                          });
                          if (checked.state !== "ready")
                            throw Error("Compare the latest version again.");
                          show(checked);
                        })
                      }
                    >
                      Preview merge
                    </button>
                  </>
                ) : (
                  <>
                    {conflict && (
                      <button
                        className="btn"
                        disabled={pending}
                        onClick={() => show(conflict)}
                      >
                        Edit merge
                      </button>
                    )}
                    <button
                      className="primary"
                      disabled={pending}
                      onClick={() =>
                        void perform(async () => {
                          await transfer({
                            kind: "confirm",
                            proposal: selected,
                            digest: review.digest,
                            ...(conflict
                              ? {
                                  resolution: {
                                    against: review.against,
                                    text: review.text,
                                  },
                                }
                              : {}),
                          });
                          finish();
                          refresh();
                          report(
                            "New version saved. Export again to update your local copy.",
                          );
                        })
                      }
                    >
                      Save as new version
                    </button>
                  </>
                )}
              </>
            )}
            {error && (
              <button
                className="btn"
                disabled={pending}
                onClick={() => void perform(() => inspect(selected, true))}
              >
                Compare again
              </button>
            )}
            <button
              className="btn"
              disabled={pending}
              onClick={() => {
                finish();
                fail("");
                report("Company note unchanged.");
              }}
            >
              {conflict ? "Keep company version" : "Discard edit"}
            </button>
          </section>
        )}
      </details>
    </article>
  );
}
