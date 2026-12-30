import type { ServiceOAuth, OAuthView } from "./serviceOAuth.ts";
import { CrmOutbox, type OutboxView } from "./crmOutbox.ts";
import {
  CRM_CSV_BYTES,
  CRM_CSV_PREVIEW_MS,
  CRM_CSV_ROWS,
  CRM_DEFAULT_NEXT,
  CRM_DOMAIN,
  CRM_STAGES,
  crmCsvDomain,
  crmLeadTextLimit,
  normalizeCrmCsvRow,
} from "./crmCsv.ts";
import type { ServiceConnections, ServiceView } from "./serviceConnections.ts";
import {
  inspectProspect,
  type ProspectObservation,
} from "./prospectResearch.ts";
import { PageReader } from "../research/publicPage.ts";
import { historyTargets } from "./historyTargets.ts";
import type { GoogleTools, GoogleView } from "./googleTools.ts";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Office } from "../../src/contracts.ts";
import type { Runner } from "../runtime/runner.ts";
import { screenNote } from "../workspace/vault.ts";

const NON_DOMAIN_EXTENSIONS = new Set([
  "js",
  "jsx",
  "ts",
  "tsx",
  "mjs",
  "cjs",
  "html",
  "htm",
  "css",
  "scss",
  "sass",
  "less",
  "json",
  "yaml",
  "yml",
  "toml",
  "ini",
  "env",
  "txt",
  "csv",
  "xml",
  "sql",
  "svg",
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "ico",
  "woff",
  "woff2",
  "ttf",
  "eot",
  "pdf",
  "doc",
  "docx",
  "xls",
  "xlsx",
  "ppt",
  "pptx",
  "zip",
  "tar",
  "gz",
  "tgz",
  "rar",
  "log",
  "lock",
  "map",
  "wasm",
  "node",
  "exe",
  "dll",
  "so",
  "dylib",
  "class",
  "jar",
  "pyc",
  "bak",
  "tmp",
  "swp",
  "vue",
  "svelte",
  "php",
  "rb",
  "go",
  "swift",
  "kt",
  "java",
  "cpp",
  "hpp",
  "body",
  "length",
  "prototype",
  "target",
  "value",
]);

const domain = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .regex(CRM_DOMAIN)
  .refine((d) => !NON_DOMAIN_EXTENSIONS.has(d.slice(d.lastIndexOf(".") + 1)))
  .transform((s) => s.replace(/^www\./, ""));
function screened(value: string) {
  try {
    screenNote(value);
    return true;
  } catch {
    return false;
  }
}
const phraseText = z
  .string()
  .trim()
  .min(1)
  .regex(/^[^\p{C}<>]+$/u);
const phrase = phraseText.max(220).refine(screened);
const leadText = phraseText
  .refine((value) => value.length <= crmLeadTextLimit(value))
  .refine(screened);
const lead = z.object({
  domain,
  company: leadText.optional(),
  stage: z.enum(CRM_STAGES),
  serviceFit: leadText.optional(),
  source: leadText.optional(),
  owner: phrase.optional(),
  next: leadText,
  proposalProjectId: z
    .string()
    .trim()
    .regex(/^[a-z0-9-]{8,64}$/i)
    .optional(),
});
export type CrmLeadStage = z.infer<typeof lead>["stage"];
const domainToken =
  /(?<![a-z0-9_.\\-])(?<!(?<!:\/)\/)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+(?![a-z0-9_@-]|\.[a-z0-9-])/gi;
function extractDomains(text: string): string[] {
  const prose = text.replace(/```[\s\S]*?```/g, " ");
  const out: string[] = [];
  for (const match of prose.matchAll(domainToken)) {
    const parsed = domain.safeParse(match[0]);
    if (parsed.success) out.push(parsed.data);
  }
  return out;
}
const need = z.strictObject({
  tool: phrase.pipe(z.string().max(60)),
  reason: phrase,
});
const senderAliasValue = z
  .string()
  .trim()
  .max(120)
  .refine(
    (v) =>
      v === "" ||
      (!/[\r\n<>,;\s]/.test(v) &&
        /^[a-z0-9][a-z0-9._+%-]{0,62}@[a-z0-9.-]+\.[a-z]{2,24}$/i.test(v)),
    "Enter a valid email address or leave blank.",
  );
