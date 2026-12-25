import { test } from "node:test";
import assert from "node:assert/strict";
import { pageText } from "../../../server/research/publicPage.ts";

const KiB = 1024,
  MiB = 1024 * KiB;
const html = (bytes: number): Buffer => {
  const head = "<!doctype html><html><body><p>",
    tail = "</p></body></html>";
  return Buffer.from(
    head + "a".repeat(bytes - head.length - tail.length) + tail,
  );
};
const rejects = (buf: Buffer, research?: boolean) =>
  assert.rejects(async () => pageText(buf, research));

test("rejects empty input", async () => {
  await rejects(Buffer.alloc(0));
  await rejects(Buffer.alloc(0), true);
});

test("rejects malformed UTF-8", async () => {
  const bad = Buffer.concat([
    Buffer.from("<p>"),
    Buffer.from([0xc3, 0x28, 0xff]),
    Buffer.from("</p>"),
  ]);
  await rejects(bad);
  await rejects(bad, true);
});

test("rejects ordinary pages over 256 KiB", async () => {
  await rejects(html(256 * KiB + 1));
  await rejects(html(256 * KiB + 1), false);
});

test("rejects research pages over 2 MiB", async () => {
  await rejects(html(2 * MiB + 1), true);
});

test("accepts a larger research page within the limit", async () => {
  const buf = html(1 * MiB);
  await rejects(buf);
  const text = await pageText(buf, true);
  assert.match(String(text), /a{1000}/);
});

test("ignores script content", async () => {
  const buf = Buffer.from(
    '<html><head><script>var secret = "SCRIPT_MARKER";</script></head>' +
      '<body><h1>Visible heading</h1><script type="module">alert("SCRIPT_MARKER")</script><p>Body text</p></body></html>',
  );
  const text = String(await pageText(buf));
  assert.match(text, /Visible heading/);
  assert.match(text, /Body text/);
  assert.doesNotMatch(text, /SCRIPT_MARKER|alert|var secret/);
});
test("only paired streamed sections are eligible in research", () => {
  const input = Buffer.from(
    '<body><template id="B:0"></template><div hidden id="S:0"><p>Public</p><span hidden>Private</span></div><script>$RR("B:0","S:0",[])</script><div hidden id="S:1">Other</div></body>',
  );
  assert.deepEqual(pageText(input, true), ["Public"]);
  assert.throws(() => pageText(input));
});

import { Lab } from "../../../server/lab.ts";
import { OfficeService } from "../../../server/operations/officeService.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { researchJourney } from "../../browser/research/researchJourney.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
test("research selection survives revision and SQLite reopen without leaking private chat", async (t) => {
  const path = join(tmpdir(), "cos-research-" + randomUUID() + ".sqlite");
  t.after(() => {
    for (const ext of ["", "-wal", "-shm"]) rmSync(path + ext, { force: true });
  });
  const lab = new Lab(path);
  const receipt = await researchJourney(lab).finally(() => lab.db.close());
  const reopened = new Lab(path);
  try {
    const desk = new OfficeService(new Conversations(new Runner(reopened)));
    const result = desk.view("studio").projects[0];
    assert.equal(result.acceptedInternally, true);
    assert.deepEqual(result.websiteSelection, receipt);
    assert.doesNotMatch(
      JSON.stringify(result.websiteSelection),
      /OMITTED_LINE|ONLY_RESEARCH/,
    );
  } finally {
    reopened.db.close();
  }
});

import { researchSource } from "../../browser/research/researchJourney.ts";
import type { Seat } from "../../../server/team/organization.ts";
test("research can inform hiring without granting access or sharing private answers", async t=>{
  const lab=new Lab(":memory:");
  t.after(()=>lab.db.close());
  const replies:string[]=[];
  const {desk,task,turn,attachment,prompts,readCount}=await researchSource(lab,replies);
  const o="studio", base=desk.view(o).seats;
  replies.push(JSON.stringify([...base,{...base[0],name:"Dana",specialty:"Writing",hire:{remit:"Draft briefs",voice:"Brief and clear",deliverable:"A short memo",packs:["Writing","Review","Review"]}}]));
  const source={message:turn.id,lines:[1],preview:attachment};
  const request={kind:"suggest",text:"Build a team",id:randomUUID(),source};
  for(const change of [{message:randomUUID()},{preview:attachment+"!"},{lines:[1,1]},{lines:[2]}])
    await assert.rejects(desk.act(o,{...request,source:{...source,...change}}));
  await assert.rejects(desk.act("cloud", request));
  assert.equal(prompts.length,2);
  const proposal=await desk.act(o,request);
  assert.equal(prompts.length,3);
  assert.match(prompts[2],/UNTRUSTED_PUBLIC_TEXT/);
  assert.doesNotMatch(prompts[2],/OMITTED_LINE|ONLY_RESEARCH/);
  assert.deepEqual(desk.view(o).seats,base);
  assert.deepEqual((proposal.seats as Seat[]).at(-1)?.hire?.packs,["Review"]);
  assert.equal(readCount(),1);
  assert.equal(task.attachment,attachment);
});
test("approved public sources cross the manager plan stop only after review",async t=>{
  const lab=new Lab(":memory:");
  t.after(()=>lab.db.close());
  const {desk,task,prompts,readCount}=await researchSource(lab,[
    JSON.stringify({action:"assign",employee:"Maya Chen",task:"Review claims",criteria:"Cite sources",reason:"Evidence review"}),
    "Draft citing [L1]", JSON.stringify({action:"finish",reason:"Verified citation"})
  ]);
  const o="studio", plan={...task,employee:"",planFirst:true};
  for(const patch of [{limit:2},{employee:task.employee},{sharedLines:[2]},{attachment:"wrong"},{document:{}}])
    await assert.rejects(desk.act(o,{...plan,...patch}));
  assert.equal(desk.list(o).length,0);
  await desk.act(o,plan);
  await desk.resume(o);
  const restored=new OfficeService(desk.c);
  await restored.resume(o);
  const p=restored.list(o)[0];
  assert.equal(p.state,"Needs input");
  assert.equal(p.tickets.length,0);
  assert.equal(prompts.length,3);
  assert.match(restored.proposalBlock(o,{...p,attachment:"edited"})!,/evidence changed/);
  const approve={id:p.id,op:"approvePlan",revision:p.revision,digest:p.proposal!.digest};
  restored.change(o,approve);
  assert.throws(()=>restored.change(o,approve));
  await restored.resume(o);
  assert.equal(restored.list(o)[0].state,"Ready");
  assert.equal(prompts.length,5);
  for(const text of prompts.slice(2)){
    assert.match(text,/UNTRUSTED_PUBLIC_TEXT/);
    assert.doesNotMatch(text,/OMITTED_LINE|ONLY_RESEARCH/);
  }
  assert.equal(readCount(),1);
});
