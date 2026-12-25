import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { DatabaseSync } from "node:sqlite";
import type { Office } from "../../src/contracts.ts";
import { candidateRows } from "../prospects/prospects.ts";

import { clean, criteria } from "../../src/operations/signalRules.ts";
const uuid = z.string().uuid();
const command = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("view"), id: uuid.optional() }),
  z.strictObject({
    kind: z.literal("save"),
    prior: z.strictObject({ id: uuid, revision: uuid }).nullable(),
    criteria,
    confirm: z.literal(true),
  }),
  z.strictObject({
    kind: z.literal("record"),
    id: uuid,
    digest: z.string().regex(/^[a-f0-9]{64}$/),
    confirm: z.literal(true),
  }),
  z.strictObject({ kind: z.literal("history"), id: uuid, snapshot: uuid }),
  z.strictObject({
    kind: z.literal("archive"),
    confirm: z.literal(true),
    id: uuid,
    revision: uuid,
  }),
]);
export type Criteria = z.infer<typeof criteria>;
type List = {
  id: string;
  revision: string;
  criteria: Criteria;
  archived: boolean;
};
type Row = ReturnType<typeof candidateRows>[number];
const hash = (obj: unknown) =>
  createHash("sha256").update(JSON.stringify(obj)).digest("hex");
const includes = (haystack: string, needle: string) =>
  (" " + clean(haystack) + " ").includes(" " + clean(needle) + " ");
