import assert from "node:assert/strict";
import test from "node:test";
import { parseBundle, buildBundle, localSeats } from "../../../src/team/teamBundle";
const member = {
  specialty: "Writing",
  packs: ["Design"],
  department: 1,
  lead: null,
};
const raw = (members: unknown[]) =>
  JSON.stringify({ format: "companyos.team/1", members });

test("team files reject authority, unknown identifiers, duplicates, cycles and size tricks", () => {
  for (const bad of [
    raw([]),
    raw([{ ...member, lead: -1 }]),
    raw([{ ...member, lead: 0.5 }]),
    raw([{ ...member, department: "1" }]),
    raw([{ ...member, department: 50 }]),
    raw([{ ...member, constructor: "ignored" }]),
    raw([member]).replace('"format":', '"__proto__":{},"format":'),
    raw([member]).replace("team/1", "team/2"),
    raw(Array(50).fill(member)),
    raw([{ ...member, lead: 0 }]),
    raw([
      { ...member, lead: 1 },
      { ...member, lead: 0 },
    ]),
    raw([{ ...member, lead: 1 }]),
    raw([{ ...member, department: 0 }]),
    raw([{ ...member, settings: { effort: "high" } }]),
    raw([{ ...member, grants: [] }]),
    raw([{ ...member, specialty: "Manager" }]),
    raw([{ ...member, packs: ["Design", "Design"] }]),
    raw([{ ...member, packs: ["Writing"] }]),
    raw([{ ...member, packs: ["https://example.invalid/"] }]),
    raw([member]).replace('"lead":', '"lead":0,"lead":'),
    raw([member]) + " ".repeat(17000),
  ])
    assert.throws(() => parseBundle(bad));
});

test("portable files omit private fields, keep relationships and generate fresh local labels", () => {
  const person = {
    name: "Private person",
    department: "Confidential",
    specialty: "Writing",
    lead: "Founder",
    packs: ["Design"],
    voice: "Private style",
  };
  const child = { ...person, name: "Private child", lead: person.name };
  const text = buildBundle([child, person]);
  assert.doesNotMatch(text, /Private|Confidential|Founder/);
  const bundle = parseBundle(text);
  const [a, b] = localSeats(bundle, "Local boss", ["Writing 1"], ["Group 1"]);
  assert.equal(a.lead, b.name);
  assert.equal(b.lead, "Local boss");
  assert.notEqual(a.name, b.name);
  assert.notEqual(a.name, "Writing 1");
  assert.notEqual(a.department, "Group 1");
  assert.equal(a.department, b.department);
  assert.deepEqual(a.hire?.packs, ["Design"]);
  assert.equal(a.settings, undefined);
  assert.equal(parseBundle(buildBundle([child])).members[0].lead, null);
  assert.equal(parseBundle(raw(Array(49).fill(member))).members.length, 49);
});
