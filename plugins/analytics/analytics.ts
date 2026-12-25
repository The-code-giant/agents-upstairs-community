import { boundedJson } from "../../server/runtime/bounded.ts";
import { z } from "zod";
import type { DatabaseSync } from "node:sqlite";
export type Grant = { office: string; property: string; key: string };
const totals = z
  .tuple([z.string(), z.string(), z.string(), z.string()])
  .refine((v) => v.every((x) => /^\d+(\.\d+)?[KM]?$/.test(x)));
export async function report(
  grant: () => Grant,
  property: string,
  get: typeof fetch,
  expectedOffice: string,
) {
  const g = grant();
  if (
    g.office !== expectedOffice ||
    g.property !== property ||
    !/^[1-9][0-9]{0,19}$/.test(property) ||
    !g.key
  )
    throw Error("Analytics access denied");
  const res = await get(
    "https://analyticsdata.googleapis.com/v1beta/properties/" +
      property +
      ":runReport",
    {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(10000),
      headers: {
        authorization: "Bearer " + g.key,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        dateRanges: [{ startDate: "90daysAgo", endDate: "yesterday" }],
        metrics: [
          "activeUsers",
          "eventCount",
          "screenPageViews",
          "keyEvents",
        ].map((name) => ({ name })),
      }),
    },
  );
  if (!res.ok) throw Error("Report unavailable");
  const body = await boundedJson(res);
  const values = totals.parse(
    body.rows?.[0]?.metricValues?.map((x: { value: string }) => x.value),
  );
  const check = grant();
  if (
    check.key !== g.key ||
    check.office !== g.office ||
    check.property !== g.property
  )
    throw Error("Access revoked");
  return values;
}
export function saveReport(
  db: DatabaseSync,
  office: string,
  property: string,
  values: string[],
  via: "API" | "Browser",
) {
  if (!/^[1-9][0-9]{0,19}$/.test(property)) throw Error("Invalid property");
  const data = totals.parse(values);
  db.exec(
    "CREATE TABLE IF NOT EXISTS analytics(office TEXT PRIMARY KEY,property TEXT,at INTEGER,via TEXT,metrics TEXT)",
  );
  const prior = db
    .prepare("SELECT property FROM analytics WHERE office=?")
    .get(office);
  if (prior && prior.property !== property)
    throw Error("Another property already bound");
  db.prepare("INSERT OR REPLACE INTO analytics VALUES(?,?,?,?,?)").run(
    office,
    property,
    Date.now(),
    via,
    JSON.stringify(data),
  );
}
export function lastReport(db: DatabaseSync, office: string) {
  if (
    !db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='analytics'",
      )
      .get()
  )
    return;
  const row = db.prepare("SELECT * FROM analytics WHERE office=?").get(office);
  if (row)
    return {
      property: String(row.property),
      at: Number(row.at),
      via: String(row.via),
      metrics: totals.parse(JSON.parse(String(row.metrics))),
    };
}
