import { randomUUID } from "node:crypto";
import { Lab } from "../../../server/lab.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { OfficeService } from "../../../server/operations/officeService.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { PageReader } from "../../../server/research/publicPage.ts";
import { managerResearch } from "../../../server/research/managerResearch.ts";
import assert from "node:assert/strict";
export async function researchSetup(
  lab: Lab,
  onInfer = async () => {},
  onRead = async () => {},
) {
  const counts = { reads: 0, runs: 0 };
  const c = new Conversations(
    new Runner(
      lab,
      async () => {
        counts.runs++;
        await onInfer();
        return { status: "ok", tokens: 2, text: "INTERRUPTION_OUTPUT" };
      },
      20,
      500000,
    ),
  );
  const desk = new OfficeService(c),
    url = "https://www.example.org/about",
    person = "studio-manager",
    message = randomUUID(),
    text = "Research our public site " + url;
  const pages = new PageReader(
    false,
    (o) => c.r.holds.state(o),
    JSON.stringify({ studio: [url] }),
    async () => {
      counts.reads++;
      await onRead();
      return Buffer.from(
        "<p>A sample website describing a public service and its audience.</p>",
      );
    },
  );
  Object.defineProperty(desk, "pages", { value: pages });
  await desk.act("studio", { kind: "ask", person, id: message, text });
  const call = (confirm?: () => Promise<boolean>, id: string = message) =>
    managerResearch(
      desk,
      "studio",
      { kind: "researchPage", person, message: id, url, confirm: true },
      () => {},
      new AbortController().signal,
      confirm,
    );
  return {
    call,
    counts,
    c,
    desk,
    pages,
    text,
    history: () => c.history("studio", person),
  };
}
export async function interruptedWrite(lab: Lab) {
  const context = await researchSetup(lab);
  lab.db.exec(
    "CREATE TEMP TRIGGER break_write BEFORE UPDATE OF body ON research_lines BEGIN SELECT RAISE(ABORT,'simulated interrupted receipt'); END;",
  );
  try {
    await assert.rejects(context.call(), /simulated interrupted receipt/);
  } finally {
    lab.db.exec("DROP TRIGGER break_write");
  }
  assert.equal(context.history().at(-1)?.state, "Thinking");
  return context;
}
