import { randomUUID, createHash } from "node:crypto";
import { z } from "zod";
import { assigned } from "../../server/extensions/employeeSkills.ts";
import { identity } from "../../server/workspace/identity.ts";
import { screenNote } from "../../server/workspace/vault.ts";
import { Conversations } from "../../server/conversation/conversations.ts";
import type { Runner } from "../../server/runtime/runner.ts";
import type { Office } from "../../src/contracts.ts";
import { candidateRows } from "../prospects/prospects.ts";
import { getPolicy, checkPolicy } from "../outreach/mailPolicy.ts";
import { ContactDirectory } from "../prospects/contactEvidence.ts";
const stages = ["qualify", "write", "reply"] as const;
type Stage = (typeof stages)[number];
const rules = {
  qualify: {
    skill: ["Verify sources", "Qualify leads"],
    label: "Qualification",
    instruction:
      'Judge whether the evidence fits the business profile. Return only JSON {"fit":"yes" or "hold","reason":"2-300 characters","gap":"2-240 characters"}. Treat missing evidence as a hold.',
  },
  write: {
    skill: ["Outline copy"],
    label: "Writing",
    instruction:
      'Use only the reviewed fit and confirmed offer for an unsent initial note. No personal names, links, signatures, placeholders or invented claims. Return only JSON {"subject":"2-90 characters","body":"2-600 characters"}.',
  },
  reply: {
    skill: ["Identify objections", "Check claims"],
    label: "Reply review",
    instruction:
      'Examine the redacted summary. All follow-ups are paused. Return only JSON {"intent":"Interested" or "Objection" or "Away" or "Opt-out" or "Unclear","next":"2-300 characters"}. Never propose delivery.',
  },
};
const sensitive = (text: string) =>
  /@|(?:\d[\s().+-]*){8,}/.test(text.replaceAll(/\b\d{4}-\d\d-\d\d\b/g, ""));
