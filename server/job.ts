import { mkdirSync } from "node:fs";
import { Lab, isOffice } from "./lab.ts";
import { Runner } from "./runtime/runner.ts";
import type { Engine } from "./runtime/cli.ts";

const [office, event, employee, order, consent, mode] = process.argv.slice(2);
if (
  !isOffice(office) ||
  !event ||
  !employee ||
  !order ||
  consent !== "--use-subscription" ||
  (mode && mode !== "--resume")
) {
  console.error(
    "Usage: npm run job -- studio pilot-01 studio-researcher codex --use-subscription [--resume]",
  );
  process.exit(1);
}
mkdirSync(".data", { recursive: true, mode: 0o700 });
const lab = new Lab(".data/office.sqlite");
const runner = new Runner(lab);
const stop = () => runner.stop(office, event);
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
try {
  const job = await runner.run(
    office,
    { employee, event, chain: order.split(",") as Engine[] },
    mode === "--resume",
  );
  console.log(
    JSON.stringify(
      { state: job.state, attempts: job.attempts, output: job.output },
      null,
      2,
    ),
  );
  if (job.state !== "Awaiting review") process.exitCode = 2;
} finally {
  lab.db.close();
}
