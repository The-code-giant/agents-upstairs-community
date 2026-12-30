import {backupStops,type BackupStop,type BackupStatus} from "../../src/recovery/backupStatus.ts";
import type {Project} from "../projects/projects.ts";
import {assignment,consent,fingerprint} from "../projects/advanceBackup.ts";
import { projectQuota } from "../projects/projectQuota.ts";
import { eligible, recoveries, reserveRecovery, type Recovery } from "../projects/projectRecovery.ts";
import { projectOffer, attachDraft } from "../projects/portableProject.ts";
import type { OfficeService } from "../operations/officeService.ts";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Office } from "../../src/contracts.ts";
import type { Runner, Job } from "../runtime/runner.ts";
import { isOffice } from "../lab.ts";
import { draftOption } from "../runtime/runSettings.ts";
import {
  configured,
  hashLocal,
  isLocalModel,
  LocalError,
  trial,
  type Transport,
} from "../runtime/lmStudio.ts";
import { offerNote, noteAttempt, finishPrimary } from "../knowledge/portableNote.ts";
import { adapter } from "../runtime/ollama.ts";
const changed = "Permission or model changed. Check the local model again.";
const confirmation = { ticket: z.string().uuid(), confirm: z.literal(true) };
const command = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("check"), model: z.string().max(80).optional() }).strict(),
  z.object({ kind: z.literal("trial"), ...confirmation }).strict(),
  z
    .object({
      kind: z.literal("draft"),
      ...confirmation,
      recovery: z.strictObject({seal:z.string().regex(/^[a-f0-9]{64}$/),nonSensitive:z.literal(true)}).optional(),
      handoff: z
        .object({
          seal: z.string().regex(/^[a-f0-9]{64}$/),
          nonSensitive: z.literal(true),
          approveBoth: z.literal(true),
          project: z.string().regex(/^[a-f0-9]{64}$/).optional(),
        })
        .strict()
        .optional(),
      brief: z.string().trim().min(8).max(600),
    })
    .strict(),
]);
type Grant = {
  ticket: string;
  stamp: number;
  pin: string;
  snapshot: string;
  proof?: string;
  seal?: string;
  offer?: ReturnType<typeof offerNote>;
};
export type LocalState = {
  state: "detected" | "passed" | "draft" | "failed";
  ticket?: string;
  expires?: number;
  endpoint?:{employee:string;address:string;digest?:string};
  employee?: string;
  model?: string;
  revision?: string;
  event?: string;
  tokens?: number;
  offer?: ReturnType<typeof offerNote>;
  recoveries?: Recovery[];
  tracking?: ReturnType<typeof projectOffer>;
  project?: string;
  deliveredBy?: string;
  output?: string;
  reason?: string;
};
class BackupError extends LocalError {
  constructor(readonly code:BackupStop,message:string){super(message)}
}
export class LocalDesk {
  private readonly pending=new Map<string,{grant:Grant;approval:string;fingerprint:string;chain:string;briefHash:string;checking?:boolean}>();
  private prune(){
    for(const [key,{grant,checking}] of this.pending){
      const age=Date.now()-grant.stamp;
      if(!checking && (age<0 || age>=600000))this.pending.delete(key);
    }
  }
  arm(d:OfficeService,o:Office,a:Record<string,unknown>){
    this.prune();
    const approval=consent.parse(a.backup),grant=this.grants.get(o);
    const {pin,employee,provider}=this.context(o);
    if(this.busy.has(o)||!grant?.offer||!grant.proof||grant.ticket!==approval.ticket||
      grant.pin!==pin||Date.now()<grant.stamp||Date.now()-grant.stamp>=600000||
      !this.proofValid(o,grant)||offerNote(this.r,o,employee,pin,grant.snapshot,grant.proof)?.seal!==grant.offer.seal)
      throw new LocalError(changed);
    const chain=projectOffer(d,o,employee,grant.offer.seal);
    if(!chain)throw new LocalError(changed);
    const p=assignment(d,o,a,employee,chain,provider.label,grant.stamp+600000);
    this.grants.delete(o);
    this.pending.set(o+"/"+p.id,{grant,approval:p.backupApproval!.id,chain:chain.seal,briefHash:hashLocal(approval.brief),fingerprint:fingerprint(o,p)});
  }
  private proofValid(o:Office,grant:Grant){
    if(!grant.proof)return true;
    const row=this.r.db.prepare("SELECT body FROM work WHERE office=? AND event=?").get(o,grant.proof);
    return !!row && hashLocal(String(row.body))===grant.seal;
  }
  private recorded(o:Office,p:Project):BackupStop|undefined {
    if(!p.backupApproval?.id||p.backupApproval.step!==p.step)return;
    const row=this.r.db.prepare("SELECT action FROM journal WHERE office=? AND actor='Backup' AND ref=? ORDER BY seq DESC LIMIT 1").get(o,p.backupApproval.id);
    return row && (Object.keys(backupStops) as BackupStop[]).find(k=>backupStops[k]===row.action);
  }
  private record(o:Office,p:Project,code:BackupStop){
    if(!p.backupApproval?.id||p.backupApproval.step!==p.step)return;
    this.r.db.prepare(`INSERT INTO journal(office,at,actor,action,ref)
      SELECT office,?,'Backup',?,? FROM projects WHERE office=? AND id=? AND revision=? AND json_extract(body,'$.step')=? AND json_extract(body,'$.backupApproval.id')=?`)
      .run(Date.now(),backupStops[code],p.backupApproval.id,o,p.id,p.revision,p.step,p.backupApproval.id);
  }
  statusFor(o:Office,p:Project):BackupStatus|undefined{
    const info=p.backupApproval;
    if(!info||p.state!=="Assigned"||info.step!==p.step)return;
    const saved=this.recorded(o,p);
    if(saved)return saved;
    if(Date.now()>=info.expires)return "expired";
    const permit=this.pending.get(o+"/"+p.id);
    if(!permit||permit.approval!==info.id)return "inactive";
    if(fingerprint(o,p)!==permit.fingerprint)return "changed";
    return permit.checking?"checking":"approved";
  }
  withdraw(d:OfficeService,o:Office,id:string,step:string,approval:string){
    const key=o+"/"+id;
    this.r.transaction(()=>{
      const p=d.list(o).find(x=>x.id===id&&x.step===step);
      if(!p||p.backupApproval?.id!==approval||!this.pending.has(key)||!["approved","checking"].includes(this.statusFor(o,p)??""))
        throw new LocalError("The step changed. Check Work before taking another action.");
      this.record(o,p,"revoked");
    });
    this.pending.delete(key);
  }
  async afterPrimary(d:OfficeService,o:Office,id:string){
    this.prune();
    const key=o+"/"+id,permit=this.pending.get(key);
    if(!permit||permit.checking)return;
    const p=d.list(o).find(x=>x.id===id);
    if(!p||p.backupApproval?.id!==permit.approval||this.recorded(o,p)){
      this.pending.delete(key);
      return;
    }
    if(fingerprint(o,p)!==permit.fingerprint||d.paused()){
      this.record(o,p,"changed");
      this.pending.delete(key);
      return;
    }
    if(!projectQuota(this.r,o,p))return;
    permit.checking=true;
    let stop:BackupStop|undefined;
    try{
      const {grant}=permit;
      const chain=projectOffer(d,o,p.actor,grant.offer!.seal);
      if(!chain||chain.seal!==permit.chain){stop="changed";return}
      const offer=eligible(d,o,p,p.actor,chain);
      if(!offer||hashLocal(offer.brief)!==permit.briefHash){stop="changed";return}
      await this.run(o,{kind:"draft",brief:offer.brief,ticket:grant.ticket,confirm:true,
        recovery:{seal:offer.seal,nonSensitive:true}},new AbortController().signal,
        ()=>!d.paused()&&this.pending.get(key)===permit,undefined,undefined,d,grant);
    }catch(err){
      stop=Date.now()>=permit.grant.stamp+600000?"expired":
        err instanceof BackupError?err.code:err instanceof LocalError?"changed":"failed";
    }finally{
      if(this.pending.get(key)===permit){
        this.pending.delete(key);
        if(stop)this.record(o,p,stop);
      }
    }
  }
  private grants = new Map<Office, Grant>();
  private busy = new Set<Office>();
  constructor(
    private r: Runner,
    private disabled: boolean,
    private send?: Transport,
    private config = configured,
  ) {
    r.settings.localDraft = (office, employee) => {
      if (!isOffice(office)) return;
      const status = this.status(office);
      if (status?.employee === employee) return status.option?.model;
    };
  }
  status(o: Office) {
    const target = this.config(o);
    if (this.disabled || !target) return null;
    const { label, address, engine, digest } = adapter(target, this.send);
    const endpoint = { label, address, engine, digest };
    try {
      const { model, name, employee, option } = this.context(o);
      return { ...endpoint, model, name, employee, option, blocked: "" };
    } catch (err) {
      return {
        ...endpoint,
        employee:undefined,
        option: undefined,
        model: "",
        name: "",
        blocked:
          err instanceof LocalError
            ? err.message
            : "The researcher is unavailable. Check Team.",
      };
    }
  }
  recoveryLabel(d:OfficeService,o:Office,p:import("../projects/projects.ts").Project) {
    try {
      const {employee,provider}=this.context(o);
      const chain=projectOffer(d,o,employee,"preview");
      if(chain && this.r.notePath() && this.r.connectionCurrent() && eligible(d,o,p,employee,chain))return provider.label;
    }catch{}
  }
  private context(o: Office) {
    const target = this.config(o);
    if (this.disabled || !target)
      throw new LocalError(
        "This host has not enabled local drafts for this office.",
      );
    const { employee, model } = target;
    const provider = adapter(target, this.send);
    const r = this.r;
    const profile = r.settings.policy(o, employee);
    const office = r.holds.state(o),
      person = r.holds.employee(o, employee);
    const staff = r.team.get(o).employees.find((e) => e.id === employee);
    if (
      !staff ||
      staff.role !== "Researcher" ||
      !r.team.authorized(o, employee)
    )
      throw new LocalError(
        "The configured researcher is unavailable. Check Team.",
      );
    if (profile.locked)
      throw new LocalError(
        "This researcher has a fixed Codex lock. Review their settings in Team.",
      );
    if (office.held || person.held || !r.capacity(o).limit)
      throw new LocalError("The office or researcher is paused.");
    const option = draftOption(o, target);
    const saved = r.settings.get(o, employee);
    if (isLocalModel(saved.model) && (saved.model !== option.model || saved.effort !== "low"))
      throw new LocalError("The saved local model changed. Review the researcher’s defaults in Team.");
    const version = r.lab.get(o).history.at(-1)!.id;
    return {
      model,
      employee,
      option,
      name: staff.name,
      version,
      provider,
      pin: hashLocal([
        provider.engine,
        provider.address,
        o,
        target,
        staff.name,
        profile.revision,
        office.revision,
        person.revision,
        version,
      ]),
    };
  }
  async run(
    o: Office,
    input: unknown,
    signal: AbortSignal,
    allowed: () => boolean,
    confirm?: (s: string) => Promise<boolean>,
    expected?: string,
    desk?: OfficeService,
    reservedGrant?: Grant,
  ): Promise<LocalState> {
    const parsed = command.safeParse(input);
    if (!parsed.success)
      throw new LocalError("Review the request and confirm it once.");
    if (this.busy.has(o))
      throw new BackupError("busy",
        "A local request is in progress. Wait for its receipt.",
      );
    this.busy.add(o);
    try {
      const c = parsed.data,
        r = this.r,
        ctx = this.context(o);
      const { model, employee, name, pin, version, provider } = ctx;
      const { label, engine, address, digest } = provider;
      if (expected && expected !== engine) throw new LocalError(changed);
      const valid = () => {
        try {
          return !signal.aborted && allowed() && this.context(o).pin === pin;
        } catch {
          return false;
        }
      };
      const previous = reservedGrant ?? this.grants.get(o);
      const issue = (snapshot: string, proof?: string) => {
        const grant = {
          offer: proof
            ? offerNote(r, o, employee, pin, snapshot, proof)
            : undefined,
          stamp: Date.now(),
          ticket: randomUUID(),
          snapshot,
          pin,
          proof,
          seal: proof
            ? hashLocal(
                String(
                  r.db
                    .prepare("SELECT body FROM work WHERE office=? AND event=?")
                    .get(o, proof)?.body,
                ),
              )
            : undefined,
        };
        this.grants.set(o, grant);
        const tracking=grant.offer && projectOffer(desk,o,employee,grant.offer.seal);
        return {
          model,
          employee: name,
          endpoint:{employee,address,digest},
          offer: grant.offer,
          tracking,
          recoveries:tracking && desk ? recoveries(desk,o,employee,tracking):undefined,
          ticket: grant.ticket,
          expires: grant.stamp + 600000,
          revision: snapshot.slice(0, 12),
        };
      };
      if (!valid()) throw new LocalError(changed);
      if (c.kind === "check") {
        if (c.model !== undefined && c.model !== ctx.option.model)
          throw new LocalError(changed);
        this.grants.delete(o);
        const snapshot = await provider.inspect(signal);
        if (!valid()) throw new LocalError(changed);
        return { state: "detected", ...issue(snapshot) };
      }
      if (
        !previous ||
        previous.ticket !== c.ticket ||
        !!previous.proof !== (c.kind === "draft")
      )
        throw new LocalError(
          "Confirmation expired or already used. Check the local model again.",
        );
      if(!reservedGrant)this.grants.delete(o);
      const proofValid=()=>this.proofValid(o,previous);
      const handoff = c.kind === "draft" ? c.handoff : undefined;
      const recovery=c.kind==="draft"?c.recovery:undefined;
      const chain=recovery && previous.offer && projectOffer(desk,o,employee,previous.offer.seal);
      const choice=recovery && chain && desk && recoveries(desk,o,employee,chain).find(x=>x.seal===recovery.seal);
      if(recovery && (handoff||!choice||c.kind!=="draft"||c.brief!==choice.brief)) throw new LocalError(changed);
      let reserved:ReturnType<typeof reserveRecovery>|undefined;
      const recoveryValid=()=>!choice || (!!desk && !!chain && !!previous.offer &&
        offerNote(r,o,employee,pin,previous.snapshot,previous.proof!)?.seal===previous.offer.seal &&
        projectOffer(desk,o,employee,previous.offer.seal)?.seal===chain.seal &&
        (reserved ? reserved.current() : recoveries(desk,o,employee,chain).some(x=>x.seal===choice.seal)));
      const route = handoff ? previous.offer : undefined;
      if (handoff && (!route || route.seal !== handoff.seal))
        throw new LocalError(changed);
      const routeValid = () =>
        !route ||
        offerNote(r, o, employee, pin, previous.snapshot, previous.proof!)
          ?.seal === route.seal;
      const tracking = handoff?.project && route ? projectOffer(desk,o,employee,route.seal) : undefined;
      const trackingValid = () => !handoff?.project || (!!tracking && !!route &&
        tracking.seal === handoff.project && projectOffer(desk,o,employee,route.seal)?.seal === tracking.seal);
      const current = () =>
        recoveryValid() && trackingValid() && routeValid() && proofValid() && valid() && previous.pin === pin;
      const permitted = () =>
        current() &&
        Date.now() >= previous.stamp &&
        Date.now() - previous.stamp < 600000;
      if (!permitted()) throw new LocalError(changed);
      const brief = c.kind === "draft" ? c.brief : undefined;
      if (
        brief &&
        /(?:private key|bearer\s+[\w.-]{10,}|(?:token|password|secret|api[_-]?key)\s*[:=]|:\/\/[^\s]+:[^\s]+@|\bsk-[a-z0-9_-]{15,})/i.test(
          brief,
        )
      )
        throw new LocalError("Remove credentials and check again.");
      if (
        confirm &&
        !(await confirm(
          [
            label + " on " + address,
            ...(digest ? ["Pinned SHA256 " + digest] : []),
            model,
            name,
            ...(route
              ? [
                  "Codex subscription first · " +
                    route.connection +
                    " · " +
                    route.settings.model +
                    " · " +
                    route.settings.effort +
                    " effort",
                  "Only on confirmed quota, send the same non-sensitive note to this local model without an effort setting. Two attempts maximum. 24,000 tokens reserved per attempt.",
                ]
              : ["One run. Only use a trusted offline server."]),
            ...(tracking ? ["Save in Work. Wait for your approval before Codex review by "+tracking.reviewers.join(" → ")] : []),
            ...(choice?["Continue "+choice.title+". One local run replaces the Codex retry. Review stays paused."]:[]),
            brief ?? trial,
          ].join("\n"),
        ))
      )
        throw new LocalError("Canceled before sending.");
      if (!permitted())throw new LocalError(changed);
      if(reservedGrant){
        try{
          if((await provider.inspect(signal))!==previous.snapshot)throw new LocalError(changed);
        }catch{throw new BackupError("endpoint",changed)}
      }else if((await provider.inspect(signal))!==previous.snapshot)throw new LocalError(changed);
      const id = randomUUID(),
        event = (engine === "ollama" ? "ollama-" : "lm-") + randomUUID(),
        lease = randomUUID();
      const start = Date.now();
      const job: Job = {
        office: o,
        id,
        employee,
        assignedDefaults:r.settings.get(o,employee),
        event,
        created: start,
        version,
        chain: [],
        state: "Running",
        goal: brief ?? label + " compatibility check",
        checkpoint: hashLocal([ctx, previous, c]),
        pid: process.pid,
        ...(route
          ? { settings: route.settings, connectionScope: route.scope }
          : {}),
        deadline: start + (route ? 210000 : 50000),
        lease,
        supervised: true,
        localModel: {
          ...(route
            ? {
                handoff: {
                  seal: route.seal,
                  engine,
                  connection: route.connection,
                },
              }
            : {}),
          instance: model,
          digest,
          snapshot: previous.snapshot,
          purpose: c.kind,
          proof: previous.proof,
        },
        attempts: route
          ? [noteAttempt(r, start, route.settings)]
          : [
              {
                engine,
                path: engine,
                accountRef: "Local endpoint",
                quotaPool: "local",
                status: "running",
                at: start,
              },
            ],
      };
      const db = r.db;
      r.recover();
      r.transaction(() => {
        if (!permitted()) throw new LocalError(changed);
        const admission = r.admission(o, route ? "codex" : engine);
        if (admission.reason) throw new BackupError("capacity",admission.reason);
        if (
          db
            .prepare(
              "SELECT 1 FROM work WHERE json_extract(body,'$.localModel') IS NOT NULL AND json_extract(body,'$.state')='Running'",
            )
            .get()
        )
          throw new BackupError("busy","Another local request is running.");
        db.prepare("INSERT INTO work VALUES(?,?,?,?)").run(
          id,
          o,
          event,
          JSON.stringify(job),
        );
        db.prepare(
          "INSERT INTO reservations(at_ms,job,engine) VALUES(?,?,?)",
        ).run(start, id, route ? "codex" : engine);
        if(choice && desk && chain) reserved=reserveRecovery(desk,o,job,choice,chain);
        r.workers.claim(job);
      });
      const controller = new AbortController();
      const connection = AbortSignal.any([signal, controller.signal]);
      r.active.set(id, controller);
      const owns = () => {
        const row = db
          .prepare("SELECT body FROM work WHERE office=? AND id=? AND event=?")
          .get(o, id, event);
        return (
          !!row && String(row.body) === initial && r.workers.sameClaim(job)
        );
      };
      let initial = JSON.stringify(job);
      const persist = () => {
        const next = JSON.stringify(job);
        if (
          !db
            .prepare(
              "UPDATE work SET body=? WHERE id=? AND office=? AND body=?",
            )
            .run(next, id, o, initial).changes
        )
          throw new LocalError(changed);
        return next;
      };
      const safe = () =>
        current() &&
        Date.now() < job.deadline! &&
        r.workers.valid(job) &&
        !controller.signal.aborted &&
        !r.workers.canceled(job);
      let beat = start;
      const timer = setInterval(() => {
        try {
          if (!owns() || !safe()) controller.abort();
          else if (Date.now() - beat >= 5000) {
            if (!r.workers.heartbeat(job)) controller.abort();
            beat = Date.now();
          }
        } catch {
          controller.abort();
        }
      }, 300);
      try {
        let output: string | undefined;
        let reason = label + " did not finish. Verify usage before retrying.";
        try {
          if (!permitted() || !safe() || !owns()) throw new LocalError(changed);
          let local = !route;
          if (route) {
            const dispatch = () => safe() && owns() && permitted();
            reason = "Codex did not finish. Check usage before retrying.";
            const deadline = AbortSignal.timeout(155000);
            const primarySignal = AbortSignal.any([connection, deadline]);
            const received = await r
              .startNote(
                job,
                primarySignal,
                () => !primarySignal.aborted && dispatch(),
              )
              .catch(() => ({ status: "error" as const, tokens: undefined }));
            const result = deadline.aborted
              ? { status: "timeout" as const, tokens: received.tokens }
              : received;
            const primary = r.transaction(() => {
              if (!owns()) throw new LocalError(changed);
              const outcome = finishPrimary(r, job.attempts[0], result);
              return { outcome, body: persist() };
            });
            initial = primary.body;
            reason = primary.outcome.reason;
            output = primary.outcome.output;
            if (
              primary.outcome.transfer &&
              dispatch() &&
              (await provider.inspect(connection)) === previous.snapshot
            ) {
              const next = r.transaction(() => {
                if (
                  !dispatch() ||
                  job.attempts.length !== 1 ||
                  job.attempts[0].status !== "quota"
                )
                  return;
                const admission = r.admission(o, engine);
                if (admission.reason) {
                  reason =
                    "Codex reached its limit. No local attempt. " +
                    admission.reason;
                  return;
                }
                const at = Date.now();
                db.prepare(
                  "INSERT INTO reservations(at_ms,job,engine) VALUES(?,?,?)",
                ).run(at, id, engine);
                job.attempts.push({
                  engine,
                  path: engine,
                  accountRef: "Local endpoint",
                  quotaPool: "local",
                  status: "running",
                  at,
                });
                return persist();
              });
              if (next) {
                initial = next;
                local = true;
              }
            }
          }
          if (local && permitted() && safe() && owns()) {
            reason = label + " did not finish. Verify usage before retrying.";
            const parsed = await provider.generate(brief, connection);
            job.attempts.at(-1)!.tokens = parsed.tokens;
            // Both adapters require the response model to match the pin.
            if (parsed.output) job.attempts.at(-1)!.reportedModel = model;
            reason =
              "The reply or usage was invalid. Check structured output support.";
            if (parsed.output && safe()) {
              reason = changed;
              if ((await provider.inspect(connection)) === previous.snapshot)
                output = parsed.output;
            }
          }
        } catch {}
        const settled = r.transaction((): LocalState => {
          if (!owns())
            throw new LocalError(
              "Worker changed. Check Work receipts before trying again.",
            );
          if (!safe()) {
            reason = "Stopped. Any late reply was discarded.";
            output = undefined;
          }
          job.state = output
            ? brief
              ? "Awaiting review"
              : "Compatibility passed"
            : safe()
              ? "Stopped · check failed"
              : "Canceled";
          const last = job.attempts.at(-1)!;
          if (!output && last.status === "ok") last.status = "canceled";
          if (last.status === "running") {
            last.elapsedMs = Math.max(0, Date.now() - last.at);
            last.status = output ? "ok" : job.state;
          }
          if (output && last.engine === "codex") {
            last.delivery =
              last.path === "codex-cli" ? "codex-cli" : "simulation";
            last.deliveredAt = Date.now();
          }
          if (output && brief) job.output = output;
          const tokens = job.attempts.every((a) => a.tokens !== undefined)
            ? job.attempts.reduce((sum, a) => sum + a.tokens!, 0)
            : undefined;
          const tracked = output && tracking && desk && trackingValid() &&
            attachDraft(desk, o, job, tokens, tracking);
          let recovered=false;
          if(reserved){
            db.exec("SAVEPOINT finish_recovery");
            try{
              recovered=reserved.finish(output,tokens);
              db.exec("RELEASE finish_recovery");
            }catch{
              db.exec("ROLLBACK TO finish_recovery; RELEASE finish_recovery");
            }
          }
          if (tracked || (recovered && output)) job.state="Saved in Work";
          r.workers.finish(job);
          db.prepare("UPDATE work SET body=? WHERE id=? AND office=?").run(
            JSON.stringify(job),
            id,
            o,
          );
          if (!output) return { state: "failed", reason, event, tokens };
          if (brief)
            return {
              state: "draft",
              ...(choice && recovered ? {project:choice.id, deliveredBy:label+" after Codex quota"} : tracked ? {project:id} : tracking || choice ? {reason:"Could not save to Work. The draft is still available in Runner."} : {}),
              event,
              tokens,
              output,
              ...(route
                ? {
                    deliveredBy:
                      last.engine === "codex"
                        ? "Codex"
                        : label + " after Codex quota",
                  }
                : {}),
            };
          return {
            state: "passed",
            event,
            tokens,
          };
        });
        if (settled.state === "passed")
          return { ...settled, ...issue(previous.snapshot, event) };
        return settled;
      } finally {
        clearInterval(timer);
        r.active.delete(id);
      }
    } finally {
      this.busy.delete(o);
    }
  }
}
