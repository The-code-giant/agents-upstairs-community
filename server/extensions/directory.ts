import { createHash } from "node:crypto";
import { boundedJson } from "../runtime/bounded.ts";
import type { Office } from "../../src/contracts.ts";
import { screenNote } from "../workspace/vault.ts";

export type DirectoryEntry = { source: string; slug: string; name: string };
type RecordSet = { items: DirectoryEntry[]; checked: number; expires: number };
export function configuredToken(sample: boolean) {
  return !sample && process.env.COMPANYOS_SKILLS_SH === "1"
    ? process.env.VERCEL_OIDC_TOKEN?.trim()
    : undefined;
}

function keywords(input: unknown) {
  if (typeof input !== "string") throw Error("Enter generic search terms.");
  const q = input.trim().replace(/ +/g, " ").toLowerCase();
  if (
    q.length < 2 ||
    q.length > 60 ||
    !/^\p{L}[\p{L}\p{N} -]*$/u.test(q) ||
    /(?:https?|bearer|password|token|secret|api key|ghp|sk-|www\b)|[0-9]{5}|[\p{L}\p{N}-]{25}/iu.test(
      q,
    )
  )
    throw Error(
      "Use short public keywords without links, credentials or identifiers.",
    );
  screenNote(q);
  return q;
}
function metadata(data: unknown, curated: boolean) {
  if (!Array.isArray(data)) throw Error("Directory results unavailable.");
  const rows = curated
    ? data.flatMap((group) =>
        Array.isArray(group?.skills) ? group.skills.slice(0, 3) : [],
      )
    : data;
  const unique = new Map<string, DirectoryEntry>();
  for (const v of rows) {
    if (
      v?.sourceType !== "github" ||
      typeof v.source !== "string" ||
      !/^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_-][a-z0-9_.-]{0,99}$/i.test(
        v.source,
      ) ||
      typeof v.slug !== "string" ||
      !/^[a-z][a-z0-9-]{2,45}$/.test(v.slug) ||
      typeof v.name !== "string" ||
      !v.name.trim() ||
      v.name.length > 80 ||
      /\p{C}/u.test(v.name)
    )
      continue;
    unique.set(v.source + "/" + v.slug, {
      source: v.source,
      slug: v.slug,
      name: v.name.trim(),
    });
    if (unique.size >= 12) break;
  }
  return [...unique.values()];
}

export class DirectoryError extends Error {
  constructor(
    message: string,
    readonly retryAt?: number,
  ) {
    super(message);
  }
}

// Retain metadata only when the service gives one unambiguous freshness lifetime.
function lifetime(headers: Headers, curated: boolean) {
  const rules = (headers.get("cache-control") ?? "")
    .toLowerCase()
    .split(",")
    .map((v) => v.trim());
  const ages = rules.filter((r) => /^max-age\b/.test(r));
  const age = headers.get("age") ?? "0";
  if (
    rules.some((r) => /^(?:private|no-store|no-cache|s-maxage)\b/.test(r)) ||
    ages.length !== 1 ||
    !/^max-age=\d+$/.test(ages[0]) ||
    !/^\d+$/.test(age)
  )
    return 0;
  const seconds = Number(ages[0].slice(8)) - Number(age);
  return Number.isSafeInteger(seconds)
    ? Math.max(0, Math.min(curated ? 300 : 60, seconds))
    : 0;
}

function holdUntil(response: Response, now: number) {
  const raw = response.headers.get("retry-after") ?? "";
  const reset = response.headers.get("x-ratelimit-reset") ?? "";
  const exhausted = response.headers.get("x-ratelimit-remaining") === "0";
  if (response.status === 200 && !exhausted && !raw) return 0;
  const retry = /^\d+$/.test(raw) ? now + 1000 * Number(raw) : Date.parse(raw);
  const until =
    (exhausted || response.status === 429) && /^\d+$/.test(reset)
      ? now + 1000 * Number(reset)
      : 0;
  return Math.min(
    8640000000000000,
    Math.max(
      now + 1000,
      Number.isFinite(retry) ? retry : until || now + 60000,
      until,
    ),
  );
}

export class SkillDirectory {
  private cache = new Map<string, RecordSet>();
  private retry = 0;
  private pending = false;
  private denied = "";
  constructor(
    private token: () => string | undefined,
    private transport: typeof fetch = fetch,
    private now = Date.now,
  ) {}
  async search(o: Office, input: unknown, curated = false) {
    const token = this.token();
    const unavailable =
      "Online search needs host authorization. Use local skills or a repository.";
    if (!token) throw new DirectoryError(unavailable);
    const hash = (text: string) =>
      createHash("sha256").update(text).digest("hex");
    const identity = hash(token);
    if (identity === this.denied) throw new DirectoryError(unavailable);
    const query = curated ? "" : keywords(input);
    const key = hash(JSON.stringify([o, identity, curated, query]));
    const saved = this.cache.get(key);
    if (saved && saved.expires > this.now())
      return {
        ...saved,
        cached: true,
        retryAt: this.retry > this.now() ? this.retry : undefined,
      };
    this.cache.delete(key);
    if (this.pending) throw Error("Another directory request is in progress.");
    if (this.retry > this.now())
      throw new DirectoryError("Online search is paused.", this.retry);
    this.pending = true;
    try {
      const url =
        "https://skills.sh/api/v1/skills/" +
        (curated
          ? "curated"
          : "search?" + new URLSearchParams({ q: query, limit: "12" }));
      let response: Response;
      try {
        response = await this.transport(url, {
          headers: {
            Authorization: "Bearer " + token,
            Accept: "application/json",
          },
          credentials: "omit",
          redirect: "error",
          signal: AbortSignal.timeout(10000),
        });
      } catch {
        this.retry = this.now() + 15000;
        throw new DirectoryError(
          "Directory offline. Try a local skill.",
          this.retry,
        );
      }
      const hold = holdUntil(response, this.now());
      if (response.status !== 200 || response.redirected) {
        void response.body?.cancel().catch(() => {});
        if ([401, 403].includes(response.status)) {
          this.denied = identity;
          throw new DirectoryError(unavailable);
        }
        this.retry = hold;
        throw new DirectoryError("Online search is unavailable.", this.retry);
      }
      this.retry = hold;
      let items: DirectoryEntry[];
      try {
        const data = await boundedJson(response, 512 * 1024);
        items = metadata(data?.data, curated);
      } catch {
        this.retry = Math.max(this.retry, this.now() + 15000);
        throw new DirectoryError(
          "Directory returned invalid or oversized results.",
          this.retry,
        );
      }
      const checked = this.now();
      const ttl = lifetime(response.headers, curated);
      const result = { items, checked, expires: checked + ttl * 1000 };
      if (ttl > 0) {
        if (this.cache.size >= 48)
          this.cache.delete(this.cache.keys().next().value!);
        this.cache.set(key, result);
      }
      return {
        ...result,
        cached: false,
        retryAt: this.retry > checked ? this.retry : undefined,
      };
    } finally {
      this.pending = false;
    }
  }
}
