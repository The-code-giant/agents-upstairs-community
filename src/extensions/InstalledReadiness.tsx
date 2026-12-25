import { useState } from "react";
import type { InstalledChecks } from "../../server/extensions/installedChecks";
import { CircleCheck, FlaskConical } from "lucide-react";
type Proof = ReturnType<InstalledChecks["list"]>[number];
export function InstalledReadiness({
  proofs,
  people,
  busy,
  retest,
  initial,
}: {
  proofs: Proof[];
  people: { id: string; name: string }[];
  busy: boolean;
  retest: (proof: Proof, onFailure: (message: string) => void) => Promise<void>;
  initial: string;
}) {
  const [person, choose] = useState(initial);
  const [error, fail] = useState("");
  const [pending, start] = useState(false);
  const proof = proofs.find((p) => p.employee === person);
  const current = proof?.status === "Tested offline";
  return (
    <div className="installedReadiness">
      <label>
        Employee readiness
        <select
          disabled={busy}
          value={person}
          onChange={(e) => {
            choose(e.target.value);
            fail("");
          }}
        >
          {people.map((p) => (
            <option value={p.id} key={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      <div role="status">
        <strong>
          {current ? <CircleCheck size={16} /> : <FlaskConical size={16} />}
          {proof?.status ?? "Needs access"}
        </strong>
        <small>Installed · {proof?.allowed ? "Access granted" : "No current access"}</small>
        {proof && (
          <small>
            {proof.lastUse
              ? (proof.lastUse.kind === "read" ? "Last tool read" : "Last checklist delivery") +
                " · " + new Date(proof.lastUse.at).toLocaleString()
              : "No use recorded for this grant"}
          </small>
        )}
        {!proof ? (
          <p>
            Review permissions to see who can use this package. A test cannot
            assign it.
          </p>
        ) : (
          <>
            {proof.allowed ? (
              <>
                <small>
                  Codex · {proof.model} · {proof.effort} effort
                </small>
                {proof.tested !== undefined && (
                  <small>
                    Last offline test ·{" "}
                    {new Date(proof.tested).toLocaleString()}
                  </small>
                )}
                <p>
                  {current
                    ? "Package checks passed. Live accounts and model responses are untested."
                    : proof.tested !== undefined
                      ? "Access, package or settings changed. Test again with sample data."
                      : "Check the package with sample data. No AI calls or live reads."}
                </p>
              </>
            ) : (
              <p>
                {proof.status === "Disabled"
                  ? "Resume access under permissions to test again."
                  : proof.status === "Needs approval"
                    ? "Review the changed access before testing."
                    : "Check the package owner and active team members."}
              </p>
            )}
          </>
        )}
      </div>
      {proof?.allowed && (
        <button
          className="btn"
          disabled={busy || pending}
          onClick={async () => {
            fail("");
            start(true);
            try {
              await retest(proof, fail);
            } finally {
              start(false);
            }
          }}
        >
          {pending
            ? "Checking…"
            : current
              ? "Run offline check again"
              : "Run offline check"}
        </button>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
