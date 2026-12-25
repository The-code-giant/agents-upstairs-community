import { correctionLabel } from "../knowledge/correctionLabel.ts";
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type CSSProperties,
} from "react";
import { MessagesSquare, RefreshCw, Send, X, GripVertical } from "lucide-react";
import type { OfficeService } from "../../server/operations/officeService";
import { api } from "../api";
import "./projectSpace.css";
type Thread = Awaited<ReturnType<OfficeService["projectThread"]>>;
const managerChat = createContext<
  ((trigger: HTMLButtonElement) => void) | null
>(null);
export function OpenManagerChat() {
  const open = useContext(managerChat);
  return open ? (
    <button
      type="button"
      className="btn"
      onClick={(e) => open(e.currentTarget)}
    >
      Open manager chat
    </button>
  ) : null;
}
type Props = {
  reviewReturns?: number;
  correctionRuns?: number;
  office: string;
  company: string;
  project: string;
  goal: string;
  person: string;
  name: string;
  revision: number;
  children: ReactNode;
  decisions: boolean;
  memoryStale?: boolean;
};
const clamp = (n: number) => Math.max(300, Math.min(540, Math.round(n)));
export function ProjectSpace(props: Props) {
  const {
    office,
    project,
    children,
    decisions,
    person,
    goal,
    name,
    company,
    revision,
  } = props;
  const key = "project-space:" + office + ":" + project;
  const pin = "manager-pane:" + office;
  const [open, toggle] = useState(
    () =>
      !decisions &&
      matchMedia("(min-width: 1100px)").matches &&
      (localStorage.getItem(key + ":open") ?? sessionStorage.getItem(pin)) ===
        "1",
  );
  const [width, size] = useState(() =>
    clamp(Number(localStorage.getItem(key)) || 350),
  );
  const [data, set] = useState<Thread>(),
    [busy, lock] = useState(false),
    [error, warn] = useState(""),
    [text, write] = useState("");
  const pending = useRef<AbortController | null>(null),
    log = useRef<HTMLDivElement>(null),
    button = useRef<HTMLButtonElement>(null);
  const drag = useRef<{ x: number; w: number } | undefined>(undefined);
  const retry = useRef<
    { id: string; text: string; revision: number } | undefined
  >(undefined);
  const [left, moveLeft] = useState(
    () => localStorage.getItem(key + ":side") === "left",
  );
  const waiting = data?.answering;
  const stale = !!data && data.revision !== revision;
  const disabled =
    props.memoryStale ||
    !!error ||
    busy ||
    waiting ||
    !data ||
    data.held ||
    stale;
  const composer = useRef<HTMLTextAreaElement>(null),
    opener = useRef<HTMLButtonElement>(null);
  function show(next: boolean) {
    toggle(next);
    if (matchMedia("(min-width: 1100px)").matches) {
      localStorage.setItem(key + ":open", next ? "1" : "0");
      sessionStorage.setItem(pin, next ? "1" : "0");
    }
    if (!next) {
      (opener.current?.isConnected ? opener.current : button.current)?.focus();
      opener.current = null;
    }
  }
  async function load(message?: string) {
    if (pending.current) return;
    const c = new AbortController();
    pending.current = c;
    lock(true);
    warn("");
    try {
      const turn = message
        ? retry.current?.text === message && retry.current.revision === revision
          ? retry.current
          : { id: crypto.randomUUID(), text: message, revision }
        : undefined;
      if (turn) retry.current = turn;
      const res = await api("/api/" + office + "/desk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: c.signal,
        body: JSON.stringify({ kind: "projectThread", project, person, turn }),
      });
      if (!res.ok)
        throw Error(
          res.status === 400
            ? await res.text()
            : "Unlock or reload Work to check your access.",
        );
      const view: Thread = await res.json();
      if (c.signal.aborted) return;
      if (view.project !== project || view.person !== person)
        throw Error("Reopen this project.");
      set(view);
      const sent = retry.current;
      if (sent && view.history.some((h) => h.id === sent.id)) {
        if (sent.text === text.trim()) write("");
        retry.current = undefined;
      }
    } catch (e) {
      if (!c.signal.aborted)
        warn(
          e instanceof TypeError
            ? "Connection lost. Refresh chat to check the last message."
            : (e as Error).message,
        );
    } finally {
      if (pending.current === c) {
        pending.current = null;
        lock(false);
      }
    }
  }
  useEffect(() => {
    if (open) void load();
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [open, office, project, person]);
  useEffect(() => {
    if (
      !open ||
      busy ||
      (error && !error.includes("answering another")) ||
      (!waiting && !error)
    )
      return;
    const timer = setTimeout(() => void load(), 3000);
    return () => clearTimeout(timer);
  }, [open, busy, error, waiting, data]);
  useLayoutEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [data, open]);
  function resize(n: number) {
    size(clamp(n));
    localStorage.setItem(key, String(clamp(n)));
  }
  useEffect(() => {
    if (open && stale && data && data.revision < revision && !busy && !error)
      void load();
  }, [revision, open, busy, stale, error]);
  if (decisions) return <>{children}</>;
  return (
    <div className="projectSpace">
      <div className="projectToggle">
        <button
          ref={button}
          type="button"
          aria-expanded={open}
          onClick={() => show(!open)}
        >
          <MessagesSquare size={17} />
          {open ? "Hide project chat" : "Chat with " + name}
        </button>
        {open && (
          <button
            className="swapSide"
            onClick={() => {
              localStorage.setItem(key + ":side", left ? "right" : "left");
              moveLeft(!left);
            }}
          >
            Move chat {left ? "right" : "left"}
          </button>
        )}
      </div>
      <div
        className={
          "projectSplit" + (open ? " together" : "") + (left ? " chatLeft" : "")
        }
        style={{ "--conversation": width + "px" } as CSSProperties}
      >
        <managerChat.Provider
          value={(trigger) => {
            opener.current = trigger;
            show(true);
            requestAnimationFrame(() => {
              composer.current?.focus();
              composer.current?.scrollIntoView({ block: "center" });
            });
          }}
        >
          {children}
        </managerChat.Provider>
        {open && (
          <>
            <div
              className="projectGrip"
              role="separator"
              aria-label="Project chat width"
              aria-orientation="vertical"
              aria-valuemin={300}
              aria-valuemax={540}
              aria-valuenow={width}
              tabIndex={0}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                drag.current = {
                  x: e.clientX,
                  w: e.currentTarget
                    .parentElement!.querySelector(".projectChat")!
                    .getBoundingClientRect().width,
                };
              }}
              onPointerMove={(e) => {
                if (
                  drag.current &&
                  e.currentTarget.hasPointerCapture(e.pointerId)
                )
                  resize(
                    drag.current.w +
                      (e.clientX - drag.current.x) * (left ? 1 : -1),
                  );
              }}
              onLostPointerCapture={() => {
                drag.current = undefined;
              }}
              onKeyDown={(e) => {
                if (
                  ["Home", "End", "ArrowLeft", "ArrowRight"].includes(e.key)
                ) {
                  e.preventDefault();
                  resize(
                    e.key === "Home"
                      ? 300
                      : e.key === "End"
                        ? 540
                        : width +
                          (e.key === "ArrowLeft" ? 20 : -20) * (left ? -1 : 1),
                  );
                }
              }}
            >
              <GripVertical size={18} />
            </div>
            <div
              role="region"
              aria-label="Project chat"
              className="projectChat"
            >
              <div className="pcHead">
                <div>
                  <small>
                    {company} · {project.slice(0, 8)}
                  </small>
                  <strong>{name}</strong>
                </div>
                <button
                  aria-label="Refresh chat"
                  disabled={busy}
                  onClick={() => void load()}
                >
                  <RefreshCw size={16} />
                </button>
                <button
                  aria-label="Close project chat"
                  onClick={() => show(false)}
                >
                  <X size={16} />
                </button>
              </div>
              <div className="pcSubject" title={goal}>
                {goal}
              </div>
              <div role="log" ref={log} aria-label="Project messages">
                {data && !props.correctionRuns && !props.reviewReturns && !data.history.length && (
                  <p>
                    Ask {name} about the goal or current task. Advice here won’t
                    change the work. Files stay out of chat.
                  </p>
                )}
                {data?.history.map((h) => (
                  <div key={h.id}>
                    <p className="pcOwner">{h.question}</p>
                    <small>
                      {name} ·{" "}
                      {new Date(h.at).toLocaleTimeString([], {
                        hour: "numeric",
                        minute: "2-digit",
                      })}
                    </small>
                    <p>
                      {h.reply ||
                        (h.state === "Thinking"
                          ? "Thinking…"
                          : h.state +
                            " · Check run limits and availability before trying again.")}
                    </p>
                  </div>
                ))}
                {data && props.correctionRuns && !stale && !props.memoryStale && !data.held && (
                  <div className="pcEscalation">
                    <strong>My correction needs more runs.</strong>
                    Review the feedback in Work before you decide.
                    <button type="button" onClick={() => {
                      show(false);
                      requestAnimationFrame(() => {
                        const target = document.getElementById("correction-" + props.project);
                        target?.focus({ preventScroll: true });
                        target?.scrollIntoView({ block: "start" });
                      });
                    }}>{correctionLabel(props.correctionRuns)}</button>
                  </div>
                )}
                {data &&
                  props.reviewReturns &&
                  !stale &&
                  !props.memoryStale && (
                    <p className="pcEscalation">
                      <strong>
                        Review escalated · {props.reviewReturns} returns
                      </strong>
                      Only the count is shared from the review. Ask for advice
                      here. Decide in Work.
                    </p>
                  )}
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!disabled && text.trim()) void load(text.trim());
                }}
              >
                {error && <p role="alert">{error}</p>}
                {props.memoryStale ? (
                  <small>
                    Historical chat only. Review the changed notes in Work.
                  </small>
                ) : stale ? (
                  <small>
                    Project changed. Reload Work to see the latest step.
                  </small>
                ) : data?.held ? (
                  <small>Paused. Resume work and refresh chat.</small>
                ) : waiting ? (
                  <small role="status">
                    {name} is answering a message. This chat will refresh
                    automatically.
                  </small>
                ) : busy || (!data && !error) ? (
                  <small role="status">
                    {retry.current
                      ? "Checking your message…"
                      : "Loading conversation…"}
                  </small>
                ) : (
                  <div style={{display:"flex",flexWrap:"wrap",gap:6}}>
                    <button type="button" disabled={!!disabled} onClick={() => void load("Project status")}>
                      Project status · No AI
                    </button>
                    <button type="button" disabled={!!disabled} onClick={() => void load("How many tokens did it use?")}>
                      Token breakdown · No AI
                    </button>
                  </div>
                )}
                <textarea
                  rows={2}
                  maxLength={1500}
                  ref={composer}
                  aria-label="Project message"
                  value={text}
                  placeholder={"Ask " + name + "…"}
                  readOnly={busy || props.memoryStale}
                  onChange={(e) => write(e.target.value)}
                  onKeyDown={(e) => {
                    if (
                      e.key === "Enter" &&
                      !e.shiftKey &&
                      !e.nativeEvent.isComposing &&
                      matchMedia("(pointer:fine)").matches
                    ) {
                      e.preventDefault();
                      e.currentTarget.form?.requestSubmit();
                    }
                  }}
                />
                <div className="pcSend">
                  <small>Advice only · Up to 1 AI run</small>
                  <button className="btn" disabled={!!disabled || !text.trim()}>
                    <Send size={15} /> Send
                  </button>
                </div>
              </form>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
