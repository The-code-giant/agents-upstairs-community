import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { OfficeService } from "./officeService.ts";
import type { Office } from "../../src/contracts.ts";
import { hashText, type Project } from "../projects/projects.ts";
import { managerReviewed } from "../../src/projects/taskHandoff.ts";
import { startMobileTeam } from "./mobileTeam.ts";

import {
  editionCorrections,
  editionSchema,
  plannerEdition,
  filenames,
} from "./plannerEdition.ts";

const config = z
  .object({
    office: z.string().regex(/^[a-z0-9]+$/),
    manager: z.string(),
    project: z.string().uuid(),
    digest: z.string().regex(/^[a-f0-9]{64}$/),
    sender: z.email(),
    price: z.number().positive(),
    minimum: z.number().int().min(1).max(300),
    logic: z.string().uuid(),
    build: z.string().uuid(),
    settings: z
      .object({ model: z.literal("gpt-6-luna"), effort: z.literal("low") })
      .optional(),
    seats: z.literal(2),
    edition: editionSchema.optional(),
    managerCheckMinutes: z.literal(5).optional(),
    managerSince: z.number().int().positive().optional(),
    parallelBuild: z.literal(true).optional(),
    restartEvent: z
      .string()
      .regex(/^talk-[a-f0-9-]{36}$/)
      .optional(),
  })
  .strict()
  .refine(
    (c) =>
      !c.edition ||
      (c.parallelBuild &&
        new Set([
          c.project,
          c.build,
          c.logic,
          c.edition.decision,
          ...c.edition.modules,
          ...(c.edition.polish ? [c.edition.polish] : []),
        ]).size === (c.edition.polish ? 9 : 8)),
  );
