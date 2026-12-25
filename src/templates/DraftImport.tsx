import {JuniperPractice} from "./JuniperPractice";
import { TeamDraftEditor } from "../team/TeamDraftEditor";
import { DraftDetails } from "./CompanyBlueprint";
import { useEffect, useRef, useState } from "react";
import { ArrowRight, UsersRound } from "lucide-react";
import type { Office } from "../contracts";
import { workspacePath } from "../app/routes";
import { api } from "../api";
import {
  parseCompanyDraft,
  previewCompanyDraft,
  sampleDraft,
  type CompanyDraft,
} from "../../server/team/companyDraft";
import { maxTeam, validField } from "../team/specialties";
type PendingDraft = {
  draft: CompanyDraft;
  digest: string;
  body: string;
  reason: string;
  attempts: number;
};
function validDraftResponse(
  value: unknown,
  status: number,
): value is { id: Office; name: string; created: boolean } {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  if (typeof v.id !== "string" || !/^org[a-f0-9]{24}$/.test(v.id)) return false;
  if (typeof v.name !== "string" || !v.name.trim()) return false;
  if (typeof v.created !== "boolean") return false;
  return status === 201 ? v.created : status === 200 ? !v.created : false;
}
function canFocus(el: HTMLElement | null): el is HTMLElement {
  if (!el || !el.isConnected) return false;
  if (el.closest("[hidden], [inert], [aria-hidden='true']")) return false;
  const checkVisibility = (
    el as HTMLElement & {
      checkVisibility?: (opts?: { checkVisibilityCSS?: boolean }) => boolean;
    }
  ).checkVisibility;
  if (
    typeof checkVisibility === "function" &&
    !checkVisibility.call(el, { checkVisibilityCSS: true })
  )
    return false;
  const style = getComputedStyle(el);
  if (
    style.display === "none" ||
    style.visibility === "hidden" ||
    style.visibility === "collapse"
  )
    return false;
  return el.getClientRects().length > 0;
}
function focusIfVisible(el: HTMLElement | null) {
  if (canFocus(el)) el.focus();
}
export function DraftImport({ reload }: { reload: () => void }) {
  const [draft, set] = useState<CompanyDraft>(sampleDraft),
    [text, edit] = useState(JSON.stringify(sampleDraft, null, 2)),
    [error, warn] = useState(""),
    [busy, lock] = useState(false),
    [result, done] = useState<{
      id: Office;
      name: string;
      created: boolean;
      retried?: boolean;
    }>(),
    [pending, setPending] = useState<PendingDraft>(),
    [confirmEdit, setConfirmEdit] = useState(false),
    [reviewed, review] = useState(false);
  const submitting = useRef(false);
  const receipt = useRef<HTMLHeadingElement>(null);
  const uncertainHeading = useRef<HTMLHeadingElement>(null);
  const editWarning = useRef<HTMLDivElement>(null);
  const backToEditBtn = useRef<HTMLButtonElement>(null);
  const companyName = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (result) focusIfVisible(receipt.current);
    else if (pending) focusIfVisible(uncertainHeading.current);
    else if (reviewed) focusIfVisible(companyName.current);
  }, [result, pending, reviewed]);
  useEffect(() => {
    if (confirmEdit) focusIfVisible(editWarning.current);
  }, [confirmEdit]);
  const generation = useRef(0);
  const [edited, update] = useState<CompanyDraft>(sampleDraft);
  const [another, copy] = useState("");
  const [sample, source] = useState(true);
  const [filename, loaded] = useState("");
  const [reading, loading] = useState(false);
  let proposed = draft,
    issue = "";
  try {
    if (reviewed) {
      const clean = parseCompanyDraft({ ...edited, name: edited.name.trim() });
      if (another && clean.name.toLowerCase() === another.toLowerCase())
        throw Error("Choose a different company name for this copy.");
      if (
        clean.roles.some((r) => !validField(r.name)) ||
        new Set(clean.roles.map((r) => r.name.trim().toLowerCase())).size !==
          clean.roles.length
      )
        throw Error("Use distinct employee names with 2–42 characters.");
      proposed = clean;
      if (!validField(proposed.name))
        throw Error("Choose a name between 2 and 42 characters.");
    }
  } catch (e) {
    issue = e instanceof Error ? e.message : "Choose another name.";
    if (issue.includes("Reporting cycle"))
      issue =
        "Two teammates report back to each other. Choose a different supervisor.";
    if (!edited.name.trim()) issue = "Enter a company name.";
  }
  const preview = previewCompanyDraft(
    proposed,
    sample ? {} : { source: "import" },
  );
  function change(value: string, builtin = false) {
    loaded("");
    source(builtin);
    generation.current++;
    loading(false);
    edit(value);
    review(false);
    setPending(undefined);
    setConfirmEdit(false);
    warn("");
    done(undefined);
  }
  function check() {
    try {
      const d = parseCompanyDraft(JSON.parse(text));
      if (
        d.roles.filter((r) => !r.reportsTo).length !== 1 ||
        d.roles.length > maxTeam
      )
        throw Error("Choose one manager and up to 49 other employees.");
      if (
        !validField(d.name) ||
        d.departments.some((n) => !validField(n)) ||
        d.objective.length > 180 ||
        d.roles.some(
          (p) =>
            !validField(p.name) ||
            !validField(p.department) ||
            !validField(p.id),
        )
      )
        throw Error(
          "Use 2–42 characters for names, departments and roles, and at most 180 for the goal.",
        );
      if (
        new Set(d.roles.map((r) => r.name.toLowerCase())).size !==
        d.roles.length
      )
        throw Error("Give each employee a unique name.");
      update(d);
      copy("");
      done(undefined);
      setPending(undefined);
      setConfirmEdit(false);
      set(d);
      review(true);
      warn("");
    } catch (e) {
      warn(
        e instanceof SyntaxError
          ? "Invalid JSON. Check the file or choose another draft."
          : (e as Error).message,
      );
      review(false);
    }
  }
  async function create(retry?: PendingDraft) {
    if (submitting.current || busy) return;
    if (!retry && (issue || !reviewed)) return;
    const submission = retry
      ? { draft: retry.draft, digest: retry.digest, body: retry.body }
      : {
          draft: proposed,
          digest: preview.digest,
          body: JSON.stringify({ draft: proposed, digest: preview.digest }),
        };
    const attempts = (retry?.attempts ?? 0) + 1;
    const retainUncertain = (reason: string) => {
      setPending({ ...submission, attempts, reason });
      if (!retry) reload();
    };
    submitting.current = true;
    lock(true);
    warn("");
    setConfirmEdit(false);
    try {
      const r = await api("/api/company-draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: submission.body,
      });
      if (r.status === 401) {
        if (retry) {
          retainUncertain("This retry was not authorized (HTTP 401).");
          return;
        }
        setPending(undefined);
        let msg = "";
        try {
          msg = (await r.text()).trim();
        } catch {
          // ignore unreadable body when api handles 401
        }
        if (msg) warn(msg);
        return;
      }
      if (r.status === 409) {
        let msg = "";
        try {
          msg = (await r.text()).trim();
        } catch {
          // ignore unreadable body
        }
        if (retry) {
          retainUncertain(
            msg
              ? `This retry returned a conflict (HTTP 409): ${msg}`
              : "This retry returned a conflict (HTTP 409).",
          );
          return;
        }
        setPending(undefined);
        warn(msg || "This draft was rejected. Review the details and try again.");
        return;
      }
      if (r.status !== 200 && r.status !== 201) {
        retainUncertain(
          r.status >= 500
            ? `The service returned an error (HTTP ${r.status}).`
            : `The service sent an unexpected reply (HTTP ${r.status}).`,
        );
        return;
      }
      let response: unknown;
      try {
        response = await r.json();
      } catch {
        retainUncertain(
          `The confirmation response for ${submission.draft.name} could not be read.`,
        );
        return;
      }
      if (!validDraftResponse(response, r.status)) {
        retainUncertain(
          `The confirmation response for ${submission.draft.name} was incomplete or unexpected.`,
        );
        return;
      }
      setPending(undefined);
      done({
        id: response.id,
        name: response.name,
        created: response.created,
        retried: Boolean(retry),
      });
      update(submission.draft);
      edit(JSON.stringify(submission.draft, null, 2));
      review(false);
      reload();
    } catch {
      retainUncertain(`The connection dropped before we received a reply.`);
    } finally {
      submitting.current = false;
      lock(false);
    }
  }
  if (pending) {
    return (
      <section
        className="panel draftImport"
        onKeyDown={(e) => {
          if (e.key === "Escape" && confirmEdit) {
            e.preventDefault();
            e.stopPropagation();
            e.nativeEvent.stopPropagation();
            setConfirmEdit(false);
            focusIfVisible(backToEditBtn.current);
          }
        }}
      >
        <article className="templateReady">
          <UsersRound aria-hidden size={26} />
          <div style={{ minWidth: 0 }}>
            <h2 ref={uncertainHeading} tabIndex={-1}>
              Could not confirm whether {pending.draft.name} was created
            </h2>
            <p role="alert">
              {pending.attempts > 1 ? `Attempt ${pending.attempts}: ` : ""}
              {pending.reason}
            </p>
            <p>
              Retry to find the existing company or create it with AI runs
              paused. This page keeps your exact draft until you leave.
            </p>
            <details>
              <summary>Preserved draft fingerprint</summary>
              <p style={{ overflowWrap: "anywhere" }}>
                SHA-256 · {pending.digest}
              </p>
            </details>
            {busy && (
              <p role="status">
                Retrying exact reviewed draft for {pending.draft.name}…
              </p>
            )}
            <div className="templateActions">
              <button
                className="primary"
                disabled={busy}
                onClick={() => create(pending)}
              >
                {busy ? "Checking…" : "Retry same draft"}
              </button>
              <button
                ref={backToEditBtn}
                className="btn"
                disabled={busy}
                aria-expanded={confirmEdit}
                onClick={() => setConfirmEdit((open) => !open)}
              >
                Back to editing
              </button>
            </div>
            {confirmEdit ? (
              <div
                ref={editWarning}
                tabIndex={-1}
                role="region"
                aria-label="Check Portfolio before editing"
              >
                <p role="alert">
                  Check Portfolio before editing. A changed draft could create a second company.
                </p>
                <div className="templateActions templateSecondary">
                  <button
                    className="btn"
                    disabled={busy}
                    onClick={() => {
                      setPending(undefined);
                      setConfirmEdit(false);
                      warn("");
                    }}
                  >
                    Return to editing
                  </button>
                  <button
                    className="subtle"
                    disabled={busy}
                    onClick={() => {
                      setConfirmEdit(false);
                      focusIfVisible(backToEditBtn.current);
                    }}
                  >
                    Stay on retry
                  </button>
                </div>
              </div>
            ) : (
              <p>
                Check Portfolio before changing the draft.
              </p>
            )}
          </div>
        </article>
      </section>
    );
  }
  if (result) {
    const visit = (controls = false) => {
      history.pushState(controls ? {inspectRunControls:result.id} : null, "", workspacePath(result.id, 3));
      window.dispatchEvent(new PopStateEvent("popstate"));
    };
    return (
      <section className="panel draftImport">
        <article className="templateReady">
          <UsersRound aria-hidden size={26} />
          <div>
            <h2 ref={receipt} tabIndex={-1}>
              {result.name} {result.created ? "created with AI runs paused" : "already exists"}
            </h2>
            {result.created ? (
              <>
                <p>{edited.roles.length} {edited.roles.length === 1 ? "person" : "people"} · {edited.departments.length} {edited.departments.length === 1 ? "department" : "departments"}</p>
                <p>Start in Team to check reporting lines and choose skills. No tools were connected or routines started. Review run controls when you’re ready to allow AI work.</p>
              </>
            ) : (
              <p>
                {result.retried
                  ? "This retry made no changes. Check the current settings in Team."
                  : "No changes were made. Open the existing team to check its current settings, or create a separate copy with a new name."}
              </p>
            )}
            <div className="templateActions">
              <button className="primary" onClick={() => visit()}>Open team <ArrowRight size={16} aria-hidden /></button>
              {result.created && <button className="btn" onClick={() => visit(true)}>Review run controls</button>}
            </div>
            <div className="templateActions templateSecondary">
              <button className="subtle" onClick={() => {
                copy(edited.name);
                set(edited);
                update({ ...edited, name: "" });
                review(true);
                done(undefined);
                warn("");
              }}>Create another</button>
              <button className="subtle" onClick={check}>Review draft</button>
              <button className="subtle" onClick={() => change(JSON.stringify(sampleDraft, null, 2), true)}>Choose a template</button>
            </div>
          </div>
        </article>
      </section>
    );
  }
  return (
    <section className="panel draftImport">
      <div className="top"><h2 tabIndex={-1}>Company template</h2></div>
      <article>
        <p>
          Preview Juniper Studio offline or choose a company draft. Only the
          people, reporting lines and goal are set up. Skills and routines stay
          inactive.
        </p>
        {sample && !reviewed && !result && <JuniperPractice />}
        <fieldset disabled={busy}>
          <button
            className="btn"
            onClick={() => change(JSON.stringify(sampleDraft, null, 2), true)}
          >
            Use sample
          </button>
          <label>
            {" "}
            Import JSON{" "}
            <input
              type="file"
              accept=".json"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                e.target.value = "";
                change("");
                const turn = generation.current;
                loading(true);
                try {
                  if (file.size > 65536)
                    throw Error("Choose a file under 64 KB.");
                  const content = new TextDecoder("utf-8", {
                    fatal: true,
                  }).decode(await file.arrayBuffer());
                  if (turn === generation.current) {
                    change(content);
                    loaded(file.name);
                  }
                } catch (e) {
                  if (turn === generation.current) {
                    loading(false);
                    warn((e as Error).message);
                  }
                }
              }}
            />
          </label>
          {(reading || filename) && (
            <p role="status" style={{ overflowWrap: "anywhere" }}>
              {reading ? "Reading file…" : "Loaded " + filename}
            </p>
          )}
          {!reviewed ? (
            <>
              <details>
                <summary>Edit draft</summary>
                <textarea
                  aria-label="Company draft JSON"
                  rows={10}
                  value={text}
                  onChange={(e) => change(e.target.value)}
                />
              </details>
              <button
                className="btn"
                disabled={reading || !text}
                onClick={check}
              >
                Preview team
              </button>
            </>
          ) : (
            <>
              <h3>
                {preview.trust === "builtin-sample"
                  ? "Built-in example"
                  : "Review this draft"}
              </h3>
              <label>
                New company name
                <input
                  maxLength={42}
                  ref={companyName}
                  value={edited.name}
                  onChange={(e) => {
                    update({ ...edited, name: e.target.value });
                    warn("");
                  }}
                />
              </label>
              <TeamDraftEditor
                base={draft}
                value={edited}
                onChange={(value) => {
                  update(value);
                  warn("");
                }}
              />
              {issue ? (
                <p role="alert">{issue}</p>
              ) : (
                <>
                  <p>{proposed.objective}</p>
                  <DraftDetails draft={proposed} />
                </>
              )}
              <details>
                <summary>Source and fingerprint</summary>
                <p>
                  {draft.id} · {draft.version} ·{" "}
                  {preview.trust === "builtin-sample"
                    ? "Built in"
                    : "Unverified source"}
                </p>
                {!issue && (
                  <p style={{ overflowWrap: "anywhere" }}>
                    SHA-256 · {preview.digest}
                  </p>
                )}
              </details>
              <p>
                {preview.inactiveDuties} inactive routines · No tool grants · No
                connections · AI runs paused
              </p>
              {busy && <p role="status">Creating paused company…</p>}
              <button
                className="btn"
                onClick={() => {
                  edit(JSON.stringify(edited, null, 2));
                  review(false);
                  warn("");
                }}
              >
                Back to draft
              </button>{" "}
              <button
                className="btn"
                disabled={!!issue}
                onClick={() => create()}
              >
                {busy ? "Creating paused company…" : "Create paused company"}
              </button>
            </>
          )}
        </fieldset>
        {error && <p role="alert">{error}</p>}
      </article>
    </section>
  );
}
