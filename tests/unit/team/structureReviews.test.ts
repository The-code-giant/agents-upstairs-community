import test from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { OfficeService } from "../../../server/operations/officeService.ts";
import { StructureReviews } from "../../../server/team/structureReviews.ts";

test("review covers one office, roster, hire and settings until its exact deadline", async (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  const service = new OfficeService(new Conversations(new Runner(lab)));
  let now = 123456;
  const reviews = new StructureReviews(() => now);
  const proposal = (office: "studio" | "cloud") => {
    const v = service.view(office);
    return {
      kind: "structure",
      teamRevision: v.teamRevision,
      base: v.seats,
      seats: [
        ...v.seats,
        {
          name: "Taylor",
          specialty: "Sales",
          department: "Sales",
          lead: v.people.find((p) => p.role === "Manager")!.name,
          settings: { effort: "high" },
        },
      ],
    };
  };
  const request = proposal("studio");
  const { ticket, expires } = reviews.issue(service, "studio", request);
  const submit = (p: object) => reviews.consume(service, "studio", p);
  assert.throws(() => submit(request), /expired/);
  assert.throws(
    () => submit({ ...request, ticket, base: request.seats }),
    /Staffing changed/,
  );
  assert.throws(
    () => submit({ ...request, ticket, teamRevision: "old" }),
    /Staffing changed/,
  );
  assert.throws(
    () => reviews.consume(service, "cloud", { ...proposal("cloud"), ticket }),
    /expired/,
  );
  const edited = structuredClone(request);
  Object.assign(edited.seats.at(-1)!, { settings: { effort: "low" } });
  assert.throws(() => submit({ ...edited, ticket }), /changed/);
  assert.throws(
    () =>
      new StructureReviews().consume(service, "studio", { ...request, ticket }),
    /expired/,
  );
  now = expires;
  assert.throws(() => submit({ ...request, ticket }), /expired/);
  assert.deepEqual(service.view("studio").seats, request.base);
  const next = reviews.issue(service, "studio", request);
  now = next.expires - 1;
  const confirmed = { ...request, ticket: next.ticket };
  submit(confirmed);
  assert.throws(() => submit(confirmed), /expired/);
  const other = reviews.issue(service, "studio", request);
  await service.act("studio", confirmed);
  assert.throws(
    () => submit({ ...request, ticket: other.ticket }),
    /Staffing changed/,
  );
  assert.equal(service.view("studio").seats.length, request.base.length + 1);
});
