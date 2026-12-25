import { readFileSync } from "node:fs";
import { createPrivateKey, createPublicKey } from "node:crypto";
import { signPlugin, starter } from "./extensions/hooks.ts";
import { fingerprint } from "../server/extensions/publish.ts";
const [keyPath, specPath] = process.argv.slice(2);
if (!keyPath)
  console.log(
    JSON.stringify(
      { ...starter, id: "my-journal", title: "My journal" },
      null,
      2,
    ),
  );
else if (!specPath) {
  console.error("Usage: sign-receipts.ts private.pem journal.json");
  process.exitCode = 1;
} else {
  const key = createPrivateKey(readFileSync(keyPath));
  const doc = signPlugin(JSON.parse(readFileSync(specPath, "utf8")), key);
  console.error("Publisher", fingerprint(createPublicKey(key)));
  console.log(JSON.stringify(doc, null, 2));
}
