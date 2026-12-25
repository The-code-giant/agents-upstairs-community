import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { isAbsolute, resolve, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { Vault } from "../workspace/vault.ts";
import type { Office } from "../../src/contracts.ts";
// The desktop service is a CommonJS bundle. A Python subprocess cannot read ASAR.
// An in-memory module has no adjacent helper. Never fall back to the caller's cwd.
const base = import.meta.url
  ? import.meta.url.startsWith("file:")
    ? dirname(dirname(fileURLToPath(import.meta.url)))
    : undefined
  : typeof __dirname === "undefined"
    ? undefined
    : basename(__dirname) === "app.asar"
      ? dirname(__dirname)
      : resolve(__dirname, "server");
function here(s: string) {
  if (!base) throw Error("Local graph tools are unavailable in this runtime.");
  return resolve(base, s);
}
const name = z.string().regex(/^[A-Za-z_]\w{0,79}$/);
const line = z.number().int().positive();
const shape = z
  .object({
    nodes: z.array(z.object({ name, line }).strict()).max(128),
    edges: z
      .array(z.object({ caller: name, callee: name, line }).strict())
      .max(256),
  })
  .strict();
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const action = { kind: z.literal("codeGraph"), confirm: z.literal(true) };
const sample = z.object({ ...action, sample: z.literal(true) }).strict();
const local = z
  .object({ ...action, id: z.string().regex(/^[a-f0-9]{64}$/) })
  .strict();
export function parseExcerpt(python: string, text: string, deadline = 5000) {
  return new Promise<unknown>((resolve, reject) => {
    const child = execFile(
      python,
      ["-IB", here("./graphifySyntax.py")],
      {
        cwd: here("./"),
        env: { PATH: "/usr/bin:/bin" },
        timeout: Math.min(5000, Math.max(1, deadline)),
        killSignal: "SIGKILL",
        maxBuffer: 65536,
        encoding: "utf8",
      },
      (err, out) => {
        if (err) return reject(Object.assign(err, { pid: child.pid }));
        try {
          resolve(JSON.parse(out));
        } catch {
          reject(Error());
        }
      },
    );
    child.stdin?.on("error", () => {});
    child.stdin?.end(text);
  });
}
export class CodeGraph {
  readonly mode: "sample" | "local" | "off";
  private active = 0;
  private readonly python: string;
  constructor(
    private vault: Vault,
    examples: boolean,
    preview: boolean,
    configured = process.env.COMPANYOS_GRAPHIFY_PYTHON ?? "",
    private execute = parseExcerpt,
  ) {
    this.mode = !base
      ? "off"
      : examples && preview
        ? "sample"
        : !examples && !preview && isAbsolute(configured)
          ? "local"
          : "off";
    this.python =
      this.mode === "sample"
        ? here("../.data/harness-env/bin/python")
        : configured;
  }
  async inspect(office: Office, raw: unknown, check: () => void) {
    check();
    if (this.mode === "off" || this.active >= 2) throw Error();
    const load = () => {
      if (this.mode === "sample") {
        sample.parse(raw);
        const text = readFileSync(here("../tests/benchmarks/costFixture.py"), "utf8");
        if (
          digest(text) !==
          "7a0c53a8fb639582ffa66c1e99f0ce0ebe16e071f70921903f78c10ccba854ec"
        )
          throw Error();
        return { source: "store.py", text };
      }
      const { id } = local.parse(raw);
      const { source, text } = this.vault.codeSource(office, id);
      return { source, text };
    };
    const entry = load();
    this.active++;
    try {
      const result = shape.parse(await this.execute(this.python, entry.text));
      check();
      const current = load();
      if (entry.text !== current.text || entry.source !== current.source)
        throw Error();
      const count = entry.text.split(/\r\n?|\n/).length;
      const names = new Set(result.nodes.map((n) => n.name));
      if (
        names.size !== result.nodes.length ||
        result.nodes.some((n) => n.line > count) ||
        result.edges.some(
          (e) => e.line > count || !names.has(e.caller) || !names.has(e.callee),
        )
      )
        throw Error();
      return { ...entry, ...result, revision: digest(entry.text) };
    } finally {
      this.active--;
    }
  }
}
