// Test child only. Parent kills this process after the first durable answer.
import { Lab } from "../../server/lab";
import { Runner } from "../../server/runtime/runner";
import { OfficeService } from "../../server/operations/officeService";
import { Conversations } from "../../server/conversation/conversations";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
if (!process.send || !/^reads-[a-f0-9-]{36}\.sqlite$/.test(process.argv[2]))
  throw Error("Test IPC required");
const lab = new Lab(join(tmpdir(), process.argv[2]));
const runner = new Runner(
  lab,
  async (_, p) => {
    if (p.includes("second question")) await new Promise(() => {});
    return { status: "ok", text: "Surviving observation", tokens: 11 };
  },
  6,
  200000,
);
const board = new OfficeService(new Conversations(runner));
const reader = (name: string) =>
  runner.team
    .apply("studio", { kind: "ownerHire", role: "Researcher", name })
    .employees.at(-1)!.id;
board.start("studio", {
  id: randomUUID(),
  employee: "studio-researcher",
  goal: "Test interruption",
  attachment: "Synthetic source",
  reads: [
    { employee: reader("Ari"), question: "first question" },
    { employee: reader("Bee"), question: "second question" },
  ],
  limit: 5,
  due: "",
  recall: false,
});
void board.resume();
setImmediate(() => {
  const p = board.view("studio").projects[0];
  if (
    p.readStatus![0].state !== "Collected" ||
    p.readStatus![1].state !== "Running"
  )
    throw Error("Expected an outstanding claim");
  board.change("studio", {
    op: "queue",
    id: p.id,
    revision: p.revision,
    text: "Preserve this queued direction",
  });
  process.send!("checkpoint");
});
