import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Bold, Italic, Code, Heading2, List, Table2 } from "lucide-react";
import "./noteFormat.css";

// A small display-only subset. No URL handling, HTML parsing or embedded content.
function inline(value: string) {
  return value.split(/(\*\*[^*\n]+\*\*|\*[^*\n]+\*|`[^`\n]+`)/g).map((s, i) => {
    if (!(i % 2)) return s;
    if (s.startsWith("**")) return <strong key={i}>{s.slice(2, -2)}</strong>;
    if (s.startsWith("*")) return <em key={i}>{s.slice(1, -1)}</em>;
    return <code key={i}>{s.slice(1, -1)}</code>;
  });
}
const cells = (s: string) =>
  s
    ?.match(/^\|([^|]+)\|([^|]+)\|$/)
    ?.slice(1)
    .map((c) => c.trim());
export function NoteBody({ text }: { text: string }) {
  const lines = text.split("\n");
  const body: ReactNode[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i],
      head = cells(line);
    if (
      head &&
      cells(lines[i + 1])?.every((c) => /^-{3,}$/.test(c)) &&
      cells(lines[i + 2])
    ) {
      const rows: string[][] = [];
      i++;
      while (cells(lines[i + 1])) rows.push(cells(lines[++i])!);
      body.push(
        <table key={i}>
          <thead>
            <tr>
              {head.map((cell, j) => (
                <th key={j} scope="col">
                  {inline(cell)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, k) => (
              <tr key={k}>
                {r.map((cell, j) => (
                  <td key={j}>{inline(cell)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>,
      );
    } else if (line.startsWith("- ")) {
      const items = [line.slice(2)];
      while (lines[i + 1]?.startsWith("- ")) items.push(lines[++i].slice(2));
      body.push(
        <ul key={i}>
          {items.map((item, j) => (
            <li key={j}>{inline(item)}</li>
          ))}
        </ul>,
      );
    } else if (line.startsWith("## "))
      body.push(<h3 key={i}>{inline(line.slice(3))}</h3>);
    else
      body.push(
        <div key={i}>
          {inline(line)}
          {!line && <br />}
        </div>,
      );
  }
  return <div className="kBody noteBody">{body}</div>;
}
export function SavedNote({
  text,
  headline,
}: {
  text: string;
  headline: boolean;
}) {
  const [raw, set] = useState(false);
  return (
    <>
      {raw ? (
        <pre className="noteRaw">{text}</pre>
      ) : (
        <NoteBody text={headline ? text.slice(text.indexOf("\n") + 1) : text} />
      )}
      {/[*`]|^(## |- |\|)/m.test(text) && (
        <button type="button" className="noteSource" onClick={() => set(!raw)}>
          {raw ? "Show formatted note" : "Show original text"}
        </button>
      )}
    </>
  );
}
const tools = [
  ["Bold", Bold, "**"],
  ["Italic", Italic, "*"],
  ["Inline code", Code, "`"],
  ["Heading", Heading2, "## "],
  ["Bullet list", List, "- "],
  ["Insert table", Table2, "|"],
] as const;
export function NoteFormat({ busy }: { busy: boolean }) {
  const editor = useRef<HTMLTextAreaElement>(null);
  const [text, set] = useState("");
  const [preview, show] = useState(false);
  const [error, report] = useState("");
  const toggled = useRef(false);
  useLayoutEffect(() => {
    if (!toggled.current) return;
    toggled.current = false;
    const field = editor.current;
    if (!preview) field?.focus({ preventScroll: true });
    const panel = field?.parentElement;
    if (!panel) return;
    const rect = panel.getBoundingClientRect();
    const bottom = field.form?.getBoundingClientRect().bottom ?? rect.bottom;
    if (preview && bottom - rect.top <= innerHeight - 168) {
      const delta = Math.min(
        rect.top - 88,
        Math.max(0, bottom - innerHeight + 80),
      );
      if (delta) window.scrollBy({ top: delta, behavior: "instant" });
    } else if (rect.top < 88 || rect.bottom > innerHeight - 72)
      panel.scrollIntoView({
        block: rect.height > innerHeight - 160 ? "start" : "center",
        behavior: "instant",
      });
  }, [preview]);
  function apply(marker: string) {
    const field = editor.current;
    if (!field || busy) return;
    const { value, selectionStart: a, selectionEnd: b } = field;
    let start = a,
      end = b;
    let insert = "",
      left = 0,
      right = 0;
    if (marker === "|") {
      start = end = b;
      const prefix = b && value[b - 1] !== "\n" ? "\n" : "";
      insert =
        prefix + "| Column 1 | Column 2 |\n| --- | --- |\n| Value | Value |\n";
      left = prefix.length + 2;
      right = left + 8;
    } else if (marker.endsWith(" ")) {
      start = value.slice(0, a).lastIndexOf("\n") + 1;
      const stop = value.indexOf("\n", Math.max(a, b - 1));
      end = stop < 0 ? value.length : stop;
      const lines = value.slice(start, end).split("\n");
      const remove = lines.every((line) => line.startsWith(marker));
      insert = lines
        .map((line) => (remove ? line.slice(marker.length) : marker + line))
        .join("\n");
      left =
        a === b
          ? Math.max(0, a - start + (remove ? -marker.length : marker.length))
          : 0;
      right = a === b ? left : insert.length;
    } else {
      const selected = value.slice(a, b);
      if (selected.includes("\n")) {
        report("Select text on one line for this style.");
        return;
      }
      const remove =
        a >= marker.length &&
        value.slice(a - marker.length, a) === marker &&
        value.slice(b, b + marker.length) === marker;
      if (remove) {
        start -= marker.length;
        end += marker.length;
      }
      left = remove ? 0 : marker.length;
      right = left + selected.length;
      insert = remove ? selected : marker + selected + marker;
    }
    const next = value.slice(0, start) + insert + value.slice(end);
    if (next.length > 800) {
      report(
        "This format would exceed 800 characters. Your note is unchanged.",
      );
      return;
    }
    report("");
    set(next);
    field.value = next;
    field.focus();
    field.setSelectionRange(start + left, start + right);
  }
  return (
    <div className="noteFormat">
      <div role="group" aria-label="Note formatting">
        {tools.map(([label, Icon, marker]) => (
          <button
            type="button"
            key={label}
            title={label}
            aria-label={label}
            disabled={busy || preview}
            onClick={() => apply(marker)}
          >
            <Icon size={16} />
          </button>
        ))}
        <button
          type="button"
          disabled={busy || text.trim().length < 2}
          aria-pressed={preview}
          onClick={() => {
            toggled.current = true;
            show(!preview);
          }}
        >
          {preview ? "Write" : "Preview"}
        </button>
      </div>
      <textarea
        name="note"
        ref={editor}
        value={text}
        readOnly={busy}
        hidden={preview}
        maxLength={800}
        minLength={2}
        required
        aria-label="Scoped note"
        onChange={(e) => {
          set(e.target.value);
          report("");
        }}
        onKeyDown={(e) => {
          if (
            e.nativeEvent.isComposing ||
            (!e.ctrlKey && !e.metaKey) ||
            e.altKey
          )
            return;
          const key = e.key.toLowerCase();
          if (key === "b" || key === "i") {
            e.preventDefault();
            apply(key === "b" ? "**" : "*");
          }
        }}
        onPaste={(e) => {
          const f = e.currentTarget;
          if (
            text.length -
              f.selectionEnd +
              f.selectionStart +
              e.clipboardData.getData("text/plain").length >
            800
          ) {
            e.preventDefault();
            report("Paste exceeds 800 characters. Your note is unchanged.");
          }
        }}
        onInvalid={() => show(false)}
      />
      {preview && <NoteBody text={text || "Write a note first."} />}
      <small>{text.length} / 800 · Markdown included when saved</small>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
