import { createPublicKey, randomBytes, verify } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

function publicKey(spki: unknown) {
  if (typeof spki !== "string" || spki.length > 180) throw Error();
  const key = createPublicKey({
    format: "der",
    type: "spki",
    key: Buffer.from(spki, "base64"),
  });
  if (
    key.asymmetricKeyType !== "ec" ||
    key.asymmetricKeyDetails?.namedCurve !== "prime256v1"
  )
    throw Error();
  return key;
}
const random = () => randomBytes(32).toString("base64url");
export class RememberedBrowser {
  private pending = new Map<
    string,
    { id: string; expires: number; origin: string }
  >();
  constructor(private db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS trusted_browsers(id TEXT PRIMARY KEY,owner TEXT NOT NULL,origin TEXT NOT NULL,spki TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS browser_sessions(digest TEXT PRIMARY KEY,device TEXT NOT NULL);`);
  }
  enroll(spki: unknown, origin: string) {
    publicKey(spki);
    const id = random();
    this.db
      .prepare(
        "INSERT INTO trusted_browsers VALUES(?,(SELECT salt FROM local_owner WHERE id=1),?,?)",
      )
      .run(id, origin, String(spki));
    return id;
  }
  private device(id: unknown, origin: string) {
    if (typeof id !== "string" || id.length !== 43) throw Error();
    const device = this.db
      .prepare(
        "SELECT spki FROM trusted_browsers WHERE id=? AND origin=? AND owner=(SELECT salt FROM local_owner WHERE id=1)",
      )
      .get(id, origin);
    if (!device) throw Error();
    return device;
  }
  challenge(id: string, origin: string) {
    this.device(id, origin);
    const now = Date.now();
    for (const [nonce, c] of this.pending)
      if (c.expires <= now) this.pending.delete(nonce);
    if (this.pending.size >= 128) throw Error();
    const nonce = random();
    this.pending.set(nonce, { id, origin, expires: now + 60000 });
    return { nonce };
  }
  authenticate(id: string, origin: string, nonce: string, signature: string) {
    const c = this.pending.get(nonce);
    this.pending.delete(nonce);
    if (
      !c ||
      c.id !== id ||
      c.origin !== origin ||
      c.expires <= Date.now() ||
      typeof signature !== "string"
    )
      throw Error();
    const key = publicKey(this.device(id, origin).spki);
    if (
      !verify(
        "sha256",
        Buffer.from(
          JSON.stringify(["Agents Upstairs sign-in", origin, id, nonce]),
        ),
        { key, dsaEncoding: "ieee-p1363" },
        Buffer.from(signature, "base64"),
      )
    )
      throw Error();
    return id;
  }
  revoke(digest: string) {
    const db = this.db;
    db.exec("SAVEPOINT forget_browser");
    try {
      const device = db
        .prepare("SELECT device FROM browser_sessions WHERE digest=?")
        .get(digest)?.device;
      if (typeof device === "string") {
        db.prepare("DELETE FROM trusted_browsers WHERE id=?").run(device);
        db.prepare(
          "DELETE FROM local_signins WHERE digest IN (SELECT digest FROM browser_sessions WHERE device=?)",
        ).run(device);
        db.prepare("DELETE FROM browser_sessions WHERE device=?").run(device);
      }
      db.prepare("DELETE FROM local_signins WHERE digest=?").run(digest);
      db.exec("RELEASE forget_browser");
    } catch (e) {
      db.exec("ROLLBACK TO forget_browser; RELEASE forget_browser");
      throw e;
    }
  }
}
