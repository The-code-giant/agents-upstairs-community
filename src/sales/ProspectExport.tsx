import { useEffect, useRef, useState } from "react";
import { Download } from "lucide-react";
import { api } from "../api";
import type { prospects } from "../../plugins/prospects/prospects";
type Preview = {
  ticket: string;
  expires: number;
  digest: string;
  text: string;
  format: "json" | "csv";
};
const fields = {
  domain: "Business domain",
  name: "Name",
  role: "Role",
  email: "Email",
  source: "Role source",
  observed: "Role date",
  provider: "Provider",
  result: "Result",
  checked: "Check date",
};
export function ProspectExport({
  office,
  rows,
}: {
  office: string;
  rows: ReturnType<typeof prospects>["rows"];
}) {
  const [file, show] = useState<Preview>(),
    [busy, lock] = useState(false),
    [error, warn] = useState(""),
    [notice, say] = useState("");
  const used = useRef("");
  const change = useRef<HTMLButtonElement>(null);
  function reset() {
    show(undefined);
    requestAnimationFrame(() => change.current?.focus());
  }
  const request = useRef<AbortController | null>(null);
  const endpoint = "/api/" + office + "/prospect-export";
  const start = useRef<HTMLHeadingElement>(null);
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (!file) return;
    start.current?.focus();
    const timeout = setTimeout(
      () => {
        request.current?.abort();
        lock(false);
        used.current = file.ticket;
        reset();
        warn("Preview expired. Review the fields again.");
      },
      Math.max(0, file.expires - Date.now()),
    );
    return () => {
      clearTimeout(timeout);
      if (used.current === file.ticket) return;
      void api(endpoint, {
        method: "POST",
        keepalive: true,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "discard", ticket: file.ticket }),
      }).catch(() => {});
    };
  }, [file, endpoint]);
  async function act(cmd: object) {
    if (busy) return;
    const started = performance.now();
    const signal = (request.current = new AbortController()).signal;
    lock(true);
    warn("");
    say("");
    try {
      const res = await api(endpoint, {
        method: "POST",
        signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(cmd),
      });
      if (!res.ok) {
        if (file && res.status === 409) used.current = file.ticket;
        throw Error();
      }
      const result = await res.json();
      if (signal.aborted) return;
      if (!file) {
        show({
          ...result,
          expires:
            Date.now() +
            Math.max(0, result.ttl - (performance.now() - started)),
        });
        return;
      }
      if (
        file.text !== result.text ||
        file.digest !== result.digest ||
        file.format !== result.format
      )
        throw Error();
      used.current = file.ticket;
      const a = document.createElement("a");
      a.download = office + "-contacts." + file.format;
      a.href = URL.createObjectURL(
        new Blob([file.text], {
          type:
            file.format === "json"
              ? "application/json"
              : "text/csv;charset=utf-8",
        }),
      );
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      reset();
      say("Download requested. Keep the file private.");
    } catch {
      if (!signal.aborted) {
        reset();
        warn(
          (file ? "Download" : "Preview") +
            " unavailable. Reload Sales to check approvals, pauses and evidence.",
        );
      }
    } finally {
      if (!signal.aborted) lock(false);
    }
  }
  return (
    <details
      className="exportProspects"
      onToggle={(e) => {
        if (!e.currentTarget.open) {
          request.current?.abort();
          lock(false);
          show(undefined);
          warn("");
          say("");
        }
      }}
    >
      <summary>Export approved contacts</summary>
      <div hidden={!!file}>
        <p>
          Pick up to 50 people in this view. Only checked fields will appear in
          the file.
        </p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            if (
              !fd.has("ids") ||
              fd.getAll("ids").length > 50 ||
              !fd.has("fields")
            ) {
              warn("Select 1–50 people and at least one field.");
              return;
            }
            void act({
              kind: "preview",
              ids: fd.getAll("ids"),
              fields: fd.getAll("fields"),
              format: fd.get("format"),
            });
          }}
        >
          <fieldset disabled={busy || !!file}>
            <legend>People</legend>
            {rows.map((r) => (
              <label key={r.domain}>
                <input type="checkbox" name="ids" value={r.contacts.revision} />
                {
                  r.contacts.choices.find(
                    (x) => x.token === r.contacts.approved,
                  )?.name
                }{" "}
                · {r.domain}
              </label>
            ))}
          </fieldset>
          <fieldset disabled={busy || !!file}>
            <legend>Fields</legend>
            {Object.entries(fields).map(([key, label]) => (
              <label key={key}>
                <input
                  type="checkbox"
                  name="fields"
                  value={key}
                  defaultChecked={key === "domain"}
                />
                {label}
              </label>
            ))}
          </fieldset>
          <div className="salesChoices">
            <select
              disabled={busy}
              name="format"
              aria-label="File format"
              defaultValue="csv"
            >
              <option value="csv">CSV</option>
              <option value="json">JSON</option>
            </select>
            <button ref={change} className="btn" disabled={busy}>
              Preview file
            </button>
          </div>
        </form>
      </div>
      {file && (
        <>
          <h3 tabIndex={-1} ref={start}>
            Review {file.format.toUpperCase()} · {office}
          </h3>
          <pre tabIndex={0}>{file.text}</pre>
          <p>
            This is a plaintext copy. Removing approval cannot recall it. Check
            the contents before {new Date(file.expires).toLocaleTimeString()}.
          </p>
          <div className="salesChoices">
            <button
              className="primary"
              disabled={busy}
              onClick={() =>
                void act({
                  kind: "download",
                  confirm: true,
                  ticket: file.ticket,
                  digest: file.digest,
                })
              }
            >
              <Download size={17} />
              Download reviewed file
            </button>
            <button className="btn" disabled={busy} onClick={reset}>
              Change selection
            </button>
          </div>
        </>
      )}
      {busy && <p role="status">Checking current approvals…</p>}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
    </details>
  );
}
