import { createHash } from "node:crypto";
import { Memory, vector } from "./memory.ts";
import { Vault, screenNote } from "../workspace/vault.ts";
import type { Office } from "../../src/contracts.ts";
import type { Notebook } from "./notebook.ts";
import type { Pool } from "pg";

type Access = { employee: string; project?: string };
type Reference = {
  id: string;
  scope: string;
  target: string;
  source: string;
  recorded: number | null;
  expires: number | null;
  content: string;
};
function digest(office: Office, item: Reference) {
  return createHash("sha256")
    .update(JSON.stringify([office, item]))
    .digest("hex");
}
type Embedding = { encoder: string; values: number[] };

// SQLite is the authority. A PostgreSQL hit is only a candidate identifier.
export class ReferenceIndex extends Memory {
  constructor(
    pool: Pool,
    readonly notebook: Notebook,
  ) {
    super(pool);
  }
  private refs(o: Office, reader?: Access) {
    const c = this.notebook.c;
    if (reader && !c.people(o).some((e) => e.id === reader.employee)) return [];
    const rows = reader
      ? this.notebook.visible(o, reader.employee, reader.project)
      : this.notebook.all(o);
    const refs: Reference[] = [];
    for (const n of rows) {
      if (!["department", "person", "project"].includes(n.scope)) continue;
      const target = n.scope === "department" ? n.department : n.target;
      if (!target) continue;
      if (!reader) {
        if (n.scope === "person" && !c.people(o).some((e) => e.id === target))
          continue;
        if (
          n.scope === "department" &&
          !c.r.db
            .prepare("SELECT 1 FROM department_keys WHERE office=? AND id=?")
            .get(o, target)
        )
          continue;
        if (
          n.scope === "project" &&
          !c.r.db
            .prepare(
              "SELECT 1 FROM projects WHERE office=? AND id=? AND json_extract(body,'$.state')!='Canceled'",
            )
            .get(o, target)
        )
          continue;
      }
      refs.push({
        id: n.id,
        scope: n.scope,
        target,
        source: n.source,
        recorded: n.at,
        expires: n.expires,
        content: n.note,
      });
    }
    new Vault(c.r.lab).read(o);
    const company = c.r.db
      .prepare(
        "SELECT k.id,k.source,k.text,k.at,l.expires FROM knowledge k LEFT JOIN knowledge_life l USING(office,id) WHERE k.office=?",
      )
      .all(o);
    for (const n of company)
      refs.push({
        id: String(n.id),
        scope: "company",
        target: o,
        source: String(n.source),
        recorded: Date.parse(String(n.at)),
        expires: n.expires === null ? null : Number(n.expires),
        content: String(n.text),
      });
    return refs
      .filter((n) => {
        try {
          screenNote(n.source + " " + n.content);
          return !n.expires || n.expires > Date.now();
        } catch {
          return false;
        }
      })
      .map((n) => ({ ...n, digest: digest(o, n) }));
  }
  async reconcile(o: Office) {
    return this.scoped(o, async (db) => {
      await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
        "companyos-references/" + o,
      ]);
      const items = this.refs(o);
      const deleted = await db.query(
        "DELETE FROM companyos.reference_index WHERE office=$1 AND NOT(id=ANY($2::text[]))",
        [o, items.map((n) => n.id)],
      );
      let changes = 0;
      for (const n of items) {
        const result = await db.query(
          `INSERT INTO companyos.reference_index AS r(office,id,digest,scope,target,source,recorded,expires,content)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
        ON CONFLICT(office,id) DO UPDATE SET digest=excluded.digest,scope=excluded.scope,target=excluded.target,source=excluded.source,recorded=excluded.recorded,expires=excluded.expires,content=excluded.content,embedding=NULL,encoder=NULL
        WHERE r.digest<>excluded.digest`,
          [
            o,
            n.id,
            n.digest,
            n.scope,
            n.target,
            n.source,
            n.recorded,
            n.expires,
            n.content,
          ],
        );
        changes += result.rowCount ?? 0;
      }
      return { changes, removed: deleted.rowCount };
    });
  }
  async embed(
    o: Office,
    id: string,
    encoder: string,
    encode: (text: string) => Promise<number[]>,
  ) {
    if (!encoder.trim()) throw Error("Missing encoder");
    const ref = this.refs(o).find((n) => n.id === id);
    if (!ref) return false;
    const cached = await this.scoped(o, async (db) =>
      db.query(
        "SELECT encoder FROM companyos.reference_index WHERE office=$1 AND id=$2 AND digest=$3",
        [o, id, ref.digest],
      ),
    );
    if (!cached.rowCount || cached.rows[0].encoder === encoder) return false;
    const values = await encode(ref.content);
    if (!this.refs(o).some((n) => n.digest === ref.digest)) return false;
    return this.scoped(
      o,
      async (db) =>
        !!(
          await db.query(
            "UPDATE companyos.reference_index SET embedding=$1,encoder=$2 WHERE office=$3 AND id=$4 AND digest=$5 AND encoder IS DISTINCT FROM $2",
            [vector({ encoder, values }), encoder, o, id, ref.digest],
          )
        ).rowCount,
    );
  }
  async search(o: Office, reader: Access, q: string, v?: Embedding) {
    const keys = this.refs(o, reader).map((n) => n.digest);
    if (!keys.length) return [];
    const hits = await this.scoped(
      o,
      async (db) =>
        (
          await db.query(
            `WITH ranked AS (
     SELECT digest,recorded,ts_rank(search,plainto_tsquery('english',$3)) lexical,
     CASE WHEN encoder=$4 THEN 1-(embedding <=> $5::vector) ELSE 0 END similarity
     FROM companyos.reference_index WHERE office=$1 AND digest=ANY($2::text[])
     AND (expires IS NULL OR expires>extract(epoch from clock_timestamp())*1000))
     SELECT digest FROM ranked WHERE lexical>0 OR similarity>0.7 ORDER BY lexical DESC,similarity DESC,recorded DESC NULLS LAST,digest LIMIT 3`,
            [
              o,
              keys,
              q.slice(0, 200),
              v?.encoder ?? null,
              v ? vector(v) : null,
            ],
          )
        ).rows,
    );
    const current = new Map(this.refs(o, reader).map((n) => [n.digest, n]));
    return hits.flatMap((row) => {
      const ref = current.get(row.digest);
      return ref ? [{ ...ref, content: ref.content.slice(0, 420) }] : [];
    });
  }
}

// This connector boundary never persists customer content. The host owns the grant.
export type CustomerKey = {
  office: Office;
  employee: string;
  customer: string;
};
export async function customerReference(
  notebook: Notebook,
  key: CustomerKey,
  grant: (key: Readonly<CustomerKey>) => boolean,
  read: (key: Readonly<CustomerKey>) => Promise<string>,
) {
  const request = Object.freeze({ ...key });
  const allowed = () =>
    request.customer.trim().length > 0 &&
    notebook.c.people(request.office).some((e) => e.id === request.employee) &&
    grant(request) === true;
  if (!allowed()) return;
  const text = await read(request);
  if (!allowed()) return;
  screenNote(text);
  return text.slice(0, 420);
}
