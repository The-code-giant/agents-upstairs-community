import { visitInbox } from "../app/routes";
import {kindNames} from "../operations/objectiveKinds";
import "../templates/handoffPractice.css";
import {LocalModel} from "../execution/LocalModel"
import { Verifier } from "../execution/Verifier";
import { PatchReview } from "../research/PatchReview";
import { WorkerActivity } from "../execution/WorkerActivity";
import { Connection, quotaHelp } from "../execution/Connection";
import { MemoryReceipt } from "../knowledge/MemoryReceipt";
import { UsageLedger } from "../execution/UsageLedger";
import { TokenDetails } from "../execution/TokenDetails";
import { RunOptions, choices } from "../execution/RunOptions";
import type { catalog } from "../../server/runtime/runSettings";
import { skills } from "./specialties";
import { Objectives } from "../operations/Objectives";
import { api } from "../api";
import { useState, useEffect } from "react";
import { Users, Terminal, UserPlus, Check, ArrowRight, Clock3 } from "lucide-react";
import "./teamSettings.css";
import type { Runner } from "../../server/runtime/runner";
import type { Office } from "../contracts";
type Data = ReturnType<Runner["list"]> & {
  temporaryPolicy: ReturnType<
    import("../../server/team/temporary").TemporaryStaff["policy"]
  >;
  models: ReturnType<typeof catalog>;
  checklists: import("../extensions/checklistMatch").ChecklistOption[];
  readiness:ReturnType<import("../../server/runtime/readiness").Readiness["view"]>;
  localStatus:ReturnType<import("../../server/conversation/localDesk").LocalDesk["status"]>;
  native: boolean;
  chatMode: "sample"|"simulation"|"codex"|"unavailable";
  rosterSkills: Record<string, string[]>;
};
export function Crew({
  office,
  tick,
  teamPage,
  realWorkspace = false,
  changed,
}: {
  office: Office;
  tick: number;
  teamPage: boolean;
  realWorkspace?: boolean;
  changed?: () => void;
}) {
  const [data, set] = useState<Data>();
  const requested = !teamPage && new URLSearchParams(location.search).get("receipt");
  const target = requested && /^(?:[a-f0-9]{64}|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/.test(requested) ? requested : "";
  const section = !teamPage && new URLSearchParams(location.search).get("section");
  const loaded=!!data;
  useEffect(()=>{
    if(!loaded)return;
    const row=target ? document.getElementById("selectedReceipt") :
      section==="providers" ? document.querySelector<HTMLElement>(".providerPanel"):
      section==="workers" ? document.querySelector<HTMLElement>(".workerActivity, #noWorkerActivity"):
      section==="limits" ? document.querySelector<HTMLElement>("#dailyLimits"):null;
    if(row)row.tabIndex=-1;
    row?.focus({preventScroll:true});
    row?.scrollIntoView({block:"center"});
  },[target,loaded,section]);
  const [restore, setRestore] = useState<{
    job: Data["jobs"][number];
    stamp: number;
  }>();
  const [employee, assign] = useState("");
  function restoreBrief(job: Data["jobs"][number]) {
    const draft = document.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Objective"]',
    );
    if (
      draft?.value.trim() &&
      draft.value !== job.goal &&
      !confirm("Replace the current objective draft? No work will start.")
    )
      return;
    assign(job.employee);
    setRestore({ job, stamp: Date.now() });
  }

  const [busy, lock] = useState(false);
  const [warning, warn] = useState("");
  async function load(body?: unknown) {
    lock(true);
    warn("");
    try {
      const response = await api(
        "/api/" + office + "/crew" + (!body && target ? "?receipt="+target : ""),
        body
          ? {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(body),
            }
          : {},
      );
      if (!response.ok) throw Error(await response.text());
      const info: Data = await response.json();
      set(info);
      if (body && teamPage) changed?.();
    } catch (e) {
      warn(e instanceof Error ? e.message : "Failed to load team");
    } finally {
      lock(false);
    }
  }
  useEffect(() => {
    void load();
  }, [office, teamPage, tick]);
  if (!data) return <p role="status">{warning || "Reading local records…"}</p>;
  const { team, jobs } = data;
  const live = team.employees.filter((e) => e.active);
  const researchers = live.filter((e) => e.role === "Researcher");
  const selected = researchers.find((e) => e.id === employee) ?? researchers[0];
  const head = (
    <>
      {warning && (
        <div className="notice" role="alert">
          {warning}
        </div>
      )}
    </>
  );
  if (teamPage)
    return (
      <div className="teamSettings">
        {head}
        <section className="panel">
          <div className="top">
            <h2>
              <Users />
              Team seats
            </h2>
            <span className="tag">
              {live.length + data.temporaryPolicy.active} / {team.limit} seats
            </span>
          </div>
          <div className="teamSettingBody">
            <p>
              Open a profile in Canvas or List to manage an active teammate or
              review retirement.
            </p>
          </div>
          {team.employees
            .filter((e) => !e.active)
            .map((e) => (
              <article key={e.id} className="job">
                <div>
                  <strong>{e.name}</strong>
                  <small>{e.specialty ?? e.role} · Retired</small>
                  <button className="formerLink" onClick={() => visitInbox(office, e.id)}>
                    View chat & unfinished work
                  </button>
                  <small>
                    {(data.rosterSkills[e.id] ?? skills(e)).join(" · ")}
                  </small>
                </div>
              </article>
            ))}
        </section>
        {realWorkspace ? (
          <details className="panel">
            <summary>Advanced hiring policies</summary>
            <TemporaryHiring
              key={office + "-" + data.temporaryPolicy.revision}
              data={data}
              busy={busy}
              save={load}
            />
            <section className="panel">
              <div className="top">
                <h2>
                  <UserPlus />
                  Workflow installation hires
                </h2>
                <span className="tag">{team.allowHiring ? "On" : "Off"}</span>
              </div>
              <div className="teamSettingBody">
                <p>
                  These are ongoing seats. The CEO can fill available seats with
                  specialists or reviewers.
                </p>
                <button
                  disabled={busy}
                  className="btn"
                  onClick={() =>
                    load({ kind: "policy", allowHiring: !team.allowHiring })
                  }
                >
                  {team.allowHiring ? "Disable hiring" : "Enable hiring"}
                </button>
              </div>
            </section>
          </details>
        ) : (
          <>
            <TemporaryHiring
              key={office + "-" + data.temporaryPolicy.revision}
              data={data}
              busy={busy}
              save={load}
            />
            <section className="panel">
              <div className="top">
                <h2>
                  <UserPlus />
                  Workflow installation hires
                </h2>
                <span className="tag">{team.allowHiring ? "On" : "Off"}</span>
              </div>
              <div className="teamSettingBody">
                <p>
                  These are ongoing seats. Managers can fill available seats with
                  researchers or reviewers. Only researchers can receive
                  qualification tasks. The owner reviews every result.
                </p>
                <small>
                  Local preview · Owner controls are available to anyone with access
                  to this computer.
                </small>
                <button
                  disabled={busy}
                  className="btn"
                  onClick={() =>
                    load({ kind: "policy", allowHiring: !team.allowHiring })
                  }
                >
                  {team.allowHiring ? "Disable hiring" : "Enable hiring"}
                </button>
              </div>
            </section>
          </>
        )}
      </div>
    );
  return (
    <>
      {head}
      {target && !jobs.some(j=>j.id===target) && <p role="status" className="notice" id="selectedReceipt" tabIndex={-1}>The selected receipt is unavailable in this office. Return to AI usage and refresh.</p>}
      {data.chatMode!=="unavailable"&&<Verifier key={"verifier-"+office} office={office}/>}
      {data.chatMode!=="unavailable"&&<PatchReview key={"patch-"+office} office={office}/>}
      {data.chatMode==="unavailable" && section==="workers" && <p role="status" id="noWorkerActivity">Unlock this office to view worker activity.</p>}
      {data.chatMode!=="unavailable"&&<WorkerActivity key={"workers-"+office} office={office} team={team.employees}/>}
      <Connection key={office} mode={data.chatMode} info={data.readiness} office={office} refresh={()=>void load()}/>
      {data.localStatus&&<LocalModel key={"local-"+office+JSON.stringify(data.localStatus)} office={office} info={data.localStatus} refresh={()=>void load()}/>}
      <section className="panel" id="dailyLimits" aria-label="Local daily limits">
        <div className="top" style={{ flexWrap: "wrap", gap: 12 }}>
          <h2>Daily limits · {data.capacity.enforced ? "On" : "Off"}</h2>
          <button
            className={data.capacity.enforced ? "btn" : "primary"}
            disabled={busy || (!data.capacity.limit && data.capacity.enforced)}
            onClick={() => {
              if (
                data.capacity.enforced &&
                !confirm(
                  "Disable local daily limits for this office? Queued work may resume automatically. Runs will ignore the local attempt cap, shared token budget and personal reserve, but usage still counts against other offices’ shared allowance. Codex quotas and approval rules still apply.",
                )
              )
                return;
              void load({
                kind: "enforcement",
                enabled: !data.capacity.enforced,
                version: data.capacity.version,
                confirm: true,
              });
            }}
          >
            {data.capacity.enforced
              ? "Disable daily limits"
              : "Enable daily limits"}
          </button>
        </div>
        <p role="status">
          {!data.capacity.limit
            ? "This office is paused. Set company attempts above zero under Codex capacity to resume."
            : data.admission.reason ||
              (data.capacity.enforced
                ? "This office follows the saved attempt and token limits."
                : "This office can run beyond the local budget. Usage is still counted. Codex quotas, project limits and approvals still apply.")}
        </p>
      </section>
      <section className="stats">
        {[
          ["CLI attempts", data.used + " / " + data.cap],
          [
            "Known tokens",
            data.unknown && !data.knownAttempts
              ? "Unknown"
              : data.reported.toLocaleString(),
          ],
          ["Held for unknowns", data.reserved.toLocaleString()],
          ["Admission budget", data.tokenCap.toLocaleString()],
        ].map(([title, value]) => (
          <div key={title}>
            <small>{title}</small>
            <b>{value}</b>
            <small>
              {title === "Held for unknowns"
                ? "All offices · until verified"
                : "All offices · 24h"}
            </small>
          </div>
        ))}
      </section>
      <UsageLedger data={data} busy={busy} refresh={() => void load()} />
      {data.conflicts.map((c) => (
        <section className="panel" key={c.event}>
          <h3>Conflicting request · {c.event}</h3>
          <p>
            A different request used the same ID. Review and retry are paused.
            The original belongs to {c.employee} ({c.state}).
          </p>
          <button
            disabled={busy || c.state === "Running"}
            onClick={() => {
              if (
                confirm(
                  "Discard the duplicate and unlock the original? This does not approve its result.",
                )
              )
                void load({
                  kind: "keepOriginal",
                  event: c.event,
                  stamp: c.stamp,
                });
            }}
          >
            Keep original request
          </button>
        </section>
      ))}
      {data.pendingUsage.length > 0 && (
        <details id="verifyUsage" className="panel">
          <summary>
            Verify missing usage · {data.pendingUsage.length} in this office
          </summary>
          <p>
            Each attempt holds 24,000 tokens until verified. Enter the total
            from your provider. If you can’t verify it, leave the hold in place.
          </p>
          {data.pendingUsage.map((a) => (
            <form
              key={a.event + "-" + a.idx}
              className="actions"
              onSubmit={(e) => {
                e.preventDefault();
                const tokens = Number(
                  new FormData(e.currentTarget).get("tokens"),
                );
                if (
                  confirm(
                    "Record " +
                      tokens.toLocaleString() +
                      " tokens for " +
                      a.event +
                      "? This is permanent and queued work may resume.",
                  )
                )
                  void load({ kind: "reconcileUsage", ...a, tokens });
              }}
            >
              <label>
                {a.event} · attempt {a.idx + 1} ·{" "}
                {new Date(a.stamp).toLocaleString()}
                <input
                  name="tokens"
                  type="number"
                  required
                  min="0"
                  max="1000000000"
                  placeholder="Verified tokens"
                />
              </label>
              <button disabled={busy}>Record usage</button>
            </form>
          ))}
        </details>
      )}
      <details id="officeCapacity" className="panel">
        <summary>
          Codex capacity · {data.capacity.used}
          {data.capacity.enforced ? " of " + data.capacity.limit : ""} company
          attempts · {data.capacity.reserve.toLocaleString()} tokens held across
          all companies
        </summary>
        <form
          className="actions"
          key={data.capacity.limit + "-" + data.capacity.reserve}
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            if (
              Number(f.get("tokenCap")) > data.tokenCap &&
              !confirm(
                "Raise the shared budget? Queued work across all offices may resume automatically.",
              )
            )
              return;
            void load({
              kind: "limits",
              tokenCap: Number(f.get("tokenCap")),
              limit: Number(f.get("limit")),
              reserve: Number(f.get("reserve")),
            });
          }}
        >
          <label>
            Company attempts per day (0 pauses Codex)
            <input
              type="number"
              name="limit"
              min="0"
              max={data.cap}
              required
              defaultValue={data.capacity.limit}
            />
          </label>
          <label>
            Shared daily token limit (all offices)
            <input
              type="number"
              name="tokenCap"
              min={0}
              max={data.cap * 24000}
              required
              defaultValue={data.tokenCap}
            />
          </label>
          <label>
            Personal token reserve across all companies
            <input
              name="reserve"
              type="number"
              min="0"
              max={data.cap * 24000}
              required
              defaultValue={data.capacity.reserve}
            />
          </label>
          <button className="btn" disabled={busy}>
            Save limits
          </button>
        </form>
        <p>
          When enabled, each call requires 24,000 available tokens in a rolling
          24-hour window. Actual usage can exceed this estimate.
        </p>
      </details>
      {selected ? (
        <>
          <div className="actions assign">
            <label>
              Assigned researcher{" "}
              <select
                className="employee"
                aria-label="Assigned researcher"
                value={selected.id}
                onChange={(e) => {
                  setRestore(undefined);
                  assign(e.target.value);
                }}
              >
                {researchers.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.name}
                  </option>
                ))}
              </select>
            </label>
            <button
              className="btn"
              disabled={busy}
              onClick={() => load({ kind: "local", employee: selected.id })}
            >
              Run local checklist
            </button>
          </div>
          <Objectives
            checklists={data.checklists}
            key={selected.id + (restore?.stamp ?? "")}
            restored={
              restore?.job.employee === selected.id ? restore.job : undefined
            }
            office={office}
            employee={selected}
            native={data.native}
            refresh={() => void load()}
          />
          {data.cooldowns.map(
            (e) =>
              e.until > Date.now() && (
                <p key={e.engine} className="notice">
                  Codex paused until {new Date(e.until).toLocaleString()}.
                  Review the same brief to resume after reset.
                </p>
              ),
          )}
        </>
      ) : (
        <p>Hire a researcher in Team to begin.</p>
      )}
      <section className="panel">
        <div className="top">
          <h2>Work receipts</h2>
          <span className="mono">{jobs.length>30?"Selected receipt and latest 30":"Latest 30"}</span>
        </div>
        {!jobs.length && (
          <p className="empty">No work submitted for this company.</p>
        )}
        {jobs.map((j) => (
          <article key={j.id} id={target===j.id?"selectedReceipt":undefined} tabIndex={target===j.id?-1:undefined}>
            {target===j.id&&<h3>Selected receipt · {j.id.slice(0,7)}</h3>}
            <div className="job receipt">
              <strong>
                {team.employees.find((e) => e.id === j.employee)?.name} ·{" "}
                {j.compatibility?"Codex test":j.localModel?.handoff?"Codex first · "+(j.localModel.handoff.engine==="ollama"?"Ollama":"LM Studio")+" backup · "+j.localModel.instance:j.localModel?(j.attempts[0]?.engine==="ollama"?"Ollama · ":"LM Studio · ")+j.localModel.instance:j.chain.length ? "CLI" : "Local rules"}
              </strong>
              <span className="tag">{j.state}</span>
            </div>
            <small>
              {new Date(j.created).toLocaleString()} · Policy v{j.version} ·{" "}
              {j.event}
            </small>
            {j.localModel?.handoff && j.output && <p className="notice">
              {j.attempts.length===2 ? (j.localModel.handoff.engine==="ollama"?"Ollama":"LM Studio")+" drafted this note after Codex reached its limit." : "Codex drafted this note. The local model did not receive your brief."}
            </p>}
            {j.objectiveKind&&<small>{kindNames[j.objectiveKind]} · {j.alternate?"Approved alternative":"Primary settings"}</small>}
            {j.connectionChanged && (
              <p className="notice">The original connection or CLI setup changed. This job cannot resume here. Restore the original setup or review a new brief.</p>
            )}
            {j.event.startsWith("task-") &&
              !j.sourceCheck.stale &&
              j.goal &&
              j.options &&
              ["Waiting for quota", "Budget paused","Quiet hours"].includes(j.state) &&
              researchers.some((e) => e.id === j.employee) && (
                <button className="btn" onClick={() => restoreBrief(j)}>
                  {j.connectionChanged?"Revise paused brief":"Restore paused brief"}
                </button>
              )}
            {j.sourceCheck.stale && (
              <div className="notice sourceChange">
                <div role="status">
                  Historical work · A note changed or a lesson was withdrawn.
                  Dependent lessons are excluded.
                </div>
                {j.event.startsWith("task-") &&
                j.goal &&
                j.options &&
                researchers.some((e) => e.id === j.employee) ? (
                  <button
                    type="button"
                    className="btn"
                    disabled={busy}
                    onClick={() => restoreBrief(j)}
                  >
                    Prepare a new brief
                  </button>
                ) : (
                  <small>
                    Review current sources before starting new work.
                  </small>
                )}
              </div>
            )}
            {!!(j.sourceCheck.notes || j.sourceCheck.lessons) && (
              <MemoryReceipt
                key={j.event + String(j.sourceCheck.stale)}
                office={office}
                person={j.employee}
                message={j.event}
                statuses={[]}
                warned={j.sourceCheck.stale}
                work={
                  j.sourceCheck.notes +
                  (j.memory?.lessons.length ?? j.sourceCheck.lessons)
                }
              />
            )}
            {j.integrity==="changed"&&<p role="alert" className="notice">The stored result changed. Reject it and review a fresh brief.</p>}
            {j.integrity==="verified"&&<small>Saved result matches the original receipt</small>}
            {j.goal && (
              j.goal.length > 180 ? (
                <>
                  <h3 className="result">{j.goal.slice(0, 180).trimEnd()}…</h3>
                  <details>
                    <summary>Full prompt</summary>
                    <p>{j.goal}</p>
                  </details>
                </>
              ) : (
                <h3 className="result">{j.goal}</h3>
              )
            )}
            {j.output && <div className="answer">{j.output}</div>}
            {j.answer && (
              <>
                <p>
                  <strong>Next step</strong> · {j.answer.nextStep}
                </p>
                <p>
                  <strong>Uncertainty</strong> · {j.answer.uncertainty}
                </p>
                <p>
                  <strong>
                    {j.lessonApproved && j.sourceCheck.stale
                      ? "Inactive lesson"
                      : j.lessonApproved
                        ? "Approved lesson"
                        : "Suggested lesson"}
                  </strong>{" "}
                  · {j.answer.lesson}
                </p>
                {j.lessonApproved && (
                  <button
                    className="btn"
                    onClick={() =>
                      load({ kind: "forgetLesson", event: j.event })
                    }
                  >
                    {j.sourceCheck.stale
                      ? "Withdraw lesson approval"
                      : "Stop reusing lesson"}
                  </button>
                )}
                {!j.sourceCheck.stale && j.integrity!=="changed" &&
                  j.state === "Awaiting review" &&
                  !data.conflicts.some((c) => c.event === j.event) && (
                    <button
                      className="btn"
                      disabled={busy}
                      onClick={() =>
                        load({
                          kind: "review",
                          event: j.event,
                          accept: true,
                          learn: true,
                        })
                      }
                    >
                      Accept and save lesson
                    </button>
                  )}
              </>
            )}
            {j.settings && (
              <small>
                {j.settings.model} · {j.settings.effort} effort ·{" "}
                {j.settings.priority} priority
              </small>
            )}
            {j.attempts.at(-1)?.status === "incompatible" && (
              <p className="notice">
                Agents Upstairs could not verify Codex skill controls. Check that
                Codex CLI 0.169.0 or later is installed. No prompt was sent.
              </p>
            )}
            {j.attempts.map((a, i) => (
              <div key={i} className="attempt">
                {a.engine} · {quotaHelp[a.status] ? "Review required" : a.status}
                {quotaHelp[a.status] && (
                  <p className="notice">{quotaHelp[a.status]} No automatic retry. Review usage before submitting a new request.</p>
                )}
                <small>
                  {a.tokens === undefined
                    ? "Usage unknown"
                    : a.tokens.toLocaleString() + " tokens"}
                  {a.verifiedByOwner ? " · owner verified" : ""}
                </small>
                <TokenDetails usage={a.usage} />
              </div>
            ))}
            {j.state === "Awaiting review" &&
              !data.conflicts.some((c) => c.event === j.event) && (
                <div className="actions">
                  <button
                    className="primary"
                    disabled={busy || j.sourceCheck.stale || j.integrity==="changed"}
                    onClick={() =>
                      load({ kind: "review", event: j.event, accept: true })
                    }
                  >
                    <Check />
                    Accept result
                  </button>
                  <button
                    disabled={busy}
                    className="btn"
                    onClick={() =>
                      load({ kind: "review", event: j.event, accept: false })
                    }
                  >
                    Reject result
                  </button>
                  <small>Records feedback only. Nothing is sent.</small>
                </div>
              )}
          </article>
        ))}
      </section>
    </>
  );
}

