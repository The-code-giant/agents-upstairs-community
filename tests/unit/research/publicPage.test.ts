import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  PageReader,
  exactPage,
  publicTarget,
  pageText,
  responseAllowed,
} from "../../../server/research/publicPage";
import { Lab } from "../../../server/lab";
import { Runner } from "../../../server/runtime/runner";
import { Conversations } from "../../../server/conversation/conversations";
import { OfficeService } from "../../../server/operations/officeService";
import { hashText } from "../../../server/projects/projects";
const idle = () => ({ revision: 0, held: false }),
  employee = "studio-researcher",
  url = "https://www.example.org/about";
const request = { kind: "readPage", employee, confirm: true, url };
const allow = JSON.stringify({ studio: [url] });
const noop = () => {};
test("only exact operator-configured URLs and exclusively public IPv4 results are usable", async () => {
  for (const bad of [
    "https://127.0.0.1/",
    "https://a.local/",
    "https://[::1]/",
    "https://example.org:444/",
    "https://user@example.org/",
    "https://example.org/a/../b",
    "https://example.org/%2f",
    url + "?q=1",
    url + "#fragment",
    "http://example.org/",
  ])
    assert.throws(() => exactPage(bad));
  for (const ip of [
    "0.0.0.0",
    "127.0.0.1",
    "10.0.0.1",
    "100.64.0.2",
    "192.168.1.1",
    "172.16.2.3",
    "::ffff:127.0.0.1",
    "169.254.169.254",
    "168.63.129.16",
    "192.0.2.1",
    "224.0.0.1",
  ])
    assert.throws(() => publicTarget(["93.184.216.34", ip]));
  assert.equal(publicTarget(["93.184.216.34"]), "93.184.216.34");
  let calls = 0;
  const reader = new PageReader(
    false,
    idle,
    allow,
    async (raw, signal, check) => {
      check();
      assert.equal(raw, url);
      calls++;
      return Buffer.from("<p>safe</p>");
    },
  );
  assert.deepEqual(reader.choices("cloud").urls, []);
  for (const patch of [
    { url: url + "/extra" },
    { confirm: false },
    { headers: { Cookie: "no" } },
  ])
    await assert.rejects(
      reader.preview("studio", { ...request, ...patch }, noop),
    );
  await assert.rejects(reader.preview("cloud", request, noop));
  assert.equal(calls, 0);
  const result = await reader.preview("studio", request, noop);
  assert.deepEqual(result.lines, ["safe"]);
  assert.equal(result.source.sample, false);
  assert.equal(calls, 1);
  const offline = new PageReader(true, idle, allow, async () => {
    throw Error("unexpected external read");
  });
  await assert.rejects(offline.preview("studio", request, noop));
  assert(
    (
      await offline.preview(
        "studio",
        { ...request, url: offline.choices("studio").urls[0] },
        noop,
      )
    ).source.sample,
  );
});
test("reject redirects, unsupported content, malformed and oversized HTML, ignore hidden material", () => {
  assert(responseAllowed(200, "text/html; charset=UTF-8", undefined, "200"));
  for (const status of [204, 301, 302, 307, 308, 400, 500])
    assert(!responseAllowed(status, "text/html", undefined, "0"));
  assert(!responseAllowed(200, "application/json", undefined, "0"));
  assert(!responseAllowed(200, "text/html", "gzip", "1"));
  assert(!responseAllowed(200, "text/html", undefined, "262145"));
  for (const input of [
    Buffer.alloc(262145),
    Buffer.from([0xff]),
    Buffer.from("<script>evil</script>"),
  ])
    assert.throws(() => pageText(input));
  assert.deepEqual(
    pageText(
      Buffer.from(
        '<h2>A &amp; B</h2><template>1</template><p hidden>2</p><noscript>3</noscript><p aria-hidden="true">4</p><style>5</style><span style="display: none">6</span><script>7</script><iframe>8</iframe><p>Wo&#x202e;rld</p>',
      ),
    ),
    ["A & B", "World"],
  );
});
test("pause stops an active read, prevents concurrent reads and rejects late responses", async () => {
  let done!: () => void;
  const gate = new Promise<void>((r) => (done = r));
  const reader = new PageReader(false, idle, allow, async () => {
    await gate;
    return Buffer.from("<p>late</p>");
  });
  const pending = reader.preview("studio", request, noop);
  await assert.rejects(reader.preview("studio", request, noop), /already/);
  reader.clear("studio");
  await assert.rejects(pending, /Could not read/);
  done();
});
test("page selection binds host evidence, employee and exact lines across a single project", async () => {
  const lab = new Lab(":memory:"),
    calls: string[] = [];
  const runner = new Runner(
    lab,
    async (_, p) => {
      calls.push(p);
      return { status: "ok", tokens: 2, text: "Draft" };
    },
    8,
    180000,
  );
  const desk = new OfficeService(new Conversations(runner));
  try {
    const read = () =>
      desk.pages.preview(
        "studio",
        { ...request, url: desk.pages.choices("studio").urls[0] },
        noop,
      );
    const got = await read();
    const peer = runner.team
      .apply("studio", { kind: "ownerHire", name: "Sam", role: "Researcher" })
      .employees.at(-1)!.id;
    const text = got.lines[3];
    const doc = {
      employee,
      text,
      name: "page.txt",
      confirm: true,
      fileHash: got.source.hash,
      excerptHash: hashText(text),
      pageToken: got.token,
      first: 4,
      last: 4,
    };
    const start = {
      id: randomUUID(),
      goal: "Check terms",
      employee,
      document: doc,
      limit: 4,
      due: "",
      recall: false,
    };
    for (const patch of [
      { text: "edited", excerptHash: hashText("edited") },
      { first: 5, last: 5 },
      { fileHash: hashText("another") },
      { employee: peer },
      { pageToken: randomUUID() },
    ])
      assert.throws(() =>
        desk.start("studio", {
          ...start,
          employee: ("employee" in patch && patch.employee) || employee,
          document: { ...doc, ...patch },
        }),
      );
    assert.throws(() =>
      desk.pages.verify(
        "cloud",
        got.token,
        { ...doc, nonce: "x", state: "Approved", at: 0 },
        text,
      ),
    );
    assert.equal(desk.list("studio").length, 0);
    const attempts = await Promise.allSettled([
      desk.act("studio", { ...start, kind: "start" }),
      desk.act("studio", { ...start, kind: "start", id: randomUUID() }),
    ]);
    assert.equal(attempts.filter((x) => x.status === "fulfilled").length, 1);
    while (desk.busy) await new Promise((resolve) => setImmediate(resolve));
    const [p] = desk.list("studio");
    assert.deepEqual(p.document?.page, got.source);
    assert(!JSON.stringify(desk.view("studio")).includes(got.token));
    assert.equal(p.document?.state, "Private draft");
    assert.equal(calls.length, 1);
    assert(calls[0].includes(text));
    assert(!calls[0].includes(got.lines[4]));
    assert(calls[0].includes(got.source.url));
    desk.change("studio", {
      op: "revokeDocument",
      revision: p.revision,
      id: p.id,
    });
    assert.equal(
      lab.db.prepare("SELECT COUNT(*) n FROM private_excerpts").get()?.n,
      0,
    );
    const fresh = await read();
    runner.holds.change("studio", true, 0);
    runner.holds.change("studio", false, 1);
    assert.throws(
      () =>
        desk.start("studio", {
          ...start,
          id: randomUUID(),
          document: { ...doc, pageToken: fresh.token },
        }),
      /expired/,
    );
    const timed = await read();
    const now = Date.now;
    try {
      Date.now = () => timed.expires;
      assert.throws(
        () =>
          desk.start("studio", {
            ...start,
            id: randomUUID(),
            document: { ...doc, pageToken: timed.token },
          }),
        /expired/,
      );
    } finally {
      Date.now = now;
    }
  } finally {
    lab.db.close();
  }
});

test("a host-approved signup homepage is scoped to signup and never opens sample or later reads", async () => {
  const pages = new PageReader(false, idle, "{}", async () =>
    Buffer.from("<main><h1>Example company website and inquiry guide</h1></main>"),
  new Map(), JSON.stringify([url]));
  assert.equal(pages.signupApproved(url), true);
  assert.deepEqual(pages.choices("studio").urls, []);
  await assert.rejects(pages.preview("studio", request, noop));
  const result = await pages.preview("studio", request, noop, undefined, true, true);
  assert.equal(result.source.url, url);
  pages.consume(result.token);
  const sampleReader = new PageReader(true, idle, "{}", undefined, new Map(), JSON.stringify([url]));
  assert.equal(sampleReader.signupApproved(url), false);
});
