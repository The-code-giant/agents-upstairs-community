import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Lab } from "../../server/lab.ts";
import { serve } from "../../server/http.ts";
if (!process.argv.includes("--use-subscription"))
  throw Error(
    "Explicit --use-subscription required for one live synthetic request",
  );
const token = randomUUID();
const lab = new Lab(":memory:");
const s = serve(lab, token);
await new Promise<void>((resolve) => s.listen(0, "127.0.0.1", resolve));
try {
  const addr = s.address();
  if (!addr || typeof addr === "string") throw Error();
  const origin = "http://127.0.0.1:" + addr.port;
  const spec = {
    employee: "studio-researcher",
    goal: "Write two short discovery questions for a fictional business replacing manual invoice entry. Keep the entire response below 90 words.",
    recall: false,
    skills: false,
    approved: true,
  };
  const send = async (kind: string, extra: object = {}) => {
    const res = await fetch(origin + "/api/studio/crew", {
      method: "POST",
      headers: {
        origin,
        authorization: "Bearer " + token,
        "content-type": "application/json",
      },
      body: JSON.stringify({ spec, kind, ...extra }),
    });
    assert.equal(res.status, 200, kind + " failed " + res.status);
    return res.json();
  };
  const { digest } = await send("previewGoal");
  const { receipt } = await send("executeGoal", { digest, confirm: true });
  console.log(receipt.state, receipt.attempts);
  assert.equal(receipt.state, "Awaiting review");
  assert.equal(receipt.attempts.length, 1);
  assert.ok(receipt.answer.deliverable);
  await send("review", { event: receipt.event, accept: true, learn: true });
  assert.ok(
    (await send("previewGoal")).sources.includes(
      "Reviewed lesson " + receipt.event,
    ),
  );
  await send("forgetLesson", { event: receipt.event });
  assert.equal((await send("previewGoal")).digest, digest);
  console.log("Live Codex objective, owner review, recall and removal passed");
} finally {
  s.close();
  lab.db.close();
}
