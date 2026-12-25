import { createHash } from "node:crypto";
import { readFileSync, lstatSync } from "node:fs";
import { z } from "zod";
export const lanes = {
  studio: {
    stages: [
      "Inquiry",
      "Discovery",
      "Qualified",
      "Proposal",
      "Contract",
      "Won",
      "Lost",
    ],
    task: "Prioritize project qualification and identify one next proposal decision.",
  },
  cloud: {
    stages: [
      "Signup",
      "Tool user",
      "Demo",
      "Trial",
      "Activated",
      "Subscribed",
      "Churned",
    ],
    task: "Recommend an activation experiment. Never infer live signups from imports or registration dates.",
  },
  gateway: {
    stages: [
      "Request",
      "Assessment",
      "Solution design",
      "Quote",
      "Active",
      "Expired",
    ],
    task: "Prioritize technical assessments and quote review. Do not infer renewal dates.",
  },
  local: {
    stages: [
      "Prospect",
      "Contacted",
      "Claim pending",
      "Verified",
      "Paid",
      "Declined",
    ],
    task: "Prioritize verification. A listing does not establish ownership or outreach permission.",
  },
} as const;
export type Lane = keyof typeof lanes;
export const ids = Object.keys(lanes) as Lane[];
const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}$/);
const link = z
  .object({
    business: id,
    name: z.string().min(1).max(90),
    key: z.string().regex(/^crm_[a-zA-Z0-9_-]{43}$/),
    binding: z.string(),
    expires: z.number(),
  })
  .strict();
export function binding(o: Lane, business: string, key: string) {
  return createHash("sha256")
    .update(JSON.stringify([o, business, key]))
    .digest("hex");
}
export function credentials(path: string) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.mode & 0o077 || stat.uid !== process.getuid?.())
    throw Error("Check CRM file permissions");
  const rows = z
    .record(z.enum(ids), link)
    .parse(JSON.parse(readFileSync(path, "utf8")));
  if (
    new Set(ids.map((o) => rows[o].business)).size !== ids.length ||
    new Set(ids.map((o) => rows[o].key)).size !== ids.length
  )
    throw Error("Duplicate connection");
  for (const o of ids) {
    const x = rows[o];
    if (x.binding !== binding(o, x.business, x.key))
      throw Error("Connection changed");
  }
  return rows;
}
const page = z.object({
  leads: z.array(z.object({ id, stage: z.string().max(100) })).max(100),
  nextCursor: id.nullable(),
});
export async function summary(
  o: Lane,
  key: string,
  get: typeof fetch = fetch,
  record?: (id: string, stage: string) => void,
  origin = process.env.COMPANYOS_CRM_ORIGIN ?? "https://example.invalid",
) {
  const seen = new Set<string>();
  const counts: Record<string, number> = {};
  const url = new URL("/api/v1/leads?limit=100", origin);
  if (url.origin !== origin || url.protocol !== "https:")
    throw Error("Invalid CRM origin");
  for (let n = 0; n < 50; n++) {
    const response = await get(url, {
      method: "GET",
      headers: { Authorization: "Bearer " + key },
      redirect: "error",
      signal: AbortSignal.timeout(12000),
    });
    if (response.status !== 200) throw Error("CRM HTTP " + response.status);
    const { leads, nextCursor } = page.parse(await response.json());
    for (const row of leads) {
      if (seen.has(row.id)) throw Error("Unstable CRM page");
      seen.add(row.id);
      const stage = lanes[o].stages.find((x) => x === row.stage) ?? "Other";
      record?.(row.id, stage);
      counts[stage] = (counts[stage] ?? 0) + 1;
    }
    if (nextCursor === null)
      return {
        total: seen.size,
        counts: Object.fromEntries(Object.entries(counts).sort()),
      };
    if (nextCursor !== leads.at(-1)?.id) throw Error("Invalid cursor");
    url.searchParams.set("cursor", nextCursor);
  }
  throw Error("Snapshot exceeds 50 pages");
}
