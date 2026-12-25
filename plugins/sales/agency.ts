import { z } from "zod";
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Office } from "../../src/contracts.ts";
import { assess, type Candidate } from "../prospects/prospects.ts";
const transitions = {
  Review: ["Inquiry", "Pass"],
  Inquiry: ["Discovery", "Lost"],
  Discovery: ["Proposal", "Lost"],
  Proposal: ["Contract", "Lost"],
  Contract: ["Won", "Lost"],
  Won: ["Delivery"],
  Lost: [],
  Delivery: [],
  Pass: [],
} as const;
type Stage = keyof typeof transitions;
type RecordItem = {
  name: string;
  evidence: Candidate;
  consent: boolean;
  stage: Stage;
  estimate?: number;
  meeting: boolean;
  shortlisted: boolean;
};
const command = z.discriminatedUnion("action", [
  z.strictObject({ kind: z.literal("practice"), action: z.literal("open") }),
  z.strictObject({ kind: z.literal("practice"), action: z.literal("start") }),
  z.strictObject({
    kind: z.literal("practice"),
    action: z.literal("move"),
    revision: z.uuid(),
    domain: z.hostname(),
    next: z.string().max(20),
    estimate: z.number().int().min(0).max(10000000).optional(),
  }),
]);
function samples(): RecordItem[] {
  return [
    "Birch Dental",
    "Owl Dental",
    "Maple Dental",
    "Fern Dental",
    "Lily Dental",
    "Peak Dental",
    "Park Dental",
    "Oak Dental",
    "Summit Dental",
    "Cove Books",
  ].map((name, i) => {
    const domain = name.toLowerCase().replace(" ", "-") + ".invalid";
    return {
      name,
      stage: "Review",
      consent: i !== 7,
      meeting: false,
      shortlisted: false,
      evidence: {
        domain,
        profile:
          "Independent dental offices opening a second location in Metro Vancouver",
        signal:
          i === 9
            ? "New bookstore opening"
            : i === 1
              ? "Added a clinic without online booking"
              : "Second location announced",
        observed: new Date(Date.now() - (i === 8 ? 50 : i + 1) * 86400000)
          .toISOString()
          .slice(0, 10),
        source: "https://" + domain + (i === 0 ? "/inquiry-form" : "/news"),
        role: i === 6 ? "Unconfirmed" : "Practice manager",
        verified: i !== 6,
        matches: i !== 9,
        history:
          (
            [
              "clear",
              "clear",
              "suppressed",
              "replied",
              "contacted",
              "unknown",
            ] as const
          )[i] ?? "clear",
      },
    };
  });
}
function present(row: RecordItem) {
  const reason = !row.consent ? "Hold · consent missing" : assess(row.evidence);
  const options: readonly string[] = transitions[row.stage];
  return {
    ...row,
    reason,
    options:
      row.stage === "Review" && reason !== "Ready for review"
        ? ["Pass"]
        : options,
  };
}
export function practice(db: DatabaseSync, office: Office, raw: unknown) {
  const cmd = command.parse(raw);
  if (!db.prepare("SELECT 1 FROM sales_grant WHERE office=?").get(office))
    throw Error("Enable research");
  db.exec(
    "CREATE TABLE IF NOT EXISTS agency_practice(office TEXT PRIMARY KEY,revision TEXT,body TEXT)",
  );
  const saved = db
    .prepare("SELECT * FROM agency_practice WHERE office=?")
    .get(office);
  let revision = String(saved?.revision ?? "");
  let rows: RecordItem[] = saved ? JSON.parse(String(saved.body)) : [];
  if (cmd.action === "start" && !saved) {
    rows = samples();
    revision = randomUUID();
    db.prepare("INSERT INTO agency_practice VALUES(?,?,?)").run(
      office,
      revision,
      JSON.stringify(rows),
    );
  }
  if (cmd.action === "move") {
    const row = rows.find((x) => x.evidence.domain === cmd.domain);
    if (
      !row ||
      cmd.revision !== revision ||
      !present(row).options.includes(cmd.next)
    )
      throw Error("Review the current stage");
    if (cmd.estimate !== undefined && cmd.next !== "Proposal")
      throw Error("Value requires qualification");
    if (cmd.next === "Inquiry") row.shortlisted = true;
    if (cmd.next === "Discovery") row.meeting = true;
    if (cmd.next === "Proposal") row.estimate = cmd.estimate;
    row.stage = cmd.next as Stage;
    revision = randomUUID();
    if (
      !db
        .prepare(
          "UPDATE agency_practice SET revision=?,body=? WHERE office=? AND revision=?",
        )
        .run(revision, JSON.stringify(rows), office, cmd.revision).changes
    )
      throw Error("Review the current stage");
  }
  const qualified = rows.filter((x) =>
    ["Proposal", "Contract", "Won", "Delivery"].includes(x.stage),
  );
  return {
    revision,
    rows: rows.map(present),
    shortlisted: rows.filter((x) => x.shortlisted).length,
    meetings: rows.filter((x) => x.meeting).length,
    unknown: qualified.filter((x) => x.estimate === undefined).length,
    value: qualified.some((x) => x.estimate !== undefined)
      ? qualified.reduce((sum, x) => sum + (x.estimate ?? 0), 0)
      : null,
  };
}
