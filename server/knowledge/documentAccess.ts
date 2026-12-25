import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { Office } from "../../src/contracts.ts";
import type { Project } from "../projects/projects.ts";
import { screenNote } from "../workspace/vault.ts";

const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const sha = z.string().regex(/^[0-9a-f]{64}$/);
export const documentInput = z
  .object({
    name: z
      .string()
      .min(1)
      .max(120)
      .regex(/^[^\\/:\p{C}]+\.(txt|md)$/iu),
    employee: z.string().min(1),
    first: z.number().int().min(1).max(262145),
    last: z.number().int().min(1).max(262145),
    fileHash: sha,
    excerptHash: sha,
    text: z.string().max(3000),
    confirm: z.literal(true),
    pageToken: z.string().uuid().optional(),
  })
  .strict();
export type DocumentReceipt = Omit<
  z.infer<typeof documentInput>,
  "text" | "confirm" | "pageToken"
> & {
  reportMonth?: string;
  processor?: string;
  page?: import("../research/publicPage.ts").PageSource;
  nonce: string;
  at: number;
  state: "Approved" | "Private draft" | "Released" | "Revoked" | "Closed";
  event?: string;
  draftHash?: string;
  releasedHash?: string;
};
export type DocumentPin = {
  reportMonth?: string;
  id: string;
  step: string;
  revision: number;
  nonce: string;
  hash: string;
};
export function documentSchema(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS private_excerpts(office TEXT,project TEXT,nonce TEXT UNIQUE,excerpt TEXT,draft TEXT,PRIMARY KEY(office,project));
 CREATE TRIGGER IF NOT EXISTS purge_project_excerpt AFTER UPDATE ON projects
 WHEN coalesce(json_extract(NEW.body,'$.document.state'),'') NOT IN ('Approved','Private draft') OR json_extract(NEW.body,'$.state') IN ('Canceled','Complete')
 BEGIN DELETE FROM private_excerpts WHERE office=NEW.office AND project=NEW.id; END;
 CREATE TRIGGER IF NOT EXISTS remove_project_excerpt AFTER DELETE ON projects BEGIN DELETE FROM private_excerpts WHERE office=OLD.office AND project=OLD.id; END;`);
}
export function approveExcerpt(
  input: z.infer<typeof documentInput>,
  employee: string,
): DocumentReceipt {
  const { text, confirm, pageToken, ...meta } = input;
  if (
    !confirm ||
    meta.employee !== employee ||
    !text.trim() ||
    Buffer.byteLength(text) > 6000 ||
    text.split("\n").length !== meta.last - meta.first + 1 ||
    digest(text) !== meta.excerptHash ||
    /[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069\p{Cs}]/u.test(text)
  )
    throw Error("Review the exact document lines and specialist again.");
  screenNote(text);
  screenNote(meta.name);
  return { ...meta, nonce: randomUUID(), at: Date.now(), state: "Approved" };
}
export function readExcerpt(
  db: DatabaseSync,
  o: Office,
  actor: string,
  pin: DocumentPin,
) {
  const row = db
    .prepare(
      "SELECT p.body,e.excerpt FROM projects p JOIN private_excerpts e ON p.office=e.office AND p.id=e.project WHERE p.office=? AND p.id=? AND p.revision=? AND e.nonce=?",
    )
    .get(o, pin.id, pin.revision, pin.nonce);
  if (!row) return;
  const p = JSON.parse(String(row.body)) as Project,
    d = p.document;
  if (
    p.state !== "Assigned" ||
    p.actor !== actor ||
    p.step !== pin.step ||
    p.tickets.at(-1)?.employee !== actor ||
    !d ||
    d.reportMonth !== pin.reportMonth ||
    d.employee !== actor ||
    d.state !== "Approved" ||
    d.nonce !== pin.nonce ||
    d.excerptHash !== pin.hash ||
    digest(String(row.excerpt)) !== pin.hash
  )
    return;
  return String(row.excerpt);
}
export function privateReview(
  db: DatabaseSync,
  o: Office,
  id: string,
  revision: number,
) {
  const row = db
    .prepare(
      "SELECT p.body,e.excerpt,e.draft,e.nonce FROM projects p JOIN private_excerpts e ON p.office=e.office AND p.id=e.project WHERE p.office=? AND p.id=? AND p.revision=?",
    )
    .get(o, id, revision);
  if (!row)
    throw Error("Private material is unavailable. Refresh the project.");
  const p = JSON.parse(String(row.body)) as Project,
    d = p.document;
  if (
    !d ||
    d.nonce !== row.nonce ||
    !["Approved", "Private draft"].includes(d.state) ||
    digest(String(row.excerpt)) !== d.excerptHash ||
    (d.state === "Private draft" &&
      (!row.draft || digest(String(row.draft)) !== d.draftHash))
  )
    throw Error("Private material changed. Revoke access before continuing.");
  return {
    excerpt: String(row.excerpt),
    draft: d.state === "Private draft" ? String(row.draft) : undefined,
  };
}
