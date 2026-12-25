import {availableSpecialists,commitments,capacityReply} from "./capacity.ts";
import { Registry } from "../extensions/extensions.ts";
import { assigned } from "../extensions/employeeSkills.ts";
import type { Office } from "../../src/contracts.ts";
import type { Runner } from "../runtime/runner.ts";
import { acceptedDraft, type Project } from "../projects/projects.ts";
import { profile } from "../workspace/identity.ts";
import { rosterLookup } from "../../src/team/specialties.ts";
type Person = ReturnType<Runner["team"]["get"]>["employees"][number];
const families: Record<string, RegExp> = {
  Research:
    /\b(research\w*|investigat\w*|analyst|fact.check\w*|verify sources)\b/i,
  Writing: /\b(writ\w*|copywriter|editorial|copywriting|edit articles)\b/i,
  Design: /\b(design\w*|ui|ux|prototyp\w*)\b/i,
  Engineering: /\b(engineer\w*|develop\w*|code|coding|devops|software)\b/i,
  Marketing: /\b(market\w*|seo|campaigns?)\b/i,
  Review: /\b(review\w*|qa|quality assurance|proofread\w*)\b/i,
};
// "Review" describes the action. For web measurement, match the subject first.
const analytics =
  /\b(analytics|ga4|google analytics|traffic|pageviews?|site visits?|search console|web metrics)\b/i;
const unrelated =
  /\b(road|vehicle|street|intersection|highway|network|packet|airport|air|pedestrian|foot|rail|router|firewall|traffic lights?|traffic jams?)\b/i;
const traffic = (s: string) =>
  s
    .split(/[.!;\n]/)
    .some(
      (s) =>
        analytics.test(s.replace(/\btraffic (?:caps?|limits?)\b/gi, "")) &&
        !unrelated.test(s),
    );
const refuses =
  /\b(?:avoid|never|not|exclude|don.t|cannot|not allowed to|not responsible for|do not|no (?:work|reviews?|analysis|access|analytics|traffic analysis))\b/i;

type Proof = { title: string; version: string; at: number; model: string };
export function tested(r: Runner, o: Office, matches: (text: string) => boolean, library?:ReturnType<Registry["checklists"]>) {
  const proofs = new Map<string, Proof>();
  if (
    !r.db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='skill_approvals'",
      )
      .get()
  )
    return proofs;
  if (
    !r.db.prepare("SELECT 1 FROM skill_approvals WHERE office=? LIMIT 1").get(o)
  )
    return proofs;
  const checks = (library ?? new Registry(r.db, r.team).checklists(o))
    .filter((c) => matches(c.title + " " + c.description));
  if (!checks.length) return proofs;
  const receipt = r.db
    .prepare(`SELECT a.body, w.body job FROM skill_approvals a JOIN work w ON
    w.office=a.office AND w.event=json_extract(a.body,'$.proof.event')
    WHERE a.office=? AND json_extract(a.body,'$.employee')=? AND json_extract(a.body,'$.installed')=?
    ORDER BY a.revision DESC LIMIT 1`);
  const scope = r.scope();
  for (const c of checks) {
    const row = receipt.get(o, c.employee, c.nonce);
    if (!row) continue;
    const a = JSON.parse(
      String(row.body),
    ) as import("../extensions/skillWorkshop.ts").Proposal;
    const proof = a.proof;
    const job = JSON.parse(String(row.job)) as import("../runtime/runner.ts").Job;
    const attempt = job.attempts.at(-1);
    const current = r.settings.get(o, c.employee);
    if (
      !proof?.passed ||
      !proof.present ||
      !proof.excluded ||
      job.office !== o ||
      job.event !== proof.event ||
      proof.engine !== "codex" ||
      a.key !== c.id ||
      a.version !== c.version ||
      proof.model === "default" ||
      proof.model !== current.model ||
      proof.effort !== current.effort ||
      job.employee !== c.employee ||
      job.state !== "Answered" ||
      job.connectionScope !== scope ||
      job.settings?.model !== proof.model ||
      job.settings?.effort !== proof.effort ||
      r.workers.integrity(job) !== "verified" ||
      attempt?.engine !== "codex" ||
      attempt.path !== "codex-cli" ||
      attempt.delivery !== "codex-cli" ||
      attempt.status !== "ok" ||
      job.output?.trim() !== proof.output
    )
      continue;
    if ((proofs.get(c.employee)?.at ?? 0) < proof.at)
      proofs.set(c.employee, {
        title: c.title,
        version: c.version,
        at: proof.at,
        model: proof.model,
      });
  }
  return proofs;
}
const topics = (s: string) =>
  new Set(
    (s.toLowerCase().match(/[a-z]{4,}/g) ?? []).filter(
      (t) =>
        ![
          "best",
          "right",
          "find",
          "person",
          "employee",
          "teammate",
          "please",
          "should",
          "about",
          "this",
          "that",
          "their",
          "with",
          "from",
          "what",
          "websiteurl",
          "suggest",
          "recommend",
          "team",
          "have",
          "need",
          "your",
          "work",
          "task",
          "project",
          "using",
          "more",
          "would",
          "some",
          "will",
          "when",
          "into",
          "them",
          "which",
          "than",
          "help",
          "look",
          "could",
          "want",
        ].includes(t) && !Object.values(families).some((f) => f.test(t)),
    ),
  );
