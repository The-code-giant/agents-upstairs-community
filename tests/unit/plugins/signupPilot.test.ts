import { DatabaseSync } from "node:sqlite";
import { createHmac, randomBytes } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import { SignupPilot, SignupConflict } from "../../../plugins/pilots/signupPilot.ts";
const now = 1800000000000,
  day = 86400000;
const person = (user: string, created = now) => ({
  user,
  address: user + "@sample.invalid",
  created,
});
function setup() {
  const db = new DatabaseSync(":memory:"),
    key = randomBytes(32);
  const p = new SignupPilot(db, "cloud", "tenant", key, () => now);
  function event(user: string, msg = "msg_1", created = now) {
    const raw = Buffer.from(
      JSON.stringify({
        type: "user.created",
        instance_id: "tenant",
        data: {
          id: user,
          created_at: created,
          primary_email_address_id: "mail",
          email_addresses: [
            { id: "mail", email_address: person(user).address },
          ],
        },
      }),
    );
    const ts = String(now / 1000);
    const signature = createHmac("sha256", key)
      .update(msg + "." + ts + ".")
      .update(raw)
      .digest("base64");
    const headers = new Headers({
      "svix-id": msg,
      "svix-timestamp": ts,
      "svix-signature": "v1," + signature,
    });
    return { raw, headers, accept: () => p.receive(raw, headers) };
  }
  return { db, key, p, event };
}
test("raw signed signup rejects stale, altered and cross-tenant deliveries and deduplicates retries", () => {
  const { db, key, p, event } = setup();
  const e = event("new");
  assert.throws(() =>
    p.receive(Buffer.concat([e.raw, Buffer.from(" ")]), e.headers),
  );
  assert.throws(
    () =>
      new SignupPilot(db, "cloud", "other", key, () => now).receive(
        e.raw,
        e.headers,
      ),
    SignupConflict,
  );
  assert.throws(() =>
    new SignupPilot(db, "cloud", "tenant", key, () => now + 300001).receive(
      e.raw,
      e.headers,
    ),
  );
  assert.deepEqual(p.report(), []);
  assert.equal(e.accept(), "new");
  for (let i = 0; i < 5; i++) assert.equal(e.accept(), "duplicate");
  assert.equal(event("new", "again").accept(), "existing");
  assert.throws(() => event("other").accept(), SignupConflict);
  assert.equal(p.report()[0].accounts, 1);
  p.milestone("new", "failure", now);
  assert.equal(p.report()[0].blocked, 1);
  assert.match(p.draft("new").body, /help/);
  p.milestone("new", "activated", now);
  assert.throws(() => p.draft("new"));
  assert.throws(() => p.milestone("new", "returned", now));
  assert.equal(p.report()[0].blocked, 0);
});
test("historical rows require explicit preview and cannot become fresh via replay", () => {
  const { p, event } = setup();
  const batch = [person("old", now - day * 15), person("legacy")];
  const preview = p.preview(batch);
  assert.deepEqual(p.report(), []);
  assert.throws(
    () => p.importLegacy([batch[1]], preview.revision),
    SignupConflict,
  );
  assert.equal(p.importLegacy(batch, preview.revision), 2);
  assert.throws(() => p.importLegacy(batch, preview.revision), SignupConflict);
  assert.equal(event("legacy").accept(), "existing");
  assert.throws(() => p.draft("legacy"));
  assert.throws(
    () => p.preview([{ ...batch[1], user: "changed" }]),
    SignupConflict,
  );
  p.milestone("old", "activated", now - 10 * day);
  p.milestone("old", "returned", now - day);
  assert.deepEqual(p.report(), [
    { legacy: 1, accounts: 2, activated: 1, retained: 1, blocked: 0 },
  ]);
});
test("source cursor advances atomically across timestamp ties and stale pages", () => {
  const { p, key, db } = setup();
  const start = p.position();
  const row = (seq: number) => ({
    event: "e" + seq,
    person: person("u" + seq, now - day * 5),
    position: { ts: now, seq },
  });
  assert.throws(() => p.replay(start, [row(1), row(0)]));
  assert.throws(() =>
    p.replay(
      start,
      Array.from({ length: 26 }, (_, i) => row(i)),
    ),
  );
  assert.deepEqual(p.report(), []);
  const next = p.replay(start, [row(1), row(2)]);
  assert.throws(() => p.replay(start, [row(3)]), SignupConflict);
  assert.throws(
    () => p.replay(next, [row(3), { ...row(4), event: "e1" }]),
    SignupConflict,
  );
  assert.equal(p.report()[0].accounts, 2);
  assert.deepEqual(p.position(), next);
  assert.throws(() => p.draft("u1"));
  assert.deepEqual(
    new SignupPilot(db, "studio", "tenant", key, () => now).report(),
    [],
  );
});

test("provider IDs cannot collide with source cursor events", () => {
  const { p, event } = setup();
  event("first", "replay-row").accept();
  p.replay(p.position(), [
    { person: person("second"), position: { ts: now, seq: 1 }, event: "row" },
  ]);
  assert.equal(p.report()[0].accounts, 2);
});
