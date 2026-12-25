import { lookup } from "node:dns/promises";
import { get } from "node:https";
import { isIPv4 } from "node:net";
import { checkServerIdentity } from "node:tls";
import { createHash, randomUUID } from "node:crypto";
import { parse, type DefaultTreeAdapterTypes } from "parse5";
import ipaddr from "ipaddr.js";
import { z } from "zod";
import type { Office } from "../../src/contracts.ts";
import type { DocumentReceipt } from "../knowledge/documentAccess.ts";

const sample = "https://juniper.example/services";
const example =
  Buffer.from(`<!doctype html><html><head><title>Juniper</title></head><body>
<h1>Juniper Studio</h1><p>Design for independent shops.</p>
<h2>Our services</h2><p>Brand and packaging design starts at $2,400.</p>
<p>Discovery calls are free on Fridays.</p><a href="/book">Request a quote</a>
<script>Hidden script</script><img src="https://assets.example/pixel"></body></html>`);
const sha = (s: string | Buffer) =>
  createHash("sha256").update(s).digest("hex");
const max = 262144;
const researchMax = 2 * 1024 * 1024;
const invalid = "Choose an authorized public HTTPS page.";
const expired =
  "This page preview changed or expired. Read it again and confirm the lines.";
export function exactPage(raw: string) {
  if (
    raw.length > 320 ||
    !/^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}\/[a-zA-Z0-9._~/-]*$/.test(
      raw,
    )
  )
    throw Error(invalid);
  const u = new URL(raw);
  if (
    u.href !== raw ||
    u.hostname.length > 253 ||
    /\.(?:local|internal|localhost|onion|home|arpa|test|example|invalid)$/.test(
      u.hostname,
    ) ||
    u.pathname.includes("//")
  )
    throw Error(invalid);
  return u;
}
export function publicTarget(answers: string[]) {
  if (
    !answers.length ||
    !answers.every(
      (a) =>
        isIPv4(a) &&
        ipaddr.parse(a).range() === "unicast" &&
        a !== "168.63.129.16",
    )
  )
    throw Error(invalid);
  return answers[0];
}
export function responseAllowed(
  status: number | undefined,
  type: string | undefined,
  encoding: string | undefined,
  length: string | undefined,
  research = false,
) {
  return (
    status === 200 &&
    /^text\/html(?:\s*;\s*charset\s*=\s*"?utf-8"?)?\s*$/i.test(type ?? "") &&
    (!encoding || encoding === "identity") &&
    (length === undefined ||
      (/^\d+$/.test(length) &&
        Number(length) <= (research ? researchMax : max)))
  );
}
export async function fetchPage(
  raw: string,
  signal: AbortSignal,
  check: () => void,
  research = false,
) {
  const url = exactPage(raw);
  signal.throwIfAborted();
  const records = await lookup(url.hostname, { all: true, family: 4 });
  const ip = publicTarget(records.map((x) => x.address));
  signal.throwIfAborted();
  check();
  return new Promise<Buffer>((resolve, reject) => {
    const req = get(
      {
        hostname: ip,
        port: 443,
        path: url.pathname,
        agent: false,
        servername: url.hostname,
        rejectUnauthorized: true,
        checkServerIdentity: (_, cert) =>
          checkServerIdentity(url.hostname, cert),
        signal,
        maxHeaderSize: 16384,
        headers: {
          Host: url.hostname,
          Accept: "text/html",
          "Accept-Encoding": "identity",
          "User-Agent": "AgentsUpstairs-PageReader/1",
        },
      },
      (res) => {
        res.on("error", reject);
        if (
          !responseAllowed(
            res.statusCode,
            res.headers["content-type"],
            res.headers["content-encoding"],
            res.headers["content-length"],
            research,
          )
        ) {
          res.destroy();
          reject(Error("Unsupported public response"));
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (b: Buffer) => {
          size += b.length;
          if (size > (research ? researchMax : max)) {
            res.destroy();
            reject(Error("Page too large"));
            return;
          }
          chunks.push(b);
        });
        res.on("end", () =>
          res.complete
            ? resolve(Buffer.concat(chunks))
            : reject(Error("Incomplete page")),
        );
        res.on("aborted", () => reject(Error("Interrupted")));
      },
    );
    req.on("error", reject);
  });
}
const omit = new Set(
  "head template script style noscript svg math iframe object embed audio video canvas textarea select input button form".split(
    " ",
  ),
);
const block = new Set(
  "p div h1 h2 h3 h4 h5 h6 article section nav aside header footer li ul ol address hr br tr th td main pre blockquote dt dd".split(
    " ",
  ),
);
export function pageText(bytes: Buffer, research = false) {
  if (bytes.length > (research ? researchMax : max))
    throw Error("Page too large");
  const doc = parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  // React streaming emits hidden body segments and matching boundary instructions.
  // Only recognize paired markers. Never evaluate page code.
  const streamed = new Set<string>();
  if (research) {
    const boundaries = new Set<string>(),
      pending = [doc as DefaultTreeAdapterTypes.Node];
    const resolved = new Set<string>();
    while (pending.length) {
      const node = pending.pop()!;
      if ("tagName" in node && node.tagName === "template") {
        const key = node.attrs.find((a) => a.name === "id")?.value;
        if (key?.startsWith("B:")) boundaries.add(key.slice(2));
      }
      if ("tagName" in node && node.tagName === "script") {
        for (const child of node.childNodes)
          if ("value" in child)
            for (const m of child.value.matchAll(
              /\$R[RC]\("B:([0-9a-f]{1,12})","S:\1"(?:,\[\])?\)/g,
            ))
              resolved.add(m[1]);
      }
      if ("childNodes" in node)
        for (const child of node.childNodes) pending.push(child);
    }
    for (const key of resolved)
      if (boundaries.has(key)) streamed.add("S:" + key);
  }
  const parts: string[] = [];
  const stack: (DefaultTreeAdapterTypes.Node | null)[] = [doc];
  while (stack.length) {
    const n = stack.pop();
    if (!n) {
      parts.push("\n");
      continue;
    }
    if ("value" in n && n.nodeName === "#text")
      parts.push(n.value.replace(/\s+/gu, " ").replace(/\p{C}/gu, ""));
    if (!("childNodes" in n)) continue;
    if ("tagName" in n) {
      if (
        omit.has(n.tagName) ||
        n.attrs.some(
          (a) =>
            (a.name === "hidden" &&
              !(
                a.value === "" &&
                n.tagName === "div" &&
                n.parentNode &&
                "tagName" in n.parentNode &&
                n.parentNode.tagName === "body" &&
                n.attrs.some(
                  (attr) => attr.name === "id" && streamed.has(attr.value),
                )
              )) ||
            a.name === "inert" ||
            (a.name === "aria-hidden" && a.value.toLowerCase() === "true") ||
            (a.name === "style" &&
              /(?:display:none|visibility:hidden|opacity:0(?:;|$))/.test(
                a.value.toLowerCase().replace(/\s/g, ""),
              )),
        )
      )
        continue;
      if (block.has(n.tagName)) {
        parts.push("\n");
        stack.push(null);
      }
    }
    for (let i = n.childNodes.length - 1; i >= 0; i--)
      stack.push(n.childNodes[i]);
  }
  const lines = parts
    .join("")
    .split("\n")
    .map((s) => s.trim().replace(/ +/g, " "))
    .filter(Boolean);
  if (research && lines.length)
    return lines
      .slice(0, 2000)
      .join("\n")
      .slice(0, 64000)
      .trimEnd()
      .split("\n");
  if (!lines.length || lines.length > 2000 || lines.join("\n").length > 64000)
    throw Error("Unsupported page");
  return lines;
}
export type PageSource = {
  url: string;
  at: number;
  sample: boolean;
  hash: string;
};
type Staged = {
  office: Office;
  employee: string;
  source: PageSource;
  hashes: string[];
  expires: number;
  epoch: number;
};
export const readPageRequest = z
  .object({
    kind: z.literal("readPage"),
    employee: z.string().min(1),
    url: z.string().max(320),
    confirm: z.literal(true),
  })
  .strict();
