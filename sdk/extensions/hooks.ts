import {
  createHash,
  createPublicKey,
  sign,
  verify,
  type KeyObject,
} from "node:crypto";
import { z } from "zod";
import { canonical } from "../../server/extensions/manifest.ts";
import { fingerprint } from "../../server/extensions/publish.ts";

const style = z
  .object({
    density: z.enum(["compact", "roomy"]),
    accent: z.enum(["clay", "sage", "ink"]),
  })
  .strict();
const schema = z
  .object({
    api: z.literal("companyos/hooks@1"),
    id: z.string().regex(/^[a-z][a-z0-9-]{2,47}$/),
    version: z.string().regex(/^\d{1,5}\.\d{1,5}\.\d{1,5}$/),
    title: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9 .-]{1,55}$/),
    action: z
      .object({
        on: z.literal("project.accepted@1"),
        add: z.literal("local-receipt"),
      })
      .strict(),
    filter: style,
  })
  .strict();
export type ReceiptPlugin = z.infer<typeof schema>;
export const starter: ReceiptPlugin = {
  api: "companyos/hooks@1",
  id: "office-receipts",
  version: "1.0.0",
  title: "Office journal",
  action: { on: "project.accepted@1", add: "local-receipt" },
  filter: { density: "roomy", accent: "sage" },
};
const bundle = z
  .object({
    spec: schema,
    publicKey: z.string().max(100),
    signature: z.string().max(100),
  })
  .strict();
const payload = (spec: ReceiptPlugin) =>
  Buffer.from(canonical([spec.api, spec]));
export function signPlugin(raw: unknown, key: KeyObject) {
  if (key.asymmetricKeyType !== "ed25519" || key.type !== "private")
    throw Error("Use an Ed25519 private key.");
  const spec = schema.parse(raw);
  return {
    spec,
    publicKey: createPublicKey(key)
      .export({ type: "spki", format: "der" })
      .toString("base64"),
    signature: sign(null, payload(spec), key).toString("base64"),
  };
}
export function inspectPlugin(raw: unknown) {
  let spec = starter,
    publisher = "Built in";
  if (raw !== "starter") {
    const doc = bundle.parse(raw);
    spec = doc.spec;
    const key = createPublicKey({
      key: Buffer.from(doc.publicKey, "base64"),
      type: "spki",
      format: "der",
    });
    const sig = Buffer.from(doc.signature, "base64");
    if (
      spec.id === starter.id ||
      key.asymmetricKeyType !== "ed25519" ||
      key.export({ type: "spki", format: "der" }).toString("base64") !==
        doc.publicKey ||
      sig.toString("base64") !== doc.signature ||
      !verify(null, payload(spec), key, sig)
    )
      throw Error("Invalid receipt plugin.");
    publisher = fingerprint(key);
  }
  return {
    spec,
    publisher,
    digest: createHash("sha256")
      .update(canonical([publisher, spec]))
      .digest("hex"),
  };
}
