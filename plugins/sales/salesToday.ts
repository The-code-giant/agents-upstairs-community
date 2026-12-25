import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { Candidate } from "../prospects/prospects.ts";

const date = z.iso
  .date()
  .refine((d) => d <= new Date().toLocaleDateString("sv-SE"));
const reference = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_-]{2,60}$/);
const evidence = { date, reference };
const campaign = z
  .string()
  .trim()
  .min(2)
  .max(48)
  .regex(/^[\p{L}\p{N} _-]+$/u);
export const outcome = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("decision"),
    choice: z.enum(["Shortlist", "Pass", "Reopen"]),
  }),
  z.strictObject({ kind: z.literal("contact"), ...evidence, campaign }),
  z.strictObject({ kind: z.literal("reply"), ...evidence }),
  z.strictObject({
    kind: z.literal("classify"),
    category: z.enum(["Interested", "Objection", "Away", "Opt-out", "Unclear"]),
  }),
  z.strictObject({ kind: z.literal("meeting"), ...evidence }),
  z.strictObject({
    kind: z.literal("qualify"),
    ...evidence,
    value: z.number().int().min(0).max(100000000).nullable(),
  }),
  z.strictObject({ kind: z.literal("close") }),
  z.strictObject({ kind: z.literal("reopen") }),
  z.strictObject({ kind: z.literal("disqualify") }),
]);
export const salesCommand = z.strictObject({
  kind: z.literal("sales"),
  domain: z.hostname(),
  revision: z.string().max(64),
  event: outcome,
});
type Action = z.infer<typeof outcome>;
type State = {
  revision: string;
  decision?: "Shortlist" | "Pass" | "Reopen";
  contact?: Extract<Action, { kind: "contact" }>;
  reply?: Extract<Action, { kind: "reply" }>;
  category?: Extract<Action, { kind: "classify" }>["category"];
  meeting?: Extract<Action, { kind: "meeting" }>;
  qualification?: Extract<Action, { kind: "qualify" }>;
  closed?: boolean;
};
export class SalesError extends Error {}
export function decodeSale(body: unknown): State {
  return body ? JSON.parse(String(body)) : { revision: "" };
}
function saleState(db: DatabaseSync, o: string, domain: string): State {
  const item = db
    .prepare("SELECT body FROM sales_state WHERE office=? AND domain=?")
    .get(o, domain);
  return decodeSale(item?.body);
}
export function updateSale(
  db: DatabaseSync,
  o: string,
  c: Candidate,
  eligible: boolean,
  cmd: z.infer<typeof salesCommand>,
) {
  const s = saleState(db, o, c.domain),
    e = cmd.event;
  if (s.revision !== cmd.revision || c.history === "suppressed")
    throw new SalesError(
      "This record changed. Reload Sales to see its current status.",
    );
  const requireState = (ok: unknown) => {
    if (!ok)
      throw new SalesError(
        "Check the contact history, dates and current stage before saving.",
      );
  };
  if (e.kind === "contact" || e.kind === "reply" || e.kind === "meeting") {
    requireState(
      !db
        .prepare(
          "SELECT 1 FROM sales_events WHERE office=? AND json_extract(body,'$.kind')=? AND json_extract(body,'$.reference')=?",
        )
        .get(o, e.kind, e.reference),
    );
  }
  switch (e.kind) {
    case "reopen":
      requireState(s.closed && s.reply && c.history === "replied");
      s.closed = false;
      break;
    case "disqualify":
      requireState(s.qualification);
      delete s.qualification;
      break;
    case "decision":
      requireState(
        eligible &&
          (e.choice === "Reopen"
            ? s.decision === "Pass" || s.decision === "Shortlist"
            : !s.decision || s.decision === "Reopen"),
      );
      s.decision = e.choice;
      break;
    case "contact":
      requireState(!s.contact && (!s.reply || e.date <= s.reply.date));
      s.contact = e;
      if (c.history !== "replied") c.history = "contacted";
      break;
    case "reply":
      requireState(!s.contact || e.date >= s.contact.date);
      requireState(!s.reply || e.date >= s.reply.date);

      s.reply = e;
      s.closed = false;
      delete s.category;
      c.history = "replied";
      break;
    case "classify":
      requireState(
        c.history === "replied" &&
          s.reply &&
          !s.closed &&
          s.category !== e.category,
      );
      s.category = e.category;
      if (e.category !== "Interested") delete s.qualification;
      if (e.category === "Opt-out") {
        c.history = "suppressed";
        s.closed = true;
      }
      break;
    case "close":
      requireState(s.category && !s.closed && c.history === "replied");
      s.closed = true;
      break;
    case "meeting":
    case "qualify":
      requireState(
        s.contact &&
          s.reply &&
          s.category === "Interested" &&
          c.verified &&
          c.matches &&
          e.date >= s.reply.date,
      );
      if (e.kind === "meeting") {
        requireState(!s.meeting);
        s.meeting = e;
      } else {
        requireState(
          !s.qualification ||
            (s.qualification.value !== e.value &&
              e.date >= s.qualification.date),
        );
        s.qualification = e;
      }
      break;
  }
  s.revision = randomUUID();
  db.prepare("INSERT INTO sales_events VALUES(?,?,?,?,?)").run(
    o,
    c.domain,
    s.revision,
    Date.now(),
    JSON.stringify(e),
  );
  db.prepare("INSERT OR REPLACE INTO sales_state VALUES(?,?,?)").run(
    o,
    c.domain,
    JSON.stringify(s),
  );
  db.prepare("UPDATE prospects SET body=? WHERE office=? AND domain=?").run(
    JSON.stringify(c),
    o,
    c.domain,
  );
}
export function salesRow(c: Candidate, state: string, s: State) {
  const suppressed = c.history === "suppressed";
  if (suppressed || s.category !== "Interested")
    s = { ...s, qualification: undefined };
  const pending = !suppressed && c.history === "replied" && !s.closed;
  const decision =
    state === "Ready for review" && (!s.decision || s.decision === "Reopen");
  const next = suppressed
    ? null
    : pending
      ? !s.reply
        ? "Record reply evidence"
        : !s.category
          ? "Classify reply"
          : s.category === "Interested"
            ? s.meeting && s.qualification
              ? "Finish reply review"
              : "Review interest"
            : "Review reply"
      : decision
        ? "Review fit"
        : null;
  return { ...c, state, sale: s, pending, decision, next };
}
