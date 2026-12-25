import test from "node:test";
import assert from "node:assert/strict";
import { parseSkillFile } from "../../../server/extensions/skillFile";
import { readSkill } from "../../../server/extensions/manifest";
const path = "skills/proof-check/SKILL.md";
const file = (
  extra = "",
  name = "proof-check",
  description = "Verify the brief",
) =>
  `---\nname: ${name}\ndescription: ${description}\n${extra}---\nCheck facts.`;
test("one skill reader keeps optional declarations outside the authority boundary", () => {
  const text = file(
    'license: MIT\ncompatibility: Browser\nallowed-tools: "Bash Read"\nmetadata:\n  owner: "QA"\n',
    "proof-check",
    ">-\n  Check a claim\n  against evidence",
  ).replaceAll("\n", "\r\n");
  const { details } = parseSkillFile(text, path);
  assert.deepEqual(details, {
    description: "Check a claim against evidence",
    license: "MIT",
    compatibility: "Browser",
    tools: "Bash Read",
    metadata: [["owner", "QA"]],
  });
  assert.deepEqual(
    readSkill(text),
    readSkill(file("", "proof-check", "Check a claim against evidence")),
  );
  assert.equal(readSkill(text).permission, "sample.read");
  assert.equal(readSkill(text).tool, "local_checklist");
  const long = file("", "proof-check", "d".repeat(1024));
  assert.equal(parseSkillFile(long, path).details.description.length, 1024);
  assert.equal(readSkill(long).title, "proof-check");
});
test("report the failing file and line without quoting untrusted input", () => {
  for (const extra of [
    "name: other\n",
    "allowed-tools: [Bash]\n",
    "license: !!str MIT\n",
    "license: &x MIT\ncompatibility: *x\n",
    'license: "\\u202e"\n',
    "metadata: {a: [nested]}\n",
    "permission: crm.summary\n",
    "compatibility: " + "a".repeat(501) + "\n",
  ]) {
    assert.throws(
      () => parseSkillFile(file(extra), path),
      /skills\/proof-check\/SKILL.md:\d+/,
    );
  }
  assert.throws(
    () =>
      parseSkillFile(
        file().replace("description: Verify the brief\n", ""),
        path,
      ),
    /SKILL.md:3.*description/,
  );
  assert.throws(
    () => parseSkillFile(file("", "elsewhere"), path),
    /SKILL.md:2.*folder/,
  );
  for (const name of ["upperCase", "bad--name", "bad-", "ab"])
    assert.throws(() => readSkill(file("", name)));
  for (const desc of ['""', "a".repeat(1025), "[wrong]", "null"])
    assert.throws(() => readSkill(file("", "proof-check", desc)), /SKILL.md:3/);
  assert.throws(
    () => readSkill(file("license: 'password: dont-echo-me'\n")),
    (e) => e instanceof Error && !e.message.includes("dont-echo-me"),
  );
});

test("invisible instructions and duplicate fields are rejected before preview", () => {
  for (const suffix of ["<!-- hidden -->", "\u200b", "\u2069"])
    assert.throws(() => readSkill(file() + suffix), /SKILL.md:5/);
  assert.throws(
    () => parseSkillFile(file("description: second\n"), path),
    /SKILL.md:4.*duplicate/,
  );
  assert.throws(
    () => parseSkillFile(file("license: *ref\n"), path),
    /SKILL.md:4/,
  );
});

import { resourceLabel } from "../../../src/extensions/SkillRequirements";
test("separate assets and references from disabled scripts", () => {
  for (const file of [
    "preview.jsx",
    "widget.tsx",
    "launch.command",
    "scripts/help.txt",
    "assets/start.sh",
  ])
    assert.equal(
      resourceLabel("skills/proof-check/" + file, path),
      "Script · disabled",
    );
  assert.equal(
    resourceLabel("skills/proof-check/references/doc.md", path),
    "Reference",
  );
  assert.equal(
    resourceLabel("skills/proof-check/assets/banner.png", path),
    "Asset",
  );
});
