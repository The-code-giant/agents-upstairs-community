import {
  createPublicKey,
  createHash,
  sign,
  verify,
  type KeyObject,
} from "node:crypto";
import { canonical, manifest, catalog, type Manifest } from "./manifest.ts";
function payload(input: unknown) {
  const m = manifest(input, true);
  // Older signed files can have an ID introduced by a later catalog.
  if (
    catalog.some(
      (c) =>
        c.id === m.id &&
        (!m.id.startsWith("companyos--") || canonical(m) === canonical(c)),
    )
  )
    throw Error("Reserved extension name");
  return Buffer.from(canonical(["companyos/extension@2", m]));
}
export function fingerprint(key: KeyObject) {
  return createHash("sha256")
    .update(key.export({ type: "spki", format: "der" }))
    .digest("hex");
}
export function pack(spec: Manifest, key: KeyObject) {
  if (key.asymmetricKeyType !== "ed25519") throw Error("Ed25519 required");
  return {
    spec,
    publicKey: createPublicKey(key)
      .export({ type: "spki", format: "pem" })
      .toString(),
    publisher: fingerprint(createPublicKey(key)),
    signature: sign(null, payload(spec), key).toString("base64"),
  };
}
export function validate(bundle: ReturnType<typeof pack>, trusted: KeyObject) {
  const embedded = embeddedKey(bundle);
  if (
    !trusted.equals(embedded) ||
    trusted.asymmetricKeyType !== "ed25519" ||
    fingerprint(trusted) !== bundle.publisher ||
    !verify(
      null,
      payload(bundle.spec),
      trusted,
      Buffer.from(bundle.signature, "base64"),
    )
  )
    throw Error("Publisher or signature mismatch");
  return manifest(bundle.spec, true);
}

export type Bundle = ReturnType<typeof pack>;
export function inspect(bundle: Bundle) {
  return validate(bundle, embeddedKey(bundle));
}
function embeddedKey(bundle: Bundle) {
  if (
    !bundle ||
    Object.keys(bundle).sort().join(",") !==
      "publicKey,publisher,signature,spec" ||
    typeof bundle.publicKey !== "string" ||
    bundle.publicKey.length > 256 ||
    !/^-----BEGIN PUBLIC KEY-----/.test(bundle.publicKey) ||
    typeof bundle.signature !== "string" ||
    !/^[A-Za-z0-9+/]{86}==$/.test(bundle.signature)
  )
    throw Error("Invalid signed package");
  const key = createPublicKey(bundle.publicKey);
  if (
    key.export({ type: "spki", format: "pem" }).toString() !== bundle.publicKey
  )
    throw Error("Invalid public key");
  return key;
}

const catalogFormat = "companyos/private-catalog@1";
function collection(items: Bundle[]) {
  if (!Array.isArray(items) || !items.length || items.length > 12)
    throw Error("Include 1 to 12 signed packages.");
  const seen = new Set<string>();
  for (const item of items) {
    const spec = inspect(item);
    if (item.publisher !== items[0].publisher || seen.has(spec.id))
      throw Error("Use one publisher and unique package IDs.");
    seen.add(spec.id);
  }
  return Buffer.from(canonical([catalogFormat, items]));
}

export function signCatalog(specs: Manifest[], key: KeyObject) {
  if (!Array.isArray(specs) || specs.length > 12)
    throw Error("Supply a list of up to 12 manifests.");
  const items = specs.map((s) => pack(s, key));
  const signature = sign(null, collection(items), key).toString("base64");
  const result = { format: catalogFormat, items, signature };
  inspectCatalog(result);
  return result;
}

export function inspectCatalog(raw: unknown, trusted?: KeyObject): Bundle[] {
  const c = raw as ReturnType<typeof signCatalog>;
  if (
    !c ||
    Object.keys(c).sort().join(",") !== "format,items,signature" ||
    c.format !== catalogFormat ||
    typeof c.signature !== "string" ||
    !/^[A-Za-z0-9+/]{86}==$/.test(c.signature) ||
    Buffer.byteLength(JSON.stringify(c)) > 8192
  )
    throw Error("Use a signed private catalog up to 8 KB.");
  const bytes = collection(c.items);
  const key = embeddedKey(c.items[0]);
  if (
    (trusted && !key.equals(trusted)) ||
    !verify(null, bytes, key, Buffer.from(c.signature, "base64"))
  )
    throw Error("Catalog publisher or signature mismatch.");
  return c.items;
}
