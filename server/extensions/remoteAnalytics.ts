import { createHash } from "node:crypto";
import { z } from "zod";
import type { Office } from "../../src/contracts.ts";
import { boundedJson } from "../runtime/bounded.ts";
import { canonical, type Registry } from "./extensions.ts";

const protocolVersion = "2025-06-18";
const name = "analytics_summary";
const inputSchema = {
  type: "object",
  properties: { property: { type: "string" } },
  required: ["property"],
  additionalProperties: false,
};
const metrics = z
  .tuple([z.string(), z.string(), z.string(), z.string()])
  .refine((xs) => xs.every((x) => /^[0-9]{1,18}$/.test(x)));
export type AnalyticsConnection = {
  office: Office;
  employee: string;
  id: string;
  publisher: string;
  property: string;
  nonce: string;
  endpoint: string;
  token: string;
};

// The host supplies the connection. Neither the task nor a discovered tool
// can choose an endpoint, send arguments or inspect the bearer credential.
export type AnalyticsCatalog = {
  server: string;
  version: string;
  digest: string;
  tools: { name: string; allowed: boolean; schema: string; output: string }[];
};
function catalog(hello: any, list: any): AnalyticsCatalog {
  const info = z
    .object({
      name: z.string().regex(/^[A-Za-z0-9 ._-]{1,80}$/),
      version: z.string().regex(/^[A-Za-z0-9._-]{1,40}$/),
    })
    .parse(hello.serverInfo);
  if (
    !Array.isArray(list.tools) ||
    list.tools.length > 32 ||
    list.nextCursor !== undefined
  )
    throw Error();
  const names = new Set<string>();
  const tools = list.tools.map((raw: unknown) => {
    const tool = z
      .object({
        name: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/),
        inputSchema: z.record(z.string(), z.unknown()).optional(),
        outputSchema: z.record(z.string(), z.unknown()).optional(),
        annotations: z
          .object({
            readOnlyHint: z.boolean().optional(),
            destructiveHint: z.boolean().optional(),
          })
          .optional(),
      })
      .parse(raw);
    if (names.has(tool.name)) throw Error();
    names.add(tool.name);
    const schema = canonical(tool.inputSchema ?? null),
      output = canonical(tool.outputSchema ?? null);
    if (schema.length > 4096 || output.length > 4096) throw Error();
    const allowed =
      tool.name === name &&
      tool.annotations?.readOnlyHint === true &&
      tool.annotations?.destructiveHint !== true &&
      schema === canonical(inputSchema);
    return { name: tool.name, allowed, schema, output };
  });
  const digest = createHash("sha256")
    .update(canonical([info, list.tools]))
    .digest("hex");
  return { server: info.name, version: info.version, digest, tools };
}
export function validGateway(bound: AnalyticsConnection) {
  try {
    const url = new URL(bound.endpoint);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      bound.endpoint.includes("#") ||
      bound.endpoint.includes("?") ||
      url.href !== bound.endpoint ||
      !/^[-A-Za-z0-9._~+/]+=*$/.test(bound.token)
    )
      throw Error();

    return true;
  } catch {
    return false;
  }
}
export async function remoteAnalytics(
  registry: Registry,
  office: Office,
  employee: string,
  id: string,
  connection: () => AnalyticsConnection,
  send: typeof fetch,
  cancellation?: AbortSignal,
  review?:
    { inspect: (catalog: AnalyticsCatalog) => void } | { digest: string },
) {
  try {
    const bound = { ...connection() };
    if (!validGateway(bound)) throw Error();
    function current() {
      const active = registry.check(office, id, employee);
      if (
        bound.office !== office ||
        bound.employee !== employee ||
        bound.id !== id ||
        active.permission !== "analytics.summary" ||
        !active.property ||
        !active.publisher ||
        active.property !== bound.property ||
        active.nonce !== bound.nonce ||
        active.publisher !== bound.publisher ||
        canonical(connection()) !== canonical(bound)
      )
        throw Error();
    }
    const timeout = AbortSignal.timeout(10000);
    const signal = cancellation
      ? AbortSignal.any([timeout, cancellation])
      : timeout;
    async function rpc(method: string, params: object, seq?: number) {
      current();
      signal.throwIfAborted();
      const res = await send(bound.endpoint, {
        method: "POST",
        redirect: "error",
        credentials: "omit",
        signal,
        headers: {
          authorization: "Bearer " + bound.token,
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
          "MCP-Protocol-Version": protocolVersion,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: seq, method, params }),
      });
      if (
        res.redirected ||
        res.headers.has("mcp-session-id") ||
        res.status !== (seq ? 200 : 202)
      ) {
        void res.body?.cancel().catch(() => {});
        throw Error();
      }
      if (!seq) {
        if (res.body) {
          const reader = res.body.getReader();
          try {
            for (;;) {
              signal.throwIfAborted();
              const { value, done } = await reader.read();
              if (done) break;
              if (value.length) {
                void reader.cancel().catch(() => {});
                throw Error();
              }
            }
          } finally {
            reader.releaseLock();
          }
        }
        current();
        return;
      }
      if (
        res.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !==
        "application/json"
      ) {
        void res.body?.cancel().catch(() => {});
        throw Error();
      }
      const data = await boundedJson(res, 65536);
      current();
      signal.throwIfAborted();
      if (
        data?.jsonrpc !== "2.0" ||
        data.id !== seq ||
        "error" in data ||
        !data.result
      )
        throw Error();
      return data.result;
    }
    const hello = await rpc(
      "initialize",
      {
        protocolVersion,
        capabilities: {},
        clientInfo: { name: "companyos", version: "1.0.0" },
      },
      1,
    );
    if (
      hello.protocolVersion !== protocolVersion ||
      !hello.capabilities?.tools ||
      !hello.serverInfo?.name ||
      !hello.serverInfo.version
    )
      throw Error();
    await rpc("notifications/initialized", {});
    const list = await rpc("tools/list", {}, 2);
    const offered = catalog(hello, list);
    if (review && "inspect" in review) {
      review.inspect(offered);
      return [];
    }
    if (
      (review && review.digest !== offered.digest) ||
      !offered.tools.some((t) => t.allowed)
    )
      throw Error();
    const result = await rpc(
      "tools/call",
      { name, arguments: { property: bound.property } },
      3,
    );
    if (
      result.isError ||
      result.structuredContent?.property !== bound.property ||
      !Array.isArray(result.content)
    )
      throw Error();
    const parsed = z
      .object({ property: z.literal(bound.property), metrics })
      .strict()
      .parse(result.structuredContent);
    return parsed.metrics;
  } catch {
    throw Error(
      "Analytics unavailable. Check the connection and current grant.",
    );
  }
}
