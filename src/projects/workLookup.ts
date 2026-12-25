import { guidance } from "../knowledge/guidance.ts";
import { correctionLabel } from "../knowledge/correctionLabel.ts";
import { quotaWaitText,type QuotaWait } from "../execution/quotaWait";
import { missed } from "./milestone.ts";
import type { Project } from "../../server/projects/projects";
type Seat = { id: string; name: string; role: string };
export const snapshot = "Project snapshot";
export const planReviewLabel = "Review team plan in Work";
export function needsPlanReview(
  p: Pick<
    Project,
    | "state"
    | "proposal"
    | "actor"
    | "manager"
    | "watch"
    | "handoffRequired"
    | "ownerPause"
    | "reviewPause"
    | "afterStep"
    | "question"
    | "document"
  > & {
    running?: boolean;
    recoveryHeld?: boolean;
    waitingFor?: string;
    checkpointWaiting?: boolean;
    memory?: { stale?: boolean };
  },
  speakerId: string,
  now = Date.now(),
) {
  return (
    p.state === "Needs input" &&
    !!p.proposal &&
    p.actor === p.manager &&
    p.manager === speakerId &&
    !p.running &&
    !p.recoveryHeld &&
    !p.memory?.stale &&
    !p.checkpointWaiting &&
    !missed(p.watch, now) &&
    !p.handoffRequired &&
    !p.ownerPause &&
    !p.reviewPause &&
    !p.afterStep &&
    !p.question &&
    p.document?.state !== "Private draft" &&
    !p.waitingFor
  );
}
const nextPatterns = [
  /^why (?:is|are) (.+?) (?:blocked|stuck|waiting|paused)$/,
  /^what(?: is|'s) (?:blocking|holding up) (.+?)$/,
  /^(?:what(?:\s+is|[\x27\u2019]s)\s+(?:the\s+)?next(?:\s+step)?|who\s+(?:has|owns)\s+(?:the\s+)?next\s+step)\s+(?:for|on|in|of)\s+(.+)$/,
  /^(?:what(?:\s+is|[\x27\u2019]s)\s+(?:the\s+)?)?status\s+(?:of|on|for)\s+(.+)$/,
  /^how(?:\s+is|[\x27\u2019]s)\s+(.+?)\s+going$/,
];

function nextTitle(q: string) {
  for (const pattern of nextPatterns) {
    const candidate = pattern.exec(q)?.[1];
    if (!candidate) continue;
    const title = normalize(candidate);
    if (
      !title ||
      /^(?:me|myself|mine|us|you|him|her|it|them|this|that|everyone|everything|today|tomorrow|(?:the|our|my|this) (?:team|week|office|project|tasks?))$/.test(
        title,
      ) ||
      /[;?!\n]|\b(?:and|then|also|please|can you|could you|would you|tell me|show me)\b/.test(
        title,
      )
    )
      return;
    return title;
  }
}
const OWNER_PATTERNS: readonly RegExp[] = [
  /^who (?:owns|works on|leads|handles) (?:it|this|that|(?:this|that|the) project)$/,
  /^who(?: (?:is|are)|\x27s|s) (?:working on|assigned to|on|leading|handling|in charge of) (?:it|this|that|(?:this|that|the) project)$/,
  /^who(?: is|\x27s|s) (?:its owner|the owner(?: of (?:it|this|that|(?:this|that|the) project))?)$/,
];

const NEXT_PATTERNS: readonly RegExp[] = [
  /^why is (?:it|this|that|(?:this|that|the) project) (?:blocked|stuck|waiting|paused)$/,
  /^what(?: is|'s) (?:blocking|holding up) (?:it|this|that|(?:this|that|the) project)$/,
  /^what(?:(?: is|\x27s|s) (?:next|the next step)| are the next steps)(?: (?:for|on) (?:it|this|that|(?:this|that|the) project))?$/,
  /^how(?: is|\x27s|s) (?:it|this|that|(?:this|that|the) project) (?:going|doing|progressing|looking)$/,
  /^what(?: is|\x27s|s) (?:its status|the status(?: (?:of|on|for) (?:it|this|that|(?:this|that|the) project))?)$/,
  /^where (?:does (?:it|this|that|(?:this|that|the) project) stand|is (?:it|this|that|(?:this|that|the) project) at)$/,
];

const USAGE_PATTERNS = [
  /^(?:why (?:so many tokens|so much token usage)|why did (?:it|this|this project) use so many tokens|(?:show (?:me )?)?(?:the )?token breakdown)$/,
  /^how many (?:tokens|runs) (?:did (?:it|this|that|(?:this|that|the) project) use|has (?:it|this|that|(?:this|that|the) project) used)$/,
  /^how many runs (?:are )?(?:left|remaining)(?: (?:on|for) (?:it|this|that|(?:this|that|the) project))?$/,
  /^what(?: is|\x27s|s) its (?:(?:token|run) )?usage$/,
];

export function projectFollowup(
  q: string,
): "owner" | "next" | "usage" | "reports" | undefined {
  const normalized = q.trim().replace(/\s+/g, " ");
  if (!normalized) {
    return undefined;
  }
  if (
    /^(?:what did (?:the )?readers find|who(?: has|'s) reported back|show(?: me)? (?:the )?reader (?:reports|findings|evidence))$/.test(
      normalized,
    )
  )
    return "reports";
  if (OWNER_PATTERNS.some((pattern) => pattern.test(normalized))) {
    return "owner";
  }
  if (NEXT_PATTERNS.some((pattern) => pattern.test(normalized))) {
    return "next";
  }
  if (USAGE_PATTERNS.some((pattern) => pattern.test(normalized))) {
    return "usage";
  }
  return undefined;
}

type Query =
  | {
      mode: "attention" | "team" | "needs" | "mine";
      follow?: never;
      blockedOnly?: boolean;
    }
  | {
      mode: "owner";
      title: string;
      progress?: boolean;
      follow?: ReturnType<typeof projectFollowup>;
    };
export function workQuery(text: string, manager: boolean): Query | undefined {
  const q = text
    .trim()
    .toLowerCase()
    .replace(/[’]/g, "'")
    .replace(/[?.!]+$/, "")
    .trim();
  if (
    !manager &&
    /^(?:what should i do next|what needs my input|what do i need to decide)(?: today)?$/.test(
      q,
    )
  )
    return { mode: "needs" } as const;
  if (manager) {
    if (
      /^(?:what(?: is|'s) blocked|which projects are (?:blocked|stuck|waiting))(?: today)?$/.test(
        q,
      )
    )
      return { mode: "attention", blockedOnly: true };
    if (
      /^(?:what should i do next|what needs my attention|what needs my input|what do i need to decide|what(?: is|'s) waiting (?:on|for) me|what do i need to review)(?: today)?$/.test(
        q,
      )
    )
      return { mode: "attention" } as const;
    if (
      /^(?:how(?: is|'s) (?:the|my|our) team doing|team status|project status|who owns (?:what|each project)|what(?: is|'s) everyone working on)$/.test(
        q,
      )
    )
      return { mode: "team" } as const;
    const follow = projectFollowup(q);
    if (follow)
      return { mode: "owner", title: "", follow, progress: follow !== "owner" };
    const next = nextTitle(q);
    if (next) return { mode: "owner", title: next, progress: true } as const;
    const match =
      /^(?:who owns|who(?: is|'s) (?:responsible for|working on|in charge of)) (.+)$/.exec(
        q,
      );
    if (
      match &&
      !/[;?!\n]|\b(?:then|also|please|and (?:send|start|assign|do|create|draft|tell|when|why|how|can|give|what|is|who))\b/.test(
        match[1],
      )
    ) {
      const title = normalize(match[1]);
      if (title) return { mode: "owner", title } as const;
    }
  }
  if (/^(?:what are you working on|what(?: is|'s) on your plate)$/.test(q))
    return { mode: "mine" } as const;
  if (q === "what do you need from me") return { mode: "needs" } as const;
}
export const normalize = (s: string) =>
  s
    .trim()
    .toLowerCase()
    .replace(/[’]/g, "'")
    .replace(/^[“"']+|[”"'?.!]+$/g, "")
    .trim()
    .replace(/\s+/g, " ");

type WorkState = Project & {
  quotaWait?:QuotaWait;
  lateTasks?: number;
  reviewReturns?: number;
  correctionRuns?: number;
  running?: boolean;
  recoveryHeld?: boolean;
  waitingFor?: string;
};
export function workReport(
  q: Query,
  speaker: Seat,
  people: Seat[],
  projects: WorkState[],
  now = Date.now(),
  availability?: { reason: string; paused: boolean; nextCheck?:number },
) {
  const name = (id: string) =>
    people.find((e) => e.id === id)?.name ?? "Check staffing in Team";
  const rows = projects
    .flatMap((p) => {
      const closed = p.state === "Complete" || p.state === "Canceled";
      const alert = !closed && missed(p.watch, now);
      const owner = alert || p.state === "Needs input" || p.state === "Ready";
      const wait =
        closed || owner || p.running || speaker.role !== "Manager"
          ? undefined
          : p.recoveryHeld
            ? "Held after recovery. Review Run controls."
            : p.waitingFor
              ? "An assigned employee is paused. Check Team."
              : availability?.paused ||
                  availability?.reason === "AI runs paused by owner."
                ? "Office paused. Check Run controls."
                : p.quotaWait && availability
                  ? quotaWaitText(p,availability,now)
                : availability?.reason.startsWith("Codex")
                  ? "Provider limit. Check Runner for the next available time."
                  : availability?.reason.startsWith("Daily token")
                    ? "Waiting for tokens. Check Runner for usage and capacity."
                    : availability?.reason
                      ? "Waiting for capacity. Check Runner."
                      : undefined;
      const targetLate =
        !closed && !!p.due && new Date(p.due + "T23:59:59").getTime() < now;
      const lateTasks =
        !closed && speaker.role === "Manager" ? p.lateTasks || 0 : 0;
      const overdue = targetLate || lateTasks > 0;
      const readers =
        p.reads?.filter((t) => !t.result).map((t) => t.employee) ?? [];
      const relay = guidance(p);
      const mine =
        relay?.worker === speaker.id ||
        (alert && p.watch?.lead === speaker.id) ||
        p.manager === speaker.id ||
        p.actor === speaker.id ||
        readers.includes(speaker.id);
      if (q.mode !== "owner" && closed) return [];
      if (
        (q.mode === "mine" ||
          q.mode === "needs" ||
          speaker.role !== "Manager") &&
        !mine
      )
        return [];
      if (
        (q.mode === "attention" &&
          !owner &&
          (q.blockedOnly ? !wait : !overdue)) ||
        (q.mode === "needs" && !owner)
      )
        return [];
      const action =
        alert && p.watch
          ? (p.watch.delivered
              ? "Review late delivery"
              : "Review missed checkpoint") +
            " · Lead " +
            name(p.watch.lead)
          : p.state === "Ready"
            ? p.reviewUntil && p.reviewUntil <= now
              ? "Check expired review"
              : "Check internal review"
            : p.handoffRequired
              ? "Choose a replacement"
              : p.ownerPause
                ? "Review your pause"
                : p.reviewPause
                  ? p.correctionRuns && speaker.id === p.manager
                    ? correctionLabel(p.correctionRuns)
                    : p.reviewReturns && speaker.id === p.manager
                    ? "Escalated after " +
                      p.reviewReturns +
                      " returns. Decide on a revision"
                    : "Review corrections"
                  : p.question
                    ? "Answer a question"
                    : p.document?.state === "Private draft"
                      ? "Review private sharing"
                      : needsPlanReview(p, speaker.id, now)
                        ? planReviewLabel
                        : "Inspect blocker";
      const step = closed
        ? p.state
        : owner
          ? "You · " + action + " · " + name(p.actor)
          : relay ? relay.label + " · Next: " + name(relay.responder)
          : readers.length
            ? "Readers · " + readers.map(name).join(", ")
            : p.state + " · " + name(p.actor);
      return [
        {
          id: p.id,
          goal: p.goal,
          manager: name(p.manager),
          wait,
          inspect: !wait
            ? undefined
            : p.recoveryHeld
              ? ("Run controls" as const)
              : p.waitingFor
                ? ("Team" as const)
                : availability?.paused ||
                    availability?.reason === "AI runs paused by owner."
                  ? ("Run controls" as const)
                  : ("Runner" as const),
          step:
            step +
            (wait ? " · " + wait : "") +
            (lateTasks
              ? " · " +
                lateTasks +
                " overdue " +
                (lateTasks === 1 ? "task" : "tasks")
              : ""),
          targetLate,
          owner,
          due: p.due,
          overdue,
          rank: closed ? 4 : owner ? (overdue ? 0 : 1) : overdue ? 2 : 3,
        },
      ];
    })
    .sort(
      (a, b) =>
        a.rank - b.rank || (a.due || "9999").localeCompare(b.due || "9999"),
    );
  if (q.mode !== "owner") return rows;
  if (q.follow) return rows.length === 1 ? rows : [];
  const exact = rows.filter((r) => normalize(r.goal) === q.title);
  if (exact.length) return exact;
  const fragment = q.title.replace(/^(?:the )?(?:project )?/, "");
  const stripped = rows.filter((r) => normalize(r.goal) === fragment);
  if (stripped.length) return stripped;
  return fragment
    ? rows.filter((r) => normalize(r.goal).includes(fragment))
    : [];
}
export function workReply(q: Query, rows: ReturnType<typeof workReport>) {
  if (!rows.length)
    return q.mode === "owner"
      ? "I couldn’t match that project. Try its title from Work."
      : q.mode === "attention"
        ? q.blockedOnly
          ? "No open projects have a recorded blocker."
          : "No projects are overdue or waiting for you."
        : q.mode === "needs"
          ? "None of my current projects need your input."
          : q.mode === "mine"
            ? "I have no current project assignments."
            : "No open projects in Work.";
  const n = rows.length;
  const intro =
    q.mode === "owner"
      ? n > 1
        ? n + " matches. Choose a project below."
        : q.progress
          ? "Project update"
          : "Project ownership"
      : n +
        " project" +
        (n === 1 ? "" : "s") +
        " · " +
        rows.filter((r) => r.owner).length +
        " waiting for you · " +
        rows.filter((r) => r.overdue).length +
        " overdue" +
        (rows.some((r) => r.wait)
          ? " · " + rows.filter((r) => r.wait).length + " on hold"
          : "");
  const first = rows[0];
  const title =
    first.goal.length > 90 ? first.goal.slice(0, 89) + "…" : first.goal;
  return q.mode === "owner" && n > 1
    ? intro
    : intro +
        "\n" +
        title +
        "\nCoordinator · " +
        first.manager +
        "\n" +
        first.step +
        (first.due
          ? " · " + (first.targetLate ? "Overdue " : "Due ") + first.due
          : "");
}
