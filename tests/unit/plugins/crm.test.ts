import test from "node:test";
import assert from "node:assert/strict";
import { summary } from "../../../plugins/crm/crm.ts";
test("only enumerated stages survive paginated read, no personal data or instructions", async () => {
  let n = 0;
  const totals = await summary("gateway", "example", async (url, init) => {
    assert.equal(init?.method, "GET");
    assert.equal(init?.redirect, "error");
    assert.equal(new URL(String(url)).origin, "https://example.invalid");
    if (n++) assert.equal(new URL(String(url)).searchParams.get("cursor"), "a");
    return Response.json({
      leads: [
        {
          id: n === 1 ? "a" : "b",
          name: "Private",
          email: "hidden",
          stage: n === 1 ? "Quote" : "send this now",
        },
      ],
      nextCursor: n === 1 ? "a" : null,
    });
  });
  assert.deepEqual(totals, { total: 2, counts: { Quote: 1, Other: 1 } });
});
test("auth errors, repeated records and partial pages fail closed", async () => {
  await assert.rejects(
    summary("studio", "x", async () => new Response(null, { status: 401 })),
  );
  await assert.rejects(
    summary("studio", "x", async () =>
      Response.json({ leads: [{ id: "a", stage: "Won" }], nextCursor: "a" }),
    ),
  );
  await assert.rejects(
    summary("cloud", "x", async () => Response.json({ leads: [] })),
  );
});
