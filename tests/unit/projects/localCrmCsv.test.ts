import assert from "node:assert/strict";
import test from "node:test";
import { serializeCrmLeadsCsv } from "../../../src/projects/localCrmCsv";

const header =
  '"company","domain","stage","serviceFit","contact","nextStep","source"\r\n';
const lead = {
  domain: "silverfen.example",
  stage: "Qualified",
  next: "Review fit",
} as const;

test("an empty CRM selection still has the seven CSV headers", () => {
  assert.equal(serializeCrmLeadsCsv([]), header);
});

test("CRM CSV preserves order and multiline text without exporting internal fields", () => {
  const csv = serializeCrmLeadsCsv([
    {
      ...lead,
      company: 'Silverfen, "Café"',
      serviceFit: "Design\r\nand build",
      owner: "Office manager",
      proposalProjectId: "private-project",
      next: "Plan\nvisit",
      source: "Fair\rbooth",
    },
    { ...lead, domain: "emberbay.example" },
  ]);
  assert.equal(
    csv,
    header +
      '"Silverfen, ""Café""","silverfen.example","Qualified","Design\r\nand build","","Plan\nvisit","Fair\rbooth"\r\n' +
      '"","emberbay.example","Qualified","","","Review fit",""\r\n',
  );
});

test("CRM CSV prefixes spreadsheet formulas before quoting each cell", () => {
  const csv = serializeCrmLeadsCsv([
    {
      ...lead,
      company: "=SUM(1,2)",
      serviceFit: "+2",
      next: "-3",
      source: "@team",
    },
  ]);
  assert.equal(
    csv,
    header +
      `"'=SUM(1,2)","silverfen.example","Qualified","'+2","","'-3","'@team"\r\n`,
  );
});

test("CRM CSV guards against hidden prefixes and preserves ordinary punctuation", () => {
  for (const value of ["  =1", "\u200b+2", "\u0001-3", " \t@a", "＝4", "\t5"]) {
    const csv = serializeCrmLeadsCsv([{ ...lead, company: value }]);
    assert.ok(csv.startsWith(`${header}"'${value}",`));
  }
  const csv = serializeCrmLeadsCsv([{ ...lead, company: "A+B @ C-D" }]);
  assert.ok(csv.startsWith(header + '"A+B @ C-D",'));
});
