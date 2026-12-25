import { useEffect, useState } from "react";

export function previewName() {
  if (
    location.port !== "4318" ||
    !["localhost", "127.0.0.1"].includes(location.hostname)
  )
    return "";
  const src = document
    .querySelector<HTMLScriptElement>('script[type="module"][src]')
    ?.getAttribute("src");
  const id = src?.match(/^\/assets\/index-([\w-]+)\.js$/)?.[1];
  return id ? "Preview · " + id : "Sample preview";
}

export function changedBuild(current: string, html: string, style?: string) {
  const next = html.match(
    /<script\b[^>]*\bsrc="(\/assets\/index-[\w-]+\.js)"/,
  )?.[1];
  const css = html.match(
    /<link\b[^>]*\bhref="(\/assets\/index-[\w-]+\.css)"/,
  )?.[1];
  return (
    !!next &&
    !!current &&
    (current !== next || (!!style && !!css && style !== css))
  );
}
export function PreviewUpdate() {
  const [ready, set] = useState("");
  const [later, dismiss] = useState("");
  useEffect(() => {
    if (
      location.port !== "4318" ||
      !["localhost", "127.0.0.1"].includes(location.hostname)
    )
      return;
    const entry = document
      .querySelector<HTMLScriptElement>('script[type="module"][src]')
      ?.getAttribute("src");
    if (!entry) return;
    const style =
      document
        .querySelector('link[rel="stylesheet"][href^="/assets/index-"]')
        ?.getAttribute("href") ?? undefined;
    let active = false;
    const controller = new AbortController();
    async function check() {
      if (active || document.hidden) return;
      active = true;
      try {
        const response = await fetch("/", {
          cache: "no-store",
          signal: controller.signal,
        });
        if (response.ok) {
          const html = await response.text();
          if (!controller.signal.aborted && html.includes("/assets/index-"))
            set(changedBuild(entry!, html, style) ? html : "");
        }
      } catch {
        /* Preview restarts can temporarily interrupt the request. */
      } finally {
        active = false;
      }
    }
    void check();
    const timer = window.setInterval(check, 20000);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.clearInterval(timer);
      controller.abort();
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, []);
  return ready && ready !== later ? (
    <div
      role="status"
      style={{
        position: "fixed",
        bottom: 16,
        right: 16,
        maxWidth: "90vw",
        padding: 12,
        background: "#fffaf2",
        color: "#302218",
        border: "1px solid #b54b1d",
        borderRadius: 12,
        zIndex: 1000,
      }}
    >
      New preview available. Save drafts first.{" "}
      <button className="btn" onClick={() => location.reload()}>
        Reload preview
      </button>{" "}
      <button className="btn" onClick={() => dismiss(ready)}>
        Later
      </button>
    </div>
  ) : null;
}
