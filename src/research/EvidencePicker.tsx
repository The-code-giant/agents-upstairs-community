export function EvidencePicker({
  lines,
  selected,
  change,
  disabled,
  fits,
  forHiring = false,
}: {
  lines: { line: number; text: string }[];
  selected: number[];
  change: (ids: number[]) => void;
  disabled: boolean;
  forHiring?: boolean;
  fits: (ids: number[]) => boolean;
}) {
  if (!lines.length) return null;
  const chosen = new Set(selected);
  const withLine = (id: number) => [...selected, id].sort((a, b) => a - b);
  const toggle = (id: number) => {
    if (disabled) return;
    if (chosen.has(id)) {
      change(selected.filter((n) => n !== id));
      return;
    }
    const next = withLine(id);
    if (fits(next)) change(next);
  };
  const limitHit = lines.some(
    (l) => !chosen.has(l.line) && !fits(withLine(l.line)),
  );

  return (
    <details className="inlineExcerpt">
      <summary style={{ cursor: "pointer", padding: "6px 0" }}>
        Public research excerpts ({selected.length}/{lines.length} selected)
      </summary>
      <div style={{ display: "grid", gap: 8, paddingTop: 6 }}>
        <p style={{ margin: 0, fontSize: 12, lineHeight: 1.4 }}>
          {forHiring
            ? "Only checked lines, source URL and date go to the manager’s model for this draft. Review proposed roles and skills before hiring."
            : "Opt in per excerpt. Only checked public lines plus source URL and date are shared in the project, visible to your team and processing models."}
          {" "}No private reply is shared.
        </p>
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <span style={{ fontSize: 12 }} aria-live="polite">
            {selected.length} selected
          </span>
          <button
            type="button"
            disabled={disabled || !selected.length}
            onClick={() => change([])}
            style={{ minHeight: 32, padding: "4px 10px" }}
          >
            Clear
          </button>
        </div>
        {limitHit && (
          <p
            role="status"
            aria-live="polite"
            style={{ margin: 0, fontSize: 12, color: "#9a3412" }}
          >
            3,000-character budget reached. Uncheck an excerpt to add another.
          </p>
        )}
        <fieldset
          style={{
            border: 0,
            margin: 0,
            padding: 0,
            minWidth: 0,
            gridAutoRows: "max-content",
            gridTemplateColumns: "minmax(0,1fr)",
            maxHeight: "14rem",
            overflowY: "auto",
            display: "grid",
            gap: 6,
          }}
        >
          <legend
            style={{
              position: "absolute",
              width: 1,
              height: 1,
              overflow: "hidden",
              clipPath: "inset(50%)",
            }}
          >
            Select public research excerpts to share
          </legend>
          {lines.map(({ line, text }) => {
            const checked = chosen.has(line);
            const locked = disabled || (!checked && !fits(withLine(line)));
            return (
              <label
                key={line}
                style={{
                  display: "flex",
                  alignItems: "flex-start",
                  gap: 8,
                  padding: "6px 4px",
                  flexShrink: 0,
                  minHeight: 44,
                  opacity: locked ? 0.6 : 1,
                  cursor: locked ? "not-allowed" : "pointer",
                }}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={locked}
                  onChange={() => toggle(line)}
                  style={{ marginTop: 2, flexShrink: 0 }}
                />
                <span
                  style={{
                    fontSize: 13,
                    lineHeight: 1.35,
                    minWidth: 0,
                    overflowWrap: "anywhere",
                  }}
                >
                  <strong>L{line}:</strong> {text}
                </span>
              </label>
            );
          })}
        </fieldset>
      </div>
    </details>
  );
}
