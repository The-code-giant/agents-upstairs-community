import { z } from "zod";
import { createHash } from "node:crypto";
import type { Runner } from "../../server/runtime/runner.ts";
import { offices, type Office } from "../../src/contracts.ts";
const form = z
  .object({
    event: z.string().regex(/^[A-Za-z0-9_-]{1,48}$/),
    identity: z.boolean(),
    current: z.boolean(),
    suppressed: z.boolean(),
    duplicate: z.boolean(),
    scope: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,48}$/)
      .optional(),
    milestone: z
      .enum(["historical", "signup", "prototype", "release"])
      .optional(),
    artifact: z.string().max(180).optional(),
  })
  .strict();
export type Input = z.infer<typeof form>;
export type Ticket = {
  input: Input;
  owner: string;
  reviewer: string;
  result: string;
  key: string;
  state: "Review" | "Accepted" | "Declined";
  at: string;
  hash: string;
  wake?: number;
  expires?: number;
};
export class Hub {
  constructor(readonly runner: Runner) {
    this.runner.db.exec(
      "CREATE TABLE IF NOT EXISTS tickets(office TEXT,event TEXT,body TEXT,PRIMARY KEY(office,event))",
    );
  }
  list(o: Office) {
    return this.runner.db
      .prepare(
        "SELECT body FROM tickets WHERE office=? ORDER BY rowid DESC LIMIT 100",
      )
      .all(o)
      .map((r) => JSON.parse(String(r.body)) as Ticket);
  }
  handle(o: Office, raw: unknown) {
    const db = this.runner.db;
    db.exec("BEGIN IMMEDIATE");
    try {
      const command = z
        .discriminatedUnion("kind", [
          z
            .object({
              kind: z.literal("defer"),
              event: z.string(),
              hash: z.string(),
            })
            .strict(),
          z.object({ kind: z.literal("assess"), input: form }).strict(),
          z
            .object({
              kind: z.literal("decide"),
              event: z.string(),
              hash: z.string(),
              accept: z.boolean(),
            })
            .strict(),
        ])
        .safeParse(raw);
      if (!command.success) throw Error("Invalid work request");
      const data = command.data,
        event = data.kind === "assess" ? ticketKey(o, data.input) : data.event;
      const row = db
        .prepare("SELECT body FROM tickets WHERE office=? AND event=?")
        .get(o, event);
      const old: Ticket | undefined = row
        ? JSON.parse(String(row.body))
        : undefined;
      if (data.kind !== "assess") {
        if (!old || old.state !== "Review" || old.hash !== data.hash)
          throw Error("Decision is no longer valid");
        if ((old.wake ?? 0) > Date.now())
          throw Error("Deferred until tomorrow");
        if (data.kind === "defer") {
          if ((old.expires ?? Infinity) <= Date.now() + 86400000)
            throw Error("Decision expires within a day");
          old.wake = Date.now() + 86400000;
          old.hash = createHash("sha256")
            .update(old.hash + old.wake)
            .digest("hex");
        } else {
          const team = this.runner.team.get(o);
          if (
            data.accept &&
            ((old.expires ?? Date.parse(old.at) + 604800000) <= Date.now() ||
              !this.runner.team.authorized(o, old.owner) ||
              !(old.reviewer.startsWith(o + "-temp-")
                ? team.allowHiring
                : team.employees.some(
                    (e) =>
                      e.id === old.reviewer &&
                      e.active &&
                      e.role === "Reviewer",
                  )) ||
              !old.input.identity ||
              !old.input.current ||
              old.input.suppressed ||
              old.input.duplicate)
          )
            throw Error(
              "Approval requires current evidence, active staff and an unexpired decision",
            );
          old.state = data.accept ? "Accepted" : "Declined";
        }
        db.prepare("UPDATE tickets SET body=? WHERE office=? AND event=?").run(
          JSON.stringify(old),
          o,
          event,
        );
      } else if (old) {
        if (JSON.stringify(old.input) !== JSON.stringify(data.input))
          throw Error("Conflicting event");
      } else {
        const roster = this.runner.team.get(o);
        const researcher = roster.employees.find(
          (e) => e.active && e.role === "Researcher",
        );
        if (!researcher) throw Error("A researcher is required");
        const reviewer = roster.employees.find(
          (e) => e.active && e.role === "Reviewer",
        );
        let verifier = reviewer?.id;
        if (!verifier) {
          if (
            !roster.allowHiring ||
            roster.employees.filter((e) => e.active).length >= roster.limit
          )
            throw Error(
              "Hire a reviewer or allow temporary hiring with a free seat",
            );
          verifier = o + "-temp-" + event;
        }
        const i = data.input;
        if (o === "apps" && i.milestone === "release") {
          const prototype = db
            .prepare("SELECT body FROM tickets WHERE office=? AND event=?")
            .get(o, i.event + ":prototype");
          if (!prototype) throw Error("Approve a prototype first");
          const prior = JSON.parse(String(prototype.body)) as Ticket;
          if (prior.state !== "Accepted" || prior.result !== "Prototype review")
            throw Error("Prototype approval required");
        }

        const result =
          i.suppressed || i.duplicate
            ? "Hold"
            : !i.identity || !i.current
              ? "Check evidence"
              : "Ready for review";
        // Independent truth table. Index bit values follow suppression, duplicate, identity and freshness.
        const index =
          Number(i.suppressed) * 8 +
          Number(i.duplicate) * 4 +
          Number(i.identity) * 2 +
          Number(i.current);
        const expected =
          index >= 4
            ? "Hold"
            : index === 3
              ? "Ready for review"
              : "Check evidence";
        if (expected !== result || researcher.id === verifier)
          throw Error("Verification failed");
        const payload = {
          key: event,
          input: i,
          owner: researcher.id,
          reviewer: verifier,
          result: route(o, i, result),
          expires: Date.now() + 604800000,
          at: new Date().toISOString(),
        };
        const hash = createHash("sha256")
          .update(JSON.stringify([o, payload]))
          .digest("hex");
        db.prepare("INSERT INTO tickets VALUES(?,?,?)").run(
          o,
          event,
          JSON.stringify({ ...payload, hash, state: "Review" }),
        );
      }
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }
}

function ticketKey(o: Office, i: Input) {
  if (o === "apps") {
    if (i.milestone === "prototype" && i.artifact?.startsWith("https://")) {
      const url = new URL(i.artifact);
      if (!url.username && !url.password && !url.search && !url.hash)
        return i.event + ":prototype";
    }
    if (i.milestone === "release" && /^[a-f0-9]{64}$/.test(i.artifact ?? ""))
      return i.event + ":release:" + i.artifact;
    throw Error(
      "Enter a clean HTTPS preview URL or a tested SHA-256 build digest",
    );
  }
  if (o === "local") {
    if (!i.scope) throw Error("Directory required");
    return i.scope.toLowerCase() + ":" + i.event.toLowerCase();
  }
  if (o === "cloud" && !["historical", "signup"].includes(i.milestone ?? ""))
    throw Error("Specify signup provenance");
  return i.event;
}
function route(o: Office, i: Input, base: string) {
  if (o === "cloud" && i.milestone === "historical")
    return "Archive only · historical import";
  if (base !== "Ready for review") return base;
  if (o === "cloud") return "Onboarding review";
  if (o === "local") return "Editorial review";
  if (o === "apps")
    return i.milestone === "prototype" ? "Prototype review" : "Release review";
  return "Discovery review";
}
