import {usePanelWidths} from "../app/PanelWidths";
import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, FileCode2, GitFork } from "lucide-react";
import type { CodeGraph } from "../../server/knowledge/codeGraph";
import "./codeCalls.css";
type Result = Awaited<ReturnType<CodeGraph["inspect"]>>;
export function CodeCalls({
  id,
  post,
}: {
  id?: string;
  post: (body: object, signal: AbortSignal) => Promise<Result>;
}) {
  const panels=usePanelWidths();
  const ref = useRef<HTMLDialogElement>(null);
  const request = useRef<AbortController | null>(null);
  const [data, show] = useState<Result>();
  const [error, fail] = useState(false);
  const [active, pick] = useState("");
  const [search, find] = useState("");
  const [list, toggle] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const current = data?.nodes.find((n) => n.name === active);
  const links =
    data?.edges.filter((e) => e.caller === active || e.callee === active) ?? [];
  useEffect(
    () => () => {
      request.current?.abort();
    },
    [],
  );
  function reset() {
    request.current?.abort();
    show(undefined);
    fail(false);
    find("");
    pick("");
    toggle(false);
  }
  function select(name: string) {
    pick(name);
    requestAnimationFrame(() => {
      heading.current?.focus({ preventScroll: true });
      heading.current?.scrollIntoView({ block: "nearest" });
    });
  }
  async function run() {
    reset();
    ref.current?.showModal();
    const controller = new AbortController();
    request.current = controller;
    try {
      const result = await post(
        {
          kind: "codeGraph",
          confirm: true,
          ...(id ? { id } : { sample: true }),
        },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      show(result);
      pick(
        result.edges.find((e) => e.caller === "payable" && !id)?.caller ??
          result.edges[0]?.caller ??
          result.nodes[0]?.name ??
          "",
      );
    } catch {
      if (!controller.signal.aborted) fail(true);
    }
  }
  const lines = data?.text.split(/\r\n?|\n/) ?? [];
  const next =
    data?.nodes
      .filter((n) => n.line > (current?.line ?? 0))
      .sort((a, b) => a.line - b.line)[0]?.line ?? lines.length + 1;
  return (
    <>
      <button
        type="button"
        className="callLaunch"
        aria-haspopup="dialog"
        onClick={run}
      >
        <GitFork size={16} />
        {id ? "Map this excerpt locally" : "Explore sample code"}
      </button>
      <dialog
        ref={ref}
        className="callDesk"
        aria-label="Python call map"
        onClose={reset}
      >
        <header>
          <button onClick={() => ref.current?.close()}>
            <ArrowLeft size={16} />
            Back to Files
          </button>
          <span>
            {id ? "Shared excerpt" : "Fictional store"} · Local Graphify · No AI
            calls
          </span>
        </header>
        {error ? (
          <p role="alert">
            Couldn’t map this revision. Check Python syntax and the local
            Graphify installation. File relationships still work.
          </p>
        ) : !data ? (
          <p role="status">Reading function definitions…</p>
        ) : !current ? (
          <p role="status">No unambiguous top-level functions found.</p>
        ) : (
          <div style={panels.style} className="knowledgeGrid">
            <div className="shelves">
              <div className="kTop">
                <h2>Functions · {data.nodes.length}</h2>
              </div>
              <input
                type="search"
                aria-label="Find a function"
                placeholder="Find a function"
                value={search}
                onChange={(e) => find(e.target.value)}
              />
              <div className="callNames">
                {data.nodes
                  .filter((n) =>
                    n.name.toLowerCase().includes(search.trim().toLowerCase()),
                  )
                  .map((n) => (
                    <button
                      key={n.name}
                      aria-pressed={active === n.name}
                      onClick={() => select(n.name)}
                    >
                      <span>{n.name}</span>
                      <small>L{n.line}</small>
                    </button>
                  ))}
              </div>
            </div>
            {panels.first}
        <div className="kReader">
              <div className="kTrail">
                <FileCode2 size={18} />
                {data.source}
              </div>
              <h2 tabIndex={-1} ref={heading}>
                {active}()
              </h2>
              <span className="kBadge">Definition · L{current.line}</span>
              <pre tabIndex={0} aria-label="Function source">
                {lines.map(
                  (line, i) =>
                    i + 1 >= current.line &&
                    i + 1 < next && (
                      <span
                        key={i}
                        data-call={links.some(
                          (e) => e.caller === active && e.line === i + 1,
                        )}
                      >
                        <span className="lineNumber">{i + 1}</span>
                        {line}
                      </span>
                    ),
                )}
              </pre>
              <small>
                Revision {data.revision.slice(0, 12)} · {data.edges.length}{" "}
                calls in this file
              </small>
              <p>
                These links show direct calls found in the source. Dynamic calls
                and ambiguous names can be missing. No code was run.
              </p>
            </div>
            {panels.second}
        <section className="kRelations">
              <div className="kTop">
                <h2>Relationships</h2>
                <div>
                  {["Graph", "List"].map((label, i) => (
                    <button
                      key={label}
                      aria-pressed={list === !!i}
                      onClick={() => toggle(!!i)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              <div
                className={list ? "callList" : "callMap"}
                role="group"
                aria-label="Direct calls"
              >
                {!list && <strong>{active}()</strong>}
                {links.length === 0 && <p>No direct links found.</p>}
                <div className="callBranches">
                  {links.map((e) => {
                    const outgoing = e.caller === active;
                    const name = outgoing ? e.callee : e.caller;
                    return (
                      <button
                        key={JSON.stringify(e)}
                        onClick={() => select(name)}
                      >
                        <span>{outgoing ? "Calls" : "Called by"}</span>
                        <b>{name}()</b>
                        <small>L{e.line}</small>
                        <ArrowRight size={15} />
                      </button>
                    );
                  })}
                </div>
              </div>
            </section>
          </div>
        )}
      </dialog>
    </>
  );
}
