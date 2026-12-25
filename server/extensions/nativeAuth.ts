import { createHash, randomBytes } from "node:crypto";
import {
  lstatSync,
  readFileSync,
  renameSync,
  writeFileSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import { createServer, type Server } from "node:http";
import { z } from "zod";
import type { Office } from "../../src/contracts.ts";
import { boundedJson } from "../runtime/bounded.ts";
import { desktopClient } from "./googleTools.ts";

export const desktopClients: {
  github?: string;
  slack?: string;
  google?: string;
} = {
  github: "Ov23liLQqRxJwWcgpPF6",
  slack: "331995384741.12940012823383",
  google:
    "849641144487-krgd6qtm4e8htop7gsro1uspfibhglpn.apps.googleusercontent.com",
};
const nonce = () => randomBytes(32).toString("base64url");
const idSchema = z.enum(["github", "slack", "gmail", "sender", "history"]);
type Id = z.infer<typeof idSchema>;
const token = z
  .string()
  .min(8)
  .max(8192)
  .regex(/^[!-~]+$/);
const stored = z.object({
  office: z.string(),
  manager: z.string(),
  id: idSchema,
  client: z.string(),
  ref: z.string(),
  metadata: z.unknown().optional(),
  accessToken: token,
  refresh: token.optional(),
  expiresAt: z.number().int().positive(),
});
type Grant = z.infer<typeof stored>;
type Activate = (o: Office, manager: string, id: string) => Promise<void>;
type Flow = {
  replace?: { ref: string; account: string };
  office: Office;
  manager: string;
  id: Id;
  state: string;
  epoch: string;
  verifier: string;
  redirect: string;
  metadata?: unknown;
  until: number;
  busy: boolean;
  error?: string;
  device?: string;
  userCode?: string;
  interval: number;
  next: number;
  listener?: Server;
  timer?: ReturnType<typeof setTimeout>;
};
const googleScopes = {
  gmail: "https://www.googleapis.com/auth/gmail.labels",
  sender: "https://www.googleapis.com/auth/gmail.send",
  history: "https://www.googleapis.com/auth/gmail.readonly",
} as const;
const isGoogle = (id: Id): id is keyof typeof googleScopes =>
  id === "gmail" || id === "sender" || id === "history";
const endpoints = {
  github: "https://github.com/login/oauth/access_token",
  slack: "https://slack.com/api/oauth.v2.access",
  gmail: "https://oauth2.googleapis.com/token",
  sender: "https://oauth2.googleapis.com/token",
  history: "https://oauth2.googleapis.com/token",
};
const failure = "Sign-in failed or expired. Check the account and try again.";
const unavailable =
  "Could not renew access. Retry or disconnect and sign in again.";
export class NativeAuth {
  readonly native = true;
  readonly origin = "";
  private file: string;
  private records: Grant[] = [];
  private errors = new Map<string, string>();
  private pendingRows = new Map<string, Flow>();
  private renewing = new Map<string, Promise<Grant>>();
  activate?: Activate;
  constructor(
    root: string,
    private allowed: (o: Office, m: string) => boolean,
    private epoch: (o: Office, m: string) => string,
    private clients = desktopClients,
    private http: typeof fetch = fetch,
    private now = Date.now,
  ) {
    this.file = join(root, "private-native-connections.json");
    const s = lstatSync(this.file, { throwIfNoEntry: false });
    if (s) {
      if (
        !s.isFile() ||
        s.size > 4194304 ||
        s.uid !== process.getuid?.() ||
        s.mode & 0o077
      )
        throw Error(
          "Protect the local connection file before opening the office.",
        );
      this.records = z
        .array(stored)
        .parse(JSON.parse(readFileSync(this.file, "utf8")));
    }
  }
  private client(id: Id) {
    if (isGoogle(id) && this.clients === desktopClients) {
      const installed = desktopClient();
      if (!installed?.client_id) return;
      return installed.client_id;
    }
    return this.clients[isGoogle(id) ? "google" : id];
  }
  enabled(id: string) {
    const name = idSchema.safeParse(id);
    return name.success && !!this.client(name.data);
  }
  async discover() {}
  private save(rows: Grant[]) {
    const tmp = this.file + "." + nonce(),
      data = JSON.stringify(rows);
    if (Buffer.byteLength(data) > 4194304) throw Error();
    writeFileSync(tmp, data, { mode: 0o600, flag: "wx", flush: true });
    try {
      renameSync(tmp, this.file);
    } catch (e) {
      unlinkSync(tmp);
      throw e;
    }
    this.records = rows;
  }
  grants(o: Office) {
    return this.records
      .filter((x) => x.office === o)
      .map((x) => ({
        id: x.id,
        manager: x.manager,
        ref: x.ref,
        metadata: x.metadata,
        error: this.errors.get(x.ref),
      }));
  }
  private close(p: Flow) {
    clearTimeout(p.timer);
    p.listener?.close();
    p.listener = undefined;
    p.device = undefined;
    p.userCode = undefined;
    p.verifier = "";
  }
  private flow(o: Office, id: string) {
    const key = o + ":" + id,
      p = this.pendingRows.get(key);
    if (p && p.until <= this.now()) {
      this.close(p);
      this.pendingRows.delete(key);
      return;
    }
    return p;
  }
  pending(o: Office, id: string) {
    const p = this.flow(o, id);
    return p
      ? { manager: p.manager, error: p.error, userCode: p.userCode }
      : undefined;
  }
  private valid(p: Flow) {
    return (
      this.flow(p.office, p.id) === p &&
      !p.error &&
      this.allowed(p.office, p.manager) &&
      p.epoch === this.epoch(p.office, p.manager)
    );
  }
  private async post(url: string, fields: Record<string, string>) {
    if (url === endpoints.gmail) {
      const installed = desktopClient();
      if (installed && installed.client_id === fields.client_id)
        fields = { ...fields, client_secret: installed.client_secret };
    }
    const response = await this.http(url, {
      method: "POST",
      headers: { Accept: "application/json" },
      body: new URLSearchParams(fields),
      redirect: "error",
      credentials: "omit",
      signal: AbortSignal.timeout(15000),
    });
    const body = await boundedJson(response, 65536);
    if (!response.ok || body.ok === false || body.error)
      throw Error(
        ["authorization_pending", "slow_down", "invalid_grant"].includes(
          body.error,
        )
          ? body.error
          : failure,
      );
    return body;
  }
  private async slackListener(p: Flow) {
    const listener = (p.listener = createServer(async (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Referrer-Policy", "no-referrer");
      res.setHeader("Content-Type", "text/plain");
      const ok =
        req.method === "GET" &&
        req.headers.host === "localhost:4398" &&
        !req.headers.origin &&
        req.url?.startsWith("/oauth/slack?") &&
        this.activate &&
        (await this.callback(
          new URLSearchParams(req.url.split("?")[1]),
          this.activate,
          "slack",
        ).catch(() => false));
      res.statusCode = ok ? 200 : 400;
      res.end(
        ok
          ? "Connected. Return to Agents Upstairs."
          : "Sign-in failed. Return to Tools.",
      );
    }));
    await new Promise<void>((resolve, reject) => {
      listener.once("error", reject);
      listener.listen(4398, "127.0.0.1", resolve);
    });
    listener.unref();
  }
  async start(
    o: Office,
    manager: string,
    raw: string,
    port: number,
    metadata?: unknown,
    replace?: { ref: string; account: string },
  ) {
    const id = idSchema.parse(raw),
      client = this.client(id),
      prior = this.flow(o, id);
    if (
      !client ||
      (replace &&
        (id !== "sender" ||
          !this.records.some(
            (g) =>
              g.ref === replace.ref &&
              g.office === o &&
              g.manager === manager &&
              g.id === id,
          ))) ||
      !this.allowed(o, manager) ||
      (prior && !prior.error) ||
      this.records.some(
        (g) =>
          g.office === o &&
          g.id === id &&
          g.ref !== replace?.ref &&
          (isGoogle(id) || g.manager === manager),
      )
    )
      throw Error(failure);
    const key = o + ":" + id;
    const p: Flow = {
      replace,
      office: o,
      manager,
      id,
      metadata:
        id === "history"
          ? z
              .object({
                version: z.string(),
                addresses: z.array(z.string()).min(1).max(5),
              })
              .parse(metadata)
          : undefined,
      state: nonce(),
      epoch: this.epoch(o, manager),
      verifier: nonce(),
      redirect:
        id === "slack"
          ? "http://localhost:4398/oauth/slack"
          : "http://127.0.0.1:" + port + "/",
      until: this.now() + 600000,
      busy: true,
      interval: 5000,
      next: 0,
    };
    this.pendingRows.set(key, p);
    p.timer = setTimeout(() => {
      if (this.pendingRows.get(key) === p) {
        this.close(p);
        this.pendingRows.delete(key);
      }
    }, 600000);
    p.timer.unref();
    try {
      if (id === "github") {
        const data = await this.post("https://github.com/login/device/code", {
          client_id: client,
          scope: "offline_access",
        });
        if (
          !this.valid(p) ||
          data.verification_uri !== "https://github.com/login/device"
        )
          throw Error();
        p.device = token.parse(data.device_code);
        p.userCode = z
          .string()
          .regex(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/)
          .parse(data.user_code);
        p.interval =
          z
            .number()
            .int()
            .min(1)
            .max(120)
            .parse(data.interval ?? 5) * 1000;
        p.next = this.now() + p.interval;
        p.until = Math.min(
          p.until,
          this.now() + z.number().positive().parse(data.expires_in) * 1000,
        );
        p.busy = false;
        return "https://github.com/login/device";
      }
      if (id === "slack" && port !== 4398) await this.slackListener(p);
      if (!this.valid(p)) throw Error();
      const url = new URL(
        isGoogle(id)
          ? "https://accounts.google.com/o/oauth2/v2/auth"
          : "https://slack.com/oauth/v2/authorize",
      );
      url.search = new URLSearchParams({
        client_id: client,
        response_type: "code",
        redirect_uri: p.redirect,
        state: p.state,
        code_challenge_method: "S256",
        code_challenge: createHash("sha256")
          .update(p.verifier)
          .digest("base64url"),
        ...(isGoogle(id)
          ? {
              scope: "email " + googleScopes[id],
              access_type: "offline",
              prompt: "consent",
            }
          : { user_scope: "channels:read" }),
      }).toString();
      p.busy = false;
      return url.href;
    } catch {
      this.close(p);
      if (this.pendingRows.get(key) === p) this.pendingRows.delete(key);
      throw Error(failure);
    }
  }
  private parse(data: any, id: Id, previous?: Grant) {
    const value = id === "slack" && !previous ? data.authed_user : data;
    if (value.scope !== undefined || !previous) {
      const scopes = z
        .string()
        .parse(value.scope)
        .split(/[ ,]+/)
        .filter(Boolean);
      if (id === "github" && scopes.some((x) => x !== "offline_access"))
        throw Error();
      // Slack includes the identity permission from the consent page on renewal.
      if (
        id === "slack" &&
        (!scopes.includes("channels:read") ||
          scopes.some(
            (s) => s !== "channels:read" && !(previous && s === "identify"),
          ))
      )
        throw Error();
      if (isGoogle(id)) {
        const gmail = googleScopes[id];
        const email = [
          "email",
          "https://www.googleapis.com/auth/userinfo.email",
        ];
        if (
          !scopes.includes(gmail) ||
          !scopes.some((x) => email.includes(x)) ||
          scopes.some((x) => ![gmail, "openid", ...email].includes(x))
        )
          throw Error();
      }
    }
    const refresh =
      token.optional().parse(value.refresh_token) ?? previous?.refresh;
    const ttl = z.number().int().positive().optional().parse(value.expires_in);
    if ((ttl && !refresh) || (!ttl && isGoogle(id))) throw Error("renewal");
    return {
      accessToken: token.parse(value.access_token),
      refresh,
      expiresAt: ttl ? this.now() + ttl * 1000 : Number.MAX_SAFE_INTEGER,
    };
  }
  private async complete(p: Flow, data: unknown, activate: Activate) {
    if (!this.valid(p)) throw Error();
    p.error = undefined;
    const g: Grant = {
      office: p.office,
      id: p.id,
      manager: p.manager,
      metadata: p.metadata,
      client: this.client(p.id)!,
      ref: nonce(),
      ...this.parse(data, p.id),
    };
    if (p.replace) {
      const old = this.records.find((row) => row.ref === p.replace!.ref);
      if (!old || p.id !== "sender" || !g.refresh) throw Error();
      const response = await this.http(
        "https://www.googleapis.com/oauth2/v2/userinfo",
        {
          headers: { authorization: "Bearer " + g.accessToken },
          redirect: "error",
          signal: AbortSignal.timeout(12000),
        },
      );
      if (!response.ok) throw Error();
      const identity = z
        .object({ verified_email: z.literal(true), email: z.string().email() })
        .parse(await boundedJson(response, 65536));
      if (
        identity.email !== p.replace.account ||
        !this.valid(p) ||
        !this.records.includes(old) ||
        this.renewing.has(old.ref)
      )
        throw Error();
      // Preserve the existing session until its next refresh. Identity and scope are unchanged.
      this.save(
        this.records.map((row) => (row === old ? { ...g, ref: old.ref } : row)),
      );
      this.errors.delete(old.ref);
      this.pendingRows.delete(p.office + ":" + p.id);
      this.close(p);
      return;
    }
    this.save([...this.records, g]);
    try {
      await activate(p.office, p.manager, p.id);
      if (!this.valid(p) || !this.records.some((x) => x.ref === g.ref))
        throw Error();
      this.pendingRows.delete(p.office + ":" + p.id);
      this.close(p);
    } catch {
      this.save(this.records.filter((x) => x.ref !== g.ref));
      throw Error("read");
    }
  }
  async poll(o: Office, m: string, activate: Activate) {
    const p = this.flow(o, "github");
    if (!p || p.manager !== m || !p.device || p.busy || this.now() < p.next)
      return;
    p.busy = true;
    let stage =
      "GitHub did not complete the device request. Try connecting again.";
    try {
      if (!this.valid(p)) throw Error();
      const token = await this.post(endpoints.github, {
        client_id: this.clients.github!,
        device_code: p.device,
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      });
      stage =
        "GitHub returned unexpected account permissions or token details. Review the grant.";
      await this.complete(p, token, activate);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "";
      if (msg === "slow_down") p.interval += 5000;
      else if (msg !== "authorization_pending") {
        p.error =
          msg === "read"
            ? "GitHub authorized this device, but the first public account check failed. Try again."
            : msg === "renewal"
              ? "GitHub did not grant renewable access. Try connecting again."
              : stage;
        this.close(p);
      }
      p.next = this.now() + p.interval;
    } finally {
      p.busy = false;
    }
  }
  async callback(
    params: URLSearchParams,
    activate: Activate,
    expected?: "gmail" | "slack",
  ) {
    const p = [...this.pendingRows.values()].find(
      (x) =>
        x.state === params.get("state") &&
        (expected === "gmail" ? isGoogle(x.id) : x.id === expected),
    );
    if (!p || !this.valid(p) || p.busy || params.getAll("state").length !== 1)
      return false;
    p.busy = true;
    try {
      if (params.has("error") || params.getAll("code").length !== 1)
        throw Error();
      const data = await this.post(endpoints[p.id], {
        code: z.string().min(1).max(4096).parse(params.get("code")),
        client_id: this.client(p.id)!,
        code_verifier: p.verifier,
        redirect_uri: p.redirect,
        grant_type: "authorization_code",
      });
      await this.complete(p, data, activate);
      return true;
    } catch {
      p.error = failure;
      this.close(p);
      return false;
    }
  }
  async access(o: Office, m: string, id: string) {
    const row = this.records.find(
      (g) => g.office === o && g.id === id && g.manager === m,
    );
    if (!row || !this.allowed(o, m) || row.client !== this.client(row.id))
      throw Error(unavailable);
    const before = this.epoch(o, m);
    try {
      let g = row;
      if (g.expiresAt <= this.now() + 60000) {
        if (!row.refresh) throw Error();
        let job = this.renewing.get(row.ref);
        if (!job) {
          job = this.post(endpoints[row.id], {
            grant_type: "refresh_token",
            refresh_token: row.refresh,
            client_id: row.client,
          })
            .then((data) => {
              const next = { ...row, ...this.parse(data, row.id, row) };
              if (!this.records.includes(row)) throw Error();
              this.save(this.records.map((x) => (x === row ? next : x)));
              return next;
            })
            .finally(() => this.renewing.delete(row.ref));
          this.renewing.set(row.ref, job);
        }
        g = await job;
      }
      if (
        !this.allowed(o, m) ||
        this.epoch(o, m) !== before ||
        !this.records.includes(g) ||
        g.expiresAt <= this.now()
      )
        throw Error();
      this.errors.delete(row.ref);
      return { accessToken: g.accessToken, expiresAt: g.expiresAt };
    } catch {
      this.errors.set(row.ref, unavailable);
      throw Error(unavailable);
    }
  }
  async disconnect(o: Office, m: string, id: string, ref?: string) {
    const p = this.flow(o, id);
    if (p?.manager === m) {
      this.close(p);
      this.pendingRows.delete(o + ":" + id);
    }
    this.save(
      this.records.filter(
        (g) =>
          g.office !== o ||
          g.manager !== m ||
          g.id !== id ||
          (ref && g.ref !== ref),
      ),
    );
  }
}
