import type { Runner } from "../../server/runtime/runner";
import "./usageLedger.css";
type Data = ReturnType<Runner["list"]>;
const fmt = (n: number) => n.toLocaleString();
function reveal(id: string) {
  const node = document.getElementById(id);
  if (!(node instanceof HTMLDetailsElement)) return;
  node.open = true;
  node.querySelector("summary")?.focus({ preventScroll: true });
  node.scrollIntoView({ block: "start" });
}
export function UsageLedger({
  data: d,
  refresh,
  busy,
}: {
  data: Data;
  refresh: () => void;
  busy: boolean;
}) {
  const { officeUsage: u, capacity: c, admission: a } = d;
  const other = Math.max(0, d.reserved - u.reserved);
  const gap = Math.max(
    0,
    u.perAttempt + c.reserve + d.reported + d.reserved - d.tokenCap,
  );
  const tokenStop = c.enforced && gap > 0;
  const waiting = a.until > u.at;
  const unknown = d.unknown > 0 && !d.knownAttempts;
  return (
    <section className="panel ledger" aria-label="Usage and recovery">
      <div className="top">
        <h2>Usage in this office</h2>
        <button onClick={refresh} disabled={busy}>
          Check again
        </button>
      </div>
      <small>
        Last 24 hours · Updated {new Date(u.at).toLocaleTimeString()} · Provider
        bill unavailable
      </small>
      {!!u.accounts.length && (
        <details className="usagePeople">
          <summary>Usage by connection · {u.accounts.length}</summary>
          <small>
            Connection labels describe the host setup. They cannot verify who
            signed in. A quota pool shares a waiting period across employees and
            offices. Counts below cover only this office.
          </small>
          <ul>
            {u.accounts.map((p) => (
              <li key={JSON.stringify([p.provider, p.account, p.pool])}>
                <strong>
                  {p.provider}
                  <small>{p.account}</small>
                </strong>
                <div>
                  <small>Quota pool</small>
                  {p.pool}
                  {p.until > u.at && (
                    <small>
                      On hold · Check again {new Date(p.until).toLocaleString()}
                    </small>
                  )}
                  {p.auth && (
                    <small>
                      Last attempt failed sign-in. Check the connection before
                      retrying.
                    </small>
                  )}
                </div>
                <div>
                  <small>
                    {p.calls} {p.calls === 1 ? "attempt" : "attempts"} ·{" "}
                    {p.succeeded} successful
                  </small>
                  {p.running > 0 && <small>{p.running} running</small>}
                  {p.timed > 0 && (
                    <small>
                      {p.elapsed < 1000
                        ? p.elapsed + " ms"
                        : (p.elapsed / 1000).toFixed(1) + " s"}{" "}
                      · {p.timed} of {p.calls} timed
                    </small>
                  )}
                </div>
                <div>
                  <small>Known tokens</small>
                  {p.known ? fmt(p.tokens) : "Unreported"}
                  {p.verified > 0 && (
                    <small>{fmt(p.verified)} owner verified</small>
                  )}
                  {p.reports > 0 && (
                    <small>
                      {fmt(p.input)} input · {fmt(p.output)} output from{" "}
                      {p.reports} {p.reports === 1 ? "report" : "reports"}
                    </small>
                  )}
                  {p.cacheReports > 0 && (
                    <small>
                      {fmt(p.cached)} cached input from {p.cacheReports}{" "}
                      {p.cacheReports === 1 ? "report" : "reports"}
                    </small>
                  )}
                </div>
                <div>
                  <small>Reserved tokens</small>
                  {fmt(p.reserved)}
                  {p.older > 0 && <small>{p.older} older than 24h</small>}
                </div>
              </li>
            ))}
          </ul>
        </details>
      )}
      {u.people.length ? (
        <details className="usagePeople" open={u.people.length <= 5}>
          <summary>Usage by employee · {u.people.length}</summary>
          <ul>
            {u.people.map((person) => (
              <li key={person.employee}>
                <strong>
                  {person.name}
                  <small>
                    {person.calls} {person.calls === 1 ? "attempt" : "attempts"}{" "}
                    in 24h
                  </small>
                </strong>
                <div>
                  <small>Known tokens</small>
                  {person.known ? (
                    fmt(person.tokens)
                  ) : person.calls ? (
                    <span>Unknown</span>
                  ) : (
                    "—"
                  )}
                  {!!person.verifiedCount && (
                    <small>{fmt(person.verified)} owner verified</small>
                  )}
                </div>
                <div>
                  <small>Est. per success</small>
                  {person.estimate === null
                    ? "Unavailable"
                    : fmt(person.estimate) + " tokens"}
                </div>
                <div>
                  <small>Unreported</small>
                  {person.unreported}{" "}
                  {person.older > 0 && (
                    <small>{person.older} older than 24h</small>
                  )}
                </div>
                <div>
                  <small>Reserved tokens</small>
                  {fmt(person.reserved)}
                </div>
              </li>
            ))}
          </ul>
          <small>
            Estimates use the median of at least three successful runs with
            positive known counts in the last 24 hours. Estimates never affect
            limits.
          </small>
        </details>
      ) : (
        <p>No attempts in the last day or unresolved usage here.</p>
      )}
      <div className="usageRecovery" data-blocked={!!a.reason}>
        <strong>
          {a.reason ? "Why the next run is waiting" : "Shared token allowance"}
        </strong>
        {d.heldByOwner ? (
          <p>Work is paused. Review Run controls before resuming.</p>
        ) : (
          <>
            {!c.limit && (
              <p>
                Office attempts are set to zero. This pauses Codex even with
                daily limits off. Review capacity below.
              </p>
            )}
            {tokenStop && (
              <p>
                {fmt(gap)} more tokens needed to start one run. Each attempt
                needs {fmt(u.perAttempt)} available.
              </p>
            )}
            {c.enforced && c.limit > 0 && c.used >= c.limit && (
              <p>
                This office has used {c.used} of {c.limit} daily attempts.
              </p>
            )}
            {c.enforced && d.used >= d.cap && (
              <p>
                All offices together have used {d.used} of {d.cap} daily
                attempts. Wait for an attempt to leave the 24-hour window.
                Increasing the token allowance won’t free an attempt.
              </p>
            )}
            {waiting && (
              <p>
                Codex reported a provider limit. Raising local limits won’t
                clear it.
              </p>
            )}
            {a.reason && a.nextCheck > 0 && (
              <p>
                Next capacity check around{" "}
                {new Date(a.nextCheck).toLocaleString()}. Availability can
                change.
              </p>
            )}
          </>
        )}
        <p>
          All offices · {fmt(d.tokenCap)} total · {fmt(c.reserve)} personal
          reserve ·{" "}
          {unknown ? "no confirmed usage yet" : fmt(d.reported) + " known"} ·{" "}
          {fmt(d.reserved)} held · {fmt(a.remaining)} available
          {!c.enforced ? " for offices with limits on" : ""}.
          {c.enforced &&
            gap > u.perAttempt &&
            " Commitments exceed the shared allowance by " +
              fmt(gap - u.perAttempt) +
              " tokens."}
        </p>
        {d.reserved > 0 && (
          <p>
            Held in this office · {fmt(u.reserved)} tokens. Other offices ·{" "}
            {fmt(other)} tokens.{" "}
            {u.running > 0 && u.running + " still running here. "}
            {u.older > 0 &&
              u.older + " unresolved here from before this window. "}
            Unknown counts stay reserved until verified.
            {other > 0 && " Open the originating office to check its holds."}
          </p>
        )}
        {d.pendingUsage.length > 0 && (
          <button type="button" onClick={() => reveal("verifyUsage")}>
            Verify usage in this office
          </button>
        )}
        {a.reason &&
          !d.heldByOwner &&
          (!c.limit ||
            tokenStop ||
            (c.enforced && (c.used >= c.limit || d.used >= d.cap))) && (
            <button type="button" onClick={() => reveal("officeCapacity")}>
              Review capacity
            </button>
          )}
        {a.reason && (
          <small>
            Checking usage does not start a run. Approved work can resume when
            capacity returns.
          </small>
        )}
      </div>
    </section>
  );
}
