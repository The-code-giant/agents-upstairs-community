import type { Choices } from "../../server/runtime/runSettings";
import type { ManagerLaunchStatus } from "../../server/workspace/managerLaunch";
import { api } from "../api";
import type { Office } from "../contracts";

export const LAUNCH_RECOVERY_KEY = "companyos:manager-launch:v1";
const MAX_RECOVERY_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_CLOCK_SKEW_MS = 60 * 1000;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OFFICE_ID_RE = /^org[a-f0-9]{24}$/;
const MODEL_RE = /^[a-z0-9][a-z0-9.-]{0,79}$/;
const EFFORTS = new Set([
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
  "persistent",
]);
const PRIORITIES = new Set(["low", "normal", "high", "urgent"]);
const FORBIDDEN_KEYS = new Set([
  "password",
  "confirm",
  "key",
  "owner",
  "ownerKey",
  "token",
  "authorization",
  "session",
  "consent",
  "launchConsent",
]);

export type ManagerLaunchDraft = {
  version: 1;
  origin: string;
  requestId: string;
  office: Office | null;
  company: string;
  manager: string;
  goal: string;
  brief: string;
  homepage?: string;
  remember: boolean;
  managerSettings?: Choices;
  specialistSettings?: Choices;
  limit: number;
  disableLimits: boolean;
  ongoing: boolean;
  managerContinuation?: true;
  departments?: true;
  localTools?: true;
  savedAt: number;
};

export type ManagerLaunchRecovery = {
  draft: ManagerLaunchDraft;
  status: Extract<ManagerLaunchStatus, { found: true }>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCleanField(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  return (
    trimmed.length >= 2 &&
    trimmed.length <= 42 &&
    !/\p{C}/u.test(trimmed)
  );
}

function isCleanText(
  value: unknown,
  min: number,
  max: number,
): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  return (
    trimmed.length >= min &&
    trimmed.length <= max &&
    !/\p{C}/u.test(trimmed.replace(/[\r\n\t]/g, " "))
  );
}

function parseChoices(value: unknown): Choices | undefined | null {
  if (value === undefined) return undefined;
  if (!isRecord(value)) return null;
  const allowed = new Set(["model", "effort", "priority"]);
  for (const k of Object.keys(value)) if (!allowed.has(k)) return null;
  const result: Choices = {};
  if (value.model !== undefined) {
    if (typeof value.model !== "string" || !MODEL_RE.test(value.model))
      return null;
    result.model = value.model;
  }
  if (value.effort !== undefined) {
    if (typeof value.effort !== "string" || !EFFORTS.has(value.effort))
      return null;
    result.effort = value.effort as Choices["effort"];
  }
  if (value.priority !== undefined) {
    if (typeof value.priority !== "string" || !PRIORITIES.has(value.priority))
      return null;
    result.priority = value.priority as Choices["priority"];
  }
  return result;
}

export function clearLaunchRecovery() {
  try {
    sessionStorage.removeItem(LAUNCH_RECOVERY_KEY);
  } catch {
    // Ignore storage errors when sessionStorage is unavailable.
  }
}

