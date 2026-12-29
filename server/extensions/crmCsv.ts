// Shared by the file picker and the owner action. Keep this module browser-safe.
export const CRM_CSV_BYTES = 500 * 1024;
export const CRM_CSV_ROWS = 500;
export const CRM_CSV_PREVIEW_MS = 5 * 60_000;
export const CRM_DEFAULT_NEXT = "Review fit and next action";
export const CRM_STAGES = [
  "Research",
  "Qualified",
  "Contacted",
  "Proposal ready",
  "On hold",
  "Closed",
] as const;
export const CRM_DOMAIN =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export type CrmCsvRow = {
  domain: string;
  company?: string;
  stage?: string;
  serviceFit?: string;
  next?: string;
  source?: string;
};

export class CrmCsvError extends Error {}

export function crmCsvDomain(raw: string): string {
  const parts = raw
    .trim()
    .match(/^(?:https?:\/\/)?([^:/?#\s]+)(?::(\d{1,5}))?(?:[/?#]\S*)?$/i);
  if (!parts || Number(parts[2]) > 65535) return "";
  const host = parts[1]
    .toLowerCase()
    .replace(/^(?:www\.)+/, "")
    .replace(/\.$/, "");
  return host.length <= 253 && CRM_DOMAIN.test(host) ? host : "";
}

const formulaStart = /^[=+@\-＝＋－＠|−]/u;

// The CSV export can add one protective apostrophe to a full-length field.
export function crmLeadTextLimit(value: string) {
  return value.startsWith("'") && formulaStart.test(value[1] ?? "") ? 221 : 220;
}

export function normalizeCrmCsvRow(row: CrmCsvRow): CrmCsvRow | null {
  const domain = crmCsvDomain(row.domain);
  if (!domain) return null;
  const clean: CrmCsvRow = { domain };
  const stage = row.stage?.trim().toLowerCase();
  if (stage) {
    clean.stage = CRM_STAGES.find((name) => name.toLowerCase() === stage);
    if (!clean.stage) return null;
  }
  for (const key of ["company", "serviceFit", "next", "source"] as const) {
    // Lead phrases are single-line. Quoting a cell alone won't stop a formula.
    let text = row[key]?.trim().replace(/[\r\n\t]+/g, " ");
    if (!text) continue;
    if (formulaStart.test(text)) text = "'" + text;
    if (text.length > crmLeadTextLimit(text) || /[\p{C}<>]/u.test(text))
      return null;
    clean[key] = text;
  }
  return clean;
}

const columns = ["domain", "company", "stage", "serviceFit", "next", "source", "contact"];

// A null row is recoverable (wrong width or invalid fields). Broken quoting
// makes record boundaries ambiguous, so reject the entire file in that case.
export function parseCrmCsv(input: string): (CrmCsvRow | null)[] {
  if (
    input.length > CRM_CSV_BYTES ||
    new TextEncoder().encode(input).length > CRM_CSV_BYTES
  )
    throw new CrmCsvError("Choose a CSV file of 500 KB or less.");

  const rows: (CrmCsvRow | null)[] = [];
  let header: string[] | undefined;
  let i = input.startsWith("\uFEFF") ? 1 : 0;
  while (i < input.length) {
    if (rows.length >= CRM_CSV_ROWS)
      throw new CrmCsvError("Import up to 500 leads at a time.");
    const cells: string[] = [];
    while (true) {
      let value = "";
      if (input[i] === '"') {
        i++;
        while (true) {
          const end = input.indexOf('"', i);
          if (end < 0)
            throw new CrmCsvError("Close every quoted field in the CSV.");
          value += input.slice(i, end);
          i = end + 1;
          if (input[i] !== '"') break;
          value += '"';
          i++;
        }
      } else {
        const start = i;
        while (i < input.length && !',\r\n"'.includes(input[i])) i++;
        value = input.slice(start, i);
      }
      // Keep at most one extra cell to detect an over-wide record.
      if (cells.length <= columns.length) cells.push(value);
      if (input[i] !== ",") break;
      i++;
    }
    if (i < input.length) {
      if (input[i] === "\r") i++;
      if (input[i] !== "\n")
        throw new CrmCsvError("Check CSV quotes and line endings.");
      i++;
    }
    if (!header) {
      // The Local CRM export uses nextStep and an empty contact placeholder.
      header = cells.map((cell) => {
        const name = cell.trim().toLowerCase();
        if (name === "nextstep") return "next";
        return columns.find((key) => key.toLowerCase() === name) ?? "";
      });
      if (
        !header.includes("domain") ||
        header.includes("") ||
        new Set(header).size !== header.length
      )
        throw new CrmCsvError(
          "Use a domain header and only the listed columns, each once.",
        );
    } else if (cells.length !== header.length) {
      rows.push(null);
    } else {
      const row = Object.fromEntries(header.map((key, j) => [key, cells[j]]));
      rows.push(normalizeCrmCsvRow(row as CrmCsvRow));
    }
  }
  if (!rows.length)
    throw new CrmCsvError("Include a header and at least one lead.");
  return rows;
}

// Leave room for the companyTools envelope below the 16,384-character POST cap.
export function* crmCsvBatches(rows: (CrmCsvRow | null)[]) {
  const encoder = new TextEncoder();
  let batch: typeof rows = [];
  let size = 0;
  for (const row of rows) {
    const length = encoder.encode(JSON.stringify(row)).length + 1;
    if (length > 15_000) throw new CrmCsvError("One CSV row is too large.");
    if (size + length > 15_000) {
      yield batch;
      batch = [];
      size = 0;
    }
    batch.push(row);
    size += length;
  }
  if (batch.length) yield batch;
}
