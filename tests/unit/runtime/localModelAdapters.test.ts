import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { LocalError, loopback } from "../../../server/runtime/lmStudio.ts";
import { adapter } from "../../../server/runtime/ollama.ts";
import { answer, models, target } from "../../fixtures/lmFixture.ts";
import { loaded, ollama, reply } from "../../fixtures/ollamaFixture.ts";

const providers = [
  {
    name: "LM Studio",
    target,
    ollama: false,
    discoveryPath: "/api/v1/models",
    chatPath: "/v1/chat/completions",
    listing: models,
    completion: answer,
    tokens: 50,
    diagnostic: /LM Studio/,
  },
  {
    name: "Ollama",
    target: ollama,
    ollama: true,
    discoveryPath: "/api/ps",
    chatPath: "/api/chat",
    listing: loaded,
    completion: reply,
    tokens: 34,
    diagnostic: /Ollama/,
  },
];

for (const provider of providers) {
  test(`${provider.name}: adapter parses discovery and chat responses over loopback`, async (t) => {
    const requests: string[] = [];
    const server = createServer((req, res) => {
      requests.push(`${req.method} ${req.url}`);
      req.resume();
      const body =
        req.url === provider.discoveryPath
          ? provider.listing()
          : provider.completion();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    });
    const address = await listen(server);
    t.after(() => close(server));
    const local = adapter(
      provider.target,
      loopback(address.port, provider.ollama),
    );
    const signal = new AbortController().signal;
    assert.match(await local.inspect(signal), /^[a-f0-9]{64}$/);
    assert.deepEqual(await local.generate(undefined, signal), {
      tokens: provider.tokens,
      output: "WAIT",
    });
    assert.deepEqual(requests, [
      `GET ${provider.discoveryPath}`,
      `POST ${provider.chatPath}`,
    ]);
  });

  test(`${provider.name}: discovery rejects HTTP errors, invalid JSON, and empty listings`, async (t) => {
    const failures = [
      {
        label: "non-2xx with a valid-looking listing",
        status: 503,
        body: JSON.stringify(provider.listing()),
      },
      { label: "malformed wire JSON", status: 200, body: '{"models":[' },
      { label: "empty model listing", status: 200, body: '{"models":[]}' },
    ];
    let response = failures[0];
    const server = createServer((_req, res) => {
      res.writeHead(response.status, { "Content-Type": "application/json" });
      res.end(response.body);
    });
    const address = await listen(server);
    t.after(() => close(server));
    const local = adapter(
      provider.target,
      loopback(address.port, provider.ollama),
    );
    const signal = new AbortController().signal;
    for (response of failures) {
      await assert.rejects(
        local.inspect(signal),
        (error: unknown) =>
          error instanceof LocalError &&
          provider.diagnostic.test(error.message),
        response.label,
      );
    }
  });

  test(`${provider.name}: an unavailable local server rejects discovery`, async () => {
    const server = createServer();
    const address = await listen(server);
    await close(server);
    const local = adapter(
      provider.target,
      loopback(address.port, provider.ollama),
    );
    await assert.rejects(
      local.inspect(new AbortController().signal),
      (error: unknown) =>
        error instanceof LocalError && provider.diagnostic.test(error.message),
    );
  });
}

async function listen(server: ReturnType<typeof createServer>) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return address;
}

function close(server: ReturnType<typeof createServer>) {
  return new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}
