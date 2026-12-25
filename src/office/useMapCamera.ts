import { useLayoutEffect, useRef, useState } from "react";

const home = { zoom: 1, x: 0.5, y: 0.5 };
function load(key: string) {
  if (key) {
    try {
      const { zoom, x, y } =
        JSON.parse(sessionStorage.getItem(key) ?? "null") ?? {};
      if (
        [x, y, zoom].every(Number.isFinite) &&
        x >= 0 &&
        x <= 1 &&
        y >= 0 &&
        y <= 1 &&
        zoom >= 1 &&
        zoom <= 3 &&
        Number.isInteger(zoom * 4)
      )
        return { zoom, x, y };
    } catch {
      /* Private browsing or invalid saved layout. */
    }
  }
  return home;
}

export function useMapCamera(office: string, floor: number, camera: string) {
  const key = camera ? "map:" + JSON.stringify([office, floor, camera]) : "";
  const stage = useRef<HTMLDivElement>(null);
  const [state, set] = useState(() => ({ key, ...load(key) }));
  // Change framing before the next camera paints, without remounting the controls.
  if (state.key !== key) set({ key, ...load(key) });

  useLayoutEffect(() => {
    if (!stage.current) return;
    const node = stage.current;
    let { x, y, zoom } = state;
    let width = 0,
      height = 0;
    function restore() {
      if (!node.clientWidth || !node.clientHeight) return;
      width = node.clientWidth;
      height = node.clientHeight;
      node.scrollTo(
        x * node.scrollWidth - width / 2,
        y * node.scrollHeight - height / 2,
      );
    }
    function pan() {
      if (
        !width ||
        !height ||
        width !== node.clientWidth ||
        height !== node.clientHeight
      )
        return;
      if (node.scrollWidth > width)
        x = (node.scrollLeft + width / 2) / node.scrollWidth;
      if (node.scrollHeight > height)
        y = (node.scrollTop + height / 2) / node.scrollHeight;
    }
    function save() {
      if (!key || !width || !height) return;
      try {
        if (zoom === 1 && x === home.x && y === home.y)
          sessionStorage.removeItem(key);
        else sessionStorage.setItem(key, JSON.stringify({ zoom, x, y }));
      } catch {
        /* Map navigation still works without storage. */
      }
    }
    // Start lists at their heading rather than halfway through a changed roster.
    if (!key && zoom === 1) {
      node.scrollTo(0, 0);
      return;
    }
    restore();
    if (!key) return;
    const observer = new ResizeObserver(restore);
    observer.observe(node);
    node.addEventListener("scroll", pan);
    window.addEventListener("pagehide", save);
    return () => {
      observer.disconnect();
      node.removeEventListener("scroll", pan);
      window.removeEventListener("pagehide", save);
      save();
    };
  }, [state]);

  function resize(zoom: number) {
    if (!stage.current) return;
    const node = stage.current;
    if (zoom === 1) set({ key, ...home });
    else if (node.clientWidth && node.clientHeight)
      set({
        key,
        zoom,
        x: (node.scrollLeft + node.clientWidth / 2) / node.scrollWidth,
        y: (node.scrollTop + node.clientHeight / 2) / node.scrollHeight,
      });
  }
  return { stage, zoom: state.zoom, resize };
}