export function evaluateList(criteria: Criteria, rows: Row[], today: string) {
  const enabled = criteria.rules.filter((r) => r.enabled);
  const matches = [],
    held = [];
  for (const row of rows) {
    const { domain, signal, role, source, observed } = row;
    const url = URL.parse(source);
    const host = url?.hostname.toLowerCase(),
      business = domain.toLowerCase();
    const age = (Date.parse(today) - Date.parse(observed)) / 86400000;
    const hits = enabled.filter(
      (r) => includes(signal, r.phrase) && age >= 0 && age <= r.days,
    );
    let reason = "";
    if (row.history !== "clear") reason = "History · " + row.history;
    else if (row.sale.decision === "Pass") reason = "Passed in Sales";
    else if (!row.matches || !row.verified) reason = "Check fit and role";
    else if (
      !url ||
      url.protocol !== "https:" ||
      !host ||
      url.username ||
      url.password ||
      url.port ||
      !business ||
      (host !== business && !host.endsWith("." + business))
    )
      reason = "Source outside business domain";
    else if (!Number.isFinite(age) || age < 0 || age > 30)
      reason = "Outside 30-day evidence window";
    else if (criteria.role && !includes(role, criteria.role))
      reason = "Different role";
    else if (!enabled.length) reason = "All signals off";
    else if (
      !hits.length ||
      (criteria.match === "all" && hits.length !== enabled.length)
    )
      reason = enabled.some((r) => includes(signal, r.phrase) && age > r.days)
        ? "Signal expired"
        : "Missing required phrase";
    if (reason) held.push({ domain, reason });
    else
      matches.push({
        domain,
        signal,
        role,
        source,
        observed,
        hits: hits.map((r) => r.phrase),
        pin: hash({ domain, signal, role, source, observed }),
      });
  }
  return { matches, held };
}
type Review = {
  id: string;
  at: number;
  criteria: Criteria;
  members: ReturnType<typeof evaluateList>["matches"];
};
export class ListError extends Error {}
export class SalesLists {
  constructor(private db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS prospect_lists(office TEXT,id TEXT,body TEXT,PRIMARY KEY(office,id));
 CREATE TABLE IF NOT EXISTS prospect_reviews(office TEXT,list TEXT,id TEXT,at INTEGER,signature TEXT,body TEXT,PRIMARY KEY(office,list,id),UNIQUE(office,list,signature))`);
  }
  run(o: Office, input: unknown) {
    const cmd = command.parse(input),
      db = this.db;
    db.exec("BEGIN IMMEDIATE");
    try {
      if (!db.prepare("SELECT 1 FROM sales_grant WHERE office=?").get(o)) {
        if (cmd.kind !== "view") throw Error();
        db.exec("COMMIT");
        return null;
      }
      const lists = db
        .prepare(
          "SELECT body FROM prospect_lists WHERE office=? ORDER BY rowid DESC",
        )
        .all(o)
        .map((x) => JSON.parse(String(x.body)) as List);
      let id = cmd.kind === "save" ? cmd.prior?.id : cmd.id;
      let list = id
        ? lists.find((l) => l.id === id)
        : cmd.kind === "view"
          ? (lists.find((l) => !l.archived) ?? lists[0])
          : undefined;
      if (id && !list) throw Error();
      if (cmd.kind === "save" || cmd.kind === "archive") {
        if (
          list?.archived ||
          list?.revision !==
            (cmd.kind === "save" ? cmd.prior?.revision : cmd.revision)
        )
          throw new ListError(
            "Rules changed. Reload the saved rules before editing.",
          );
        const values = cmd.kind === "save" ? cmd.criteria : list!.criteria;
        if (
          cmd.kind === "save" &&
          lists.some(
            (l) =>
              l.id !== id &&
              !l.archived &&
              clean(l.criteria.name) === clean(values.name),
          )
        )
          throw new ListError(
            "Choose another list name. This name is already in use.",
          );
        if (
          new Set(values.rules.map((r) => clean(r.phrase))).size !==
          values.rules.length
        )
          throw new ListError("Remove repeated signal phrases before saving.");
        const updated: List = {
          criteria: values,
          id: id ?? randomUUID(),
          revision: randomUUID(),
          archived: cmd.kind === "archive",
        };
        db.prepare("INSERT OR REPLACE INTO prospect_lists VALUES(?,?,?)").run(
          o,
          updated.id,
          JSON.stringify(updated),
        );
        if (list) lists.splice(lists.indexOf(list), 1);
        lists.unshift(updated);
        list = updated;
      }
      const at = Date.now(),
        day = new Date(at).toISOString().slice(0, 10);
      const live =
        list && !list.archived
          ? evaluateList(list.criteria, candidateRows(db, o), day)
          : { matches: [], held: [] };
      const digest = hash([o, list?.id, list?.revision, day, live.matches]);
      if (cmd.kind === "record") {
        if (
          !list ||
          list.archived ||
          cmd.digest !== digest ||
          !live.matches.length
        )
          throw new ListError(
            "The matching businesses, rules or evidence changed. Refresh matches before recording your review.",
          );
        if (
          db
            .prepare(
              "SELECT 1 FROM prospect_reviews WHERE office=? AND list=? AND signature=?",
            )
            .get(o, list.id, digest)
        )
          throw new ListError(
            "These matches were already recorded. Refresh matches to see the saved review.",
          );
        const review: Review = {
          id: randomUUID(),
          at,
          criteria: list.criteria,
          members: live.matches,
        };
        db.prepare("INSERT INTO prospect_reviews VALUES(?,?,?,?,?,?)").run(
          o,
          list.id,
          review.id,
          at,
          digest,
          JSON.stringify(review),
        );
      }
      const history = list
        ? db
            .prepare(
              "SELECT id,at,signature,json_array_length(body,'$.members') n FROM prospect_reviews WHERE office=? AND list=? ORDER BY rowid DESC",
            )
            .all(o, list.id)
            .map((x) => ({
              id: String(x.id),
              at: Number(x.at),
              count: Number(x.n),
              same: x.signature === digest,
            }))
        : [];
      const selected = cmd.kind === "history" ? cmd.snapshot : history[0]?.id;
      let review: Review | null = null;
      if (selected && list) {
        const item = db
          .prepare(
            "SELECT body FROM prospect_reviews WHERE office=? AND list=? AND id=?",
          )
          .get(o, list.id, selected);
        if (!item) throw Error();
        review = JSON.parse(String(item.body));
      }
      db.exec("COMMIT");
      return { lists, list: list ?? null, live, digest, at, history, review };
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
}
