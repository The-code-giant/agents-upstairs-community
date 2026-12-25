import { createHash } from "node:crypto";
import { z } from "zod";
import { classifyBrief, type ObjectiveKind } from "../../src/operations/objectiveKinds.ts";
import type { Office } from "../../src/contracts.ts";
import type { OfficeService } from "../operations/officeService.ts";
import type { Runner } from "../runtime/runner.ts";
import type { Project } from "./projects.ts";
import { catalog, type Choices } from "../runtime/runSettings.ts";
import { comparison } from "../operations/objectiveRoutes.ts";

export function writerComparison(
  r: Runner,
  o: Office,
  id: string,
  primary: Choices,
  scope: string,
  category: ObjectiveKind = "short",
) {
  const history = comparison(r.db, o, id, primary, scope, category);
  let workProof: string | undefined;
  if (history.recommend && history.alt && primary.model !== "default") {
    const policy = r.settings.policy(o, id);
    const models = catalog();
    if (
      !policy.locked &&
      [primary, history.alt].every((s) =>
        models.some(
          (m) => m.model === s.model && m.efforts.includes(s.effort!),
        ),
      )
    )
      workProof = createHash("sha256")
        .update(
          JSON.stringify([o, id, scope, policy.revision, primary, history]),
        )
        .digest("hex");
  }
  return { ...history, workProof };
}

function offer(
  r: Runner,
  o: Office,
  id: string,
  goal: string,
  attachment?: string,
) {
  const category = classifyBrief(goal, attachment?.trim() ? [attachment] : []);
  if (!category) return;
  return writerComparison(r, o, id, r.settings.get(o, id), r.scope(), category);
}

function permission(r: Runner, o: Office, p: Project, settings: Choices) {
  const policy = r.settings.policy(o, p.actor);
  if (
    policy.locked ||
    !catalog().some(
      (m) => m.model === settings.model && m.efforts.includes(settings.effort!),
    )
  )
    return;
  return createHash("sha256")
    .update(
      JSON.stringify([
        o,
        p.id,
        p.step,
        p.actor,
        r.scope(),
        policy.revision,
        r.settings.get(o, p.actor),
        settings,
      ]),
    )
    .digest("hex");
}

export function writerValid(
  r: Runner,
  o: Office,
  p: Project,
  dispatch = false,
) {
  const choice = p.writerChoice;
  if (!choice || choice.step !== p.step) return true;
  return (
    p.state === "Assigned" &&
    p.actor === choice.employee &&
    permission(r, o, p, choice.settings) === choice.permission &&
    (!dispatch ||
      offer(r, o, p.actor, p.goal, p.attachment)?.workProof === choice.proof)
  );
}

export function assignWriter(
  d: OfficeService,
  o: Office,
  a: Record<string, unknown>,
) {
  const consent = z
    .strictObject({
      proof: z.string().regex(/^[a-f0-9]{64}$/),
      id: z.string().uuid(),
      employee: z.string(),
      goal: z.string(),
      attachment: z.string(),
    })
    .parse(a.writerChoice);
  if (
    consent.id !== a.id ||
    consent.employee !== a.employee ||
    consent.goal !== a.goal ||
    consent.attachment !== (a.attachment ?? "") ||
    a.backup !== undefined ||
    a.inline ||
    a.document ||
    a.reads ||
    a.planFirst ||
    a.skills ||
    a.checklist ||
    a.loan ||
    a.recall ||
    a.lessonId ||
    a.managerPermission ||
    a.origin ||
    a.success ||
    a.followUp ||
    Object.keys(a.settings ?? {}).length ||
    Object.values(a.routing ?? {}).some((s) => Object.keys(s ?? {}).length)
  )
    throw Error(
      "Use one direct assignment with employee defaults or clear the suggested model.",
    );
  const r = d.c.r;
  r.transaction(() => {
    if (
      r.db
        .prepare("SELECT 1 FROM projects WHERE office=? AND id=?")
        .get(o, consent.id)
    )
      throw Error("This project already exists. Open it in Work.");
    d.start(o, a);
    const p = d.list(o).find((x) => x.id === a.id)!;
    const evidence = offer(r, o, p.actor, p.goal, p.attachment);
    if (
      p.state !== "Assigned" ||
      p.actor !== consent.employee ||
      !evidence?.alt ||
      consent.proof !== evidence.workProof
    )
      throw Error(
        "The model suggestion changed. Refresh and review the first draft settings.",
      );
    const binding = permission(r, o, p, evidence.alt);
    if (!binding) throw Error("Review the current employee settings.");
    p.writerChoice = {
      permission: binding,
      step: p.step,
      employee: p.actor,
      proof: consent.proof,
      settings: evidence.alt,
    };
    d.log(
      p,
      "Owner",
      "Approved " +
        evidence.alt.model +
        " · " +
        evidence.alt.effort +
        " effort for the first draft only. Based on Runner reviews. Later steps use employee settings.",
      "settings",
    );
    d.save(o, p, true);
  });
}
