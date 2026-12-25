import { readFileSync } from "node:fs";
import { createPrivateKey } from "node:crypto";
import { scaffold, pack, inspect } from "./workflows/workflow.ts";
const [action, file, key] = process.argv.slice(2);
if (!["new", "sign", "verify"].includes(action))
  throw Error("Choose new, sign or verify");
const source = () => JSON.parse(readFileSync(file, "utf8"));
console.log(
  JSON.stringify(
    action === "new"
      ? scaffold(file)
      : action === "sign"
        ? pack(source(), createPrivateKey(readFileSync(key)))
        : inspect(source()),
    null,
    2,
  ),
);
