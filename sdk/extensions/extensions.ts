import type { Office } from "../../src/contracts.ts";
import {
  Registry,
  type Manifest,
  type Descriptor,
} from "../../server/extensions/extensions.ts";
import { type Bundle, inspect } from "../../server/extensions/publish.ts";
import { Lab } from "../../server/lab.ts";
import { Staff } from "../../server/team/staff.ts";

type Package = { spec: Manifest } | { bundle: Bundle };
type Receipt = { id: string; hash: string; shareDigest?: string };
export type ExtensionChange =
  | (Package & {
      kind: "install";
      employee: string;
      trusted?: string;
      property?: string;
      descriptor?: Descriptor;
    })
  | (Package & {
      kind: "upgrade";
      shareDigest?: string;
      hash: string;
      property?: string;
      descriptor?: Descriptor;
    })
  | (Receipt & { kind: "configure"; property: string; confirm: true })
  | (Receipt & { kind: "approve" | "rollback" | "suspend" | "resume" })
  | (Receipt & { kind: "remove"; retain?: boolean; archive?: string | null })
  | { kind: "purge"; id: string; receipt: string };
export function extensionClient(registry: Registry, office: Office) {
  return {
    list: () => registry.list(office),
    apply: (change: ExtensionChange) => registry.apply(office, change),
  };
}
export function simulate(pkg: Package) {
  const lab = new Lab(":memory:");
  try {
    const staff = new Staff(lab.db);
    const registry = new Registry(lab.db, staff);
    const client = extensionClient(registry, "studio");
    const employee = "studio-researcher";
    const coworker = staff
      .apply("studio", {
        kind: "ownerHire",
        role: "Researcher",
        name: "Alex Fixture",
      })
      .employees.at(-1)!.id;
    const cloudEmployee = "cloud-researcher";
    if (
      coworker === employee ||
      !staff.authorized("studio", employee) ||
      !staff.authorized("studio", coworker) ||
      !staff.authorized("cloud", cloudEmployee)
    )
      throw Error("Simulation fixture unavailable");
    const spec = "bundle" in pkg ? inspect(pkg.bundle) : pkg.spec;
    const { id } = spec;
    const expectedProperty =
      spec.permission === "analytics.summary" ? "123" : undefined;
    const expectedPublisher = "bundle" in pkg ? pkg.bundle.publisher : undefined;
    const fails = (fn: () => unknown, message: string) => {
      try {
        fn();
        return false;
      } catch (err) {
        return err instanceof Error && err.message === message;
      }
    };
    const denied = (fn: () => unknown) =>
      fails(fn, "Missing extension grant");
    const entry = client.apply({
      ...pkg,
      kind: "install",
      employee,
      trusted: expectedPublisher,
      property: expectedProperty,
    }).installed[0];
    const before = registry.check("studio", id, employee);
    const authorized =
      before.id === id &&
      before.version === spec.version &&
      before.permission === spec.permission &&
      before.publisher === expectedPublisher &&
      before.property === expectedProperty &&
      before.nonce === entry.hash;
    const wrongCoworkerDenied = denied(() =>
      registry.check("studio", id, coworker),
    );
    const otherOfficeDenied =
      denied(() => registry.check("cloud", id, cloudEmployee)) &&
      denied(() => registry.check("cloud", id, employee));
    const pause = client.apply({ kind: "suspend", id, hash: entry.hash })
      .installed[0];
    const suspendedDenied = denied(() =>
      registry.check("studio", id, employee),
    );
    const resume = client.apply({ kind: "resume", id, hash: pause.hash })
      .installed[0];
    const staleSuspendRejected = fails(
      () => client.apply({ kind: "suspend", id, hash: entry.hash }),
      "Installation changed",
    );
    const after = registry.check("studio", id, employee);
    const resumedFreshNonce =
      staleSuspendRejected &&
      after.id === id &&
      after.version === spec.version &&
      after.permission === spec.permission &&
      after.publisher === expectedPublisher &&
      after.property === expectedProperty &&
      after.nonce === resume.hash &&
      after.nonce !== before.nonce &&
      after.nonce !== pause.hash;
    const removed = client.apply({ kind: "remove", id, hash: resume.hash });
    const removedDenied = denied(() => registry.check("studio", id, employee));
    const checks = {
      authorized,
      wrongCoworkerDenied,
      otherOfficeDenied,
      suspendedDenied,
      resumedFreshNonce,
      removedDenied,
    };
    if (
      !entry.enabled ||
      pause.enabled ||
      pause.hash === entry.hash ||
      !resume.enabled ||
      resume.hash === entry.hash ||
      resume.hash === pause.hash ||
      !staleSuspendRejected ||
      removed.installed.length ||
      !Object.values(checks).every(Boolean)
    )
      throw Error("Lifecycle failure");
    return {
      simulation: true,
      trust: "temporary fixture only",
      descriptor: entry.descriptor,
      steps: ["installed", "suspended", "resumed", "removed"],
      checks,
    };
  } finally {
    lab.db.close();
  }
}
