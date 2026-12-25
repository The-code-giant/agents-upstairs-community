import { Lab } from "../../server/lab.ts";
import { serve } from "../../server/http.ts";
import { Backups } from "../../server/workspace/backup.ts";
import { Runner } from "../../server/runtime/runner.ts";
import { Setup } from "../../server/workspace/setup.ts";

export async function sourceFiles() {
  const l = new Lab(":memory:"),
    host = serve(l, "fixture"),
    b = new Backups(l),
    office = "studio",
    now = Date.now();
  try {
    const { key } = b.act(office, { op: "key" }) as { key: string };
    const insert = l.db.prepare("INSERT INTO knowledge VALUES(?,?,?,?,?)");
    for (const id of [
      "withdrawn",
      "kept",
      "two",
      "three",
      "four",
      "five",
      "six",
    ])
      insert.run(office, id, "source", "private " + id, "now");
    const file = (b.act(office, { op: "export", key }, now) as Buffer).toString(
      "base64",
    );
    b.act(office, { op: "check", file, key }, now);
    l.db.exec("DELETE FROM knowledge WHERE id='withdrawn'");
    const proof = b.act(office, { op: "history", file, key }, now) as {
      history: string;
      fingerprint: string;
    };
    return {
      office,
      key,
      copy: file,
      history: proof.history,
      fingerprint: proof.fingerprint,
    };
  } finally {
    await host.drain();
    l.db.close();
  }
}
export async function destination() {
  const lab = new Lab(":memory:", false),
    host = serve(lab, "fixture"),
    r = new Runner(lab);
  await new Setup(r).act("owner", {
    name: "Test Owner",
    password: "isolated-test-profile",
  });
  return {
    lab,
    r,
    host,
    async close() {
      await host.drain();
      lab.db.close();
    },
  };
}
