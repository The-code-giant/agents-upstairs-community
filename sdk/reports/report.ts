import {
  createHash,
  createPublicKey,
  sign,
  verify,
  type KeyObject,
} from "node:crypto";
import { z } from "zod";
import { canonical, catalog } from "../../server/extensions/manifest.ts";
import { fingerprint } from "../../server/extensions/publish.ts";
const field = z.enum(["records", "due", "missing"]);
const schema = z
  .object({
    api: z.literal("companyos/report@1"),
    id: z.string().regex(/^[a-z][a-z0-9-]{2,45}$/),
    title: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9 .-]{1,55}$/),
    version: z
      .string()
      .regex(/^(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})$/),
    dependency: z
      .object({
        id: z.literal("pipeline-summary"),
        version: z.literal("1.0.0"),
        permission: z.literal("crm.summary"),
      })
      .strict(),
    routine: z
      .object({ weekday: z.literal("Friday"), enabled: z.literal(false) })
      .strict(),
    columns: z
      .array(field)
      .min(1)
      .max(3)
      .refine((xs) => new Set(xs).size === xs.length),
    example: z
      .array(z.enum(["due", "later", "missing"]))
      .min(1)
      .max(100),
  })
  .strict();
export type ReportSpec = z.infer<typeof schema>;
export const starter: ReportSpec = {
  api: "companyos/report@1",
  id: "weekly-sales",
  version: "1.0.0",
  title: "Weekly sales review",
  dependency: {
    id: "pipeline-summary",
    version: "1.0.0",
    permission: "crm.summary",
  },
  routine: { weekday: "Friday", enabled: false },
  columns: ["records", "due", "missing"],
  example: ["due", "later", "missing", "later", "due", "later"],
};
const envelope = z
  .object({
    spec: schema,
    publicKey: z.string().max(100),
    signature: z.string().max(100),
  })
  .strict();
const bytes = (spec: ReportSpec) => Buffer.from(canonical([spec.api, spec]));
export function signReport(raw: unknown, key: KeyObject) {
  const spec = schema.parse(raw);
  if (
    key.type !== "private" ||
    key.asymmetricKeyType !== "ed25519" ||
    spec.id === starter.id
  )
    throw Error("Choose a custom report ID and Ed25519 private key.");
  return {
    spec,
    publicKey: createPublicKey(key)
      .export({ type: "spki", format: "der" })
      .toString("base64"),
    signature: sign(null, bytes(spec), key).toString("base64"),
  };
}
export function inspectReport(raw: unknown) {
  let publisher = "Built in",
    spec = schema.parse(starter);
  if (raw !== "starter") {
    const doc = envelope.safeParse(raw);
    if (!doc.success)
      throw Error(
        "Choose a signed companyos/report@1 file using pipeline-summary 1.0.0 and a disabled Friday routine.",
      );
    spec = doc.data.spec;
    try {
      const key = createPublicKey({
        key: Buffer.from(doc.data.publicKey, "base64"),
        type: "spki",
        format: "der",
      });
      const sig = Buffer.from(doc.data.signature, "base64");
      if (
        key.asymmetricKeyType !== "ed25519" ||
        spec.id === starter.id ||
        key.export({ type: "spki", format: "der" }).toString("base64") !==
          doc.data.publicKey ||
        sig.toString("base64") !== doc.data.signature ||
        !verify(null, bytes(spec), key, sig)
      )
        throw Error();
      publisher = fingerprint(key);
    } catch {
      throw Error("Invalid report signature or reserved report ID.");
    }
  }
  const dep = spec.dependency;
  if (
    !catalog.some(
      (x) =>
        x.id === dep.id &&
        x.version === dep.version &&
        x.permission === dep.permission &&
        x.tool === "pipeline_leads",
    )
  )
    throw Error("This host needs the exact CRM pipeline connector.");
  const digest = createHash("sha256")
    .update(canonical([publisher, spec]))
    .digest("hex");
  const trial = {
    records: spec.example.length,
    due: spec.example.filter((x) => x === "due").length,
    missing: spec.example.filter((x) => x === "missing").length,
  };
  return { spec, publisher, digest, trial };
}
