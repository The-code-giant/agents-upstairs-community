import { strict as assert } from "node:assert";
import { test } from "node:test";
import { Lab } from "../../../server/lab.ts";
import { Vault } from "../../../server/workspace/vault.ts";
import { Obsidian } from "../../../server/knowledge/obsidian.ts";
import { serve } from "../../../server/http.ts";
import { editedNote } from "../../../sdk/extensions/markdown.ts";
import { execFileSync } from "node:child_process";

test("Obsidian ZIP round trips only current company notes, requiring a fresh and matching review", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const lab = new Lab(":memory:"),
    vault = new Vault(lab),
    bridge = new Obsidian(lab, vault);
  const original = vault.handle("studio", {
    kind: "save",
    days: 3,
    draft: { source: "../Design 🚀", text: "Review\n~~~\nsource 🐝" },
  })[0];
  vault.handle("cloud", {
    kind: "save",
    draft: { source: "Other", text: "Forbidden office" },
  });
  vault.handle("studio", {
    kind: "save",
    draft: {
      source: "Message.eml",
      text: "From: example@example.invalid\nSubject: raw message",
    },
  });
  const zip = bridge.export("studio");
  const files = JSON.parse(
    execFileSync(
      "python3",
      [
        "-c",
        "import sys,zipfile,io,json;z=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()));print(json.dumps({n:z.read(n).decode() for n in z.namelist()}))",
      ],
      { input: zip, encoding: "utf8" },
    ),
  );
  assert.deepEqual(Object.keys(files), [
    "studio/" + original.id + ".md",
    "studio/Index.md",
  ]);
  assert.match(files["studio/Index.md"], /Plaintext/);
  assert.doesNotMatch(JSON.stringify(files), /Forbidden office|raw message/);
  const meta = editedNote(files["studio/" + original.id + ".md"]);
  assert.equal(meta.text, original.text);
  const proposal = { ...meta, text: "Revised" };
  const preview = { kind: "preview", proposal };
  assert.throws(() => bridge.transfer("cloud", preview));
  for (const fields of [
    { root: "1".repeat(64) },
    { revision: "0".repeat(64) },
    { text: "password=bad" },
    { text: "Subject: raw" },
    { text: "a".repeat(1251) },
  ])
    assert.throws(() =>
      bridge.transfer("studio", {
        ...preview,
        proposal: { ...proposal, ...fields },
      }),
    );
  const result = bridge.transfer("studio", preview);
  assert("digest" in result);
  assert.equal(vault.read("studio", "source")[0].text, original.text);
  const confirm = { kind: "confirm", proposal, digest: result.digest };
  assert.throws(() =>
    bridge.transfer("studio", {
      ...confirm,
      proposal: { ...proposal, text: "other" },
    }),
  );
  bridge.transfer("studio", confirm);
  assert.throws(() => bridge.transfer("studio", confirm));
  const updated = vault.read("studio", "Revised")[0];
  assert.equal(updated.expires, original.expires);
  assert.equal(vault.history("studio", updated.id)[0].text, original.text);
  assert.ok(bridge.export("studio").includes("studio/" + original.id + ".md"));
  t.mock.timers.tick(3 * 86400000);
  assert.throws(() =>
    bridge.transfer("studio", {
      kind: "preview",
      proposal: { ...proposal, revision: updated.id },
    }),
  );
  assert.ok(!bridge.export("studio").includes("Revised"));
  lab.db.close();
});

test("export and edited file endpoints require the local owner", async () => {
  const lab = new Lab(":memory:"),
    server = serve(lab, "fixture");
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  try {
    const a = server.address();
    assert(a && typeof a !== "string");
    const base = "http://127.0.0.1:" + a.port;
    assert.equal((await fetch(base + "/api/studio/obsidian.zip")).status, 401);
    for (const kind of ["preview", "confirm", "compareFolder"])
      assert.equal(
        (
          await fetch(base + "/api/studio/notes", {
            method: "POST",
            headers: { origin: base, "Content-Type": "application/json" },
            body: JSON.stringify({ kind }),
          })
        ).status,
        401,
      );
  } finally {
    server.close();
    lab.db.close();
  }
});