export class PageReader {
  private staged = new Map<string, Staged>();
  private active = new Map<Office, AbortController>();
  constructor(
    readonly examples: boolean,
    private hold: (o: Office) => { revision: number; held: boolean },
    private config = process.env.COMPANYOS_PUBLIC_PAGES,
    private read = fetchPage,
    private fixtures: ReadonlyMap<string, Buffer> = new Map([
      [sample, example],
    ]),
    private signupConfig = process.env.COMPANYOS_SIGNUP_PUBLIC_PAGES,
  ) {}
  choices(o: Office) {
    if (this.examples) return { sample: true, urls: [...this.fixtures.keys()] };
    try {
      const map = JSON.parse(this.config ?? "{}");
      if (!Object.hasOwn(map, o)) throw Error();
      const urls = z
        .array(z.string())
        .max(20)
        .parse(map[o])
        .map((s) => exactPage(s).href);
      return { sample: false, urls: [...new Set(urls)] };
    } catch {
      return { sample: false, urls: [] as string[] };
    }
  }
  signupApproved(url: string) {
    if (this.examples) return false;
    try {
      return z.array(z.string()).max(20)
        .parse(JSON.parse(this.signupConfig ?? "[]"))
        .some((listed) => exactPage(listed).href === url);
    } catch {
      return false;
    }
  }
  clear(scope: string = "*") {
    for (const [o, c] of this.active)
      if (scope === "*" || scope === o) c.abort();
    for (const [key, x] of this.staged)
      if (scope === "*" || scope === x.office) this.staged.delete(key);
  }
  async preview(
    o: Office,
    input: unknown,
    guard: () => void,
    signal?: AbortSignal,
    research = false,
    signup = false,
  ) {
    const { url, employee } = readPageRequest.parse(input);
    if (!this.choices(o).urls.includes(url) && !(signup && this.signupApproved(url)))
      throw Error(invalid);
    if (this.active.has(o))
      throw Error("A page is already loading. Wait for it to finish.");
    const epoch = this.hold(o).revision;
    const controller = new AbortController();
    const stop = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(8000),
      ...(signal ? [signal] : []),
    ]);
    const check = () => {
      stop.throwIfAborted();
      guard();
      const h = this.hold(o);
      if (h.held || h.revision !== epoch) throw Error("Paused");
    };
    check();
    this.active.set(o, controller);
    try {
      const bytes = this.examples
        ? this.fixtures.get(url)!
        : await Promise.race([
            this.read(url, stop, check, research),
            new Promise<never>((_, reject) =>
              stop.addEventListener("abort", () => reject(Error("Stopped")), {
                once: true,
              }),
            ),
          ]);
      check();
      const lines = pageText(bytes, research);
      const at = Date.now(),
        token = randomUUID(),
        expires = at + 600000;
      const source = { url, at, sample: this.examples, hash: sha(bytes) };
      for (const [id, x] of this.staged)
        if (x.expires <= at || (x.office === o && x.employee === employee))
          this.staged.delete(id);
      if (this.staged.size >= 64)
        this.staged.delete(this.staged.keys().next().value!);
      this.staged.set(token, {
        office: o,
        employee,
        expires,
        source,
        hashes: lines.map(sha),
        epoch,
      });
      return { token, lines, source, expires };
    } catch {
      throw Error(
        research
          ? "Could not read this page. Use an approved direct HTTPS page with up to 2 MB of UTF-8 HTML and 64,000 visible characters."
          : "Could not read this page. Check access, pause status and the exact address. Only direct UTF-8 HTML up to 256 KB is supported.",
      );
    } finally {
      this.active.delete(o);
    }
  }
  verify(o: Office, token: string, d: DocumentReceipt, text: string) {
    const x = this.staged.get(token);
    const h = this.hold(o);
    if (
      !x ||
      x.expires <= Date.now() ||
      x.office !== o ||
      x.employee !== d.employee ||
      x.epoch !== h.revision ||
      h.held ||
      x.source.hash !== d.fileHash ||
      d.name !== "page.txt" ||
      d.last > x.hashes.length ||
      text
        .split("\n")
        .some((line, i) => sha(line) !== x.hashes[d.first - 1 + i])
    )
      throw Error(expired);
    return x.source;
  }
  consume(token: string) {
    this.staged.delete(token);
  }
}
