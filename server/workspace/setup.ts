import { catalog, preferences, validate } from "../runtime/runSettings.ts";
import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { z } from "zod";
import { discover, hostPath } from "../extensions/discover.ts";
import { probe } from "../runtime/cli.ts";
import { createCompany } from "../team/companies.ts";
import type { Runner } from "../runtime/runner.ts";
import { maxTeam, teamProblem } from "../../src/team/specialties.ts";
export class SetupProblem extends Error {}
const field = z
  .string()
  .trim()
  .min(2)
  .max(42)
  .regex(/^[^\p{C}]+$/u);
const password = z.string().min(12).max(256);
const profile = z.object({ name: field, password }).strict();
const team = z
  .object({
    company: field,
    manager: field,
    managerSettings: preferences.optional(),
    goal: z.string().trim().min(8).max(600),
    remember: z.boolean(),
    hiring: z.boolean(),
    limit: z.number().int().min(0).max(3),
    disableLimits: z.boolean().optional(),
    staff: z
      .array(
        z
          .object({
            name: field,
            specialty: field,
            settings: preferences.optional(),
          })
          .strict(),
      )
      .min(1)
      .max(maxTeam - 1),
  })
  .strict();
const derive = async (p: string, s: string) =>
  (await promisify(scrypt)(p, s, 64)) as Buffer;
import { RememberedBrowser } from "./rememberedBrowser.ts";
export class Setup {
  readonly browsers: RememberedBrowser;
  private sessionId(session:string) {
    const owner=this.r.db.prepare("SELECT salt FROM local_owner WHERE id=1").get();
    return createHash("sha256").update(String(owner?.salt)).update(session).digest("hex");
  }
  private attempts: number[] = [];
  constructor(private r: Runner) {
    this.browsers=new RememberedBrowser(r.db);
    r.db.exec("CREATE TABLE IF NOT EXISTS local_signins(digest TEXT PRIMARY KEY,expires INTEGER NOT NULL)");
    r.db.exec(
      "CREATE TABLE IF NOT EXISTS local_owner(id INTEGER PRIMARY KEY CHECK(id=1), name TEXT NOT NULL, salt TEXT NOT NULL, digest BLOB NOT NULL)",
    );
  }
  valid(header: string | undefined) {
    return (
      !!header &&
      header.startsWith("Bearer ") &&
      /^Bearer [A-Za-z0-9_-]{43}$/.test(header) &&
      !!this.r.db.prepare("SELECT 1 FROM local_signins WHERE digest=? AND expires>?").get(this.sessionId(header.slice(7)),Date.now())
    );
  }
  async login(input: unknown,spki?:unknown,origin="") {
    const now = Date.now();
    this.attempts = this.attempts.filter((t) => now - t < 60000);
    if (this.attempts.length >= 5) throw Error();
    this.attempts.push(now);
    const row = this.r.db.prepare("select * from local_owner where id=1").get();
    if (
      !row ||
      !timingSafeEqual(
        row.digest as Uint8Array,
        await derive(password.parse(input), String(row.salt)),
      )
    )
      throw Error();
    const device=spki===undefined?undefined:this.browsers.enroll(spki,origin);
    return this.issue(device);
  }
  registerBrowser(spki: unknown, origin: string) {
    return this.issue(this.browsers.enroll(spki, origin));
  }
  renew(origin:string,id:string,nonce:string,signature:string){
    return this.issue(this.browsers.authenticate(id,origin,nonce,signature));
  }
  logout(header:string){
    if(this.valid(header))this.browsers.revoke(this.sessionId(header.slice(7)));
  }
  private issue(device?:string){
    const now=Date.now();
    this.r.db.prepare("DELETE FROM local_signins WHERE expires<=?").run(now);
    this.r.db.exec("DELETE FROM browser_sessions WHERE digest NOT IN (SELECT digest FROM local_signins)");
    const session = randomBytes(32).toString("base64url");
    this.r.db.prepare("INSERT INTO local_signins VALUES(?,?)").run(this.sessionId(session), now + 12 * 3600000);
    if(device)this.r.db.prepare("INSERT INTO browser_sessions VALUES(?,?)").run(this.sessionId(session),device);
    return { session,device };
  }
  status() {
    const row = this.r.db.prepare("select name from local_owner").get();
    const found = discover(hostPath(process.env.PATH ?? ""));
    const has = (name: string) =>
      found.find((entry) => entry.name === name)?.installed === true;
    return {
      owner: row?.name ?? null,
      platform: process.platform,
      models: catalog(),
      codex: has("Codex"),
      clis: {
        codex: has("Codex"),
        antigravity: has("Antigravity"),
        claude: has("Claude Code"),
      },
      limit: this.r.cap,
    };
  }
  async act(kind: string, data: unknown) {
    if (kind === "check") {
      const result = await probe("codex", new AbortController().signal);
      return { connected: result === "ok", result };
    }
    if (kind === "owner") {
      if (!profile.safeParse(data).success)
        throw new SetupProblem(
          "Use a name of 2–42 characters and a password of 12–256 characters.",
        );
      if (this.status().owner)
        throw new SetupProblem("An owner already exists. Sign in to continue.");
      const p = profile.parse(data),
        salt = randomBytes(24).toString("hex");
      this.r.db
        .prepare("INSERT INTO local_owner VALUES(1,?,?,?)")
        .run(p.name, salt, await derive(p.password, salt));
      return this.status();
    }
    if (kind !== "team" || !this.status().owner) throw Error();
    const parsed = team.safeParse(data);
    if (!parsed.success) {
      const key = parsed.error.issues[0].path[0];
      throw new SetupProblem(
        key === "goal"
          ? "Enter a goal of 8–600 characters."
          : key === "staff"
            ? "Review specialist names and specialties. Each must be 2–42 characters."
            : key === "limit"
              ? "Choose a valid daily AI limit."
              : "Review the " + String(key ?? "workspace") + " field.",
      );
    }
    const t = parsed.data;
    try {
      for (const settings of [
        t.managerSettings,
        ...t.staff.map((p) => p.settings),
      ])
        if (settings) validate(settings);
    } catch {
      throw new SetupProblem(
        "Check the model and reasoning effort for each employee.",
      );
    }
    const problem = teamProblem(t.manager, t.staff);
    if (problem) throw new SetupProblem(problem);
    if (t.limit > this.r.cap)
      throw new SetupProblem(
        "Choose at most " + this.r.cap + " attempts per day.",
      );
    try {
      const id = createCompany(
        this.r,
        {
          name: t.company,
          type: "Independent workspace",
          job: t.goal,
          employee: t.staff[0].name,
          role: t.staff[0].specialty,
          signal: "reviewed evidence",
          contact: "confirmed identity",
        },
        t,
        (id) => {
          if(t.disableLimits && t.limit>0)
            this.r.db.prepare("INSERT INTO limit_controls(office,enabled,version) VALUES(?,0,1)").run(id);
        },
      );
      return { id };
    } catch (e) {
      if (e instanceof Error && e.message === "Name already exists")
        throw new SetupProblem(
          "That organization name is taken. Go back and choose another.",
        );
      if (
        e instanceof Error &&
        e.message === "Remove credentials before importing"
      )
        throw new SetupProblem(
          "Go back to your goal and remove possible credentials before saving it to knowledge.",
        );
      throw e;
    }
  }
}
