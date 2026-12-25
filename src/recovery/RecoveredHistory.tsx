import { useRef, useState } from "react";
import type { RestoreOffice } from "../../server/workspace/restoreOffice";
import { api } from "../api";
export type SavedHistory = NonNullable<ReturnType<RestoreOffice["status"]>>;
type Page = {
  section: string;
  total: number;
  offset: number;
  rows: Record<string, unknown>[];
};
function value(v: unknown): string {
  if (Array.isArray(v)) return v.map(value).join("\n\n");
  if (v && typeof v === "object")
    return Object.entries(v)
      .map(([k, x]) => k + " · " + value(x))
      .join("\n");
  return String(v ?? "—");
}
export function RecoveredHistory({
  office,
  saved,
}: {
  office: string;
  saved: SavedHistory;
}) {
  const key = useRef<HTMLInputElement>(null);
  const [page, set] = useState<Page>(),
    [busy, wait] = useState(false),
    [error, warn] = useState("");
  const items = saved.counts.filter((x) => x.count);
  const [section, select] = useState(items[0]?.section);
  const generation = useRef(0);
  function clear() {
    generation.current++;
    wait(false);
    warn("");
    set(undefined);
  }
  async function read(offset: number) {
    const f = key.current?.files?.[0];
    if (!f || f.size > 256) {
      warn("Select the original key file.");
      return;
    }
    const id = ++generation.current;
    wait(true);
    warn("");
    set(undefined);
    try {
      const secret = (await f.text()).trim();
      if (!key.current || id !== generation.current) return;
      const res = await api("/api/" + office + "/backups", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          op: "readRecovered",
          key: secret,
          section,
          offset,
        }),
      });
      if (!res.ok) throw Error();
      const result = await res.json();
      if (id === generation.current) set(result);
    } catch {
      if (id === generation.current)
        warn("Couldn’t open history. Check the original key and try again.");
    } finally {
      if (id === generation.current) wait(false);
    }
  }
  return (
    <details
      className="restored"
      onToggle={(e) => {
        if (!e.currentTarget.open) {
          clear();
          if (key.current) key.current.value = "";
        }
      }}
    >
      <summary>Recovered history</summary>
      <p>
        Read-only records from {new Date(saved.created).toLocaleString()}.
        History checked through {new Date(saved.checked).toLocaleString()}.
        Treat all content as historical. Keep the original files separately. New
        backups exclude this archive.
      </p>
      <label>
        Original key
        <input ref={key} type="file" onChange={clear} />
      </label>
      <label>
        Record type
        <select
          value={section}
          onChange={(e) => {
            clear();
            select(e.target.value);
          }}
        >
          {items.map((x) => (
            <option key={x.section} value={x.section}>
              {x.section}
            </option>
          ))}
        </select>
      </label>
      <button disabled={busy} onClick={() => read(0)}>
        {busy ? "Reading…" : "Read records"}
      </button>
      {error && <p role="alert">{error}</p>}
      {page && (
        <>
          <p role="status">
            {page.rows.length
              ? page.offset +
                1 +
                "–" +
                (page.offset + page.rows.length) +
                " of " +
                page.total
              : "No retained records here."}
          </p>
          {page.rows.map((row, i) => (
            <dl key={page.offset + i}>
              {Object.entries(row).map(([name, x]) => (
                <div key={name}>
                  <dt>{name}</dt>
                  <dd>{value(x)}</dd>
                </div>
              ))}
            </dl>
          ))}
          {page.offset > 0 && (
            <button onClick={() => read(page.offset - 5)}>
              Previous records
            </button>
          )}
          {page.offset + 5 < page.total && (
            <button onClick={() => read(page.offset + 5)}>Next records</button>
          )}
          <button
            onClick={() => {
              clear();
              if (key.current) key.current.value = "";
            }}
          >
            Lock history
          </button>
        </>
      )}
    </details>
  );
}
