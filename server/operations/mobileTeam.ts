import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { Office } from "../../src/contracts.ts";
import { managerReviewed } from "../../src/projects/taskHandoff.ts";
import { chart, organize, hireProfileSchema } from "../team/organization.ts";
import type { OfficeService } from "./officeService.ts";
import type { PilotConfig } from "./customerPilot.ts";

const developer = z
  .object({
    name: z.string().trim().min(2).max(42),
    specialty: z.string().trim().min(2).max(42),
    hire: hireProfileSchema.refine(
      (h) =>
        h.packs.includes("Engineering") &&
        new Set(h.packs).size === h.packs.length,
    ),
    task: z.string().trim().min(10).max(480),
  })
  .strict();
const team = z.object({ ui: developer, logic: developer }).strict();
const strip = (s: string) =>
  s
    .trim()
    .replace(/^```(?:json|javascript|js|jsx)?\s*\n([\s\S]*)\n```$/i, "$1");
const contract =
  "Offline Pantry Week. plan(pantry) takes ingredient names as a string array, soonest expiry first. Returns {days:[{title:string,ingredients:string[],steps:string}],groceries:string[]} for seven dinners with combined missing groceries. No network, filesystem, dynamic imports, eval or third-party modules. Return only complete JS source under 12000 characters without markdown.";
const tasks = [
  "React Native App.jsx. Import React, react-native and {plan} from './meals'. Export default function App. Let users enter and reorder their pantry, see dinners, steps and shopping list. ",
  "React Native meals.js. No imports. Export function plan(pantry). Deterministically prioritize expiring items, handle empty inputs, deduplicate and exclude owned ingredients. ",
];
export async function compileMobile(app: string, logic: string) {
  const { build } = await import("esbuild");
  const result = await build({
    stdin: { contents: app, loader: "jsx", sourcefile: "App.jsx" },
    bundle: true,
    write: false,
    platform: "neutral",
    format: "esm",
    metafile: true,
    logLevel: "silent",
    plugins: [
      {
        name: "isolated",
        setup(b) {
          b.onResolve({ filter: /.*/ }, (a) => {
            if (a.namespace !== "pilot" && a.kind === "import-statement") {
              if (a.path === "react" || a.path === "react-native")
                return { path: a.path, external: true };
              if (a.path === "./meals")
                return { path: a.path, namespace: "pilot" };
            }
            return { errors: [{ text: "Unsupported dependency" }] };
          });
          b.onLoad({ filter: /.*/, namespace: "pilot" }, () => ({
            contents: logic,
            loader: "js",
          }));
        },
      },
    ],
  });
  const output = Object.values(result.metafile.outputs)[0];
  if (
    !output.exports.includes("default") ||
    !output.imports.some((i) => i.path === "react-native") ||
    !output.inputs["pilot:./meals"]?.bytesInOutput
  )
    throw Error("Incomplete app");
  return result.outputFiles[0].text;
}
export async function startMobileTeam(
  desk: OfficeService,
  c: PilotConfig,
  valid: () => boolean,
  dir: string,
  confirmed: () => Promise<boolean>,
) {
  const o = c.office as Office;
  const ids = [c.build, c.logic];
  const projects = () =>
    ids.map((id) => desk.view(o).projects.find((p) => p.id === id));
  if (!valid()) return "Paused";
  const pair = projects();
  if (pair.some(Boolean)) {
    let recovered = false;
    for (const p of desk.list(o)) {
      if (
        ids.includes(p.id) &&
        valid() &&
        desk.recoverMobileDraft(o, p, c.restartEvent)
      )
        recovered = true;
    }
    if (recovered) void desk.resume(o);
    if (
      !pair.every(
        (p) =>
          p &&
          p.manager === c.manager &&
          managerReviewed(p) &&
          !p.checkpointWaiting,
      )
    )
      return "Follow both development cards";
    const path = join(dir, "pantry-week-native");
    const app = strip(pair[0]!.tickets[0].output!),
      logic = strip(pair[1]!.tickets[0].output!);
    const pkg = JSON.stringify(
      {
        name: "pantry-week",
        version: "0.1.0",
        private: true,
        main: "node_modules/expo/AppEntry.js",
        scripts: { start: "expo start" },
        dependencies: {
          expo: "57.0.11",
          react: "19.2.3",
          "react-native": "0.86.2",
        },
      },
      null,
      2,
    );
    if (
      existsSync(join(path, "App.bundle.js")) &&
      readFileSync(join(path, "App.jsx"), "utf8") === app &&
      readFileSync(join(path, "meals.js"), "utf8") === logic
    )
      return "React Native bundle ready";
    const bundle = await compileMobile(app, logic);
    if (
      !valid() ||
      !projects().every(
        (p, i) =>
          p &&
          managerReviewed(p) &&
          p.tickets[0].output === pair[i]!.tickets[0].output,
      )
    )
      return "Review changed";
    mkdirSync(path, { recursive: true, mode: 0o700 });
    for (const [name, value] of Object.entries({
      "App.jsx": app,
      "meals.js": logic,
      "package.json": pkg,
      "App.bundle.js": bundle,
    })) {
      const file = join(path, name);
      if (!existsSync(file))
        writeFileSync(file, value, { flag: "wx", mode: 0o600 });
      else if (readFileSync(file, "utf8") !== value)
        throw Error("Existing file changed");
    }
    return "React Native bundle ready";
  }
  const people = desk.c.people(o),
    root = people.find((e) => e.id === c.manager && e.role === "Manager");
  if (!root || desk.busy) return "Awaiting manager availability";
  const job = await desk.c.infer(
    o,
    c.manager,
    c.build,
    (c.parallelBuild
      ? "The owner authorized a prototype in parallel with ongoing validation. Demand is unproven. "
      : "The authorized opt-in price threshold was reached. ") +
      'As manager hire two new AI developers, choose built-in skill packs and delegate this offline app. Return ONLY JSON {"ui":{"name":"unique full name","specialty":"2-42 chars","hire":{"remit":"short","voice":"short","deliverable":"short","packs":["Engineering","Design"]},"task":"specific design direction 10-480 chars"},"logic":{same fields}}. Include Engineering, optionally Design or Review. Neither name may exist. One line per field. Aim for a polished accessible iPhone experience with visual hierarchy and useful meal variety. Use short original names.',
    {
      existing: people.map((e) => e.name),
      tasks,
      contract,
      priceUSD: c.price,
      targetConfirmations: c.minimum,
    },
  );
  if (!(await confirmed())) return "Rechecking confirmations";
  if (!valid() || projects().some(Boolean)) return "Checking team";
  if (job.state !== "Answered" || !job.output)
    return "Staffing decision pending";
  const plan = team.parse(JSON.parse(strip(job.output)));
  const hires = [plan.ui, plan.logic];
  organize(
    desk.c,
    o,
    [
      ...chart(desk.c, o),
      ...hires.map(({ name, specialty, hire }) => ({
        name,
        specialty,
        hire: {
          ...hire,
          packs: hire.packs.filter((pack) => pack !== specialty),
        },
        department: "Mobile",
        lead: root.name,
        settings: c.settings,
      })),
    ],
    true,
    () => {
      hires.forEach(({ name, task }, i) => {
        const id = ids[i],
          employee = desk.c.people(o).find((e) => e.name === name)!.id;
        const goal = tasks[i] + contract + " " + task;
        const criteria =
          "Review the requested module for valid source, integration contract and offline behavior. Return revisions to its developer until complete.";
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
    },
  );
  void desk.resume(o);
  return "Two developers assigned";
}