export type PilotConfig = z.infer<typeof config>;
const response = z.object({
  pending: z.number().int().nonnegative(),
  confirmed: z.number().int().nonnegative(),
  requests: z.number().int().nonnegative(),
  invited: z.number().int().nonnegative(),
  invite: z
    .object({
      email: z.email(),
      key: z.string().regex(/^[a-f0-9]{64}$/),
      token: z.string().regex(/^[a-f0-9]{64}$/),
    })
    .optional(),
});
export function pilotApproved(p: Project | undefined, c: PilotConfig) {
  const memo = p?.tickets.at(-1);
  return (
    !!p &&
    p.id === c.project &&
    p.manager === c.manager &&
    p.state === "Ready" &&
    !!p.publicResearch &&
    !!memo?.accepted &&
    !!memo.output &&
    hashText(memo.output) === c.digest &&
    memo.output
      .split("\n")
      .some(
        (line) => line.trim() === "PILOT USD " + c.price + " MIN " + c.minimum,
      )
  );
}
export function customerPilot(
  desk: OfficeService,
  dir: string,
  paused: () => boolean,
) {
  const file = join(dir, "pantry-week.json");
  if (!existsSync(file)) return;
  let c: PilotConfig, secret: string;
  try {
    c = config.parse(JSON.parse(readFileSync(file, "utf8")));
    secret = z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .parse(readFileSync(join(dir, "pantry-week.key"), "utf8"));
  } catch {
    console.warn("Pilot unavailable. Check the local configuration.");
    return;
  }
  const o = c.office as Office;
  const valid = () =>
    !paused() &&
    !desk.c.r.holds.state(o).held &&
    !desk.c.r.holds.employee(o, c.manager).held &&
    !desk.c.r.holds.recovery.blocked(o, "project", c.project) &&
    pilotApproved(
      desk.list(o).find((p) => p.id === c.project),
      c,
    );
  const returns = c.edition
    ? editionCorrections(desk, o, c.manager, c.edition.modules, valid, [
        c.build,
        c.logic,
      ])
    : undefined;
  desk.correctModule = returns?.correct;
  desk.moduleSuccessor = returns?.successor;
  desk.mobileSource = (office, p) => {
    const i =
      c.edition?.modules.findIndex(
        (id) => id === p.id || returns?.current(id) === p.id,
      ) ?? -1;
    const t = p.tickets[0];
    return (
      office === o &&
      (p.id === c.build || p.id === c.logic || i >= 0) &&
      p.manager === c.manager &&
      !p.document &&
      !p.publicResearch &&
      !p.attachment &&
      !p.reads &&
      !p.ongoing &&
      p.tickets.length === 1 &&
      !!t &&
      t.assignedBy === c.manager &&
      t.employee === t.firstWriter &&
      t.reviewRoute?.length === 1 &&
      t.reviewRoute[0] === c.manager &&
      !t.needsReplacement &&
      t.task === p.goal &&
      p.goal.startsWith(
        i >= 0
          ? "Pantry Week v2 · " + filenames[i] + "."
          : p.id === c.build
            ? "React Native App.jsx."
            : "React Native meals.js.",
      )
    );
  };
  if (c.managerCheckMinutes) {
    const timer = desk.checks.list(o)[c.manager];
    if (!timer)
      desk.checks.save(
        o,
        { person: c.manager, minutes: 5, revision: 0 },
        c.managerSince ?? Date.now(),
      );
    desk.registerManagerCheck(o, c.manager, c.managerSince ?? Date.now());
  }
  let report = "";
  const call = async (action: string, key?: string) => {
    const result = await fetch(
      "https://pantry-week-pilot.vercel.app/api/pilot",
      {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(12000),
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + secret,
        },
        body: JSON.stringify({ action, key, price: c.price }),
      },
    );
    if (!result.ok) throw Error("Pilot sync unavailable");
    return result.json();
  };
  const status = (detail: string, waiting = true) => {
    desk.pilotStatus = {
      office: o,
      project: c.project,
      checked: Date.now(),
      detail: detail + report,
      waiting,
    };
  };
  let running = false;
  const poll = async () => {
    if (!valid()) return;
    const project = desk.view(o).projects.find((p) => p.id === c.project);
    if (!project || !managerReviewed(project) || project.checkpointWaiting)
      return;
    if (c.edition?.polish && returns)
      await returns
        .polish(c.edition.polish)
        .catch(() => status("Check manager quality brief"));
    const build = async () =>
      c.edition
        ? plannerEdition(desk, c, valid, returns?.current).catch(
            () => "Check module assignments or source link",
          )
        : startMobileTeam(
            desk,
            c,
            valid,
            dir,
            async () =>
              c.parallelBuild === true ||
              response.parse(await call("status")).confirmed >= c.minimum,
          ).catch(() => "Check staffing or module compilation");
    // An explicit local grant is independent of the invitation service.
    const early = c.parallelBuild ? build() : undefined;
    try {
      let state = response.parse(await call("status"));
      if (!valid()) return;
      if (state.pending > 0 && desk.c.r.companyTools.google) {
        const send = await desk.c.r.companyTools.google.pilotSender(
          o,
          c.manager,
          c.sender,
        );
        if (!valid()) return;
        const next = response.parse(await call("claim"));
        const invite = next.invite;
        if (invite && valid()) {
          await send(invite.email, invite.token, c.price);
          await call("sent", invite.key);
          state = response.parse(await call("status"));
        }
      }
      if (!valid()) return;
      const count =
        state.confirmed +
        "/" +
        c.minimum +
        " confirmed at US$" +
        c.price +
        "/month";

      const step = early
        ? await early
        : state.confirmed >= c.minimum
          ? await build()
          : undefined;
      if (valid())
        status(
          count +
            " · " +
            state.invited +
            " invited" +
            (step ? " · " + step : ""),
          state.confirmed < c.minimum || step !== "React Native bundle ready",
        );
    } catch {
      const step = await early;
      if (valid())
        status(
          "Pilot check paused · Check sender and connection" +
            (step ? " · " + step : ""),
        );
    }
  };
  return () => {
    if (running) return;
    if (c.managerCheckMinutes) {
      const timer = desk.checks.list(o)[c.manager];
      report =
        timer?.minutes === 5
          ? " · " +
            (timer.report.startsWith("Manager check")
              ? timer.report
              : "Manager check every 5 min")
          : " · Manager recovery off";
    }
    running = true;
    void poll()
      .catch(() => status("Pilot check paused · Check sender and connection"))
      .finally(() => {
        running = false;
      });
  };
}
