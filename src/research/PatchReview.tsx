import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import "./patchReview.css";

type Review = {
  verification?: import("../../server/runtime/containerCheck").Receipt;
  id: string;
  expires: number;
  patch?: string;
  digest?: string;
};
type FileInfo = {
  file: string;
  revision: string;
  text: string;
  base: string;
  sample: boolean;
  dockerAvailable: boolean;
  blockedUntil: number;
  active?: Review;
  drafts: { id: string; author: string; event: string; text: string }[];
};

export function PatchReview({ office }: { office: string }) {
  const [checking, checkingNow] = useState(false);
  const [isolated, enable] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const [file, setFile] = useState<FileInfo>();
  const [review, show] = useState<Review>();
  const [text, edit] = useState("");
  const [source, choose] = useState("");
  const [busy, wait] = useState(false);
  const [error, warn] = useState("");
  const [receipt, record] = useState("");
  async function run(kind: "open" | "review" | "discard" | "download") {
    if (busy) return;
    const controller = new AbortController();
    active.current = controller;
    checkingNow(kind === "review" && isolated);
    wait(true);
    warn("");
    record("");
    try {
      const body =
        kind === "open"
          ? { kind }
          : kind === "discard"
            ? { kind, id: review!.id }
            : {
                kind,
                docker: kind === "download" ? !!review?.verification : isolated,
                base: file!.base,
                text,
                source,
                id: review?.id,
              };
      const response = await api("/api/" + office + "/patches", {
        signal: controller.signal,
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        warn((await response.text()).slice(0, 190));
        if (kind === "discard" && response.status === 409) show(undefined);
        return;
      }
      const data = await response.json();
      if (kind === "open") {
        setFile(data);
        if (!data.dockerAvailable) enable(false);
        edit(data.text);
        choose("");
        show(data.active);
      } else if (kind === "review") {
        if (
          !!data.verification !== isolated ||
          (isolated && data.verification.patch !== data.digest)
        )
          throw Error();
        show(data);
      } else {
        if (kind === "download") {
          if (
            data.patch !== review?.patch ||
            data.digest !== review?.digest ||
            data.verification?.nonce !== review?.verification?.nonce
          )
            throw Error();
          const url = URL.createObjectURL(
            new Blob([data.patch], { type: "text/plain" }),
          );
          const a = document.createElement("a");
          a.href = url;
          a.download =
            (file!.sample ? "practice-" : "") +
            "change-" +
            data.digest.slice(0, 10) +
            ".patch";
          a.click();
          setTimeout(() => URL.revokeObjectURL(url), 30000);
          record(
            "Download requested. No file was changed. SHA-256 " + data.digest,
          );
        } else record("Review discarded. The file is available again.");
        show(undefined);
        setFile(undefined);
        choose("");
        edit("");
      }
    } catch {
      warn(
        controller.signal.aborted
          ? "Stop requested. Your edit is here. Reopen to check whether a review was already reserved."
          : "Couldn’t confirm the result. Reopen to check the review.",
      );
    } finally {
      active.current = null;
      checkingNow(false);
      wait(false);
    }
  }
  return (
    <details className="panel patchReview">
      <summary>Review a file change</summary>
      <p>
        Compare an accepted draft or your own edit with one shared file. You
        decide whether to download the patch. Nothing is applied or published.
      </p>
      {(!review || error) && (
        <button disabled={busy} onClick={() => run("open")}>
          {file ? "Reopen original" : "Open shared file"}
        </button>
      )}
      {error && <p role="alert">{error}</p>}
      {receipt && <p role="status">{receipt}</p>}
      {file && (
        <>
          <h3>{file.file}</h3>
          <small>
            {file.sample
              ? "Practice file · No repository connected"
              : "Git revision " + file.revision.slice(0, 12)}
          </small>
          {file.blockedUntil > Date.now() ? (
            <p role="status">
              Another office has reserved this file until{" "}
              {new Date(file.blockedUntil).toLocaleTimeString()}. Reopen to
              check availability.
            </p>
          ) : review ? (
            <>
              <p>
                Reserved until {new Date(review.expires).toLocaleTimeString()}.{" "}
                {review.patch
                  ? "Review the red removals and green additions."
                  : "An earlier review holds this file. Discard it to start again."}
              </p>
              {review.verification && (
                <div className="checkReceipt" role="status">
                  <strong>Docker check passed</strong>
                  <span>
                    Patch replayed · +{review.verification.added} / −
                    {review.verification.removed} lines. No merge markers.
                    {review.verification.json ? " JSON syntax passed." : ""}
                  </span>
                  <small>
                    Image SHA-256 ·{" "}
                    {review.verification.image.split(":")[1].slice(0, 12)} ·
                    Patch {review.verification.patch.slice(0, 12)}
                  </small>
                </div>
              )}
              {review.patch && (
                <>
                  <b>
                    {file.drafts.find((d) => d.id === source)?.author ||
                      "Your edit"}
                  </b>
                  <pre aria-label="Proposed changes">
                    {review.patch
                      .slice(0, -1)
                      .split("\n")
                      .map((line, i) => (
                        <span
                          key={i}
                          className={
                            i < 4
                              ? "meta"
                              : line.startsWith("+")
                                ? "add"
                                : line.startsWith("-")
                                  ? "del"
                                  : ""
                          }
                        >
                          {line}
                          {"\n"}
                        </span>
                      ))}
                  </pre>
                  <button
                    className="primary"
                    disabled={busy}
                    onClick={() => run("download")}
                  >
                    Approve and download patch
                  </button>
                </>
              )}
              <button disabled={busy} onClick={() => run("discard")}>
                Discard review
              </button>
            </>
          ) : (
            <>
              {file.drafts.length > 0 && (
                <label>
                  Replacement source
                  <select
                    disabled={busy}
                    value={source}
                    onChange={(e) => {
                      choose(e.target.value);
                      edit(
                        file.drafts.find((d) => d.id === e.target.value)
                          ?.text ?? file.text,
                      );
                    }}
                  >
                    <option value="">Your edit</option>
                    {file.drafts.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.author} · {d.event}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label>
                Proposed file contents
                <textarea
                  rows={7}
                  disabled={busy}
                  spellCheck={false}
                  value={text}
                  onChange={(e) => {
                    choose("");
                    edit(e.target.value);
                  }}
                />
              </label>
              <small>
                End with a new line. Reviewing reserves this file for up to ten
                minutes.
              </small>
              {file.dockerAvailable ? (
                <div className="checkOption">
                  <label>
                    <input
                      type="checkbox"
                      disabled={busy}
                      checked={isolated}
                      onChange={(e) => enable(e.target.checked)}
                    />{" "}
                    Check in Docker before review
                  </label>
                  <small>
                    The local worker reads this patch, replays the edit and
                    checks for merge markers
                    {file.file.toLowerCase().endsWith(".json")
                      ? " and invalid JSON"
                      : ""}
                    . It has no network or project folder. It never runs your
                    code.
                  </small>
                </div>
              ) : (
                <small>
                  Optional Docker checks are off for this office. The host can
                  enable them in the Community setup guide.
                </small>
              )}
              {checking && (
                <div className="checkProgress">
                  <span role="status">Checking in Docker…</span>
                  <button type="button" onClick={() => active.current?.abort()}>
                    Cancel check
                  </button>
                </div>
              )}
              <button
                disabled={busy || !text || text === file.text}
                onClick={() => run("review")}
              >
                Compare changes
              </button>
            </>
          )}
        </>
      )}
    </details>
  );
}
