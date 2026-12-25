import { report } from "../../../plugins/analytics/analytics.ts";
import test from "node:test";
import assert from "node:assert/strict";
test("analytics only reads the approved property, rejects tenant changes and revocation during read", async () => {
  const g = { office: "studio", property: "11", key: "sample" };
  let calls = 0;
  const get = async (url: URL | string | Request) => {
    calls++;
    assert.equal(
      String(url),
      "https://analyticsdata.googleapis.com/v1beta/properties/11:runReport",
    );
    return Response.json({
      rows: [
        { metricValues: ["5", "4", "3", "2"].map((value) => ({ value })) },
      ],
    });
  };
  await assert.rejects(report(() => g, "10", get, "studio"));
  await assert.rejects(
    report(() => ({ ...g, office: "cloud" }), "11", get, "studio"),
  );
  assert.equal(calls, 0);
  assert.deepEqual(await report(() => g, "11", get, "studio"), [
    "5",
    "4",
    "3",
    "2",
  ]);
  let n = 0;
  await assert.rejects(
    report(() => ({ ...g, key: n++ ? "" : "sample" }), "11", get, "studio"),
  );
});
