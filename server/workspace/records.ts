import {
  createCipheriv,
  createDecipheriv,
  scryptSync,
  randomBytes,
} from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, writeFileSync, statSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { screenNote } from "./vault.ts";
const text = z.string();
const person = z.object({
  id: text,
  name: text,
  role: text,
  specialty: text.optional(),
  active: z.boolean(),
});
const archive = z
  .object({
    format: z.literal("companyos-records/1"),
    office: text,
    created: z.number(),
    quarantined: z.literal(true),
    profile: z.object({ name: text, objective: text }),
    employees: z.array(person),
    departments: z.array(text),
    reporting: z.array(z.object({ id: text, department: text, lead: text })),
    notes: z.array(
      z.object({
        source: text,
        text,
        at: text,
        expires: z.number().nullable(),
      }),
    ),
  })
  .strict();
const magic = Buffer.from("COSREC01"),
  max = 32 * 1024 * 1024;
function key(pass: string, salt: Buffer) {
  if (pass.trim().length < 16) throw Error("Use at least 16 characters");
  return scryptSync(pass, salt, 32, {
    N: 65536,
    r: 8,
    p: 1,
    maxmem: 128 * 1024 * 1024,
  });
}
export function readRecords(db:DatabaseSync,office:string,fallback?:{name:string;objective:string}) {
    const roster = db
      .prepare("SELECT body FROM staff_rosters WHERE office=?")
      .get(office);
    if (!roster) throw Error("Unknown office");
    return archive.parse({
      format: "companyos-records/1",
      office,
      created: Date.now(),
      quarantined: true,
      profile: db
        .prepare("SELECT name,objective FROM profiles WHERE office=?")
        .get(office) ?? fallback,
      employees: JSON.parse(String(roster.body)).employees,
      departments: [
        ...new Set(
          [
            ...(db
              .prepare(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='named_departments'",
              )
              .get()
              ? db
                  .prepare("SELECT name FROM named_departments WHERE office=?")
                  .all(office)
              : []),
            ...db
              .prepare(
                "SELECT department AS name FROM reporting WHERE office=? AND department<>''",
              )
              .all(office),
          ].map((row) => row.name),
        ),
      ],
      reporting: db
        .prepare("SELECT id,department,lead FROM reporting WHERE office=?")
        .all(office),
      notes: db
        .prepare(
          "SELECT k.source,k.text,k.at,l.expires FROM knowledge k LEFT JOIN knowledge_life l USING(office,id) WHERE k.office=? AND (l.expires IS NULL OR l.expires>?)",
        )
        .all(office, Date.now()),
    });
}
// Read only approved columns from one consistent transaction. Never restore executable state.
export function snapshot(db: DatabaseSync, office: string, pass: string) {
  db.exec("BEGIN");
  let bytes: Buffer;
  try {
    const records = readRecords(db,office);
    const json = JSON.stringify(records);
    screenNote(json);
    bytes = Buffer.from(json);
    if (bytes.length > max) throw Error("Record limit exceeded");
  } finally {
    db.exec("ROLLBACK");
  }
  const salt = randomBytes(16),
    iv = randomBytes(12),
    cipher = createCipheriv("aes-256-gcm", key(pass, salt), iv);
  cipher.setAAD(magic);
  return Buffer.concat([
    magic,
    salt,
    iv,
    cipher.update(bytes),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
}
export function inspectRecords(data: Buffer, office: string, pass: string) {
  if (
    data.length < 52 ||
    data.length > max + 52 ||
    !data.subarray(0, 8).equals(magic)
  )
    throw Error("Invalid records");
  const dec = createDecipheriv(
    "aes-256-gcm",
    key(pass, data.subarray(8, 24)),
    data.subarray(24, 36),
  );
  dec.setAAD(magic);
  dec.setAuthTag(data.subarray(-16));
  const records = archive.parse(
    JSON.parse(
      Buffer.concat([
        dec.update(data.subarray(36, -16)),
        dec.final(),
      ]).toString(),
    ),
  );
  if (records.office !== office) throw Error("Company mismatch");
  records.notes = records.notes.filter(
    (n) => n.expires === null || n.expires > Date.now(),
  );
  return records;
}
export function recoverRecords(
  data: Buffer,
  office: string,
  pass: string,
  path: string,
) {
  const records = inspectRecords(data, office, pass);
  if (!path.endsWith(".review.json"))
    throw Error("Expected a new .review.json file");
  writeFileSync(path, JSON.stringify(records, null, 2), {
    flag: "wx",
    mode: 0o600,
    flush: true,
  });
}
if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  try {
    const [action, office, input, output] = process.argv.slice(2);
    if (!output || process.stdin.isTTY) throw Error();
    const pass = readFileSync(0, "utf8").replace(/\r?\n$/, "");
    if (action === "save") {
      const db = new DatabaseSync(input, { readOnly: true });
      try {
        writeFileSync(output, snapshot(db, office, pass), {
          mode: 0o600,
          flag: "wx",
          flush: true,
        });
      } finally {
        db.close();
      }
    } else if (action === "recover" && statSync(input).size <= max + 52)
      recoverRecords(readFileSync(input), office, pass, output);
    else throw Error();
    console.log(
      action === "save"
        ? "Encrypted company records saved."
        : "Private plaintext review copy created. Check deletions and permissions before reuse.",
    );
  } catch {
    console.error(
      "Record operation failed. Check office, source, passphrase, size and unused output path.",
    );
    process.exitCode = 1;
  }
}
