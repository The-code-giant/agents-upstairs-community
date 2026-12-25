import { z } from "zod";
import { build } from "esbuild";
import type { OfficeService } from "./officeService.ts";
import type { PilotConfig } from "./customerPilot.ts";
import type { Office } from "../../src/contracts.ts";
import { managerReviewed } from "../../src/projects/taskHandoff.ts";
import { screenNote } from "../workspace/vault.ts";

const uid = z.string().uuid();
export const editionSchema = z
  .object({
    decision: uid,
    polish: uid.optional(),
    modules: z.tuple([uid, uid, uid, uid]),
  })
  .strict();
export const filenames = ["App.jsx", "Pantry.jsx", "planner.js", "recipes.js"];
const spec = [
  "Default App. Import React, react-native, SafeAreaProvider/SafeAreaView from react-native-safe-area-context, default AsyncStorage from @react-native-async-storage/async-storage, Pantry default from ./Pantry, {plan} from ./planner. Save & restore all state under pantryWeek.v2; guard loading/errors & serialize writes. Tabs for week/pantry/groceries. Show detailed recipe instructions, grams, time, swaps, servings 1-6, vegetarian filter, grocery checks. Keyboard accessible. Warm forest green on ivory, polished editorial hierarchy. No remote assets.",
  "Default Pantry({items,onChange}) React Native component. Import React and react-native only. Parent handles persistence. Edit/add/remove foods in grams with validated real local expiry dates. Suggest ingredient names, smart defaults and quick entry, sort by expiry, flag expired. onChange(nextArray) only. Scrollable, accessible, keyboard friendly, warm forest green on ivory, polished type.",
  "Pure JS named export plan. Only import {recipes} from './recipes'. Choose 7 distinct eligible recipes maximizing soon-expiring matches with remaining stock; ignore expired, subtract quantities across days, scale servings, aggregate rounded-up missing grams once per name. Deterministic swaps must change only selected day without duplicates e.g. reserve baseline seven then pick unused alternatives per offset. Keep instructions consistent.",
  "No imports. JS named export const recipes with >=18 varied practical dinners incl >=14 vegetarian. Use concrete measured ingredients, lowercase common grocery names, no duplicate ingredients in recipe. Real complete concise cooking steps matched to listed ingredients, no placeholders. Include tofu, garlic, chickpeas, rice, broccoli, tomatoes, eggs, zucchini, spinach across catalog. Keep compact.",
];
const shape =
  "Item={name:string,grams:number,expiry:'YYYY-MM-DD'}. Recipe={id:string,title:string,vegetarian:boolean,minutes:number,ingredients:[{name:string,grams:number}],steps:string[]} per 1 serving. plan(items,servings,vegetarian,swaps,today) takes Item[],int,bool,7 integer swap counts starting at 0,local YYYY-MM-DD. Returns {days:Recipe[] (scaled),groceries:[{name:string,grams:number}]}. Pantry props items and onChange. Offline JS only. No tools/network/eval, raw complete source <12000 chars.";
export const moduleGoal = (i: number, task: string) =>
  "Pantry Week v2 · " +
  filenames[i] +
  ". " +
  spec[i] +
  " " +
  shape +
  " " +
  task;
const strip = (s: string) =>
  s
    .trim()
    .replace(/^```(?:json|javascript|js|jsx)?\s*\n([\s\S]*)\n```$/i, "$1");
