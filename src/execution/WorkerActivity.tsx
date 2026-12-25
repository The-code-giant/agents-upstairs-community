import { RunDiagnostics } from "./RunDiagnostics";
import { useEffect, useState, useRef } from "react";
import type { WorkerLedger } from "../../server/runtime/workerLedger";
import { api } from "../api";
import "./workerActivity.css";
type Item = ReturnType<WorkerLedger["list"]>[number];
const time = (ms: number) => new Date(ms).toLocaleTimeString();
export function WorkerActivity({
  office,
  team,
}: {
  office: string;
  team: { id: string; name: string }[];
}) {
  const [rows, set] = useState<Item[]>([]);
  const [error, warn] = useState("");
  const [busy, lock] = useState(false);
  const [confirm, choose] = useState("");
  const seq = useRef(0);
  const [inspect, inspectEmployee] = useState<{person:string}>();
  const [refreshCycle, advance] = useState(0);
  const [ready, mark] = useState(false);
  async function load(item?: Item) {
    const id = ++seq.current;
    if (item) lock(true);
    try {
      const res = await api(
        "/api/" + office + "/workers",
        item
          ? {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ event: item.event, handle: item.handle }),
            }
          : {signal:AbortSignal.timeout(10000)},
      );
      if (!res.ok) throw Error();
      const next: Item[] = await res.json();
      if (seq.current !== id) return;
      set(next);
      mark(true);
      warn("");
      choose((old) =>
        next.some((r) => r.handle === old && !r.ended && !r.requested)
          ? old
          : "",
      );
    } catch {
      if (seq.current === id)
        warn(
          item
            ? "This run may have changed. Refresh to check its status."
            : "Couldn’t refresh worker activity. Last known status shown.",
        );
    } finally {
      if(seq.current===id)advance(n=>n+1);
      if (item) {
        lock(false);
        choose("");
      }
    }
  }
  useEffect(() => {
    void load();
    return () => {
      seq.current++;
    };
  }, [office]);
  const running = rows.filter((x) => !x.ended);
  useEffect(() => {
    const changed = (event: Event) => {
      const { office: id, count } = (event as CustomEvent).detail;
      if (
        id === office &&
        !busy &&
        !document.hidden &&
        count !== running.length
      )
        void load();
    };
    window.addEventListener("worker-count", changed);
    return () => window.removeEventListener("worker-count", changed);
  }, [office, busy, running.length]);
  useEffect(() => {
    if (busy || !running.length) return;
    const timer = setTimeout(() => {
      if (!document.hidden) void load();
    }, 3000);
    const visible = () => {
      if (!document.hidden) void load();
    };
    document.addEventListener("visibilitychange", visible);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [busy, rows, refreshCycle]);
  function render(w: Item) {
    const lost = w.outcome?.startsWith("Interrupted");
    return (
      <li key={w.handle}>
        <div>
          <strong>
            {team.find((x) => x.id === w.employee)?.name ?? "Former employee"}
          </strong>
          <small>
            {w.path === "simulation"
              ? "Simulation"
              : w.path === "codex-cli"
                ? "Codex"
                : w.path==="ollama"?"Ollama":w.path==="lmstudio"?"LM Studio":"Local runner"}{" "}
            ·{" "}
            {w.event.startsWith("talk-")
              ? "Conversation or project"
              : w.event.startsWith("flow-")
                ? "Workflow"
                : "Assignment"}{" "}
            · {w.handle.slice(0, 8)}
          </small>
          <small>
            {w.session==="current" ? "This runner" : w.session==="peer" ? "Another runner in this session" :
             w.session==="other" ? "Separate local session" : "Session unknown"}
          </small>
          <small>
            {new Date(w.started).toLocaleDateString()} · Started{" "}
            {time(w.started)} · Last check {time(w.seen)}
          </small>
        </div>
        <div>
          <strong>
            {lost
              ? "Connection lost"
              : w.ended
                ? "Result blocked"
                : w.requested
                  ? "Cancellation requested"
                  : "Running"}
          </strong>
          <small>
            {lost
              ? "No result was saved. Check usage before retrying. This run won’t restart automatically."
              : w.ended
                ? "This run ended without saving a reply. Recorded usage still counts."
                : w.requested
                  ? "Waiting for the worker. A late reply will be discarded."
                  : "Deadline " + time(w.deadline)}
          </small>
        </div>
        {w.ended && team.some(t=>t.id===w.employee) && (
          <div className="workerActions">
            <button className="btn" type="button" onClick={()=>inspectEmployee({person:w.employee})}>
              Check employee usage
            </button>
          </div>
        )}
        {!w.ended && !w.requested && (
          <div className="workerActions">
            {confirm === w.handle ? (
              <>
                <small>
                  Discard any reply from this run? Usage may still count.
                </small>
                <button
                  disabled={busy}
                  type="button"
                  className="btn"
                  onClick={() => choose("")}
                >
                  Keep running
                </button>
                <button
                  disabled={busy}
                  type="button"
                  className="primary"
                  onClick={() => void load(w)}
                >
                  Confirm cancellation
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={busy}
                className="btn"
                onClick={() => choose(w.handle)}
              >
                Cancel this run
              </button>
            )}
          </div>
        )}
      </li>
    );
  }
  const ended = rows.filter((w) => w.ended);
  return (
    <section className="panel workerActivity" aria-label="Worker activity">
      <div className="top">
        <h2>Worker activity</h2>
        <button className="btn" disabled={busy} onClick={() => void load()}>
          Refresh activity
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      <small role="status">
        {!ready
          ? error
            ? "Status unavailable"
            : "Checking local runs…"
          : running.length
            ? running.length + " active in this office"
            : "No active runs listed"}{" "}
        · Local supervisor only
      </small>
      {!!running.length && <ul>{running.map(render)}</ul>}
      {!!ended.length && (
        <details>
          <summary>
            Recent interruptions and cancellations · {ended.length}
          </summary>
          <ul>{ended.map(render)}</ul>
        </details>
      )}
      <RunDiagnostics office={office} team={team} inspect={inspect}/>
    </section>
  );
}
