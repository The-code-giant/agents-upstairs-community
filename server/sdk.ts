import { simulate } from "../sdk/extensions/extensions.ts";
import { lstatSync, realpathSync, readFileSync } from "node:fs";
import { createPublicKey, createPrivateKey } from "node:crypto";
import { manifest, readSkill, digest } from "./extensions/extensions.ts";
import {
  signCatalog,
  inspectCatalog,
  fingerprint,
  validate,
  pack,
} from "./extensions/publish.ts";
import { resolve } from "node:path";
const [cmd, file, key] = process.argv.slice(2);
if (cmd === "new") {
  console.log(
    JSON.stringify(
      manifest({
        id: file,
        title: "My checklist",
        version: "1.0.0",
        permission: "sample.read",
        tool: "local_checklist",
        skill: "Check the source and record the evidence.",
      }),
      null,
      2,
    ),
  );
} else {
  if (
    file.split(/[\\/]/).includes("..") ||
    !lstatSync(file).isFile() ||
    realpathSync(file) !== resolve(file) ||
    lstatSync(file).size > 8192
  )
    throw Error("Use a small regular file without links or traversal");
  const text = readFileSync(file, "utf8");
  if (cmd === "catalog") {
    console.log(
      JSON.stringify(
        signCatalog(JSON.parse(text), createPrivateKey(readFileSync(key))),
      ),
    );
  } else if (cmd === "verify-catalog") {
    console.log(
      JSON.stringify(
        inspectCatalog(
          JSON.parse(text),
          createPublicKey(readFileSync(key)),
        ).map((x) => x.spec),
      ),
    );
  } else if (cmd === "simulate") {
    const raw = file.endsWith(".md") ? readSkill(text) : JSON.parse(text);
    console.log(
      JSON.stringify(
        simulate(raw?.spec ? { bundle: raw } : { spec: manifest(raw) }),
        null,
        2,
      ),
    );
  } else if (cmd === "fingerprint") {
    if (!text.startsWith("-----BEGIN PUBLIC KEY-----"))
      throw Error("Use a public key");
    console.log(fingerprint(createPublicKey(text)));
  } else if (cmd === "verify") {
    const spec = validate(JSON.parse(text), createPublicKey(readFileSync(key)));
    console.log(JSON.stringify(spec));
  } else {
    const m = file.endsWith(".md")
      ? readSkill(text)
      : manifest(JSON.parse(text), cmd === "sign");
    if (cmd === "sign")
      console.log(JSON.stringify(pack(m, createPrivateKey(readFileSync(key)))));
    else if (cmd === "check")
      console.log(m.id, m.version, m.permission, digest(m));
    else throw Error("Use new, check, sign or verify");
  }
}
