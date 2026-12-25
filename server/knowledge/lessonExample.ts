import { offlineComparison } from "./lessons.ts";
import { randomUUID } from "node:crypto";
import { Lab } from "../lab.ts";
import { Runner } from "../runtime/runner.ts";
import { Conversations } from "../conversation/conversations.ts";
import { OfficeService } from "../operations/officeService.ts";
import { projectMemory } from "./projectMemory.ts";

// Every request has its own database, scripted answers and office. No host arguments.
export async function lessonExample() {
  const lab = new Lab(":memory:", true);
  try {
    const o = "studio";
    const wording =
      "Compare full months only. Mark partial months as incomplete.";
    const finish = JSON.stringify({
      action: "finish",
      reason: "Both months are complete.",
    });
    const script = [
      "March rose 12%. April fell 60%.",
      JSON.stringify({
        action: "revise",
        reason: "Compare full months only. April is incomplete.",
      }),
      "March rose 12% over February. April is incomplete, so compare only the two full months.",
      finish,
      "June rose 5% over May. July is incomplete.",
      finish,
    ];
    const included: boolean[] = [];
    const runner = new Runner(
      lab,
      async (_, prompt) => {
        included.push(prompt.includes(wording));
        const text = script.shift();
        if (!text) throw Error("Unexpected lesson example call");
        return { text, status: "ok", tokens: 0 };
      },
      20,
      500000,
    );
    const c = new Conversations(runner),
      b = new OfficeService(c);
    const person = b.view(o).people.find((x) => x.name === "Maya Chen")!;
    const task = {
      employee: person.id,
      goal: "Compare monthly visits",
      limit: 8,
      recall: false,
      due: "",
    };
    b.start(o, {
      ...task,
      id: randomUUID(),
      attachment: "Feb 1000, Mar 1120, Apr through day 10 only 448",
    });
    await b.resume();
    const [ready] = b.list(o);
    b.change(o, {
      op: "accept",
      id: ready.id,
      revision: ready.revision,
      digest: b.currentReview(o, ready),
    });
    const [source] = b.list(o);
    const ticket = source.tickets[0];
    const input = {
      kind: "learn",
      id: source.id,
      proof: source.approval!.digest,
      ticket: ticket.id,
      previous: null,
      wording,
      confirm: true,
    };
    const { checks, after, pin } = b.lessonTrial(o, input);
    const locked = offlineComparison(c, o, {
      ...input,
      pin,
      comparison: {
        step: "lock",
        cases: [
          {
            example: "August 1 to 9 only. Is the month complete?",
            expected: "Incomplete",
          },
          {
            example: "All thirty days of September. Is the month complete?",
            expected: "Complete",
          },
        ],
      },
    });
    if (locked.step !== "locked") throw Error("Missing example lock");
    const cost = { tokens: 0, seconds: null };
    const scored = offlineComparison(c, o, {
      ...input,
      pin,
      comparison: {
        step: "score",
        id: locked.id,
        before: ["Complete", "Complete"],
        after: ["Incomplete", "Complete"],
        baseline: cost,
        candidate: cost,
      },
    });
    if (scored.step !== "scored") throw Error("Missing example score");
    await b.act(o, { ...input, pin });
    const [lesson] = b.view(o).lessons;
    const next = randomUUID();
    b.start(o, {
      ...task,
      id: next,
      lessonId: lesson.id,
      attachment: "May 1000, Jun 1050, Jul through day 7 only 203",
    });
    await b.resume();
    const project = b.list(o).find((x) => x.id === next)!;
    if (
      script.length ||
      included.join() !== "false,false,false,false,true,false" ||
      !b.currentReview(o, project) ||
      !project.receipts?.some((r) => r.memory?.includes(lesson.id))
    )
      throw Error("Sample receipt missing");
    await b.act(o, { kind: "withdrawLesson", id: lesson.id, confirm: true });
    if (
      !projectMemory(c, o, project).stale ||
      b.currentReview(o, project) ||
      b.view(o).lessons[0].wording
    )
      throw Error("Withdrawal check failed");
    return {
      score: { ...scored.summary, id: "example", at: 0 },
      person: person.name,
      portrait: person.portrait,
      task: task.goal,
      original: ticket.original,
      correction: ticket.correction,
      accepted: ticket.output,
      wording,
      checks,
      bytes: after,
      output: project.tickets[0].output,
      version: lesson.version,
    };
  } finally {
    lab.db.close();
  }
}