const version = z.string().max(40);
const csvText = z.string().max(221).optional();
const csvBatch = z.strictObject({
  op: z.literal("previewCsv"),
  version,
  id: z.uuid().optional(),
  total: z.int().min(1).max(CRM_CSV_ROWS),
  rows: z
    .array(
      z.strictObject({
        domain: z.string().max(2048),
        company: csvText,
        stage: z.string().max(220).optional(),
        serviceFit: csvText,
        next: csvText,
        source: csvText,
      }).nullable(),
    )
    .min(1)
    .max(CRM_CSV_ROWS),
});
export type CrmCsvBatch = z.infer<typeof csvBatch>;
export type CrmCsvPreview = {
  id: string;
  version: string;
  add: number;
  duplicates: number;
  invalid: number;
  suppressed: number;
  overflow: number;
};
type PendingCsv = {
  summary: CrmCsvPreview;
  expires: number;
  revision: number;
  total: number;
  received: number;
  bytes: number;
  seen: Set<string>;
  leads: z.infer<typeof lead>[];
  timer: NodeJS.Timeout;
};
const owner = z.discriminatedUnion("op", [
  csvBatch,
  z.strictObject({ op: z.literal("cancelCsv"), version, id: z.uuid() }),
  z.strictObject({
    op: z.literal("importCsv"),
    version,
    id: z.uuid(),
    confirm: z.literal(true),
  }),
  z.strictObject({ op: z.literal("allow"), version, manager: z.string() }),
  z.strictObject({ op: z.literal("revoke"), version }),
  z.strictObject({
    op: z.literal("research"),
    version,
    enabled: z.boolean(),
    pages: z.array(z.string().max(320)).max(20),
  }),
  z.strictObject({ op: z.literal("staging"), version, enabled: z.boolean() }),
  z.strictObject({
    op: z.literal("senderAlias"),
    version,
    alias: senderAliasValue,
  }),
  z.strictObject({ op: z.literal("save"), version, ...lead.shape }),
  z.strictObject({ op: z.literal("dismiss"), version, tool: need.shape.tool }),
]);
type ToolsViewAction = Exclude<z.input<typeof owner>, CrmCsvBatch>;
export type CrmBoardAction = Extract<
  ToolsViewAction,
  { op: "save" | "importCsv" | "cancelCsv" }
