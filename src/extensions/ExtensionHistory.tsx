export type ExtensionHistoryRow = {
  at: number;
  id: string;
  action: string;
  version: string;
  assignments: number;
  copy: string;
};

const localTime = (at: number) => {
  const d = new Date(at);
  return Number.isNaN(d.getTime())
    ? null
    : {
        iso: d.toISOString(),
        text: d.toLocaleString(undefined, {
          dateStyle: "medium",
          timeStyle: "short",
        }),
      };
};

export function ExtensionHistory({ rows }: { rows: ExtensionHistoryRow[] }) {
  return (
    <details style={{ maxWidth: "100%", overflowWrap: "anywhere" }}>
      <summary
        style={{ cursor: "pointer", padding: "0.625rem 0", fontWeight: 600 }}
      >
        Removal history ({rows.length})
      </summary>
      {rows.length === 0 ? (
        <p style={{ margin: "0.25rem 0 0" }}>No removals recorded.</p>
      ) : (
        <ul
          aria-label="Removal history"
          style={{
            listStyle: "none",
            margin: "0.25rem 0 0",
            padding: 0,
            display: "grid",
            gap: "0.5rem",
          }}
        >
          {rows.map((r, i) => {
            const t = localTime(r.at),
              version = r.version.trim(),
              copy = r.copy.trim();
            return (
              <li
                key={`${r.at}-${r.id}-${r.action}-${i}`}
                style={{
                  borderTop:
                    "1px solid color-mix(in srgb, currentColor 18%, transparent)",
                  paddingTop: "0.5rem",
                  minWidth: 0,
                }}
              >
                <div
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    gap: "0.25rem 0.5rem",
                    alignItems: "baseline",
                  }}
                >
                  <strong>{r.action}</strong>
                  <span>{r.id}</span>
                  {version && <span>{version}</span>}
                  {r.assignments > 0 && (
                    <span>
                      {r.assignments}{" "}
                      {r.assignments === 1 ? "assignment" : "assignments"}{" "}
                      removed
                    </span>
                  )}
                  {t && (
                    <time
                      dateTime={t.iso}
                      style={{ marginInlineStart: "auto" }}
                    >
                      {t.text}
                    </time>
                  )}
                </div>
                {copy && <p style={{ margin: "0.25rem 0 0" }}>{copy}</p>}
              </li>
            );
          })}
        </ul>
      )}
    </details>
  );
}
