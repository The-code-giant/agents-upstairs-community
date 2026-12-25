import { envelope, verifyEvent } from "../../sdk/workflows/event.ts";
import { sha } from "../../sdk/workflows/workflow.ts";
import { isOffice } from "../lab.ts";
import type { Director } from "./director.ts";
export function accept(d: Director, raw: unknown) {
  const target = envelope.parse((raw as { body: unknown }).body);
  const o = target.office;
  if (!isOffice(o)) throw Error();
  const g = d.list(o).grants.find((x) => x.generation === target.installation);
  const config = g?.spec.event;
  if (
    !g ||
    g.spec.trigger !== "event" ||
    !config ||
    !g.connector ||
    config.topic !== target.topic ||
    config.fields.length !== target.values.length
  )
    throw Error();
  const e = verifyEvent(raw, g.connector);
  const data = JSON.stringify({
    topic: e.topic,
    metrics: Object.fromEntries(config.fields.map((f, i) => [f, e.values[i]])),
  });
  const ref = sha(JSON.stringify([o, e.installation, e.id]));
  const db = d.r.db;
  db.exec(
    "CREATE TABLE IF NOT EXISTS deliveries(ref TEXT PRIMARY KEY,digest TEXT,mission TEXT,installation TEXT,at INTEGER); BEGIN IMMEDIATE",
  );
  try {
    const old = db.prepare("SELECT * FROM deliveries WHERE ref=?").get(ref);
    if (old && old.digest !== sha(data)) throw Error("Conflicting delivery");
    if (!old) {
      const m = d.plan(o, g.generation, data, false, "event", ref);
      if (
        Number(
          db
            .prepare(
              "SELECT count(*) n FROM deliveries WHERE installation=? AND at>?",
            )
            .get(e.installation, Date.now() - 3600000)?.n,
        ) >= 60
      )
        throw Error("Limit");
      db.prepare("INSERT INTO missions VALUES(?,?,?)").run(
        o,
        m.id,
        JSON.stringify(m),
      );
      db.prepare("INSERT INTO deliveries VALUES(?,?,?,?,?)").run(
        ref,
        sha(data),
        m.id,
        e.installation,
        Date.now(),
      );
    }
    db.exec("COMMIT");
    return old ? "Duplicate" : "Queued";
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
