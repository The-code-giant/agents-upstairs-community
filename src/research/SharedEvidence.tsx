export function SharedEvidence({
  receipt,
}: {
  receipt: {
    url: string;
    at: number;
    digest: string;
    lines: { line: number; text: string }[];
  };
}) {
  const count = receipt.lines.length;
  const localDate = Number.isFinite(receipt.at)
    ? new Date(receipt.at).toLocaleString()
    : "Unknown date";

  return (
    <details
      className="sourceStamp"
      style={{
        maxWidth: "100%",
        boxSizing: "border-box",
        overflowWrap: "anywhere",
      }}
    >
      <summary>
        Source receipt ({count} {count === 1 ? "line" : "lines"})
      </summary>
      <div style={{ display: "grid", gap: 6, marginTop: 8, minWidth: 0 }}>
        <div>
          <strong>Address ·</strong> <span>{receipt.url}</span>
        </div>
        <div>
          <strong>Recorded ·</strong> <time>{localDate}</time>
        </div>
        {count > 0 ? (
          <ul
            style={{
              margin: 0,
              padding: 0,
              listStyle: "none",
              display: "grid",
              gap: 4,
            }}
          >
            {receipt.lines.map((item, i) => (
              <li key={`${item.line}-${i}`}>
                <code>L{item.line}</code> {item.text}
              </li>
            ))}
          </ul>
        ) : (
          <p style={{ margin: 0 }}>No shared lines.</p>
        )}
        <details>
          <summary>Check selection fingerprint (SHA-256)</summary>
          <code style={{ whiteSpace: "normal", wordBreak: "break-all" }}>
            {receipt.digest}
          </code>
          <p style={{ margin: "4px 0 0" }}>
            This fingerprint identifies the shared excerpts. Check the site
            separately for accuracy.
          </p>
        </details>
      </div>
    </details>
  );
}
