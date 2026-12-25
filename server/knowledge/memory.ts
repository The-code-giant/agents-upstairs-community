import { Pool, type PoolClient } from "pg";
import { isOffice, type Lab } from "../lab.ts";
import type { Job } from "../runtime/runner.ts";
import type { Office } from "../../src/contracts.ts";

export type Note = {
  source: string;
  revision: number;
  content: string;
  observed: string;
  kind: "result" | "decision";
};
type Vector = { encoder: string; values: number[] };
export function vector(v: Vector) {
  if (
    !v.encoder.trim() ||
    v.values.length !== 384 ||
    !v.values.every(Number.isFinite) ||
    !v.values.some((n) => n !== 0)
  )
    throw Error("Invalid embedding");
  return JSON.stringify(v.values);
}
export function notes(lab: Lab, office: Office): Note[] {
  const history = lab.get(office).history.map((h) => ({
    source: "policy",
    revision: h.id,
    content: h.note,
    observed: h.at,
    kind: "decision" as const,
  }));
  const present = lab.db
    .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='work'")
    .get();
  if (!present) return history;
  const rows = lab.db
    .prepare(
      "SELECT body FROM work WHERE office=? AND json_extract(body,'$.state')='Accepted'",
    )
    .all(office);
  const approved = rows
    .map((row) => JSON.parse(String(row.body)) as Job)
    .filter((j) => j.office === office && j.output && j.reviewedAt);
  return [
    ...history,
    ...approved.map((j) => ({
      source: "job/" + j.id,
      revision: 1,
      content: j.output!,
      observed: new Date(j.reviewedAt!).toISOString(),
      kind: "result" as const,
    })),
  ];
}
export class Memory {
  constructor(readonly pool: Pool) {}
  protected async scoped<T>(office: Office, fn: (c: PoolClient) => Promise<T>) {
    if (!isOffice(office)) throw Error("Invalid office");
    const c = await this.pool.connect();
    try {
      await c.query("BEGIN");
      await c.query("SELECT set_config('companyos.office',$1,true)", [office]);
      const check = await c.query(
        "SELECT rolsuper OR rolbypassrls AS bypass FROM pg_roles WHERE rolname=current_user",
      );
      if (check.rows[0]?.bypass !== false)
        throw Error("Use a restricted memory role");
      const result = await fn(c);
      await c.query("COMMIT");
      return result;
    } catch (e) {
      await c.query("ROLLBACK");
      throw e;
    } finally {
      c.release();
    }
  }
  async sync(office: Office, items: Note[]) {
    return this.scoped(office, async (c) => {
      let inserted = 0;
      for (const n of items) {
        const args = [
          office,
          n.source,
          n.revision,
          n.content,
          n.observed,
          n.kind,
        ];
        const r = await c.query(
          "INSERT INTO companyos.notes(office,source,revision,content,observed_at,kind) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING",
          args,
        );
        if (!r.rowCount) {
          const old = await c.query(
            "SELECT 1 FROM companyos.notes WHERE office=$1 AND source=$2 AND revision=$3 AND content=$4 AND observed_at=$5 AND kind=$6",
            args,
          );
          if (!old.rowCount) throw Error("Conflicting revision");
        } else inserted++;
      }
      return inserted;
    });
  }
  async index(office: Office, n: Note, v: Vector) {
    return this.scoped(
      office,
      async (c) =>
        (
          await c.query(
            "UPDATE companyos.notes SET embedding=$1,encoder=$2 WHERE office=$3 AND source=$4 AND revision=$5 AND content=$6",
            [vector(v), v.encoder, office, n.source, n.revision, n.content],
          )
        ).rowCount,
    );
  }
  async recall(office: Office, query: string, v?: Vector) {
    return this.scoped(
      office,
      async (c) =>
        (
          await c.query(
            `WITH current_notes AS (
 SELECT DISTINCT ON (source) source, revision, content, observed_at, kind,search,embedding,encoder FROM companyos.notes WHERE office=$1 ORDER BY source,revision DESC
 ), ranked AS (
 SELECT source,revision,left(content,420) AS content,observed_at,kind,
 ts_rank(search,plainto_tsquery('english',$2)) AS lexical,
 CASE WHEN encoder=$3 THEN 1-(embedding <=> $4::vector) ELSE 0 END AS similarity FROM current_notes)
 SELECT * FROM ranked WHERE lexical>0 OR similarity>0.7 ORDER BY lexical DESC, similarity DESC, observed_at DESC,source LIMIT 3`,
            [
              office,
              query.slice(0, 200),
              v?.encoder ?? null,
              v ? vector(v) : null,
            ],
          )
        ).rows,
    );
  }
}
