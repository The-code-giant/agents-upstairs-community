import { sign, createPublicKey, verify, type KeyObject } from "node:crypto";
import { z } from "zod";
export const envelope = z
  .object({
    office: z.string().regex(/^[a-z0-9]{1,48}$/),
    installation: z.string().uuid(),
    topic: z.string().regex(/^[a-z][a-z0-9-]{1,32}\.[a-z][a-z0-9-]{1,32}$/),
    id: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/),
    at: z.number().int(),
    values: z.array(z.number().finite().min(-1e10).max(1e10)).min(1).max(12),
  })
  .strict();
export type Event = z.infer<typeof envelope>;
const bytes = (e: Event) =>
  Buffer.from("companyos/event/v1\n" + JSON.stringify(e));
export function publish(event: Event, key: KeyObject) {
  const body = envelope.parse(event);
  if (key.asymmetricKeyType !== "ed25519") throw Error("Ed25519 required");
  return { body, signature: sign(null, bytes(body), key).toString("base64") };
}
export function verifyEvent(raw: unknown, pem: string) {
  const { body, signature } = z
    .object({ body: envelope, signature: z.string().max(90) })
    .strict()
    .parse(raw);
  const key = createPublicKey(pem);
  if (
    key.asymmetricKeyType !== "ed25519" ||
    Math.abs(body.at - Date.now()) > 300000 ||
    !verify(null, bytes(body), key, Buffer.from(signature, "base64"))
  )
    throw Error("Rejected event");
  return body;
}
