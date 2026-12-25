import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

export const image =
  "node@sha256:5ec23b7c622b00547753bc6ffd78085dd868a68aeb41c8e0a1418f033e13d96d";
export const receipt = z
  .object({
    nonce: z.string().uuid(),
    image: z.literal(image),
    patch: z.string().regex(/^[0-9a-f]{64}$/),
    output: z.string().regex(/^[0-9a-f]{64}$/),
    json: z.boolean(),
    added: z.number().int().min(0).max(1024),
    removed: z.number().int().min(0).max(1024),
  })
  .strict();
export type Receipt = z.infer<typeof receipt>;
export class ContainerError extends Error {}
export const fingerprint = (s: string) =>
  createHash("sha256").update(s).digest("hex");
// This program is fixed. Only stdin carries untrusted bytes. Never run the proposal.
const script = String.raw`
const fs=require("node:fs"),hash=s=>require("node:crypto").createHash("sha256").update(s).digest("hex")
const proc=p=>fs.readFileSync(p,"utf8").trim()
const status=proc("/proc/self/status")
const [quota,period]=proc("/sys/fs/cgroup/cpu.max").split(" ").map(Number)
if(process.getuid()!==65534||!/^CapEff:\s+0+$/m.test(status)||!/^NoNewPrivs:\s+1$/m.test(status)||
 Object.keys(require("node:os").networkInterfaces()).some(k=>k!=="lo")||
 !proc("/proc/mounts").split("\n").some(l=>l.split(" ")[1]==="/"&&l.split(" ")[3].startsWith("ro,"))||
 !(Number(proc("/sys/fs/cgroup/pids.max"))<=32&&Number(proc("/sys/fs/cgroup/memory.max"))<=134217728&&quota/period<=0.5))process.exit(2)
const fail=error=>{console.log(JSON.stringify({error}));process.exit(0)}
const {nonce,patch,before,json,image}=JSON.parse(fs.readFileSync(0,"utf8"))
const lines=patch.split("\n")
if(lines.pop()!==""||lines.length<5)fail("patch")
const header=lines[3],body=lines.slice(4)
let old="",next="",added=0,removed=0
for(const line of body){
 if(!/^[+ -]/.test(line))fail("patch")
 if(line[0]!=="+")old+=line.slice(1)+"\n";else added++
 if(line[0]!=="-")next+=line.slice(1)+"\n";else removed++
}
if(hash(old)!==before||header!=="@@ -1,"+(body.length-added)+" +1,"+(body.length-removed)+" @@")fail("patch")
if(/^\s*(?:<{7}|>{7}|={7}|\|{7})(?:\s|$)/m.test(next))fail("markers")
if(json)try{JSON.parse(next)}catch{fail("json")}
console.log(JSON.stringify({nonce,image,patch:hash(patch),output:hash(next),json,added,removed}))
`;
const unavailable =
  "Docker check unavailable. Check the local Docker socket, pinned Node image and resource controls. Your edit is still here.";
const canceled = "Docker check stopped. Compare again when ready.";
type Execute = (
  args: string[],
  input: string,
  signal: AbortSignal,
  name: string,
) => Promise<string>;
const docker: Execute = async (args, input, signal, name) => {
  const dir = mkdtempSync(join(tmpdir(), "companyos-docker-"));
  const cli = (a: string[], cleanup = false) =>
    new Promise<string>((resolve, reject) => {
      const proc = execFile(
        "docker",
        ["--config", dir, "--host", "unix:///var/run/docker.sock", ...a],
        {
          cwd: dir,
          env: { HOME: dir, PATH: process.env.PATH },
          encoding: "utf8",
          maxBuffer: 4096,
          timeout: cleanup ? 3000 : 12000,
          killSignal: "SIGKILL",
          signal: cleanup ? undefined : signal,
        },
        (e, out) => (e ? reject(e) : resolve(out)),
      );
      proc.stdin?.on("error", () => {});
      proc.stdin?.end(cleanup ? "" : input);
    });
  try {
    return await cli(args);
  } catch {
    // Only the one-use name generated here can be removed. The inner timeout
    // and --rm also bound lifetime if the host disappears before cleanup.
    await cli(["rm", "-f", name], true).catch(() => {});
    throw new ContainerError(signal.aborted ? canceled : unavailable);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};
let running = false;
export async function checkContainer(
  file: string,
  original: string,
  text: string,
  patch: string,
  signal: AbortSignal,
  execute: Execute = docker,
) {
  if (signal.aborted) throw new ContainerError(canceled);
  if (running)
    throw new ContainerError(
      "A Docker check is running. Wait for it to finish and compare again.",
    );
  const nonce = randomUUID(),
    name = "companyos-check-" + nonce,
    json = /\.json$/i.test(file);
  const args = [
    "run",
    "-i",
    "--name",
    name,
    "--rm",
    "--pull=never",
    "--network=none",
    "--read-only",
    "--user=65534:65534",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    "--pids-limit=32",
    "--memory=128m",
    "--memory-swap=128m",
    "--cpus=0.5",
    "--log-driver=none",
    "--entrypoint=/usr/bin/timeout",
    image,
    "-s",
    "KILL",
    "6",
    "/usr/local/bin/node",
    "-e",
    script,
  ];
  running = true;
  try {
    const out = await execute(
      args,
      JSON.stringify({
        nonce,
        image,
        json,
        patch,
        before: fingerprint(original),
      }),
      signal,
      name,
    );
    if (signal.aborted) throw new ContainerError(canceled);
    let result;
    try {
      result = JSON.parse(out);
    } catch {
      throw new ContainerError(unavailable);
    }
    if (result?.error === "markers")
      throw new ContainerError(
        "Resolve the merge markers in the proposed file before reviewing.",
      );
    if (result?.error === "json")
      throw new ContainerError(
        "The proposed JSON is invalid. Fix the syntax and compare again.",
      );
    const parsed = receipt.safeParse(result);
    const body = patch.split("\n").slice(4);
    if (
      !parsed.success ||
      parsed.data.nonce !== nonce ||
      parsed.data.json !== json ||
      parsed.data.patch !== fingerprint(patch) ||
      parsed.data.output !== fingerprint(text) ||
      parsed.data.added !== body.filter((l) => l.startsWith("+")).length ||
      parsed.data.removed !== body.filter((l) => l.startsWith("-")).length
    )
      throw new ContainerError(
        "The Docker result did not match this change. Compare again.",
      );
    return parsed.data;
  } finally {
    running = false;
  }
}
