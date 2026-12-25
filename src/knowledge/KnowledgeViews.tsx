import { Children, useLayoutEffect, useRef, useState } from "react";
import { ChevronRight, Minus, Plus, Maximize } from "lucide-react";
export function KnowledgeTabs({ files = false }: { files?: boolean }) {
  function switchView() {
    history.pushState(
      null,
      "",
      location.pathname + (files ? "" : "?tab=files"),
    );
    window.dispatchEvent(new PopStateEvent("popstate"));
    requestAnimationFrame(() => {
      const el = document.getElementById(
        files ? "company-notebook" : "company-library",
      );
      el?.focus({ preventScroll: true });
      if (el) window.scrollTo(0, 0);
    });
  }
  return (
    <div className="kTabs">
      {files ? (
        <>
          <button onClick={switchView}>Notebook</button>
          <b>Files</b>
        </>
      ) : (
        <>
          <b>Notebook</b>
          <button onClick={switchView}>
            Files <ChevronRight size={15} />
          </button>
        </>
      )}
    </div>
  );
}
// Only the already-authorized children enter the map. Scale the nodes so
// keyboard focus and connectors follow their reflow in narrow panels.
export function RelationshipMap({ graph, label, children, fan = false, example = false }: {
  graph: boolean;
  label: string;
  children: React.ReactNode;
  fan?: boolean;
  example?: boolean;
}) {
  const [percent, setPercent] = useState(100);
  const change = (delta: number) => setPercent(n => Math.min(150, Math.max(80, n + delta)));
  if (!graph) return <div className="kList" role="group" aria-label={label}>{children}</div>;
  return <>
    <div className="mapTools" role="group" aria-label="Graph zoom"
      onKeyDown={e => {
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        if (e.key === "+" || e.key === "=") change(10);
        else if (e.key === "-") change(-10);
        else if (e.key === "0") setPercent(100);
        else return;
        e.preventDefault();
      }}>
      <button type="button" aria-label="Zoom out" aria-disabled={percent===80} onClick={()=>change(-10)}><Minus size={16}/></button>
      <output aria-label="Graph scale">{percent}%</output>
      <button type="button" aria-label="Zoom in" aria-disabled={percent===150} onClick={()=>change(10)}><Plus size={16}/></button>
      <button type="button" aria-label="Reset graph zoom" title="Reset graph zoom" onClick={()=>setPercent(100)}><Maximize size={15}/></button>
    </div>
    <div className={example ? "kMap exampleMap" : "kMap"} role="group" aria-label={label}
      style={{"--node-size": percent / 100} as React.CSSProperties}>
      {children}
      <RelationshipLines fan={fan} key={percent + ":" + Children.count(children)}/>
    </div>
  </>;
}

// Layout is measured locally. Lines carry no titles, identifiers or source text.
function RelationshipLines({ fan = false }: { fan?: boolean } = {}) {
  const svg = useRef<SVGSVGElement>(null);
  const [lines, draw] = useState("");
  useLayoutEffect(() => {
    const root = svg.current!.parentElement!;
    const nodes = Array.from(root.querySelectorAll<HTMLElement>(".kNode"));
    const center = root.querySelector<HTMLElement>(".kCentral")!;
    const update = () => {
      const bounds = root.getBoundingClientRect();
      const point = (node: HTMLElement) => {
        const rect = node.getBoundingClientRect();
        return {
          x: rect.left - bounds.left + rect.width / 2,
          y: rect.top - bounds.top + rect.height / 2,
        };
      };
      const c = point(center);
      const edges = nodes
        .filter((node) => node !== center)
        .map((node) => {
          const t = point(node);
          if (t.y < c.y || (fan && bounds.width > 425)) {
            const mid = (c.y + t.y) / 2;
            return (
              "M" +
              c.x +
              " " +
              c.y +
              " C" +
              c.x +
              " " +
              mid +
              " " +
              t.x +
              " " +
              mid +
              " " +
              t.x +
              " " +
              t.y
            );
          }
          // Route every project via the shared left gutter, clear of other nodes.
          const gutter = 18;
          return (
            "M" +
            c.x +
            " " +
            c.y +
            " H" +
            (gutter + 12) +
            " q-12 0 -12 12 V" +
            (t.y - 12) +
            " q0 12 12 12 H" +
            t.x
          );
        });
      draw(edges.join(" "));
    };
    const observer = new ResizeObserver(update);
    [root, ...nodes].forEach((n) => observer.observe(n));
    update();
    return () => observer.disconnect();
  }, [fan]);
  return (
    <svg ref={svg} aria-hidden="true" className="kEdges">
      <path d={lines} fill="none" stroke="#868d63" strokeWidth="1.25" />
    </svg>
  );
}
