import type { NativeAuth } from "./nativeAuth.ts";
import type { ManagedAuth } from "./managedAuth.ts";
import { createHash, randomBytes } from "node:crypto";
import {
  openSync,
  fstatSync,
  closeSync,
  readFileSync,
  constants,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import type { Office } from "../../src/contracts.ts";
import { services } from "../../src/extensions/serviceCatalog.ts";
import { boundedJson } from "../runtime/bounded.ts";
import type { ServiceConnections } from "./serviceConnections.ts";

type Id = (typeof services)[number]["id"];
const providers = services.map((x) => x.id).filter((id) => id !== "vercel");
const input = z.strictObject({
  op: z.literal("oauth"),
  id: z.enum(providers as [Id, ...Id[]]),
  action: z.enum(["start", "status", "cancel"]),
  manager: z.string().min(1).max(128),
});
type Config = {
  github?: { id: string; secret: string };
  slack?: { id: string };
  nango?: string;
};
const secret = z
  .string()
  .min(8)
  .max(4096)
  .regex(/^[!-~]+$/);
function key() {
  if (process.env.COMPANYOS_NANGO_SECRET_KEY)
    return process.env.COMPANYOS_NANGO_SECRET_KEY;
  let fd: number | undefined;
  try {
    fd = openSync(
      join(homedir(), ".config", "agents-upstairs", "nango.key"),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    const stat = fstatSync(fd);
    if (
      stat.isFile() &&
      stat.size <= 4096 &&
      stat.uid === process.getuid?.() &&
      !(stat.mode & 0o077)
    )
      return readFileSync(fd, "utf8").trim();
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
export function localOAuthConfig(): Config {
  const {
    COMPANYOS_GITHUB_CLIENT_ID: gh,
    COMPANYOS_GITHUB_CLIENT_SECRET: ghSecret,
    COMPANYOS_SLACK_CLIENT_ID: slack,
  } = process.env;
  const nango = secret.safeParse(key());
  return {
    github:
      gh && /^[a-zA-Z0-9_-]+$/.test(gh) && ghSecret
        ? { id: gh, secret: ghSecret }
        : undefined,
    slack: slack && /^\d+\.\d+$/.test(slack) ? { id: slack } : undefined,
    nango: nango.success ? nango.data : undefined,
  };
}
const nonce = () => randomBytes(32).toString("base64url");
const slug = (id: Id) =>
  id === "cloudflare"
    ? "cloudflare-oauth"
    : id === "sentry"
      ? "sentry-oauth"
      : id;
type Pending = {
  office: Office;
  manager: string;
  id: Id;
  expires: number;
  state: string;
  verifier: string;
  redirect: string;
  busy: boolean;
  error?: string;
  mode: "direct" | "nango";
  epoch: string;
};
export type OAuthView = {
  native?: boolean;
  userCode?: string;
  origin?: string;
  id: Id;
  configured: boolean;
  mode: "direct" | "nango" | "managed";
  manager?: string;
  pending?: boolean;
  expires?: number;
  error?: string;
};
const failure =
  "Sign-in did not finish. Check permissions and app setup, then try again.";
export class ServiceOAuth {
  managed?: ManagedAuth | NativeAuth;
  private rows = new Map<string, Pending>();
  constructor(
    private connections: ServiceConnections,
    private allowed: (o: Office, m: string) => boolean,
    private config: Config,
    private http: typeof fetch = fetch,
    private now = Date.now,
    private epoch: (o: Office, m: string) => string = () => "",
    private reload?: () => Config,
  ) {}
  private mode(id: Id) {
    return (id === "github" || id === "slack") && this.config[id]
      ? "direct"
      : "nango";
  }
  private current(o: Office, id: Id) {
    const row = this.rows.get(o + ":" + id);
    if (row && row.expires <= this.now()) {
      this.rows.delete(o + ":" + id);
      return;
    }
    return row;
  }
  view(o: Office): OAuthView[] {
    if (!this.config.nango && this.reload) this.config = this.reload();
    return providers.map((id) => {
      const managed = this.managed?.pending(o, id);
      if (this.managed && (this.managed.enabled(id) || managed))
        return {
          id,
          mode: "managed" as const,
          configured: true,
          native: this.managed.native,
          userCode: this.managed.native
            ? this.managed.pending(o, id)?.userCode
            : undefined,
          origin: this.managed.origin,
          manager: managed?.manager,
          pending: !!managed && !managed.error,
          error: managed?.error,
        };
      const p = this.current(o, id),
        mode = this.mode(id);
      return {
        id,
        mode,
        configured: mode === "direct" || !!this.config.nango,
        ...(p
          ? {
              manager: p.manager,
              pending: !p.error,
              expires: p.expires,
              error: p.error,
            }
          : {}),
      };
    });
  }
  private ensure(p: Pending) {
    if (
      this.current(p.office, p.id) !== p ||
      p.error ||
      !this.allowed(p.office, p.manager) ||
      this.epoch(p.office, p.manager) !== p.epoch
    )
      throw Error();
  }
  private async json(url: string, init: RequestInit) {
    const res = await this.http(url, {
      ...init,
      redirect: "error",
      credentials: "omit",
      signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) {
      void res.body?.cancel().catch(() => {});
      throw Error();
    }
    return boundedJson(res, 512 * 1024);
  }
  private cloud(path: string, data?: object) {
    if (!this.config.nango) throw Error();
    return this.json("https://api.nango.dev" + path, {
      method: data ? "POST" : "GET",
      headers: {
        Authorization: "Bearer " + this.config.nango,
        "Content-Type": "application/json",
      },
      body: data ? JSON.stringify(data) : undefined,
    });
  }
  private async hosted(p: Pending) {
    const provider = slug(p.id);
    const list = z
      .object({
        data: z.array(
          z.object({
            unique_key: z.string(),
            provider: z.string(),
            auth_mode: z.string().optional(),
          }),
        ),
      })
      .parse(await this.cloud("/integrations"));
    if (
      !list.data.some(
        (x) =>
          x.unique_key === provider &&
          x.provider === provider &&
          (!x.auth_mode || x.auth_mode === "OAUTH2"),
      )
    )
      throw Error();
    this.ensure(p);
    const session = await this.cloud("/connect/sessions", {
      allowed_integrations: [provider],
      tags: { office_grant: p.state },
    });
    const link = new URL(session.data.connect_link);
    if (
      link.origin !== "https://connect.nango.dev" ||
      link.username ||
      link.password ||
      link.pathname !== "/" ||
      !link.search
    )
      throw Error();
    this.ensure(p);
    return link.href;
  }
  private async poll(p: Pending) {
    const provider = slug(p.id);
    const result = await this.cloud(
      "/connections?" +
        new URLSearchParams({ "tags[office_grant]": p.state, limit: "2" }),
    );
    this.ensure(p);
    const ref = z.object({
      provider: z.literal(provider),
      provider_config_key: z.literal(provider),
      connection_id: z.string().regex(/^[a-zA-Z0-9_-]{1,200}$/),
      tags: z.object({ office_grant: z.literal(p.state) }),
      errors: z.array(z.unknown()).max(0).nullish(),
    });
    const rows = z.array(ref).max(1).parse(result.connections);
    if (!rows.length) return;
    const item = rows[0];
    const record = ref
      .extend({
        credentials: z.object({
          type: z.literal("OAUTH2"),
          access_token: secret,
          expires_at: z.string().datetime({ offset: true }).nullish(),
        }),
      })
      .parse(
        await this.cloud(
          "/connections/" +
            item.connection_id +
            "?provider_config_key=" +
            provider,
        ),
      );
    if (record.connection_id !== item.connection_id) throw Error();
    const c = record.credentials;
    await this.finish(
      p,
      c.access_token,
      c.expires_at ? Date.parse(c.expires_at) : undefined,
    );
  }
  private async finish(p: Pending, token: string, expires?: number) {
    this.ensure(p);
    await this.connections.act(
      p.office,
      { op: "service", id: p.id, manager: p.manager, action: "connect", token },
      () => this.ensure(p),
      { mode: p.mode, expires },
    );
    this.rows.delete(p.office + ":" + p.id);
  }
  async act(o: Office, port: number, raw: unknown) {
    const a = input.parse(raw),
      id = a.id,
      k = o + ":" + id,
      prior = this.current(o, id);
    if (this.managed?.native && id === "github" && a.action === "status")
      await this.managed.poll(o, a.manager, (office, m, name) =>
        this.connections.restore(office, m, name),
      );
    const remote = this.managed?.pending(o, id);
    if (this.managed && a.action !== "start" && remote) {
      if (remote.manager !== a.manager) throw Error();
      if (a.action === "cancel") {
        await this.managed.disconnect(o, a.manager, id);
        return { pending: false };
      }
      return { pending: !remote.error, error: remote.error };
    }
    if (a.action !== "start") {
      if (!prior)
        return {
          pending: false,
          error: this.connections
            .view(o)
            .some((x) => x.manager === a.manager && x.id === id)
            ? undefined
            : "Authorization expired or canceled.",
        };
      if (prior.manager !== a.manager) throw Error();
      if (a.action === "cancel") {
        this.rows.delete(k);
        return { pending: false };
      }
      if (!prior.busy && !prior.error && prior.mode === "nango") {
        prior.busy = true;
        try {
          this.ensure(prior);
          await this.poll(prior);
        } catch {
          prior.error = failure;
        } finally {
          prior.busy = false;
        }
      }
      return {
        pending: this.current(o, id) === prior && !prior.error,
        error: prior.error,
      };
    }
    if (
      (prior && !prior.error) ||
      !this.allowed(o, a.manager) ||
      this.connections
        .view(o)
        .some((x) => x.id === id && x.manager === a.manager)
    )
      throw Error();
    if (this.managed?.enabled(id))
      return {
        pending: true,
        mode: "managed" as const,
        authorizationUrl: await this.managed.start(o, a.manager, id, port),
      };
    const mode = this.mode(id);
    if (mode === "nango" && !this.config.nango) throw Error();
    const p: Pending = {
      office: o,
      id,
      manager: a.manager,
      mode,
      epoch: this.epoch(o, a.manager),
      state: nonce(),
      verifier: nonce(),
      redirect:
        "http://" +
        (id === "slack" ? "localhost" : "127.0.0.1") +
        ":" +
        port +
        "/oauth/" +
        id,
      expires: this.now() + 600000,
      busy: false,
    };
    this.rows.set(k, p);
    if (mode === "nango") {
      p.busy = true;
      try {
        return { pending: true, mode, authorizationUrl: await this.hosted(p) };
      } catch {
        p.error = failure;
        throw Error();
      } finally {
        p.busy = false;
      }
    }
    const gh = id === "github";
    const url = new URL(
      gh
        ? "https://github.com/login/oauth/authorize"
        : "https://slack.com/oauth/v2/authorize",
    );
    url.search = new URLSearchParams({
      client_id: gh ? this.config.github!.id : this.config.slack!.id,
      redirect_uri: p.redirect,
      state: p.state,
      scope: "",
      code_challenge_method: "S256",
      code_challenge: createHash("sha256")
        .update(p.verifier)
        .digest("base64url"),
    }).toString();
    if (!gh) url.searchParams.set("user_scope", "channels:read");
    return { pending: true, mode, authorizationUrl: url.href };
  }
  async callback(id: "github" | "slack", params: URLSearchParams) {
    const p = [...this.rows.values()].find(
      (x) =>
        x.mode === "direct" && x.id === id && x.state === params.get("state"),
    );
    if (!p || p.error || p.busy || params.getAll("state").length !== 1)
      return false;
    p.busy = true;
    try {
      this.ensure(p);
      const code = params.get("code");
      if (
        !code ||
        params.getAll("code").length !== 1 ||
        params.has("error") ||
        code.length > 1024
      )
        throw Error();
      const gh = id === "github";
      const body = new URLSearchParams({
        code,
        client_id: gh ? this.config.github!.id : this.config.slack!.id,
        redirect_uri: p.redirect,
        code_verifier: p.verifier,
        grant_type: "authorization_code",
      });
      if (gh) body.set("client_secret", this.config.github!.secret);
      const data = await this.json(
        gh
          ? "https://github.com/login/oauth/access_token"
          : "https://slack.com/api/oauth.v2.access",
        { method: "POST", headers: { Accept: "application/json" }, body },
      );
      if (data.error || (!gh && data.ok !== true)) throw Error();
      const token = z
        .object({
          access_token: secret,
          scope: z.literal(gh ? "" : "channels:read"),
          expires_in: z.number().int().positive().optional(),
        })
        .parse(gh ? data : data.authed_user);
      await this.finish(
        p,
        token.access_token,
        token.expires_in ? this.now() + token.expires_in * 1000 : undefined,
      );
      return true;
    } catch {
      p.error = failure;
      return false;
    }
  }
}
