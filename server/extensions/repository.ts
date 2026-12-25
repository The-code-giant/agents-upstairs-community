import { distillSkillChecklist, parseSkillFile } from "./skillFile.ts";
import { createHash, randomUUID } from "node:crypto";
import { boundedJson } from "../runtime/bounded.ts";
import { canonical, catalog, manifest } from "./manifest.ts";
import type { Registry } from "./extensions.ts";
import type { Office } from "../../src/contracts.ts";
import { screenNote } from "../workspace/vault.ts";

const sha = (b: Buffer | string) =>
  createHash("sha256").update(b).digest("hex");
const gitId = (b: Buffer) =>
  createHash("sha1")
    .update("blob " + b.length + "\0")
    .update(b)
    .digest("hex");
const validSha = (s: unknown): s is string =>
  typeof s === "string" && /^[0-9a-f]{40}$/.test(s);
const validPath = (s: unknown): s is string =>
  typeof s === "string" &&
  s.length <= 240 &&
  s
    .split("/")
    .every((p) => /^[A-Za-z0-9_.-]+$/.test(p) && p !== "." && p !== "..");
type Entry = {
  path: string;
  type: string;
  mode: string;
  sha: string;
  size?: number;
};
export type RepositoryPin = {
  repository: string;
  commit: string;
  path: string;
  digest: string;
  files: { path: string; size: number; hash: string; mode: string }[];
};
type Index = {
  repository: string;
  commit: string;
  tree: Entry[];
  paths: string[];
  expires: number;
  token: string;
};
type Staged = {
  description: string;
  source: RepositoryPin;
  employee: string;
  hash?: string;
  shareDigest: string;
  token: string;
  expires: number;
  id: string;
  version: string;
  title: string;
};
const invisible =
  /[\x00-\x08\x0b-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
const lifetime = 10 * 60 * 1000;
const demoRepo = "sample/team-skills";
export function sampleRepository(revision = 1) {
  const contents = [
    [
      "skills/source-check/SKILL.md",
      "---\nname: source-check\ndescription: Check the source\nlicense: MIT\ncompatibility: Offline example\nallowed-tools: Read\n---\nIdentify the author and publication date. Flag missing evidence.",
    ],
    ["skills/source-check/references/example.txt", "Example " + revision],
    [
      "skills/brief-outline/SKILL.md",
      "---\nname: brief-outline\ndescription: Outline a brief\n---\nList the audience, decision and missing information.",
    ],
  ];
  const tree = contents.map(([path, body]) => ({
    path,
    type: "blob",
    mode: "100644",
    sha: gitId(Buffer.from(body)),
    size: Buffer.byteLength(body),
  }));
  const commit = sha(canonical(tree)).slice(0, 40);
  return async (url: string, _init: RequestInit) => {
    const path = url.split(demoRepo + "/")[1];
    if (path === "commits/HEAD")
      return Response.json({ sha: commit, commit: { tree: { sha: commit } } });
    if (path === "git/trees/" + commit + "?recursive=1")
      return Response.json({ sha: commit, truncated: false, tree });
    const i = tree.findIndex((e) => path === "git/blobs/" + e.sha);
    if (i < 0) return new Response(null, { status: 404 });
    return Response.json({
      sha: tree[i].sha,
      encoding: "base64",
      content: Buffer.from(contents[i][1]).toString("base64"),
    });
  };
}
type Transport = (url: string, init: RequestInit) => Promise<Response>;
export function normalizeRepositoryInput(input: unknown): {
  repository: string;
  slug?: string;
} {
  if (typeof input !== "string") throw Error("Enter owner/repository.");
  let raw = input.trim();
  raw = raw.replace(/^(?:npx|pnpx|bunx)\s+skills\s+add\s+/i, "").trim();
  raw = raw.replace(/\s+--.*$/, "").trim();
  const skillsSh =
    /^https?:\/\/(?:www\.)?skills\.sh\/([a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_-][a-z0-9_.-]{0,99})(?:\/([a-z0-9][a-z0-9-]{0,80}))?\/?(?:[?#].*)?$/i.exec(
      raw,
    );
  if (skillsSh) {
    return {
      repository: skillsSh[1].toLowerCase(),
      ...(skillsSh[2] ? { slug: skillsSh[2].toLowerCase() } : {}),
    };
  }
  const gh =
    /^https?:\/\/(?:www\.)?github\.com\/([a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_-][a-z0-9_.-]{0,99}?)(?:\.git)?(?:\/(?:tree|blob)\/[^/]+(?:\/(.+))?)?\/?(?:[?#].*)?$/i.exec(
      raw,
    );
  if (gh) {
    const repo = gh[1].replace(/\.git$/i, "").toLowerCase();
    const sub = gh[2]?.replace(/\/SKILL\.md$/i, "").split("/").filter(Boolean).at(-1);
    return { repository: repo, ...(sub ? { slug: sub.toLowerCase() } : {}) };
  }
  const repository = raw
    .replace(/^https:\/\/github\.com\//i, "")
    .replace(/\.git$/i, "")
    .replace(/\/$/, "")
    .toLowerCase();
  return { repository };
}

export class RepositorySkills {
  private indexes = new Map<Office, Index>();
  private stages = new Map<Office, Staged>();
  private backoff = 0;
  private busy = false;
  constructor(
    private registry: Registry,
    private offline: boolean,
    private transport: Transport = offline ? sampleRepository() : fetch,
    private now = Date.now,
  ) {}
  private async read(
    repository: string,
    path: string,
    limit: number,
    signal: AbortSignal,
  ) {
    if (this.backoff > this.now())
      throw Error("GitHub is rate limited. Try later or use a local file.");
    let res: Response;
    try {
      res = await this.transport(
        "https://api.github.com/repos/" + repository + "/" + path,
        {
          method: "GET",
          redirect: "error",
          credentials: "omit",
          signal,
          headers: {
            Accept: "application/vnd.github+json",
            "User-Agent": "AgentsUpstairs-Community",
          },
        },
      );
    } catch {
      throw Error("Could not read GitHub. Try again or use a local file.");
    }
    if (res.status !== 200 || res.redirected) {
      void res.body?.cancel().catch(() => {});
      if (res.status === 429 || res.status === 403) {
        const retry = Number(res.headers.get("retry-after"));
        const reset = Number(res.headers.get("x-ratelimit-reset")) * 1000;
        this.backoff = Math.max(
          this.now() + Math.max(60, retry || 0) * 1000,
          reset || 0,
        );
      }
      throw Error(
        "Repository unavailable (" +
          res.status +
          "). Check public access or choose a local file.",
      );
    }
    return boundedJson(res, limit);
  }
  private async exclusive<T>(
    action: (signal: AbortSignal) => Promise<T>,
    timeoutMs = 30000,
  ) {
    if (this.busy)
      throw Error("Another repository is loading. Try again shortly.");
    for (const cache of [this.indexes, this.stages]) {
      for (const [office, entry] of cache)
        if (entry.expires <= this.now()) cache.delete(office);
      if (cache.size >= 8) cache.delete(cache.keys().next().value!);
    }
    this.busy = true;
    try {
      return await action(AbortSignal.timeout(timeoutMs));
    } finally {
      this.busy = false;
    }
  }
  async scan(o: Office, input: unknown) {
    const { repository, slug } = normalizeRepositoryInput(input);
    if (
      !/^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_-][a-z0-9_.-]{0,99}$/.test(
        repository,
      ) ||
      (this.offline && repository !== demoRepo)
    )
      throw Error(
        this.offline
          ? "This sample uses sample/team-skills only."
          : "Enter a public GitHub owner/repository or skills.sh link without credentials.",
      );
    return this.exclusive(async (signal) => {
      this.indexes.delete(o);
      this.stages.delete(o);
      const head = await this.read(
        repository,
        "commits/HEAD",
        1024 * 1024,
        signal,
      );
      const commit = head?.sha,
        treeId = head?.commit?.tree?.sha;
      if (!validSha(commit) || !validSha(treeId))
        throw Error("Missing commit or tree.");
      const result = await this.read(
        repository,
        "git/trees/" + treeId + "?recursive=1",
        2048 * 1024,
        signal,
      );
      if (
        result?.sha !== treeId ||
        result.truncated !== false ||
        !Array.isArray(result.tree) ||
        result.tree.length > 5000
      )
        throw Error(
          "Incomplete repository tree. Choose a smaller source or a local file.",
        );
      const tree: Entry[] = result.tree;
      if (
        tree.some(
          (e) =>
            typeof e?.path !== "string" ||
            e.path.split("/").some((p) => !p || p === "." || p === "..") ||
            e.path.includes("\\"),
        )
      )
        throw Error("Invalid repository path.");
      const paths = tree
        .filter((e) => /(^|\/)SKILL\.md$/.test(e.path) && validPath(e.path))
        .map((e) => e.path)
        .sort();
      if (!paths.length || paths.length > 200)
        throw Error("Choose a repository with 1–200 standard SKILL.md paths.");
      const token = randomUUID();
      this.indexes.set(o, {
        repository,
        commit,
        tree,
        paths,
        token,
        expires: this.now() + lifetime,
      });
      return { repository, commit, paths, token, ...(slug ? { slug } : {}) };
    });
  }
  async preview(o: Office, token: unknown, path: unknown, employee: unknown) {
    const index = this.indexes.get(o);
    if (
      !index ||
      index.token !== token ||
      index.expires <= this.now() ||
      typeof path !== "string" ||
      !index.paths.includes(path)
    )
      throw Error("List the repository again before selecting this skill.");
    if (typeof employee !== "string" || !this.registry.canAssign(o, employee))
      throw Error("Select an active specialist.");
    return this.exclusive(async (signal) => {
      this.stages.delete(o);
      const prefix = path.slice(0, -8);
      const entries = index.tree.filter(
        (e) =>
          e.path.toLowerCase().startsWith(prefix.toLowerCase()) &&
          e.type !== "tree",
      );
      if (!entries.length || entries.length > 64)
        throw Error("Choose a skill with at most 64 files.");
      const seen = new Set<string>();
      let total = 0;
      for (const e of entries) {
        const key = e.path.toLowerCase();
        if (
          !e.path.startsWith(prefix) ||
          !validPath(e.path) ||
          !validSha(e.sha) ||
          e.type !== "blob" ||
          e.mode !== "100644" ||
          seen.has(key) ||
          !Number.isSafeInteger(e.size) ||
          e.size! < 0 ||
          e.size! > 131072 ||
          (e.path !== path && /(^|\/)skill\.md$/.test(key))
        )
          throw Error(
            "Only regular files in one skill folder are supported. Check paths, size and file permissions.",
          );
        seen.add(key);
        total += e.size!;
      }
      if (total > 2097152) throw Error("Select a skill under 2 MB.");
      const files: RepositoryPin["files"] = [];
      let markdown = "";
      for (const entry of entries.sort((a, b) => (a.path < b.path ? -1 : 1))) {
        const blob = await this.read(
          index.repository,
          "git/blobs/" + entry.sha,
          240 * 1024,
          signal,
        );
        if (
          blob?.sha !== entry.sha ||
          blob.encoding !== "base64" ||
          typeof blob.content !== "string"
        )
          throw Error("Invalid repository file.");
        const bytes = Buffer.from(blob.content, "base64");
        if (bytes.length !== entry.size || gitId(bytes) !== entry.sha)
          throw Error("File contents changed. List the repository again.");
        if (entry.path === path) {
          if (bytes.length > 65536)
            throw Error("Choose a SKILL.md under 64 KB.");
          markdown = new TextDecoder("utf8", { fatal: true })
            .decode(bytes)
            .replaceAll("\r\n", "\n");
        }
        files.push({
          path: entry.path,
          size: bytes.length,
          hash: sha(bytes),
          mode: entry.mode,
        });
      }
      const source = {
        repository: index.repository,
        path,
        commit: index.commit,
        files,
        digest: sha(canonical(files)),
      };
      const { id, title, body, details } = parseSkillFile(markdown, path);
      if (catalog.some((c) => c.id === id))
        throw Error(path + " · Choose a unique name. This name is reserved.");
      const old = this.registry.list(o).installed.find((a) => a.spec.id === id);
      if (
        old &&
        (!old.source ||
          old.source.repository !== source.repository ||
          old.source.path !== path ||
          old.employee !== employee)
      )
        throw Error(
          "This name belongs to a different source or specialist. Check the existing installation.",
        );
      if (old && (!old.enabled || old.source?.digest === source.digest))
        throw Error(
          old.enabled
            ? "This exact skill is already installed."
            : "Resolve the paused installation before updating.",
        );
      const version = old
        ? "1.0." + (Number(old.spec.version.split(".")[2]) + 1)
        : "1.0.0";
      const stage = {
        description: details.description,
        source,
        employee,
        id,
        title,
        version,
        hash: old?.hash,
        shareDigest: sha(canonical(old?.shares ?? [])),
        token: randomUUID(),
        expires: this.now() + lifetime,
      };
      this.stages.set(o, stage);
      return {
        ...stage,
        markdown,
        body,
        suggestedChecklist: distillSkillChecklist(details.description, body),
        details,
        before: old?.source,
        priorText: old?.spec.skill,
        priorDescription: old?.description,
        shares: old?.shares.length ?? 0,
        affected: old?.shares.map((s) => s.employee) ?? [],
      };
    });
  }
  prepare(o: Office, token: unknown, employee: unknown, checklist: unknown) {
    const stage = this.stages.get(o);
    if (
      !stage ||
      stage.token !== token ||
      stage.employee !== employee ||
      stage.expires <= this.now() ||
      this.busy
    )
      throw Error("Preview this skill again before approving.");
    if (typeof checklist !== "string" || invisible.test(checklist))
      throw Error("Review the checklist text.");
    screenNote(checklist);
    const { source, id, title, version, hash } = stage;
    const spec = manifest({
      id,
      title,
      version,
      permission: "sample.read",
      tool: "local_checklist",
      skill: checklist.trim(),
    });
    return {
      change: {
        kind: hash ? "upgrade" : "install",
        id,
        hash,
        spec,
        employee,
        shareDigest: stage.shareDigest,
      },
      binding: {
        source,
        token: stage.token,
        description: stage.description,
        expires: stage.expires,
        checklist,
      },
    };
  }
  approve(o: Office, token: unknown, employee: unknown, checklist: unknown) {
    const { change, binding } = this.prepare(o, token, employee, checklist);
    this.stages.delete(o);
    this.registry.apply(o, change, binding.source, binding.description);
  }
  async installBatch(
    o: Office,
    token: unknown,
    rawPaths: unknown,
    employee: unknown,
  ): Promise<{
    installed: string[];
    skipped: string[];
    failed: { path: string; reason: string }[];
  }> {
    const index = this.indexes.get(o);
    if (!index || index.token !== token || index.expires <= this.now())
      throw Error("List the repository again before installing skills.");
    if (typeof employee !== "string" || !this.registry.canAssign(o, employee))
      throw Error("Select an active specialist.");
    if (!Array.isArray(rawPaths) || rawPaths.length < 1 || rawPaths.length > 16)
      throw Error("Select between 1 and 16 skills to install at once.");
    const uniquePaths = [
      ...new Set(
        rawPaths.filter(
          (p): p is string => typeof p === "string" && index.paths.includes(p),
        ),
      ),
    ];
    if (!uniquePaths.length)
      throw Error("Choose valid skills from the scanned repository.");

    const installed: string[] = [];
    const skipped: string[] = [];
    const failed: { path: string; reason: string }[] = [];

    return this.exclusive(async (signal) => {
      for (const path of uniquePaths) {
        try {
          const prefix = path.slice(0, -8);
          const entries = index.tree.filter(
            (e) =>
              e.path.toLowerCase().startsWith(prefix.toLowerCase()) &&
              e.type !== "tree",
          );
          if (!entries.length || entries.length > 64)
            throw Error("Choose a skill with at most 64 files.");
          const seen = new Set<string>();
          let total = 0;
          for (const e of entries) {
            const key = e.path.toLowerCase();
            if (
              !e.path.startsWith(prefix) ||
              !validPath(e.path) ||
              !validSha(e.sha) ||
              e.type !== "blob" ||
              e.mode !== "100644" ||
              seen.has(key) ||
              !Number.isSafeInteger(e.size) ||
              e.size! < 0 ||
              e.size! > 131072 ||
              (e.path !== path && /(^|\/)skill\.md$/.test(key))
            )
              throw Error("Only regular files in one skill folder are supported.");
            seen.add(key);
            total += e.size!;
          }
          if (total > 2097152) throw Error("Select a skill under 2 MB.");

          const files: RepositoryPin["files"] = [];
          let markdown = "";
          for (const entry of entries.sort((a, b) =>
            a.path < b.path ? -1 : 1,
          )) {
            if (entry.path === path) {
              const blob = await this.read(
                index.repository,
                "git/blobs/" + entry.sha,
                240 * 1024,
                signal,
              );
              if (
                blob?.sha !== entry.sha ||
                blob.encoding !== "base64" ||
                typeof blob.content !== "string"
              )
                throw Error("Invalid repository file.");
              const bytes = Buffer.from(blob.content, "base64");
              if (bytes.length !== entry.size || gitId(bytes) !== entry.sha)
                throw Error("File contents changed.");
              if (bytes.length > 65536)
                throw Error("Choose a SKILL.md under 64 KB.");
              markdown = new TextDecoder("utf8", { fatal: true })
                .decode(bytes)
                .replaceAll("\r\n", "\n");
              files.push({
                path: entry.path,
                size: bytes.length,
                hash: sha(bytes),
                mode: entry.mode,
              });
            } else {
              files.push({
                path: entry.path,
                size: entry.size!,
                hash: "git:" + entry.sha,
                mode: entry.mode,
              });
            }
          }

          const source: RepositoryPin = {
            repository: index.repository,
            path,
            commit: index.commit,
            files,
            digest: sha(canonical(files)),
          };
          const { id, title, body, details } = parseSkillFile(markdown, path);
          if (catalog.some((c) => c.id === id))
            throw Error("Skill name is reserved.");
          const old = this.registry
            .list(o)
            .installed.find((a) => a.spec.id === id);
          if (
            old &&
            (!old.source ||
              old.source.repository !== source.repository ||
              old.source.path !== path ||
              old.employee !== employee)
          )
            throw Error("Already assigned to another specialist or source.");
          if (old && old.enabled && old.source?.digest === source.digest) {
            skipped.push(id);
            continue;
          }
          if (old && !old.enabled)
            throw Error("Resolve the paused installation before updating.");

          const checklist = distillSkillChecklist(details.description, body);
          const version = old
            ? "1.0." + (Number(old.spec.version.split(".")[2]) + 1)
            : "1.0.0";
          const spec = manifest({
            id,
            title,
            version,
            permission: "sample.read",
            tool: "local_checklist",
            skill: checklist,
          });
          this.registry.apply(
            o,
            {
              kind: old ? "upgrade" : "install",
              id,
              hash: old?.hash,
              spec,
              employee,
              shareDigest: sha(canonical(old?.shares ?? [])),
            },
            source,
            details.description,
          );
          installed.push(id);
        } catch (err) {
          failed.push({
            path,
            reason: err instanceof Error ? err.message : "Could not install.",
          });
        }
      }
      return { installed, skipped, failed };
    }, 90000);
  }
}