>;
const plan = z.object({
  outreach: z.array(z.unknown()).max(6).optional(),
  createCrm: z.boolean().optional(),
  domains: z.array(domain).max(10).optional(),
  leads: z.array(lead).max(12).optional(),
  requests: z.array(need).max(5).optional(),
});
type State = {
  version: string;
  manager: string | null;
  staging: boolean;
  senderAlias?: string;
  approvedPages?: string[];
  observations?: ProspectObservation[];
  createdBy: string | null;
  leads: z.infer<typeof lead>[];
  requests: z.infer<typeof need>[];
};
export type CompanyToolsView = Omit<State, "approvedPages" | "observations"> & {
  research?: {
    enabled: boolean;
    pages: string[];
    results: ProspectObservation[];
  };
  outbox?: OutboxView[];
  partnership?: ReturnType<CrmOutbox["policy"]>;
  oauth?: OAuthView[];
  services?: ServiceView[];
  google?: GoogleView[];
  managers: { id: string; name: string }[];
  business: string | null;
  mode: "local" | "none";
};
export class CompanyTools {
  outbox: CrmOutbox;
  oauth?: ServiceOAuth;
  services?: ServiceConnections;
  google?: GoogleTools;
  private reader: PageReader;
  constructor(
    private r: Runner,
    private inspect = inspectProspect,
    config?: string,
  ) {
    this.outbox = new CrmOutbox(
      r.db,
      (o) => this.view(o, false),
      (o, m, to) => this.google?.crmMailbox(o, m, to),
    );
    this.reader = new PageReader(
      r.lab.examples,
      (o) => r.holds.state(o),
      config,
    );
    r.db.exec(
      "CREATE TABLE IF NOT EXISTS company_tools(office TEXT PRIMARY KEY,body TEXT NOT NULL)",
    );
  }
  private state(o: Office): State {
    const row = this.r.db
      .prepare("SELECT body FROM company_tools WHERE office=?")
      .get(o);
    return row
      ? JSON.parse(String(row.body))
      : {
          version: "new",
          manager: null,
          staging: false,
          createdBy: null,
          leads: [],
          requests: [],
        };
  }
  private managers(o: Office) {
    return this.r.team
      .get(o)
      .employees.filter((e) => e.active && e.role === "Manager")
      .map(({ id, name }) => ({ id, name }));
  }
  private pages(o: Office) {
    const choices = this.reader.choices(o);
    return choices.sample ? [] : choices.urls;
  }
  view(o: Office, includeGoogle = true): CompanyToolsView {
    const { approvedPages, observations, ...s } = this.state(o);
    const pages = this.pages(o);
    const view: CompanyToolsView = {
      ...s,
      research: {
        pages,
        enabled:
          !!s.manager &&
          !!pages.length &&
          JSON.stringify(approvedPages) === JSON.stringify(pages),
        results: observations ?? [],
      },
      managers: this.managers(o),
      oauth: includeGoogle ? this.oauth?.view(o) : undefined,
      services: includeGoogle ? this.services?.view(o) : undefined,
      google: includeGoogle ? this.google?.view(o) : undefined,
      mode: s.createdBy ? "local" : "none",
      business: this.r.lab.templates()[o]?.name ?? null,
    };
    if (includeGoogle) view.partnership = this.outbox.policy(o);
    if (includeGoogle && this.google) view.outbox = this.outbox.view(o, view);
    const history = view.google?.find((g) => g.service === "history");
    if (history && s.manager) {
      const targets = historyTargets(view, s.manager);
      if (targets)
        history.candidates = {
          manager: s.manager,
          addresses: targets.addresses,
        };
    }
    return view;
  }
  private store(o: Office, s: State) {
    const prior = s.version;
    s.version = randomUUID();
    const result = this.r.db
      .prepare(
        `INSERT INTO company_tools VALUES(?,?) ON CONFLICT(office) DO UPDATE SET body=excluded.body WHERE json_extract(company_tools.body,'$.version')=?`,
      )
      .run(o, JSON.stringify(s), prior);
    if (!result.changes) throw Error("Tools changed. Refresh status.");
  }

