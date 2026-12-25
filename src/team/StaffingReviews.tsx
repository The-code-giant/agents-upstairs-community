import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api";
import type { Office } from "../contracts";

type Item = {
  id: string;
  revision: string;
  objective: string;
  completed: number;
  remaining: string[];
  reason: string;
  canResume: boolean;
};
type Person = { id: string; name: string };
type Page = {
  items: Item[];
  people: Person[];
  cursor: number;
  next: number | null;
  loaded: boolean;
};
type Draft = { employee: string; confirm: "" | "resume" | "stop" };
type Notice = { tone: "info" | "error"; text: string } | null;
type Runtime = {
  mounted: boolean;
  busy: boolean;
  seq: number;
  ctrl: AbortController | null;
  office: Office;
};

const TIMEOUT_MS = 15_000;
const EMPTY: Page = {
  items: [],
  people: [],
  cursor: 0,
  next: null,
  loaded: false,
};
const autoOpen = () =>
  typeof window !== "undefined" &&
  new URLSearchParams(window.location.search).get("review") === "staffing";
const live = (r: Runtime, seq: number) => r.mounted && seq === r.seq;
const abortRt = (r: Runtime) => {
  r.seq += 1;
  r.ctrl?.abort();
  r.ctrl = null;
  r.busy = false;
};
const httpMsg = (s: number, act: string) =>
  s === 401 || s === 403
    ? "Owner access required."
    : s === 409
      ? "Conflict: item changed elsewhere. Click Refresh."
      : `${act} failed (${s}).`;
const readErr = async (res: Response, fb: string) => {
  try {
    const b = (await res.json()) as { error?: unknown; message?: unknown };
    return (
      (typeof b?.error === "string" && b.error) ||
      (typeof b?.message === "string" && b.message) ||
      fb
    );
  } catch {
    return fb;
  }
};

