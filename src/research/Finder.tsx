import { useState, useRef, useEffect, useLayoutEffect, useMemo } from "react";
import {
  Bell,
  Search,
  X,
  UserRound,
  FolderOpen,
  MessageCircleQuestion,
  ListChecks,
  CornerDownLeft,
} from "lucide-react";
import type { Hit } from "../../server/research/finder";
import type { Office } from "../contracts";
import { api } from "../api";
import { visitWork } from "../projects/workLinks";
import { visitProfile } from "../app/routes";
import "./finder.css";

const icons = {
  Questions: MessageCircleQuestion,
  People: UserRound,
  Projects: FolderOpen,
  Tasks: ListChecks,
};
const kinds = ["All", "Questions", "People", "Projects", "Tasks"] as const;
const label = {
  Questions: "Question",
  People: "Person",
  Projects: "Project",
  Tasks: "Task",
};
const norm = (s: string) =>
  s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();

export function Finder({
  office,
  company,
}: {
  office: Office;
  company: string;
}) {
  const [open, setOpen] = useState(false);
  const [questions, showQuestions] = useState(false);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        e.isComposing ||
        e.altKey ||
        e.shiftKey ||
        !(e.ctrlKey || e.metaKey) ||
        e.key.toLowerCase() !== "k"
      )
        return;
      const palette = document.querySelector<HTMLInputElement>(
        "dialog.finder[open] input",
      );
      if (palette) {
        e.preventDefault();
        palette.focus();
        return;
      }
      if (document.querySelector("dialog[open]")) return;
      e.preventDefault();
      showQuestions(false);
      setOpen(true);
    };
    const close = () => setOpen(false);
    window.addEventListener("keydown", key);
    window.addEventListener("popstate", close);
    return () => {
      window.removeEventListener("keydown", key);
      window.removeEventListener("popstate", close);
    };
  }, []);
  return (
    <>
      <button
        className="findTrigger"
        aria-label="Search company"
        title="Search company (⌘ K or Ctrl K)"
        aria-keyshortcuts="Meta+K Control+K"

        aria-haspopup="dialog"
        onClick={() => {
          showQuestions(false);
          setOpen(true);
        }}
      >
        <Search size={17} /> <span>Search</span>
        <kbd
          aria-hidden="true"
          data-keys={navigator.platform.includes("Mac") ? "⌘ K" : "Ctrl K"}
        />
      </button>
      <button
        className="questionBell"
        aria-label="Questions for you"
        aria-haspopup="dialog"
        title="Questions for you"
        onClick={() => {
          showQuestions(true);
          setOpen(true);
        }}
      >
        <Bell size={19} />
      </button>
      {open && (
        <Palette
          questions={questions}
          office={office}
          company={company}
          dismiss={() => setOpen(false)}
        />
      )}
    </>
  );
}
function Palette({
  questions,
  office,
  company,
  dismiss,
}: {
  office: Office;
  company: string;
  questions: boolean;
  dismiss: () => void;
}) {
  const box = useRef<HTMLDialogElement>(null),
    input = useRef<HTMLInputElement>(null);
  const [query, type] = useState(""),
    [filter, choose] = useState<(typeof kinds)[number]>(
      questions ? "Questions" : "All",
    );
  const [items, set] = useState<Hit[]>(),
    [failed, fail] = useState(false),
    [retry, attempt] = useState(0),
    [cursor, move] = useState(0);
  useLayoutEffect(() => {
    const dialog = box.current!;
    dialog.showModal();
    input.current?.focus();
    return () => dialog.close();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    const timeout = setTimeout(() => {
      controller.abort();
      fail(true);
    }, 10000);
    api("/api/" + office + "/finder", { signal })
      .then(async (r) => {
        if (!r.ok) throw Error();
        const data = await r.json();
        if (data.office !== office || !Array.isArray(data.items)) throw Error();
        if (!signal.aborted) set(data.items);
      })
      .catch(() => {
        if (!signal.aborted) fail(true);
      })
      .finally(() => clearTimeout(timeout));
    return () => {
      controller.abort();
      clearTimeout(timeout);
    };
  }, [office, retry]);
  const q = norm(query.trim()),
    words = q.split(/\s+/);
  const indexed = useMemo(
    () =>
      (items ?? []).map((h) => ({
        h,
        title: norm(h.title),
        terms: norm(h.title + " " + h.detail),
      })),
    [items],
  );
  const matches = useMemo(
    () => indexed.filter(({ terms }) => words.every((w) => terms.includes(w))),
    [indexed, q],
  );
  const result = useMemo(() => {
    const rows = matches.filter(
      ({ h }) => filter === "All" || filter === h.kind,
    );
    const score = (t: string) =>
      t === q ? 0 : t.startsWith(q) ? 1 : t.includes(q) ? 2 : 3;
    if (q) rows.sort((a, b) => score(a.title) - score(b.title));
    return rows.map((r) => r.h);
  }, [matches, filter, q]);
  const current = result[cursor];
  useEffect(() => {
    box.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [cursor, filter, query, items]);
  function jump(h: Hit) {
    box.current?.close();
    dismiss();
    if (h.kind === "People") {
      visitProfile(office, h.id);
    } else
      visitWork(
        office,
        h.project ?? h.id,
        h.kind === "Tasks" ? h.id : undefined,
        false,
        h.kind === "Questions" ? h.id : undefined,
      );
  }
  return (
    <dialog
      ref={box}
      className="finder"
      aria-labelledby="finderHeading"
      onCancel={dismiss}
      onClick={(e) => {
        if (e.target === box.current) dismiss();
      }}
    >
      <section>
        <div className="findHead">
          <strong id="finderHeading">Search · {company}</strong>
          <button onClick={dismiss} aria-label="Close search">
            <X size={19} />
          </button>
        </div>
        <div className="findInput">
          <Search size={22} />
          <input
            autoComplete="off"
            spellCheck={false}
            ref={input}
            role="combobox"
            aria-label="Find in this company"
            aria-expanded={true}
            aria-autocomplete="list"
            aria-controls="findList"
            aria-activedescendant={current ? "hit-" + cursor : undefined}
            placeholder="Find a person, project, task or question"
            value={query}
            maxLength={180}
            onChange={(e) => {
              type(e.target.value);
              move(0);
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || !result.length) return;
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                move(
                  (cursor + (e.key === "ArrowDown" ? 1 : -1) + result.length) %
                    result.length,
                );
              }
              if (e.key === "Enter" && current) {
                e.preventDefault();
                jump(current);
              }
            }}
          />
        </div>
        <div className="findKinds" role="group" aria-label="Filter results">
          {kinds.map((k) => (
            <button
              key={k}
              aria-pressed={filter === k}
              onClick={(e) => {
                choose(k);
                move(0);
                if (!e.detail || !matchMedia("(pointer: coarse)").matches)
                  input.current?.focus();
              }}
            >
              {k}
            </button>
          ))}
        </div>
        <div className="findStatus" role="status">
          {failed
            ? "Couldn’t load this company."
            : !items
              ? "Loading…"
              : result.length
                ? result.length + (result.length === 1 ? " match" : " matches")
                : questions && filter === "Questions" && !q
                  ? "No open questions for you."
                  : filter !== "All" && matches.length
                    ? "No matches here. Try All."
                    : q
                      ? "No matches. Try a name or fewer words."
                      : "Nothing to search yet."}
          {failed && (
            <button
              onClick={() => {
                fail(false);
                attempt(retry + 1);
                input.current?.focus();
              }}
            >
              Retry
            </button>
          )}
        </div>
        <div id="findList" role="listbox" aria-label="Search results">
          {result.map((h, i) => {
            const Icon = icons[h.kind];
            return (
              <div
                role="option"
                key={h.kind + h.id}
                id={"hit-" + i}
                aria-selected={i === cursor}
                onClick={() => jump(h)}
              >
                <span className="findIcon" data-kind={h.kind}>
                  <Icon size={18} />
                </span>
                <div>
                  <strong>{h.title}</strong>
                  <small>{h.detail}</small>
                </div>
                <span className="findLabel">{label[h.kind]}</span>
              </div>
            );
          })}
        </div>
        <div className="findFoot">
          <span>↑ ↓ Move</span>
          <span>
            <CornerDownLeft size={13} /> Open
          </span>
          <span>Esc Close</span>
          <b>Local search</b>
        </div>
      </section>
    </dialog>
  );
}
