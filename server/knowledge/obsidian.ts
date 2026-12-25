import { crc32 } from "node:zlib";
import { createHash } from "node:crypto";
import type { Office } from "../../src/contracts.ts";
import { Vault, screenNote, type Entry } from "../workspace/vault.ts";
import type { Lab } from "../lab.ts";
import { z } from "zod";

// Stored ZIP entries. Names are generated from IDs only. No extraction or path input.
function archive(files: Map<string, string>) {
  const local: Buffer[] = [],
    central: Buffer[] = [];
  let offset = 0;
  for (const [path, text] of files) {
    const name = Buffer.from(path),
      body = Buffer.from(text);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50);
    h.writeUInt16LE(20, 4);
    h.writeUInt16LE(33, 12);
    h.writeUInt32LE(crc32(body), 14);
    h.writeUInt32LE(body.length, 18);
    h.writeUInt32LE(body.length, 22);
    h.writeUInt16LE(name.length, 26);
    const d = Buffer.alloc(46);
    d.writeUInt32LE(0x02014b50);
    d.writeUInt16LE(20, 4);
    h.copy(d, 6, 4);
    d.writeUInt32LE(offset, 42);
    local.push(h, name, body);
    central.push(d, name);
    offset += h.length + name.length + body.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(files.size, 8);
  end.writeUInt16LE(files.size, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}
const identity = z.string().regex(/^[a-f0-9]{64}$/);
const proposal = z
  .object({
    office: z.string(),
    root: identity,
    revision: identity,
    text: z.string().trim().min(1).max(1250),
  })
  .strict();
const resolution = z
  .object({ against: identity, text: z.string().trim().min(1).max(1250) })
  .strict()
  .optional();
const request = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("preview"), proposal, resolution }).strict(),
  z
    .object({
      kind: z.literal("confirm"),
      proposal,
      resolution,
      digest: identity,
    })
    .strict(),
]);
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
function safe(source: string, text: string) {
  screenNote(source + " " + text);
  if (
    /^(?:from|to|subject|received|return-path|mime-version|message-id|delivered-to|content-type):/im.test(
      text,
    ) ||
    /\.eml$|\.mbox$/i.test(source)
  )
    throw Error("Raw email is not supported");
}
export class Obsidian {
  constructor(
    readonly lab: Lab,
    readonly vault: Vault,
  ) {
    lab.db.exec(
      "CREATE TABLE IF NOT EXISTS note_import(office TEXT,id TEXT,receipt TEXT NOT NULL,PRIMARY KEY(office,id),FOREIGN KEY(office,id) REFERENCES knowledge(office,id) ON DELETE CASCADE)",
    );
  }
  private active(o: Office, id?: string) {
    this.vault.read(o);
    return this.lab.db
      .prepare(
        "SELECT k.id,k.source,k.text,k.at,c.root,l.expires,i.receipt FROM knowledge k JOIN note_chain c USING(office,id) LEFT JOIN knowledge_life l USING(office,id) LEFT JOIN note_import i USING(office,id) WHERE k.office=? AND (? IS NULL OR c.root=?) ORDER BY k.rowid LIMIT 5001",
      )
      .all(o, id ?? null, id ?? null) as (Entry & {
      root: string;
      receipt: string | null;
    })[];
  }
  fingerprints(o: Office) {
    const rows = this.active(o);
    if (rows.length > 5000)
      throw Error("Compare individual notes in libraries over 5,000 notes.");
    return rows.flatMap((n) => {
      try {
        safe(n.source, n.text);
      } catch {
        return [];
      }
      return [{ root: n.root, digest: hash(n.text), receipt: n.receipt }];
    });
  }
  export(o: Office) {
    if (!/^[a-z0-9]+$/.test(o)) throw Error("Invalid office");
    const files = new Map<string, string>();
    const rows = this.active(o);
    if (rows.length > 5000) throw Error("Export exceeds 5000 notes");
    const index = [
      "# Company knowledge",
      "Plaintext copies remain readable after access is revoked. Protect this folder.",
      "Only current company notes are included. Private notes and revision history stay in Agents Upstairs.",
    ];
    let omitted = 0;
    for (const n of rows) {
      try {
        safe(n.source, n.text);
        identity.parse(n.root);
        identity.parse(n.id);
      } catch {
        omitted++;
        continue;
      }
      const label = n.source.replace(/[^\p{L}\p{N} ._-]/gu, " ");
      const fence = "~".repeat(
        Math.max(
          3,
          ...Array.from(n.text.matchAll(/~+/g), (m) => m[0].length + 1),
        ),
      );
      const metadata = [
        "---",
        "companyos: 1",
        "office: " + o,
        "root: " + n.root,
        "revision: " + n.id,
        "recorded: " + n.at,
        "---",
      ];
      files.set(
        o + "/" + n.root + ".md",
        [
          ...metadata,
          "",
          "# " + label,
          "",
          fence + "text",
          n.text,
          fence,
          "",
        ].join("\n"),
      );
      index.push("- [" + label + "](" + n.root + ".md) · " + n.at);
    }
    index.push("Excluded during screening · " + omitted);
    files.set(o + "/Index.md", index.join("\n\n") + "\n");
    return archive(files);
  }
  transfer(o: Office, raw: unknown) {
    const input = request.parse(raw),
      p = input.proposal;
    if (p.office !== o) throw Error("Choose a file from this company.");
    const [current] = this.active(o, p.root);
    const now = Date.now();
    if (!current || (current.expires != null && current.expires <= now))
      throw Error("This note is missing or expired. Choose a current export.");
    const conflict = current.id !== p.revision;
    const base = conflict
      ? (this.lab.db
          .prepare(
            "SELECT text,at,expires FROM note_archive WHERE office=? AND root=? AND id=? AND purge>? AND (expires IS NULL OR expires>?)",
          )
          .get(o, p.root, p.revision, now, now) as
          Pick<Entry, "text" | "at" | "expires"> | undefined)
      : current;
    if (!base)
      throw Error(
        "The original version is no longer available. Export again before editing.",
      );
    safe(current.source, current.text);
    safe(current.source, base.text);
    safe(current.source, p.text);
    if (
      input.resolution &&
      (!conflict || input.resolution.against !== current.id)
    )
      throw Error("The company note changed. Compare again before saving.");
    const expires = Math.min(
      current.expires ?? Infinity,
      base.expires ?? Infinity,
    );
    const common = {
      source: current.source,
      before: current.text,
      currentAt: current.at,
      against: current.id,
      expires: Number.isFinite(expires) ? expires : null,
    };
    const receipt = hash(JSON.stringify(p));
    const seen = this.lab.db
      .prepare(
        "SELECT 1 FROM note_import WHERE office=? AND id=? AND receipt=?",
      )
      .get(o, current.id, receipt);
    if (seen || p.text === current.text || p.text === base.text) {
      if (input.kind === "confirm") throw Error("Already saved or unchanged.");
      return { ...common, state: "unchanged" as const };
    }
    if (conflict && !input.resolution) {
      if (input.kind === "confirm")
        throw Error("The company note changed. Compare again before saving.");
      return {
        ...common,
        state: "conflict" as const,
        original: base.text,
        originalAt: base.at,
      };
    }
    const text = input.resolution?.text ?? p.text;
    safe(current.source, text);
    if (text === current.text)
      throw Error(
        "This matches the current note. Keep the company version instead.",
      );
    const digest = hash(JSON.stringify([p, current.id, common.expires, text]));
    if (input.kind === "preview")
      return { ...common, state: "ready" as const, digest, text };
    if (input.digest !== digest)
      throw Error(
        "The note or proposed wording changed. Compare again before saving.",
      );
    const db = this.lab.db;
    db.exec("SAVEPOINT markdown_edit");
    try {
      this.vault.handle(o, {
        kind: "save",
        previous: current.id,
        until: common.expires ?? undefined,
        draft: { source: current.source, text },
      });
      const saved = db
        .prepare(
          "INSERT INTO note_import SELECT office,id,? FROM note_chain WHERE office=? AND root=? AND id<>?",
        )
        .run(receipt, o, p.root, current.id);
      if (saved.changes !== 1) throw Error("Unable to verify this edit.");
      db.exec("RELEASE markdown_edit");
    } catch (error) {
      db.exec("ROLLBACK TO markdown_edit; RELEASE markdown_edit");
      throw error;
    }
    return { state: "saved" as const };
  }
}
