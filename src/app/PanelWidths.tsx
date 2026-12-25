import { useRef, useState, type CSSProperties } from "react";
import { GripVertical } from "lucide-react";
import "./panelWidths.css";

type Layout = [number, number];
function initial(defaults: Layout, key?: string): Layout {
  if (key)
    try {
      const pair = JSON.parse(localStorage.getItem(key) ?? "null");
      if (
        Array.isArray(pair) &&
        pair.length === 2 &&
        pair.every(Number.isInteger) &&
        pair[0] >= 20 &&
        pair[0] <= 29 &&
        pair[1] >= 59 &&
        pair[1] <= 70 &&
        pair[1] - pair[0] >= 35
      )
        return [pair[0], pair[1]];
    } catch {}
  return defaults;
}
export function usePanelWidths(name?: string, defaults: Layout = [21, 61]) {
  const key = name ? "panel-widths-v1:" + name : undefined;
  const [layout, set] = useState<Layout>(() => initial(defaults, key));
  const drag = useRef<{
    id: number;
    before: Layout;
    offset: number;
    start: number;
  } | null>(null);
  function change(value: Layout, save: boolean) {
    set(value);
    if (save && key)
      try {
        localStorage.setItem(key, JSON.stringify(value));
      } catch {
        /* Device storage is optional. */
      }
  }
  function handle(i: 0 | 1) {
    const min = i === 0 ? 20 : Math.max(59, layout[0] + 35);
    const max = i === 0 ? Math.min(29, layout[1] - 35) : 70;
    const width = layout[i];
    const apply = (pos: number, save: boolean) => {
      const next: Layout = [...layout];
      next[i] = Math.min(max, Math.max(min, Math.round(pos)));
      change(next, save);
    };
    function cancel() {
      if (!drag.current) return;
      const before = drag.current.before;
      drag.current = null;
      change(before, false);
    }
    return (
      <div
        role="separator"
        aria-label={
          i === 0 ? "Navigation panel width" : "Reading panel boundary"
        }
        aria-orientation="vertical"
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={width}
        aria-valuetext={width + "% from the left"}
        title="Drag or use arrow keys. Enter resets the layout."
        className="panelGrip"
        tabIndex={0}
        style={{ left: width + "%" }}
        onKeyDown={(e) => {
          if (e.key === "Escape" && drag.current) {
            e.preventDefault();
            e.stopPropagation();
            cancel();
            return;
          }
          if (drag.current) return;
          if (e.key === "Enter") {
            e.preventDefault();
            change(defaults, true);
            return;
          }
          const delta = e.shiftKey ? 5 : 1;
          const targets: Record<string, number> = {
            ArrowLeft: width - delta,
            ArrowRight: width + delta,
            Home: min,
            End: max,
          };
          if (typeof targets[e.key] === "number") {
            e.preventDefault();
            apply(targets[e.key], true);
          }
        }}
        onDoubleClick={() => change(defaults, true)}
        onPointerDown={(e) => {
          if (e.button !== 0 || drag.current) return;
          const box = e.currentTarget.parentElement!.getBoundingClientRect();
          if (!box.width) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = {
            id: e.pointerId,
            before: layout,
            offset: e.clientX,
            start: box.width,
          };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (d && d.id === e.pointerId)
            apply(
              d.before[i] + (100 * (e.clientX - d.offset)) / d.start,
              false,
            );
        }}
        onPointerUp={(e) => {
          const d = drag.current;
          if (!d || d.id !== e.pointerId) return;
          drag.current = null;
          apply(d.before[i] + (100 * (e.clientX - d.offset)) / d.start, true);
        }}
        onPointerCancel={cancel}
        onLostPointerCapture={cancel}
      >
        <GripVertical aria-hidden size={16} />
      </div>
    );
  }
  return {
    style: {
      "--panel-left": layout[0] + "%",
      "--panel-right": 100 - layout[1] + "%",
    } as CSSProperties,
    first: handle(0),
    second: handle(1),
  };
}