test("three-way review is bound to the live head, ancestry, wording and stricter expiry", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const lab = new Lab(":memory:"),
    v = new Vault(lab),
    b = new Obsidian(lab, v);
  t.after(() => lab.db.close());
  const save = (text: string, previous?: string, days = 10) =>
    v.handle("studio", {
      kind: "save",
      draft: { source: "Delivery", text },
      previous,
      days,
    })[0];
  const original = save("Monday", undefined, 3);
  const proposal = {
    office: "studio",
    root: original.id,
    revision: original.id,
    text: "Wednesday",
  };
  const preview = { kind: "preview", proposal };
  const read = (input: object) => b.transfer("studio", input);
  const initial = read(preview);
  assert(initial.state === "ready");
  const second = save("Tuesday", original.id);
  assert.throws(
    () => read({ ...preview, kind: "confirm", digest: initial.digest }),
    /changed/,
  );
  const conflict = read(preview);
  assert(conflict.state === "conflict");
  assert.equal(conflict.original, "Monday");
  assert.equal(conflict.before, "Tuesday");
  assert.equal(conflict.expires, original.expires);
  assert.equal(
    read({ ...preview, proposal: { ...proposal, text: "Monday" } }).state,
    "unchanged",
  );
  const resolution = { against: second.id, text: "Tuesday or Wednesday" };
  for (const text of [
    "password=bad",
    "From: mail",
    "a".repeat(1251),
    "Tuesday",
  ]) {
    assert.throws(() =>
      read({ ...preview, resolution: { ...resolution, text } }),
    );
  }
  const merge = read({ ...preview, resolution });
  assert(merge.state === "ready");
  const confirm = {
    ...preview,
    kind: "confirm",
    resolution,
    digest: merge.digest,
  };
  assert.throws(() =>
    read({ ...confirm, resolution: { ...resolution, text: "Changed" } }),
  );
  const third = save("Friday", second.id);
  assert.throws(() => read(confirm), /changed/);
  const newResolution = { against: third.id, text: "Friday or Wednesday" };
  const final = read({ ...preview, resolution: newResolution });
  assert(final.state === "ready");
  read({ ...confirm, resolution: newResolution, digest: final.digest });
  const [head] = v.read("studio");
  assert.equal(head.text, newResolution.text);
  assert.equal(head.expires, original.expires);
  assert.equal(v.history("studio", head.id).length, 3);
  assert.equal(read(preview).state, "unchanged");
  assert.equal(b.fingerprints("studio").length, 1);
  assert.equal(b.fingerprints("cloud").length, 0);
  v.handle("studio", { kind: "forget", id: head.id });
  assert.throws(() => read(preview));
  assert.equal(lab.db.prepare("SELECT * FROM note_import").all().length, 0);
  assert.equal(lab.db.prepare("SELECT * FROM note_archive").all().length, 0);
});

test("purged, unrelated, foreign and unsafe ancestors cannot authorize a merge", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const lab = new Lab(":memory:"),
    v = new Vault(lab),
    b = new Obsidian(lab, v);
  t.after(() => lab.db.close());
  const save = (source: string, text: string, previous?: string) =>
    v.handle("studio", { kind: "save", draft: { source, text }, previous })[0];
  const root = save("Old", "Exported");
  const current = save("Old", "Current", root.id);
  const other = save("Other", "Other");
  const check = (revision: string) =>
    b.transfer("studio", {
      kind: "preview",
      proposal: { office: "studio", root: root.id, revision, text: "On disk" },
    });
  assert.throws(() => check(other.id));
  assert.equal(check(root.id).state, "conflict");
  t.mock.timers.tick(31 * 86400000);
  assert.throws(() => check(root.id), /no longer available/);
  assert.equal(check(current.id).state, "ready");
});
