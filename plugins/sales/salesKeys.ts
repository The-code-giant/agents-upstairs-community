import { createHash, randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import type { Runner } from "../../server/runtime/runner.ts";
import type { Office } from "../../src/contracts.ts";
import { assess, type Candidate } from "../prospects/prospects.ts";
import { decodeSale } from "./salesToday.ts";

const digest = (key: string) => createHash("sha256").update(key).digest("hex");
const action = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("read") }),
  z.strictObject({
    kind: z.literal("propose"),
    text: z
      .string()
      .trim()
      .min(8)
      .max(500)
      .regex(/^[^\p{Cc}\p{Cf}]+$/u),
  }),
]);
const control = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("list") }),
  z.strictObject({
    kind: z.literal("grant"),
    employee: z.string(),
    domain: z.hostname(),
    revision: z.string().uuid(),
  }),
  z.strictObject({ kind: z.literal("revoke"), id: z.string().uuid() }),
  z.strictObject({
    kind: z.literal("review"),
    id: z.string().uuid(),
    choice: z.enum(["Accepted", "Dismissed"]),
  }),
]);
type Scope = {
  office: Office;
  domain: string;
  employee: string;
  revision: string;
};
type Grant = Scope & {
  id: string;
  expires: number;
  epoch: string;
  name: string;
};
type Note = Scope & {
  epoch: string;
  id: string;
  name: string;
  text: string;
  at: number;
  state: "Pending" | "Accepted" | "Dismissed";
};
export class SalesKeys {
  private grants = new Map<string, Grant>();
  constructor(
    private runner: Runner,
    private now = Date.now,
  ) {
    runner.db.exec(
      "CREATE TABLE IF NOT EXISTS sales_notes(office TEXT,id TEXT PRIMARY KEY,body TEXT)",
    );
  }
  clear(o?: string) {
    for (const [key, g] of this.grants)
      if (!o || o === g.office) this.grants.delete(key);
  }
  private source(s: Scope) {
    const { db, holds, team } = this.runner;
    const person = team
      .get(s.office)
      .employees.find((e) => e.id === s.employee);
    const office = holds.state(s.office),
      employee = holds.employee(s.office, s.employee);
    if (
      !person ||
      !team.authorized(s.office, s.employee) ||
      office.held ||
      employee.held
    )
      throw Error();
    const row = db
      .prepare(
        "SELECT p.body,s.body AS sale FROM prospects p JOIN sales_state s USING(office,domain) JOIN sales_grant g USING(office) WHERE p.office=? AND p.domain=?",
      )
      .get(s.office, s.domain);
    if (!row) throw Error();
    const sale = decodeSale(row.sale),
      c: Candidate = JSON.parse(String(row.body));
    if (
      assess(c) !== "Ready for review" ||
      sale.decision !== "Shortlist" ||
      sale.revision !== s.revision
    )
      throw Error();
    const { domain, signal, observed, source, profile, role } = c;
    return {
      name: person.name,
      epoch: digest(
        JSON.stringify([office.revision, employee.revision, person, c]),
      ),
      evidence: { domain, signal, observed, source, profile, role },
    };
  }
  private valid(g: Grant) {
    if (this.now() >= g.expires) throw Error();
    const current = this.source(g);
    if (current.epoch !== g.epoch) throw Error();
    return current.evidence;
  }
  agent(office: Office, auth: string, input: unknown) {
    if (!/^SalesKey [a-f0-9]{64}$/.test(auth)) throw Error();
    const key = digest(auth.slice(9)),
      g = this.grants.get(key);
    if (!g || g.office !== office) throw Error();
    const cmd = action.parse(input);
    const evidence = this.valid(g);
    if (cmd.kind === "read") return evidence;
    // No await between final scope validation, consumption and persistence.
    this.grants.delete(key);
    const { id, domain, employee, revision, name } = g;
    const note: Note = {
      epoch: g.epoch,
      id,
      office,
      domain,
      employee,
      revision,
      name,
      text: cmd.text,
      state: "Pending",
      at: this.now(),
    };
    this.runner.db
      .prepare("INSERT INTO sales_notes VALUES(?,?,?)")
      .run(office, id, JSON.stringify(note));
    return { id, state: note.state };
  }
  owner(office: Office, input: unknown) {
    const cmd = control.parse(input),
      { db, team, holds } = this.runner;
    if (!db.prepare("SELECT 1 FROM sales_grant WHERE office=?").get(office))
      throw Error();
    for (const [key, g] of this.grants) {
      try {
        this.valid(g);
      } catch {
        this.grants.delete(key);
      }
    }
    let secret: string | undefined;
    if (cmd.kind === "grant") {
      const { domain, employee, revision } = cmd,
        scope = { office, domain, employee, revision };
      const { epoch, name } = this.source(scope);
      if (
        this.grants.size >= 64 ||
        [...this.grants.values()].some(
          (g) => g.office === office && g.domain === domain,
        )
      )
        throw Error();
      secret = randomBytes(32).toString("hex");
      this.grants.set(digest(secret), {
        ...scope,
        name,
        epoch,
        id: randomUUID(),
        expires: this.now() + 600000,
      });
    }
    if (cmd.kind === "revoke") {
      for (const [key, g] of this.grants)
        if (g.office === office && g.id === cmd.id) this.grants.delete(key);
    }
    if (cmd.kind === "review") {
      const row = db
        .prepare("SELECT body FROM sales_notes WHERE office=? AND id=?")
        .get(office, cmd.id);
      if (!row) throw Error();
      const note: Note = JSON.parse(String(row.body));
      if (note.state !== "Pending") throw Error();
      if (cmd.choice === "Accepted" && this.source(note).epoch !== note.epoch)
        throw Error();
      note.state = cmd.choice;
      if (
        !db
          .prepare(
            "UPDATE sales_notes SET body=? WHERE office=? AND id=? AND body=?",
          )
          .run(JSON.stringify(note), office, cmd.id, row.body).changes
      )
        throw Error();
    }
    const people = team
      .get(office)
      .employees.filter(
        (p) =>
          team.authorized(office, p.id) &&
          !holds.state(office).held &&
          !holds.employee(office, p.id).held,
      )
      .map(({ id, name }) => ({ id, name }));
    const notes = db
      .prepare(
        "SELECT body FROM sales_notes WHERE office=? ORDER BY rowid DESC",
      )
      .all(office)
      .map((r) => {
        const { epoch, ...note } = JSON.parse(String(r.body)) as Note;
        let available = false;
        if (note.state === "Pending") {
          try {
            available = this.source(note).epoch === epoch;
          } catch {}
        }
        return { ...note, available };
      });
    const grants = [...this.grants.values()]
      .filter((g) => g.office === office)
      .map(({ id, name, domain, expires }) => ({ id, name, domain, expires }));
    return { secret, people, notes, grants };
  }
}
