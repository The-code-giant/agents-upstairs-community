import { useSchema } from "./packageUse.ts";
import { policySchema } from "./managerSkills.ts";
import { groupSchema } from "../projects/groupAccess.ts";
import type { RepositoryPin } from "./repository.ts";
import { randomUUID, createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { isOffice } from "../lab.ts";
import type { Office } from "../../src/contracts.ts";
import type { Staff } from "../team/staff.ts";
import {
  manifest,
  catalog,
  canonical,
  checkCompatibility,
  descriptor,
  type Manifest,
} from "./manifest.ts";
export * from "./manifest.ts";
import { inspect, type Bundle } from "./publish.ts";

type Version = {
  description?: string;
  source?: RepositoryPin;
  spec: Manifest;
  bundle?: Bundle;
  property?: string;
};
type State = {
  current: Version;
  previous?: Version;
  paused: boolean;
  suspended?: boolean;
  nonce: string;
};
function sha(text: string) {
  return createHash("sha256").update(text).digest("hex");
}
export function newer(next: string, prev: string) {
  const a = next.split(".").map(Number),
    b = prev.split(".").map(Number);
  const i = a.findIndex((v, j) => v !== b[j]);
  return i >= 0 && a[i] > b[i];
}
function verifyVersion(v: Version, pin?: string) {
  if (
    pin !== v.bundle?.publisher ||
    (v.bundle && canonical(inspect(v.bundle)) !== canonical(v.spec))
  )
    throw Error("Publisher mismatch");
  const spec = manifest(v.spec, !!v.bundle);
  if (
    spec.permission === "analytics.summary"
      ? typeof v.property !== "string" || !/^[1-9][0-9]{0,19}$/.test(v.property)
      : v.property !== undefined
  )
    throw Error("Check the Analytics property ID");
}
export class Registry {
  constructor(
    private db: DatabaseSync,
    private staff: Staff,
  ) {
    db.exec(
      "CREATE TABLE IF NOT EXISTS checklist_shares(office TEXT,id TEXT,employee TEXT,installation TEXT,nonce TEXT UNIQUE,PRIMARY KEY(office,id,employee)); CREATE TABLE IF NOT EXISTS extension_exports(office TEXT,id TEXT,receipt TEXT,body TEXT,PRIMARY KEY(office,id)); CREATE TABLE IF NOT EXISTS extensions(office TEXT,id TEXT,body TEXT,employee TEXT,hash TEXT,PRIMARY KEY(office,id)); CREATE TABLE IF NOT EXISTS extension_pins(office TEXT,id TEXT,publisher TEXT NOT NULL,PRIMARY KEY(office,id))",
    );
    db.exec(`CREATE TABLE IF NOT EXISTS extension_history(
      seq INTEGER PRIMARY KEY, office TEXT NOT NULL, at INTEGER NOT NULL,
      id TEXT NOT NULL, action TEXT NOT NULL, version TEXT NOT NULL,
      assignments INTEGER NOT NULL, copy TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS extension_history_recent ON extension_history(office,seq)`);
    groupSchema(db);
    useSchema(db);
    policySchema(db);
    db.exec(
      "CREATE TABLE IF NOT EXISTS hire_requests(office TEXT,employee TEXT,id TEXT,title TEXT,revision TEXT,PRIMARY KEY(office,employee,id))",
    );
  }
  recent(o: Office) {
    if (!isOffice(o)) throw Error("Unknown office");
    return this.db
      .prepare(
        "SELECT at,id,action,version,assignments,copy FROM extension_history WHERE office=? ORDER BY seq DESC LIMIT 30",
      )
      .all(o) as {
      at: number;
      id: string;
      action: string;
      version: string;
      assignments: number;
      copy: string;
    }[];
  }
  private record(
    o: Office,
    id: string,
    action: string,
    version = "",
    assignments = 0,
    copy = "",
  ) {
    this.db
      .prepare(
        "INSERT INTO extension_history(office,at,id,action,version,assignments,copy) VALUES(?,?,?,?,?,?,?)",
      )
      .run(o, Date.now(), id, action, version, assignments, copy);
  }
  pin(o: Office, id: string) {
    return this.db
      .prepare("SELECT publisher FROM extension_pins WHERE office=? AND id=?")
      .get(o, id)?.publisher as string | undefined;
  }
  private entries(o: Office) {
    if (!isOffice(o)) throw Error("Unknown office");
    return this.db
      .prepare("SELECT * FROM extensions WHERE office=? ORDER BY id")
      .all(o)
      .map((r) => {
        const id = String(r.id),
          employee = String(r.employee),
          hash = String(r.hash),
          body = String(r.body),
          raw = JSON.parse(body);
        const state: State = raw.current
          ? raw
          : { current: { spec: manifest(raw) }, paused: false, nonce: "" };
        if (
          hash !==
            (raw.current
              ? sha(canonical([o, id, employee, state]))
              : sha(body)) ||
          id !== state.current.spec.id
        )
          throw Error("Installation changed");
        const pin = this.pin(o, id);
        verifyVersion(state.current, pin);
        if (state.previous) {
          if (state.previous.spec.id !== id) throw Error("Invalid rollback");
          verifyVersion(state.previous, pin);
        }
        return { id, state, hash, employee };
      });
  }
  list(o: Office) {
    if (!isOffice(o)) throw Error("Unknown office");
    return {
      catalog,
      archived: this.db
        .prepare("SELECT * FROM extension_exports WHERE office=? ORDER BY id")
        .all(o)
        .map((r) => ({
          id: String(r.id),
          receipt: String(r.receipt),
          body: String(r.body),
        })),
      installed: this.entries(o)
        .map(({ state, employee, hash }) => ({
          shares:
            state.current.spec.tool === "local_checklist"
              ? this.db
                  .prepare(
                    "SELECT employee,nonce,kind,target FROM checklist_shares LEFT JOIN checklist_origins USING(nonce) WHERE office=? AND id=? AND installation=? ORDER BY employee",
                  )
                  .all(o, state.current.spec.id, hash)
                  .map((row) => ({
                    employee: String(row.employee),
                    nonce: String(row.nonce),
                    ...(row.kind
                      ? {
                          origin:
                            row.kind === "company"
                              ? "Company"
                              : (row.kind === "role" ? "Role" : "Department") +
                                " · " +
                                String(row.target),
                        }
                      : {}),
                    enabled:
                      !state.paused &&
                      !state.suspended &&
                      this.staff.authorized(o, employee) &&
                      this.staff.authorized(o, String(row.employee)),
                  }))
              : [],
          description: state.current.description,
          source: state.current.source,
          previousSource: state.previous?.source,
          spec: state.current.spec,
          property: state.current.property,
          publisher: state.current.bundle?.publisher,
          bundle: state.current.bundle,
          previous: state.previous?.spec,
          previousProperty: state.previous?.property,
          descriptor: descriptor(
            state.current.spec,
            state.current.bundle?.publisher,
          ),
          suspended: !!state.suspended,
          paused: state.paused,
          employee,
          hash,
          enabled:
            !state.suspended &&
            !state.paused &&
            this.staff.authorized(o, employee),
        }))
        .map((app) => ({ ...app, shareDigest: sha(canonical(app.shares)) })),
    };
  }
  // Hiring requests are advisory. Only check() and the installation registry confer access.
  access(o: Office, library = this.list(o)) {
    const active = new Set(
      this.staff
        .get(o)
        .employees.filter((p) => p.active && p.role === "Researcher")
        .map((p) => p.id),
    );
    const options = [
      ...library.installed.map((x) => x.spec),
      ...library.catalog.filter(
        (spec) => !library.installed.some((x) => x.spec.id === spec.id),
      ),
    ];
    const choices = options.map((spec) => {
      const app = library.installed.find((x) => x.spec.id === spec.id);
      const builtIn = catalog.find((x) => canonical(x) === canonical(spec));
      return {
        id: spec.id,
        title: spec.title,
        version: spec.version,
        permission: spec.permission,
        revision: app?.hash ?? sha(canonical([o, spec])),
        catalogPin: builtIn ? sha(canonical([o, builtIn])) : undefined,
        installed: !!app,
        enabled: !!app?.enabled,
        users: app?.enabled
          ? [
              app.employee,
              ...app.shares.filter((x) => x.enabled).map((x) => x.employee),
            ]
          : [],
      };
    });
    const requests = this.db
      .prepare(
        "SELECT * FROM hire_requests WHERE office=? ORDER BY employee,id",
      )
      .all(o)
      .filter((row) => active.has(String(row.employee)))
      .map((row) => {
        const employee = String(row.employee),
          id = String(row.id),
          title = String(row.title),
          revision = String(row.revision);
        const current = choices.find((c) => c.id === id);
        const status =
          !current ||
          (current.revision !== revision && current.catalogPin !== revision)
            ? "Review changes"
            : !current.installed
              ? "Needs installation"
              : !current.enabled
                ? "Disabled"
                : current.users.includes(employee)
                  ? "Assigned"
                  : "Needs access";
        return { employee, id, title, revision, status };
      });
    return { choices, requests };
  }
  requestForHire(
    o: Office,
    employee: string,
    requests: { id: string; revision: string }[],
  ) {
    if (
      !this.staff.authorized(o, employee) ||
      new Set(requests.map((r) => r.id)).size !== requests.length
    )
      throw Error("Choose each extension once for an active researcher.");
    const { choices } = this.access(o);
    for (const r of requests) {
      const current = choices.find(
        (c) => c.id === r.id && c.revision === r.revision,
      );
      if (!current)
        throw Error(
          "Extension changed. Remove the request and review the current version.",
        );
      this.db
        .prepare("INSERT INTO hire_requests VALUES(?,?,?,?,?)")
        .run(o, employee, r.id, current.title, r.revision);
    }
  }
  dismissRequest(o: Office, employee: string, id: string, revision: string) {
    if (
      !this.staff.authorized(o, employee) ||
      !this.db
        .prepare(
          "DELETE FROM hire_requests WHERE office=? AND employee=? AND id=? AND revision=?",
        )
        .run(o, employee, id, revision).changes
    )
      throw Error("Request changed. Reload Team and review access.");
  }
  canAssign(o: Office, employee: string) {
    return this.staff.authorized(o, employee);
  }
  apply(
    o: Office,
    input: unknown,
    source?: RepositoryPin,
    description?: string,
    startDisabled = false,
  ) {
    if (!isOffice(o) || !input || typeof input !== "object")
      throw Error("Unknown installation");
    const d = input as Record<string, unknown>;
    this.db.exec("SAVEPOINT extension_change");
    try {
      const installing = d.kind === "install";
      const bundle = d.bundle as Bundle | undefined;
      const spec =
        installing || d.kind === "upgrade"
          ? bundle
            ? inspect(bundle)
            : manifest(d.spec)
          : undefined;
      const id = spec?.id ?? d.id;
      if (typeof id !== "string") throw Error("Invalid extension");
      if (d.kind === "purge") {
        if (
          typeof d.receipt !== "string" ||
          !this.db
            .prepare(
              "DELETE FROM extension_exports WHERE office=? AND id=? AND receipt=?",
            )
            .run(o, id, d.receipt).changes
        )
          throw Error("Export changed");
        this.record(o, id, "Saved copy deleted");
        const result = this.list(o);
        this.db.exec("RELEASE extension_change");
        return result;
      }
      const old = this.entries(o).find((x) => x.id === id);
      if (installing ? !!old : !old || old.hash !== d.hash)
        throw Error("Installation changed");
      if (d.kind === "share" || d.kind === "unshare") {
        if (
          !old ||
          old.state.current.spec.tool !== "local_checklist" ||
          d.confirm !== true ||
          typeof d.employee !== "string" ||
          old.employee === d.employee
        )
          throw Error("Only separate local checklist access can be changed");
        if (d.kind === "share") {
          if (
            old.state.paused ||
            old.state.suspended ||
            !this.staff.authorized(o, old.employee) ||
            !this.staff.authorized(o, d.employee)
          )
            throw Error("Choose an active specialist and an enabled checklist");
          if (
            !this.db
              .prepare(
                "INSERT OR IGNORE INTO checklist_shares VALUES(?,?,?,?,?)",
              )
              .run(o, id, d.employee, old.hash, randomUUID()).changes
          )
            throw Error("This employee already has access");
        } else if (
          typeof d.nonce !== "string" ||
          !this.db
            .prepare(
              "DELETE FROM checklist_shares WHERE office=? AND id=? AND employee=? AND installation=? AND nonce=?",
            )
            .run(o, id, d.employee, old.hash, d.nonce).changes
        )
          throw Error("Assignment changed. Review access again.");
        const result = this.list(o);
        this.db.exec("RELEASE extension_change");
        return result;
      }
      if (
        source ||
        (old &&
          (d.shareDigest !== undefined ||
            this.db
              .prepare("SELECT 1 FROM checklist_shares WHERE office=? AND id=?")
              .get(o, id)))
      ) {
        const existing = this.list(o).installed.find((a) => a.spec.id === id);
        if (sha(canonical(existing?.shares ?? [])) !== d.shareDigest)
          throw Error(
            "Checklist assignments changed. Review the update again.",
          );
      }
      // Every replacement rotates the installation hash. Additional grants never migrate.
      const cleared = Number(
        this.db
          .prepare("DELETE FROM checklist_shares WHERE office=? AND id=?")
          .run(o, id).changes,
      );
      if (d.kind === "remove") {
        if (d.retain !== undefined && typeof d.retain !== "boolean")
          throw Error("Choose a retention policy");
        const archive =
          this.db
            .prepare(
              "SELECT receipt FROM extension_exports WHERE office=? AND id=?",
            )
            .get(o, id)?.receipt ?? null;
        if (
          (d.archive !== undefined && d.archive !== archive) ||
          (archive && d.retain && d.archive === undefined)
        )
          throw Error(
            "Saved copy changed. Reload the library before removing access.",
          );
        this.record(
          o,
          id,
          "Grant removed",
          old!.state.current.spec.version,
          1 + cleared,
          d.retain
            ? archive
              ? "Saved copy replaced"
              : "Copy kept for export"
            : archive
              ? "Earlier copy kept"
              : "No copy kept",
        );
        if (d.retain) {
          const v = old!.state.current;
          this.db
            .prepare("INSERT OR REPLACE INTO extension_exports VALUES(?,?,?,?)")
            .run(o, id, randomUUID(), JSON.stringify(v.bundle ?? v.spec));
        }
        this.db
          .prepare("DELETE FROM extensions WHERE office=? AND id=? AND hash=?")
          .run(o, id, old!.hash);
      } else {
        const employee = old?.employee ?? d.employee;
        if (typeof employee !== "string" || !this.staff.authorized(o, employee))
          throw Error("Select an active researcher");
        const prior = old?.state;
        let state: State;
        if (spec) {
          if (
            prior &&
            (prior.current.source?.repository !== source?.repository ||
              prior.current.source?.path !== source?.path)
          )
            throw Error("Review updates through the original skill source.");
          checkCompatibility(spec, bundle?.publisher, d.descriptor);
          const pin = this.pin(o, id);
          if (bundle && !pin) {
            if (old || d.trusted !== bundle.publisher)
              throw Error("Verify the publisher fingerprint first");
            this.db
              .prepare("INSERT INTO extension_pins VALUES(?,?,?)")
              .run(o, id, bundle.publisher);
          }
          const current = {
            description,
            source,
            spec,
            bundle,
            property: d.property as string | undefined,
          };
          verifyVersion(current, this.pin(o, id));
          if (
            prior &&
            (prior.suspended ||
              prior.paused ||
              !newer(spec.version, prior.current.spec.version))
          )
            throw Error(
              "Approve or roll back before installing a newer version",
            );
          state = {
            current,
            previous: prior?.current,
            ...(startDisabled && installing ? {suspended:true} : {}),
            paused:
              !!prior &&
              (spec.permission !== prior.current.spec.permission ||
                current.property !== prior.current.property),
            nonce: randomUUID(),
          };
        } else if (
          d.kind === "configure" &&
          prior &&
          !prior.suspended &&
          !prior.paused &&
          prior.current.spec.permission === "analytics.summary" &&
          prior.current.bundle &&
          d.confirm === true
        ) {
          if (prior.current.property === d.property)
            throw Error("Choose a different property.");
          const current = { ...prior.current, property: d.property as string };
          verifyVersion(current, this.pin(o, id));
          state = {
            current,
            previous: prior.current,
            paused: true,
            nonce: randomUUID(),
          };
        } else if (d.kind === "rollback" && prior?.previous) {
          state = {
            current: prior.previous,
            suspended: prior.suspended,
            paused:
              prior.previous.spec.permission !==
                prior.current.spec.permission ||
              prior.previous.property !== prior.current.property,
            nonce: randomUUID(),
          };
        } else if (
          prior &&
          ((d.kind === "suspend" && !prior.suspended && !prior.paused) ||
            (d.kind === "resume" && prior.suspended && !prior.paused))
        ) {
          state = {
            ...prior,
            suspended: d.kind === "suspend",
            nonce: randomUUID(),
          };
        } else if (d.kind === "approve" && prior?.paused) {
          state = { ...prior, paused: false, nonce: randomUUID() };
        } else throw Error("Invalid installation action");
        const hash = sha(canonical([o, id, employee, state]));
        this.db
          .prepare("INSERT OR REPLACE INTO extensions VALUES(?,?,?,?,?)")
          .run(o, id, JSON.stringify(state), employee, hash);
      }
      const result = this.list(o);
      this.db.exec("RELEASE extension_change");
      return result;
    } catch (e) {
      this.db.exec("ROLLBACK TO extension_change; RELEASE extension_change");
      throw e;
    }
  }
  checklists(o: Office, library = this.list(o)) {
    return library.installed.flatMap((app) =>
      app.spec.tool !== "local_checklist"
        ? []
        : [
            { employee: app.employee, nonce: app.hash, enabled: app.enabled },
            ...app.shares,
          ]
            .filter((x) => x.enabled)
            .map((x) => ({
              id: app.spec.id,
              employee: x.employee,
              nonce: x.nonce,
              title: app.spec.title,
              description: app.description ?? app.spec.title,
              version: app.spec.version,
            })),
    );
  }
  check(o: Office, id: string, employee: string) {
    const app = this.list(o).installed.find((x) => x.spec.id === id);
    const share = app?.shares.find((x) => x.employee === employee && x.enabled);
    if (!app?.enabled || (!share && app.employee !== employee))
      throw Error("Missing extension grant");
    return {
      ...app.spec,
      nonce: share?.nonce ?? app.hash,
      publisher: app.publisher,
      property: app.property,
    };
  }
}
export async function summary(
  registry: Registry,
  office: Office,
  employee: string,
  expectedBusiness: string,
  read: () => Promise<unknown>,
  now = Date.now(),
) {
  const before = registry.check(office, "pipeline-summary", employee);
  const data = (await read()) as {
    business: string;
    leads: Array<{ nextActionAt?: string }>;
  };
  if (
    registry.check(office, "pipeline-summary", employee).nonce !== before.nonce
  )
    throw Error("Grant changed");
  if (
    !expectedBusiness.trim() ||
    data?.business !== expectedBusiness ||
    !Array.isArray(data.leads) ||
    data.leads.length > 100
  )
    throw Error("Business mismatch or invalid response");
  let due = 0,
    missing = 0;
  for (const l of data.leads) {
    const date =
      typeof l?.nextActionAt === "string" ? Date.parse(l.nextActionAt) : NaN;
    if (!Number.isFinite(date)) missing++;
    else if (date <= now) due++;
  }
  return { records: data.leads.length, due, missing };
}

import { report, type Grant } from "../../plugins/analytics/analytics.ts";
export async function analytics(
  registry: Registry,
  office: Office,
  id: string,
  employee: string,
  credentials: () => Grant,
  get: typeof fetch,
) {
  const before = registry.check(office, id, employee);
  if (before.permission !== "analytics.summary" || !before.property)
    throw Error("Analytics not granted");
  return report(
    () => {
      const grant = credentials();
      if (registry.check(office, id, employee).nonce !== before.nonce)
        throw Error("Grant changed");
      return { ...grant };
    },
    before.property,
    get,
    office,
  );
}
