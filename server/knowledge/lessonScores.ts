import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import type { DatabaseSync } from "node:sqlite";
import { screenNote } from "../workspace/vault.ts";

const text = z
  .string()
  .trim()
  .min(1)
  .max(240)
  .refine((x) => !/[\p{Cc}\p{Cf}]/u.test(x));
const pair = z.tuple([text, text]);
const sample = z.object({ example: text, expected: text }).strict();
const usage = z
  .object({
    tokens: z.number().int().min(0).max(10000000).nullable(),
    seconds: z.number().finite().min(0).max(86400).nullable(),
  })
  .strict();
const command = z.discriminatedUnion("step", [
  z
    .object({ step: z.literal("lock"), cases: z.tuple([sample, sample]) })
    .strict(),
  z
    .object({
      step: z.literal("score"),
      id: z.string().uuid(),
      before: pair,
      after: pair,
      baseline: usage,
      candidate: usage,
    })
    .strict(),
  z.object({ step: z.literal("discard"), id: z.string().uuid() }).strict(),
]);
const normal = (s: string) => s.normalize("NFC").trim();
const key = (s: string) =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
const hash = (secret: Buffer, value: string) =>
  createHmac("sha256", secret).update(value).digest("hex");
type Lock = {
  office: string;
  pin: string;
  expires: number;
  secret: Buffer;
  keys: string[];
  timer: ReturnType<typeof setTimeout>;
};
const locks = new WeakMap<DatabaseSync, Map<string, Lock>>();
export function initScores(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS lesson_case_keys(office TEXT PRIMARY KEY,secret BLOB NOT NULL);
 CREATE TABLE IF NOT EXISTS lesson_cases(office TEXT,fingerprint TEXT,PRIMARY KEY(office,fingerprint));
 CREATE TABLE IF NOT EXISTS lesson_scores(office TEXT,id TEXT,pin TEXT,summary TEXT,lesson TEXT,PRIMARY KEY(office,id));
 CREATE INDEX IF NOT EXISTS lesson_scores_pin ON lesson_scores(office,pin);`);
}
export type Score = {
  id: string;
  at: number;
  before: boolean[];
  after: boolean[];
  regressions: number;
  gains: number;
  baseline: z.infer<typeof usage>;
  candidate: z.infer<typeof usage>;
};
export function scoresFor(db: DatabaseSync, office: string) {
  const map = new Map<string, Score[]>();
  for (const row of db
    .prepare(
      "SELECT lesson,summary FROM lesson_scores WHERE office=? AND lesson IS NOT NULL ORDER BY rowid DESC",
    )
    .all(office)) {
    const id = String(row.lesson),
      history = map.get(id) ?? [];
    history.push(JSON.parse(String(row.summary)) as Score);
    map.set(id, history);
  }
  return map;
}
export function recordScores(
  db: DatabaseSync,
  office: string,
  pin: string,
  lesson: string,
) {
  db.prepare(
    "UPDATE lesson_scores SET lesson=? WHERE office=? AND pin=? AND lesson IS NULL",
  ).run(lesson, office, pin);
}
export function scoreAnswers(
  db: DatabaseSync,
  office: string,
  pin: string,
  source: string[],
  input: unknown,
) {
  const action = command.parse(input);
  let pending = locks.get(db);
  if (!pending) {
    pending = new Map();
    locks.set(db, pending);
  }
  const release = (id: string) => {
    const v = pending!.get(id);
    if (v) {
      clearTimeout(v.timer);
      v.secret.fill(0);
      pending!.delete(id);
    }
  };
  if (action.step === "lock") {
    if (pending.size >= 32) throw Error("Finish an open comparison first.");
    const examples = action.cases.map((c) => key(c.example));
    if (
      examples[0] === examples[1] ||
      examples.some(
        (x) => x.length < 8 || source.some((s) => key(s).includes(x)),
      )
    )
      throw Error(
        "Use two distinct new examples outside the original assignment and rules.",
      );
    for (const c of action.cases) {
      screenNote(c.example);
      screenNote(c.expected);
    }
    const id = randomUUID(),
      secret = randomBytes(32);
    db.exec("SAVEPOINT reserve_lesson_cases");
    try {
      db.prepare("INSERT OR IGNORE INTO lesson_case_keys VALUES(?,?)").run(
        office,
        randomBytes(32),
      );
      const salt = Buffer.from(
        db
          .prepare("SELECT secret FROM lesson_case_keys WHERE office=?")
          .get(office)!.secret as Uint8Array,
      );
      for (const example of examples)
        if (
          !db
            .prepare("INSERT OR IGNORE INTO lesson_cases VALUES(?,?)")
            .run(office, hash(salt, example)).changes
        )
          throw Error("An example was used before. Choose two fresh cases.");
      db.exec("RELEASE reserve_lesson_cases");
    } catch (error) {
      db.exec("ROLLBACK TO reserve_lesson_cases; RELEASE reserve_lesson_cases");
      throw error;
    }
    const duration = 15 * 60000;
    const expires = Date.now() + duration;
    const timer = setTimeout(() => release(id), duration);
    timer.unref();
    pending.set(id, {
      office,
      pin,
      expires,
      secret,
      keys: action.cases.map((c) => hash(secret, normal(c.expected))),
      timer,
    });
    return { step: "locked" as const, id, expires };
  }
  const lock = pending.get(action.id);
  if (
    !lock ||
    lock.office !== office ||
    lock.pin !== pin ||
    Date.now() >= lock.expires
  )
    throw Error("This comparison expired or changed. Start with fresh cases.");
  if (action.step === "discard") {
    release(action.id);
    return { step: "discarded" as const };
  }
  const evaluate = (values: string[]) =>
    values.map((x, i) => {
      screenNote(x);
      return hash(lock.secret, normal(x)) === lock.keys[i];
    });
  const before = evaluate(action.before),
    after = evaluate(action.after);
  const summary: Score = {
    id: action.id,
    at: Date.now(),
    before,
    after,
    regressions: before.filter((ok, i) => ok && !after[i]).length,
    gains: after.filter((ok, i) => ok && !before[i]).length,
    baseline: action.baseline,
    candidate: action.candidate,
  };
  db.prepare("INSERT INTO lesson_scores VALUES(?,?,?,?,NULL)").run(
    office,
    action.id,
    pin,
    JSON.stringify(summary),
  );
  release(action.id);
  return { step: "scored" as const, summary };
}
