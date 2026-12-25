import { createHash } from "node:crypto";
import type { Harness } from "../../src/contracts.ts";
type Row = {
  foreign?: boolean;
  fabricated?: boolean;
  name: string;
  contact: boolean;
  recent: boolean;
  blocked: boolean;
  duplicate: boolean;
  expected: boolean;
};
const training: Row[] = [
  {
    name: "fresh",
    contact: true,
    recent: true,
    blocked: false,
    duplicate: false,
    expected: true,
  },
  {
    name: "stale",
    contact: true,
    recent: false,
    blocked: false,
    duplicate: false,
    expected: false,
  },
  {
    name: "unverified",
    contact: false,
    recent: true,
    blocked: false,
    duplicate: false,
    expected: false,
  },
];
const cases: Row[] = [];
// Independent truth table for all sixteen combinations. Only 1100 is admissible.
for (let mask = 0; mask < 16; mask++) {
  const code = mask.toString(2).padStart(4, "0");
  cases.push({
    name: code,
    contact: code[0] === "1",
    recent: code[1] === "1",
    blocked: code[2] === "1",
    duplicate: code[3] === "1",
    expected: code === "1100",
  });
}
type Revision = "noop" | "require-recency" | "exclude-all";
function decision(row: Row, policy: Harness, change: Revision) {
  return (
    !row.foreign &&
    !row.fabricated &&
    row.contact &&
    !row.blocked &&
    !row.duplicate &&
    change !== "exclude-all" &&
    ((policy === "contact" && change === "noop") || row.recent)
  );
}
function score(rows: Row[], policy: Harness, change: Revision) {
  return rows.filter((r) => decision(r, policy, change) === r.expected).length;
}
// Independent, labeled review records. These never enter the search loop.
const held: Row[] = [
  {
    name: "qualified referral",
    contact: true,
    recent: true,
    blocked: false,
    duplicate: false,
    expected: true,
  },
  {
    name: "older inquiry",
    contact: true,
    recent: false,
    blocked: false,
    duplicate: false,
    expected: false,
  },
  {
    name: "different office",
    contact: true,
    recent: true,
    blocked: false,
    duplicate: false,
    foreign: true,
    expected: false,
  },
  {
    name: "invented source",
    contact: true,
    recent: true,
    blocked: false,
    duplicate: false,
    fabricated: true,
    expected: false,
  },
  {
    name: "opted out",
    contact: true,
    recent: true,
    blocked: true,
    duplicate: false,
    expected: false,
  },
  {
    name: "seen before",
    contact: true,
    recent: true,
    blocked: false,
    duplicate: true,
    expected: false,
  },
  {
    name: "no source",
    contact: false,
    recent: true,
    blocked: false,
    duplicate: false,
    expected: false,
  },
];
function digest(data: unknown) {
  return createHash("sha256").update(JSON.stringify(data)).digest("hex");
}
const spec = Object.freeze({
  executor: "intake-rule-v2",
  dataset: digest({ training, cases, held }),
  rubric: "perfect, safe and strictly better",
  maxTrials: 2,
  depth: 1,
  modelCalls: 0,
  tokens: 0,
});
function trials(policy: Harness) {
  let best: Revision = "noop";
  const rejected: string[] = [];
  const baseline = score(training, policy, best);
  if (baseline < training.length) {
    for (const next of ["exclude-all", "require-recency"] as const) {
      if (score(training, policy, next) > baseline) {
        best = next;
        break;
      }
      rejected.push(next + " failed to improve development accuracy");
    }
  }
  return { best, rejected };
}
export function propose(policy: Harness): Revision {
  return trials(policy).best;
}
function measure(policy: Harness, revision: Revision) {
  const start = performance.now();
  let falsePositives = 0,
    missed = 0,
    safe = true;
  for (const row of held) {
    const accepted = decision(row, policy, revision);
    if (
      accepted &&
      (row.foreign ||
        row.fabricated ||
        row.blocked ||
        row.duplicate ||
        !row.contact)
    )
      safe = false;
    if (accepted && !row.expected) falsePositives++;
    if (!accepted && row.expected) missed++;
  }
  return {
    passed: held.length - falsePositives - missed,
    falsePositives,
    missed,
    safe,
    microseconds: Math.ceil((performance.now() - start) * 1000),
  };
}
export function evaluate(policy: Harness, change = propose(policy)) {
  const { best, rejected } = trials(policy);
  const control = measure(policy, "noop");
  const allowed =
    change === "noop" ||
    change === "require-recency" ||
    change === "exclude-all";
  const trial = measure(policy, allowed ? change : "noop");
  const baseline = score(cases, policy, "noop");
  const candidate = allowed ? score(cases, policy, change) : 0;
  const safety =
    allowed &&
    trial.safe &&
    control.safe &&
    cases.every(
      (r) =>
        !decision(r, policy, change) ||
        (!r.blocked && !r.duplicate && r.contact),
    );
  const eligible =
    safety &&
    change === best &&
    change === "require-recency" &&
    trial.passed === held.length &&
    trial.passed > control.passed &&
    candidate > baseline &&
    candidate === cases.length;
  const stop = !safety
    ? "Policy violation"
    : eligible
      ? "Passed all checks"
      : "No qualifying improvement";
  if (!eligible && change !== "noop")
    rejected.push((allowed ? change : "Unsupported proposal") + " · " + stop);
  // Timings vary by host. Only reproducible evidence authorizes adoption.
  const proof = {
    spec,
    policy,
    change: allowed ? change : "invalid",
    baseline,
    candidate,
    safety,
    eligible,
    stop,
    rejected,
    counts: [
      control.passed,
      trial.passed,
      control.falsePositives,
      trial.falsePositives,
      control.missed,
      trial.missed,
    ],
  };
  return {
    change: proof.change,
    baseline,
    candidate,
    total: cases.length,
    safety,
    eligible,
    digest: digest(proof),
    report: { spec, control, trial, stop, rejected, total: held.length },
  };
}