export function saveLaunchRecovery(
  input: Omit<ManagerLaunchDraft, "version" | "origin" | "savedAt">,
) {
  try {
    const cleanSettings = parseChoices(input.managerSettings);
    const cleanSpecialistSettings = parseChoices(input.specialistSettings);
    if (cleanSettings === null || cleanSpecialistSettings === null) return;
    const record: ManagerLaunchDraft = {
      version: 1,
      origin: window.location.origin,
      requestId: input.requestId,
      office:
        input.office && OFFICE_ID_RE.test(input.office) ? input.office : null,
      company: input.company.trim(),
      manager: input.manager.trim(),
      goal: input.goal.trim(),
      brief: input.brief.trim(),
      ...(input.homepage ? { homepage: input.homepage.trim() } : {}),
      remember: Boolean(input.remember),
      ...(cleanSettings ? { managerSettings: cleanSettings } : {}),
      ...(cleanSpecialistSettings ? { specialistSettings: cleanSpecialistSettings } : {}),
      limit: Math.max(1, Math.min(3, Math.trunc(input.limit))),
      disableLimits: Boolean(input.disableLimits),
      ongoing: Boolean(input.ongoing),
      ...(input.departments ? { departments: true } : {}),
      ...(input.localTools ? { localTools: true } : {}),
      ...(input.ongoing && input.managerContinuation ? { managerContinuation: true } : {}),
      savedAt: Date.now(),
    };
    sessionStorage.setItem(LAUNCH_RECOVERY_KEY, JSON.stringify(record));
  } catch {
    // Ignore storage errors when sessionStorage is unavailable.
  }
}

export function loadLaunchRecovery(): ManagerLaunchDraft | null {
  let raw: string | null = null;
  try {
    raw = sessionStorage.getItem(LAUNCH_RECOVERY_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) throw Error();
    for (const k of Object.keys(parsed)) {
      if (FORBIDDEN_KEYS.has(k)) throw Error();
    }
    const allowed = new Set([
      "version",
      "origin",
      "requestId",
      "office",
      "company",
      "manager",
      "goal",
      "brief",
      "homepage",
      "remember",
      "managerSettings",
      "specialistSettings",
      "limit",
      "disableLimits",
      "ongoing",
      "managerContinuation",
      "departments",
      "localTools",
      "savedAt",
    ]);
    for (const k of Object.keys(parsed)) {
      if (!allowed.has(k)) throw Error();
    }
    if (parsed.version !== 1) throw Error();
    if (parsed.origin !== window.location.origin) throw Error();
    if (typeof parsed.requestId !== "string" || !UUID_RE.test(parsed.requestId))
      throw Error();
    if (
      parsed.office !== null &&
      (typeof parsed.office !== "string" || !OFFICE_ID_RE.test(parsed.office))
    )
      throw Error();
    if (!isCleanField(parsed.company) || !isCleanField(parsed.manager))
      throw Error();
    if (!isCleanText(parsed.goal, 8, 180) || !isCleanText(parsed.brief, 8, 800))
      throw Error();
    if (parsed.homepage !== undefined &&
        (!isCleanText(parsed.homepage, 1, 320) || new URL(parsed.homepage).protocol !== "https:"))
      throw Error();
    if (
      typeof parsed.remember !== "boolean" ||
      typeof parsed.disableLimits !== "boolean" ||
      (parsed.ongoing !== undefined && typeof parsed.ongoing !== "boolean")
    )
      throw Error();
    if (parsed.departments !== undefined && parsed.departments !== true) throw Error();
    if (parsed.localTools !== undefined && parsed.localTools !== true) throw Error();
    if (parsed.managerContinuation !== undefined &&
        (parsed.managerContinuation !== true || parsed.ongoing !== true))
      throw Error();
    if (
      typeof parsed.limit !== "number" ||
      !Number.isInteger(parsed.limit) ||
      parsed.limit < 1 ||
      parsed.limit > 3
    )
      throw Error();
    if (
      typeof parsed.savedAt !== "number" ||
      !Number.isFinite(parsed.savedAt)
    )
      throw Error();
    const age = Date.now() - parsed.savedAt;
    if (age > MAX_RECOVERY_AGE_MS || age < -MAX_CLOCK_SKEW_MS) throw Error();
    const settings = parseChoices(parsed.managerSettings);
    const specialistSettings = parseChoices(parsed.specialistSettings);
    if (settings === null || specialistSettings === null) throw Error();
    return {
      version: 1,
      origin: parsed.origin,
      requestId: parsed.requestId,
      office: parsed.office as Office | null,
      company: parsed.company.trim(),
      manager: parsed.manager.trim(),
      goal: parsed.goal.trim(),
      brief: parsed.brief.trim(),
      ...(parsed.homepage ? { homepage: parsed.homepage } : {}),
      remember: parsed.remember,
      ...(settings ? { managerSettings: settings } : {}),
      ...(specialistSettings ? { specialistSettings } : {}),
      limit: parsed.limit,
      disableLimits: parsed.disableLimits,
      ongoing: parsed.ongoing ?? false,
      ...(parsed.departments ? { departments: true } : {}),
      ...(parsed.localTools ? { localTools: true } : {}),
      ...(parsed.managerContinuation ? { managerContinuation: true } : {}),
      savedAt: parsed.savedAt,
    };
  } catch {
    clearLaunchRecovery();
    return null;
  }
}

