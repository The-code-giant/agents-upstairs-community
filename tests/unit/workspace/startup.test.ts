import { sourceFiles } from "../../fixtures/restoreFixture.ts";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  existsSync,
  readFileSync,
  rmSync,
  writeFileSync,
  statSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  requirements,
  reserveLocal,
  readDurablePause,
} from "../../../server/workspace/startup.ts";
test("startup rejects unsupported runtime, low space, reserved and busy ports before workspace creation", async (t) => {
  const base = mkdtempSync(join(tmpdir(), "cos-first-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, "new");
  assert.throws(() => requirements("22.22.0", 10n ** 10n), /Node/);
  assert.throws(() => requirements("24.0.0", 1n), /Free/);
  for (const value of ["4318", "1", "1.2", "65536", "-1", "bad"])
    await assert.rejects(reserveLocal(root, value), /PORT/);
  const taken = await reserveLocal(base, "0");
  t.after(() => {
    taken.server.close();
  });
  await assert.rejects(
    reserveLocal(root, String(taken.port)),
    /already in use/,
  );
  assert(!existsSync(root));
  writeFileSync(join(base, "browser-port"), "4318");
  await assert.rejects(reserveLocal(base), /reserved/);
  assert.equal(readFileSync(join(base, "browser-port"), "utf8"), "4318");
});
test(
  "real launch leaves busy host untouched, protects keys on collision and remembers fallback across restart",
  { timeout: 30000 },
  async (t) => {
    const base = mkdtempSync(join(tmpdir(), "cos-boot-"));
    const root = join(base, ".data");
    const taken = await reserveLocal(root, "0");
    const path = (n: string) => join(root, n);
    writeFileSync(path("browser-port"), String(taken.port));
    const launch = async (port?: string, fail = false) => {
      const child = spawn(
        process.execPath,
        ["--import", import.meta.resolve("tsx"), resolve("server/index.ts")],
        {
          cwd: base,
          env: { HOME: base, PATH: "", ...(port ? { PORT: port } : {}) },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      const done = once(child, "exit");
      t.after(() => {
        if (child.exitCode === null && child.signalCode === null)
          child.kill("SIGKILL");
      });
      let err = "";
      child.stderr.on("data", (d) => (err += d));
      if (fail) {
        assert.equal((await done)[0], 1);
        return err;
      }
      const result = await Promise.race([
        new Promise<string>((resolve) => {
          let out = "";
          child.stdout.on("data", (d) => {
            out += d;
            const match = /127\.0\.0\.1:(\d+)\n/.exec(out);
            if (match) resolve(match[1]);
          });
        }),
        done.then(() => {
          throw Error(err);
        }),
      ]);
      return {
        port: result,
        crash: async () => {
          assert(child.kill("SIGKILL"));
          assert.equal((await done)[1], "SIGKILL");
        },
        stop: async () => {
          child.kill("SIGTERM");
          assert.equal((await done)[0], 0);
        },
      };
    };
    try {
      assert.match(
        String(await launch(String(taken.port), true)),
        /already in use/,
      );
      assert(!existsSync(path("office.sqlite")));
      assert(!existsSync(path("owner-key")));
      const first = await launch();
      assert(typeof first !== "string");
      assert.notEqual(Number(first.port), taken.port);
      assert.notEqual(first.port, "4318");
      assert.equal(readFileSync(path("browser-port"), "utf8"), first.port);
      const key = readFileSync(path("owner-key"), "utf8");
      if (process.platform !== "win32")
        assert.equal(statSync(path("owner-key")).mode & 0o077, 0);
      assert.match(String(await launch("0", true)), /already has a host/);
      assert.equal(readFileSync(path("owner-key"), "utf8"), key);
      assert.equal(readFileSync(path("browser-port"), "utf8"), first.port);
      assert.equal(
        (
          await fetch("http://127.0.0.1:" + first.port + "/api/portfolio", {
            headers: { authorization: "Bearer " + key },
          })
        ).status,
        200,
      );
      const files = await sourceFiles();
      const url = "http://127.0.0.1:" + first.port;
      async function post(route: string, input: unknown, origin = url) {
        return fetch(url + "/api/" + route, {
          method: "POST",
          headers: {
            authorization: "Bearer " + key,
            origin,
            "content-type": "application/json",
          },
          body: JSON.stringify(input),
        });
      }
      assert.equal((await post("restore-office", files)).status, 409);
      assert.equal(
        (
          await post("setup", {
            kind: "owner",
            data: { name: "Local Owner", password: "private-test-only" },
          })
        ).status,
        200,
      );
      assert.equal(
        (await post("restore-office", files, "https://wrong.invalid")).status,
        403,
      );
      const preview = await post("restore-office", files);
      assert.equal(preview.status, 200);
      const { id } = (await preview.json()) as { id: string };
      const created = await post("restore-office", {
        ...files,
        approval: { id, reconciled: true },
      });
      assert.equal(created.status, 200);
      const { office } = (await created.json()) as { office: string };
      assert.match(office, /^org[a-f0-9]+$/);
      assert.match(String(await launch("0", true)), /already has a host/);
      assert(readFileSync(path("owner-key"), "utf8") === key);
      await first.crash();
      const second = await launch();
      assert(typeof second !== "string");
      assert.equal(second.port, first.port);
      assert.notEqual(readFileSync(path("owner-key"), "utf8"), key);
      await assertPrivateRecoveryDrill(
        url,
        office,
        key,
        readFileSync(path("owner-key"), "utf8"),
        files.key,
      );
      await second.stop();
      const keyBeforePause = readFileSync(path("owner-key"), "utf8");
      const saved = new DatabaseSync(path("office.sqlite"));
      saved.exec("UPDATE duty_control SET paused=1 WHERE id=1");
      saved.close();
      assert.equal(readDurablePause(path("office.sqlite")), true);
      assert.match(String(await launch("0", true)), /Resume workspace/);
      assert.equal(readFileSync(path("owner-key"), "utf8"), keyBeforePause);
      assert.equal(readFileSync(path("browser-port"), "utf8"), second.port);
      assert.equal(readDurablePause(path("office.sqlite")), true);
      const resumed = new DatabaseSync(path("office.sqlite"));
      resumed.exec("UPDATE duty_control SET paused=0 WHERE id=1");
      resumed.close();
      const third = await launch();
      assert(typeof third !== "string");
      assert.equal(third.port, second.port);
      await third.stop();
      const db = new DatabaseSync(path("office.sqlite"), { readOnly: true });
      try {
        assert.equal(
          db
            .prepare(
              "select held from execution_holds where scope=? order by revision desc limit 1",
            )
            .get(office)?.held,
          1,
        );
        assert.equal(
          db.prepare("pragma integrity_check").get()?.integrity_check,
          "ok",
        );
        assert.equal(
          db.prepare("select count(*) n from companies").get()?.n,
          1,
        );
      } finally {
        db.close();
      }
    } finally {
      taken.server.close();
      rmSync(base, { recursive: true, force: true });
    }
  },
);

async function assertPrivateRecoveryDrill(
  base: string,
  office: string,
  previous: string,
  current: string,
  key: string,
): Promise<void> {
  const staleRes = await fetch(`${base}/api/portfolio`, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${previous}`,
    },
  });
  assert.equal(
    staleRes.status,
    401,
    "stale token must return 401 on /api/portfolio",
  );

  const backupsUrl = `${base}/api/${encodeURIComponent(office)}/backups`;

  const backupsRes = await fetch(backupsUrl, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${current}`,
    },
  });
  assert.equal(
    backupsRes.status,
    200,
    "fresh host token must access office backups",
  );
  const backups = (await backupsRes.json()) as { recovered?: unknown };
  assert.ok(backups.recovered, "backups response must contain recovered data");
  const readRes = await fetch(backupsUrl, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${current}`,
      Origin: base,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      op: "readRecovered",
      key,
      section: "notes",
      offset: 0,
    }),
  });
  assert.equal(readRes.status, 200, "readRecovered POST must return 200");
  const page = (await readRes.json()) as { total?: unknown; rows?: unknown };
  assert.equal(page.total, 6, "readRecovered total must be 6");
  assert.ok(Array.isArray(page.rows), "readRecovered rows must be an array");
  assert.equal(page.rows.length, 5, "readRecovered rows length must be 5");
}

test("preflight leaves a first install alone and rejects unreadable pause state", (t) => {
  const base = mkdtempSync(join(tmpdir(), "cos-pause-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const file = join(base, "office.sqlite");
  assert.equal(readDurablePause(file), false);
  assert(!existsSync(file));
  const db = new DatabaseSync(file);
  try {
    assert.equal(readDurablePause(file), false);
    db.exec(
      "CREATE TABLE duty_control(id INTEGER PRIMARY KEY, paused INTEGER)",
    );
    assert.throws(() => readDurablePause(file), /verify/);
    db.exec("INSERT INTO duty_control VALUES(1,2)");
    assert.throws(() => readDurablePause(file), /verify/);
    db.exec("UPDATE duty_control SET paused=1");
    assert.equal(readDurablePause(file), true);
    db.exec("INSERT INTO duty_control VALUES(2,0)");
    assert.throws(() => readDurablePause(file), /verify/);
  } finally {
    db.close();
  }
});
