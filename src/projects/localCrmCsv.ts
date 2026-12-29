import type { CompanyToolsView } from "../../server/extensions/companyTools";

type Lead = CompanyToolsView["leads"][number];

const columns = [
  "company",
  "domain",
  "stage",
  "serviceFit",
  "contact",
  "nextStep",
  "source",
];

function csvCell(value = ""): string {
  // Match the prospect export's safeguards. CSV quotes alone don't stop formulas.
  const unsafe =
    /^[\s\p{Cf}\p{Cc}]*[=+@\-＝＋－＠|−]/u.test(value) || /^[\t\r\n]/.test(value);
  const text = unsafe ? "'" + value : value;
  return '"' + text.replaceAll('"', '""') + '"';
}

export function serializeCrmLeadsCsv(leads: readonly Lead[]): string {
  const rows = [columns.map(csvCell).join(",")];
  for (const lead of leads) {
    const fields = [
      lead.company,
      lead.domain,
      lead.stage,
      lead.serviceFit,
      "", // Leads have an internal owner but no contact field.
      lead.next,
      lead.source,
    ];
    rows.push(fields.map(csvCell).join(","));
  }
  return rows.join("\r\n") + "\r\n";
}
