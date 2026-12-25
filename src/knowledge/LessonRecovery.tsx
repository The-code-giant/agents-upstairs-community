import { useEffect, useRef, useState } from "react";
import type { OfficeService } from "../../server/operations/officeService";
import type { Office } from "../contracts";
import { api } from "../api";
import { TaskLink } from "../projects/TaskLinks";
import { History } from "lucide-react";
type Desk = ReturnType<OfficeService["view"]>;
type Preview = ReturnType<OfficeService["recoveryPreview"]>;
export function LessonRecovery({
  lesson,
  office,
  who,
  busy,
  send,
  select,
}: {
  lesson: Desk["lessons"][number];
  office: Office;
  who: string;
  busy: boolean;
  send: (action: object) => Promise<Desk | undefined>;
  select: (id: string) => void;
}) {
  const [preview, show] = useState<Preview>();
  const [error, report] = useState("");
  const [loading, wait] = useState(false);
  const [expired, expire] = useState(false);
  const request = useRef<AbortController | null>(null);
  const review = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const copy = lesson.recovery!;
  useEffect(() => {
    const clear = () => {
      if (Date.now() >= copy.expires) {
        request.current?.abort();
        show(undefined);
        expire(true);
      }
    };
    const timeout = setTimeout(
      clear,
      Math.max(0, copy.expires - Date.now() + 1),
    );
    document.addEventListener("visibilitychange", clear);
    return () => {
      request.current?.abort();
      clearTimeout(timeout);
      document.removeEventListener("visibilitychange", clear);
    };
  }, [copy.expires]);
  useEffect(() => {
    if (preview) review.current?.focus();
  }, [preview]);
  const ids = { id: lesson.id, prior: copy.id };
  async function inspect() {
    wait(true);
    report("");
    const controller = new AbortController();
    request.current = controller;
    try {
      const response = await api("/api/" + office + "/desk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...ids, kind: "recoveryPreview" }),
        signal: controller.signal,
      });
      if (!response.ok) throw Error();
      const result: Preview = await response.json();
      if (!controller.signal.aborted) show(result);
    } catch {
      if (!controller.signal.aborted)
        report(
          "Couldn’t verify the earlier version. Refresh Memory and check its source and team status.",
        );
    } finally {
      if (!controller.signal.aborted) wait(false);
    }
  }
  async function act(restore: boolean) {
    if (
      !restore &&
      !confirm(
        "Delete this recovery copy permanently? The current rule will stay available.",
      )
    )
      return;
    if (restore && !preview) return;
    const next = await send({
      ...ids,
      confirm: true,
      kind: restore ? "restoreLesson" : "forgetRecovery",
      pin: restore ? preview!.pin : undefined,
    });
    if (!next) {
      show(undefined);
      report(
        "Couldn’t confirm this change. Refresh and review the version again.",
      );
      return;
    }
    const active = next.lessons.find(
      (l) => !l.ended && l.binding === lesson.binding,
    );
    if (active) select(active.id);
  }
  if (expired) return <p role="status">The recovery window has closed.</p>;
  return (
    <section aria-label="Lesson recovery" className="lessonRecovery">
      <strong>
        <History size={18} />
        Previous version
      </strong>
      <small>
        Private recovery copy until {new Date(copy.expires).toLocaleString()}.
        Excluded from AI recall.
      </small>
      {error && <p role="alert">{error}</p>}
      {preview && lesson.usable ? (
        <div tabIndex={-1} ref={review}>
          <h3>
            Restore version {preview.version} as v{lesson.version + 1}?
          </h3>
          <div className="ruleDiff">
            <div>
              <small>Current · v{lesson.version}</small>
              <p>{lesson.wording}</p>
            </div>
            <div>
              <small>Restore · v{preview.version}</small>
              <p>{preview.wording}</p>
            </div>
          </div>
          <TaskLink office={office} project={preview.project}>
            {preview.source}
          </TaskLink>
          <p>
            {preview.checks} scope checks passed. Only {who} can use the new
            version when you select it.
          </p>
          <p>
            {preview.affected === 0
              ? "No projects use this version."
              : preview.affected === 1
                ? "One project will need review."
                : preview.affected + " projects will need review."}{" "}
            Restoring removes the current wording. Earlier approvals stay
            invalid.
          </p>
          <div className="lessonActions">
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => void act(true)}
            >
              Restore as v{lesson.version + 1}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                show(undefined);
                requestAnimationFrame(() => trigger.current?.focus());
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <div className="lessonActions">
          <button
            type="button"
            ref={trigger}
            disabled={busy || loading || !lesson.usable}
            onClick={() => void inspect()}
          >
            {loading ? "Checking…" : "Review previous version"}
          </button>
          <button
            type="button"
            disabled={busy || loading}
            onClick={() => void act(false)}
          >
            Delete recovery copy
          </button>
        </div>
      )}
    </section>
  );
}