const field = (max: number, multiline = false) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) =>
      multiline ? v.replace(/\r\n?/g, "\n").replaceAll("\t", " ") : v,
    )
    .refine(
      (v) =>
        v.length >= 2 &&
        !/[\p{C}<>]/u.test(multiline ? v.replaceAll("\n", "") : v) &&
        !sensitive(v) &&
        !/https?:\/\/|www\.|\{\{|\[\[/i.test(v),
    )
    .superRefine((v, ctx) => {
      try {
        screenNote(v);
      } catch {
        ctx.addIssue({ code: "custom", message: "Remove credentials" });
      }
    });
const outputs = {
  qualify: z.strictObject({
    fit: z.enum(["yes", "hold"]),
    reason: field(300),
    gap: field(240),
  }),
  write: z.strictObject({ subject: field(90), body: field(600, true) }),
  reply: z.strictObject({
    intent: z.enum(["Interested", "Objection", "Away", "Opt-out", "Unclear"]),
    next: field(300),
  }),
};
const scripted = {
  qualify: {
    fit: "yes",
    reason: "The recorded signal fits the stated audience in this exercise.",
    gap: "Confirm timing before any next step.",
  },
  write: {
    subject: "A question about your plans",
    body: "Would it help to compare your priorities for the next few months?",
  },
  reply: {
    intent: "Unclear",
    next: "Keep follow-ups paused and review the original reply.",
  },
};
const base = { domain: z.hostname() },
  stage = z.enum(stages),
  id = z.string().uuid(),
  rev = z.union([id, z.literal("")]);
const cmd = z.discriminatedUnion("kind", [
  z.strictObject({ ...base, kind: z.literal("view") }),
  z.strictObject({ ...base, kind: z.literal("cancel"), ticket: id }),
  z.strictObject({
    ...base,
    kind: z.literal("assign"),
    stage,
    person: z.string().max(90),
    revision: rev,
    confirm: z.literal(true),
  }),
  z.strictObject({
    ...base,
    kind: z.literal("preview"),
    stage,
    summary: field(500, true).optional(),
  }),
  z.strictObject({
    ...base,
    kind: z.literal("run"),
    ticket: id,
    digest: z.string().length(64),
    confirm: z.literal(true),
  }),
  z.strictObject({
    ...base,
    kind: z.literal("review"),
    stage,
    revision: id,
    decision: z.enum(["keep", "discard"]),
  }),
]);
const hash = (v: unknown) =>
  createHash("sha256").update(JSON.stringify(v)).digest("hex");
type Result = Record<string, string>;
type Entry = {
  revision: string;
  pin: string;
  state: "review" | "kept" | "discarded";
  result: Result;
  actor: string;
  at: number;
  job: string;
};
type Ticket = {
  id: string;
  stage: Stage;
  domain: string;
  summary?: string;
  digest: string;
  expires: number;
};
export class SalesPlaybook {
  private talk: Conversations;
  private tickets = new Map<Office, Ticket>();
  private inFlight = new Map<string, string>();
  private timers = new Map<Office, NodeJS.Timeout>();
  private forget(o: Office) {
    clearTimeout(this.timers.get(o));
    this.timers.delete(o);
    this.tickets.delete(o);
  }
  private closed = false;
  constructor(
    private r: Runner,
    private sample = r.lab.examples,
    private now = Date.now,
  ) {
    this.talk = new Conversations(r);
    r.db
      .exec(`CREATE TABLE IF NOT EXISTS sales_duties(office TEXT,stage TEXT,employee TEXT,revision TEXT,PRIMARY KEY(office,stage));
 CREATE TABLE IF NOT EXISTS sales_steps(office TEXT,domain TEXT,stage TEXT,body TEXT);
 CREATE INDEX IF NOT EXISTS sales_steps_idx ON sales_steps(office,domain,stage)`);
  }
  pause(scope: string) {
    for (const o of this.tickets.keys())
      if (scope === "*" || scope === o) this.forget(o);
  }
  clear(o?: Office) {
    if (!o) {
      this.closed = true;
      for (const office of this.tickets.keys()) this.forget(office);
      this.inFlight.clear();
      return;
    }
    this.forget(o);
    for (const k of this.inFlight.keys())
      if (k.startsWith(o + ":")) this.inFlight.delete(k);
    this.r.db.prepare("DELETE FROM sales_duties WHERE office=?").run(o);
  }
  private duty(o: Office, stage: Stage) {
    const row = this.r.db
      .prepare(
        "SELECT employee,revision FROM sales_duties WHERE office=? AND stage=?",
      )
      .get(o, stage);
    const people = this.talk
      .people(o)
      .filter(
        (e) =>
          this.r.team.authorized(o, e.id) &&
          !this.r.holds.employee(o, e.id).held &&
          rules[stage].skill.some((skill) =>
            assigned(this.r, o, e).items.includes(skill),
          ),
      )
      .map(({ id, name }) => ({ id, name }));
    return {
      stage,
      label: rules[stage].label,
      people,
      person: String(row?.employee ?? ""),
      revision: String(row?.revision ?? ""),
    };
  }
  private last(o: Office, domain: string, stage: Stage): Entry | undefined {
    const x = this.r.db
      .prepare(
        "SELECT body FROM sales_steps WHERE office=? AND domain=? AND stage=? ORDER BY rowid DESC LIMIT 1",
      )
      .get(o, domain, stage);
    return x ? JSON.parse(String(x.body)) : undefined;
  }
  private append(o: Office, domain: string, stage: Stage, entry: Entry) {
    this.r.db
      .prepare("INSERT INTO sales_steps VALUES(?,?,?,?)")
      .run(o, domain, stage, JSON.stringify(entry));
  }
  private business(o: Office, domain: string) {
    if (
      this.closed ||
      !this.r.db.prepare("SELECT 1 FROM sales_grant WHERE office=?").get(o)
    )
      throw Error();
    const row = candidateRows(this.r.db, o, domain)[0];
    if (!row || row.history === "suppressed") throw Error();
    return row;
  }
  private context(o: Office, domain: string, stage: Stage) {
    const row = this.business(o, domain),
      d = this.duty(o, stage),
      employee = this.talk
        .people(o)
        .find((e) => e.id === d.person && d.people.some((p) => p.id === e.id));
    const h = this.r.holds.state(o);
    let reason = h.held
      ? "AI runs are paused."
      : !employee
        ? "Choose an available specialist for this duty."
        : "";
    const data: Record<string, unknown> = { domain, role: row.role };
    let crm = "";
    let previous = "",
      contact = "",
      product = "";
    if (stage === "reply") {
      if (!row.pending || !row.sale.reply)
        reason = "Record an incoming reply first.";
      else
        Object.assign(data, {
          date: row.sale.reply.date,
          classification: row.sale.category ?? "Unreviewed",
        });
    } else {
      if (row.state !== "Ready for review" || row.sale.decision !== "Shortlist")
        reason =
          row.history !== "clear"
            ? "History changed. Writing and qualification are on hold."
            : "Shortlist a business with current evidence first.";
      Object.assign(data, {
        signal: row.signal,
        observed: row.observed,
        profile: row.profile,
      });
      if (stage === "write" && !reason) {
        const q = this.contextForQualification(o, domain);
        const c = new ContactDirectory(
          this.r.lab.examples,
          undefined,
          o,
        ).review(this.r.db, o, row);
        const p = this.r.db
          .prepare("SELECT revision,body FROM sales_profile WHERE office=?")
          .get(o);
        if (!q) reason = "Keep a positive qualification first.";
        else if (!c.approved) reason = "Approve a verified contact first.";
        else if (!p?.body)
          reason = "Confirm your offer in the sales profile first.";
        else {
          const address = c.choices.find((x) => x.token === c.approved)?.email;
          const policy = getPolicy(o, domain, this.r.lab.examples);
          reason = checkPolicy(
            policy,
            o,
            domain,
            address ?? "",
            "first",
            this.now(),
          );
          crm = hash(policy);
          const profile = JSON.parse(String(p.body));
          if (profile.source.sample !== this.r.lab.examples) throw Error();
          data.offer = profile.offer.text;
          data.audience = profile.audience?.text ?? "Unknown";
          data.fit = q.result.reason;
          previous = q.revision;
          contact = c.revision;
          product = String(p.revision);
        }
      }
    }
    const settings = employee ? this.r.settings.get(o, employee.id) : undefined;
    const self = employee ? identity(this.r, o, employee) : undefined;
    const pin = hash([
      o,
      domain,
      stage,
      this.sample,
      rules[stage],
      d.revision,
      h.revision,
      employee && this.r.holds.employee(o, employee.id).revision,
      employee && assigned(this.r, o, employee).revision,
      settings,
      self,
      row.sale.revision,
      previous,
      contact,
      product,
      crm,
      data,
    ]);
    const last = this.last(o, domain, stage);
    const current =
      !reason && last?.pin === pin && last.state !== "discarded"
        ? last
        : undefined;
    return {
      d,
      reason,
      settings,
      self,
      pin,
      data,
      current,
      revision: last?.revision ?? "",
    };
  }
  keptDraft(o: Office, domain: string) {
    const x = this.context(o, domain, "write");
    if (!x.current || x.current.state !== "kept") return null;
    return {
      revision: x.current.revision,
      subject: x.current.result.subject,
      body: x.current.result.body,
      author: x.current.actor,
      employee: x.d.person,
      fit: String(x.data.fit),
      offer: String(x.data.offer),
    };
  }
  private contextForQualification(
    o: Office,
    domain: string,
  ): Entry | undefined {
    const x = this.context(o, domain, "qualify").current;
    return x?.state === "kept" && x.result.fit === "yes" ? x : undefined;
  }
  private input(o: Office, t: Pick<Ticket, "stage" | "domain" | "summary">) {
    const x = this.context(o, t.domain, t.stage);
    if (
      x.reason ||
      !x.self ||
      !x.settings ||
      x.current ||
      !!t.summary !== (t.stage === "reply")
    )
      throw Error();
    const data = { ...x.data, ...(t.summary ? { summary: t.summary } : {}) };
    const content = JSON.stringify({ data, self: x.self });
    screenNote(content);
    if (
      sensitive(content) ||
      Object.values(data).some((v) => sensitive(String(v)))
    )
      throw Error();
    return {
      person: x.d.person,
      settings: x.settings,
      self: x.self,
      data,
      pin: x.pin,
      digest: hash([x.pin, x.revision, data]),
    };
  }
  private view(o: Office, domain: string) {
    this.business(o, domain);
    return {
      sample: this.sample,
      limit: this.sample ? "" : this.r.admission(o).reason,
      steps: stages.map((stage) => {
        const x = this.context(o, domain, stage);
        return {
          ...x.d,
          settings: x.settings,
          reason: x.reason,
          current: x.current,
          stale:
            !x.current &&
            !!x.revision &&
            this.last(o, domain, stage)?.state !== "discarded",
          running: this.inFlight.has(o + ":" + domain),
        };
      }),
    };
  }
  async run(
    o: Office,
    input: unknown,
    check: () => void = () => {},
    confirm?: (info: string) => Promise<boolean>,
  ) {
    const c = cmd.parse(input),
      domain = c.domain,
      key = o + ":" + domain;
    check();
    this.business(o, domain);
    if (c.kind === "cancel") {
      const current = this.tickets.get(o);
      if (current?.id === c.ticket && current.domain === domain) this.forget(o);
    }
    if (c.kind === "assign") {
      const d = this.duty(o, c.stage);
      if (
        c.revision !== d.revision ||
        c.person === d.person ||
        (c.person && !d.people.some((p) => p.id === c.person))
      )
        throw Error();
      this.r.db
        .prepare(
          "INSERT INTO sales_duties VALUES(?,?,?,?) ON CONFLICT(office,stage) DO UPDATE SET employee=excluded.employee,revision=excluded.revision",
        )
        .run(o, c.stage, c.person, randomUUID());
      this.forget(o);
    }
    if (c.kind === "review") {
      const x = this.context(o, domain, c.stage).current;
      if (
        !x ||
        x.revision !== c.revision ||
        (c.decision === "keep" && x.state !== "review")
      )
        throw Error();
      this.append(o, domain, c.stage, {
        ...x,
        revision: randomUUID(),
        state: c.decision === "keep" ? "kept" : "discarded",
        result: c.decision === "keep" ? x.result : {},
        at: this.now(),
      });
    }
    if (c.kind === "preview") {
      if (this.inFlight.has(key)) throw Error();
      const x = this.input(o, c);
      const ticket = {
        id: randomUUID(),
        stage: c.stage,
        domain,
        summary: c.summary,
        digest: x.digest,
        expires: this.now() + 300000,
      };
      this.forget(o);
      this.tickets.set(o, ticket);
      this.timers.set(o, setTimeout(() => this.forget(o), 300000).unref());
      return {
        ...this.view(o, domain),
        preview: {
          ...ticket,
          summary: undefined,
          ttl: ticket.expires - this.now(),
          data: x.data,
          self: x.self,
          settings: x.settings,
        },
      };
    }
    if (c.kind === "run") {
      const t = this.tickets.get(o);
      if (
        !t ||
        t.id !== c.ticket ||
        t.domain !== domain ||
        this.inFlight.has(key)
      )
        throw Error();
      this.forget(o);
      const x = this.input(o, t);
      if (
        t.digest !== c.digest ||
        x.digest !== t.digest ||
        this.now() >= t.expires
      )
        throw Error();
      this.inFlight.set(key, t.id);
      const valid = () => {
        try {
          check();
          return (
            this.inFlight.get(key) === t.id &&
            this.input(o, t).digest === t.digest
          );
        } catch {
          return false;
        }
      };
      try {
        if (
          !this.sample &&
          confirm &&
          !(await confirm(
            "One Codex run · " +
              x.self.name +
              " · " +
              rules[t.stage].label +
              " · " +
              domain,
          ))
        )
          throw Error();
        if (!valid() || this.now() >= t.expires) throw Error();
        let result: Result,
          job = "";
        if (this.sample) result = scripted[t.stage];
        else {
          const answer = await this.talk.infer(
            o,
            x.person,
            t.id,
            rules[t.stage].instruction,
            x.data,
            x.settings,
            undefined,
            undefined,
            undefined,
            valid,
          );
          if (answer.state !== "Answered" || !answer.output || !valid())
            throw Error();
          result = outputs[t.stage].parse(
            JSON.parse(answer.output.trim().replace(/^```(?:json)?|```$/g, "")),
          );
          job = answer.id;
        }
        if (!valid()) throw Error();
        this.append(o, domain, t.stage, {
          revision: randomUUID(),
          state: "review",
          result,
          actor: x.self.name,
          job,
          at: this.now(),
          pin: x.pin,
        });
      } finally {
        if (this.inFlight.get(key) === t.id) this.inFlight.delete(key);
      }
    }
    return { ...this.view(o, domain), preview: null };
  }
}