export async function linkPlanner(files: string[]) {
  const external = [
    "react",
    "react-native",
    "react-native-safe-area-context",
    "@react-native-async-storage/async-storage",
  ];
  const names = ["./App", "./Pantry", "./planner", "./recipes"];
  const result = await build({
    stdin: {
      contents: "import App from './App';export default App",
      loader: "js",
    },
    write: false,
    bundle: true,
    platform: "neutral",
    format: "esm",
    metafile: true,
    logLevel: "silent",
    plugins: [
      {
        name: "planner",
        setup(b) {
          b.onResolve({ filter: /.*/ }, (a) => {
            const index = names.indexOf(a.importer);
            if (a.kind === "import-statement") {
              if (
                (index === 0 && external.includes(a.path)) ||
                (index === 1 && external.slice(0, 2).includes(a.path))
              )
                return { path: a.path, external: true };
              if (
                (
                  [["./Pantry", "./planner"], [], ["./recipes"], []][index] ?? [
                    "./App",
                  ]
                ).includes(a.path)
              )
                return { path: a.path, namespace: "module" };
            }
            return { errors: [{ text: "Unexpected import" }] };
          });
          b.onLoad({ filter: /.*/, namespace: "module" }, (a) => {
            const i = names.indexOf(a.path);
            return { contents: files[i], loader: i < 2 ? "jsx" : "js" };
          });
        },
      },
    ],
  });
  const out = Object.values(result.metafile.outputs)[0];
  if (
    !names.every((n) => out.inputs["module:" + n]?.bytesInOutput) ||
    !out.imports.some((i) => i.path === external[3])
  )
    throw Error("Missing module or storage");
}
export async function plannerEdition(
  desk: OfficeService,
  c: PilotConfig,
  valid: () => boolean,
  current: (id: string) => string = (id) => id,
) {
  const o = c.office as Office,
    e = c.edition!;
  const rows = () => desk.view(o).projects;
  const all = rows();
  const get = (id: string) => all.find((p) => p.id === id);
  const parts = e.modules.map((id) => get(current(id)));
  if (parts.some(Boolean)) {
    if (
      !parts.every(
        (p) =>
          p &&
          p.manager === c.manager &&
          desk.mobileSource(o, p) &&
          managerReviewed(p) &&
          !p.checkpointWaiting,
      )
    )
      return (
        parts.filter((p) => p && managerReviewed(p)).length +
        "/4 modules reviewed"
      );
    const files = parts.map((p) => strip(p!.tickets[0].output!));
    await linkPlanner(files);
    return "4/4 linked · ready for device checks";
  }
  const previous = [get(c.build), get(c.logic)];
  if (
    !previous.every(
      (p) => p && managerReviewed(p) && p.manager === c.manager,
    ) ||
    !valid()
  )
    return "Waiting for original reviews";
  const staff = previous.map((p) =>
    desk.c
      .people(o)
      .find((a) => a.id === p!.tickets[0].employee && a.role === "Researcher"),
  );
  if (!staff.every(Boolean)) return "Check developer availability";
  const job = await desk.c.infer(
    o,
    c.manager,
    e.decision,
    'Manage the next version of Pantry Week. Deliver a real offline weekly meal planner with saved pantry. Allocate each module to one of your two existing developers. Choose a short design or quality requirement per module. Return ONLY JSON array of four objects in module order, each {"developer":0,"task":"brief under 140 characters"}. Use integer 0 or 1 indexing staff. No markdown.',
    {
      staff: staff.map((s) => [s!.name, s!.specialty]),
      modules: filenames.map((name, i) => ({ name, scope: spec[i] })),
      contract: shape,
    },
  );
  if (!valid() || job.state !== "Answered" || !job.output)
    return "Waiting for staffing";
  const decisions = z
    .array(
      z
        .object({
          developer: z.number().int().min(0).max(1),
          task: z.string().trim().min(2).max(220),
        })
        .strict(),
    )
    .length(4)
    .parse(JSON.parse(strip(job.output)));
  if (rows().some((p) => e.modules.includes(p.id)))
    return "Assignments already started";
  const db = desk.c.r.db;
  db.exec("SAVEPOINT plannerEdition");
  try {
    decisions.forEach(({ developer, task }, i) => {
      screenNote(task);
      const employee = staff[developer]!.id,
        goal = moduleGoal(i, task),
        id = e.modules[i];
      const criteria =
        "Review complete usable source against the exact interface and functional requirements. Provide concrete corrections. The host links and tests separately.";
      desk.start(o, {
        id,
        goal,
        employee: "",
        due: "",
        limit: 20,
        recall: false,
        success: criteria,
      });
      const p = desk.list(o).find((x) => x.id === id)!;
      if (p.state !== "Planning" || p.actor !== c.manager)
        throw Error("Manager unavailable");
      desk.assign(o, p, { employee, task: goal, criteria }, c.manager);
      desk.save(o, p);
    });
    db.exec("RELEASE plannerEdition");
  } catch (err) {
    db.exec("ROLLBACK TO plannerEdition; RELEASE plannerEdition");
    throw err;
  }
  void desk.resume(o);
  return "4 modules assigned";
}

import { randomUUID } from "node:crypto";
import { hashText, type Project } from "../projects/projects.ts";
import { pulseEligible } from "./managerPulse.ts";
import { projectMemory } from "../knowledge/projectMemory.ts";

