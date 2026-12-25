import { createHash } from "node:crypto";
import type { Project } from "../projects/projects.ts";
type Entry = Project["log"][number];
type Task = Project["tickets"][number];
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
export type ReviewMark = { draft: number; context: string; proof: string };
// Refer to the append-only draft entry, even for a revision with identical text.
function contextOf(office: string, p: Project, t: Task) {
  const d = p.document;
  return sha(
    JSON.stringify([
      "task-source-v1",
      office,
      p.id,
      p.manager,
      p.goal,
      p.success,
      p.followUp,
      p.attachment,
      ...(p.websiteSelection ? [["website-selection-v1",p.origin,p.websiteSelection]] : []),
      ...(p.ongoing?.previousGoalDrafts?.length
        ? [["previous-goal-drafts-v1", p.ongoing.previousGoalDrafts]]
        : []),
      t.id,
      t.employee,
      t.task,
      t.criteria,
      t.dependsOn,
      ...(t.reviewRoute
        ? [
            [
              t.assignedBy,
              t.firstWriter,
              t.reviewRoute,
              p.tickets[0] === t ? p.briefing : null,
            ],
          ]
        : []),
      p.tickets
        .slice(0, p.tickets.indexOf(t))
        .map((x) => [x.id, x.task, x.output]),
      // Shared project inputs are established before drafting. Changes invalidate every dependent review.
      p.reads?.map((x) => [x.employee, x.question, x.digest, x.result]),
      d?.state === "Released"
        ? [
            d.employee,
            d.name,
            d.first,
            d.last,
            d.excerptHash,
            d.fileHash,
            d.releasedHash,
            d.page?.url,
            d.page?.hash,
            d.page?.sample,
            d.page?.at,
          ]
        : null,
    ]),
  );
}
function proofOf(e: Entry, draft: number, context: string, original: Entry) {
  return sha(
    JSON.stringify([
      "task-review-v1",
      draft,
      context,
      original.person,
      original.at,
      e.person,
      e.ticket,
      e.digest,
      e.text,
      e.at,
      !!e.returned,
    ]),
  );
}
export function markReview(
  office: string,
  p: Project,
  t: Task,
  returned: boolean,
) {
  const e = p.log.at(-1)!;
  let draft = p.log.length - 1;
  while (
    draft >= 0 &&
    (p.log[draft].kind !== "draft" || p.log[draft].ticket !== t.id)
  )
    draft--;
  const original = p.log[draft];
  if (
    e.kind !== "review" ||
    e.ticket !== t.id ||
    !t.output ||
    original?.text !== t.output ||
    original.digest !== sha(t.output)
  )
    throw Error("Review requires the saved draft.");
  e.digest = original.digest;
  if (returned) e.returned = true;
  const context = contextOf(office, p, t);
  e.mark = { draft, context, proof: proofOf(e, draft, context, original) };
}
export function evidence(office: string, p: Project, t: Task) {
  const versions: { entry: number; hash: string; findings: number[] }[] = [];
  p.log.forEach((e, i) => {
    if (e.ticket !== t.id) return;
    if (e.kind === "draft")
      versions.push({ entry: i, hash: sha(e.text), findings: [] });
    if (e.kind === "review") versions.at(-1)?.findings.push(i);
  });
  const last = versions.at(-1);
  const current =
    !!last &&
    !!t.output &&
    p.log[last.entry].text === t.output &&
    last.hash === p.log[last.entry].digest;
  const context = contextOf(office, p, t);
  const issues: Record<number, string> = {};
  for (const v of versions)
    for (const i of v.findings) {
      const e = p.log[i],
        m = e.mark;
      if (!m) issues[i] = "No saved review proof";
      else if (
        m.draft !== v.entry ||
        e.digest !== v.hash ||
        p.log[v.entry].digest !== v.hash
      )
        issues[i] = "Draft changed";
      else if (m.context !== context)
        issues[i] = "Brief, source or earlier work changed";
      else if (m.proof !== proofOf(e, m.draft, context, p.log[m.draft]))
        issues[i] = "Review record changed";
    }
  const bound = current && last!.findings.every((i) => !issues[i]);
  const chain = t.reviewers ?? [];
  const valid = !!(
    bound &&
    t.accepted &&
    chain.length &&
    chain.at(-1) === p.manager &&
    !chain.includes(t.employee) &&
    new Set(chain).size === chain.length &&
    (t !== p.tickets.at(-1) ||
      !["Ready", "Complete"].includes(p.state) ||
      p.summary === p.log[last!.findings.at(-1) ?? -1]?.text) &&
    chain.length === last!.findings.length &&
    chain.every((id, j) => {
      const entry = p.log[last!.findings[j]];
      return !entry.returned && entry.person === id;
    })
  );
  return { versions, issues, current, bound, valid };
}

// A routing view over the durable pause, never a second queue or a grant.
export function reviewEscalation(office: string, p: Project) {
  const pause = p.reviewPause,
    t = p.tickets.at(-1);
  if (
    !pause ||
    pause.unchanged ||
    p.state !== "Needs input" ||
    !t ||
    t.id !== pause.ticket ||
    t.accepted
  )
    return;
  const returned = p.log.filter(
    (e) => e.ticket === t.id && e.kind === "review" && e.returned,
  );
  if (returned.length < 2 || returned.at(-1)?.digest !== pause.digest) return;
  const check = evidence(office, p, t);
  const version = check.versions.at(-1);
  const last = version?.findings.at(-1);
  if (
    !check.bound ||
    version?.hash !== pause.digest ||
    last === undefined ||
    !p.log[last]?.returned
  )
    return;
  return returned.length;
}