export function staffing(
  r: Runner,
  o: Office,
  text: string,
  eligible: Person[],
  excludedProject?: string,
) {
  const target =
    rosterLookup(text) ??
    Object.keys(families).find((k) => families[k].test(text));
  if (!target || target === "team" || target === "capacity") return;
  const subject = target === "Review" && traffic(text);
  const family = families[target];
  const focus = topics(text);
  const overlap = (value: string) =>
    [...topics(value)].filter((x) => focus.has(x));
  const related = (value: string) =>
    subject
      ? traffic(value)
      : family.test(value) && (!focus.size || overlap(value).length > 0);
  const proofs = tested(r, o, related);
  const pool = availableSpecialists(r,o,eligible);
  const load = commitments(r,o,excludedProject);
  const workers = pool
    .map((person) => {
      const saved = profile(r, o, person);
      const remit = [
        saved.version ? saved.remit : "",
        ...assigned(r, o, person).packs,
      ].join(". ");
      const specialtyText = person.specialty ?? "";
      const excluded = [remit, specialtyText].some((value) =>
        value
          .split(/[.!;\n]/)
          .some(
            (sentence) =>
              refuses.test(sentence) &&
              (subject
                ? traffic(sentence)
                : family.test(sentence) || overlap(sentence).length > 0),
          ),
      );
      const duty = subject ? traffic(remit) : family.test(remit);
      const specialty = subject
        ? traffic(specialtyText)
        : family.test(specialtyText);
      const match = overlap(specialtyText + " " + remit);
      const verified = proofs.get(person.id);
      return {
        id: person.id,
        name: person.name,
        specialty: person.specialty,
        duty,
        match: match.slice(0, 2),
        fit:
          (specialty ? 2 : 0) +
          (duty ? 1 : 0) +
          (match.length ? 2 : 0) +
          (verified ? 2 : 0),
        eligible: !excluded && (duty || specialty || !!verified),
        ...(verified && !excludedProject ? { verified } : {}),
        active: load.get(person.id) ?? 0,
        accepted: 0,
        firstPass: 0,
      };
    })
    .filter((x) => x.eligible);
  if (!workers.length) return { target, workers: [], best: [], compare: false };
  const exists = r.db
    .prepare(
      "SELECT 1 FROM sqlite_master WHERE name='projects' AND type='table'",
    )
    .get();
  if (exists) {
    const projects = r.db
      .prepare(
        "SELECT body FROM projects WHERE office=? AND id<>? AND json_extract(body,'$.state') = 'Complete' ORDER BY json_extract(body,'$.approval.at') DESC,rowid DESC",
      )
      .iterate(o, excludedProject ?? "");
    for (const row of projects) {
      const p = JSON.parse(String(row.body)) as Project;
      if (!p.approval?.digest || !acceptedDraft(o,p)) continue;
      for (const t of [...p.tickets].reverse()) {
        const w = workers.find((x) => x.id === t.employee);
        if (
          !w ||
          w.accepted >= 10 ||
          !t.accepted ||
          !t.output ||
          !related(t.task)
        )
          continue;

        const drafts = p.log.filter(
          (e) => e.kind === "draft" && e.ticket === t.id && e.person === w.id,
        );
        if (!drafts.length || drafts.at(-1)?.text !== t.output) continue;
        w.accepted++;
        if (drafts.length === 1 && !t.correction) w.firstPass++;
      }
    }
  }
  const bestFit = Math.max(...workers.map((x) => x.fit));
  let peers = workers.filter((x) => x.fit === bestFit);
  const compare = peers.length > 1 && peers.every((x) => x.accepted >= 3);
  if (compare) {
    const high = Math.max(...peers.map((x) => x.firstPass / x.accepted));
    peers = peers.filter((x) => x.firstPass / x.accepted === high);
  }
  const lightest = Math.min(...peers.map((x) => x.active));
  return {
    target,
    workers,
    best: peers.filter((x) => x.active === lightest).map((x) => x.name),
    compare,
  };
}
export function lookupAnswer(
  r: Runner,
  o: Office,
  text: string,
  people: Person[],
) {
  const query = rosterLookup(text);
  if (!query) return;
  if (query === "capacity") {
    const load=commitments(r,o);
    const rows=availableSpecialists(r,o,people).map(p=>({
      name:p.name,specialty:p.specialty,active:load.get(p.id)??0
    }));
    return {reply:capacityReply(rows,r.holds.state(o).held)};
  }
  if (query === "team")
    return {
      reply:
        "Active team · " +
        people
          .filter((x) => x.active && !r.holds.employee(o, x.id).held)
          .map((p) => p.name + " (" + (p.specialty || p.role) + ")")
          .join(", ") +
        ".",
    };
  const result = staffing(r, o, text, people)!;
  const { workers, best, compare } = result;
  if (!best.length)
    return {
      reply:
        "No active teammate has a matching " +
        (query === "Review" && traffic(text) ? "web analytics" : query) +
        " specialty or responsibility. No work has started.",
    };
  const shortlisted = workers
    .slice()
    .sort(
      (a, b) =>
        Number(best.includes(b.name)) - Number(best.includes(a.name)) ||
        b.fit - a.fit ||
        (compare && a.accepted && b.accepted
          ? b.firstPass / b.accepted - a.firstPass / a.accepted
          : 0) ||
        a.active - b.active ||
        a.name.localeCompare(b.name),
    )
    .slice(0, 3);
  const why = shortlisted.map((w) => {
    const fit = [w.specialty, w.duty ? "matching duties" : "", ...w.match]
      .filter(Boolean)
      .join(", ");
    return (
      w.name +
      " · " +
      fit +
      " · " +
      w.active +
      " active " +
      (w.active === 1 ? "task" : "tasks") +
      " · " +
      (w.accepted
        ? w.firstPass +
          " of " +
          w.accepted +
          " similar accepted drafts needed no revision"
        : "no comparable accepted drafts")
    );
  });
  const peers = workers.filter(
    (w) => w.fit === Math.max(...workers.map((x) => x.fit)),
  );
  const note =
    peers.length <= 1
      ? "Best match by role, duties or tested skills."
      : compare
        ? "Compared revisions on similar accepted work, then current workload."
        : "Too little comparable history to rank performance. I used workload to break ties.";
  const heading =
    best.length > 3
      ? best.length + " equally matched specialists."
      : (best.length === 1 ? "I recommend " : "Equally matched: ") +
        best.join(", ") +
        ".";
  const ranking = {
    heading,
    note,
    count: workers.length,
    topic: query === "Review" && traffic(text) ? "Web analytics" : query,
    candidates: shortlisted.map(
      ({
        id,
        name,
        specialty,
        duty,
        match,
        verified,
        active,
        accepted,
        firstPass,
      }) => ({
        id,
        name,
        specialty,
        duty,
        match,
        verified,
        active,
        accepted,
        firstPass,
        recommended: best.includes(name),
      }),
    ),
  };
  return {
    ranking,
    reply: [heading, ...why, note + " No work has started."].join("\n"),
  };
}
export type Ranking = NonNullable<
  NonNullable<ReturnType<typeof lookupAnswer>>["ranking"]
>;
export function recommendation(
  r: Runner,
  o: Office,
  text: string,
  people: Person[],
) {
  return lookupAnswer(r, o, text, people)?.reply;
}
