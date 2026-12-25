import { reviewResult } from "./workflowReviews.ts";
import { ReviewTickets } from "../projects/reviewTickets.ts";
import { lessonCurrent, missionPins, traceMemory } from "../knowledge/workMemory.ts";
import { missed } from "../../src/projects/milestone.ts";
import { Dispatch } from "../runtime/dispatch.ts";
import { StaffingError } from "../team/temporary.ts";
import { assigned } from "../extensions/employeeSkills.ts";
import { walkthrough } from "../templates/walkthrough.ts";
import { Director } from "./director.ts";
import { inspect } from "../../sdk/workflows/workflow.ts";
import type { Office } from "../../src/contracts.ts";
import type { Runner } from "../runtime/runner.ts";
export class Host {
  private reviews: ReviewTickets;
  manager: Director;
  private dispatch = new Dispatch();
  get draining() {
    return this.dispatch.busy;
  }
  constructor(
    readonly runner: Runner,
    readonly paused: () => boolean,
    readonly confirm?: (info: string) => Promise<boolean>,
    private now = Date.now,
  ) {
    this.reviews = new ReviewTickets(now);
    this.manager = new Director(runner);
  }
  resume(scope = "*") {
    return this.dispatch.wake(scope, (scopes) => this.scan(scopes));
  }
  private async scan(scopes: ReadonlySet<string>) {
    if (this.paused()) return;
    try {
      this.manager.temps.expire();
    } catch {
      console.error(
        "Temporary staffing check failed. Retrying on the next pass.",
      );
      return;
    }
    try {
      const scope = scopes.has("*") ? null : JSON.stringify([...scopes]);
      const offices = this.runner.db
        .prepare(
          "SELECT DISTINCT office FROM missions WHERE (? IS NULL OR office IN (SELECT value FROM json_each(?))) AND json_extract(body,'$.state') IN ('Queued','Running','Budget paused','Waiting for quota')",
        )
        .all(scope, scope);
      for (const { office } of offices)
        if (!this.runner.holds.state(String(office)).held)
          await this.manager.drain(
            office as Office,
            () => this.paused() || this.runner.holds.state(String(office)).held,
          );
    } catch {
      console.error("Workflow interrupted");
    }
  }
  view(o: Office) {
    const queue = this.manager.list(o);
    return {
      ...queue,
      missions: queue.missions.map((m) => ({
        ...m,
        memoryStale: traceMemory(this.runner.db, o, missionPins(m)).stale,
      })),
      hours: this.runner.hours.read(o),
      heldEmployees: Object.fromEntries(
        this.runner.team
          .get(o)
          .employees.filter(
            (e) => e.active && this.runner.holds.employee(o, e.id).held,
          )
          .map((e) => [e.id, e.name]),
      ),
      temporaryPolicy: this.manager.temps.policy(o),
      projects: this.runner.db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE name='projects' AND type='table'",
        )
        .get()
        ? this.runner.db
            .prepare(
              "SELECT json_extract(body,'$.watch') checkpoint,json_extract(body,'$.goal') goal,json_extract(body,'$.actor') actor,json_extract(body,'$.reads') reads,json_extract(body,'$.state') state,id FROM projects WHERE office=? AND json_extract(body,'$.state') NOT IN ('Canceled','Complete') ORDER BY rowid DESC",
            )
            .all(o)
            .map((p) => ({
              checkpointWaiting:
                !!p.checkpoint && missed(JSON.parse(String(p.checkpoint))),
              goal: String(p.goal),
              actor: String(p.actor),
              readers: p.reads
                ? (
                    JSON.parse(
                      String(p.reads),
                    ) as import("../research/independentReads.ts").ReadTask[]
                  )
                    .filter((t) => !t.result)
                    .map((t) => t.employee)
                : undefined,
              state: String(p.state),
              id: String(p.id),
            }))
        : [],
      activities: this.runner.db
        .prepare(
          "SELECT event,json_extract(body,'$.employee') employee,json_extract(body,'$.state') state,json_extract(body,'$.goal') goal,json_extract(body,'$.answer.lesson') lesson,json_extract(body,'$.lessonApproved') approved FROM work WHERE office=? AND event NOT LIKE 'flow-%' ORDER BY rowid DESC LIMIT 50",
        )
        .all(o)
        .map((j) => ({
          event: String(j.event),
          employee: String(j.employee),
          state: String(j.state),
          goal: j.goal ? String(j.goal) : undefined,
          lesson: j.lesson ? String(j.lesson) : undefined,
          approved:
            !!j.approved && lessonCurrent(this.runner.db, o, String(j.event)),
        })),
      reporting: this.runner.db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type='table' AND name='reporting'",
        )
        .get()
        ? this.runner.db
            .prepare("SELECT id,department,lead FROM reporting WHERE office=?")
            .all(o)
            .map((x) => ({
              id: String(x.id),
              department: String(x.department),
              lead: String(x.lead),
            }))
        : [],
      formerIds: this.runner.team
        .get(o)
        .employees.filter((p) => !p.active)
        .map((p) => p.id),
      roster: this.runner.team
        .visibleRoster(o)
        .map((p) => ({ ...p, skillSet: assigned(this.runner, o, p).items })),
      reviews: Object.fromEntries(
        this.runner.db
          .prepare(
            "SELECT event,json_extract(body,'$.state') state FROM work WHERE office=? AND event LIKE 'flow-%' ORDER BY rowid DESC LIMIT 200",
          )
          .all(o)
          .map((x) => [String(x.event), String(x.state)]),
      ),
      capacity: this.runner.capacity(o),
      available: this.runner.officeAdmission(o),
      paused: this.paused() || this.runner.holds.state(o).held,
      allowHiring: this.runner.team.get(o).allowHiring,
      people: this.runner.team
        .get(o)
        .employees.filter(
          (x) =>
            this.runner.team.authorized(o, x.id) &&
            !this.runner.holds.employee(o, x.id).held,
        ),
    };
  }
  private approvalText(m: ReturnType<Director["plan"]>) {
    const roster=this.runner.team.get(m.office).employees;
    return [
      m.grant.spec.title,
      m.objective,
      ...m.grant.spec.steps.map((step,index)=>{
        const id=m.grant.employees[index];
        const name=m.temporary?.employee===id ? m.temporary.name+" (temporary)" :
          roster.find(person=>person.id===id)?.name ?? "Unavailable employee";
        return (index+1)+". "+name+" · "+step.title+"\n"+step.instruction+
          "\nMust include "+step.required.join(", ");
      }),
      ...(m.temporary?["Temporary specialist for up to "+m.temporary.hours+" hours · "+
        m.temporary.settings.model+" · "+m.temporary.settings.effort+" effort · "+m.temporary.skills.join(", ")]:[]),
      ...m.refs.map(ref=>(ref.source||"Company note")+"\n"+ref.text),
      ...(m.lesson?["Approved lesson\n"+m.lesson.text]:[]),
      "Internal work only. Later steps receive prior work. Retries count toward your shared allowance."
    ].join("\n\n");
  }
  async handle(o: Office, d: Record<string, unknown>) {
    const epoch = this.runner.holds.state(o).revision;
    const changed = () => this.runner.holds.state(o).revision !== epoch;
    if (d.kind === "hours" && d.confirm === true) {
      this.runner.hours.save(o, d.rule);
      return this.view(o);
    }
    if (d.kind === "cancel" && d.confirm === true) {
      this.runner.transaction(()=>{
        const row=this.runner.db.prepare("SELECT json_extract(body,'$.state') state FROM missions WHERE office=? AND id=?").get(o,String(d.id));
        if(row?.state==="Needs reassignment")throw Error("Review staffing first.");
        this.manager.cancel(o,String(d.id));
      });
      return this.view(o);
    }
    if (d.kind === "demo") return walkthrough();
    if (d.kind === "review") {
      if (typeof d.accept !== "boolean") throw Error();
      reviewResult(this.runner,o,String(d.id),String(d.event),d.accept,d.learn===true);
      return this.view(o);
    }
    if (d.kind === "inspect") return inspect(d.bundle);
    if (d.kind === "install" && d.confirm === true) {
      const p = inspect(d.bundle);
      const requested = d.employees;
      if (!Array.isArray(requested) || requested.length !== p.spec.steps.length)
        throw Error("Review each step");
      const roster=this.runner.team.get(o).employees;
      if (
        this.confirm &&
        p.spec.trigger !== "manual" &&
        !(await this.confirm([
          "Install "+p.spec.title+" · "+p.spec.version,
          "Publisher "+p.spec.publisher+" · "+p.publisherKey,
          p.spec.event?"Signed event · "+p.spec.event.topic+" · "+p.spec.event.fields.join(", "):"Future changes to pipeline totals",
          ...p.spec.steps.map((s,i)=>{
            const who=requested[i]==="@specialist"?"Hire or reuse a "+s.title+" specialist":roster.find(e=>e.id===requested[i])?.name??"Unavailable employee";
            return (i+1)+". "+who+" · "+s.title+"\n"+s.instruction+"\nMust include "+s.required.join(", ");
          }),
          "Internal preparation only. No plugin network access. Future triggers can use your Codex allowance automatically."
        ].join("\n\n")))
      )
        throw Error();
      if (changed() || this.paused()) throw Error("Review the workflow again.");
      const db = this.runner.db;
      db.exec("BEGIN IMMEDIATE");
      try {
        const employees = requested.map((id, i) => {
          if (id !== "@specialist") return id;
          const name = p.spec.steps[i].title + " specialist";
          const roster = this.runner.team.get(o);
          if (!roster.allowHiring) throw Error("Enable manager hiring first");
          const match = roster.employees.find(
            (x) =>
              x.active &&
              x.role === "Researcher" &&
              x.name.toLowerCase() === name.toLowerCase(),
          );
          return (
            match?.id ??
            this.runner.team
              .managerHire(o, { kind: "hire", name, role: "Researcher" })
              .employees.at(-1)!.id
          );
        });
        this.manager.install(
          o,
          d.bundle,
          String(d.pin),
          employees,
          d.connector as string,
        );
        db.exec("COMMIT");
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    } else if (d.kind === "remove")
      this.manager.remove(o, String(d.generation));
    else if (d.kind === "plan" || d.kind === "queue") {
      const plan = () =>
        this.manager.plan(
          o,
          String(d.generation),
          d.objective as string,
          d.recall === true,
          "manual",
          "",
          d.allowTemporary !== false,
        );
      const m = plan();
      const binding = { id: m.id, epoch };
      if (d.kind === "plan")
        return m.temporary
          ? { ...m, staffingReview: this.reviews.issue(o, binding) }
          : m;
      const requiresReview = !!m.temporary || d.reviewTicket !== undefined;
      const deadline =
        requiresReview && d.confirm === true && d.digest === m.id
          ? this.reviews.consume(o, binding, d.reviewTicket)
          : undefined;
      if (requiresReview && !deadline)
        throw new StaffingError(
          "This one-job review changed or expired. Review again to start.",
        );
      if (
        d.confirm !== true ||
        d.digest !== m.id ||
        (this.confirm && !(await this.confirm(this.approvalText(m)))) ||
        this.paused() ||
        changed() ||
        this.runner.holds.state(o).held ||
        (deadline !== undefined && this.now() >= deadline)
      )
        throw new StaffingError(
          "The plan changed or could not be approved. Preview it again before starting.",
        );
      const fresh = plan();
      if (fresh.id !== m.id)
        throw new StaffingError(
          "Staffing changed. Review again before starting.",
        );
      this.manager.enqueue(fresh);
      void this.resume(o);
    } else throw Error();
    return this.view(o);
  }
}
