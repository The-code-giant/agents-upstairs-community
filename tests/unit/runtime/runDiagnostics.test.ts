import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Registry } from "../../../server/extensions/extensions.ts";
import { ToolReads } from "../../../server/extensions/toolReads.ts";
import { diagnostics } from "../../../server/runtime/runDiagnostics.ts";
import {
  runnerFailure,
  runnerFailureDetails,
  type RunnerFailure,
} from "../../../server/runtime/runnerFailures.ts";

const office = "studio";
const employee = "studio-researcher";
const now = 1_800_000_000_000;

function setup(t: TestContext) {
  t.mock.method(Date, "now", () => now);
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  const runner = new Runner(lab, async () => {
    assert.fail("Diagnostics must not invoke a provider");
  });
  // Use the production SQLite schemas with synthetic, persisted histories.
  const reads = new ToolReads(lab.db, new Registry(lab.db, runner.team));
  t.after(() => reads.drain());
  const work = lab.db.prepare(
    "INSERT INTO work (id,office,event,body) VALUES(?,?,?,?)",
  );
  const tool = lab.db.prepare(
    "INSERT INTO tool_reads (office,run,operation,employee,action,resource,started,state,proof) VALUES(?,?,?,?,?,?,?,?,?)",
  );
  return {
    record(key: string, attempts: object[], state = "Stopped") {
      work.run(
        key,
        office,
        key,
        JSON.stringify({
          employee,
          state,
          attempts,
          output: "fictional unrendered response",
        }),
      );
    },
    tool(key: string, action: string, at: number, state: string) {
      tool.run(
        office,
        key,
        key,
        employee,
        action,
        "fictional resource",
        at,
        state,
        "fixture proof",
      );
    },
    report: () => diagnostics(runner, office, employee),
    unavailable: () => diagnostics(runner, office, "not-an-employee"),
  };
}

const failures: ReadonlyArray<{
  status: string;
  detail?: RunnerFailure;
  failure: RunnerFailure;
  label: RegExp;
  retryable: boolean;
}> = [
  {
    status: "error",
    failure: "provider-error",
    label: /provider rejected the run/,
    retryable: false,
  },
  {
    status: "error",
    detail: "provider-transient",
    failure: "provider-transient",
    label: /temporary failure.*backoff/,
    retryable: true,
  },
  {
    status: "quota",
    failure: "provider-quota",
    label: /provider usage limit.*cooldown/,
    retryable: false,
  },
  {
    status: "auth",
    failure: "sign-in-required",
    label: /Refresh the provider sign-in/,
    retryable: false,
  },
  {
    status: "incompatible",
    failure: "incompatible-cli",
    label: /Update or repair the CLI/,
    retryable: false,
  },
  {
    status: "unsafe",
    failure: "sandbox-denied",
    label: /outside the approved runner policy/,
    retryable: false,
  },
  {
    status: "error",
    detail: "malformed-output",
    failure: "malformed-output",
    label: /could not validate the response/,
    retryable: false,
  },
  {
    status: "error",
    detail: "output-too-long",
    failure: "output-too-long",
    label: /exceeded the deliverable length limit/,
    retryable: true,
  },
  {
    status: "error",
    detail: "invalid-json",
    failure: "invalid-json",
    label: /structured decision could not be parsed/,
    retryable: true,
  },
  {
    status: "timeout",
    failure: "timeout",
    label: /timed out.*backoff/,
    retryable: true,
  },
  {
    status: "unavailable",
    failure: "cli-unavailable",
    label: /could not start the local CLI/,
    retryable: false,
  },
  {
    status: "unknown",
    failure: "process-exit",
    label: /local CLI or host exited/,
    retryable: false,
  },
];

test("each recorded runner failure produces an actionable diagnostic", (t) => {
  const { record, report } = setup(t);
  record(
    "failures",
    failures.map(({ status, failure }, i) => ({
      at: now - i,
      engine: "codex",
      status,
      failure,
      elapsedMs: 17,
      tokens: 0,
    })),
  );
  const { rows, checked } = report();
  assert.equal(checked, now);
  assert.equal(rows.length, failures.length);
  failures.forEach(({ status, detail, failure, label, retryable }, i) => {
    assert.equal(runnerFailure(status, detail), failure);
    assert.equal(runnerFailureDetails(failure)?.retryable, retryable);
    const row = rows[i];
    assert.match(row.result, label, failure);
    assert.deepEqual(
      {
        at: row.at,
        kind: row.kind,
        label: row.label,
        failed: row.failed,
        durationMs: "durationMs" in row ? row.durationMs : undefined,
        tokens: "tokens" in row ? row.tokens : undefined,
      },
      {
        at: now - i,
        kind: "Model",
        label: "Codex",
        failed: true,
        durationMs: 17,
        tokens: 0,
      },
      failure,
    );
  });
  assert.equal(runnerFailure("error", "process-exit"), "process-exit");
  assert.equal(runnerFailure("error", "timeout"), "provider-error");
});

