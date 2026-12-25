import { checkContainer, receipt, type Receipt } from "../runtime/containerCheck.ts";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  realpathSync,
  lstatSync,
  openSync,
  constants,
  closeSync,
  readFileSync,
  fstatSync,
} from "node:fs";
import { isAbsolute, join } from "node:path";
import { z } from "zod";
import type { Office } from "../../src/contracts.ts";
import type { Runner } from "../runtime/runner.ts";

const hash = (s: unknown) =>
  createHash("sha256").update(JSON.stringify(s)).digest("hex");
const change = {
  docker: z.boolean().optional(),
  base: z.string().length(64),
  source: z.string().max(100),
  text: z.string().max(16384),
};
export const patchCommand = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("open") }).strict(),
  z.object({ kind: z.literal("review"), ...change }).strict(),
  z.object({ kind: z.literal("discard"), id: z.string().uuid() }).strict(),
  z
    .object({ kind: z.literal("download"), id: z.string().uuid(), ...change })
    .strict(),
]);
type Command = z.infer<typeof patchCommand>;
type Target = { root: string; file: string };
export class PatchError extends Error {}
function check(
  ok: unknown,
  message = "The file changed or is unavailable. Reopen it and check the host settings.",
): asserts ok {
  if (!ok) throw new PatchError(message);
}
function clean(s: string) {
  check(
    s.length > 0 &&
      Buffer.byteLength(s) <= 16384 &&
      Buffer.from(s).toString() === s &&
      !/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069\ufeff]/u.test(
        s,
      ) &&
      s.endsWith("\n"),
    "Use plain UTF-8 text up to 16 KB with LF line endings and a final newline.",
  );
  return s;
}
export async function gitTarget({ root, file }: Target, guard = () => {}) {
  guard();
  check(
    isAbsolute(root) &&
      realpathSync(root) === root &&
      file.length <= 200 &&
      file.split("/").every((v) => /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(v)),
  );
  const path = join(root, file);
  check(realpathSync(path) === path && lstatSync(path).isFile());
  function git(args: string[], input?: string) {
    guard();
    return new Promise<string>((resolve, reject) => {
      const proc = execFile(
        "git",
        [
          "--no-replace-objects",
          "-c",
          "core.hooksPath=/dev/null",
          "-c",
          "core.fsmonitor=false",
          ...args,
        ],
        {
          cwd: root,
          encoding: "utf8",
          timeout: 2000,
          maxBuffer: 65536,
          env: {
            PATH: process.env.PATH,
            GIT_CONFIG_NOSYSTEM: "1",
            GIT_CONFIG_GLOBAL: "/dev/null",
            GIT_OPTIONAL_LOCKS: "0",
            GIT_NO_LAZY_FETCH: "1",
            GIT_TERMINAL_PROMPT: "0",
            LC_ALL: "C",
          },
        },
        (err, stdout) =>
          err
            ? reject(
                new PatchError(
                  "Git could not verify this file. Check the shared path, commit and index.",
                ),
              )
            : resolve(stdout),
      );
      proc.stdin?.on("error", reject);
      proc.stdin?.end(input);
    });
  }
  check((await git(["rev-parse", "--show-toplevel"])) === root + "\n");
  const head = (await git(["rev-parse", "--verify", "HEAD"])).trim();
  check(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(head));
  const entry = await git(["ls-tree", head, "--", file]);
  const parts = /^(100644|100755) blob ([a-f0-9]+)\t/.exec(entry);
  check(
    parts &&
      entry === parts[0] + file + "\n" &&
      (await git(["ls-files", "--stage", "--", file])) ===
        parts[1] + " " + parts[2] + " 0\t" + file + "\n",
  );
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = fstatSync(fd);
    check(
      stat.isFile() &&
        stat.nlink === 1 &&
        stat.size <= 16384 &&
        Boolean(stat.mode & 0o100) === (parts[1] === "100755"),
    );
    const bytes = readFileSync(fd);
    const text = clean(bytes.toString("utf8"));
    check(
      bytes.equals(Buffer.from(text)) &&
        (await git(["hash-object", "--stdin", "--no-filters"], text)).trim() ===
          parts[2],
    );
    return {
      file,
      head,
      text,
      key: hash([root, file]),
      identity: [stat.dev, stat.ino],
      verify: (patch: string) =>
        git(
          ["apply", "--check", "--cached", "--whitespace=nowarn", "-"],
          patch,
        ),
    };
  } finally {
    closeSync(fd);
  }
}
function build(file: string, before: string, after: string) {
  check(before !== after, "Make a change before reviewing.");
  const a = before.slice(0, -1).split("\n"),
    b = after.slice(0, -1).split("\n");
  check(
    a.length <= 1024 && b.length <= 1024,
    "Use a file with at most 1,024 lines.",
  );
  // Bound the longest common subsequence table to just over 2 MiB.
  const matches = Array.from(
    { length: a.length + 1 },
    () => new Uint16Array(b.length + 1),
  );
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--) {
      matches[i][j] =
        a[i] === b[j]
          ? 1 + matches[i + 1][j + 1]
          : Math.max(matches[i + 1][j], matches[i][j + 1]);
    }
  const lines: string[] = [];
  for (let i = 0, j = 0; i < a.length || j < b.length;) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      lines.push(" " + a[i++]);
      j++;
    } else if (
      j === b.length ||
      (i < a.length && matches[i + 1][j] >= matches[i][j + 1])
    )
      lines.push("-" + a[i++]);
    else lines.push("+" + b[j++]);
  }
  check(
    lines
      .filter((x) => x[0] !== "+")
      .map((x) => x.slice(1) + "\n")
      .join("") === before &&
      lines
        .filter((x) => x[0] !== "-")
        .map((x) => x.slice(1) + "\n")
        .join("") === after,
  );
  return [
    "diff --git a/" + file + " b/" + file,
    "--- a/" + file,
    "+++ b/" + file,
    "@@ -1," + a.length + " +1," + b.length + " @@",
    ...lines,
    "",
  ].join("\n");
}

