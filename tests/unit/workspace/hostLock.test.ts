import test from "node:test";
import assert from "node:assert/strict";
import { acquireHost } from "../../../server/workspace/hostLock.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { unlinkSync } from "node:fs";
test("one scheduler per root and clean reopen after release", () => {
  const file = join(tmpdir(), randomUUID());
  const close = acquireHost(file);
  try {
    assert.throws(() => acquireHost(file), /already has a host/);
  } finally {
    close();
  }
  acquireHost(file)();
  unlinkSync(file + ".host.sqlite");
});