test("diagnostics preserve earlier failures, but block the result of a canceled last attempt", (t) => {
  const { record, report } = setup(t);
  record(
    "canceled",
    [
      {
        at: now - 2,
        engine: "ollama",
        status: "timeout",
        failure: "timeout",
        path: "simulation",
      },
      {
        at: now - 1,
        engine: "lmstudio",
        status: "error",
        failure: "provider-error",
      },
    ],
    "Canceled",
  );
  const { rows } = report();
  assert.equal(rows.length, 2);
  assert.deepEqual(
    rows.map(({ kind, label, result, failed }) => ({
      kind,
      label,
      result,
      failed,
    })),
    [
      {
        kind: "Model",
        label: "LM Studio",
        result: "Canceled · result blocked",
        failed: false,
      },
      {
        kind: "Simulation",
        label: "Ollama",
        result:
          "The provider timed out before a result was accepted. Retry this step with backoff.",
        failed: true,
      },
    ],
  );
});

test("empty, successful, running and unknown attempts have honest non-failure diagnostics", (t) => {
  const { record, report, unavailable } = setup(t);
  assert.deepEqual(report(), { rows: [], checked: now });
  assert.throws(unavailable, /Employee unavailable/);
  for (const value of [undefined, null, "", "other", "toString", {}]) {
    assert.equal(runnerFailureDetails(value), undefined);
  }
  for (const status of ["ok", "running", "canceled", "other", ""]) {
    assert.equal(runnerFailure(status), undefined);
  }
  record("outcomes", [
    { at: now, engine: "antigravity", status: "ok", tokens: 0, elapsedMs: 0 },
    { at: now - 1, engine: "codex", status: "running", delivery: "simulation" },
    { at: now - 2, engine: "ollama", status: "canceled" },
    {
      at: now - 3,
      engine: "fictional engine",
      status: "fictional provider diagnostic",
      failure: "fictional provider diagnostic",
      tokens: -1,
      elapsedMs: -2,
    },
    { at: now - 4, engine: "codex", status: "error" },
    { at: -1, engine: "codex", status: "ok" },
    { at: 8640000000000001, engine: "codex", status: "ok" },
  ]);
  const { rows } = report();
  assert.deepEqual(
    rows.map(({ label, kind, result, failed }) => [
      label,
      kind,
      result,
      failed,
    ]),
    [
      ["Antigravity", "Model", "Response received", false],
      ["Codex", "Simulation", "In progress", false],
      ["Ollama", "Model", "Canceled", false],
      ["Unknown provider", "Model", "Status unknown", false],
      ["Codex", "Model", "Failed", true],
    ],
  );
  assert.ok("tokens" in rows[0] && "durationMs" in rows[0]);
  assert.equal(rows[0].tokens, 0);
  assert.equal(rows[0].durationMs, 0);
  assert.ok("tokens" in rows[3] && "durationMs" in rows[3]);
  assert.equal(rows[3].tokens, undefined);
  assert.equal(rows[3].durationMs, undefined);
  assert.doesNotMatch(
    JSON.stringify(rows),
    /fictional engine|fictional provider diagnostic|fictional unrendered response/,
  );
});

test("tool diagnostics mark only stale waiting reads interrupted at the deadline", (t) => {
  const { tool, record, report } = setup(t);
  tool("recent-reading", "analytics_inspect", now - 14999, "Reading");
  tool("expired-queued", "analytics_report", now - 15000, "Queued");
  tool("expired-reading", "local_checklist", now - 15001, "Reading");
  tool("recent-queued", "pipeline_leads", now - 10, "Queued");
  tool("finished", "local_checklist", now - 20000, "Completed");
  tool("stopped", "analytics_report", now - 20001, "Stopped");
  tool("interrupted", "local_checklist", now - 20002, "Interrupted");
  tool("cancelled", "pipeline_leads", now - 20003, "Cancelled");
  tool("unknown", "fictional action", now - 20004, "fictional state");
  record("most-recent", [{ at: now - 1, engine: "codex", status: "ok" }]);
  const { rows } = report();
  assert.deepEqual(
    rows.map(({ kind, label, result, failed }) => [
      kind,
      label,
      result,
      failed,
    ]),
    [
      ["Model", "Codex", "Response received", false],
      ["Tool", "Pipeline read", "Queued", false],
      ["Tool", "Analytics connection check", "Reading", false],
      ["Tool", "Analytics report", "Interrupted", true],
      ["Tool", "Checklist read", "Interrupted", true],
      ["Tool", "Checklist read", "Completed", false],
      ["Tool", "Analytics report", "Stopped", true],
      ["Tool", "Checklist read", "Interrupted", true],
      ["Tool", "Pipeline read", "Cancelled", false],
      ["Tool", "Other tool", "Status unknown", false],
    ],
  );
  assert.doesNotMatch(
    JSON.stringify(rows),
    /fictional action|fictional state|fictional resource|fixture proof/,
  );
});
