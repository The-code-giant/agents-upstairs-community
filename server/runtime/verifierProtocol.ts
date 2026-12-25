import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  verify,
  randomUUID,
} from "node:crypto";
import { z } from "zod";
import type { DatabaseSync } from "node:sqlite";
import {
  constants,
  openSync,
  closeSync,
  fstatSync,
  readFileSync,
  realpathSync,
  lstatSync,
} from "node:fs";
import { isAbsolute } from "node:path";
export const digest = (bytes: string | Buffer) =>
  createHash("sha256").update(bytes).digest("hex");
export function keys() {
  const k = generateKeyPairSync("ed25519");
  return {
    pub: k.publicKey
      .export({ format: "der", type: "spki" })
      .toString("base64url"),
    secret: k.privateKey
      .export({ format: "der", type: "pkcs8" })
      .toString("base64url"),
  };
}
export const key = z.string().regex(/^MCowBQYDK2VwAyEA[A-Za-z0-9_-]{43}$/);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const id = z.string().uuid();
const office = z.string().regex(/^[a-z0-9]{1,64}$/);
export const enrollment = z
  .object({
    v: z.literal("cos-verifier-1"),
    office,
    host: key,
    device: key,
    target: hash,
    sample: z.boolean(),
  })
  .strict();
export const challenge = z
  .object({
    binding: enrollment,
    nonce: id,
    seq: z.number().int().positive().safe(),
    generation: z.number().int().nonnegative().safe(),
    until: z.number().int().positive().safe(),
    kind: z.enum(["verify", "stop"]),
  })
  .strict();
export const receipt = z
  .object({ challenge: hash, result: z.union([hash, z.literal("stopped")]) })
  .strict();
const signature = z.string().regex(/^[A-Za-z0-9_-]{86}$/);
export const ticket = z.object({ body: challenge, signature }).strict();
export const response = z.object({ body: receipt, signature }).strict();
export const identity = (v: unknown) => digest(JSON.stringify(v));
const message = (v: unknown) =>
  Buffer.from("CompanyOS/verifier/1/" + identity(v));
export function signed<T>(body: T, secret: string) {
  return {
    body,
    signature: sign(
      null,
      message(body),
      createPrivateKey({
        key: Buffer.from(secret, "base64url"),
        format: "der",
        type: "pkcs8",
      }),
    ).toString("base64url"),
  };
}
export function genuine(pub: string, body: unknown, sig: string) {
  const k = createPublicKey({
    key: Buffer.from(pub, "base64url"),
    format: "der",
    type: "spki",
  });
  return (
    k.asymmetricKeyType === "ed25519" &&
    k.export({ type: "spki", format: "der" }).toString("base64url") === pub &&
    verify(null, message(body), k, Buffer.from(sig, "base64url"))
  );
}
export const practiceText = "CompanyOS sample artifact\n";
function read(path: string) {
  if (
    !isAbsolute(path) ||
    realpathSync(path) !== path ||
    !lstatSync(path).isFile()
  )
    throw Error("Use the exact absolute path of a regular file");
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const s = fstatSync(fd);
    if (!s.isFile() || s.nlink !== 1 || s.size > 1048576)
      throw Error("Use a single file under 1 MiB");
    const data = readFileSync(fd);
    const after = fstatSync(fd);
    if (
      s.ctimeMs !== after.ctimeMs ||
      s.mtimeMs !== after.mtimeMs ||
      data.length !== s.size ||
      data.includes(0) ||
      !data.equals(Buffer.from(data.toString("utf8")))
    )
      throw Error("Use a stable UTF-8 text file");
    return digest(data);
  } finally {
    closeSync(fd);
  }
}
export function register(
  db: DatabaseSync,
  host: string,
  o: string,
  path: string,
  sample = false,
) {
  if (!sample) read(path);
  const { pub, secret } = keys();
  const binding = enrollment.parse({
    v: "cos-verifier-1",
    office: o,
    host,
    device: pub,
    target: digest(path),
    sample,
  });
  db.exec(
    "CREATE TABLE IF NOT EXISTS local_verifier(singleton INTEGER PRIMARY KEY CHECK(singleton=1),binding TEXT,secret TEXT,path TEXT,seq INTEGER)",
  );
  db.prepare("INSERT INTO local_verifier VALUES(1,?,?,?,0)").run(
    JSON.stringify(binding),
    secret,
    path,
  );
  return binding;
}
export function respond(db: DatabaseSync, input: unknown) {
  const { body, signature } = ticket.parse(input);
  db.exec("BEGIN IMMEDIATE");
  try {
    const local = db
      .prepare("SELECT * FROM local_verifier WHERE singleton=1")
      .get()!;
    const b = body.binding;
    if (
      JSON.stringify(b) !== local.binding ||
      b.target !== digest(String(local.path)) ||
      !genuine(b.host, body, signature) ||
      Number(local.seq) >= body.seq ||
      // Stops do not read the artifact. Never let a skewed clock block a stop.
      (body.kind === "verify" && body.until <= Date.now())
    )
      throw Error("Invalid, expired or replayed request");
    const result =
      body.kind === "stop"
        ? "stopped"
        : b.sample
          ? digest(practiceText)
          : read(String(local.path));
    const answer = signed(
      { challenge: identity(body), result },
      String(local.secret),
    );
    // Commit the receipt and the replay counter together. Cache only the
    // latest signed measurement, never the source bytes or the request.
    db.exec(
      "CREATE TABLE IF NOT EXISTS verifier_reply(singleton INTEGER PRIMARY KEY CHECK(singleton=1),request TEXT NOT NULL,answer TEXT NOT NULL)",
    );
    db.prepare("INSERT OR REPLACE INTO verifier_reply VALUES(1,?,?)").run(
      identity({ body, signature }),
      JSON.stringify(answer),
    );
    db.prepare("UPDATE local_verifier SET seq=?").run(body.seq);
    db.exec("COMMIT");
    return answer;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

// Read only a previously signed receipt. Never invoke the file reader or signer.
export function recoverReply(db: DatabaseSync, input: unknown) {
  const request = ticket.parse(input);
  const { body, signature } = request;
  const b = body.binding;
  if (
    !db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='verifier_reply'",
      )
      .get()
  )
    throw Error("No current receipt for this request");
  const row = db
    .prepare(
      `SELECT v.binding,v.path,v.seq,r.request,r.answer FROM local_verifier v
    JOIN verifier_reply r USING(singleton) WHERE v.singleton=1`,
    )
    .get();
  if (
    !row ||
    row.seq !== body.seq ||
    row.request !== identity(request) ||
    row.binding !== JSON.stringify(b) ||
    b.target !== digest(String(row.path)) ||
    !genuine(b.host, body, signature) ||
    (body.kind === "verify" && body.until <= Date.now())
  )
    throw Error("No current receipt for this request");
  let saved: z.infer<typeof response>;
  try {
    saved = response.parse(JSON.parse(String(row.answer)));
  } catch {
    throw Error("The saved receipt changed");
  }
  if (
    saved.body.challenge !== identity(body) ||
    (saved.body.result === "stopped") !== (body.kind === "stop") ||
    !genuine(b.device, saved.body, saved.signature)
  )
    throw Error("The saved receipt changed");
  return saved;
}
