import { createHash } from "node:crypto";

// Only a random operator reference is accepted. Never inspect provider credentials.
export function hostAccount(value = process.env.COMPANYOS_CODEX_ACCOUNT_REF) {
  return connectionLabel(hostReference(value));
}
export function connectionLabel(reference: string) {
  if (reference === "practice") return "Practice connection";
  if (reference === "host") return "Host connection";
  return "Connection " + reference.slice(0, 16);
}
export function hostReference(value = process.env.COMPANYOS_CODEX_ACCOUNT_REF) {
  if (!value?.trim()) return "host";
  if (
    !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(
      value,
    )
  )
    throw Error(
      "Use a random UUID v4 for COMPANYOS_CODEX_ACCOUNT_REF or leave it unset.",
    );
  return createHash("sha256").update(value.toLowerCase()).digest("hex");
}
function ref(value: string) {
  return createHash("sha256").update(value).digest("hex").slice(0, 16);
}
export function accountReceipt(
  engine: string,
  host: string,
  profile?: { account: string; pool: string },
) {
  if (profile)
    return {
      accountRef: "Practice " + ref(engine + "/" + profile.account),
      quotaPool: "fixture:" + profile.pool,
    };
  return {
    accountRef: engine === "codex" ? host : "Unattributed",
    quotaPool: engine,
  };
}
export function isLocalPool(pool: unknown) {
  return pool === "local" || pool === "ollama" || pool === "lmstudio";
}
export function poolLabel(pool: string) {
  if (pool.startsWith("fixture:")) return "Practice " + ref(pool);
  if (isLocalPool(pool)) return "Local server";
  if (pool === "antigravity") return "Shared Antigravity";
  if (pool === "codex") return "Shared Codex";
  return "Unattributed";
}
