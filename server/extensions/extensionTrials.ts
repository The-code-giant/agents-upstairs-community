import type { RepositorySkills } from "./repository.ts";
type Binding = ReturnType<RepositorySkills["prepare"]>["binding"];
import { randomUUID, createHash } from "node:crypto";
import type { Office } from "../../src/contracts.ts";
import {
  Registry,
  analytics,
  summary,
  canonical,
  manifest,
  newer,
  previewSkill,
} from "./extensions.ts";
import { inspect, inspectCatalog, type Bundle } from "./publish.ts";
import { Lab } from "../lab.ts";
import { Staff } from "../team/staff.ts";
import type { Runner } from "../runtime/runner.ts";

const retry =
  "This test is missing, expired or no longer matches. Test offline again.";
type Change = Record<string, unknown>;
export class ExtensionTrials {
  private tickets = new Map<
    string,
    { expires: number; digest: string; tested: number }
  >();
  constructor(
    private registry: Registry,
    private runner: Pick<Runner, "settings" | "scope">,
    private now = Date.now,
  ) {}
  private context(office: Office, input: Change, binding?: Binding) {
    if (input?.kind !== "install" && input?.kind !== "upgrade")
      throw Error("Choose a package to test.");
    const bundle = input.bundle as Bundle | undefined;
    const spec = bundle ? inspect(bundle) : manifest(input.spec);
    const current = this.registry
      .list(office)
      .installed.find((x) => x.spec.id === spec.id);
    const employee = input.employee;
    if (
      typeof employee !== "string" ||
      !this.registry.canAssign(office, employee)
    )
      throw Error("Select an active researcher");
    if (
      input.id !== spec.id ||
      (input.kind === "install"
        ? !!current
        : !current ||
          current.employee !== employee ||
          current.hash !== input.hash ||
          current.shareDigest !== input.shareDigest ||
          current.paused ||
          current.suspended ||
          !!current.source !== !!binding)
    )
      throw Error("Installation changed. Reload the library.");
    if (
      current
        ? current.publisher !== bundle?.publisher
        : bundle && input.trusted !== bundle.publisher
    )
      throw Error("Verify the publisher fingerprint first");
    if (
      input.markdown !== undefined &&
      (typeof input.markdown !== "string" ||
        bundle ||
        current ||
        canonical(previewSkill(input.markdown).spec) !== canonical(spec))
    )
      throw Error("Preview this file again before installing.");
    if (current && !newer(spec.version, current.spec.version))
      throw Error("Choose a newer version than " + current.spec.version + ".");
    const settings = this.runner.settings.get(office, employee);
    const digest = createHash("sha256")
      .update(
        canonical([
          office,
          input,
          binding ?? null,
          settings,
          this.runner.settings.policy(office, employee),
          this.runner.scope(),
        ]),
      )
      .digest("hex");
    return { bundle, spec, digest, settings };
  }
  async test(office: Office, input: Change, binding?: Binding) {
    const { bundle, spec, digest, settings } = this.context(
      office,
      input,
      binding,
    );
    const result = await offlineFixture(
      spec,
      bundle,
      input.property,
      input.descriptor,
    );
    if (this.context(office, input, binding).digest !== digest)
      throw Error(retry);
    return {
      ...this.issue(digest, binding?.expires),
      result, model: settings.model, effort: settings.effort,
    };
  }
  private issue(digest: string, deadline = Infinity) {
    const now = this.now();
    for (const [key, t] of this.tickets)
      if (t.expires <= now) this.tickets.delete(key);
    if (this.tickets.size >= 128)
      this.tickets.delete(this.tickets.keys().next().value!);
    const ticket = randomUUID(), expires = Math.min(now + 600000, deadline);
    this.tickets.set(ticket, { digest, expires, tested: now });
    return {ticket, expires};
  }
  private collection(office: Office, input: Change) {
    if (!input || Object.keys(input).sort().join() !== "catalog,employee,trusted")
      throw Error("Choose a signed checklist catalog and one employee.");
    const items = inspectCatalog(input.catalog);
    if (items.length < 2 || items.some(b => b.spec.tool !== "local_checklist"))
      throw Error("Review connectors and individual packages separately.");
    const changes = items.map(bundle => {
      const id = bundle.spec.id;
      const pin = this.registry.pin(office,id);
      if (pin && pin !== bundle.publisher) throw Error("A saved publisher does not match this catalog.");
      return {kind:"install",id,employee:input.employee,trusted:input.trusted,bundle};
    });
    const keys = changes.map(change => this.context(office,change).digest);
    const digest = createHash("sha256").update(canonical(["disabled-catalog-v1", input, keys])).digest("hex");
    return {changes, digest};
  }
  async testCatalog(office: Office, input: Change) {
    const {changes,digest} = this.collection(office,input);
    const results = [];
    for (const {id,bundle} of changes) {
      results.push({id, result:await offlineFixture(inspect(bundle),bundle)});
    }
    if (this.collection(office,input).digest !== digest) throw Error(retry);
    return {...this.issue(digest),results};
  }
  consumeCatalog(office: Office, input: Change, ticket: unknown) {
    if (typeof ticket !== "string") throw Error(retry);
    const record = this.tickets.get(ticket);
    this.tickets.delete(ticket);
    if (!record || record.expires <= this.now()) throw Error(retry);
    const {changes,digest} = this.collection(office,input);
    if (digest !== record.digest) throw Error(retry);
    return {changes,tested:record.tested};
  }
  consume(office: Office, input: Change, ticket: unknown, binding?: Binding) {
    if (typeof ticket !== "string") throw Error(retry);
    const record = this.tickets.get(ticket);
    this.tickets.delete(ticket);
    if (
      !record ||
      record.expires <= this.now() ||
      this.context(office, input, binding).digest !== record.digest
    )
      throw Error(retry);
    return record.tested;
  }
}
export async function offlineFixture(
  spec: ReturnType<typeof manifest>,
  bundle?: Bundle,
  property?: unknown,
  descriptor?: unknown,
) {
  const lab = new Lab(":memory:");
  let result = "";
  try {
    const registry = new Registry(lab.db, new Staff(lab.db));
    const employee = "studio-researcher",
      id = spec.id;
    const app = registry.apply("studio", {
      kind: "install",
      employee,
      bundle,
      spec,
      trusted: bundle?.publisher,
      property,
      descriptor,
    }).installed[0];
    if (
      !app.enabled ||
      registry.check("studio", id, employee).skill !== spec.skill
    )
      throw Error("Checklist verification failed.");
    if (spec.tool === "pipeline_leads") {
      const counts = await summary(
        registry,
        "studio",
        employee,
        "example",
        async () => ({
          business: "example",
          leads: [{}, { nextActionAt: "2020-01-01" }],
        }),
        Date.UTC(2025, 0, 1),
      );
      if (counts.records !== 2 || counts.missing !== 1 || counts.due !== 1)
        throw Error("Sample counts failed.");
      result = "2 fictional leads · 1 due · 1 missing a date";
    } else if (spec.tool === "analytics_report") {
      const values = await analytics(
        registry,
        "studio",
        id,
        employee,
        () => ({ office: "studio", property: app.property!, key: "fixture" }),
        async () =>
          Response.json({
            rows: [
              {
                metricValues: ["5", "4", "3", "2"].map((value) => ({
                  value,
                })),
              },
            ],
          }),
      );
      if (values.join() !== "5,4,3,2") throw Error("Sample totals failed.");
      result = "Sample report passed · 4 fictional totals";
    } else result = "Checklist text matched the package";
    const paused = registry.apply("studio", {
      kind: "suspend",
      id,
      hash: app.hash,
    }).installed[0];
    const resumed = registry.apply("studio", {
      kind: "resume",
      id,
      hash: paused.hash,
    }).installed[0];
    if (
      paused.enabled ||
      !resumed.enabled ||
      registry.apply("studio", { kind: "remove", id, hash: resumed.hash })
        .installed.length
    )
      throw Error("Access checks failed.");
  } finally {
    lab.db.close();
  }
  return result;
}
