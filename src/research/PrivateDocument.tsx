import { ReportPreview } from "../reports/ReportPreview";
import { reportPeriod } from "../reports/reportPeriod";
import { useState, useRef, useEffect } from "react";
import type { PageReader } from "../../server/research/publicPage";
import type { Office } from "../contracts";
import { FileLock2, Globe2 } from "lucide-react";
import type { Project } from "../../server/projects/projects";
import { api } from "../api";
import "./privateDocument.css";
export type Selection = {
  name: string;
  employee: string;
  first: number;
  last: number;
  fileHash: string;
  excerptHash: string;
  text: string;
  confirm: true;
  pageToken?: string;
};
function lineLabel(first: number, last: number) {
  return first === last ? "line " + first : "lines " + first + "–" + last;
}
async function hash(bytes: ArrayBuffer) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}
type LocalReport = {
  name: string;
  lines: string[];
  fileHash: string;
  first: string;
  last: string;
};
// Never put file content in persisted UI state. Reopening requires fresh consent.
const pendingReports = new Map<string, LocalReport>();
if (typeof window !== "undefined")
  window.addEventListener("locked", () => pendingReports.clear());
export function forgetReport(key: string) {
  pendingReports.delete(key);
}
type Preview = Awaited<ReturnType<PageReader["preview"]>>;
export function DocumentPicker({
  office,
  pages,
  localOnly,
  report,
  processor,
  name,
  employee,
  change,
}: {
  office: Office;
  localOnly?: boolean;
  report?: {
    key: string;
    month: string;
    reviewing: boolean;
    review: (open: boolean) => void;
  };
  processor?: string;
  pages: ReturnType<PageReader["choices"]>;
  name: string;
  employee: string;
  change: (s: Selection | null | undefined) => void;
}) {
  const consentField = useRef<HTMLInputElement>(null);
  const previewButton = useRef<HTMLButtonElement>(null);
  const restore = useRef(false);
  useEffect(() => {
    if (report?.reviewing) consentField.current?.focus();
    else if (restore.current) {
      restore.current = false;
      previewButton.current?.focus();
    }
  }, [report?.reviewing]);
  const saved = report && pendingReports.get(report.key);
  const [web, mode] = useState(false),
    [url, pick] = useState(pages.urls[0] ?? "");
  const active = useRef<AbortController | null>(null);
  const [file, set] = useState<
      | {
          name: string;
          lines: string[];
          preview?: Preview;
          fileHash: string;
        }
      | undefined
    >(saved),
    [start, from] = useState(saved?.first ?? "1"),
    [end, to] = useState(saved?.last ?? "1"),
    [error, warn] = useState(""),
    [consent, check] = useState(false),
    [loading, load] = useState(false);
  const seq = useRef(0),
    input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!report) return;
    if (!file) {
      forgetReport(report.key);
      return;
    }
    pendingReports.set(report.key, {
      name: file.name,
      lines: file.lines,
      fileHash: file.fileHash,
      first: start,
      last: end,
    });
    if (pendingReports.size > 12)
      pendingReports.delete(pendingReports.keys().next().value!);
  }, [file, start, end, report?.key]);
  useEffect(
    () => () => {
      active.current?.abort();
      seq.current++;
    },
    [],
  );
  useEffect(() => {
    if (!file?.preview) return;
    const timer = window.setTimeout(
      () => {
        clear();
        change(null);
        warn(
          "Preview expired. Read the page again and approve a fresh selection.",
        );
      },
      Math.max(0, file.preview.expires - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [file]);
  async function readWeb() {
    clear();
    const id = seq.current;
    const controller = new AbortController();
    active.current = controller;
    change(null);
    load(true);
    try {
      const res = await api("/api/" + office + "/desk", {
        method: "POST",
        signal: controller.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "readPage",
          employee,
          url,
          confirm: true,
        }),
      });
      if (!res.ok) throw Error((await res.text()).slice(0, 200));
      const preview: Preview = await res.json();
      if (seq.current !== id) return;
      set({
        name: "page.txt",
        lines: preview.lines,
        fileHash: preview.source.hash,
        preview,
      });
      from("1");
      to(String(Math.min(preview.lines.length, 5)));
    } catch (e) {
      if (seq.current === id)
        warn(e instanceof Error ? e.message : "Could not read page.");
    } finally {
      if (seq.current === id) load(false);
    }
  }
  function clear() {
    active.current?.abort();
    seq.current++;
    report?.review(false);
    change(undefined);
    set(undefined);
    check(false);
    warn("");
    load(false);
    if (input.current) input.current.value = "";
  }
  async function read(f?: File) {
    if (!f) return;
    report?.review(false);
    const id = ++seq.current;
    change(null);
    set(undefined);
    check(false);
    warn("");
    load(true);
    try {
      if (
        f.size > 262144 ||
        f.size === 0 ||
        f.name.length > 120 ||
        !/^[^\\/:\p{C}]+\.(txt|md)$/iu.test(f.name)
      )
        throw Error();
      const bytes = await f.arrayBuffer();
      const text = new TextDecoder("utf-8", { fatal: true })
        .decode(bytes)
        .replace(/\r\n?/g, "\n");
      if (
        !text.trim() ||
        /[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(text)
      )
        throw Error();
      const lines = text.split("\n"),
        fileHash = await hash(bytes);
      if (id !== seq.current) return;
      set({ name: f.name, lines, fileHash });
      from("1");
      to(String(Math.min(lines.length, 10)));
    } catch {
      if (id === seq.current)
        warn(
          "Choose a readable UTF-8 .txt or .md file up to 256 KB without hidden controls.",
        );
    } finally {
      if (id === seq.current) load(false);
    }
  }
  const first = Number(start),
    last = Number(end);
  const valid =
    file &&
    Number.isSafeInteger(first) &&
    Number.isSafeInteger(last) &&
    first >= 1 &&
    last >= first &&
    last <= file.lines.length;
  const text = valid ? file.lines.slice(first - 1, last).join("\n") : "";
  const bytes = new TextEncoder().encode(text);
  const correctPeriod = !report || reportPeriod(text, report.month);
  const ok = !!text.trim() && text.length <= 3000 && bytes.length <= 6000;
  function reset(range = false) {
    if (range) report?.review(false);
    seq.current++;
    change(null);
    check(false);
  }
  const Wrapper = report ? "section" : "details";
  return (
    <Wrapper className="privateDoc" data-monthly={!!report}>
      {!report && (
        <summary>
          <FileLock2 size={17} /> Share selected lines with {name} only
        </summary>
      )}
      {!localOnly && (
        <div className="sourceTabs" role="group" aria-label="Choose a source">
          <button
            type="button"
            aria-pressed={!web}
            onClick={() => {
              if (web) {
                clear();
                mode(false);
              }
            }}
          >
            Local file
          </button>
          <button
            type="button"
            aria-pressed={web}
            onClick={() => {
              if (!web) {
                clear();
                mode(true);
              }
            }}
          >
            <Globe2 size={15} />
            Public page
          </button>
        </div>
      )}
      {web ? (
        <div>
          {!pages.urls.length ? (
            <p>
              No pages are configured for this company. Ask the host to add an
              exact public address to COMPANYOS_PUBLIC_PAGES, or use a local
              file.
            </p>
          ) : (
            <>
              <label>
                Page to read
                <select
                  value={url}
                  onChange={(e) => {
                    clear();
                    pick(e.target.value);
                  }}
                >
                  {pages.urls.map((u) => (
                    <option key={u}>{u}</option>
                  ))}
                </select>
              </label>
              <small>
                {pages.sample
                  ? "Offline example · No website will be contacted."
                  : "The site will see one request from this server. No account, cookies or project details are sent."}{" "}
                Reading uses no AI.
              </small>
              {!file && !loading && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    if (
                      pages.sample ||
                      confirm(
                        "Request this public page once? The site will see your server’s IP address.\n" +
                          url,
                      )
                    )
                      void readWeb();
                  }}
                >
                  {pages.sample ? "Preview sample page" : "Read page once"}
                </button>
              )}
              {file?.preview && (
                <>
                  <small>
                    {pages.sample ? "Sample" : "Read"} ·{" "}
                    {new Date(file.preview.source.at).toLocaleString()} · Start
                    the project before{" "}
                    {new Date(file.preview.expires).toLocaleTimeString()}.
                    Static text can include content hidden by site styles. Check
                    it before sharing.
                  </small>
                  <small>Pick a line or set a range below.</small>
                  <ol aria-label="Page text" className="pageLines">
                    {file.lines.map((line, i) => (
                      <li
                        key={i}
                        data-selected={
                          !!valid && i + 1 >= first && i + 1 <= last
                        }
                      >
                        <button
                          type="button"
                          aria-label={"Line " + (i + 1) + ". " + line}
                          tabIndex={i === 0 ? 0 : -1}
                          onKeyDown={(e) => {
                            const offset =
                              e.key === "ArrowDown"
                                ? 1
                                : e.key === "ArrowUp"
                                  ? -1
                                  : 0;
                            if (!offset) return;
                            e.preventDefault();
                            const row = e.currentTarget.parentElement;
                            const next =
                              offset === 1
                                ? row?.nextElementSibling
                                : row?.previousElementSibling;
                            next?.querySelector("button")?.focus();
                          }}
                          onClick={() => {
                            reset();
                            from(String(i + 1));
                            to(String(i + 1));
                          }}
                        >
                          {line}
                        </button>
                      </li>
                    ))}
                  </ol>
                </>
              )}
            </>
          )}
        </div>
      ) : (
        <>
          {report && !file && (
            <small>
              Include one line reading <strong>Month: {report.month}</strong> in
              the selected text.
            </small>
          )}
          {!report && (
            <p>
              {processor ?? "Codex"} processes the approved lines for {name}.
              You review the draft before the team sees it.
            </p>
          )}
          <div
            className="excerptDrop"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              if (e.currentTarget.closest("fieldset:disabled")) return;
              const files = e.dataTransfer.files;
              clear();
              if (files.length !== 1) {
                change(null);
                warn("Choose one file at a time.");
                return;
              }
              if (input.current) input.current.files = files;
              void read(files[0]);
            }}
          >
            <small>
              {file ? (
                <>
                  <strong>{file.name}</strong> · Selected locally
                </>
              ) : (
                "Choose or drop one .txt or .md file · Up to 256 KB"
              )}
            </small>
            {report && file && (
              <strong className="localReportStatus">
                Selected by you · Not shared
              </strong>
            )}
            <input
              hidden={!!(report && file)}
              ref={input}
              type="file"
              accept=".txt,.md"
              aria-label="Private document"
              onChange={(e) => void read(e.target.files?.[0])}
            />
          </div>
        </>
      )}
      {loading && (
        <small role="status">
          {web ? "Reading page…" : "Reading locally…"}
        </small>
      )}
      {error && <p role="alert">{error}</p>}
      {file && (
        <>
          {report && valid && (
            <ReportPreview text={text} month={report.month} />
          )}
          <div className="lineRange">
            <label>
              From line
              <input
                type="number"
                min={1}
                max={file.lines.length}
                value={start}
                onChange={(e) => {
                  reset(true);
                  from(e.target.value);
                }}
              />
            </label>
            <label>
              Through line
              <input
                type="number"
                min={first || 1}
                max={file.lines.length}
                value={end}
                onChange={(e) => {
                  reset(true);
                  to(e.target.value);
                }}
              />
            </label>
          </div>
          <small>
            {file.lines.length} lines in {web ? "page" : "file"} · {text.length}{" "}
            characters selected
          </small>
          {!report && valid && (
            <>
              {web && (
                <strong>Codex receives the URL, time and these lines</strong>
              )}
              <pre>{text}</pre>
            </>
          )}
          {!correctPeriod && report ? (
            <p role="alert">
              I need one Month: {report.month} line. Adjust the selected lines
              or replace this file.
            </p>
          ) : !ok ? (
            <p role="alert">
              Choose nonempty lines within the source, up to 3,000 characters
              and 6,000 bytes.
            </p>
          ) : report && !report.reviewing ? (
            <button
              type="button"
              className="reviewReport"
              ref={previewButton}
              onClick={() => report.review(true)}
            >
              Review sharing
            </button>
          ) : (
            <>
              {report && (
                <div className="reportAudience">
                  <strong>One private draft for {name}</strong>
                  <p>
                    {processor} processes only the selected lines. The manager
                    sees the status until you release edited findings.
                  </p>
                </div>
              )}
              <small>
                Agents Upstairs saves the{" "}
                {web
                  ? "page address"
                  : report
                    ? "requested month"
                    : "file name"}
                , line numbers and fingerprints. The excerpt and private draft
                are removed from active storage after release or revocation.
              </small>
              <label className="docConfirm">
                <input
                  type="checkbox"
                  ref={consentField}
                  checked={consent}
                  onChange={async (e) => {
                    reset();
                    if (!e.target.checked) return;
                    const id = seq.current;
                    const excerptHash = await hash(bytes.buffer);
                    if (seq.current === id) {
                      check(true);
                      change({
                        employee,
                        name: file.name,
                        pageToken: file.preview?.token,
                        fileHash: file.fileHash,
                        first,
                        last,
                        text,
                        excerptHash,
                        confirm: true,
                      });
                    }
                  }}
                />{" "}
                Allow {name} to use {lineLabel(first, last)} in one private
                draft
              </label>
            </>
          )}
        </>
      )}
      {report?.reviewing && (
        <button
          type="button"
          onClick={() => {
            restore.current = true;
            reset(true);
          }}
        >
          Back to preview
        </button>
      )}
      {report && file && !correctPeriod && (
        <button
          type="button"
          className="secondary"
          onClick={() => input.current?.click()}
        >
          Replace file
        </button>
      )}
      {(loading || error || file) && (
        <button type="button" className="secondary" onClick={clear}>
          {web
            ? loading
              ? "Cancel read"
              : "Clear page"
            : report
              ? "Detach file"
              : "Remove document"}
        </button>
      )}
    </Wrapper>
  );
}
export function PrivateReview({
  office,
  p,
  name,
  busy,
  send,
}: {
  office: string;
  p: Project & { memory?: { stale: boolean } };
  name: string;
  busy: boolean;
  send: (a: object) => Promise<unknown>;
}) {
  const d = p.document!;
  const [body, set] = useState<string>(),
    [release, edit] = useState(""),
    [pending, wait] = useState(false),
    [error, warn] = useState("");
  const held = d.state === "Private draft",
    active = held || d.state === "Approved";
  const target = { id: p.id, revision: p.revision };
  async function open() {
    wait(true);
    warn("");
    try {
      const res = await api("/api/" + office + "/desk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...target, kind: "privateReview" }),
      });
      if (!res.ok) throw Error(await res.text());
      const value = await res.json();
      set(value.excerpt);
      edit(value.draft ?? "");
    } catch (e) {
      warn(e instanceof Error ? e.message : "Could not load the excerpt.");
    } finally {
      wait(false);
    }
  }
  return (
    <section className="privateDoc">
      <strong>
        <FileLock2 size={17} />{" "}
        {d.reportMonth
          ? (d.state === "Approved"
              ? "Received · Awaiting validation"
              : held
                ? "Month confirmed · Private draft"
                : d.state) +
            " · " +
            d.reportMonth
          : d.state}{" "}
        · {name}
      </strong>
      <p>
        {d.page
          ? (d.page.sample ? "Offline sample · " : "Public page · ") +
            d.page.url
          : d.name}{" "}
        · {lineLabel(d.first, d.last)}
      </p>
      <details>
        <summary>Source receipt</summary>
        <small>Approved {new Date(d.at).toLocaleString()}</small>
        {d.page ? (
          <>
            <small>Static HTML · {new Date(d.page.at).toLocaleString()}</small>
            <small>HTML SHA-256 · {d.fileHash}</small>
          </>
        ) : (
          <small>File SHA-256 from browser · {d.fileHash}</small>
        )}
        <small>Verified excerpt SHA-256 · {d.excerptHash}</small>
        {d.event && <small>Draft event · {d.event}</small>}
        {d.draftHash && <small>Private draft SHA-256 · {d.draftHash}</small>}
        {d.releasedHash && (
          <small>Released text SHA-256 · {d.releasedHash}</small>
        )}
      </details>
      {active && (
        <>
          {body === undefined ? (
            <button
              className="btn"
              disabled={pending || busy}
              onClick={() => void open()}
            >
              {pending
                ? "Loading…"
                : held
                  ? "Review private draft"
                  : "Inspect excerpt"}
            </button>
          ) : (
            <>
              <pre>{body}</pre>
              {held && !p.memory?.stale && (
                <>
                  <label>
                    Text to share with the team
                    <textarea
                      rows={7}
                      value={release}
                      maxLength={6000}
                      onChange={(e) => edit(e.target.value)}
                    />
                  </label>
                  <small>
                    Remove private details. Only the edited text will enter
                    project history and go to the reviewer. The stored excerpt
                    and original draft will be removed.
                  </small>
                  <button
                    disabled={busy || !release.trim()}
                    className="btn"
                    onClick={() => {
                      if (
                        confirm(
                          "Share the edited text with your team and start internal review?",
                        )
                      )
                        void send({
                          ...target,
                          kind: "change",
                          op: "releaseDraft",
                          digest: d.draftHash,
                          release,
                        });
                    }}
                  >
                    Share edited draft for review
                  </button>
                </>
              )}
              <button
                className="secondary"
                onClick={() => {
                  set(undefined);
                  edit("");
                }}
              >
                Hide private text
              </button>
            </>
          )}
          <button
            className="secondary"
            disabled={busy}
            onClick={() => {
              if (
                confirm(
                  "Remove the stored excerpt and any private draft? Already submitted text cannot be recalled.",
                )
              )
                void send({ ...target, kind: "change", op: "revokeDocument" });
            }}
          >
            Revoke document access
          </button>
          {error && <p role="alert">{error}</p>}
        </>
      )}
    </section>
  );
}
