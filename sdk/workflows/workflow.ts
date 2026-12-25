import {
  createHash,
  createPublicKey,
  sign,
  verify,
  type KeyObject,
} from "node:crypto";
import { z } from "zod";
const text = z.string().trim().min(3).max(500);
export const workflow = z
  .object({
    api: z.literal(1),
    publisher: z.string().regex(/^[a-z][a-z0-9-]{1,32}$/),
    id: z.string().regex(/^[a-z][a-z0-9-]{1,32}$/),
    version: z.string().regex(/^\d+\.\d+\.\d+$/),
    title: text.max(72),
    permissions: z.tuple([z.literal("internal.prepare")]),
    network: z.array(z.never()).max(0),
    trigger: z.enum(["manual", "pipeline.changed", "event"]),
    event: z
      .object({
        topic: z.string().regex(/^[a-z][a-z0-9-]{1,32}\.[a-z][a-z0-9-]{1,32}$/),
        fields: z
          .array(z.string().regex(/^[a-z][a-z0-9_]{0,32}$/))
          .min(1)
          .max(12)
          .refine((a) => new Set(a).size === a.length),
      })
      .strict()
      .optional(),
    steps: z
      .array(
        z
          .object({
            title: text.max(60),
            instruction: text,
            required: z.array(text.max(36)).min(1).max(5),
          })
          .strict(),
      )
      .min(1)
      .max(3),
  })
  .strict()
  .refine((x) => (x.trigger === "event") === !!x.event);
export type Workflow = z.infer<typeof workflow>;
export const sha = (s: string) => createHash("sha256").update(s).digest("hex");
export function scaffold(id: string): Workflow {
  return workflow.parse({
    api: 1,
    publisher: "local",
    id,
    version: "1.0.0",
    title: "Operations brief",
    permissions: ["internal.prepare"],
    network: [],
    trigger: "manual",
    steps: [
      {
        title: "Prepare brief",
        instruction:
          "Write a decision brief. Include the headings Evidence and Options. Label missing information explicitly.",
        required: ["Evidence", "Options"],
      },
    ],
  });
}
export function pack(raw: unknown, key: KeyObject) {
  const spec = workflow.parse(raw);
  if (key.asymmetricKeyType !== "ed25519") throw Error("Ed25519 required");
  const publicKey = String(
    createPublicKey(key).export({ type: "spki", format: "pem" }),
  );
  return {
    spec,
    publicKey,
    signature: sign(null, Buffer.from(JSON.stringify(spec)), key).toString(
      "base64",
    ),
  };
}
export function inspect(input: unknown) {
  const { spec, publicKey, signature } = z
    .object({
      spec: workflow,
      publicKey: z.string().max(160),
      signature: z.string().max(90),
    })
    .strict()
    .parse(input);
  const key = createPublicKey(publicKey);
  const canonical = JSON.stringify(spec);
  if (
    key.asymmetricKeyType !== "ed25519" ||
    !verify(null, Buffer.from(canonical), key, Buffer.from(signature, "base64"))
  )
    throw Error("Invalid signature");
  return {
    spec,
    slug: spec.publisher + "." + spec.id,
    hash: sha(canonical),
    publisherKey: sha(String(key.export({ type: "spki", format: "pem" }))),
  };
}
