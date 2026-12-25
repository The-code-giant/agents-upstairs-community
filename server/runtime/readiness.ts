import { randomUUID } from "node:crypto";
import { z } from "zod";
import { cleanEnv, probe } from "./cli.ts";
import { discover, hostPath } from "../extensions/discover.ts";
import { testPrompt, type Runner } from "./runner.ts";
import { validate } from "./runSettings.ts";
import type { Office } from "../../src/contracts.ts";
import { perAttempt } from "./officeUsage.ts";

type Check = {
  scope: string;
  at: number;
  result: string;
  login: boolean;
  version?: string;
};
const action = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("prepare"),
      employee: z.string().min(1).max(150),
    })
    .strict(),
  z
    .object({
      kind: z.literal("run"),
      ticket: z.string().uuid(),
      confirm: z.literal(true),
    })
    .strict(),
]);
const conflict = () =>
  !!(process.env.OPENAI_API_KEY || process.env.CODEX_API_KEY);
export class TrialProblem extends Error {}
export class Readiness {
  private sequence = 0;
  private checked?: Check;
  private offers = new Map<
    Office,
    { employee: string; ticket: string; expires: number; binding: string }
  >();
  private busy = new Set<Office>();
  constructor(
    private r: Runner,
    private readonly enabled: boolean,
    private inspect = probe,
  ) {}
  async check() {
    const sequence = ++this.sequence;
    this.checked = undefined;
    this.offers.clear();
    const scope = this.r.scope();
    let login = false,
      version: string | undefined;
    const status = await this.inspect(
      "codex",
      AbortSignal.timeout(30000),
      undefined,
      (key, value) => {
        if (key === "login") login = true;
        else version = value;
      },
    );
    const result =
      !this.r.connectionCurrent() ||
      sequence !== this.sequence ||
      this.r.scope() !== scope
        ? "incompatible"
        : conflict()
          ? "unsafe"
          : status;
    if (this.enabled && sequence === this.sequence && this.r.scope() === scope)
      this.checked = { scope, at: Date.now(), result, login, version };
    return { connected: result === "ok", result };
  }
  private current() {
    const c = this.checked;
    if (
      c &&
      (c.scope !== this.r.scope() ||
        !this.r.connectionCurrent() ||
        conflict() ||
        Date.now() < c.at)
    )
      this.checked = undefined;
    return c && Date.now() - c.at >= 600000 ? undefined : this.checked;
  }
  view(o: Office) {
    if (!this.enabled) return null;
    const r = this.r;
    const check = this.current();
    const programs = discover(hostPath(cleanEnv().PATH ?? ""));
    const scope = r.scope();
    const latest = (trial: boolean) => {
      const row = r.db
        .prepare(
          `SELECT json_extract(body,'$.settings.model') model,json_extract(body,'$.settings.effort') effort,
       json_extract(body,'$.state') state,json_extract(body,'$.created') created,
       json_extract(body,'$.attempts[#-1].deliveredAt') delivered
       FROM work WHERE office=? AND json_extract(body,'$.connectionScope')=? AND
       ${trial ? "json_extract(body,'$.compatibility')=1" : "json_extract(body,'$.compatibility') IS NULL AND json_extract(body,'$.attempts[#-1].path')='codex-cli' AND json_extract(body,'$.attempts[#-1].delivery')='codex-cli' AND event NOT GLOB 'pilot-*'"}
       ORDER BY ${trial ? "created" : "delivered"} DESC,rowid DESC LIMIT 1`,
        )
        .get(o, scope);
      if (!row) return null;
      return {
        model: String(row.model),
        effort: String(row.effort),
        at: Number(trial ? row.created : row.delivered),
        state: String(row.state),
      };
    };
    const available = r.team
      .get(o)
      .employees.filter(
        (p) =>
          p.active &&
          p.role === "Researcher" &&
          !r.holds.employee(o, p.id).held,
      )
      .map(({ id, name }) => ({ id, name }));
    const reason = !r.connectionCurrent()
      ? "Connection changed. Restart Agents Upstairs and check again."
      : conflict()
        ? "Remove API key overrides and restart before checking Codex."
        : !programs[0].installed
          ? "Install Codex and check again."
          : check?.result !== "ok"
            ? check
              ? ((
                  {
                    auth: "Sign in with codex login and check again.",
                    incompatible:
                      "Update Codex and check its restrictions again.",
                    timeout:
                      "Codex timed out. Check that it responds and retry.",
                  } as Record<string, string>
                )[check.result] ??
                "Codex checks failed. Check the installation and retry.")
              : "Check Codex before testing a model."
            : r.admission(o).reason ||
              (!available.length
                ? "Activate a researcher in Team to test a model."
                : "");
    return {
      observedAt: Date.now(),
      programs,
      available,
      reason,
      connection: r.connection,
      check: check
        ? {
            at: check.at,
            login: check.login,
            version: check.version,
            result: check.result,
          }
        : null,
      trial: latest(true),
      delivery: latest(false),
    };
  }
  private context(o: Office, employee: string, c = this.current()) {
    const r = this.r;
    if (
      !this.enabled ||
      c?.result !== "ok" ||
      !c.login ||
      !r.connectionCurrent() ||
      c.scope !== r.scope() ||
      conflict() ||
      !r.team.authorized(o, employee)
    )
      throw new TrialProblem("Check Codex and select an active researcher.");
    const hold = r.holds.state(o),
      person = r.holds.employee(o, employee);
    if (hold.held || person.held)
      throw new TrialProblem("The office or researcher is paused.");
    const settings = r.settings.get(o, employee);
    validate(settings);
    const { used, ...limits } = r.capacity(o);
    return {
      o,
      employee,
      settings,
      connection: r.connection,
      check: c,
      limits,
      cap: r.tokenCap,
      policy: r.settings.policy(o, employee).revision,
      office: hold.revision,
      person: person.revision,
      prompt: testPrompt,
    };
  }
  async act(
    o: Office,
    input: unknown,
    valid: () => boolean,
    confirmRun?: (text: string) => Promise<boolean>,
    signal?: AbortSignal,
  ) {
    const request = action.parse(input);
    if (!this.enabled || !valid() || this.busy.has(o))
      throw new TrialProblem("Trial unavailable. Check work receipts.");
    const r = this.r;
    if (request.kind === "prepare") {
      const context = this.context(o, request.employee);
      const denied = r.admission(o).reason;
      if (denied) throw new TrialProblem(denied);
      const ticket = randomUUID(),
        expires = Math.min(Date.now() + 120000, context.check.at + 600000);
      this.offers.set(o, {
        employee: request.employee,
        ticket,
        expires,
        binding: JSON.stringify(context),
      });
      return {
        kind: "preview" as const,
        ticket,
        expires,
        checkedAt: context.check.at,
        prompt: testPrompt,
        employee: request.employee,
        settings: context.settings,
        connection: context.connection,
        reservation: perAttempt,
      };
    }
    const offer = this.offers.get(o);
    if (!offer || offer.ticket !== request.ticket)
      throw new TrialProblem("Prepare a fresh test before continuing.");
    this.offers.delete(o);
    const check = this.current();
    const current = () => {
      try {
        return (
          valid() &&
          !!check &&
          check === this.checked &&
          !signal?.aborted &&
          offer.binding ===
            JSON.stringify(this.context(o, offer.employee, check))
        );
      } catch {
        return false;
      }
    };
    const fresh = () =>
      current() && Date.now() < offer.expires && Date.now() >= check!.at;
    if (!fresh())
      throw new TrialProblem("The test changed or expired. Prepare it again.");
    const event = "check-" + randomUUID();
    const stop = () => r.stop(o, event);
    this.busy.add(o);
    try {
      const { settings, connection } = this.context(o, offer.employee);
      if (
        confirmRun &&
        !(await confirmRun(
          [
            connection,
            settings.model,
            settings.effort + " effort",
            "One subscription run. The 24,000 token reservation is an estimate.",
            testPrompt,
          ].join("\n"),
        ))
      )
        throw new TrialProblem("Trial declined.");
      if (!fresh() || r.admission(o).reason)
        throw new TrialProblem("Access or limits changed. Prepare a new test.");
      signal?.addEventListener("abort", stop, { once: true });
      const job = await r.run(
        o,
        {
          employee: offer.employee,
          event,
          chain: ["codex"],
        },
        false,
        undefined,
        false,
        undefined,
        current,
        undefined,
        undefined,
        fresh,
      );
      return {
        kind: "receipt" as const,
        state: job.state,
        tokens: job.attempts[0]?.tokens,
      };
    } finally {
      signal?.removeEventListener("abort", stop);
      this.busy.delete(o);
    }
  }
}
