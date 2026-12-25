import { createPrivateKey } from "node:crypto";
import { readFileSync } from "node:fs";
import { starter, signReport, inspectReport } from "./reports/report.ts";
const [action, path, key] = process.argv.slice(2);
const read = () => JSON.parse(readFileSync(path, "utf8"));
if (action === "new")
  console.log(JSON.stringify({ ...starter, id: "my-sales-report" }, null, 2));
else if (action === "sign") {
  const file = signReport(read(), createPrivateKey(readFileSync(key)));
  console.error("Publisher", inspectReport(file).publisher);
  console.log(JSON.stringify(file, null, 2));
} else if (action === "verify")
  console.log(JSON.stringify(inspectReport(read()), null, 2));
else throw Error("Choose new, sign or verify.");
