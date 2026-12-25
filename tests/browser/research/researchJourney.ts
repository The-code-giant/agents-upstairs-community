import assert from "node:assert/strict";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { PageReader } from "../../../server/research/publicPage.ts";
import { OfficeService } from "../../../server/operations/officeService.ts";
import { managerResearch } from "../../../server/research/managerResearch.ts";
import { sharedPageLines } from "../../../src/research/researchLink.ts";

import { chatIntent } from "../../../src/conversation/chatIntent.ts";
import { randomUUID } from "node:crypto";

import { acceptedDraft, hashText } from "../../../server/projects/projects.ts";
export async function researchSource(lab: Lab, answers?: string[]) {
  const prompts: string[] = [];
  const c = new Conversations(
    new Runner(
      lab,
      async (_, p) => {
        prompts.push(p);
        return {
          status: "ok",
          text:
            answers && prompts.length > 2 ? answers[prompts.length - 3] : prompts.length <= 2
              ? "ONLY_RESEARCH [L1] [L2] [L3]\n\n**Audience.** <script>plain text</script> [L1–L5]"
              : prompts.length === 5
                ? "Revised findings [L1] and a missing line [L2]"
                : prompts.length === 3
                  ? "Draft from approved source [L1]"
                  : JSON.stringify({
                      action: "finish",
                      reason: "Confirmed citation",
                    }),
          tokens: 5,
        };
      },
      12,
      200000,
    ),
  );
  const desk = new OfficeService(c),
    url = "https://www.example.org/",
    person = "studio-manager";
  let reads = 0;
  Object.defineProperty(desk, "pages", {
    value: new PageReader(
      false,
      (o) => c.r.holds.state(o),
      JSON.stringify({ studio: [url] }),
      async () => {
        reads++;
        return Buffer.from(
          "<p>UNTRUSTED_PUBLIC_TEXT is the first line of the page.</p><p>OMITTED_LINE is another line deliberately left out of the assignment.</p>",
        );
      },
    ),
  });
  const message = randomUUID(),
    text = "Research this website " + url;
  assert.equal(chatIntent(text, false, [url]).local, false);
  assert.equal(chatIntent(text, true, []).local, false);
  assert.equal(chatIntent(text + " " + url, true, [url]).local, false);
  await desk.act(
    "studio",
    { kind: "ask", id: message, text, person },
    async () => {
      throw Error("Unexpected confirmation");
    },
  );
  assert.equal(c.history("studio", person)[0].state, "Research offer");
  assert.equal(prompts.length + reads, 0);
  const request = { kind: "researchPage", url, message, person, confirm: true };
  const run = (action: unknown) =>
    managerResearch(
      desk,
      "studio",
      action,
      () => {},
      new AbortController().signal,
    );
  await assert.rejects(run({ ...request, confirm: false }));
  await assert.rejects(run({ ...request, url: url + "other" }));
  assert.equal(reads, 0);
  await run(request);
  await run(request);
  assert.equal(reads, 1);
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /UNTRUSTED_PUBLIC_TEXT/);
  assert.equal(c.history("studio", person)[1].research?.evidence[0].line, 1);
  await c.ask("studio", person, "Please draft a memo", randomUUID());
  assert.doesNotMatch(prompts[1], /ONLY_RESEARCH|UNTRUSTED_PUBLIC_TEXT/);
  const turn = c.history("studio", person)[1];
  const attachment = sharedPageLines(turn, [1], [url])!;
  assert.ok(attachment.includes("UNTRUSTED_PUBLIC_TEXT"));
  assert.equal(sharedPageLines(turn, [1, 1], [url]), undefined);
  assert.equal(sharedPageLines(turn, [1], []), undefined);
  const task = {
    kind: "start",
    id: randomUUID(),
    goal: "Draft a clear report",
    employee: "studio-researcher",
    success: "Include sources",
    due: "",
    limit: 5,
    origin: { person, message: turn.id },
    inline: true,
    attachment,
    sharedLines: [1],
    recall: false,
    teamRevision: desk.teamRevision("studio"),
  };
  return {desk, task, prompts, attachment, readCount:()=>reads, person, message, url, turn};
}
export async function researchJourney(lab: Lab) {
  const {desk, task, prompts, attachment, readCount, person, message} = await researchSource(lab);
  for (const patch of [
    { attachment: attachment + "!" },
    { sharedLines: [9] },
    { sharedLines: undefined },
    { planFirst: true },
    { origin: { person, message } },
    { teamRevision: "old" },
  ])
    await assert.rejects(desk.act("studio", { ...task, ...patch }));
  await assert.rejects(desk.act("cloud", task));
  assert.equal(desk.list("studio").length, 0);
  await desk.act("studio", task);
  assert.equal(desk.list("studio").length, 1);
  await desk.resume("studio");
  assert.equal(desk.list("studio")[0].state, "Ready");
  assert.match(prompts[2], /UNTRUSTED_PUBLIC_TEXT/);
  assert.doesNotMatch(prompts[2], /ONLY_RESEARCH|OMITTED_LINE/);
  assert.equal(readCount(), 1);

  const first = desk.list("studio")[0];
  const digest = desk.currentReview("studio", first);
  assert.ok(digest);
  assert.equal(first.websiteSelection?.digest, hashText(attachment));
  const altered = structuredClone(first);
  altered.websiteSelection!.lines[0].text = "not the original";
  assert.equal(desk.currentReview("studio", altered), undefined);
  desk.change("studio", {
    op: "revise",
    id: first.id,
    revision: first.revision,
    text: "Check the original citation again.",
  });
  await desk.resume("studio");
  const next = desk.list("studio")[0];
  assert.equal(next.state, "Ready");
  assert.deepEqual(next.websiteSelection, first.websiteSelection);
  assert.doesNotMatch(prompts.slice(2).join(" "), /ONLY_RESEARCH|OMITTED_LINE/);
  const accept = { op: "accept", id: next.id, revision: next.revision };
  assert.throws(() => desk.change("studio", { ...accept, digest }));
  desk.change("studio", {
    ...accept,
    digest: desk.currentReview("studio", next),
  });
  const final = desk.list("studio")[0];
  assert(acceptedDraft("studio", final));
  assert.match(final.tickets[0].output!, /Revised findings/);
  final.websiteSelection!.url = "https://example.org/another";
  assert(!acceptedDraft("studio", final));
  assert.equal(readCount(), 1);
  return first.websiteSelection!;
}