export function StaffingReviews({ office }: { office: Office }) {
  const [open, setOpen] = useState(autoOpen);
  const [page, setPage] = useState<Page>(EMPTY);
  const [busy, setBusy] = useState<"" | "load" | "save">("");
  const [notice, setNotice] = useState<Notice>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const rt = useRef<Runtime>({
    mounted: true,
    busy: false,
    seq: 0,
    ctrl: null,
    office,
  });
  const setDraft = (id: string, d: Draft) =>
    setDrafts((p) => ({ ...p, [id]: d }));

  const request = useCallback(
    async (seq: number, url: string, init?: RequestInit) => {
      const ctrl = new AbortController();
      rt.current.ctrl = ctrl;
      let timedOut = false;
      const timer = globalThis.setTimeout(() => {
        timedOut = true;
        ctrl.abort();
      }, TIMEOUT_MS);
      try {
        const res = await api(url, { ...init, signal: ctrl.signal });
        return { res, stale: !live(rt.current, seq), timedOut: false };
      } catch (err) {
        if (!live(rt.current, seq))
          return { res: null, stale: true, timedOut: false };
        if (timedOut) return { res: null, stale: false, timedOut: true };
        throw err;
      } finally {
        globalThis.clearTimeout(timer);
        if (rt.current.ctrl === ctrl) rt.current.ctrl = null;
      }
    },
    [],
  );

  const load = useCallback(
    async (after: number, saved: Notice = null) => {
      if (rt.current.busy) return;
      rt.current.busy = true;
      const seq = ++rt.current.seq;
      setPage((prev) => ({ ...prev, items: [], loaded: false }));
      setBusy("load");
      setDrafts({});
      setNotice(saved);
      const pre = saved ? `${saved.text} Refresh failed: ` : "";
      try {
        const out = await request(
          seq,
          `/api/${encodeURIComponent(office)}/staffing?after=${after}`,
        );
        if (out.stale) return;
        if (out.timedOut || !out.res)
          return setNotice({
            tone: "error",
            text: `${pre}Request timed out. Click Refresh to try again.`,
          });
        if (out.res.status !== 200) {
          const msg = await readErr(out.res, httpMsg(out.res.status, "Load"));
          if (live(rt.current, seq))
            setNotice({ tone: "error", text: `${pre}${msg}` });
          return;
        }
        const d = (await out.res.json()) as {
          items?: Item[];
          next?: number | null;
          people?: Person[];
        };
        if (!live(rt.current, seq)) return;
        setPage({
          items: Array.isArray(d.items) ? d.items : [],
          people: Array.isArray(d.people) ? d.people : [],
          next: typeof d.next === "number" ? d.next : null,
          cursor: after,
          loaded: true,
        });
        setDrafts({});
        setNotice(saved);
      } catch {
        if (live(rt.current, seq))
          setNotice({
            tone: "error",
            text: `${pre}Network error. Click Refresh to try again.`,
          });
      } finally {
        if (seq === rt.current.seq) {
          rt.current.busy = false;
          if (rt.current.mounted) setBusy("");
        }
      }
    },
    [office, request],
  );

  useEffect(() => {
    rt.current.mounted = true;
    return () => {
      rt.current.mounted = false;
      abortRt(rt.current);
    };
  }, []);
  useEffect(() => {
    if (rt.current.office !== office) {
      rt.current.office = office;
      abortRt(rt.current);
      setPage(EMPTY);
      setDrafts({});
      setNotice(null);
      setBusy("");
    }
    if (open) void load(0);
  }, [office, open, load]);

  const submit = async (
    item: Item,
    choice: "stop" | "resume",
    employee: string,
  ) => {
    if (
      rt.current.busy ||
      (choice === "resume" && (!item.canResume || !employee))
    )
      return;
    rt.current.busy = true;
    const seq = ++rt.current.seq;
    setBusy("save");
    setNotice(null);
    const body =
      choice === "resume"
        ? {
            id: item.id,
            revision: item.revision,
            choice: "resume" as const,
            employee,
          }
        : { id: item.id, revision: item.revision, choice: "stop" as const };
    try {
      const out = await request(
        seq,
        `/api/${encodeURIComponent(office)}/staffing`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        },
      );
      if (out.stale) return;
      if (out.timedOut || !out.res)
        return setNotice({
          tone: "error",
          text: "Save timed out. Click Refresh before retrying.",
        });
      if (out.res.status === 200) {
        const who =
          page.people.find((p) => p.id === employee)?.name ?? employee;
        const text =
          choice === "resume"
            ? `Queued remaining steps for "${item.objective}" with ${who}.`
            : `Stopped "${item.objective}" keeping prior results.`;
        rt.current.busy = false;
        await load(
          page.items.length <= 1 && page.cursor > 0 ? 0 : page.cursor,
          { tone: "info", text },
        );
        return;
      }
      setDraft(item.id, { employee, confirm: "" });
      const raw = await readErr(out.res, httpMsg(out.res.status, "Save"));
      const text =
        out.res.status === 409 && !/refresh/i.test(raw)
          ? `${raw} Click Refresh.`
          : raw;
      if (live(rt.current, seq)) setNotice({ tone: "error", text });
    } catch {
      if (live(rt.current, seq))
        setNotice({
          tone: "error",
          text: "Network error saving decision. Click Refresh before retrying.",
        });
    } finally {
      if (seq === rt.current.seq) {
        rt.current.busy = false;
        if (rt.current.mounted) setBusy("");
      }
    }
  };

  return (
    <section
      className="flowQueue staffingQueue"
      aria-label="Staffing recovery queue"
      aria-busy={busy !== ""}
    >
      <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary>
          Assignments needing help
          {page.loaded
            ? ` (${page.items.length}${page.next !== null ? "+" : ""})`
            : ""}
        </summary>
        <div>
          <button
            type="button"
            disabled={busy !== ""}
            onClick={() => void load(page.cursor)}
          >
            Refresh
          </button>
          <button
            type="button"
            disabled={busy !== "" || page.cursor === 0}
            onClick={() => void load(0)}
          >
            First
          </button>
          <button
            type="button"
            disabled={busy !== "" || page.next === null}
            onClick={() => page.next !== null && void load(page.next)}
          >
            Next
          </button>
        </div>
        {busy && (
          <p role="status" aria-live="polite">
            {busy === "load" ? "Loading staffing reviews…" : "Saving decision…"}
          </p>
        )}
        {!busy && notice && (
          <p
            role={notice.tone === "error" ? "alert" : "status"}
            aria-live={notice.tone === "error" ? "assertive" : "polite"}
          >
            {notice.text}
          </p>
        )}
        {page.loaded && !busy && page.items.length === 0 && (
          <p role="status">
            {page.cursor > 0
              ? "No more items on this page. Select First to return."
              : "No blocked workflows need staffing review."}
          </p>
        )}
        {notice?.tone !== "error" &&
          page.items.map((item) => {
            const d = drafts[item.id] ?? { employee: "", confirm: "" },
              emp = page.people.some((p) => p.id === d.employee)
                ? d.employee
                : "",
              who = page.people.find((p) => p.id === emp)?.name ?? emp,
              c = d.confirm;
            return (
              <article key={`${item.id}:${item.revision}`}>
                <h3>{item.objective}</h3>
                <p>{item.reason}</p>
                <p>
                  {item.completed} completed · {item.remaining.length} remaining
                  {item.remaining.length
                    ? `: ${item.remaining.join(" → ")}`
                    : ""}
                </p>
                {!item.canResume && (
                  <p>You can stop and keep completed results.</p>
                )}
                {item.canResume && page.people.length === 0 && (
                  <p>
                    No replacement staff available to resume. You can stop and
                    keep prior results.
                  </p>
                )}
                <div>
                  {item.canResume && page.people.length > 0 && (
                    <>
                      <label>
                        Replacement{" "}
                        <select
                          value={emp}
                          disabled={busy !== ""}
                          onChange={(e) =>
                            setDraft(item.id, {
                              employee: e.target.value,
                              confirm: "",
                            })
                          }
                        >
                          <option value="">Select person…</option>
                          {page.people.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      <button
                        type="button"
                        disabled={busy !== "" || !emp}
                        onClick={() =>
                          setDraft(item.id, {
                            employee: emp,
                            confirm: "resume",
                          })
                        }
                      >
                        Resume…
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    disabled={busy !== ""}
                    onClick={() =>
                      setDraft(item.id, { employee: emp, confirm: "stop" })
                    }
                  >
                    Stop…
                  </button>
                </div>
                {c && (
                  <>
                    <p role="status">
                      {c === "resume"
                        ? `Assign all remaining steps to ${who}? This may use AI.`
                        : `Stop this workflow? Completed results will stay available.`}
                    </p>
                    <div>
                      <button
                        type="button"
                        disabled={busy !== "" || (c === "resume" && !emp)}
                        onClick={() => void submit(item, c, emp)}
                      >
                        Confirm {c}
                      </button>
                      <button
                        type="button"
                        disabled={busy !== ""}
                        onClick={() =>
                          setDraft(item.id, { employee: emp, confirm: "" })
                        }
                      >
                        Cancel
                      </button>
                    </div>
                  </>
                )}
              </article>
            );
          })}
      </details>
    </section>
  );
}