export class PatchDesk {
  constructor(
    private r: Runner,
    private sample: boolean,
    private config = () => process.env.COMPANYOS_PATCH_TARGETS,
    private enabled = (o: Office) =>
      (process.env.COMPANYOS_DOCKER_OFFICES ?? "")
        .split(",")
        .map((s) => s.trim())
        .includes(o),
    private verify: (
      file: string,
      before: string,
      after: string,
      patch: string,
      signal: AbortSignal,
    ) => Promise<Receipt> = checkContainer,
  ) {
    r.db.exec(
      "CREATE TABLE IF NOT EXISTS patch_checks(id TEXT PRIMARY KEY,office TEXT,body TEXT); CREATE TABLE IF NOT EXISTS patch_reviews(target TEXT PRIMARY KEY,office TEXT UNIQUE,id TEXT UNIQUE,seal TEXT,expires INTEGER); CREATE TABLE IF NOT EXISTS patch_exports(id TEXT PRIMARY KEY,office TEXT,stamp INTEGER,base TEXT,digest TEXT,source TEXT)",
    );
  }
  private target(o: Office, guard: () => void) {
    guard();
    if (this.sample)
      return {
        file: "docs/welcome.md",
        key: hash(["demo", o]),
        head: "practice",
        identity: [0, 0],
        text: "# Welcome\n\nOpen the team directory.\n",
        verify: (_patch: string) => {},
      };
    const map = JSON.parse(this.config() || "{}");
    check(
      Object.hasOwn(map, o),
      "No file shared. Ask the host to set COMPANYOS_PATCH_TARGETS for this office.",
    );
    return gitTarget(
      z.object({ root: z.string(), file: z.string() }).strict().parse(map[o]),
      guard,
    );
  }
  private proof(o: Office, id: string) {
    const row = this.r.db
      .prepare("SELECT body FROM patch_checks WHERE office=? AND id=?")
      .get(o, id);
    return row ? receipt.parse(JSON.parse(String(row.body))) : undefined;
  }
  async run(
    o: Office,
    c: Command,
    authorized = () => true,
    signal = new AbortController().signal,
  ) {
    const db = this.r.db;
    if (c.kind === "discard") {
      db.exec("BEGIN IMMEDIATE");
      try {
        check(
          db
            .prepare("DELETE FROM patch_reviews WHERE office=? AND id=?")
            .run(o, c.id).changes,
          "Review already closed. Reopen the file.",
        );
        db.prepare("DELETE FROM patch_checks WHERE office=? AND id=?").run(
          o,
          c.id,
        );
        db.exec("COMMIT");
        return { released: true };
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    }
    const revision = this.r.holds.state(o).revision;
    const guard = () => {
      const state = this.r.holds.state(o);
      check(
        !signal.aborted &&
          authorized() &&
          !state.held &&
          state.revision === revision,
        "Workspace paused or changed. Reopen before reviewing.",
      );
    };
    const version = () =>
      Number(db.prepare("PRAGMA data_version").get()!.data_version);
    const initial = version();
    check(
      !this.r.holds.state(o).held,
      "Resume the office before preparing changes.",
    );
    const t = await this.target(o, guard);
    let patch = "";
    if (c.kind !== "open") {
      patch = build(t.file, t.text, clean(c.text));
      await t.verify(patch);
      const fresh = await this.target(o, guard);
      check(
        fresh.key === t.key &&
          fresh.head === t.head &&
          fresh.text === t.text &&
          hash(fresh.identity) === hash(t.identity),
        "File changed during verification. Reopen before reviewing.",
      );
    }
    guard();
    const base = hash([
      o,
      t.key,
      t.head,
      t.identity,
      t.text,
      this.r.holds.state(o).revision,
    ]);
    const info = this.r.list(o);
    const drafts = info.jobs
      .filter(
        (j) =>
          j.state === "Accepted" &&
          j.office === o &&
          !info.conflicts.some((conflict) => conflict.event === j.event) &&
          j.integrity === "verified" &&
          !j.sourceCheck.stale &&
          j.output &&
          !this.r.holds.employee(o, j.employee).held &&
          info.team.employees.some((p) => p.id === j.employee && p.active),
      )
      .map((j) => ({
        id: j.id,
        author: info.team.employees.find((p) => p.id === j.employee)!.name,
        event: j.event,
        text: j.output!.replace(/\n?$/, "\n"),
      }));
    if (c.kind === "open") {
      const active = db
        .prepare(
          "SELECT id,expires FROM patch_reviews WHERE office=? AND expires>?",
        )
        .get(o, Date.now());
      const blocked = db
        .prepare(
          "SELECT expires FROM patch_reviews WHERE target=? AND office<>? AND expires>?",
        )
        .get(t.key, o, Date.now());
      return {
        blockedUntil: Number(blocked?.expires ?? 0),
        file: t.file,
        revision: t.head,
        base,
        text: t.text,
        drafts,
        dockerAvailable: this.enabled(o),
        active: active
          ? { ...active, verification: this.proof(o, String(active.id)) }
          : undefined,
        sample: this.sample,
      };
    }
    check(
      c.base === base,
      "The revision changed. Reopen the file and review again.",
    );
    const draft = drafts.find((j) => j.id === c.source);
    check(
      c.source === "" || draft?.text === c.text,
      "Draft changed or no longer available. Reopen the file.",
    );
    const digest = createHash("sha256").update(patch).digest("hex");
    const employee = info.jobs.find((j) => j.id === c.source)?.employee;
    const hold = () =>
      employee ? this.r.holds.employee(o, employee).revision : 0;
    const originalHold = hold();
    let verification: Receipt | undefined;
    if (c.kind === "review" && c.docker) {
      check(this.enabled(o), "Docker checks are disabled for this office.");
      check(
        !db
          .prepare(
            "SELECT 1 FROM patch_reviews WHERE (office=? OR target=?) AND expires>?",
          )
          .get(o, t.key, Date.now()),
        "A review is already open. Try again after it ends.",
      );
      const valid = () =>
        !signal.aborted &&
        authorized() &&
        this.enabled(o) &&
        this.r.holds.state(o).revision === revision &&
        hold() === originalHold &&
        initial === version();
      check(valid(), "Office changed. Compare again.");
      const controller = new AbortController();
      const stop = () => controller.abort();
      signal.addEventListener("abort", stop, { once: true });
      const timer = setInterval(() => {
        try {
          if (!valid()) stop();
        } catch {
          stop();
        }
      }, 200);
      try {
        verification = receipt.parse(
          await this.verify(t.file, t.text, c.text, patch, controller.signal),
        );
        check(
          verification.patch === digest &&
            verification.output ===
              createHash("sha256").update(c.text).digest("hex"),
          "Docker checked a different file.",
        );
        check(
          !controller.signal.aborted && valid(),
          "Check interrupted. Compare again.",
        );
        const after = await this.target(o, guard);
        check(
          after.key === t.key &&
            after.head === t.head &&
            after.text === t.text &&
            hash(after.identity) === hash(t.identity),
          "File changed during Docker verification. Reopen and compare again.",
        );
        if (draft) {
          const latest = this.r.list(o);
          check(
            !latest.conflicts.some((x) => x.event === draft.event) &&
              latest.jobs.some(
                (j) =>
                  j.id === draft.id &&
                  j.employee === employee &&
                  j.state === "Accepted" &&
                  j.integrity === "verified" &&
                  !j.sourceCheck.stale &&
                  j.output?.replace(/\n?$/, "\n") === c.text,
              ) &&
              latest.team.employees.some((x) => x.id === employee && x.active),
            "The draft changed. Reopen the file.",
          );
        }
        check(
          !controller.signal.aborted && valid(),
          "Check interrupted. Compare again.",
        );
      } finally {
        clearInterval(timer);
        signal.removeEventListener("abort", stop);
      }
    } else if (c.kind === "download") {
      verification = this.proof(o, c.id);
      check(
        !!verification === !!c.docker && (!verification || this.enabled(o)),
        "Verification changed. Reopen before downloading.",
      );
    }
    const seal = hash([
      base,
      c.source,
      digest,
      originalHold,
      ...(verification ? [verification] : []),
    ]);
    db.exec("BEGIN IMMEDIATE");
    try {
      // No awaits between the final authority check and receipt commit.
      guard();
      check(initial === version(), "Office changed. Reopen before reviewing.");
      const now = Date.now();
      db.prepare("DELETE FROM patch_reviews WHERE expires<=?").run(now);
      db.exec(
        "DELETE FROM patch_checks WHERE id NOT IN (SELECT id FROM patch_reviews) AND id NOT IN (SELECT id FROM patch_exports)",
      );
      if (c.kind === "review") {
        const id = randomUUID(),
          expires = now + 600000;
        check(
          db
            .prepare("INSERT OR IGNORE INTO patch_reviews VALUES(?,?,?,?,?)")
            .run(t.key, o, id, seal, expires).changes,
          "A review is already open. Your edits are still here. Try again after the reservation ends.",
        );
        if (verification)
          db.prepare("INSERT INTO patch_checks VALUES(?,?,?)").run(
            id,
            o,
            JSON.stringify(verification),
          );
        db.exec("COMMIT");
        return { id, patch, digest, expires, verification };
      }
      check(
        db
          .prepare(
            "DELETE FROM patch_reviews WHERE target=? AND office=? AND id=? AND seal=?",
          )
          .run(t.key, o, c.id, seal).changes,
        "Review expired or changed. Reopen before downloading.",
      );
      db.prepare("INSERT INTO patch_exports VALUES(?,?,?,?,?,?)").run(
        c.id,
        o,
        now,
        base,
        digest,
        c.source,
      );
      db.exec("COMMIT");
      return { patch, digest, verification };
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
}
