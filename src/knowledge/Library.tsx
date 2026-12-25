import {usePanelWidths} from "../app/PanelWidths";
import { CodeCalls } from "../execution/CodeCalls";
import {
  Plus,
  Search,
  Folder,
  FileText,
  ChevronRight,
  Calendar,
  Lock,
  Network,
  List,
  MessagesSquare,
  Briefcase,
  Link2,
} from "lucide-react";
import { KnowledgeTabs, RelationshipMap } from "./KnowledgeViews";
import { TaskLink } from "../projects/TaskLinks";
import { PortableNotes } from "./PortableNotes";
import { excerpts } from "../../sdk/extensions/markdown";
import { useEffect, useState, useRef } from "react";
import type { Entry, Vault } from "../../server/workspace/vault";
import type { Office } from "../contracts";
import { api } from "../api";
type SharedEntry = Entry & {
  linkedWork: number;
  linkedReplies: number;
  earlierReplies: number;
  affectedProjects: { id: string; goal: string }[];
};
function Impact({ note }: { note?: SharedEntry }) {
  if (
    !note ||
    !(
      (note.linkedWork ?? 0) +
      note.linkedReplies +
      note.earlierReplies +
      (note.affectedProjects?.length ?? 0)
    )
  )
    return null;
  return (
    <small>
      {!!note.affectedProjects?.length && (
        <>
          <b>Projects using this version · {note.affectedProjects.length}</b>
          <br />
          Changing this note stops dependent work and prevents new acceptance.
          Previous results remain visible.
          <br />
        </>
      )}
      {!!note.linkedWork && (
        <>
          <b>Linked objective and workflow steps · {note.linkedWork}</b>
          <br />
          Changing this version stops reuse of dependent lessons. Check
          historical work in Runner.
          <br />
        </>
      )}
      Direct replies using this version · {note.linkedReplies}
      {note.earlierReplies > 0 &&
        " · Earlier versions · " + note.earlierReplies}
      . Revising or forgetting flags affected replies and leaves chat history
      intact.
    </small>
  );
}
const shelves = [
  ["all", "All files"],
  ["revised", "Revised"],
  ["expiring", "Expiring"],
] as const;
type Shelf = (typeof shelves)[number][0];
type Page = Omit<ReturnType<Vault["browse"]>, "rows"> & { rows: SharedEntry[]; graphMode: "sample" | "off" | "local" };
export function Library({
  office,
  tick,
  open,
}: {
  office: Office;
  tick: number;
  open: boolean;
}) {
  const panels=usePanelWidths("files");
  const [resetImport, clearImport] = useState(0);
  const editor = useRef<HTMLDetailsElement>(null);
  const [history, setHistory] = useState<{
    current: string;
    items: ReturnType<Vault["history"]>;
  }>();

  const [source, setSource] = useState("");
  const [text, setText] = useState("");
  const [parts, split] = useState<string[]>([]),
    [filename, setFilename] = useState("");
  const [days, retain] = useState(0);
  const [term, search] = useState("");
  const [query, setQuery] = useState({ shelf: "all" as Shelf, q: "", page: 0 });
  const [result, show] = useState<Page>();
  const [selected, pick] = useState("");
  const [graph, toggle] = useState(true);
  const [saving, lock] = useState(false);
  const [loading, load] = useState(false);
  const [refresh, bump] = useState(0);
  const [prior, revise] = useState<SharedEntry>();
  const [issue, msg] = useState("");
  const [failure, fail] = useState(false);
  const reader = useRef<HTMLDivElement>(null);
  const fileSeq = useRef(0);
  const historySeq = useRef(0);
  const url = "/api/" + office + "/notes";
  const rows = result?.rows ?? [];
  const n = rows.find((row) => row.id === selected) ?? rows[0];
  const date = (value: string | number) =>
    new Date(value).toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
  function closeHistory() {
    historySeq.current++;
    setHistory(undefined);
  }
  function resetEditor() {
    fileSeq.current++;
    revise(undefined);
    setText("");
    setSource("");
    retain(0);
    split([]);
    setFilename("");
    if (editor.current) editor.current.open = false;
  }
  function refreshAll() {
    closeHistory();
    search("");
    pick("");
    setQuery({ shelf: "all", q: "", page: 0 });
    bump((x) => x + 1);
  }
  function focusReader() {
    const el = reader.current;
    el?.focus({ preventScroll: true });
    el?.scrollIntoView({ block: "nearest" });
  }
  async function post(body: object, signal?: AbortSignal) {
    const r = await api(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
    if (!r.ok) throw Error(await r.text());
    return r.json();
  }
  useEffect(() => {
    closeHistory();
    show(undefined);
    fail(false);
    if (!open) return;
    const controller = new AbortController();
    load(true);
    post({ kind: "browse", ...query }, controller.signal)
      .then((data: Page) => {
        if (controller.signal.aborted) return;
        // A slow response or clock skew must not redisplay expired content.
        const now = Date.now();
        show({
          ...data,
          rows: data.rows.filter((row) => !row.expires || row.expires > now),
        });
        load(false);
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          fail(true);
          load(false);
        }
      });
    return () => controller.abort();
  }, [office, open, tick, query, refresh]);
  useEffect(() => {
    const deadlines = [
      ...rows.map((r) => r.expires),
      ...(history?.items.map((v) => v.purge) ?? []),
      prior?.expires,
    ].filter((x): x is number => !!x);
    if (!deadlines.length) return;
    const next = Math.min(...deadlines);
    const expire = () => {
      if (Date.now() < next) return;
      if (prior?.expires && prior.expires <= Date.now()) {
        resetEditor();
        msg("This reference expired. Its draft was cleared.");
      }
      closeHistory();
      show(undefined);
      bump((x) => x + 1);
    };
    const delay = next - Date.now();
    const timer = window.setTimeout(
      () => {
        if (delay > 2147483647) bump((x) => x + 1);
        else expire();
      },
      Math.min(2147483647, Math.max(1, delay + 1)),
    );
    document.addEventListener("visibilitychange", expire);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", expire);
    };
  }, [result, history, prior, refresh]);
  async function versions(note: SharedEntry) {
    if (history?.current === note.id) {
      closeHistory();
      return;
    }
    msg("");
    const seq = ++historySeq.current;
    try {
      const items = await post({ kind: "history", current: note.id });
      if (seq === historySeq.current)
        setHistory({
          current: note.id,
          items: (items as ReturnType<Vault["history"]>).filter(
            (item) => item.purge > Date.now(),
          ),
        });
    } catch {
      if (seq === historySeq.current)
        msg("Could not load earlier versions. Try again.");
    }
  }
  async function change(body: {
    kind: "save" | "restore" | "forget";
    [key: string]: unknown;
  }) {
    if (saving) return;
    fileSeq.current++;
    lock(true);
    msg("");
    closeHistory();
    try {
      await post(body);
      if (body.kind === "save") resetEditor();
      if (body.kind === "forget") clearImport((x) => x + 1);
      refreshAll();
      focusReader();
    } catch (e) {
      msg(
        e instanceof Error
          ? e.message
          : "Could not confirm the change. Check the latest reference.",
      );
      bump((x) => x + 1);
    } finally {
      lock(false);
    }
  }
  const replies = !!n && n.linkedReplies + n.earlierReplies > 0;
  const total = result?.counts[query.shelf] ?? 0;
  const busy = saving || loading;
  const startEdit = (entry?: SharedEntry) => {
    if (saving) return;
    if (entry && entry.id !== prior?.id) {
      if (
        (text || source) &&
        !confirm("Discard the current file draft and revise this reference?")
      )
        return;
      fileSeq.current++;
      split([]);
      setFilename("");
      setSource(entry.source);
      setText(entry.text);
      retain(0);
      revise(entry);
    }
    if (editor.current) {
      editor.current.open = true;
      editor.current.scrollIntoView({ block: "nearest" });
      editor.current
        .querySelector<HTMLElement>(entry ? "textarea" : "input[maxlength]")
        ?.focus();
    }
  };
  return (
    <div
      className="workspace knowledge sharedFiles"
      hidden={!open}
      id="company-library"
      tabIndex={-1}
    >
      <div style={panels.style} className="knowledgeGrid">
        <div role="navigation" aria-label="Shared files" className="shelves">
          <div className="kTop">
            <h2>Knowledge Explorer</h2>
            <button
              type="button"
              aria-label="New reference"
              disabled={!!prior || saving}
              onClick={() => startEdit()}
            >
              <Plus />
            </button>
          </div>
          <KnowledgeTabs files />
          {open && result?.graphMode === "sample" && <CodeCalls post={post} />}
          <form
            className="kSearch"
            onSubmit={(e) => {
              e.preventDefault();
              pick("");
              setQuery({ ...query, q: term.trim(), page: 0 });
            }}
          >
            <input
              type="search"
              aria-label="Find references"
              placeholder="Search shared files"
              maxLength={150}
              value={term}
              onChange={(e) => search(e.target.value)}
            />
            <button aria-label="Search files" disabled={saving}>
              <Search size={17} />
            </button>
          </form>
          {query.q && (
            <button onClick={refreshAll} disabled={saving}>
              Clear search · {query.q}
            </button>
          )}
          <div className="kShelves">
            {shelves.map(([key, label]) => (
              <button
                key={key}
                aria-pressed={query.shelf === key}
                disabled={saving}
                onClick={() => {
                  pick("");
                  setQuery({ ...query, page: 0, shelf: key });
                }}
              >
                <Folder size={17} />
                {label}
                <span>{result?.counts[key]}</span>
              </button>
            ))}
          </div>
          <div className="kResults">
            {rows.map((row) => (
              <button
                key={row.id}
                aria-pressed={n?.id === row.id}
                disabled={saving}
                onClick={() => {
                  closeHistory();
                  pick(row.id);
                  focusReader();
                }}
              >
                <FileText size={17} />
                <span>
                  {row.source}
                  <small>{date(row.at)}</small>
                </span>
              </button>
            ))}
          </div>
          {result && total > result.size && (
            <div className="kPages">
              <button
                disabled={!result.page || saving}
                onClick={() => setQuery({ ...query, page: result.page - 1 })}
              >
                Previous
              </button>
              {result.page + 1} / {Math.ceil(total / result.size)}
              <button
                disabled={(result.page + 1) * result.size >= total || saving}
                onClick={() => setQuery({ ...query, page: result.page + 1 })}
              >
                Next
              </button>
            </div>
          )}
        </div>
        {panels.first}
        <div className="kReader" ref={reader} tabIndex={-1}>
          <div className="kTrail">
            <Folder size={16} /> Files <ChevronRight size={14} /> Company
            library
          </div>
          {loading && <p role="status">Opening shared references…</p>}
          {failure && (
            <p role="alert">
              Shared files couldn’t load.{" "}
              <button onClick={() => bump((x) => x + 1)}>Retry files</button>
            </p>
          )}
          {issue && <p role="alert">{issue}</p>}
          {!n && result && (
            <>
              <h2>{query.q ? "No matching files" : "No references here"}</h2>
              <p>
                {query.q
                  ? "Try a different phrase or shelf."
                  : "Save a reviewed excerpt to make it available for company work."}
              </p>
            </>
          )}
          {n && (
            <div key={n.id}>
              <h2>{n.source}</h2>
              <span className="kBadge">Shared with this company</span>
              <p className="kBody">{n.text}</p>
              {open && result?.graphMode === "local" && /\.py$/i.test(n.source) && <CodeCalls key={n.id} id={n.id} post={post} />}
              <dl>
                <dt>
                  <Calendar />
                  Saved
                </dt>
                <dd>{new Date(n.at).toLocaleString()}</dd>
                <dt>
                  <Lock />
                  Retention
                </dt>
                <dd>
                  {n.expires ? "Expires " + date(n.expires) : "Until removed"}
                </dd>
                <dt>
                  <FileText />
                  Version
                </dt>
                <dd>{n.id.slice(0, 10)}</dd>
              </dl>
              {!replies && !n.linkedWork && !n.affectedProjects.length && (
                <small>
                  No recorded uses in projects, workflows or replies.
                </small>
              )}
              <Impact note={n} />
              <div className="kActions">
                <button
                  className="btn"
                  disabled={busy}
                  onClick={() => startEdit(n)}
                >
                  Revise
                </button>
                {n.previous && (
                  <button disabled={busy} onClick={() => void versions(n)}>
                    {history?.current === n.id
                      ? "Hide versions"
                      : "Previous versions"}
                  </button>
                )}
                <button
                  disabled={busy || !!prior}
                  onClick={() => {
                    if (
                      confirm(
                        "Permanently remove this note and all its versions from this library? Copies already exported are unaffected.",
                      )
                    )
                      void change({ kind: "forget", id: n.id });
                  }}
                >
                  Forget note
                </button>
              </div>
              {history?.current === n.id && (
                <section aria-label="Previous versions">
                  {!history.items.length && (
                    <p>No versions remain within the retention period.</p>
                  )}
                  {history.items.map((v) => (
                    <article key={v.id}>
                      <small>
                        {new Date(v.at).toLocaleString()} · Available until{" "}
                        {new Date(v.purge).toLocaleDateString()}
                      </small>
                      <p
                        style={{
                          whiteSpace: "pre-wrap",
                          overflowWrap: "anywhere",
                        }}
                      >
                        {v.text}
                      </p>
                      <button
                        className="btn"
                        disabled={busy || !!prior}
                        onClick={() => {
                          if (
                            confirm(
                              "Make this the current version? The existing expiry will not be extended.",
                            )
                          )
                            void change({
                              kind: "restore",
                              current: n.id,
                              revision: v.id,
                            });
                        }}
                      >
                        Restore version
                      </button>
                    </article>
                  ))}
                </section>
              )}
            </div>
          )}
          <details ref={editor}>
            <summary>
              {prior
                ? "Revising " + prior.source
                : "Add a note or review Markdown"}
            </summary>
            <fieldset disabled={saving}>
              <p>
                Choose an Obsidian note or exported Markdown file. Review a
                short excerpt before saving. Remove personal or sensitive
                content first. Matching notes can be sent to Codex after
                preview. Previous versions stay out of recall and exports. They
                can be restored for up to 30 days or until the note expires,
                whichever comes first.
              </p>
              <label className="skillfile">
                Preview Markdown
                <input
                  type="file"
                  disabled={!!prior}
                  accept=".md,.txt"
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    const seq = ++fileSeq.current;
                    if (f.size > 1000000) {
                      msg("Choose a smaller file");
                      return;
                    }
                    let content: string;
                    try {
                      content = await f.text();
                    } catch {
                      if (seq === fileSeq.current)
                        msg("Could not read this Markdown file.");
                      return;
                    }
                    if (seq !== fileSeq.current) return;
                    if (/^companyos:/im.test(content)) {
                      msg(
                        "Open Take your notes to Obsidian and choose the edited Markdown file.",
                      );
                      return;
                    }
                    const pieces = excerpts(content);
                    split(pieces);
                    setFilename(f.name.slice(0, 80));
                    setSource(
                      f.name.slice(0, 80) + (pieces.length > 1 ? " · 1" : ""),
                    );
                    setText(pieces[0] ?? "");
                    msg("");
                  }}
                />
              </label>
              <label className="skillfile">
                {!prior && parts.length > 1 && (
                  <select
                    aria-label="Choose an excerpt"
                    onChange={(e) => {
                      const i = Number(e.target.value);
                      setText(parts[i]);
                      setSource(filename + " · " + (i + 1));
                    }}
                  >
                    {parts.map((p, i) => (
                      <option key={i} value={i}>
                        Excerpt {i + 1} of {parts.length} ·{" "}
                        {p.trim().slice(0, 36)}
                      </option>
                    ))}
                  </select>
                )}
                Evidence source
                <input
                  maxLength={100}
                  disabled={!!prior}
                  value={source}
                  onChange={(e) => setSource(e.target.value)}
                />
              </label>
              <textarea
                aria-label="Note excerpt"
                maxLength={1250}
                rows={5}
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
              <label>
                Keep reference
                <select
                  value={days}
                  onChange={(e) => retain(Number(e.target.value))}
                >
                  <option value="0">
                    {prior ? "Keep current expiry" : "Until removed"}
                  </option>
                  {[7, 30, 90, 365].map((n) => (
                    <option key={n} value={n}>
                      {n} days
                    </option>
                  ))}
                </select>
              </label>
              {prior && <Impact note={prior} />}
              {prior && (
                <button className="btn" onClick={resetEditor}>
                  Cancel revision
                </button>
              )}
              <button
                disabled={busy || !text.trim() || !source.trim()}
                className="btn"
                onClick={() =>
                  void change({
                    kind: "save",
                    previous: prior?.id,
                    days: days || undefined,
                    draft: { source, text },
                  })
                }
              >
                Save reviewed note
              </button>
            </fieldset>
          </details>
        </div>
        {panels.second}
        <div className="kRelations">
          <div className="kTop">
            <h2>Relationships</h2>
            {n && (
              <div>
                <button aria-pressed={graph} onClick={() => toggle(true)}>
                  <Network size={16} /> Graph
                </button>
                <button aria-pressed={!graph} onClick={() => toggle(false)}>
                  <List size={16} /> List
                </button>
              </div>
            )}
          </div>
          {!n ? (
            <div className="kEmpty">
              <FileText />
              <p>Select a shared file to see where it was used.</p>
            </div>
          ) : (
            <RelationshipMap graph={graph} label="File relationships" key={n.id}>
              <div className="kNode">
                {replies ? (
                  <>
                    <MessagesSquare />
                    <div>
                      <small>Direct replies</small>
                      {n.linkedReplies} current · {n.earlierReplies} earlier
                    </div>
                  </>
                ) : (
                  <>
                    <Folder />
                    <div>
                      <small>Location</small>Company library
                    </div>
                  </>
                )}
              </div>
              <div className="kNode kCentral">
                <FileText />
                <b>File · {n.source}</b>
              </div>
              <div className="kNode">
                {n.linkedWork ? (
                  <>
                    <Briefcase />
                    <div>
                      <small>Workflow steps</small>
                      {n.linkedWork} linked
                    </div>
                  </>
                ) : (
                  <>
                    <Calendar />
                    <div>
                      <small>{n.expires ? "Expires" : "Saved"}</small>
                      {date(n.expires ?? n.at)}
                    </div>
                  </>
                )}
              </div>
              {n.affectedProjects.map((p) => (
                <div className="kNode" key={p.id}>
                  <Link2 />
                  <div>
                    <small>Used in</small>
                    <TaskLink office={office} project={p.id}>
                      {p.goal.slice(0, 90)}
                    </TaskLink>
                  </div>
                </div>
              ))}
              </RelationshipMap>
          )}
        </div>
      </div>
      <PortableNotes
        key={office + ":" + resetImport}
        office={office}
        refresh={refreshAll}
      />
    </div>
  );
}
