import { ReferenceIndex } from "./referenceIndex.ts";
import { Conversations } from "../conversation/conversations.ts";
import { Runner } from "../runtime/runner.ts";
import { Notebook } from "./notebook.ts";
import { Pool } from "pg";
import { Memory, notes } from "./memory.ts";
import { isOffice, Lab } from "../lab.ts";
import { existsSync } from "node:fs";
const [office, action, ...words] = process.argv.slice(2);
const url = process.env.COMPANYOS_MEMORY_URL;
if (
  !url ||
  !isOffice(office) ||
  !["sync", "search", "sync-references", "references"].includes(action) ||
  !existsSync(".data/office.sqlite")
)
  throw Error(
    "Specify a dedicated COMPANYOS_MEMORY_URL, existing office and sync or search",
  );
const dsn = new URL(url);
if (
  !["127.0.0.1", "localhost", "[::1]"].includes(dsn.hostname) ||
  dsn.search ||
  !["postgresql:", "postgres:"].includes(dsn.protocol)
)
  throw Error("Local PostgreSQL URL without extra parameters required");
const pool = new Pool({
  host: dsn.hostname === "[::1]" ? "::1" : dsn.hostname,
  port: Number(dsn.port || 5432),
  database: dsn.pathname.slice(1),
  user: decodeURIComponent(dsn.username),
  password: decodeURIComponent(dsn.password),
  connectionTimeoutMillis: 3000,
});
try {
  const mem = new Memory(pool);
  if (action === "sync-references" || action === "references") {
    const lab = new Lab(".data/office.sqlite", false);
    try {
      if (!lab.db.prepare("SELECT 1 FROM offices WHERE id=?").get(office))
        throw Error("Unknown office");
      const index = new ReferenceIndex(
        pool,
        new Notebook(new Conversations(new Runner(lab))),
      );
      if (action === "sync-references")
        console.log(await index.reconcile(office));
      else {
        const [employee, ...query] = words;
        if (!employee || !query.length)
          throw Error("Specify employee ID and search terms");
        console.table(
          await index.search(office, { employee }, query.join(" ")),
        );
      }
    } finally {
      lab.db.close();
    }
  } else if (action === "sync") {
    const lab = new Lab(".data/office.sqlite");
    try {
      console.log(await mem.sync(office, notes(lab, office)), "new revisions");
    } finally {
      lab.db.close();
    }
  } else console.table(await mem.recall(office, words.join(" ")));
} finally {
  await pool.end();
}
