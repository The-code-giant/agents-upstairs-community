import {cadenceFields,readCadence,type DraftCadence} from "../reports/draftCadence.ts";
import {samples} from "../../src/team/roleGuide.ts";
export const COMPANY_DRAFT_FORMAT = "companyos.company-draft/1" as const;

export const COMPANY_DRAFT_LIMITS = {
  maxBytes: 64 * 1024,
  maxDepth: 4,
  maxNodes: 4000,
  maxDepartments: 64,
  maxRoles: 64,
  maxSkillsPerRole: 16,
  maxSteps: 64,
  maxAfterPerStep: 16,
  maxDuties: 128,
  minIdLength: 2,
  maxIdLength: 48,
  maxDepartmentLength: 60,
  maxNameLength: 80,
  maxObjectiveLength: 300,
  maxUnitLength: 32,
  maxSampleValue: 1_000_000_000,
} as const;

export type CompanyDraftRole = {
  id: string;
  name: string;
  department: string;
  reportsTo: string | null;
  skills: string[];
  template?: string;
  departmentLead?: true;
  unassigned?: true;
};

export type CompanyDraftSample = {
  id: string;
  synthetic: true;
  unit: string;
  february: number;
  march: number;
};

export type CompanyDraftStep = {
  id: string;
  owner: string;
  after: string[];
};

export type CompanyDraftDuty = {
  owner: string;
  trigger: string;
  enabled: false;
} & Partial<DraftCadence>;

export type CompanyDraft = {
  format: typeof COMPANY_DRAFT_FORMAT;
  id: string;
  version: string;
  name: string;
  departments: string[];
  roles: CompanyDraftRole[];
  objective: string;
  sample?: CompanyDraftSample;
  steps: CompanyDraftStep[];
  duties?: CompanyDraftDuty[];
  grants: [];
  connections: [];
  mode: "draft";
};

export type CompanyDraftComparison =
  | {
      comparable: true;
      unit: string;
      baseline: number;
      current: number;
      delta: number;
      percentChange: number;
      summary: string;
    }
  | {
      comparable: false;
      unit: string;
      baseline: number;
      current: number;
      summary: "No comparable baseline";
    };

export type CompanyDraftSkillPreview = {
  id: string;
  requestedBy: string[];
  status: "available" | "needs-setup";
  label: "Available" | "Needs setup";
  manualAlternative?: string;
};

export type CompanyDraftPreviewOptions = {
  source?: "builtin" | "import";
  availableSkills?: Iterable<string>;
};

export type CompanyDraftPreview = {
  id: string;
  version: string;
  name: string;
  mode: "draft";
  digest: string;
  source: "builtin" | "import";
  trust: "builtin-sample" | "unverified-draft";
  estimatedSeats: number;
  departments: Array<{
    name: string;
    seats: number;
    roleIds: string[];
  }>;
  leaders: string[];
  stepOrder: string[];
  skills: CompanyDraftSkillPreview[];
  missingSkills: string[];
  inactiveDuties: number;
  grantsCount: 0;
  connectionsCount: 0;
  activeWorkers: 0;
  sampleComparison?: CompanyDraftComparison;
};

export const sampleDraft: CompanyDraft = {
  format: "companyos.company-draft/1",
  id: "juniper-studio",
  version: "1.0.0",
  name: "Juniper Studio",
  departments: ["Leadership", "Insights", "Creative"],
  roles: [
    {
      id: "ceo",
      name: "Ashil",
      department: "Leadership",
      reportsTo: null,
      skills: ["coordination"],
    },
    {
      id: "analyst",
      name: "Maya Chen",
      department: "Insights",
      reportsTo: "ceo",
      skills: ["traffic-analysis"],
    },
    {
      id: "designer",
      name: "Leo Park",
      department: "Creative",
      reportsTo: "ceo",
      skills: ["design-review"],
    },
    {
      id: "researcher",
      name: "Sam",
      department: "Insights",
      reportsTo: "analyst",
      skills: ["source-checks"],
    },
  ],
  objective:
    "Produce an internal website audit with a sourced month-over-month comparison.",
  sample: {
    id: "march-fixture",
    synthetic: true,
    unit: "visits",
    february: 1000,
    march: 1120,
  },
  steps: [
    {
      id: "design",
      owner: "designer",
      after: [],
    },
    {
      id: "verify",
      owner: "researcher",
      after: [],
    },
    {
      id: "compare",
      owner: "analyst",
      after: ["verify"],
    },
    {
      id: "review",
      owner: "ceo",
      after: ["compare", "design"],
    },
  ],
  duties: [
    {
      owner: "analyst",
      trigger: "report-arrived",
      enabled: false,
    },
  ],
  grants: [],
  connections: [],
  mode: "draft",
};

