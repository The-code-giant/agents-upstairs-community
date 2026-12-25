import {kindNames} from "./objectiveKinds";
import { ChecklistChoice } from "../extensions/ChecklistChoice";
import { useState } from "react";
import { ClipboardList, ArrowRight } from "lucide-react";
import { api } from "../api";
import type { Office } from "../contracts";
import { RouteHistory } from "../execution/RunOptions";
import type { Plan } from "../../server/operations/objectives";
import type { Job } from "../../server/runtime/runner";

type Preview = ReturnType<
  typeof import("../../server/operations/objectiveRoutes").objectivePreview
> & { sample: boolean };
export function Objectives({
  office,
  employee,
  checklists,
  refresh,
  native,
  restored,
}: {
  office: Office;
  checklists: import("../extensions/checklistMatch").ChecklistOption[];
  employee: { name: string; id: string };
  refresh: () => void;
  native: boolean;
  restored?: Job;
}) {
  const [goal, write] = useState(restored?.goal ?? "");
  const [include, set] = useState<Plan["options"]>(
    restored?.options ?? {
      recall: false,
      skills: false,
      approved: true,
    },
  );
  const [plan, preview] = useState<Preview>();
  const [busy, lock] = useState(false);
  const [notice, msg] = useState("");
  const url = "/api/" + office + "/crew";
  const submit = async (
    run: boolean,
    selection: Preview["route"]["selection"] = "auto",
    replace=plan?.replaces,
  ) => {
    if (run && !plan) return;
    if (
      run &&
      !native &&
      !window.confirm(
        "Use " +
          plan?.route.settings.model +
          " with " +
          plan?.route.settings.effort +
          " effort on your ChatGPT plan? Actual usage may exceed the 24,000 token estimate.",
      )
    )
      return;
    lock(true);
    msg("");
    try {
      const res = await api(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: run ? "executeGoal" : "previewGoal",
          spec: { ...include, employee: employee.id, goal, replace },
          digest: plan?.digest,
          selection: run ? plan?.route.selection : selection,
          confirm: run,
        }),
      });
      if (!res.ok) throw Error(await res.text());
      if (!run) {
        const next: Preview = await res.json();
        if (restored && next.checkpoint !== restored.checkpoint)
          msg(
            "The context has changed. Running this preview creates a separate assignment.",
          );
        preview(next);
        return;
      }
      const { receipt }: { receipt: Job } = await res.json();
      msg(receipt.state + " · " + receipt.event);
      preview(undefined);
      refresh();
    } catch (e) {
      msg(e instanceof Error ? e.message : "Could not load objective");
      preview(undefined);
    } finally {
      lock(false);
    }
  };
  return (
    <section className="panel">
      <div className="top">
        <h2>
          <ClipboardList />
          Assign an objective
        </h2>
        <span className="tag">Codex only</span>
      </div>
      <article>
        <p>
          Describe the result you need from {employee.name}. Codex prepares
          internal work for review. It has no email, payment or publishing
          tools.
        </p>
        <textarea
          aria-label="Objective"
          placeholder="Draft a discovery agenda for a team replacing manual invoice entry. Include three questions and the next decision."
          autoFocus={!!restored}
          disabled={busy}
          value={goal}
          maxLength={1500}
          rows={4}
          onChange={(e) => {
            write(e.target.value);
            preview(undefined);
            msg("");
          }}
        />
        <div className="options">
          {(["recall", "skills", "approved"] as const).map((k, i) => (
            <label key={k}>
              <input
                type="checkbox"
                disabled={busy}
                checked={include[k]}
                onChange={() => {
                  set({
                    ...include,
                    [k]: !include[k],
                    ...(k === "skills" ? { checklist: undefined } : {}),
                  });
                  preview(undefined);
                }}
              />
              {["Matching notes", "Assigned checklists", "Approved lessons"][i]}
            </label>
          ))}
        </div>
        {include.recall && (
          <small>
            Quote a name like “Orion North” in the goal to limit matching notes
            to that phrase.
          </small>
        )}
        {include.skills && (
          <ChecklistChoice
            items={checklists}
            employee={employee.id}
            task={goal}
            disabled={busy}
            choice={include.checklist}
            choose={(checklist) => {
              set({ ...include, checklist });
              preview(undefined);
              msg("");
            }}
          />
        )}
        {plan && (
          <>
            <div className="profileEvidence routeStats" role="status">
              <strong>
                {plan.route.alternate ? "Approved alternative" : "Codex"} ·{" "}
                {plan.route.settings.model === "default"
                  ? "Default model"
                  : plan.route.settings.model}{" "}
                · {plan.route.settings.effort} effort
              </strong>
              <span>{kindNames[plan.route.history.category]} · {plan.goal.length} characters · {plan.sources.length} references</span>
              <span>Connection label · {plan.route.connection}</span>
              {plan.route.resume && <div className="resumeNote">
                <b>Review saved work · {plan.route.resume.state}</b>
                <p>{plan.route.resume.attempts} previous {plan.route.resume.attempts===1?"attempt":"attempts"}. Continuing reuses this receipt and may consume another run. Check earlier attempts before approving.</p>
                <p>Original request · {plan.route.settings.model} · {plan.route.settings.effort} effort · {plan.route.settings.priority} priority</p>
                <p>Profile now · {plan.route.resume.current.model} · {plan.route.resume.current.effort} effort · {plan.route.resume.current.priority} priority</p>
              </div>}
              {plan.replaces && <strong>Approving this new brief will close the paused job. Its receipt and usage stay on file.</strong>}
              <span>{plan.route.reason}</span>
              {plan.route.canReplace && (
                <button type="button" className="btn" disabled={busy}
                  onClick={()=>submit(false,"auto",plan.event)}>Prepare new brief</button>
              )}
              {plan.route.selectable && (
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() =>
                    submit(
                      false,
                      plan.route.alternate ? "primary" : "alternative",
                    )
                  }
                >
                  {plan.route.alternate
                    ? "Use primary for this brief"
                    : "Try alternative for this brief"}
                </button>
              )}
              {plan.route.blocked && (
                <span role="alert">{plan.route.blocked}</span>
              )}
              {plan.sample && (
                <span>Sample office · Preview only. No AI will run.</span>
              )}
            </div>
            <RouteHistory history={plan.route.history} />
            <h3>Brief for Codex</h3>
            <pre className="prompt">{plan.prompt}</pre>
            <small>
              {plan.sources.length} references · The same approved brief reuses
              its existing receipt. Removed access or changed context requires a
              new preview.
            </small>
          </>
        )}
        <div className="actions">
          <button
            className="primary"
            disabled={
              busy ||
              goal.trim().length < 8 ||
              !!plan?.route.blocked ||
              !!plan?.sample
            }
            onClick={() => submit(!!plan)}
          >
            {busy
              ? "Working…"
              : plan?.sample
                ? "Preview only"
                : plan
                  ? plan.route.resume ? "Approve and resume" : "Run with Codex"
                  : "Review brief"}
            <ArrowRight />
          </button>
          {plan && busy && (
            <button
              className="btn"
              onClick={() =>
                api(url, {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ kind: "cancel", event: plan.event }),
                })
              }
            >
              Cancel run
            </button>
          )}
          <small>
            Preview uses zero tokens. Check overage settings before running.
          </small>
        </div>
        {notice && (
          <p role="status" className="notice">
            {notice}
          </p>
        )}
      </article>
    </section>
  );
}
