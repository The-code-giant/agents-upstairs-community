import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { Holds } from "./holds.ts";
import {
  keys,
  identity,
  challenge,
  enrollment,
  signed,
  genuine,
  response,
  digest,
  register,
  respond,
  practiceText,
} from "../runtime/verifierProtocol.ts";
const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const deviceCommand = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("start") }).strict(),
  z
    .object({ kind: z.literal("pair"), binding: enrollment, fingerprint: hash })
    .strict(),
  z
    .object({
      kind: z.literal("request"),
      fingerprint: hash,
      expected: hash.optional(),
      revision: z.number().int().nonnegative(),
    })
    .strict(),
  z.object({ kind: z.literal("receive"), answer: response }).strict(),
  z
    .object({
      kind: z.literal("revoke"),
      fingerprint: hash,
      revision: z.number().int().nonnegative(),
    })
    .strict(),
]);
type Row = {
  office: string;
  binding: string;
  fingerprint: string;
  pending: number;
  seq: number;
  revoked: number;
  request: string | null;
  expected: string | null;
  outcome: string;
  last: number;
};
export class DeviceError extends Error {}
function guard(
  ok: unknown,
  msg = "This request changed or expired. Refresh and check the device.",
): asserts ok {
  if (!ok) throw new DeviceError(msg);
}
import { waiting } from "./deviceSchema.ts";
export class Devices {
  constructor(
    private db: DatabaseSync,
    private holds: Holds,
    private sample = false,
  ) {}
  private current(o: string) {
    return this.db
      .prepare("SELECT * FROM verifiers WHERE office=? AND revoked=0")
      .get(o) as Row | undefined;
  }
  private host(o: string) {
    return this.db
      .prepare("SELECT pub,secret FROM verifier_hosts WHERE office=?")
      .get(o) as { pub: string; secret: string } | undefined;
  }
  view(o: string) {
    const row = this.current(o);
    const history = this.db
      .prepare(
        "SELECT stamp,fingerprint,action FROM verifier_log WHERE office=? ORDER BY rowid DESC LIMIT 6",
      )
      .all(o);
    return {
      host: this.host(o)?.pub,
      held: this.holds.state(o).held,
      history,
      device: row && {
        fingerprint: row.fingerprint,
        revision: row.seq,
        pending: !!row.pending,
        outcome: row.outcome,
        last: row.last,
        request: row.request ? JSON.parse(row.request) : null,
      },
    };
  }
  run(o: string, command: unknown) {
    const c = deviceCommand.parse(command);
    const db = this.db;
    db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.current(o),
        h = this.host(o),
        state = this.holds.state(o);
      const log = (fingerprint: string, action: string, proof?: string) =>
        db
          .prepare("INSERT INTO verifier_log VALUES(?,?,?,?,?)")
          .run(o, Date.now(), fingerprint, action, proof ?? null);
      if (c.kind === "start") {
        guard(!state.held && !h);
        const { pub, secret } = keys();
        db.prepare("INSERT INTO verifier_hosts VALUES(?,?,?)").run(
          o,
          pub,
          secret,
        );
      } else if (c.kind === "pair") {
        const b = c.binding;
        guard(
          h &&
            !row &&
            !state.held &&
            b.office === o &&
            b.host === h.pub &&
            b.sample === this.sample &&
            identity(b) === c.fingerprint &&
            b.device !== h.pub,
        );
        guard(
          db
            .prepare(
              "INSERT OR IGNORE INTO verifiers VALUES(?,?,?,?,0,0,0,NULL,NULL,'Awaiting first signed check',0)",
            )
            .run(o, JSON.stringify(b), c.fingerprint, b.device).changes,
          "Use a new device identity.",
        );
        log(c.fingerprint, "Identity registered");
      } else {
        guard(row && h);
        const b = enrollment.parse(JSON.parse(row.binding));
        guard(
          identity(b) === row.fingerprint &&
            b.office === o &&
            b.host === h.pub &&
            b.sample === this.sample,
        );
        if (c.kind === "receive") {
          guard(row.request);
          const req = challenge.parse(JSON.parse(row.request).body);
          const { body, signature } = c.answer;
          guard(
            identity(req.binding) === row.fingerprint &&
              genuine(h.pub, req, JSON.parse(row.request).signature) &&
              req.seq === row.seq &&
              req.until > Date.now() &&
              identity(req) === body.challenge &&
              genuine(b.device, body, signature),
            "Receipt refused. Check the device, request and expiry.",
          );
          const stop = req.kind === "stop";
          guard(
            stop
              ? row.pending === req.generation &&
                  state.held &&
                  body.result === "stopped"
              : !row.pending &&
                  !state.held &&
                  req.generation === state.revision &&
                  body.result !== "stopped",
          );
          if (stop)
            db.prepare(
              "UPDATE stop_targets SET acknowledged=? WHERE office=? AND revision=? AND kind='Verifier' AND reference=?",
            ).run(Date.now(), o, row.pending, row.fingerprint);
          const result = stop
            ? "Stop acknowledged"
            : body.result === row.expected
              ? "Fingerprint matched"
              : "Mismatch · artifact rejected";
          db.prepare(
            "UPDATE verifiers SET pending=0,request=NULL,expected=NULL,seq=seq+1,outcome=?,last=? WHERE fingerprint=?",
          ).run(result, Date.now(), row.fingerprint);
          log(
            row.fingerprint,
            result,
            JSON.stringify({
              request: JSON.parse(row.request),
              expected: row.expected,
              answer: c.answer,
            }),
          );
        } else {
          guard(row.fingerprint === c.fingerprint && c.revision === row.seq);
          if (c.kind === "revoke") {
            db.prepare(
              "UPDATE verifiers SET revoked=1,seq=seq+1,request=NULL,expected=NULL WHERE fingerprint=?",
            ).run(row.fingerprint);
            log(row.fingerprint, "Revoked · device shutdown unconfirmed");
          } else {
            guard(
              row.pending
                ? state.held && !c.expected
                : !state.held && c.expected,
            );
            const body = challenge.parse({
              binding: b,
              seq: row.seq + 1,
              generation: row.pending || state.revision,
              nonce: randomUUID(),
              kind: row.pending ? "stop" : "verify",
              until: Date.now() + 600000,
            });
            const request = signed(body, h.secret);
            const label = row.pending
              ? "Waiting for stop acknowledgment"
              : "Waiting for signed result";
            db.prepare(
              "UPDATE verifiers SET seq=?,request=?,expected=?,outcome=? WHERE fingerprint=?",
            ).run(
              body.seq,
              JSON.stringify(request),
              c.expected ?? null,
              label,
              row.fingerprint,
            );
            log(row.fingerprint, label, identity(body));
          }
        }
      }
      const out = this.view(o);
      db.exec("COMMIT");
      return out;
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
}
export function practiceVerifier() {
  const host = new DatabaseSync(":memory:"),
    device = new DatabaseSync(":memory:");
  try {
    host.exec("CREATE TABLE work(office TEXT,body TEXT)");
    const holds = new Holds(host);
    const d = new Devices(host, holds, true);
    const o = "practice";
    const b = register(
      device,
      d.run(o, { kind: "start" }).host!,
      o,
      "fixture",
      true,
    );
    const fingerprint = identity(b);
    d.run(o, { kind: "pair", binding: b, fingerprint });
    const request = () =>
      d.run(o, {
        kind: "request",
        fingerprint,
        revision: d.view(o).device!.revision,
        ...(holds.state(o).held ? {} : { expected: digest(practiceText) }),
      }).device!.request;
    const first = respond(device, request());
    const result = d.run(o, { kind: "receive", answer: first }).device!.outcome;
    guard(result === "Fingerprint matched");
    const old = respond(device, request());
    holds.change(o, true, 0);
    let blocked = false;
    try {
      d.run(o, { kind: "receive", answer: old });
    } catch (e) {
      blocked = e instanceof DeviceError;
    }
    guard(blocked && waiting(host, o) === 1);
    const ack = d.run(o, {
      kind: "receive",
      answer: respond(device, request()),
    }).device!.outcome;
    guard(ack === "Stop acknowledged" && !waiting(host, o));
    holds.change(o, false, holds.current(o).revision);
    return { result, blocked, ack, resumed: !holds.state(o).held };
  } finally {
    device.close();
    host.close();
  }
}
