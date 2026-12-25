import { createHash } from "node:crypto";
import type { CompanyToolsView } from "./companyTools.ts";
import { publishedInboxes } from "./prospectResearch.ts";

export function historyTargets(v: CompanyToolsView, manager: string) {
  if (!v.research?.enabled || v.manager !== manager || !v.createdBy) return;
  const pages = v.research.pages;
  const addresses = [
    ...new Set(
      v.research.results.flatMap((row) =>
        row.status === "read" &&
        pages.includes(row.url) &&
        v.leads.some((l) => l.domain === row.domain)
          ? publishedInboxes(row.emails, row.domain)
          : [],
      ),
    ),
  ].sort();
  if (addresses.length && addresses.length <= 5)
    return {
      version: createHash("sha256")
        .update(JSON.stringify([manager, v.createdBy, pages, addresses]))
        .digest("hex"),
      addresses,
    };
}