  // Only screened leads survive a request. One preview per office, never in SQLite.
  private pendingCsv = new Map<Office, PendingCsv>();
  private discardCsv(o: Office) {
    clearTimeout(this.pendingCsv.get(o)?.timer);
    this.pendingCsv.delete(o);
  }
  private suppressedDomains(o: Office) {
    const rows = this.r.db
      .prepare("SELECT domain FROM crm_suppression WHERE office=?")
      .all(o);
    return new Set(rows.map((row) => crmCsvDomain(String(row.domain))));
  }
  private previewCsv(
    o: Office,
    s: State,
    a: CrmCsvBatch,
    revision: number,
    prior?: PendingCsv,
  ) {
    const received = (prior?.received ?? 0) + a.rows.length;
    let bytes = prior?.bytes ?? 0;
    for (const row of a.rows) {
      if (row) bytes += Buffer.byteLength(Object.values(row).join(""));
    }
    if (
      received > a.total ||
      (prior && prior.total !== a.total) ||
      bytes > CRM_CSV_BYTES
    )
      throw Error("CSV exceeds the preview limits.");

    const suppressed = this.suppressedDomains(o);
    if (prior?.leads.some((item) => suppressed.has(item.domain)))
      throw Error("Preview changed. Choose the CSV again.");
    if (!prior) this.discardCsv(o);
    const ttl = CRM_CSV_PREVIEW_MS;
    const pending: PendingCsv = prior ?? {
      summary: {
        id: "",
        version: s.version,
        add: 0,
        duplicates: 0,
        invalid: 0,
        suppressed: 0,
        overflow: 0,
      },
      revision,
      total: a.total,
      received: 0,
      bytes: 0,
      seen: new Set(s.leads.map((item) => crmCsvDomain(item.domain))),
      leads: [],
      expires: Date.now() + ttl,
      timer: setTimeout(() => this.pendingCsv.delete(o), ttl).unref(),
    };
    const { summary, seen, leads } = pending;
    for (const raw of a.rows) {
      const row = raw && normalizeCrmCsvRow(raw);
      const result = row && lead.safeParse({
        stage: "Research",
        next: CRM_DEFAULT_NEXT,
        ...row,
      });
      if (!result?.success || !screened(result.data.domain)) {
        summary.invalid++;
        continue;
      }
      const item = result.data;
      if (suppressed.has(item.domain)) summary.suppressed++;
      else if (seen.has(item.domain)) summary.duplicates++;
      else {
        seen.add(item.domain);
        if (s.leads.length + leads.length >= 500) summary.overflow++;
        else leads.push(item);
      }
    }
    // Rotate on each page so stale continuations or cancellations cannot
    // change the file behind a confirmation in this or another tab.
    summary.id = randomUUID();
    summary.add = leads.length;
    pending.received = received;
    pending.bytes = bytes;
    this.pendingCsv.set(o, pending);
    return { ...summary };
  }
  private importCsv(o: Office, pending: PendingCsv) {
    if (pending.received !== pending.total || !pending.leads.length)
      throw Error("No complete CSV preview.");
    this.discardCsv(o);
    // Suppressions and pauses can change without a new tools version.
    this.r.db.exec("BEGIN IMMEDIATE");
    try {
      const current = this.state(o);
      const blocked = this.suppressedDomains(o);
      for (const item of current.leads) blocked.add(crmCsvDomain(item.domain));
      if (
        current.version !== pending.summary.version ||
        Date.now() >= pending.expires ||
        this.r.holds.state(o).revision !== pending.revision ||
        current.leads.length + pending.leads.length > 500 ||
        pending.leads.some((item) => blocked.has(item.domain))
      )
        throw Error("Preview changed. Choose the CSV again.");
      current.leads.push(...pending.leads);
      this.store(o, current);
      this.r.db.exec("COMMIT");
    } catch (error) {
      this.r.db.exec("ROLLBACK");
      throw error;
    }
    return this.view(o);
  }
  act(o: Office, input: CrmCsvBatch): CrmCsvPreview;
  act(o: Office, input: ToolsViewAction): CompanyToolsView;
  act(o: Office, input: unknown): CompanyToolsView | CrmCsvPreview;
  act(o: Office, input: unknown): CompanyToolsView | CrmCsvPreview {
    const a = owner.parse(input),
      s = this.state(o);
    if (s.version !== a.version) throw Error("Tools changed. Refresh status.");
    if (a.op === "revoke") {
      this.outbox.revokePolicy(o);
      delete s.approvedPages;
      s.manager = null;
      s.staging = false;
    } else if (a.op === "research" && !a.enabled) {
      this.outbox.revokePolicy(o);
      delete s.approvedPages;
    } else if (a.op === "dismiss")
      s.requests = s.requests.filter((n) => n.tool !== a.tool);
    else {
      const hold = this.r.holds.state(o);
      if (hold.held) throw Error("Company paused.");
      if (
        a.op === "previewCsv" ||
        a.op === "importCsv" ||
        a.op === "cancelCsv"
      ) {
        if (!s.createdBy) throw Error("No CRM yet.");
        if (a.op === "previewCsv" && !a.id)
          return this.previewCsv(o, s, a, hold.revision);
        const pending = this.pendingCsv.get(o);
        if (
          !pending ||
          pending.summary.id !== a.id ||
          pending.summary.version !== s.version ||
          pending.revision !== hold.revision ||
          Date.now() >= pending.expires
        )
          throw Error("Preview changed. Choose the CSV again.");
        if (a.op === "previewCsv")
          return this.previewCsv(o, s, a, hold.revision, pending);
        if (a.op === "importCsv") return this.importCsv(o, pending);
        this.discardCsv(o);
        return this.view(o, false);
      }
      if (a.op === "allow") {
        if (
          !this.managers(o).some((m) => m.id === a.manager) ||
          this.r.holds.employee(o, a.manager).held
        )
          throw Error("Choose an active manager.");
        if (s.manager !== a.manager) {
          s.staging = false;
          this.outbox.revokePolicy(o);
          delete s.approvedPages;
        }
        s.manager = a.manager;
      } else if (a.op === "research") {
        const pages = this.pages(o);
        if (
          !s.manager ||
          !s.createdBy ||
          !pages.length ||
          JSON.stringify(a.pages) !== JSON.stringify(pages) ||
          !this.available(o, s.manager)
        )
          throw Error("Check the approved pages and manager.");
        s.approvedPages = pages;
      } else if (a.op === "staging") {
        if (!s.manager) throw Error("Choose a manager first.");
        s.staging = a.enabled;
      } else if (a.op === "senderAlias") {
        if (a.alias) s.senderAlias = a.alias;
        else delete s.senderAlias;
      } else {
        if (!s.createdBy) throw Error("No CRM yet.");
        const item = Object.fromEntries(
            Object.entries(lead.parse(a)).filter(([, v]) => v !== undefined),
          ) as z.infer<typeof lead>,
          i = s.leads.findIndex((l) => l.domain === item.domain);
        if (i >= 0) s.leads[i] = { ...s.leads[i], ...item };
        else if (s.leads.length < 500) s.leads.push(item);
        else throw Error("Local CRM is full.");
      }
    }
    this.store(o, s);
    return this.view(o);
  }
  senderAlias(o: Office): string | undefined {
    const raw = this.state(o).senderAlias;
    return typeof raw === "string" && raw.trim() ? raw.trim() : undefined;
  }
  grantLocalCrm(o: Office, manager: string, enableStaging = true): boolean {
    if (
      this.r.holds.state(o).held ||
      this.r.holds.employee(o, manager).held ||
      !this.managers(o).some((m) => m.id === manager)
    )
      return false;
    const s = this.state(o);
    if (s.manager && s.manager !== manager) return false;
    if (s.manager === manager && (!enableStaging || s.staging)) return false;
    s.manager = manager;
    s.staging = s.staging || enableStaging;
    this.store(o, s);
    return true;
  }
  promoteLeadStage(
    o: Office,
    rawDomain: string,
    targetStage: CrmLeadStage,
    nextStep: string,
    allowedFrom: readonly CrmLeadStage[],
    proposalProjectId?: string,
  ): boolean {
    const cleaned = rawDomain
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, "")
      .replace(/[/?#].*$/, "")
      .replace(/:\d+$/, "")
      .replace(/^www\./, "")
      .replace(/\.+$/, "");
    const parsedDomain = domain.safeParse(cleaned);
    if (!parsedDomain.success) return false;
    const s = this.state(o);
    if (!s.createdBy) return false;
    const idx = s.leads.findIndex(
      (l) => l.domain.toLowerCase() === parsedDomain.data,
    );
    if (idx < 0) return false;
    const current = s.leads[idx];
    const cleanProjectId =
      proposalProjectId && /^[a-z0-9-]{8,64}$/i.test(proposalProjectId.trim())
        ? proposalProjectId.trim()
        : undefined;
    const stageEligible =
      current.stage !== targetStage && allowedFrom.includes(current.stage);
    const linkOnly =
      Boolean(cleanProjectId) &&
      current.stage === targetStage &&
      current.proposalProjectId !== cleanProjectId;
    if (!stageEligible && !linkOnly) {
      return false;
    }
    const parsedNext = phrase.safeParse(nextStep);
    s.leads[idx] = {
      ...current,
      ...(stageEligible
        ? {
            stage: targetStage,
            next: parsedNext.success ? parsedNext.data : current.next,
          }
        : {}),
      ...(cleanProjectId ? { proposalProjectId: cleanProjectId } : {}),
    };
    this.store(o, s);
    return true;
  }
  private activeRules = new Set<Office>();
  async partnerships(o: Office, paused: () => boolean) {
    const rule = this.outbox.policy(o);
    if (!rule || this.activeRules.has(o)) return;
    const m = rule.manager;
    const revision = () =>
      JSON.stringify([
        this.r.holds.state(o).revision,
        this.r.holds.employee(o, m).revision,
      ]);
    const before = revision();
    const check = () => {
      if (
        paused() ||
        this.outbox.policy(o)?.id !== rule.id ||
        before !== revision() ||
        this.r.holds.state(o).held ||
        this.r.holds.employee(o, m).held ||
        this.state(o).manager !== m ||
        !this.managers(o).some((x) => x.id === m) ||
        !this.view(o, false).research?.enabled
      )
        throw Error("Partnership checks paused");
    };
    this.activeRules.add(o);
    try {
      check();
      const state = this.state(o);
      const queued = this.outbox.view(o, this.view(o, false));
      let qualified = false;
      for (const lead of state.leads) {
        if (lead.stage !== "Research") continue;
        const candidate = queued.find(
          (x) =>
            x.domain === lead.domain &&
            x.manager === m &&
            !x.followUp &&
            x.state === "Draft" &&
            /^(partners|partnerships)@/i.test(x.to),
        );
        if (
          !candidate ||
          !state.observations?.some(
            (row) =>
              row.domain === lead.domain &&
              state.approvedPages?.includes(row.url) &&
              row.status === "read" &&
              row.partnershipInquiry &&
              row.mx &&
              row.emails.includes(candidate.to) &&
              Date.now() >= row.checked &&
              Date.now() - row.checked < 86400000,
          )
        )
          continue;
        if (!this.google?.crmMailbox(o, m, candidate.to)) continue;
        lead.stage = "Qualified";
        lead.next =
          "Verified partnership invitation. Check prior correspondence and replies.";
        qualified = true;
      }
      if (qualified) this.store(o, state);
      for (const row of state.observations ?? []) {
        if (
          !row.partnershipInquiry ||
          Date.now() - row.checked < 20 * 3600000 ||
          !state.approvedPages?.includes(row.url) ||
          !state.leads.some(
            (l) => l.domain === row.domain && l.stage === "Qualified",
          )
        )
          continue;
        const fresh = await this.inspect(row.url, check);
        check();
        if (fresh.status !== "read")
          throw Error("Could not confirm the invitation");
        Object.assign(row, { partnershipInquiry: false }, fresh);
        this.store(o, state);
      }
      await this.renew(o, m, true);
      check();
      return await this.outbox.runPolicy(o, m, check);
    } finally {
      this.activeRules.delete(o);
    }
  }
  async renew(o: Office, actor: string, mailOnly = false) {
    const managed = this.services?.managed;
    if (!managed) return;
    const grants = managed
      .grants(o)
      .filter(
        (g) =>
          g.manager === actor &&
          (!mailOnly || ["history", "sender"].includes(g.id)),
      );
    if (!grants.length) return;
    const google = this.google?.view(o) ?? [];
    const services = this.services?.view(o) ?? [];
    await Promise.allSettled(
      grants.map(async (g) => {
        const googleRow = google.find((v) => v.service === g.id);
        const row =
          googleRow ??
          services.find((v) => v.manager === actor && v.id === g.id);
        if (
          row?.checked &&
          !row.error &&
          Date.now() - row.checked < 840000 &&
          (row.expires ?? 0) > Date.now() + 60000
        )
          return;
        if (googleRow) await this.google!.restore(o, actor, g.id);
        else await this.services!.restore(o, actor, g.id);
      }),
    );
  }
  available(o: Office, actor: string, project?: string) {
    if (
      this.r.holds.state(o).held ||
      this.r.holds.employee(o, actor).held ||
      !this.managers(o).some((m) => m.id === actor)
    )
      return;
    const s = this.state(o);
    return {
      version: s.version,
      services: this.services?.evidence(o, actor),
      google: this.google?.evidence(o, actor),
      partnershipRule: this.outbox.policy(o)?.manager === actor,
      outbox:
        this.google &&
        s.manager === actor &&
        s.approvedPages?.length &&
        JSON.stringify(s.approvedPages) === JSON.stringify(this.pages(o))
          ? this.outbox
              .view(o, this.view(o, false))
              .filter((m) => m.manager === actor)
              .map(
                ({
                  domain,
                  state,
                  followUp,
                  blocked,
                  checked,
                  replyChecked,
                  attempted,
                  subject,
                  body,
                  project: source,
                }) => ({
                  ...(project &&
                  project === source &&
                  state === "Draft" &&
                  !body.includes("@")
                    ? { body }
                    : {}),
                  subject: subject.includes("@") ? undefined : subject,
                  domain,
                  state,
                  followUp,
                  blocked,
                  checked,
                  attempted,
                  replyChecked,
                  replyStatus: replyChecked
                    ? state === "Reply detected"
                      ? "Reply detected"
                      : state === "Bounce detected"
                        ? "Bounce detected (delivery failed)"
                        : "No inbound message in the Gmail thread at this check"
                    : undefined,
                }),
              )
          : undefined,
      publicResearch:
        s.manager === actor &&
        s.approvedPages?.length &&
        JSON.stringify(s.approvedPages) === JSON.stringify(this.pages(o))
          ? {
              pages: s.approvedPages,
              results: (s.observations ?? [])
                .filter((x) => s.approvedPages!.includes(x.url))
                .map(
                  ({
                    domain,
                    status,
                    checked,
                    mx,
                    emails,
                    partnershipInquiry,
                  }) => ({
                    ...(partnershipInquiry === true
                      ? { partnershipInquiry: true }
                      : {}),
                    domain,
                    status,
                    checked,
                    mx,
                    publishedRoleInboxes: emails.length,
                    staged: s.leads.some((lead) => lead.domain === domain),
                  }),
                ),
            }
          : undefined,
      localCrm:
        s.manager !== actor
          ? "permission required"
          : s.createdBy
            ? "ready"
            : "can create",
      staging: s.manager === actor && s.staging,
      leadCount:
        s.manager === actor && s.createdBy ? s.leads.length : undefined,
      leadsSummary:
        s.manager === actor && s.createdBy
          ? s.leads.slice(0, 15).map((l) => ({
              domain: l.domain,
              ...(l.company ? { company: l.company } : {}),
              stage: l.stage,
              ...(l.serviceFit ? { serviceFit: l.serviceFit } : {}),
              next: l.next,
            }))
          : undefined,
    };
  }
  async research(
    o: Office,
    actor: string,
    expected: string,
    raw: unknown,
    valid: () => boolean,
  ) {
    const checks = z
      .object({ checkMail: z.array(domain).max(3) })
      .safeParse(raw);
    if (checks.success) {
      const verify = () => {
        if (!valid() || this.available(o, actor)?.version !== expected)
          throw Error();
      };
      for (const row of this.view(o).outbox ?? []) {
        if (
          row.manager !== actor ||
          !checks.data.checkMail.includes(row.domain) ||
          !["Sent", "Unknown"].includes(row.state)
        )
          continue;
        try {
          await this.outbox.act(
            o,
            { op: "outbox", action: "check", id: row.id },
            verify,
          );
        } catch {
          /* Preserve unknown status. */
        }
      }
    }
    const urls = z
      .object({ research: z.array(z.string().max(320)).min(1).max(5) })
      .safeParse(raw);
    if (!urls.success) return [];
    const epoch = this.r.holds.state(o).revision;
    const worker = this.r.holds.employee(o, actor).revision;
    const check = () => {
      const current = this.available(o, actor);
      if (
        !valid() ||
        this.r.holds.state(o).revision !== epoch ||
        this.r.holds.employee(o, actor).revision !== worker ||
        current?.version !== expected ||
        !current.publicResearch ||
        urls.data.research.some(
          (u) => !current.publicResearch?.pages.includes(u),
        )
      )
        throw Error("Research permission changed");
    };
    const results: ProspectObservation[] = [];
    try {
      check();
      const prior = this.state(o).observations ?? [];
      for (const url of new Set(urls.data.research)) {
        if (
          prior.some(
            (row) => row.url === url && Date.now() - row.checked < 3600000,
          )
        )
          continue;
        check();
        results.push(await this.inspect(url, check));
      }
      check();
      return results;
    } catch {
      return [];
    }
  }
  apply(
    o: Office,
    actor: string,
    expected: string,
    goal: string,
    raw: unknown,
    research: ProspectObservation[] = [],
    project?: string,
    evidenceText = "",
  ) {
    const access = this.available(o, actor);
    if (!access || access.version !== expected) return [];
    const result = plan.safeParse(raw);
    if (!result.success) return [];
    const a = result.data,
      s = this.state(o),
      events: string[] = [];
    if (a.createCrm && !s.createdBy && s.manager === actor) {
      s.createdBy = actor;
      events.push("Created the local CRM");
    }
    if (s.createdBy && access.staging) {
      const allowed = new Set([
        ...extractDomains(goal),
        ...extractDomains(evidenceText),
      ]);
      for (const d of a.domains ?? []) {
        if (
          !allowed.has(d) ||
          s.leads.some((l) => l.domain === d) ||
          s.leads.length >= 500
        )
          continue;
        s.leads.push({
          domain: d,
          stage: "Research",
          next: "Verify the business and contact channel",
        });
        events.push("Staged a company for research");
      }
      for (const rawLead of a.leads ?? []) {
        const item = Object.fromEntries(
          Object.entries(rawLead).filter(([, v]) => v !== undefined),
        ) as z.infer<typeof lead>;
        const idx = s.leads.findIndex((l) => l.domain === item.domain);
        if (idx >= 0) {
          s.leads[idx] = { ...s.leads[idx], ...item };
          events.push("Updated lead " + item.domain + " (" + item.stage + ")");
        } else if (allowed.has(item.domain) && s.leads.length < 500) {
          s.leads.push(item);
          events.push(
            "Staged " +
              (item.company
                ? item.company + " (" + item.domain + ")"
                : item.domain) +
              " in the local CRM",
          );
        }
      }
    }
    for (const item of research) {
      if (!s.createdBy || !access.publicResearch?.pages.includes(item.url))
        continue;
      s.observations = [
        ...(s.observations ?? []).filter((v) => v.url !== item.url),
        item,
      ].slice(-40);
      if (
        item.status === "read" &&
        s.leads.length < 500 &&
        !s.leads.some((l) => l.domain === item.domain)
      ) {
        s.leads.push({
          domain: item.domain,
          stage: "Research",
          next: "Verify fit, eligibility, history and suppression before contact",
        });
      }
      events.push(
        (item.status === "read"
          ? "Read approved public source for "
          : "Public source unavailable for ") +
          item.domain +
          " · " +
          item.emails.length +
          " published role inboxes",
      );
    }
    for (const n of a.requests ?? []) {
      if (
        s.requests.length >= 12 ||
        s.requests.some((r) => r.tool.toLowerCase() === n.tool.toLowerCase())
      )
        continue;
      s.requests.push(n);
      events.push("Requested " + n.tool + " in Extensions");
    }
    if (events.length) this.store(o, s);
    if (this.google && s.manager === actor && access.publicResearch) {
      for (const item of a.outreach ?? []) {
        if (this.outbox.queue(o, actor, item, project))
          events.push("Queued an internal CRM draft for owner review");
      }
    }
    return events;
  }
}
