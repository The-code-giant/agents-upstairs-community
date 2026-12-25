import { createHash, createPublicKey, randomUUID } from "node:crypto";
import { z } from "zod";
import type { Runner } from "../runtime/runner.ts";
import { envelope, verifyEvent } from "../../sdk/workflows/event.ts";
import type { Office } from "../../src/contracts.ts";
export const metricSource = z
  .object({
    metric: z.enum(["Visits", "Leads", "Orders", "Tickets"]),
    trigger: z.enum(["arrival", "scheduled"]),
    publicKey: z.string().max(200).optional(),
  })
  .strict();
export type Source = z.infer<typeof metricSource> & {
  installation: string;
  fingerprint?: string;
};
const count = z.number().int().min(0).max(1e10);
const month = z
  .number()
  .int()
  .min(190001)
  .max(999912)
  .refine((n) => n % 100 >= 1 && n % 100 <= 12);
export const totals = z
  .object({
    period: month,
    revision: z.number().int().positive().max(1e10),
    previous: count,
    current: count,
  })
  .strict();
type Totals = z.infer<typeof totals>;
export function bindSource(value: z.infer<typeof metricSource>): Source {
  const installation = randomUUID();
  if (value.publicKey === undefined) return { ...value, installation };
  const pem = value.publicKey.trim();
  if (
    !/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+\r?\n-----END PUBLIC KEY-----$/.test(
      pem,
    )
  )
    throw Error("Use an Ed25519 public key only.");
  const key = createPublicKey(pem);
  if (key.asymmetricKeyType !== "ed25519")
    throw Error("Expected an Ed25519 public key.");
  const fingerprint = createHash("sha256")
    .update(key.export({ type: "spki", format: "der" }))
    .digest("hex");
  return { ...value, publicKey: pem, fingerprint, installation };
}
export function signedReport(raw: unknown, source: Source) {
  if (!source.publicKey) throw Error("Manual input only");
  const e = verifyEvent(raw, source.publicKey);
  if (
    e.installation !== source.installation ||
    e.topic !== "report.arrived" ||
    e.values.length !== 4
  )
    throw Error("Unknown report");
  const [period, revision, previous, current] = e.values;
  return {
    input: totals.parse({ period, revision, previous, current }),
    delivery: e.id,
  };
}
export function destination(raw: unknown) {
  return envelope.parse((raw as { body: unknown }).body);
}
export class MetricReports {
  constructor(private db: Runner["db"]) {
    db.exec(`CREATE TABLE IF NOT EXISTS metric_inputs(
 office TEXT,person TEXT,metric TEXT,period INTEGER,version INTEGER,prior INTEGER,current_total INTEGER,
 received INTEGER,issuer TEXT,receipt INTEGER,
 PRIMARY KEY(office,person,metric,period,version));
 CREATE INDEX IF NOT EXISTS metric_pending ON metric_inputs(office,person,metric,receipt);
 CREATE INDEX IF NOT EXISTS metric_rate ON metric_inputs(office,person,received);
 CREATE TABLE IF NOT EXISTS metric_deliveries(installation TEXT,delivery TEXT,payload TEXT,PRIMARY KEY(installation,delivery));`);
  }
  pending(o: Office, person: string, source: Source) {
    return this.db
      .prepare(
        `SELECT period,version,prior,current_total,issuer FROM metric_inputs i
 WHERE office=? AND person=? AND metric=? AND receipt IS NULL AND version=(
 SELECT max(version) FROM metric_inputs j WHERE j.office=i.office AND j.person=i.person AND j.metric=i.metric AND j.period=i.period)
 ORDER BY period`,
      )
      .all(o, person, source.metric);
  }
  // Called inside the same immediate transaction as outcome creation.
  ingest(
    o: Office,
    person: string,
    source: Source,
    input: Totals,
    now: number,
    delivery?: string,
  ) {
    const { period, revision, previous, current } = input;
    const scope = [o, person, source.metric, period];
    const payload = JSON.stringify([period, revision, previous, current]);
    if (delivery) {
      const old = this.db
        .prepare(
          "SELECT payload FROM metric_deliveries WHERE installation=? AND delivery=?",
        )
        .get(source.installation, delivery);
      if (old) {
        if (old.payload !== payload) throw Error("Conflicting report delivery");
        return false;
      }
    }
    if (delivery) {
      if (
        Number(
          this.db
            .prepare(
              "SELECT count(*) n FROM metric_deliveries WHERE installation=? AND payload=?",
            )
            .get(source.installation, payload)?.n,
        ) >= 8
      )
        throw Error("Reuse the original delivery ID.");
      this.db
        .prepare("INSERT INTO metric_deliveries VALUES(?,?,?)")
        .run(source.installation, delivery, payload);
    }
    const last = this.db
      .prepare(
        "SELECT version,prior,current_total FROM metric_inputs WHERE office=? AND person=? AND metric=? AND period=? ORDER BY version DESC LIMIT 1",
      )
      .get(...scope);
    if (last && Number(last.version) >= revision) {
      if (
        last.version === revision &&
        last.prior === previous &&
        last.current_total === current
      )
        return false;
      throw Error("Use a higher revision for a corrected report.");
    }
    if (
      Number(
        this.db
          .prepare(
            "SELECT count(*) n FROM metric_inputs WHERE office=? AND person=? AND received>?",
          )
          .get(o, person, now - 3600000)?.n,
      ) >= 60
    )
      throw Error("Too many report updates this hour.");
    this.db
      .prepare("INSERT INTO metric_inputs VALUES(?,?,?,?,?,?,?,?,?,NULL)")
      .run(
        ...scope,
        revision,
        previous,
        current,
        now,
        delivery ? source.fingerprint! : "Owner",
      );
    if (this.pending(o, person, source).length > 12)
      throw Error("Review pending months before adding more.");
    return true;
  }
  consume(o: Office, person: string, source: Source, receipt: number | bigint) {
    this.db
      .prepare(
        "UPDATE metric_inputs SET receipt=? WHERE office=? AND person=? AND metric=? AND receipt IS NULL",
      )
      .run(receipt, o, person, source.metric);
  }
  describe(o: Office, person: string, source: Source) {
    const rows = this.pending(o, person, source);
    if (!rows.length) return;
    return rows
      .map((row) => {
        const prior = Number(row.prior),
          current = Number(row.current_total),
          delta = current - prior;
        const change =
          delta === 0
            ? "No change"
            : (delta > 0 ? "Up " : "Down ") +
              Math.abs(delta) +
              (prior
                ? " (" +
                  Number(((Math.abs(delta) * 100) / prior).toFixed(2)) +
                  "%)"
                : " (zero baseline)");
        const period = String(row.period);
        return (
          source.metric +
          " · " +
          period.slice(0, 4) +
          "-" +
          period.slice(4) +
          " · Revision " +
          row.version +
          "\n" +
          prior +
          " → " +
          current +
          " · " +
          change +
          " · " +
          (row.issuer === "Owner"
            ? "Owner entry"
            : "Signed source " + String(row.issuer).slice(0, 12))
        );
      })
      .join("\n");
  }
}