export function parseManagerLaunchStatus(
  value: unknown,
): ManagerLaunchStatus | null {
  if (!isRecord(value) || typeof value.found !== "boolean") return null;
  if (!value.found) return { found: false };
  if (
    typeof value.requestId !== "string" ||
    !UUID_RE.test(value.requestId) ||
    typeof value.busy !== "boolean" ||
    typeof value.recoverable !== "boolean" ||
    !Array.isArray(value.hired) ||
    !value.hired.every((name): name is string => typeof name === "string") ||
    (value.error !== null && typeof value.error !== "string") ||
    (value.projectId !== null && typeof value.projectId !== "string")
  )
    return null;

  if (value.stage === "pending") {
    if (
      value.busy !== true ||
      value.id !== null ||
      value.company !== null ||
      value.manager !== null ||
      value.projectId !== null ||
      value.error !== null ||
      value.recoverable !== false
    )
      return null;
    return {
      found: true,
      requestId: value.requestId,
      stage: "pending",
      busy: true,
      id: null,
      company: null,
      manager: null,
      hired: value.hired,
      projectId: null,
      error: null,
      recoverable: false,
    };
  }

  if (
    (value.stage !== "created" &&
      value.stage !== "hired" &&
      value.stage !== "started") ||
    typeof value.id !== "string" ||
    !OFFICE_ID_RE.test(value.id) ||
    typeof value.company !== "string" ||
    typeof value.manager !== "string" ||
    typeof value.limitsOff !== "boolean"
  )
    return null;

  return {
    found: true,
    requestId: value.requestId,
    stage: value.stage,
    busy: value.busy,
    id: value.id as Office,
    company: value.company,
    manager: value.manager,
    hired: value.hired,
    projectId: value.projectId,
    error: value.error,
    limitsOff: value.limitsOff,
    recoverable: value.recoverable,
  };
}

export function matchesLaunchDraft(
  draft: ManagerLaunchDraft,
  status: Extract<ManagerLaunchStatus, { found: true }>,
): boolean {
  if (status.requestId !== draft.requestId) return false;
  if (status.stage === "pending") return status.busy;
  if (draft.office && status.id !== draft.office) return false;
  if (status.company !== draft.company || status.manager !== draft.manager)
    return false;
  return true;
}

export type LookupOutcome =
  | { kind: "ok"; status: ManagerLaunchStatus }
  | { kind: "locked" }
  | { kind: "invalid" }
  | { kind: "error" };

export async function fetchManagerLaunchStatus(
  requestId: string,
  signal?: AbortSignal,
): Promise<LookupOutcome> {
  if (!UUID_RE.test(requestId)) return { kind: "invalid" };
  try {
    const res = await api("/api/setup/manager-launch/" + requestId, { signal });
    if (res.status === 401) return { kind: "locked" };
    if (res.status === 400 || res.status === 404) return { kind: "invalid" };
    if (!res.ok) return { kind: "error" };
    const parsed = parseManagerLaunchStatus(await res.json());
    if (!parsed) return { kind: "invalid" };
    return { kind: "ok", status: parsed };
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError")
      return { kind: "error" };
    return { kind: "error" };
  }
}