const ROOT_REQUIRED_KEYS = [
  "format",
  "id",
  "version",
  "name",
  "departments",
  "roles",
  "objective",
  "steps",
  "grants",
  "connections",
  "mode",
] as const;

const ROOT_OPTIONAL_KEYS = ["sample", "duties"] as const;
const ROLE_OPTIONS=["template","departmentLead","unassigned"] as const;
const ROLE_KEYS = ["id", "name", "department", "reportsTo", "skills"] as const;
const SAMPLE_KEYS = ["id", "synthetic", "unit", "february", "march"] as const;
const STEP_KEYS = ["id", "owner", "after"] as const;
const DUTY_KEYS = ["owner", "trigger", "enabled"] as const;

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const SLUG_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const VERSION_RE = /^(?:0|[1-9]\d{0,3})\.(?:0|[1-9]\d{0,3})\.(?:0|[1-9]\d{0,3})$/;

// Reject control characters, bidi controls, zero-width/invisible marks, non-ASCII whitespace, and lone surrogates.
const UNSAFE_CHARS_RE =
  /[\x00-\x1f\x7f-\x9f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/;
const NON_SPACE_WHITESPACE_RE = /[^\S ]/;

// Executable content patterns (scripts, markup, templates, shell invocations, JS eval/import).
const EXECUTABLE_PATTERNS: readonly RegExp[] = [
  /[<>`]/,
  /\$\{|\$\(/,
  /\{\{[\s\S]*?\}\}/,
  /#!/,
  /\b(?:javascript|vbscript|data|blob)\s*:/i,
  /\b(?:eval|Function|setTimeout|setInterval|require|import)\s*\(/,
  /\b(?:child_process|execSync|spawnSync|powershell|cmd\.exe)\b/i,
  /(?:\|\s*(?:ba)?sh\b|&&\s*(?:rm|curl|wget|sh|bash|node|python)\b)/i,
];

// External URLs, bare domains, and contact addresses.
const URL_OR_CONTACT_PATTERNS: readonly RegExp[] = [
  /\b[a-z][a-z0-9+.-]*:\/\//i,
  /(?:^|\s)\/\/[a-z0-9.-]+/i,
  /\bwww\.[a-z0-9-]+(?:\.[a-z0-9-]+)+/i,
  /\b[a-z0-9-]+\.(?:com|org|net|io|ai|app|dev|co|gov|edu|xyz|sh|invalid)(?:\/|\b)/i,
  /\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b/i,
];

// Embedded filesystem paths (POSIX absolute, relative traversal, home paths, Windows drives, UNC paths).
const EMBEDDED_PATH_PATTERNS: readonly RegExp[] = [
  /(?:^|[\s"'(\[])\.\.(?:\/|\\)/,
  /(?:\/|\\)\.\.(?:$|[\s"')\]\/\\])/,
  /(?:^|\s)~\/[^\s]*/,
  /(?:^|\s)\.\/[a-z0-9._-]+/i,
  /(?:^|\s)\/[a-z0-9._-]+\/[a-z0-9._-]+/i,
  /(?:^|\s)\/(?:etc|tmp|var|usr|bin|sbin|home|root|proc|dev|opt|Volumes|Library|Applications|Users)(?:\/|\b)/i,
  /\b[a-z]:\\/i,
  /\\\\[a-z0-9._-]+\\/i,
];

// Secret and credential patterns.
const SECRET_PATTERNS: readonly RegExp[] = [
  /-----\s*BEGIN\b[\sA-Z]*PRIVATE\s+KEY/i,
  /\b(?:sk|pk|rk|api|tok|key)[_-](?:live|test|proj|ant|admin)?[_-]?[a-z0-9_-]{16,}\b/i,
  /\bgh[pousr]_[a-z0-9]{20,}\b/i,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{35}\b/,
  /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/,
  /\bcrm_[a-zA-Z0-9_-]{20,}\b/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
  /\b(?:bearer|basic)\s+[a-z0-9._~+/=-]{16,}\b/i,
  /\b(?:api[_-]?key|secret|password|passwd|token|private[_-]?key|access[_-]?key|client[_-]?secret)\s*[:=]\s*["']?[^\s"']{6,}/i,
];

function hasLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next < 0xdc00 || next > 0xdfff) return true;
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function utf8Bytes(text: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < text.length; i++) {
    let cp = text.charCodeAt(i);
    if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < text.length) {
      const low = text.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        cp = 0x10000 + ((cp - 0xd800) << 10) + (low - 0xdc00);
        i++;
      }
    }
    if (cp < 0x80) {
      out.push(cp);
    } else if (cp < 0x800) {
      out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    } else if (cp < 0x10000) {
      out.push(
        0xe0 | (cp >> 12),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f),
      );
    } else {
      out.push(
        0xf0 | (cp >> 18),
        0x80 | ((cp >> 12) & 0x3f),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f),
      );
    }
  }
  return new Uint8Array(out);
}

const SHA256_H0 = new Uint32Array(8);
const SHA256_K = new Uint32Array(64);
{
  let count = 0;
  for (let n = 2; count < 64; n++) {
    let prime = true;
    for (let d = 2; d * d <= n; d++) {
      if (n % d === 0) {
        prime = false;
        break;
      }
    }
    if (!prime) continue;
    if (count < 8) {
      SHA256_H0[count] = Math.floor((Math.sqrt(n) % 1) * 0x100000000) >>> 0;
    }
    SHA256_K[count] = Math.floor((Math.cbrt(n) % 1) * 0x100000000) >>> 0;
    count++;
  }
}

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

function sha256Hex(text: string): string {
  const bytes = utf8Bytes(text);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = SHA256_H0[0];
  let h1 = SHA256_H0[1];
  let h2 = SHA256_H0[2];
  let h3 = SHA256_H0[3];
  let h4 = SHA256_H0[4];
  let h5 = SHA256_H0[5];
  let h6 = SHA256_H0[6];
  let h7 = SHA256_H0[7];

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const w15 = w[i - 15];
      const w2 = w[i - 2];
      const s0 = rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3);
      const s1 = rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) | 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) | 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) | 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) | 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((n) => n.toString(16).padStart(8, "0"))
    .join("");
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function assertBoundedShape(input: unknown): void {
  let nodes = 0;
  let approxBytes = 0;
  const ancestors = new Set<object>();

  function visit(value: unknown, depth: number): void {
    nodes++;
    if (nodes > COMPANY_DRAFT_LIMITS.maxNodes) {
      throw new Error("Draft exceeds maximum node count");
    }
    if (depth > COMPANY_DRAFT_LIMITS.maxDepth) {
      throw new Error("Draft exceeds maximum nesting depth");
    }
    if (typeof value === "string") {
      approxBytes += value.length * 3 + 2;
      if (approxBytes > COMPANY_DRAFT_LIMITS.maxBytes * 3) {
        throw new Error("Draft exceeds maximum byte size");
      }
      return;
    }
    if (
      value === null ||
      value === undefined ||
      typeof value === "boolean" ||
      typeof value === "number"
    ) {
      approxBytes += 16;
      return;
    }
    if (typeof value !== "object") {
      throw new Error("Draft contains unsupported non-data value");
    }
    if (ancestors.has(value)) {
      throw new Error("Draft contains cyclic object reference");
    }
    ancestors.add(value);
    if (Array.isArray(value)) {
      if (
        Object.getOwnPropertySymbols(value).length > 0 ||
        Object.getOwnPropertyNames(value).length !== value.length + 1
      ) {
        throw new Error("Draft arrays cannot contain extra or sparse properties");
      }
      for (let i = 0; i < value.length; i++) {
        if (!(i in value)) {
          throw new Error("Draft arrays cannot be sparse");
        }
        visit(value[i], depth + 1);
      }
    } else if (isPlainObject(value)) {
      if (Object.getOwnPropertySymbols(value).length > 0) {
        throw new Error("Draft objects cannot contain symbol keys");
      }
      for (const key of Object.getOwnPropertyNames(value)) {
        const desc = Object.getOwnPropertyDescriptor(value, key);
        if (
          !desc ||
          !desc.enumerable ||
          typeof desc.get === "function" ||
          typeof desc.set === "function"
        ) {
          throw new Error(`Draft field "${key}" must be an enumerable data property`);
        }
        approxBytes += key.length * 3 + 4;
        visit(desc.value, depth + 1);
      }
    } else {
      throw new Error("Draft must use plain JSON objects and arrays only");
    }
    ancestors.delete(value);
  }

  visit(input, 0);
}

function assertClosedObject(
  value: unknown,
  label: string,
  required: readonly string[],
  optional: readonly string[] = [],
): Record<string, unknown> {
  if (!isPlainObject(value)) {
    throw new Error(`${label} must be a plain object`);
  }
  if (Object.getOwnPropertySymbols(value).length > 0) {
    throw new Error(`${label} cannot contain symbol keys`);
  }
  const allowed = new Set<string>([...required, ...optional]);
  for (const key of Object.getOwnPropertyNames(value)) {
    const desc = Object.getOwnPropertyDescriptor(value, key);
    if (
      !desc ||
      !desc.enumerable ||
      typeof desc.get === "function" ||
      typeof desc.set === "function"
    ) {
      throw new Error(`${label}.${key} must be an enumerable data property`);
    }
    if (FORBIDDEN_KEYS.has(key)) {
      throw new Error(`${label} contains forbidden key: ${key}`);
    }
    if (!allowed.has(key)) {
      if (label === "draft" && key === "requiredFeatures") {
        throw new Error("Unknown required features are not supported");
      }
      throw new Error(`${label} contains unknown field: ${key}`);
    }
  }
  for (const key of required) {
    if (
      !Object.prototype.hasOwnProperty.call(value, key) ||
      value[key] === undefined
    ) {
      throw new Error(`${label} is missing required field: ${key}`);
    }
  }
  return value;
}

function assertCleanArray(
  value: unknown,
  label: string,
  minLength: number,
  maxLength: number,
): unknown[] {
  if (!Array.isArray(value)) {
    throw new Error(`${label} must be an array`);
  }
  if (
    Object.getOwnPropertySymbols(value).length > 0 ||
    Object.getOwnPropertyNames(value).length !== value.length + 1
  ) {
    throw new Error(`${label} cannot contain extra properties`);
  }
  if (value.length < minLength || value.length > maxLength) {
    throw new Error(
      `${label} must contain between ${minLength} and ${maxLength} items`,
    );
  }
  for (let i = 0; i < value.length; i++) {
    if (!(i in value)) {
      throw new Error(`${label} cannot be sparse`);
    }
  }
  return value;
}

function assertSlug(value: unknown, label: string): string {
  if (typeof value !== "string") {
    throw new Error(`${label} must be a string`);
  }
  if (
    value.length < COMPANY_DRAFT_LIMITS.minIdLength ||
    value.length > COMPANY_DRAFT_LIMITS.maxIdLength
  ) {
    throw new Error(
      `${label} length must be between ${COMPANY_DRAFT_LIMITS.minIdLength} and ${COMPANY_DRAFT_LIMITS.maxIdLength}`,
    );
  }
  if (!SLUG_RE.test(value)) {
    throw new Error(
      `${label} must be a lowercase kebab-case identifier (got "${value}")`,
    );
  }
  return value;
}

function assertSafeText(
  value: unknown,
  label: string,
  maxLength: number,
): string {
  if (typeof value !== "string") {
    throw new Error(`${label} must be a string`);
  }
  if (value.length < 1 || value.length > maxLength) {
    throw new Error(`${label} length must be between 1 and ${maxLength}`);
  }
  if (hasLoneSurrogate(value)) {
    throw new Error(`${label} contains invalid Unicode surrogate`);
  }
  if (value !== value.trim()) {
    throw new Error(`${label} cannot have leading or trailing whitespace`);
  }
  if (value !== value.normalize("NFC") || value !== value.normalize("NFKC")) {
    throw new Error(`${label} contains ambiguous Unicode normalization`);
  }
  if (UNSAFE_CHARS_RE.test(value) || NON_SPACE_WHITESPACE_RE.test(value)) {
    throw new Error(`${label} contains disallowed control or invisible characters`);
  }
  if (/ {2,}/.test(value)) {
    throw new Error(`${label} contains ambiguous repeated whitespace`);
  }
  for (const pattern of EXECUTABLE_PATTERNS) {
    if (pattern.test(value)) {
      throw new Error(`${label} contains disallowed executable content`);
    }
  }
  for (const pattern of EMBEDDED_PATH_PATTERNS) {
    if (pattern.test(value)) {
      throw new Error(`${label} cannot contain embedded file paths`);
    }
  }
  for (const pattern of URL_OR_CONTACT_PATTERNS) {
    if (pattern.test(value)) {
      throw new Error(`${label} cannot contain external URLs or contact details`);
    }
  }
  for (const pattern of SECRET_PATTERNS) {
    if (pattern.test(value)) {
      throw new Error(`${label} appears to contain a secret or credential`);
    }
  }
  return value;
}

function assertSampleMetric(value: unknown, label: string): number {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    Object.is(value, -0) ||
    value < 0
  ) {
    throw new Error(`${label} must be a finite non-negative number`);
  }
  if (value > COMPANY_DRAFT_LIMITS.maxSampleValue) {
    throw new Error(
      `${label} must be between 0 and ${COMPANY_DRAFT_LIMITS.maxSampleValue}`,
    );
  }
  return value;
}

function parseSample(raw: unknown): CompanyDraftSample {
  const obj = assertClosedObject(raw, "sample", SAMPLE_KEYS);
  const id = assertSlug(obj.id, "sample.id");
  if (obj.synthetic !== true) {
    throw new Error("sample.synthetic must be true");
  }
  const unit = assertSafeText(
    obj.unit,
    "sample.unit",
    COMPANY_DRAFT_LIMITS.maxUnitLength,
  );
  const february = assertSampleMetric(obj.february, "sample.february");
  const march = assertSampleMetric(obj.march, "sample.march");
  return { id, synthetic: true, unit, february, march };
}

function assertAcyclicReporting(roles: readonly CompanyDraftRole[]): void {
  const reportsTo = new Map<string, string | null>();
  for (const role of roles) {
    reportsTo.set(role.id, role.reportsTo);
  }
  const state = new Map<string, 1 | 2>();
  for (const role of roles) {
    if (state.get(role.id) === 2) continue;
    const trail: string[] = [];
    let current: string | null = role.id;
    while (current !== null) {
      const mark = state.get(current);
      if (mark === 1) {
        throw new Error(`Reporting cycle detected involving role "${current}"`);
      }
      if (mark === 2) break;
      state.set(current, 1);
      trail.push(current);
      current = reportsTo.get(current) ?? null;
    }
    for (const id of trail) {
      state.set(id, 2);
    }
  }
}

function computeStepOrder(steps: readonly CompanyDraftStep[]): string[] {
  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const step of steps) {
    inDegree.set(step.id, step.after.length);
    dependents.set(step.id, []);
  }
  for (const step of steps) {
    for (const dep of step.after) {
      dependents.get(dep)!.push(step.id);
    }
  }

  const queue: string[] = [];
  for (const step of steps) {
    if (inDegree.get(step.id) === 0) {
      queue.push(step.id);
    }
  }

  const order: string[] = [];
  for (let head = 0; head < queue.length; head++) {
    const id = queue[head];
    order.push(id);
    for (const next of dependents.get(id)!) {
      const remaining = inDegree.get(next)! - 1;
      inDegree.set(next, remaining);
      if (remaining === 0) {
        queue.push(next);
      }
    }
  }

  if (order.length !== steps.length) {
    throw new Error("Step dependency cycle detected");
  }
  return order;
}

export function canonicalCompanyDraft(draft: CompanyDraft): string {
  return JSON.stringify(draft, (_, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, value[key]]),
        )
      : value,
  );
}

export function companyDraftDigest(draft: CompanyDraft): string {
  return sha256Hex(canonicalCompanyDraft(parseCompanyDraft(draft)));
}

export function parseCompanyDraft(input: unknown): CompanyDraft {
  assertBoundedShape(input);
  const root = assertClosedObject(
    input,
    "draft",
    ROOT_REQUIRED_KEYS,
    ROOT_OPTIONAL_KEYS,
  );

  if (root.format !== COMPANY_DRAFT_FORMAT) {
    throw new Error(`Unsupported draft format (expected "${COMPANY_DRAFT_FORMAT}")`);
  }
  const id = assertSlug(root.id, "draft.id");
  if (typeof root.version !== "string" || !VERSION_RE.test(root.version)) {
    throw new Error("draft.version must be a valid semantic version (e.g. 1.0.0)");
  }
  const version = root.version;
  const name = assertSafeText(
    root.name,
    "draft.name",
    COMPANY_DRAFT_LIMITS.maxNameLength,
  );

  const rawDepartments = assertCleanArray(
    root.departments,
    "draft.departments",
    1,
    COMPANY_DRAFT_LIMITS.maxDepartments,
  );
  const departments: string[] = [];
  const departmentExact = new Set<string>();
  const departmentFolded = new Set<string>();
  for (let i = 0; i < rawDepartments.length; i++) {
    const dept = assertSafeText(
      rawDepartments[i],
      `draft.departments[${i}]`,
      COMPANY_DRAFT_LIMITS.maxDepartmentLength,
    );
    const folded = dept.toLowerCase();
    if (departmentExact.has(dept) || departmentFolded.has(folded)) {
      throw new Error(`Duplicate department label: "${dept}"`);
    }
    departmentExact.add(dept);
    departmentFolded.add(folded);
    departments.push(dept);
  }

  const rawRoles = assertCleanArray(
    root.roles,
    "draft.roles",
    1,
    COMPANY_DRAFT_LIMITS.maxRoles,
  );
  const leads=new Set<string>();
  const roles: CompanyDraftRole[] = [];
  const roleIds = new Set<string>();
  for (let i = 0; i < rawRoles.length; i++) {
    const rawRole = assertClosedObject(
      rawRoles[i],
      `draft.roles[${i}]`,
      ROLE_KEYS, ROLE_OPTIONS,
    );
    const roleId = assertSlug(rawRole.id, `draft.roles[${i}].id`);
    if (roleIds.has(roleId)) {
      throw new Error(`Duplicate role id: "${roleId}"`);
    }
    roleIds.add(roleId);

    const roleName = assertSafeText(
      rawRole.name,
      `draft.roles[${i}].name`,
      COMPANY_DRAFT_LIMITS.maxNameLength,
    );
    const department = assertSafeText(
      rawRole.department,
      `draft.roles[${i}].department`,
      COMPANY_DRAFT_LIMITS.maxDepartmentLength,
    );
    if (!departmentExact.has(department)) {
      throw new Error(
        `Role "${roleId}" references unknown department "${department}"`,
      );
    }

    let reportsTo: string | null;
    if (rawRole.reportsTo === null) {
      reportsTo = null;
    } else {
      reportsTo = assertSlug(rawRole.reportsTo, `draft.roles[${i}].reportsTo`);
      if (reportsTo === roleId) {
        throw new Error(`Role "${roleId}" cannot report to itself`);
      }
    }

    const rawSkills = assertCleanArray(
      rawRole.skills,
      `draft.roles[${i}].skills`,
      0,
      COMPANY_DRAFT_LIMITS.maxSkillsPerRole,
    );
    const skills: string[] = [];
    const seenSkills = new Set<string>();
    for (let j = 0; j < rawSkills.length; j++) {
      const skill = assertSlug(
        rawSkills[j],
        `draft.roles[${i}].skills[${j}]`,
      );
      if (seenSkills.has(skill)) {
        throw new Error(`Role "${roleId}" has duplicate skill request "${skill}"`);
      }
      seenSkills.add(skill);
      skills.push(skill);
    }

    if ("template" in rawRole && (typeof rawRole.template!=="string" || !Object.hasOwn(samples,rawRole.template) || !reportsTo)) throw Error("Choose a public employee template.");
    if("unassigned" in rawRole && (rawRole.unassigned!==true || department!=="Unassigned"))throw Error("Check the unassigned department.");
    if("departmentLead" in rawRole){
      if(rawRole.departmentLead!==true || !reportsTo || rawRole.unassigned || leads.has(department))throw Error("Choose one member as department lead.");
      leads.add(department);
    }
    roles.push({
      ...(typeof rawRole.template==="string"?{template:rawRole.template}:{}),
      ...(rawRole.departmentLead?{departmentLead:true}:{}),
      ...(rawRole.unassigned?{unassigned:true}:{}),
      id: roleId,
      name: roleName,
      department,
      reportsTo,
      skills,
    });
  }

  for (const role of roles) {
    if (role.reportsTo !== null && !roleIds.has(role.reportsTo)) {
      throw new Error(
        `Role "${role.id}" reportsTo unknown role "${role.reportsTo}"`,
      );
    }
  }
  assertAcyclicReporting(roles);

  const objective = assertSafeText(
    root.objective,
    "draft.objective",
    COMPANY_DRAFT_LIMITS.maxObjectiveLength,
  );

  const hasSample =
    Object.prototype.hasOwnProperty.call(root, "sample") &&
    root.sample !== undefined;
  const sample = hasSample ? parseSample(root.sample) : undefined;

  const rawSteps = assertCleanArray(
    root.steps,
    "draft.steps",
    1,
    COMPANY_DRAFT_LIMITS.maxSteps,
  );
  const steps: CompanyDraftStep[] = [];
  const stepIds = new Set<string>();
  for (let i = 0; i < rawSteps.length; i++) {
    const rawStep = assertClosedObject(
      rawSteps[i],
      `draft.steps[${i}]`,
      STEP_KEYS,
    );
    const stepId = assertSlug(rawStep.id, `draft.steps[${i}].id`);
    if (stepIds.has(stepId)) {
      throw new Error(`Duplicate step id: "${stepId}"`);
    }
    stepIds.add(stepId);

    const owner = assertSlug(rawStep.owner, `draft.steps[${i}].owner`);
    if (!roleIds.has(owner)) {
      throw new Error(`Step "${stepId}" references unknown owner "${owner}"`);
    }

    const rawAfter = assertCleanArray(
      rawStep.after,
      `draft.steps[${i}].after`,
      0,
      COMPANY_DRAFT_LIMITS.maxAfterPerStep,
    );
    const after: string[] = [];
    const seenAfter = new Set<string>();
    for (let j = 0; j < rawAfter.length; j++) {
      const dep = assertSlug(rawAfter[j], `draft.steps[${i}].after[${j}]`);
      if (dep === stepId) {
        throw new Error(`Step "${stepId}" cannot depend on itself`);
      }
      if (seenAfter.has(dep)) {
        throw new Error(`Step "${stepId}" has duplicate dependency "${dep}"`);
      }
      seenAfter.add(dep);
      after.push(dep);
    }

    steps.push({ id: stepId, owner, after });
  }

  for (const step of steps) {
    for (const dep of step.after) {
      if (!stepIds.has(dep)) {
        throw new Error(`Step "${step.id}" depends on unknown step "${dep}"`);
      }
    }
  }
  computeStepOrder(steps);

  const hasDuties =
    Object.prototype.hasOwnProperty.call(root, "duties") &&
    root.duties !== undefined;
  let duties: CompanyDraftDuty[] | undefined;
  if (hasDuties) {
    const rawDuties = assertCleanArray(
      root.duties,
      "draft.duties",
      0,
      COMPANY_DRAFT_LIMITS.maxDuties,
    );
    duties = [];
    const seenDuties = new Set<string>();
    for (let i = 0; i < rawDuties.length; i++) {
      const rawDuty = assertClosedObject(
        rawDuties[i],
        `draft.duties[${i}]`,
        DUTY_KEYS, cadenceFields,
      );
      const owner = assertSlug(rawDuty.owner, `draft.duties[${i}].owner`);
      if (!roleIds.has(owner)) {
        throw new Error(`Duty ${i} references unknown owner "${owner}"`);
      }
      const trigger = assertSlug(rawDuty.trigger, `draft.duties[${i}].trigger`);
      if (rawDuty.enabled !== false) {
        throw new Error(`Duty "${trigger}" must be inactive (enabled: false)`);
      }
      const key = `${owner}:${trigger}`;
      if (seenDuties.has(key)) {
        throw new Error(`Duplicate duty "${trigger}" for owner "${owner}"`);
      }
      seenDuties.add(key);
      duties.push({ owner, trigger, enabled: false, ...readCadence(rawDuty) });
    }
  }

  const grants = assertCleanArray(root.grants, "draft.grants", 0, 0);
  const connections = assertCleanArray(
    root.connections,
    "draft.connections",
    0,
    0,
  );
  if (grants.length !== 0 || connections.length !== 0) {
    throw new Error("Draft grants and connections must be empty");
  }

  if (root.mode !== "draft") {
    throw new Error('draft.mode must be "draft"');
  }

  const validated: CompanyDraft = {
    format: COMPANY_DRAFT_FORMAT,
    id,
    version,
    name,
    departments,
    roles,
    objective,
    ...(sample !== undefined ? { sample } : {}),
    steps,
    ...(duties !== undefined ? { duties } : {}),
    grants: [],
    connections: [],
    mode: "draft",
  };

  if (utf8Bytes(JSON.stringify(validated)).length > COMPANY_DRAFT_LIMITS.maxBytes) {
    throw new Error("Draft exceeds maximum serialized byte size");
  }

  return validated;
}

function pickOwn(
  source: Record<string, unknown>,
  keys: readonly string[],
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    const desc = Object.getOwnPropertyDescriptor(source, key);
    if (!desc) continue;
    if (
      !desc.enumerable ||
      typeof desc.get === "function" ||
      typeof desc.set === "function"
    ) {
      throw new Error(`Export field "${key}" must be an enumerable data property`);
    }
    if (desc.value !== undefined) {
      out[key] = desc.value;
    }
  }
  return out;
}

export function exportCompanyDraft(input: unknown): CompanyDraft {
  if (!isPlainObject(input)) {
    throw new Error("Export source must be a plain object");
  }
  const rebuilt: Record<string, unknown> = pickOwn(input, [
    "format",
    "id",
    "version",
    "name",
    "departments",
    "objective",
  ]);
  if (Object.prototype.hasOwnProperty.call(input, "roles")) {
    rebuilt.roles = Array.isArray(input.roles)
      ? input.roles.map((role) =>
          isPlainObject(role) ? pickOwn(role, [...ROLE_KEYS,...ROLE_OPTIONS]) : role,
        )
      : input.roles;
  }
  if (
    Object.prototype.hasOwnProperty.call(input, "sample") &&
    input.sample !== undefined
  ) {
    rebuilt.sample = isPlainObject(input.sample)
      ? pickOwn(input.sample, SAMPLE_KEYS)
      : input.sample;
  }
  if (Object.prototype.hasOwnProperty.call(input, "steps")) {
    rebuilt.steps = Array.isArray(input.steps)
      ? input.steps.map((step) =>
          isPlainObject(step) ? pickOwn(step, STEP_KEYS) : step,
        )
      : input.steps;
  }
  if (
    Object.prototype.hasOwnProperty.call(input, "duties") &&
    input.duties !== undefined
  ) {
    rebuilt.duties = Array.isArray(input.duties)
      ? input.duties.map((duty) =>
          isPlainObject(duty) ? pickOwn(duty, [...DUTY_KEYS,...cadenceFields]) : duty,
        )
      : input.duties;
  }
  rebuilt.grants = [];
  rebuilt.connections = [];
  rebuilt.mode = "draft";
  return parseCompanyDraft(rebuilt);
}

export function compareSamplePeriod(
  sample: CompanyDraftSample,
): CompanyDraftComparison {
  const checked = parseSample(sample);
  if (checked.february === 0) {
    return {
      comparable: false,
      unit: checked.unit,
      baseline: checked.february,
      current: checked.march,
      summary: "No comparable baseline",
    };
  }
  const delta = checked.march - checked.february;
  const rawPercent = (delta / checked.february) * 100;
  const rounded = Math.round(rawPercent * 100) / 100;
  const percentChange = rounded === 0 ? 0 : rounded;
  const sign = percentChange > 0 ? "+" : "";
  return {
    comparable: true,
    unit: checked.unit,
    baseline: checked.february,
    current: checked.march,
    delta,
    percentChange,
    summary: `${sign}${percentChange}% (${checked.march} vs ${checked.february} ${checked.unit})`,
  };
}

const SAMPLE_DRAFT_DIGEST = sha256Hex(canonicalCompanyDraft(sampleDraft));

export function previewCompanyDraft(
  input: unknown,
  options: CompanyDraftPreviewOptions = {},
): CompanyDraftPreview {
  const draft = parseCompanyDraft(input);
  const digest = sha256Hex(canonicalCompanyDraft(draft));
  const isBuiltinSample =
    digest === SAMPLE_DRAFT_DIGEST && options.source !== "import";
  const source = options.source ?? (isBuiltinSample ? "builtin" : "import");
  const trust = isBuiltinSample ? "builtin-sample" : "unverified-draft";

  const available = new Set<string>(options.availableSkills ?? []);
  const skillRequesters = new Map<string, string[]>();
  const deptRoles = new Map<string, string[]>();
  for (const dept of draft.departments) {
    deptRoles.set(dept, []);
  }
  const leaders: string[] = [];

  for (const role of draft.roles) {
    deptRoles.get(role.department)!.push(role.id);
    if (role.reportsTo === null) {
      leaders.push(role.id);
    }
    for (const skill of role.skills) {
      const list = skillRequesters.get(skill);
      if (list) {
        list.push(role.id);
      } else {
        skillRequesters.set(skill, [role.id]);
      }
    }
  }

  const skills: CompanyDraftSkillPreview[] = [];
  const missingSkills: string[] = [];
  for (const [skillId, requestedBy] of skillRequesters.entries()) {
    if (available.has(skillId)) {
      skills.push({
        id: skillId,
        requestedBy,
        status: "available",
        label: "Available",
      });
    } else {
      missingSkills.push(skillId);
      skills.push({
        id: skillId,
        requestedBy,
        status: "needs-setup",
        label: "Needs setup",
        manualAlternative:
          "Complete this step manually or configure the skill separately after draft creation.",
      });
    }
  }

  const stepOrder = computeStepOrder(draft.steps);

  return {
    id: draft.id,
    version: draft.version,
    name: draft.name,
    mode: "draft",
    digest,
    source,
    trust,
    estimatedSeats: draft.roles.length,
    departments: draft.departments.map((dept) => {
      const roleIds = deptRoles.get(dept)!;
      return {
        name: dept,
        seats: roleIds.length,
        roleIds,
      };
    }),
    leaders,
    stepOrder,
    skills,
    missingSkills,
    inactiveDuties: draft.duties?.length ?? 0,
    grantsCount: 0,
    connectionsCount: 0,
    activeWorkers: 0,
    ...(draft.sample !== undefined
      ? { sampleComparison: compareSamplePeriod(draft.sample) }
      : {}),
  };
}
