import type { NativeAuth } from "./nativeAuth.ts";
import { createHash, randomBytes } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { z } from "zod";
import { boundedJson } from "../runtime/bounded.ts";
import type { ManagedAuth } from "./managedAuth.ts";
import type { Office } from "../../src/contracts.ts";

const services = [
  "gmail",
  "sender",
  "calendar",
  "history",
  "drive",
  "analytics",
  "searchConsole",
] as const;
type Service = (typeof services)[number];
const scopes = {
  sender: "https://www.googleapis.com/auth/gmail.send",
  drive: "https://www.googleapis.com/auth/drive.metadata.readonly",
  analytics: "https://www.googleapis.com/auth/analytics.readonly",
  searchConsole: "https://www.googleapis.com/auth/webmasters.readonly",
  history: "https://www.googleapis.com/auth/gmail.readonly",
  gmail: "https://www.googleapis.com/auth/gmail.labels",
  calendar: "https://www.googleapis.com/auth/calendar.freebusy",
};
const action = z.strictObject({
  op: z.literal("google"),
  service: z.enum(services),
  manager: z.string().min(1),
  action: z.enum(["start", "refresh", "disconnect", "reauthorize"]),
});
const clientSchema = z.object({
  client_id: z.string().regex(/^[a-zA-Z0-9_-]+\.apps\.googleusercontent\.com$/),
  client_secret: z.string().min(1).max(512),
});
export function desktopClient() {
  try {
    const path = process.env.COMPANYOS_GOOGLE_DESKTOP_CLIENT;
    if (!path || !isAbsolute(path)) return;
    const stat = lstatSync(path);
    if (
      !stat.isFile() ||
      stat.size > 16384 ||
      stat.mode & 0o077 ||
      stat.uid !== process.getuid?.()
    )
      return;
    return clientSchema.parse(JSON.parse(readFileSync(path, "utf8")).installed);
  } catch {
    return;
  }
}
export type GoogleView = {
  native?: boolean;
  service: Service;
  persistent?: boolean;
  managed?: boolean;
  managedOrigin?: string;
  configured: boolean;
  setupPathConfigured?: boolean;
  candidates?: { manager: string; addresses: string[] };
  pending: boolean;
  error?: string;
  account?: string;
  manager?: string;
  expires?: number;
  checked?: number;
  summary?: string;
};
type Session = {
  office: Office;
  service: Service;
  manager: string;
  expires: number;
  state?: string;
  grant?: string;
  managed?: boolean;
  verifier?: string;
  targets?: { version: string; addresses: string[] };
  reading?: boolean;
  redirect?: string;
  access?: string;
  account?: string;
  checked?: number;
  summary?: string;
  error?: string;
};
const nonce = () => randomBytes(32).toString("base64url");
const sanitizeSenderName = (value?: string) =>
  value
    ?.replace(/[\x00-\x1f\x7f<>"\\]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 100) || undefined;
export class GoogleTools {
  private sessions = new Map<string, Session>();
  public managed?: ManagedAuth | NativeAuth;
  private restoring = new Map<string, Promise<void>>();
  constructor(
    private allowed: (o: Office, m: string) => boolean,
    private client?: z.infer<typeof clientSchema>,
    private http: typeof fetch = fetch,
    private now = Date.now,
    private targets?: (office: Office, manager: string) => Session["targets"],
    private loadClient?: () => z.infer<typeof clientSchema> | undefined,
    private companyName?: (office: Office) => string | undefined,
  ) {}
  private current(o: Office, service: Service) {
    const id = o + ":" + service;
    const s = this.sessions.get(id);
    if (
      s &&
      (s.expires <= this.now() ||
        (s.managed && !this.managed?.grants(o).some((g) => g.ref === s.grant)))
    ) {
      this.sessions.delete(id);
      return;
    }
    return s;
  }
  view(o: Office): GoogleView[] {
    if (!this.client && this.loadClient) this.client = this.loadClient();
    return services.map((service) => {
      const s = this.current(o, service);
      const base = {
        service,
        native: this.managed?.native,
        persistent: this.managed?.grants(o).some((g) => g.id === service),
        managed:
          !!this.managed?.enabled(service) ||
          !!this.managed?.grants(o).some((g) => g.id === service),
        managedOrigin: this.managed?.enabled(service)
          ? this.managed.origin
          : undefined,
        configured: !!this.client || !!this.managed?.enabled(service),
        setupPathConfigured: !!process.env.COMPANYOS_GOOGLE_DESKTOP_CLIENT,
        pending:
          (!!s && !s.account && !s.error) ||
          (!!this.managed?.pending(o, service) &&
            !this.managed.pending(o, service)?.error),
      };
      if (!s) {
        const grant = this.managed?.grants(o).find((g) => g.id === service);
        const pending = this.managed?.pending(o, service);
        return {
          ...base,
          manager: grant?.manager ?? pending?.manager,
          error: grant?.error ?? pending?.error,
          pending: !!pending && !pending.error,
        };
      }
      const { account, manager, expires, checked, summary, error } = s;
      if (
        service === "history" &&
        (!this.allowed(o, s.manager) || !this.sameTargets(s))
      )
        return {
          ...base,
          account,
          manager,
          expires,
          error:
            "Research access or records changed. Disconnect and reconnect to check again.",
        };
      return {
        ...base,
        account,
        manager,
        expires,
        checked,
        summary,
        error: error ?? this.managed?.pending(o, service)?.error,
      };
    });
  }
  evidence(o: Office, m: string) {
    if (!this.allowed(o, m)) return [];
    return this.view(o).flatMap((x) =>
      x.manager === m &&
      x.checked &&
      x.summary &&
      !x.error &&
      this.now() - x.checked < 900000
        ? [{ service: x.service, checked: x.checked, summary: x.summary }]
        : [],
    );
  }
  private sameTargets(s: Session) {
    return (
      !!s.targets &&
      JSON.stringify(s.targets) ===
        JSON.stringify(this.targets?.(s.office, s.manager))
    );
  }
  private check(s: Session) {
    if (s.service === "history" && !this.sameTargets(s))
      throw Error("Research changed");
    if (
      this.current(s.office, s.service) !== s ||
      !this.allowed(s.office, s.manager)
    )
      throw Error("Connection changed");
  }
  private tests = new Map<
    Office,
    { project: string; session: Session; until: number }
  >();
  canTestSender(o: Office, manager: string, project: string) {
    const test = this.tests.get(o);
    return (
      !!test &&
      test.project === project &&
      test.session.manager === manager &&
      test.until > this.now() &&
      this.allowed(o, manager) &&
      this.current(o, "sender") === test.session
    );
  }
  async testSender(
    o: Office,
    manager: string,
    project: string,
    valid: () => boolean,
  ) {
    if (!this.canTestSender(o, manager, project) || !valid()) return;
    const test = this.tests.get(o)!;
    this.tests.delete(o);
    const s = test.session;
    const address = s.account!;
    const tag = randomBytes(12).toString("hex");
    const parent = "<" + tag + "@" + address.split("@")[1] + ">";
    const send = async (threadId?: string) => {
      this.check(s);
      if (!valid() || test.until <= this.now()) throw Error();
      const raw = Buffer.from(
        [
          "From: " + address,
          "To: " + address,
          "Subject: Agents Upstairs delivery check " + tag.slice(0, 8),
          "Message-ID: " + (threadId ? "<follow-" + parent.slice(1) : parent),
          ...(threadId
            ? ["References: " + parent, "In-Reply-To: " + parent]
            : []),
          "MIME-Version: 1.0",
          "Content-Type: text/plain; charset=UTF-8",
          "",
          threadId
            ? "This is the follow-up to your Agents Upstairs delivery test. No action needed."
            : "Your manager is testing Gmail delivery to this same mailbox. No action needed.",
          "",
        ].join("\r\n"),
      ).toString("base64url");
      return this.deliver(s, raw, threadId);
    };
    let first;
    try {
      first = await send();
      const second = await send(first.threadId);
      if (first.id !== second.id && first.threadId === second.threadId)
        return (
          "Gmail accepted two distinct self-test messages in one thread. Reference " +
          tag.slice(0, 8)
        );
    } catch {
      /* Ambiguous delivery must never trigger an automatic retry. */
    }
    return (
      (first
        ? "Gmail accepted the initial self-test. Follow-up unverified. "
        : "Gmail self-test delivery unknown. ") +
      "Check Sent before retrying. Reference " +
      tag.slice(0, 8)
    );
  }
  async pilotSender(
    o: Office,
    manager: string,
    expected: string,
    senderName?: string,
  ) {
    let s = this.current(o, "sender");
    if (!s || s.expires - this.now() < 120000) {
      await this.restore(o, manager, "sender");
      s = this.current(o, "sender");
    }
    if (
      !s?.grant ||
      !s.access ||
      s.manager !== manager ||
      s.account !== expected ||
      !/^[-a-zA-Z0-9._+]+@[a-zA-Z0-9.-]+$/.test(expected)
    )
      throw Error("Pilot sender unavailable");
    this.check(s);
    const resolvedName =
      sanitizeSenderName(senderName) ??
      sanitizeSenderName(this.companyName?.(o)) ??
      "Agents Upstairs";
    const fromHeaderName = /[,;:()\\]/.test(resolvedName)
      ? `"${resolvedName}"`
      : resolvedName;
    const session = s;
    return async (email: string, token: string, price: number) => {
      this.check(session);
      if (
        !/^[a-z0-9][a-z0-9._+%-]{0,62}@[a-z0-9.-]+\.[a-z]{2,24}$/i.test(email) ||
        !/^[a-f0-9]{64}$/.test(token) ||
        !Number.isFinite(price) ||
        price <= 0
      )
        throw Error("Invalid invitation");
      const raw = Buffer.from(
        [
          "From: " + fromHeaderName + " <" + expected + ">",
          "To: " + email,
          "Subject: Your requested Pantry Week pilot invitation",
          "MIME-Version: 1.0",
          "Content-Type: text/plain; charset=UTF-8",
          "",
          "You requested one invitation from " +
            resolvedName +
            " to the Pantry Week pilot.",
          "Would you pay US$" +
            price +
            " per month for a weekly meal plan that uses food before it expires and combines duplicate grocery items?",
          "Confirm or decline using your personal response link. Please respond only once and do not forward this link.",
          "https://pantry-week-pilot.vercel.app/#confirm=" + token,
          "",
          "There is no charge, subscription or marketing list. You can withdraw using the same link. If you did not request this, ignore it. We will not send reminders.",
        ].join("\r\n"),
      ).toString("base64url");
      await this.deliver(session, raw);
    };
  }
  async sendOutreachDraft(
    o: Office,
    manager: string,
    args: {
      to: string;
      subject: string;
      body: string;
      senderName?: string;
      fromAlias?: string;
    },
  ): Promise<{ id: string; threadId: string; from: string }> {
    let s = this.current(o, "sender");
    if (
      (!s || s.expires - this.now() < 120000) &&
      this.managed
        ?.grants(o)
        .some((g) => g.id === "sender" && g.manager === manager)
    ) {
      await this.restore(o, manager, "sender");
      s = this.current(o, "sender");
    }
    if (
      !s?.access ||
      !s.account ||
      s.manager !== manager ||
      !/^[-a-zA-Z0-9._+]+@[a-zA-Z0-9.-]+$/.test(s.account)
    )
      throw Error("Gmail sender is not connected or needs reconnection.");
    this.check(s);
    const rawTo = typeof args.to === "string" ? args.to : "";
    if (/[\r\n<>,;]/.test(rawTo))
      throw Error("Invalid recipient email address.");
    const to = rawTo.trim();
    if (!/^[a-z0-9][a-z0-9._+%-]{0,62}@[a-z0-9.-]+\.[a-z]{2,24}$/i.test(to))
      throw Error("Invalid recipient email address.");
    const rawSubject = typeof args.subject === "string" ? args.subject : "";
    if (/[\x00-\x1f\x7f]/.test(rawSubject))
      throw Error("Invalid email subject.");
    const subject = rawSubject.trim();
    if (subject.length < 1 || subject.length > 180)
      throw Error("Email subject must be between 1 and 180 characters.");
    const rawBody = typeof args.body === "string" ? args.body : "";
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(rawBody))
      throw Error("Invalid characters in email body.");
    const body = rawBody.trim();
    if (body.length < 1 || body.length > 4000)
      throw Error("Email body must be between 1 and 4000 characters.");
    const resolvedName =
      sanitizeSenderName(args.senderName) ??
      sanitizeSenderName(this.companyName?.(o)) ??
      "Agents Upstairs";
    const fromHeaderName = /[,;:()\\]/.test(resolvedName)
      ? `"${resolvedName}"`
      : resolvedName;
    const normalizedBody = body
      .replace(/\r\n/g, "\n")
      .replace(/\r/g, "\n")
      .replace(/\n/g, "\r\n");
    const rawAlias =
      typeof args.fromAlias === "string" ? args.fromAlias.trim() : "";
    let fromAddress = s.account;
    if (rawAlias) {
      if (
        /[\r\n<>,;\s]/.test(rawAlias) ||
        !/^[a-z0-9][a-z0-9._+%-]{0,62}@[a-z0-9.-]+\.[a-z]{2,24}$/i.test(
          rawAlias,
        )
      )
        throw Error("Invalid sender alias email address.");
      fromAddress = rawAlias;
    }
    const raw = Buffer.from(
      [
        "From: " + fromHeaderName + " <" + fromAddress + ">",
        "To: " + to,
        "Subject: " + subject,
        "MIME-Version: 1.0",
        "Content-Type: text/plain; charset=UTF-8",
        "",
        normalizedBody,
      ].join("\r\n"),
    ).toString("base64url");
    const sent = await this.deliver(s, raw);
    return { id: sent.id, threadId: sent.threadId, from: fromAddress };
  }
  private async deliver(s: Session, raw: string, threadId?: string) {
    this.check(s);
    const id = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
    return z.object({ id, threadId: id }).parse(
      await this.json(
        "https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
        {
          method: "POST",
          headers: {
            authorization: "Bearer " + s.access,
            "content-type": "application/json",
          },
          body: JSON.stringify({ raw, threadId }),
        },
      ),
    );
  }
  async act(o: Office, port: number, input: unknown) {
    const test = z
      .strictObject({
        op: z.literal("google"),
        service: z.literal("sender"),
        action: z.literal("authorizeSelfTest"),
        manager: z.string(),
        project: z.string().uuid(),
        account: z.string().email(),
      })
      .safeParse(input);
    if (test.success) {
      const { manager, project, account } = test.data;
      const session = this.current(o, "sender");
      if (
        !session?.access ||
        !session.grant ||
        session.manager !== manager ||
        session.account !== account ||
        !/^[-a-zA-Z0-9._+]+@[a-zA-Z0-9.-]+$/.test(account)
      )
        throw Error();
      this.check(session);
      this.tests.set(o, { project, session, until: this.now() + 600000 });
      return;
    }
    const a = action.parse(input),
      key = o + ":" + a.service;
    const prior = this.current(o, a.service);
    if (a.action === "disconnect") {
      const grant = this.managed
        ?.grants(o)
        .find((g) => g.id === a.service && g.manager === a.manager);
      const pending = this.managed?.pending(o, a.service);
      if (
        prior?.manager !== a.manager &&
        !grant &&
        pending?.manager !== a.manager
      )
        throw Error();
      this.sessions.delete(key);
      if (grant || pending)
        await this.managed?.disconnect(o, a.manager, a.service);
      return;
    }
    if (!this.client && this.loadClient) this.client = this.loadClient();
    if (!this.allowed(o, a.manager)) throw Error();
    if (
      a.action === "refresh" &&
      this.managed
        ?.grants(o)
        .some((g) => g.id === a.service && g.manager === a.manager)
    ) {
      await this.restore(o, a.manager, a.service);
      return;
    }
    if (a.action === "reauthorize") {
      if (
        a.service !== "sender" ||
        !this.managed?.native ||
        !prior?.account ||
        !prior.grant ||
        prior.manager !== a.manager
      )
        throw Error();
      this.check(prior);
      return this.managed.start(o, a.manager, a.service, port, undefined, {
        ref: prior.grant,
        account: prior.account,
      });
    }
    if (a.action === "start" && this.managed?.enabled(a.service)) {
      if (
        prior ||
        this.managed.grants(o).some((g) => g.id === a.service) ||
        (this.managed.pending(o, a.service) &&
          !this.managed.pending(o, a.service)?.error)
      )
        throw Error();
      const targets =
        a.service === "history" ? this.targets?.(o, a.manager) : undefined;
      if (a.service === "history" && !targets) throw Error();
      return this.managed.start(o, a.manager, a.service, port, targets);
    }
    if (!this.client) throw Error();
    if (a.action === "refresh") {
      if (!prior?.access || prior.manager !== a.manager) throw Error();
      if (prior.reading) throw Error();
      prior.reading = true;
      try {
        await this.read(prior);
      } finally {
        delete prior.reading;
      }
      return;
    }
    if (prior && !prior.error) throw Error();
    const targets =
      a.service === "history" ? this.targets?.(o, a.manager) : undefined;
    if (a.service === "history" && !targets) throw Error();
    const verifier = nonce(),
      state = nonce(),
      redirect = "http://127.0.0.1:" + port + "/";
    const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    url.search = new URLSearchParams({
      client_id: this.client.client_id,
      redirect_uri: redirect,
      response_type: "code",
      scope: "email " + scopes[a.service],
      state,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
      access_type: "online",
      prompt: "select_account consent",
    }).toString();
    this.sessions.set(key, {
      targets,
      office: o,
      manager: a.manager,
      service: a.service,
      state,
      redirect,
      verifier,
      expires: this.now() + 300000,
    });
    return url.href;
  }
  async restore(o: Office, manager: string, id: string): Promise<void> {
    const key = `${o}:${manager}:${id}`;
    const ongoing = this.restoring.get(key);
    if (ongoing) return ongoing;
    const task = this.restoreGrant(o, manager, id);
    this.restoring.set(key, task);
    try {
      await task;
    } finally {
      if (this.restoring.get(key) === task) this.restoring.delete(key);
    }
  }
  private async restoreGrant(
    o: Office,
    manager: string,
    id: string,
  ): Promise<void> {
    const service = z.enum(services).parse(id);
    const grant = this.managed
      ?.grants(o)
      .find((g) => g.id === service && g.manager === manager);
    if (!grant || !this.allowed(o, manager)) throw Error("Connection changed");
    const targets =
      service === "history"
        ? z
            .object({ version: z.string(), addresses: z.array(z.string()) })
            .parse(grant.metadata)
        : undefined;
    const token = await this.managed!.access(o, manager, service);
    if (
      !this.managed
        ?.grants(o)
        .some(
          (g) =>
            g.id === service && g.manager === manager && g.ref === grant.ref,
        ) ||
      !this.allowed(o, manager)
    )
      throw Error("Connection changed");
    const s: Session = {
      office: o,
      manager,
      service,
      targets,
      managed: true,
      expires: Math.min(token.expiresAt, this.now() + 3600000),
      access: token.accessToken,
      grant: grant.ref,
    };
    this.sessions.set(o + ":" + service, s);
    try {
      this.check(s);
      const identity = z
        .object({ email: z.string().email(), verified_email: z.literal(true) })
        .parse(
          await this.json("https://www.googleapis.com/oauth2/v2/userinfo", {
            headers: { authorization: "Bearer " + token.accessToken },
          }),
        );
      this.check(s);
      await this.read(s);
      this.check(s);
      s.account = identity.email;
    } catch (error) {
      if (this.sessions.get(o + ":" + service) === s)
        this.sessions.delete(o + ":" + service);
      throw error;
    }
  }
  private async json(url: string, init: RequestInit) {
    const response = await this.http(url, {
      ...init,
      redirect: "error",
      signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) throw Error();
    return boundedJson(response, 65536);
  }
  async callback(params: URLSearchParams) {
    const state = params.get("state");
    const s =
      state && [...this.sessions.values()].find((row) => row.state === state);
    if (!s || !s.verifier || !s.redirect || !this.client) return false;
    const verifier = s.verifier;
    delete s.state;
    delete s.verifier;
    try {
      this.check(s);
      const code = params.get("code");
      if (!code || params.has("error")) throw Error();
      const token = z
        .object({
          access_token: z.string().min(1),
          expires_in: z.number().int().positive(),
          scope: z.string(),
        })
        .parse(
          await this.json("https://oauth2.googleapis.com/token", {
            method: "POST",
            body: new URLSearchParams({
              ...this.client,
              code,
              code_verifier: verifier,
              redirect_uri: s.redirect,
              grant_type: "authorization_code",
            }),
          }),
        );
      this.check(s);
      if (!token.scope.split(" ").includes(scopes[s.service])) throw Error();
      const identity = z
        .object({ email: z.string().email(), verified_email: z.literal(true) })
        .parse(
          await this.json("https://www.googleapis.com/oauth2/v2/userinfo", {
            headers: { authorization: "Bearer " + token.access_token },
          }),
        );
      this.check(s);
      s.access = token.access_token;
      s.expires = this.now() + Math.min(3600, token.expires_in) * 1000;
      await this.read(s);
      this.check(s);
      s.account = identity.email;
      s.grant = nonce();
      return true;
    } catch {
      delete s.access;
      s.error =
        "Connection failed or was declined. Review permissions and try again.";
      return false;
    }
  }
  crmMailbox(o: Office, manager: string, to: string) {
    const send = this.current(o, "sender"),
      history = this.current(o, "history");
    if (
      !send?.grant ||
      !history?.grant ||
      !send.account ||
      !send.access ||
      !history.access ||
      send.manager !== manager ||
      history.manager !== manager ||
      send.account !== history.account ||
      !history.targets?.addresses.includes(to) ||
      !this.sameTargets(history) ||
      !this.allowed(o, manager) ||
      !/^[-a-zA-Z0-9._+]+@[a-zA-Z0-9.-]+$/.test(send.account)
    )
      return;
    const root = "https://gmail.googleapis.com/gmail/v1/users/me/";
    const check = () => {
      this.check(send);
      this.check(history);
    };
    const read = async (path: string) => {
      check();
      const result = await this.json(root + path, {
        headers: { authorization: "Bearer " + history.access },
      });
      check();
      return result;
    };
    const id = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
    const ref = z.object({ id, threadId: id });
    return {
      sender: send.account,
      grant: createHash("sha256")
        .update(send.grant + history.grant)
        .digest("hex"),
      async search(messageId?: string) {
        const q = messageId
          ? "in:sent rfc822msgid:" + messageId
          : "{from:" + to + " to:" + to + " cc:" + to + " bcc:" + to + "}";
        const params = new URLSearchParams({
          q,
          includeSpamTrash: "true",
          maxResults: "10",
          fields: "messages(id,threadId),nextPageToken,resultSizeEstimate",
        });
        const result = z
          .object({
            messages: z.array(ref).optional(),
            resultSizeEstimate: z.number().int().nonnegative(),
            nextPageToken: z.never().optional(),
          })
          .parse(await read("messages?" + params));
        if (!result.messages?.length && result.resultSizeEstimate !== 0)
          throw Error();
        return result.messages ?? [];
      },
      async thread(threadId: string) {
        const params = new URLSearchParams({
          format: "metadata",
          fields: "messages(id,labelIds,payload(headers))",
        });
        for (const header of [
          "Message-ID",
          "From",
          "Subject",
          "Auto-Submitted",
          "X-Failed-Recipients",
          "Content-Type",
        ]) {
          params.append("metadataHeaders", header);
        }
        return z
          .object({
            messages: z
              .array(
                z.object({
                  id,
                  labelIds: z.array(z.string()),
                  payload: z.object({
                    headers: z.array(
                      z.object({ name: z.string(), value: z.string() }),
                    ),
                  }),
                }),
              )
              .min(1),
          })
          .parse(await read("threads/" + id.parse(threadId) + "?" + params))
          .messages;
      },
      deliver: async (raw: string, threadId?: string) => {
        check();
        return this.deliver(send, raw, threadId);
      },
    };
  }
  private async read(s: Session) {
    this.check(s);
    const headers = {
      authorization: "Bearer " + s.access,
      "content-type": "application/json",
    };
    const start = this.now(),
      end = start + 86400000;
    let summary: string;
    delete s.summary;
    delete s.checked;
    if (s.service === "sender") {
      summary =
        "Google identity verified for approved messages and enabled partnership rules";
    } else if (s.service === "drive") {
      const files = z
        .object({ files: z.array(z.object({ mimeType: z.string() })).max(100) })
        .parse(
          await this.json(
            "https://www.googleapis.com/drive/v3/files?q=trashed%3Dfalse&orderBy=modifiedTime%20desc&pageSize=100&fields=files(mimeType)",
            { headers },
          ),
        ).files;
      const count = (type: string) =>
        files.filter(
          (f) => f.mimeType === "application/vnd.google-apps." + type,
        ).length;
      summary =
        files.length +
        " recent Drive items including " +
        count("document") +
        " Docs, " +
        count("spreadsheet") +
        " Sheets and " +
        count("presentation") +
        " Slides";
    } else if (s.service === "analytics") {
      const result = z
        .object({
          accountSummaries: z
            .array(
              z.object({
                propertySummaries: z
                  .array(z.object({ property: z.string() }))
                  .optional(),
              }),
            )
            .max(10)
            .optional(),
          nextPageToken: z.string().optional(),
        })
        .parse(
          await this.json(
            "https://analyticsadmin.googleapis.com/v1beta/accountSummaries?pageSize=10&fields=accountSummaries(propertySummaries(property)),nextPageToken",
            { headers },
          ),
        );
      const accounts = result.accountSummaries ?? [];
      summary =
        accounts.reduce(
          (sum, a) => sum + (a.propertySummaries?.length ?? 0),
          0,
        ) +
        " Analytics properties in " +
        accounts.length +
        " accounts on the first page";
    } else if (s.service === "searchConsole") {
      const result = z
        .object({
          siteEntry: z
            .array(z.object({ permissionLevel: z.string() }))
            .optional(),
        })
        .parse(
          await this.json(
            "https://www.googleapis.com/webmasters/v3/sites?fields=siteEntry(permissionLevel)",
            { headers },
          ),
        );
      const sites = result.siteEntry ?? [];
      summary =
        sites.filter((s) =>
          ["siteOwner", "siteFullUser", "siteRestrictedUser"].includes(
            s.permissionLevel,
          ),
        ).length +
        " Search Console properties with access out of " +
        sites.length +
        " listed";
    } else if (s.service === "history") {
      const results: string[] = [];
      for (const address of s.targets!.addresses) {
        this.check(s);
        const params = new URLSearchParams({
          q: `{from:${address} to:${address} cc:${address} bcc:${address}}`,
          maxResults: "1",
          includeSpamTrash: "true",
          fields: "messages(id),resultSizeEstimate",
        });
        const result = z
          .object({
            messages: z
              .array(z.object({ id: z.string().min(1) }))
              .max(1)
              .optional(),
            resultSizeEstimate: z.number().int().nonnegative(),
          })
          .parse(
            await this.json(
              "https://gmail.googleapis.com/gmail/v1/users/me/messages?" +
                params,
              { headers },
            ),
          );
        if (!result.messages?.length && result.resultSizeEstimate !== 0)
          throw Error();
        results.push(
          address.split("@")[1] +
            (result.messages?.length
              ? " possible prior contact, hold"
              : " no match for this role inbox"),
        );
      }
      summary =
        results.join(" · ") +
        ". No proof of eligibility or permission to send.";
    } else if (s.service === "gmail") {
      const data = z
        .object({
          id: z.literal("INBOX"),
          messagesTotal: z.number().int().nonnegative(),
          messagesUnread: z.number().int().nonnegative(),
        })
        .parse(
          await this.json(
            "https://gmail.googleapis.com/gmail/v1/users/me/labels/INBOX?fields=id,messagesTotal,messagesUnread",
            { headers },
          ),
        );
      if (data.messagesUnread > data.messagesTotal) throw Error();
      summary =
        data.messagesUnread +
        " unread of " +
        data.messagesTotal +
        " inbox messages";
    } else {
      const data = await this.json(
        "https://www.googleapis.com/calendar/v3/freeBusy",
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            timeMin: new Date(start).toISOString(),
            timeMax: new Date(end).toISOString(),
            items: [{ id: "primary" }],
          }),
        },
      );
      const calendar = z
        .object({
          errors: z.array(z.unknown()).max(0).optional(),
          busy: z.array(z.object({ start: z.string(), end: z.string() })),
        })
        .parse(data?.calendars?.primary);
      let last = start,
        total = 0;
      for (const [a, b] of calendar.busy
        .map((x) => [Date.parse(x.start), Date.parse(x.end)])
        .sort((x, y) => x[0] - y[0])) {
        if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) throw Error();
        total += Math.max(0, Math.min(end, b) - Math.max(a, last));
        last = Math.max(last, b);
      }
      summary =
        Math.round(total / 60000) + " busy minutes in the next 24 hours";
    }
    this.check(s);
    s.summary = summary;
    s.checked = start;
  }
}
