import { binding } from "./packageUse.ts";
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Office } from "../../src/contracts.ts";
import type { Runner } from "../runtime/runner.ts";
import { canonical, type Registry } from "./extensions.ts";
import { offlineFixture, type ExtensionTrials } from "./extensionTrials.ts";
type App = ReturnType<Registry["list"]>["installed"][number];
type Target = { id: string; employee: string; revision: string };
const changed =
  "Access or settings changed. Reload the library and check again.";

export class InstalledChecks {
  constructor(
    private db: DatabaseSync,
    private registry: Registry,
    private runner: Pick<Runner, "settings" | "scope">,
    private now = Date.now,
  ) {
    db.exec(`
  CREATE TABLE IF NOT EXISTS extension_checks(
    office TEXT NOT NULL,id TEXT NOT NULL,employee TEXT NOT NULL,
    revision TEXT NOT NULL,tested INTEGER NOT NULL,
    PRIMARY KEY(office,id,employee)
  );
  CREATE TRIGGER IF NOT EXISTS clear_extension_checks AFTER DELETE ON extensions BEGIN
    DELETE FROM extension_checks WHERE office=OLD.office AND id=OLD.id;
  END;
  CREATE TRIGGER IF NOT EXISTS clear_grant_check AFTER DELETE ON checklist_shares BEGIN
    DELETE FROM extension_checks WHERE office=OLD.office AND id=OLD.id AND employee=OLD.employee;
  END;`);
  }
  private fingerprint(
    office: Office,
    app: App,
    employee: string,
    nonce: string,
    scope: string,
  ) {
    const settings = this.runner.settings.get(office, employee);
    const revision = createHash("sha256")
      .update(
        canonical([
          "offline-v1",
          office,
          app.spec.id,
          app.hash,
          employee,
          nonce,
          scope,
          settings,
          this.runner.settings.policy(office, employee),
        ]),
      )
      .digest("hex");
    return {
      employee,
      revision,
      model: settings.model,
      effort: settings.effort,
    };
  }
  list(office: Office, apps: App[]) {
    if (!apps.length) return [];
    const scope = this.runner.scope();
    const usage = this.db.prepare(
      "SELECT kind,at FROM package_use WHERE office=? AND id=? AND employee=? AND binding=?",
    );
    const get = this.db.prepare(
      "SELECT revision,tested FROM extension_checks WHERE office=? AND id=? AND employee=?",
    );
    return apps.flatMap((app) =>
      [
        { employee: app.employee, nonce: app.hash, enabled: app.enabled },
        ...app.shares,
      ].map((grant) => {
        const key = this.fingerprint(
          office,
          app,
          grant.employee,
          grant.nonce,
          scope,
        );
        const proof = get.get(office, app.spec.id, grant.employee);
        const use = usage.get(office, app.spec.id, grant.employee, binding(grant.nonce));
        const status = app.suspended
          ? "Disabled"
          : app.paused
            ? "Needs approval"
            : !grant.enabled
              ? "Blocked"
              : !proof
                ? "Needs test"
                : proof.revision !== key.revision
                  ? "Needs retest"
                  : "Tested offline";
        return {
          ...key,
          id: app.spec.id,
          status,
          allowed: grant.enabled,
          lastUse: use ? { kind: String(use.kind), at: Number(use.at) } : undefined,
          tested: proof ? Number(proof.tested) : undefined,
        };
      }),
    );
  }
  private save(office: Office, target: Target, tested: number) {
    this.db
      .prepare(
        "INSERT OR REPLACE INTO extension_checks(office,id,employee,revision,tested) VALUES(?,?,?,?,?)",
      )
      .run(office, target.id, target.employee, target.revision, tested);
  }
  // Called synchronously immediately after consuming the exact one-use test.
  install(office: Office, id: string, tested: number, apply: () => void) {
    this.db.exec("SAVEPOINT tested_install");
    try {
      apply();
      const app = this.registry
        .list(office)
        .installed.find((a) => a.spec.id === id);
      if (!app) throw Error(changed);
      const key = this.fingerprint(
        office,
        app,
        app.employee,
        app.hash,
        this.runner.scope(),
      );
      this.save(office, { ...key, id }, tested);
      this.db.exec("RELEASE tested_install");
    } catch (e) {
      this.db.exec("ROLLBACK TO tested_install; RELEASE tested_install");
      throw e;
    }
  }
  installCatalog(office: Office, input: Record<string,unknown>, ticket: unknown, trials: ExtensionTrials) {
    this.db.exec("SAVEPOINT checklist_catalog");
    try {
      const {changes,tested} = trials.consumeCatalog(office,input,ticket);
      for (const change of changes) {
        this.install(office,change.id,tested,() =>
          this.registry.apply(office,change,undefined,undefined,true));
      }
      this.db.exec("RELEASE checklist_catalog");
    } catch (error) {
      this.db.exec("ROLLBACK TO checklist_catalog; RELEASE checklist_catalog");
      throw error;
    }
  }
  private check(office: Office, target: Target) {
    const app = this.registry
      .list(office)
      .installed.find((a) => a.spec.id === target?.id);
    if (!app || typeof target.employee !== "string") throw Error(changed);
    const grant = this.registry.check(office, target.id, target.employee);
    const key = this.fingerprint(
      office,
      app,
      target.employee,
      grant.nonce,
      this.runner.scope(),
    );
    if (key.revision !== target.revision) throw Error(changed);
    return app;
  }
  async retest(office: Office, target: Target, authorize: () => void) {
    const app = this.check(office, target);
    await offlineFixture(app.spec, app.bundle, app.property);
    authorize();
    this.check(office, target);
    this.save(office, target, this.now());
  }
}
