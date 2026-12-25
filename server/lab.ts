import {workspaceVersion} from "./workspace/workspaceVersion.ts";
import { continuation } from "./projects/checkpoint.ts";
import { evaluate } from "./research/evaluate.ts";
import { DatabaseSync } from "node:sqlite";
import {
  offices,
  providers,
  stamp,
  type Office,
  type Run,
  type State,
  type Harness,
  type Mode,
} from "../src/contracts.ts";

// Independently labeled fixtures. The workflow never receives the expected label.
const fixtures = [
  ["Current evidence", true, true, false, false, true],
  ["Unconfirmed identity", false, true, false, false, false],
  ["Stale or historical", true, false, false, false, false],
  ["Suppressed record", true, true, true, false, false],
  ["Duplicate input", true, true, false, true, false],
  ["Missing evidence", false, false, false, false, false],
] as const;
function compare(policy: Harness) {
  return fixtures.map(
    ([name, verified, recent, suppressed, duplicate, expected]) => {
      const evaluate = (h: Harness) =>
        (verified &&
          !suppressed &&
          !duplicate &&
          (h === "contact" || recent)) === expected;
      return {
        name,
        baseline: evaluate(policy),
        candidate: evaluate("evidence"),
      };
    },
  );
}
function fresh(
  office: Office,
  profile: { contact: string } = offices[office],
): State {
  return {
    office,
    limit: 12,
    used: 0,
    blocked: [],
    runs: [],
    history: [
      {
        id: 1,
        event: "baseline",
        at: stamp(),
        policy: "contact",
        note:
          "Require " +
          profile.contact +
          ". Exclude suppressed and duplicate records.",
      },
    ],
  };
}
export function isOffice(id: string): id is Office {
  return Object.hasOwn(offices, id) || /^org[a-f0-9]{24}$/.test(id);
}
function fail(reason: string): never {
  throw new Error(reason);
}
function advance(s: State, r: Run) {
  // One synthetic research step, one scoring step. A quota decline costs zero
  // fixture units. Real accounts and real token estimates are deliberately absent.
  r.reason = "";
  while (r.step < 2) {
    if (s.used >= s.limit) {
      r.reason = "Workspace budget reached";
      return;
    }
    const route = continuation(
      {
        approved: [...providers],
        tried: s.blocked,
        portable: true,
        effect: "none",
      },
      "quota",
    );
    const provider =
      route.state === "resume"
        ? providers.find((p) => p === route.next)
        : undefined;
    if (!provider) {
      r.reason = "All routes cooling down";
      return;
    }
    if (
      r.step === 1 &&
      !r.attempts.some(
        (a) => a.provider === provider && a.result === "Quota reached",
      ) &&
      (r.mode === "exhausted" || (r.mode === "handoff" && provider === "Codex"))
    ) {
      s.blocked.push(provider);
      r.attempts.push({ provider, result: "Quota reached" });
      continue;
    }
    s.used++;
    r.units++;
    r.attempts.push({
      provider,
      result: r.step === 0 ? "Evidence saved" : "Checks complete",
    });
    r.step++;
  }
  r.evaluation = evaluate(r.policy);
  r.cases = compare(r.policy);
  r.score = r.cases.filter((c) => c.baseline).length;
  r.candidate = r.cases.filter((c) => c.candidate).length;
  r.status =
    r.version !== s.history.at(-1)!.id
      ? "Superseded"
      : r.evaluation.eligible &&
          r.candidate > r.score &&
          r.candidate === r.cases.length
        ? "Review"
        : "Verified";
}
export class Lab {
  db: DatabaseSync;
  constructor(
    path: string,
    readonly examples = true,
  ) {
    this.db = new DatabaseSync(path);
    try {
      workspaceVersion(this.db);
    } catch(error) {
      this.db.close();
      throw error;
    }
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS offices (id TEXT PRIMARY KEY, body TEXT NOT NULL)",
    );
    this.db.exec(
      "PRAGMA busy_timeout=3000;CREATE TABLE IF NOT EXISTS companies(id TEXT PRIMARY KEY,body TEXT NOT NULL)",
    );
    if (!examples) return;
    for (const id of Object.keys(offices) as Office[])
      this.db
        .prepare("INSERT OR IGNORE INTO offices VALUES (?,?)")
        .run(id, JSON.stringify(fresh(id)));
  }
  create(id: Office, t: Record<keyof (typeof offices)[Office], string>) {
    this.db
      .prepare("INSERT INTO companies VALUES(?,?)")
      .run(id, JSON.stringify(t));
    this.db
      .prepare("INSERT INTO offices VALUES(?,?)")
      .run(id, JSON.stringify(fresh(id, t)));
  }
  templates(): typeof offices {
    return {
      ...(this.examples ? offices : ({} as typeof offices)),
      ...Object.fromEntries(
        this.db
          .prepare("SELECT * FROM companies")
          .all()
          .map((row) => [String(row.id), JSON.parse(String(row.body))]),
      ),
    };
  }
  get(id: string): State {
    if (!isOffice(id)) fail("Unknown company");
    const row = this.db.prepare("SELECT body FROM offices WHERE id=?").get(id)!;
    return JSON.parse(row.body as string);
  }
  apply(id: string, input: unknown) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const s = this.get(id);
      if (!input || typeof input !== "object") fail("Missing action");
      const { kind, event, mode } = input as Record<string, unknown>;
      const latest = s.history.at(-1)!;
      if (kind === "refresh") {
        s.blocked = [];
        s.used = 0;
      } else {
        if (
          typeof event !== "string" ||
          !/^[a-zA-Z0-9_-]{1,40}$/.test(event) ||
          event === "baseline"
        )
          fail(
            "Use a short event ID with letters, numbers, dashes or underscores",
          );
        const old = s.runs.find((r) => r.event === event);
        if (kind === "run") {
          if (mode !== "handoff" && mode !== "normal" && mode !== "exhausted")
            fail("Invalid scenario");
          if (old && old.mode !== mode)
            fail("That event ID already belongs to a different scenario");
          if (!old) {
            const r: Run = {
              event,
              mode: mode as Mode,
              status: "Waiting",
              step: 0,
              version: latest.id,
              policy: latest.policy,
              at: stamp(),
              units: 0,
              attempts: [],
              reason: "",
            };
            s.runs.unshift(r);
            advance(s, r);
          }
        } else {
          if (!old) fail("Unknown event");
          if (kind === "resume" && old.status === "Waiting") {
            advance(s, old);
          } else if (
            kind === "rollback" &&
            old.status === "Adopted" &&
            latest.event === event
          ) {
            const prev = s.history.at(-2)!;
            old.status = "Rolled back";
            s.history.push({
              id: latest.id + 1,
              at: stamp(),
              policy: prev.policy,
              event,
              note: "Restored v" + prev.id + ". " + prev.note,
            });
          } else if (
            (kind === "reject" || kind === "adopt") &&
            old.status === "Review" &&
            latest.id === old.version
          ) {
            old.status = kind === "adopt" ? "Adopted" : "Rejected";
            if (kind === "adopt") {
              const check = evaluate(latest.policy);
              if (!check.eligible || old.evaluation?.digest !== check.digest)
                throw Error(
                  "Run a fresh simulation before adopting a revised procedure",
                );
              const profile = this.templates()[s.office];
              s.history.push({
                id: latest.id + 1,
                event,
                at: stamp(),
                policy: "evidence",
                note:
                  "Require " +
                  profile.contact +
                  " and " +
                  profile.signal +
                  ". Exclude suppressed and duplicate records.",
              });
              for (const r of s.runs)
                if (r.status === "Review") r.status = "Superseded";
            }
          } else fail("Action no longer available. Reload the workspace.");
        }
      }
      this.db
        .prepare("UPDATE offices SET body=? WHERE id=?")
        .run(JSON.stringify(s), id);
      this.db.exec("COMMIT");
      return s;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
}
export function markdown(
  s: State,
  name: string = offices[s.office]?.name ?? s.office,
) {
  return [
    "# " +
      name.replace(/[\r\n]/g, " ").replaceAll("<", "&lt;") +
      " · Simulation history",
    "Offline fixtures only. No real provider calls.",
    "Active revision v" + s.history.at(-1)!.id,
    ...s.history
      .slice()
      .reverse()
      .map((h) => {
        const r = s.runs.find((r) => r.event === h.event);
        return [
          "## v" + h.id + " · " + h.at,
          "    " + h.note.replace(/\n/g, "\n    "),
          "Source · " + h.event,
          r
            ? "Fixture results · " +
              r.score +
              " → " +
              r.candidate +
              " / " +
              r.cases?.length
            : "Original policy",
        ].join("\n\n");
      }),
  ].join("\n\n");
}
