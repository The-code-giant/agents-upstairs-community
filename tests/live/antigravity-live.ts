import { checkAntigravity } from "../../server/runtime/antigravityCheck.ts";
if (!process.argv.includes("--use-subscription"))
  throw Error(
    "Explicit --use-subscription required for one synthetic Neon call",
  );
const result = await checkAntigravity(AbortSignal.timeout(105000));
console.log(result);
if (result.status !== "fixture-passed") process.exitCode = 1;
