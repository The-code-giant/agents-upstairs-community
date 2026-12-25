import { WorkflowAssignment } from "./WorkflowAssignment";
import { WorkflowHours } from "./WorkflowHours";
import type { walkthrough } from "../../server/templates/walkthrough";
import { MissionDesk } from "./MissionDesk";
import { Catalog } from "../extensions/Catalog";
import sample from "../../sdk/example.json";
import { useEffect, useState, useRef } from "react";
import { api } from "../api";
import type { Office } from "../contracts";
import type { Host } from "../../server/operations/workflows";
import type { inspect } from "../../sdk/workflows/workflow";
export function Workflows({ office }: { office: Office }) {
  const [demo, show] = useState<Awaited<ReturnType<typeof walkthrough>>>();
  const [v, set] = useState<ReturnType<Host["view"]>>(),
    [err, warn] = useState(""),
    [bundle, file] = useState<unknown>(),
    [review, preview] = useState<ReturnType<typeof inspect>>();
  async function call(body?: object) {
    const r = await api(
      "/api/" + office + "/workflows",
      body
        ? {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }
        : {},
    );
    if (!r.ok) throw Error(await r.text());
    return r.json();
  }
  const writing = useRef(false);
  const seq = useRef(0);
  async function load(body?: object) {
    if (writing.current) return false;
    if (body) writing.current = true;
    const request = ++seq.current;
    try {
      const result = await call(body);
      if (request !== seq.current) return false;
      set(result);
      if (body) {
        preview(undefined);
        warn("");
      }
      return true;
    } catch (e) {
      if (request === seq.current) warn(String(e));
      return false;
    } finally {
      if (body) writing.current = false;
    }
  }
  useEffect(() => {
    void load();
    const t = setInterval(
      () => void load(),
      v?.missions.some((m) => ["Running", "Queued"].includes(m.state))
        ? 1500
        : 10000,
    );
    return () => clearInterval(t);
  }, [
    office,
    v?.missions.some((m) => ["Running", "Queued"].includes(m.state)),
  ]);
  return (
    <section className="panel">
      <div className="top">
        <h2>Workflows</h2>
        <small>Codex only · Internal work</small>
      </div>
      {err && (
        <p className="notice" role="alert">
          {err}
        </p>
      )}
      {!review && (
        <div className="demoBar">
          <button
            className="btn"
            onClick={async () => {
              try {
                show(demo ? undefined : await call({ kind: "demo" }));
              } catch (e) {
                warn(String(e));
              }
            }}
          >
            {demo ? "Close walkthrough" : "Try an offline mission"}
          </button>
          <small>Isolated example · scripted answers · zero tokens</small>
          {demo && (
            <section aria-label="Mission walkthrough">
              <h3>{demo.objective}</h3>
              <p>Company memory · {demo.policy}</p>
              <div className="plugin-grid">
                {demo.steps.map((s) => (
                  <div key={s.title}>
                    <small>{s.employee}</small>
                    <strong>{s.title}</strong>
                    <p>{s.output}</p>
                    <p>{s.next}</p>
                  </div>
                ))}
              </div>
              <p>Ready for review. Nothing was ordered or saved.</p>
            </section>
          )}
        </div>
      )}
      {v && !review && <WorkflowHours hours={v.hours} load={load} />}
      {v && !review && (
        <MissionDesk
          office={office}
          v={v}
          call={call}
          load={load}
          warn={warn}
        />
      )}
      {!review &&
        v?.grants.map((g) => (
          <article key={g.generation}>
            <div className="job">
              <strong>
                {g.spec.title} · {g.spec.version}
              </strong>
              <button
                className="btn"
                onClick={() => {
                  if (confirm("Revoke and stop unfinished tasks?"))
                    void load({
                      kind: "remove",
                      generation: g.generation,
                    }).then((removed) => {
                      if (removed)
                        sessionStorage.removeItem(
                          "workflow-text:" + office + ":" + g.generation,
                        );
                    });
                }}
              >
                Revoke
              </button>
            </div>
            {g.spec.steps.map((s, i) => (
              <p key={i}>
                {i + 1}. {s.title} →{" "}
                {v.people.find((p) => p.id === g.employees[i])?.name ??
                  "Inactive"}
              </p>
            ))}
            {g.spec.trigger === "manual" ? (
              <WorkflowAssignment {...{ office, v, call, load }} grant={g} />
            ) : (
              <small>
                {g.spec.event
                  ? "Signed event · " +
                    g.spec.event.topic +
                    " · " +
                    office +
                    " · " +
                    g.generation
                  : "Runs on future changes to pipeline totals."}
              </small>
            )}
          </article>
        ))}
      {!review && (
        <Catalog
          choose={async (b) => {
            try {
              const p = await call({ kind: "inspect", bundle: b });
              file(b);
              preview(p);
              warn("");
            } catch (e) {
              warn(String(e));
            }
          }}
        />
      )}
      {review && (
        <button className="btn" onClick={() => preview(undefined)}>
          Back to catalog
        </button>
      )}
      <article>
        <p>
          Install a workflow and assign each step. The manager passes verified
          results to the next employee. Confirm the publisher fingerprint
          independently.
        </p>
        <button
          className="btn"
          onClick={async () => {
            try {
              file(sample);
              preview(await call({ kind: "inspect", bundle: sample }));
              warn("");
            } catch (e) {
              warn(String(e));
            }
          }}
        >
          Explore example workflow
        </button>
        <label className="skillfile">
          Preview signed workflow
          <input
            type="file"
            accept=".json"
            onChange={async (e) => {
              preview(undefined);
              const f = e.target.files?.[0];
              if (!f) return;
              try {
                if (f.size > 12000) throw Error("Maximum 12 KB");
                const data = JSON.parse(await f.text());
                file(data);
                preview(await call({ kind: "inspect", bundle: data }));
                warn("");
              } catch (e) {
                warn(String(e));
              }
            }}
          />
        </label>
      </article>
      {review && (
        <article>
          <h3>
            {review.spec.title} · v{review.spec.version}
          </h3>
          <pre className="prompt">
            {review.slug} · {review.publisherKey}
          </pre>
          <p>
            Internal preparation only. No plugin network access. Trigger ·{" "}
            {review.spec.trigger}
          </p>
          <form
            key={review.hash}
            onSubmit={(e) => {
              e.preventDefault();
              const form = new FormData(e.currentTarget);
              if (
                confirm(
                  review.spec.trigger === "manual"
                    ? "Install this workflow and assign the selected employees? Starting work requires a separate approval."
                    : "Trust this publisher and grant access? Automatic triggers consume Codex capacity on future changes.",
                )
              )
                void load({
                  kind: "install",
                  bundle,
                  pin: review.publisherKey,
                  connector: form.get("connector"),
                  employees: form.getAll("employee"),
                  confirm: true,
                });
            }}
          >
            {review.spec.event && (
              <label>
                Connector public key · {review.spec.event.topic} ·{" "}
                {review.spec.event.fields.join(", ")}
                <textarea
                  name="connector"
                  maxLength={150}
                  required
                  placeholder="Ed25519 public key in PEM format"
                />
              </label>
            )}
            {review.spec.steps.map((step, i) => (
              <label key={i} className="skillfile">
                {step.title} · {step.instruction} · Required text ·{" "}
                {step.required.join(", ")}
                <select name="employee" required>
                  {v?.people.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                  {v?.allowHiring && (
                    <option value="@specialist">
                      Manager · hire or reuse {step.title} specialist
                    </option>
                  )}
                </select>
              </label>
            ))}
            <p>
              {v?.allowHiring
                ? "Specialists use researcher permissions and occupy a team seat until retired."
                : "Enable manager hiring in Team to recruit specialists for these steps."}
            </p>
            <button className="primary">Trust and install</button>
          </form>
        </article>
      )}
    </section>
  );
}
