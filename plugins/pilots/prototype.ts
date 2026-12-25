import { randomUUID, createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { canonical } from "../../server/extensions/manifest.ts";
import type { Office } from "../../src/contracts.ts";
const sha = (data: unknown) =>
  createHash("sha256").update(canonical(data)).digest("hex");
const text = z.string().trim().min(4).max(200);
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const version = { revision: z.uuid() };
const evidence = z.strictObject({
  build: digest,
  desktop: text,
  phone: text,
  target: z.enum(["Internal", "Public"]),
  notes: text,
});
const command = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("read") }),
  z.strictObject({
    kind: z.literal("idea"),
    ...version,
    rate: z.string().regex(/^(?:[1-9][0-9]?|[1-4][0-9]{2}|500)$/),
    signal: text,
    contrary: text,
    decision: z.enum(["Build", "Validate", "Pass"]),
  }),
  z.strictObject({ kind: z.literal("prototype"), ...version, digest }),
  z.strictObject({
    kind: z.literal("evidence"),
    ...version,
    scope: digest,
    proof: evidence,
  }),
  z.strictObject({ kind: z.literal("release"), ...version, digest }),
]);
export type Preview = {
  revision: string;
  idea?: {
    rate: string;
    signal: string;
    contrary: string;
    decision: "Build" | "Validate" | "Pass";
  };
  prototype?: string;
  implementation?: string;
  proof?: z.infer<typeof evidence>;
  candidate?: string;
  approved?: string;
};
export function prototype(db: DatabaseSync, office: Office, raw: unknown) {
  const cmd = command.parse(raw);
  db.exec(
    "CREATE TABLE IF NOT EXISTS app_practice(office TEXT PRIMARY KEY,body TEXT)",
  );
  db.prepare("INSERT OR IGNORE INTO app_practice VALUES(?,?)").run(
    office,
    JSON.stringify({ revision: randomUUID() }),
  );
  const source = String(
    db.prepare("SELECT body FROM app_practice WHERE office=?").get(office)!
      .body,
  );
  let preview: Preview = JSON.parse(source);
  if (cmd.kind === "read") return preview;
  if (cmd.revision !== preview.revision) throw Error("Stale decision");
  switch (cmd.kind) {
    case "idea": {
      const { rate, signal, contrary, decision } = cmd;
      if (signal.toLowerCase() === contrary.toLowerCase())
        throw Error("Record distinct evidence");
      const idea = { rate, signal, contrary, decision };
      preview = {
        idea,
        revision: cmd.revision,
        prototype:
          decision === "Build"
            ? sha([office, "quote-v1", idea, cmd.revision])
            : undefined,
      };
      break;
    }
    case "prototype":
      if (
        !preview.prototype ||
        preview.prototype !== cmd.digest ||
        preview.implementation
      )
        throw Error("Review prototype");
      preview.implementation = cmd.digest;
      break;
    case "evidence":
      if (
        !preview.implementation ||
        preview.implementation !== cmd.scope ||
        cmd.proof.desktop === cmd.proof.phone
      )
        throw Error("Check scope and devices");
      preview.proof = cmd.proof;
      preview.candidate = sha([
        office,
        preview.implementation,
        cmd.proof,
        cmd.revision,
      ]);
      delete preview.approved;
      break;
    case "release":
      if (
        !preview.proof ||
        preview.candidate !== cmd.digest ||
        preview.approved
      )
        throw Error("Review build");
      preview.approved = cmd.digest;
  }
  preview.revision = randomUUID();
  if (
    !db
      .prepare("UPDATE app_practice SET body=? WHERE office=? AND body=?")
      .run(JSON.stringify(preview), office, source).changes
  )
    throw Error("Refresh");
  return preview;
}
