import { parseSkillFile } from "./skillFile.ts";
import { createHash } from "node:crypto";
export function canonical(value: unknown): string {
  return JSON.stringify(value, (_, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]]),
        )
      : v,
  );
}
export type Manifest = {
  id: string;
  version: string;
  title: string;
  skill: string;
  permission: "sample.read" | "crm.summary" | "analytics.summary";
  tool: "local_checklist" | "pipeline_leads" | "analytics_report";
};
function checklist(id: string, title: string, skill: string): Manifest {
  return {
    id: "companyos--" + id,
    title,
    skill,
    version: "1.0.0",
    permission: "sample.read",
    tool: "local_checklist",
  };
}
export const catalog: Manifest[] = [
  {
    id: "intake-review",
    version: "1.0.0",
    title: "Intake review",
    permission: "sample.read",
    tool: "local_checklist",
    skill:
      "Check the source and recency. Verify the record belongs to this business. Flag missing evidence for human review.",
  },
  {
    id: "pipeline-summary",
    version: "1.0.0",
    title: "CRM pipeline summary",
    permission: "crm.summary",
    tool: "pipeline_leads",
    skill:
      "Compare follow-up dates against today. Investigate missing next steps in the CRM. Do not infer permission to contact a lead.",
  },
  checklist(
    "traffic",
    "Traffic analysis",
    "Use only supplied traffic figures. Check that periods, tracking and channel definitions match. Compare visits and conversions by channel, showing absolute changes and percentages only for nonzero baselines. Identify the biggest contributor and one question to investigate. Separate correlation from cause.",
  ),
  checklist(
    "report",
    "Report writer",
    "Start with the decision the reader needs to make. Summarize the outcome in one sentence. For each finding cite the supplied source and date. Separate estimates from measured results and call out missing evidence. Close with a proposed next step, owner and due date, marking unknowns explicitly.",
  ),
  checklist(
    "quality",
    "Data quality",
    "Inspect the supplied rows against the expected fields. Count blanks, duplicate identifiers and invalid values separately. Explain the denominator and show one redacted example per issue. Flag conflicting records for review without changing the source.",
  ),
  checklist(
    "accessibility",
    "Accessibility review",
    "Review supplied screens or markup for labels, headings, contrast and error recovery. For each barrier describe the affected action, impact and a fix. List keyboard, focus and screen reader checks that still need hands-on testing. Never infer a passing test from an image.",
  ),
];
export function manifest(raw: unknown, signed = false): Manifest {
  if (!raw || typeof raw !== "object") throw Error("Invalid manifest");
  const m = raw as Manifest;
  if (
    Object.keys(m).sort().join(",") !==
      "id,permission,skill,title,tool,version" ||
    Object.values(m).some((v) => typeof v !== "string") ||
    !/^[a-z][a-z0-9-]{2,45}$/.test(m.id) ||
    !/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(m.version) ||
    /[\x00-\x1f\x7f]/.test(m.title) ||
    /[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(m.skill) ||
    !m.title.trim() ||
    m.title.length > 70 ||
    !m.skill.trim() ||
    m.skill.length > 900
  )
    throw Error("Unsupported manifest");
  if (m.id === "intake-review" && canonical(m) !== canonical(catalog[0]))
    throw Error("Reserved extension name");
  if (m.id === "pipeline-summary") {
    if (canonical({ ...m }) !== canonical(catalog[1]))
      throw Error("Restricted connector");
  } else if (
    signed &&
    m.id !== "intake-review" &&
    m.permission === "analytics.summary" &&
    m.tool === "analytics_report"
  )
    return m;
  else if (m.permission !== "sample.read" || m.tool !== "local_checklist")
    throw Error("Only local checklists are permitted");
  return m;
}
export function previewSkill(text: string) {
  const { id, title, body, details } = parseSkillFile(text);
  if (body.length > 900 || /^---$/m.test(body))
    throw Error(
      "SKILL.md · Use a local checklist up to 900 characters without extra separators.",
    );
  return {
    details,
    spec: manifest({
      id,
      version: "1.0.0",
      title,
      skill: body,
      permission: "sample.read",
      tool: "local_checklist",
    }),
  };
}
export function readSkill(text: string): Manifest {
  return previewSkill(text).spec;
}
export const digest = (m: Manifest) =>
  createHash("sha256").update(canonical(m)).digest("hex");

// V1 is a host projection of already validated content. No metadata supplied by
// a package can introduce extra capabilities or a different execution model.
export function descriptor(spec: Manifest, publisher?: string) {
  const checked = manifest(spec, !!publisher);
  return {
    apiVersion: 1,
    hostCompatibility: 1,
    entrypointType: "declarative",
    id: checked.id,
    version: checked.version,
    publisher:
      publisher ??
      (catalog.some((x) => canonical(x) === canonical(checked))
        ? "builtin"
        : "local"),
    digest: digest(checked),
    dependencies: [],
    uiSlots: [],
    events: [],
    network: [],
    permissions: [checked.permission],
    retention: "erase-or-export-copy",
    migration: "atomic-replace",
    rollback: "previous-version",
  } as const;
}
export type Descriptor = ReturnType<typeof descriptor>;
export function checkCompatibility(
  spec: Manifest,
  publisher: string | undefined,
  provided: unknown,
) {
  const expected = descriptor(spec, publisher);
  if (provided !== undefined && canonical(provided) !== canonical(expected))
    throw Error("Incompatible extension descriptor");
  return expected;
}
