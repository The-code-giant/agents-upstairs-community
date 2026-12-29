import { useEffect, useRef } from "react";

export function togglesShortcuts(
  event: Pick<
    KeyboardEvent,
    | "key"
    | "ctrlKey"
    | "altKey"
    | "metaKey"
    | "repeat"
    | "isComposing"
    | "defaultPrevented"
  >,
  target: Pick<HTMLElement, "tagName" | "isContentEditable"> | null,
) {
  return (
    event.key === "?" &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    !event.repeat &&
    !event.isComposing &&
    !event.defaultPrevented &&
    !target?.isContentEditable &&
    !["INPUT", "TEXTAREA", "SELECT"].includes(target?.tagName ?? "")
  );
}

// Let the native dialog dismiss itself without also closing a viewer behind it.
export function keepEscapeInGuide(
  event: Pick<KeyboardEvent, "key" | "stopPropagation">,
) {
  if (event.key === "Escape") event.stopPropagation();
}

export function KeyboardShortcuts() {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    function toggle(event: KeyboardEvent) {
      const dialog = ref.current;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (!dialog || !togglesShortcuts(event, target)) return;
      if (!dialog.open && document.querySelector("dialog[open]")) return;
      event.preventDefault();
      if (dialog.open) dialog.close();
      else dialog.showModal();
    }
    window.addEventListener("keydown", toggle);
    return () => window.removeEventListener("keydown", toggle);
  }, []);

  return (
    <dialog
      ref={ref}
      className="shortcutHelp"
      aria-labelledby="shortcutTitle"
      onKeyDown={keepEscapeInGuide}
    >
      <h2 id="shortcutTitle">Keyboard shortcuts</h2>
      <dl>
        <dt>Search company</dt>
        <dd>
          <kbd>Cmd K</kbd> or <kbd>Ctrl K</kbd>
        </dd>
        <dt>Move through search results</dt>
        <dd>
          <kbd>↑</kbd> <kbd>↓</kbd>
        </dd>
        <dt>Open selected result</dt>
        <dd>
          <kbd>Enter</kbd>
        </dd>
        <dt>Find a teammate on the Team page</dt>
        <dd>
          <kbd>/</kbd>
        </dd>
        <dt>Move between controls</dt>
        <dd>
          <kbd>Tab</kbd>
        </dd>
        <dt>Toggle this guide</dt>
        <dd>
          <kbd>?</kbd>
        </dd>
        <dt>Close dialog</dt>
        <dd>
          <kbd>Esc</kbd>
        </dd>
      </dl>
      <button type="button" onClick={() => ref.current?.close()}>
        Close
      </button>
    </dialog>
  );
}
