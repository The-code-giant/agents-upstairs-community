import { useEffect, useRef, useState } from "react";
import type { ReportPacks } from "../../server/reports/reportPacks";
import type { Office } from "../contracts";
import type { inspectReport } from "../../sdk/reports/report";
import "./reportPack.css";
type Info = ReturnType<typeof inspectReport>;
type View = ReturnType<ReportPacks["view"]>;
const labels = { records: "Leads", due: "Due now", missing: "No next date" };
function Card({
  info,
  counts = info.trial,
  heading = "Fictional pipeline · Practice draft",
}: {
  info: Info;
  counts?: Info["trial"];
  heading?: string;
}) {
  return (
    <section className="reportPreview">
      <small>{heading}</small>
      <h3>{info.spec.title}</h3>
      <dl>
        {info.spec.columns.map((key) => (
          <div key={key}>
            <dt>{labels[key]}</dt>
            <dd>{counts[key]}</dd>
          </div>
        ))}
      </dl>
      {info.spec.columns.includes("due") && counts.due > 0 && (
        <p>Review overdue next steps before planning any follow-up.</p>
      )}
    </section>
  );
}
export function ReportPack({
  office,
  data,
  people,
  chosen,
  request,
  busy,
  run,
  update,
}: {
  office: Office;
  data: View;
  people: { id: string; name: string }[];
  chosen?: string;
  request: (i: object) => Promise<any>;
  busy: boolean;
  run: (fn: () => Promise<void>) => Promise<void>;
  update: (v: any) => void;
}) {
  const panel = useRef<HTMLDetailsElement>(null);
  const [draft, set] = useState<{ file: unknown; info: Info }>();
  const [trusted, trust] = useState(""),
    [error, warn] = useState("");
  const [approval, review] = useState<ReturnType<ReportPacks["review"]>>();
  const [result, show] = useState<Awaited<ReturnType<ReportPacks["read"]>>>();
  const [remove, confirm] = useState(false);
  useEffect(() => {
    if (sessionStorage.getItem("open-report") === office && panel.current) {
      sessionStorage.removeItem("open-report");
      panel.current.open = true;
      panel.current.querySelector("summary")?.focus();
    }
  }, [office]);
  const employee = data?.employee ?? chosen;
  const member = people.find((p) => p.id === employee);
  const call = (input: object) => request({ kind: "reportPack", input });
  function task(fn: () => Promise<void>) {
    void run(async () => {
      warn("");
      confirm(false);
      try {
        await fn();
      } catch (e) {
        warn(e instanceof Error ? e.message : "Reload and review the report.");
      }
    });
  }
  function preview(source?: File) {
    task(async () => {
      set(undefined);
      trust("");
      review(undefined);
      show(undefined);
      let file: unknown = "starter";
      if (source) {
        if (source.size > 8192)
          throw Error("Choose a signed JSON file under 8 KB.");
        try {
          file = JSON.parse(await source.text());
        } catch {
          throw Error("Choose a valid report JSON file.");
        }
      }
      set({ file, info: await call({ op: "trial", file }) });
    });
  }
  function apply(op: string) {
    task(async () => {
      const input =
        op === "install" && draft
          ? {
              file: draft.file,
              digest: draft.info.digest,
              publisher: draft.file === "starter" ? "Built in" : trusted.trim(),
              employee,
            }
          : {};
      update(await call({ op, revision: data?.revision, ...input }));
      set(undefined);
      trust("");
      review(undefined);
      show(undefined);
    });
  }
  return (
    <details className="readHistory weeklyPack" ref={panel}>
      <summary>
        Weekly sales review ·{" "}
        {data ? (data.enabled ? "Enabled" : "Off") : "Try a report"}
      </summary>
      <p>
        See which leads need a next step. Try fictional data first. No AI runs,
        email or scheduled work.
      </p>
      {error && <p role="alert">{error}</p>}
      <fieldset disabled={busy}>
        <div className="packActions">
          {!data && (
            <button className="btn" onClick={() => preview()}>
              Try weekly report
            </button>
          )}
          {(!data || (data.active && data.signedFile)) && (
            <label>
              {data ? "Preview signed update" : "Open signed report"}
              <input
                type="file"
                accept=".json"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (f) preview(f);
                }}
              />
            </label>
          )}
        </div>
        {draft && (
          <>
            <Card info={draft.info} />
            <p>
              {draft.info.spec.id} · v{draft.info.spec.version} ·{" "}
              {draft.info.publisher === "Built in" ? "Built in" : "Signed file"}
            </p>
            <p>
              Requires CRM pipeline summary 1.0.0 for real counts. Friday
              routine stays off. Installation grants no access.
            </p>
            {member ? (
              <p>
                Assigned to {member.name}.{" "}
                {data
                  ? "This replaces the report and pauses it. Only the current version is kept for rollback."
                  : "Change the specialist at the top of Extensions."}
              </p>
            ) : (
              <a href={"/workspace/" + office + "/team"}>
                Add a specialist in Team
              </a>
            )}
            {draft.file !== "starter" && (
              <label>
                Publisher fingerprint from a trusted source
                <input
                  type="text"
                  value={trusted}
                  onChange={(e) => trust(e.target.value)}
                />
              </label>
            )}
            <details>
              <summary>Check report identity</summary>
              <p>Publisher · {draft.info.publisher}</p>
              <p>SHA-256 · {draft.info.digest}</p>
            </details>
            <div className="packActions">
              <button
                className="hot"
                disabled={
                  !member || (draft.file !== "starter" && !trusted.trim())
                }
                onClick={() => apply("install")}
              >
                {data ? "Update and pause" : "Install report disabled"}
              </button>
              <button className="btn" onClick={() => set(undefined)}>
                Cancel preview
              </button>
            </div>
          </>
        )}
        {data && !draft && (
          <>
            <h3>
              {data.info.spec.title} · v{data.info.spec.version}
            </h3>
            <p>
              {member?.name ?? "Former specialist"} · Friday routine off ·{" "}
              {data.status}
            </p>
            {data.signedFile && (
              <a
                className="btn"
                download={data.info.spec.id + ".json"}
                href={
                  "data:application/json;charset=utf-8," +
                  encodeURIComponent(data.signedFile)
                }
              >
                Save signed report
              </a>
            )}
            {!data.signedFile && (
              <small>
                Remove the built-in report before importing a different one.
              </small>
            )}
            {data.enabled && data.active && <Card info={data.info} />}
            {data.resource && data.enabled && (
              <>
                <p>
                  Read up to 100 leads from {data.resource.business} at{" "}
                  {data.resource.origin}. Only counts appear in this draft.
                </p>
                {approval?.revision === data.revision ? (
                  <>
                    <p>
                      One read from {approval.business} at {approval.origin}.
                      Expires at{" "}
                      {new Date(approval.expires).toLocaleTimeString()}.
                    </p>
                    <button
                      className="hot"
                      onClick={() =>
                        task(async () => {
                          review(undefined);
                          show(
                            await call({ op: "read", ticket: approval.ticket }),
                          );
                        })
                      }
                    >
                      Approve one CRM read
                    </button>
                    <button className="btn" onClick={() => review(undefined)}>
                      Cancel read
                    </button>
                  </>
                ) : (
                  <button
                    className="btn"
                    onClick={() =>
                      task(async () => {
                        show(undefined);
                        review(
                          await call({ op: "review", revision: data.revision }),
                        );
                      })
                    }
                  >
                    Review one CRM read
                  </button>
                )}
                {result?.revision === data.revision && (
                  <Card
                    info={data.info}
                    counts={result.counts}
                    heading={
                      result.business +
                      " · Draft · " +
                      new Date(result.at).toLocaleString()
                    }
                  />
                )}
              </>
            )}
            <div className="packActions">
              <button
                className="btn"
                disabled={!data.active && !data.enabled}
                onClick={() => apply(data.enabled ? "disable" : "enable")}
              >
                {data.enabled ? "Disable report" : "Enable report"}
              </button>
              {data.previous && (
                <button className="btn" onClick={() => apply("rollback")}>
                  Restore v{data.previous} disabled
                </button>
              )}
              <button className="btn" onClick={() => confirm(true)}>
                Remove report
              </button>
            </div>
            {remove && (
              <>
                <p>
                  Delete this report and its rollback copy? The publisher pin,
                  change log and separate CRM permissions remain.
                </p>
                <button className="btn" onClick={() => apply("remove")}>
                  Confirm report removal
                </button>
                <button className="btn" onClick={() => confirm(false)}>
                  Keep report
                </button>
              </>
            )}
          </>
        )}
      </fieldset>
    </details>
  );
}