function TemporaryHiring({
  data,
  busy,
  save,
}: {
  data: Data;
  busy: boolean;
  save: (body: object) => Promise<void>;
}) {
  const policy = data.temporaryPolicy;
  const [editing, edit] = useState(false);
  const [limit, set] = useState(policy.limit);
  return (
    <section className="panel tempPolicy">
      <div className="top">
        <h2>
          <Clock3 />
          One-job specialists
        </h2>
        <span className="tag">
          {policy.limit
            ? policy.active + " of " + policy.limit + " in use"
            : "Off"}
        </span>
      </div>
      <div className="teamSettingBody">
        <p>
          When one person would do both steps of a manager plan, a temporary
          specialist can take the second step. They receive the goal and first
          draft. They cannot use company memory, connect tools or hire anyone.
        </p>
        {policy.limit > 0 && (
          <p>
            {policy.available} available · Up to {policy.hours}{" "}
            {policy.hours === 1 ? "hour" : "hours"} per job ·{" "}
            {policy.settings.model === "default"
              ? "Codex default"
              : policy.settings.model}{" "}
            · {policy.settings.effort} effort
          </p>
        )}
        {!editing ? (
          <button className="btn" onClick={() => edit(true)}>
            Set temporary hiring limits
          </button>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const form = e.currentTarget,
                values = new FormData(form);
              if (
                policy.active &&
                !confirm(
                  "Changing these limits pauses open temporary assignments. Choose permanent replacements in Manager. Continue?",
                )
              )
                return;
              void save({
                kind: "temporaryPolicy",
                revision: policy.revision,
                limit,
                hours: Number(values.get("hours") ?? policy.hours),
                settings: limit ? choices(form, "Temporary") : undefined,
              });
            }}
          >
            <label>
              Temporary seats
              <select value={limit} onChange={(e) => set(Number(e.target.value))}>
                <option value="0">Off</option>
                <option value="1">1 specialist</option>
                <option value="2">2 specialists</option>
              </select>
            </label>
            {limit > 0 && (
              <>
                <label>
                  Time per job
                  <select name="hours" defaultValue={policy.hours}>
                    {[1, 4, 24].map((n) => (
                      <option key={n} value={n}>
                        {n} {n === 1 ? "hour" : "hours"}
                      </option>
                    ))}
                  </select>
                </label>
                <RunOptions
                  data={data}
                  value={policy.settings}
                  prefix="Temporary"
                  profile
                />
                <small>
                  Uses available team seats and the existing Codex allowance. Time
                  starts at authorization and includes quota waits. Access ends
                  when the job finishes or time runs out.
                </small>
              </>
            )}
            <div className="missionActions">
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  edit(false);
                  set(policy.limit);
                }}
              >
                Cancel
              </button>
              <button className="primary" disabled={busy}>
                Save temporary hiring
              </button>
            </div>
          </form>
        )}
      </div>
    </section>
  );
}