// One successor per returned card. Only a saved return by its own manager
// can supply the brief. Never turn an owner request into a new assignment.
export function editionCorrections(
  desk: OfficeService,
  o: Office,
  manager: string,
  modules: string[],
  valid: () => boolean,
  prototype: string[] = [],
) {
  const db = desk.c.r.db;
  db.exec(
    "CREATE TABLE IF NOT EXISTS edition_returns(office TEXT,source TEXT,revision INTEGER,child TEXT UNIQUE,allocation INTEGER,PRIMARY KEY(office,source))",
  );
  const record = (id: string) =>
    db
      .prepare(
        "SELECT child,allocation,revision FROM edition_returns WHERE office=? AND source=?",
      )
      .get(o, id);
  function chain(root: string) {
    let id = root,
      spent = 0,
      depth = 0;
    const seen = new Set<string>();
    for (let r = record(id); r; r = record(id)) {
      if (seen.has(id) || depth >= 16) throw Error("Invalid module history");
      seen.add(id);
      spent += Number(r.allocation);
      depth++;
      id = String(r.child);
    }
    return { id, spent, depth };
  }
  const current = (id: string) => chain(id).id;
  function credit(replacing?: Project) {
    const rows = desk.view(o).projects;
    // Both generations belong to this pilot. Only a correction can
    // draw from completed predecessor work, never a new design brief.
    const reserve = replacing
      ? [...new Set(prototype)].reduce((sum, id) => {
          const card = rows.find((x) => x.id === id);
          if (
            modules.includes(id) ||
            !card ||
            card.manager !== manager ||
            !desk.mobileSource(o, card) ||
            !managerReviewed(card) ||
            card.state !== "Ready" ||
            card.limit !== 20 ||
            !Number.isInteger(card.used) ||
            card.used < 0 ||
            card.running ||
            card.ownerPause ||
            card.checkpointWaiting ||
            card.recoveryHeld ||
            card.memory.stale ||
            card.question ||
            desk.c.r.holds.recovery.blocked(o, "project", id)
          )
            return sum;
          return sum + Math.max(0, card.limit - card.used);
        }, 0)
      : 0;
    return modules.reduce((sum, id) => {
      const source = rows.find((x) => x.id === id);
      const available =
        source &&
        source.manager === manager &&
        managerReviewed(source) &&
        !source.checkpointWaiting
          ? Math.max(0, Math.min(20, source.limit) - source.used)
          : 0;
      // Carry the actual residue forward only for frozen returns. A quality
      // reservation includes a separate briefing run, which is never refunded.
      let balance = sum + available;
      const path = chain(id);
      let reserved = 20;
      for (let key = id; ;) {
        const link = record(key);
        const card = rows.find((x) => x.id === key);
        const locked = link
          ? link.revision === card?.revision
          : replacing?.id === key && replacing.revision === card?.revision;
        if (
          locked &&
          card &&
          card.manager === manager &&
          card.state === "Needs input" &&
          card.reviewPause &&
          !card.running &&
          !card.ownerPause &&
          !card.recoveryHeld &&
          !card.memory.stale &&
          !card.question &&
          !card.checkpointWaiting
        ) {
          if (
            card.limit === reserved &&
            card.used >= 0 &&
            card.used <= reserved
          )
            balance += reserved - card.used;
        }
        if (!link) break;
        reserved =
          Number(link.allocation) === 13 ? 12 : Number(link.allocation);
        key = String(link.child);
      }
      return balance - path.spent;
    }, reserve);
  }
  const correct = (office: Office, p: Project) => {
    const t = p.tickets[0],
      pause = p.reviewPause,
      repeat = pause?.unchanged,
      last = p.log.at(-2),
      review = repeat ? p.log.at(-3) : last;
    if (
      office !== o ||
      !modules.some((id) => current(id) === p.id) ||
      record(p.id) ||
      !valid() ||
      desk.checks.list(o)[manager]?.minutes !== 5 ||
      !desk.mobileSource(o, p) ||
      p.state !== "Needs input" ||
      p.actor !== (repeat ? t?.employee : manager) ||
      (modules.includes(p.id)
        ? p.limit !== 20
        : ![3, 4, 5, 6, 12].includes(p.limit)) ||
      p.limit - p.used >= (repeat ? 3 : 2) ||
      !pause ||
      (repeat &&
        (last?.person !== t?.employee ||
          last?.text !== "Returned the same draft after feedback." ||
          last.ticket !== t.id ||
          last.digest !== pause.digest ||
          t.output !== t.original ||
          review?.text !== t.feedback ||
          p.direction?.source === "owner" ||
          p.log.some(
            (x) =>
              x.text ===
              "Requested a focused correction after a repeated source draft.",
          ))) ||
      !t?.output ||
      pause.ticket !== t.id ||
      hashText(t.output) !== pause.digest ||
      !review?.returned ||
      review.ticket !== t.id ||
      review.person !== manager ||
      review.digest !== pause.digest ||
      !review.text.trim() ||
      p.log.at(-1)?.kind !== "blocked" ||
      !pulseEligible({ ...p, reviewPause: undefined }, manager) ||
      projectMemory(desk.c, o, p).stale ||
      desk.c.r.holds.state(o).held ||
      desk.c.r.holds.employee(o, manager).held ||
      desk.c.r.holds.employee(o, t.employee).held ||
      desk.c.r.holds.recovery.blocked(o, "project", p.id) ||
      JSON.stringify(desk.reviewRoute(o, t.employee, manager)) !==
        JSON.stringify([manager])
    )
      return false;
    const allocation = Math.min(6, credit(p));
    if (allocation < 3) return false;
    const id = randomUUID();
    db.exec("SAVEPOINT edition_return");
    try {
      const labeled = p.goal.includes(". Correction · ")
        ? p.goal
        : p.goal.replace(". ", ". Correction · ");
      const goal = labeled.length <= 1500 ? labeled : p.goal;
      desk.start(o, {
        id,
        goal,
        employee: "",
        limit: allocation,
        due: "",
        recall: false,
        success: p.success,
      });
      const child = desk.list(o).find((x) => x.id === id)!;
      if (child.state !== "Planning" || child.actor !== manager)
        throw Error("Manager unavailable");
      desk.assign(
        o,
        child,
        { employee: t.employee, task: goal, criteria: t.criteria },
        manager,
      );
      const ticket = child.tickets[0];
      ticket.original = t.output;
      ticket.feedback = ticket.correction = review.text.slice(0, 1500);
      ticket.automaticCorrection = true;
      desk.log(
        child,
        "System",
        "Follow-up for the returned module · " + p.id,
        "settings",
      );
      if (repeat) {
        desk.log(
          child,
          "System",
          "Requested a focused correction after a repeated source draft.",
          "settings",
        );
        desk.requestSourceGuidance(o, child);
      }
      desk.save(o, child);
      db.prepare("INSERT INTO edition_returns VALUES(?,?,?,?,?)").run(
        o,
        p.id,
        p.revision,
        id,
        allocation,
      );
      db.exec("RELEASE edition_return");
      return true;
    } catch {
      db.exec("ROLLBACK TO edition_return; RELEASE edition_return");
      return false;
    }
  };
  async function polish(event: string) {
    const root = modules[0];
    const ready = () => {
      if (
        record(root) ||
        desk.c.r.holds.state(o).held ||
        desk.c.r.holds.employee(o, manager).held ||
        desk.c.r.holds.recovery.blocked(o, "project", root) ||
        !valid() ||
        desk.checks.list(o)[manager]?.minutes !== 5 ||
        credit() < 13
      )
        return;
      const item = desk.view(o).projects.find((x) => x.id === root);
      if (
        !item ||
        item.manager !== manager ||
        !managerReviewed(item) ||
        item.checkpointWaiting ||
        !desk.mobileSource(o, item)
      )
        return;
      const t = item.tickets[0];
      if (
        !t?.output ||
        desk.c.r.holds.employee(o, t.employee).held ||
        JSON.stringify(desk.reviewRoute(o, t.employee, manager)) !==
          JSON.stringify([manager])
      )
        return;
      return item;
    };
    const source = ready();
    if (!source) return;
    const job = await desk.c.infer(
      o,
      manager,
      event,
      "As product manager, set a high bar for this offline React Native meal planner. Choose an original visual direction and concrete acceptance checks for the weekly overview, meal artwork made with native shapes, useful cooking interactions and grocery progress. Preserve the existing storage schema and integrations. Return only a concise plain text brief within 800 characters. No tools, release, network, or new permissions.",
      { module: source.goal, source: source.tickets[0].output },
    );
    const item = ready();
    if (
      !item ||
      item.revision !== source.revision ||
      job.state !== "Answered" ||
      !job.output?.trim()
    )
      return;
    const t = item.tickets[0],
      brief = job.output.trim().slice(0, 1200);
    screenNote(brief);
    const id = randomUUID(),
      goal = moduleGoal(
        0,
        "Quality revision. Implement the manager brief using the reviewed source as your base. Keep pantryWeek.v2 compatible.",
      );
    db.exec("SAVEPOINT quality_card");
    try {
      desk.start(o, {
        id,
        goal,
        employee: "",
        limit: 12,
        due: "",
        recall: false,
        success:
          "Check visible improvements, useful interactions, existing functionality and persistence.",
      });
      const child = desk.list(o).find((x) => x.id === id)!;
      if (child.actor !== manager || child.state !== "Planning")
        throw Error("Manager unavailable");
      desk.assign(
        o,
        child,
        { employee: t.employee, task: goal, criteria: brief },
        manager,
      );
      const ticket = child.tickets[0];
      ticket.original = t.output;
      ticket.feedback = ticket.correction = brief;
      ticket.automaticCorrection = true;
      desk.log(child, manager, brief, "settings");
      desk.save(o, child);
      db.prepare("INSERT INTO edition_returns VALUES(?,?,?,?,?)").run(
        o,
        root,
        item.revision,
        id,
        13,
      );
      db.exec("RELEASE quality_card");
    } catch (e) {
      db.exec("ROLLBACK TO quality_card; RELEASE quality_card");
      throw e;
    }
    void desk.resume(o);
  }
  function successor(office: Office, id: string, revision: number) {
    if (office !== o) return;
    const row = record(id);
    if (row && row.revision === revision) return current(id);
  }
  return { current, correct, polish, successor };
}
