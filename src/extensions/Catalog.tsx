import { useState } from "react";
import catalog from "../../sdk/catalog.json";
export function Catalog({ choose }: { choose: (b: unknown) => void }) {
  const [q, search] = useState("");
  const hits = catalog.filter(({ spec: s }) =>
    [s.title, s.publisher, s.id, ...s.steps.map((x) => x.instruction)]
      .join(" ")
      .toLowerCase()
      .includes(q.trim().toLowerCase()),
  );
  return (
    <article>
      <div className="top">
        <h3>Workflow catalog</h3>
        <small>
          Offline · {hits.length} of {catalog.length}
        </small>
      </div>
      <input
        type="search"
        aria-label="Search workflows"
        placeholder="Search by goal, skill or publisher"
        value={q}
        onChange={(e) => search(e.target.value)}
      />
      <div className="plugin-grid">
        {hits.map((b) => (
          <div key={b.spec.id}>
            <strong>{b.spec.title}</strong>
            <small>
              {b.spec.publisher} · v{b.spec.version}
            </small>
            <p>{b.spec.steps.map((s) => s.title).join(" → ")}</p>
            <button className="btn" onClick={() => choose(b)}>
              Preview {b.spec.title}
            </button>
          </div>
        ))}
      </div>
      {!hits.length && (
        <p>No match. Try another term or import a signed workflow below.</p>
      )}
    </article>
  );
}
