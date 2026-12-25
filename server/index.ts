import { chromePair } from "./workspace/chromePair.ts";
import { fileURLToPath } from "node:url";
import { acquireHost } from "./workspace/hostLock.ts";
import { randomBytes } from "node:crypto";
import { Lab } from "./lab.ts";
import { serve } from "./http.ts";
import { browserRegistration, reserveLocal, savePrivate, readDurablePause } from "./workspace/startup.ts";
async function start() {
  const ephemeral = process.env.COMPANYOS_EPHEMERAL === "1";
  const root = ".data";
  const slot = await reserveLocal(
    root,
    process.env.PORT ?? (ephemeral ? "0" : undefined),
  );
  const releaseHost = ephemeral
    ? undefined
    : acquireHost(".data/office.sqlite");
  if (!ephemeral && readDurablePause(".data/office.sqlite")) {
    slot.server.close();
    releaseHost?.();
    throw Error("Workspace paused. Open this workspace in the desktop app and choose Resume workspace from the Agents Upstairs menu when ready. Quit the desktop app before starting the browser host.");
  }
  const token = randomBytes(24).toString("base64url");
  const lab = new Lab(ephemeral ? ":memory:" : ".data/office.sqlite", false);
  if (!ephemeral && !process.send) {
    savePrivate(root, "browser-port", String(slot.port));
    savePrivate(root, "owner-key", token);
  }
  if (ephemeral && !process.send)
    savePrivate(root, "temporary-owner-key", token);
  const chrome = !ephemeral && !process.send && process.platform === "darwin" &&
    process.argv.includes("--open-chrome") ? chromePair(slot.port) : undefined;
  const registration = !ephemeral && !process.send ? browserRegistration(root) : undefined;
  const server = serve(
    lab,
    token,
    fileURLToPath(new URL("../dist", import.meta.url)),
    undefined,
    undefined,
    chrome?.consume,
    undefined,
    undefined,
    false,
    undefined,
    slot.server,
    undefined,
    registration,
  );
  server.once("close", () => registration?.clear());
  if (chrome) {
    process.on("SIGUSR2", chrome.show);
    chrome.show();
  }
  let stopping = false;
  async function stop() {
    if (stopping) return;
    stopping = true;
    if (chrome) process.off("SIGUSR2", chrome.show);
    if (!(await server.drain())) process.exit(1);
    lab.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    lab.db.close();
    releaseHost?.();
    process.exit(0);
  }
  if (process.send) process.once("disconnect", stop);
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  if (process.send) process.send({ port: slot.port, token });
  else {
    if (slot.moved)
      console.log(
        "The saved port was busy. Sign in again at the new address saved for this workspace.",
      );
    if (ephemeral)
      console.log(
        "Temporary office. Data is discarded on exit. Owner key saved to .data/temporary-owner-key.",
      );
    console.log("Agents Upstairs · http://127.0.0.1:" + slot.port);
  }
}
start().catch((err) => {
  console.error("Agents Upstairs could not start.", err.message);
  process.exit(1);
});
