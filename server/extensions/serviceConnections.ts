import type { NativeAuth } from "./nativeAuth.ts";
import type { ManagedAuth } from "./managedAuth.ts";
import { z } from "zod";
import { services } from "../../src/extensions/serviceCatalog.ts";
import type { Office } from "../../src/contracts.ts";
import { boundedJson } from "../runtime/bounded.ts";

type Id = (typeof services)[number]["id"];
type Source = {
  url: string;
  headers?: Record<string, string>;
  body?: string;
  summarize: (result: any, now: number) => string;
};
function rows(input: unknown, max = 100) {
  return z.array(z.record(z.string(), z.unknown())).max(max).parse(input);
}
function count(input: unknown, label: string, max = 100) {
  return rows(input, max).length + " " + label + " in this sample";
}
const sources: Record<Id, Source> = {
  slack: {
    url: "https://slack.com/api/conversations.list?types=public_channel&exclude_archived=true&limit=100",
    summarize: (r) => {
      if (r.ok !== true) throw Error();
      return count(r.channels, "visible public channels");
    },
  },
  discord: {
    url: "https://discord.com/api/v10/users/@me/guilds?limit=100",
    summarize: (r) => count(r, "visible servers"),
  },
  github: {
    url: "https://api.github.com/issues?filter=assigned&state=open&per_page=20",
    headers: {
      "User-Agent": "Agents-Upstairs-Desktop",
      Accept: "application/vnd.github+json",
    },
    summarize: (r) => {
      const all = rows(r, 20),
        prs = all.filter((x) => x.pull_request).length;
      return (
        all.length -
        prs +
        " issues and " +
        prs +
        " pull requests assigned in this sample"
      );
    },
  },
  gitlab: {
    url: "https://gitlab.com/api/v4/issues?scope=assigned_to_me&state=opened&per_page=20",
    summarize: (r) => count(r, "assigned open issues", 20),
  },
  linear: {
    url: "https://api.linear.app/graphql",
    body: JSON.stringify({
      query:
        "query { viewer { assignedIssues(first: 50) { nodes { state { type } } } } }",
    }),
    summarize: (r) => {
      if (r.errors) throw Error();
      const issues = z
        .array(z.object({ state: z.object({ type: z.string() }) }))
        .max(50)
        .parse(r.data.viewer.assignedIssues.nodes);
      return (
        issues.filter((i) => !["completed", "canceled"].includes(i.state.type))
          .length + " active assigned issues in this sample"
      );
    },
  },
  notion: {
    url: "https://api.notion.com/v1/search",
    headers: { "Notion-Version": "2022-06-28" },
    body: JSON.stringify({
      filter: { property: "object", value: "page" },
      page_size: 50,
    }),
    summarize: (r) => count(r.results, "shared pages", 50),
  },
  asana: {
    url: "https://app.asana.com/api/1.0/workspaces?limit=50&opt_fields=gid",
    summarize: (r) => count(r.data, "accessible workspaces", 50),
  },
  todoist: {
    url: "https://api.todoist.com/api/v1/tasks?limit=50",
    summarize: (r, now) => {
      const tasks = z
        .array(z.object({ due: z.object({ date: z.string() }).nullish() }))
        .max(50)
        .parse(r.results);
      const today = new Date(now).toISOString().slice(0, 10);
      return (
        tasks.length +
        " active tasks including " +
        tasks.filter((t) => t.due && t.due.date.slice(0, 10) < today).length +
        " overdue by date in this sample"
      );
    },
  },
  hubspot: {
    url: "https://api.hubapi.com/crm/v3/objects/contacts?limit=20&archived=false&properties=hs_object_id",
    summarize: (r) => count(r.results, "non-archived contacts", 20),
  },
  stripe: {
    url: "https://api.stripe.com/v1/invoices?status=open&limit=10",
    summarize: (r) => count(r.data, "open invoices", 10),
  },
  vercel: {
    url: "https://api.vercel.com/v6/deployments?limit=20",
    summarize: (r) => {
      const items = z
        .array(z.object({ state: z.string() }))
        .max(20)
        .parse(r.deployments);
      return (
        items.filter((x) => x.state === "ERROR").length +
        " failed and " +
        items.filter((x) => x.state === "BUILDING").length +
        " building across " +
        items.length +
        " deployments"
      );
    },
  },
  airtable: {
    url: "https://api.airtable.com/v0/meta/bases",
    summarize: (r) => count(r.bases, "visible bases", 1000),
  },
  dropbox: {
    url: "https://api.dropboxapi.com/2/users/get_space_usage",
    body: "null",
    summarize: (r) =>
      Math.ceil(z.number().int().nonnegative().parse(r.used) / 1048576) +
      " MiB used",
  },
  cloudflare: {
    url: "https://api.cloudflare.com/client/v4/zones?per_page=50",
    summarize: (r) => {
      if (r.success !== true) throw Error();
      const items = z
        .array(z.object({ status: z.string() }))
        .max(50)
        .parse(r.result);
      return (
        items.filter((x) => x.status === "active").length +
        " active and " +
        items.filter((x) => x.status === "pending").length +
        " pending zones in this sample"
      );
    },
  },
  sentry: {
    url: "https://sentry.io/api/0/organizations/?per_page=50",
    summarize: (r) => count(r, "visible organizations", 50),
  },
};
const base = z.strictObject({
  op: z.literal("service"),
  manager: z.string().min(1).max(128),
  id: z.enum(services.map((s) => s.id) as [Id, ...Id[]]),
});
const action = z.discriminatedUnion("action", [
  base.extend({
    action: z.literal("connect"),
    token: z
      .string()
      .min(8)
      .max(4096)
      .regex(/^[!-~]+$/),
  }),
  base.extend({ action: z.literal("refresh") }),
  base.extend({ action: z.literal("disconnect") }),
]);
export type ServiceView = {
  mode?: "direct" | "nango" | "managed";
  id: Id;
  manager: string;
  checked: number;
  summary: string;
  expires: number;
  error?: string;
};
type Session = {
  office: Office;
  token: string;
  view: ServiceView;
  busy: boolean;
  timer?: ReturnType<typeof setTimeout>;
};
export class ServiceConnections {
  managed?: ManagedAuth | NativeAuth;
  private checks = new Map<string, Promise<void>>();
  private errors = new Map<string, string>();
  private sessions = new Map<string, Session>();
  constructor(
    private allowed: (o: Office, m: string) => boolean,
    private http: typeof fetch = fetch,
    private now = Date.now,
  ) {}
  private remove(key: string, s: Session) {
    if (this.sessions.get(key) !== s) return;
    clearTimeout(s.timer);
    s.token = "";
    this.sessions.delete(key);
  }
  view(o: Office) {
    const result: ServiceView[] = [];
    for (const [key, s] of this.sessions) {
      if (s.office !== o) continue;
      if (s.view.expires <= this.now()) {
        this.remove(key, s);
        continue;
      }
      if (!s.view.checked && !s.view.error) continue;
      if (
        s.view.mode === "managed" &&
        !this.managed
          ?.grants(o)
          .some((g) => g.id === s.view.id && g.manager === s.view.manager)
      ) {
        this.remove(key, s);
        continue;
      }
      const v = { ...s.view };
      if (!this.allowed(o, v.manager)) {
        v.error = "Manager access paused";
        v.summary = "";
      }
      if (this.now() - v.checked >= 900000) v.summary = "";
      result.push(v);
    }
    for (const g of this.managed?.grants(o) ?? []) {
      const service = services.find((x) => x.id === g.id);
      if (
        !service ||
        result.some((v) => v.manager === g.manager && v.id === g.id)
      )
        continue;
      result.push({
        manager: g.manager,
        id: service.id,
        mode: "managed",
        checked: 0,
        expires: 0,
        summary: "",
        error: !this.allowed(o, g.manager)
          ? "Manager access paused"
          : (g.error ?? this.errors.get(g.ref)),
      });
    }
    return result;
  }
  evidence(o: Office, manager: string) {
    return this.view(o)
      .filter((v) => v.manager === manager && v.summary && !v.error)
      .map(({ id, checked, summary }) => ({ id, checked, summary }));
  }
  async restore(o: Office, manager: string, id: string) {
    const g = this.managed
      ?.grants(o)
      .find((x) => x.id === id && x.manager === manager);
    if (!g || !this.allowed(o, manager)) throw Error();
    const current = this.checks.get(g.ref);
    if (current) return current;
    const check = () => {
      if (
        !this.allowed(o, manager) ||
        !this.managed?.grants(o).some((x) => x.ref === g.ref)
      )
        throw Error();
    };
    const key = JSON.stringify([o, manager, id]);
    const job = (async () => {
      const old = this.sessions.get(key);
      if (old) {
        if (old.view.mode !== "managed") throw Error();
        this.remove(key, old);
      }
      const { accessToken, expiresAt } = await this.managed!.access(
        o,
        manager,
        id,
      );
      check();
      await this.act(
        o,
        { op: "service", action: "connect", id, manager, token: accessToken },
        check,
        { mode: "managed", expires: expiresAt },
      );
      this.errors.delete(g.ref);
    })();
    this.checks.set(g.ref, job);
    try {
      await job;
    } catch {
      this.errors.set(
        g.ref,
        "Could not check this account. Retry or reconnect.",
      );
      throw Error("Could not refresh access");
    } finally {
      this.checks.delete(g.ref);
    }
  }
  async act(
    o: Office,
    input: unknown,
    check: () => void,
    oauth?: { mode: "direct" | "nango" | "managed"; expires?: number },
  ) {
    const a = action.parse(input),
      key = JSON.stringify([o, a.manager, a.id]);
    let s = this.sessions.get(key);
    if (s && s.view.expires <= this.now()) {
      this.remove(key, s);
      s = undefined;
    }
    check();
    const managed = this.managed
      ?.grants(o)
      .find((x) => x.id === a.id && x.manager === a.manager);
    if (managed && a.action === "refresh")
      return this.restore(o, a.manager, a.id);
    if (managed && a.action === "connect" && oauth?.mode !== "managed")
      throw Error();
    if (a.action === "disconnect") {
      if (s) this.remove(key, s);
      if (managed) {
        this.errors.delete(managed.ref);
        await this.managed!.disconnect(o, a.manager, a.id);
      }
      return;
    }
    if (!this.allowed(o, a.manager) || s?.busy) throw Error();
    if (a.action === "connect") {
      if (
        s ||
        (!oauth &&
          (a.id === "github" ||
            a.id === "slack" ||
            (a.id === "stripe" && !/^rk_(test|live)_/.test(a.token)))) ||
        (oauth?.expires !== undefined &&
          (!Number.isFinite(oauth.expires) || oauth.expires <= this.now()))
      )
        throw Error();
      const entry: Session = {
        office: o,
        token: a.token,
        busy: false,
        view: {
          mode: oauth?.mode,
          manager: a.manager,
          id: a.id,
          checked: 0,
          summary: "",
          expires: Math.min(this.now() + 3600000, oauth?.expires ?? Infinity),
        },
      };
      s = entry;
      this.sessions.set(key, entry);
      entry.timer = setTimeout(
        () => this.remove(key, entry),
        entry.view.expires - this.now(),
      );
      entry.timer.unref();
    }
    if (!s) throw Error();
    s.busy = true;
    s.view.summary = "";
    try {
      const src = sources[a.id];
      const headers: Record<string, string> = {
        ...src.headers,
        Authorization:
          (a.id === "linear" && !s.view.mode ? "" : "Bearer ") + s.token,
      };
      if (src.body) headers["Content-Type"] = "application/json";
      const res = await this.http(src.url, {
        method: src.body ? "POST" : "GET",
        headers,
        body: src.body,
        redirect: "error",
        credentials: "omit",
        signal: AbortSignal.timeout(12000),
      });
      let summary: string;
      if (!res.ok) {
        void res.body?.cancel().catch(() => {});
        if (a.id !== "github" || ![403, 404].includes(res.status))
          throw Error();
        check();
        if (this.sessions.get(key) !== s || !this.allowed(o, a.manager))
          throw Error();
        const profile = await this.http("https://api.github.com/user", {
          headers,
          redirect: "error",
          credentials: "omit",
          signal: AbortSignal.timeout(12000),
        });
        if (!profile.ok) {
          void profile.body?.cancel().catch(() => {});
          throw Error();
        }
        const account = z
          .object({ public_repos: z.number().int().nonnegative() })
          .parse(await boundedJson(profile, 65536));
        summary =
          account.public_repos +
          " public repositories. Assigned issues unavailable with current access.";
      } else
        summary = src.summarize(await boundedJson(res, 1048576), this.now());
      check();
      if (
        this.sessions.get(key) !== s ||
        this.now() >= s.view.expires ||
        !this.allowed(o, a.manager)
      )
        throw Error();
      s.view.summary =
        (a.id === "stripe" && !s.view.mode
          ? s.token.startsWith("rk_test_")
            ? "Test · "
            : "Live · "
          : "") + summary;
      s.view.checked = this.now();
      delete s.view.error;
    } catch {
      if (a.action === "connect") this.remove(key, s);
      else s.view.error = "Refresh failed. Check provider access.";
      throw Error("Service check failed");
    } finally {
      s.busy = false;
    }
  }
}
