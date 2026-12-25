import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { Office } from "../../src/contracts.ts";
import { starter } from "../../src/team/roleGuide.ts";
import { needsOutcome, validField } from "../../src/team/specialties.ts";
import type { OfficeService } from "../operations/officeService.ts";
import { ongoingProjectId } from "../operations/ongoingGoal.ts";
import { preferences, validate, type Choices } from "../runtime/runSettings.ts";
import type { Runner } from "../runtime/runner.ts";
import { createCompany } from "../team/companies.ts";
import {
  chart,
  hireProfileSchema,
  organize,
  type Seat,
} from "../team/organization.ts";
import { temporaryCount } from "../team/temporary.ts";
import { SetupProblem } from "./setup.ts";
import { screenNote } from "./vault.ts";

export class ManagerLaunchConflict extends Error {}


const DEFAULT_PROJECT_LIMIT = 5;

const field = z
  .string()
  .trim()
  .min(2)
  .max(42)
  .regex(/^[^\p{C}]+$/u);

const cleanText = (min: number, max: number) =>
  z
    .string()
    .trim()
    .min(min)
    .max(max)
    .refine((value) => !/\p{C}/u.test(value.replace(/[\r\n\t]/g, " ")));

const launchInput = z
  .object({
    id: z.string().uuid(),
    office: z
      .string()
      .regex(/^org[a-f0-9]{24}$/)
      .optional(),
    company: field,
    manager: field,
    brief: cleanText(8, 800),
    goal: cleanText(8, 600),
    remember: z.boolean().optional().default(false),
    managerSettings: preferences.optional(),
    specialistSettings: preferences.optional(),
    limit: z.number().int().min(0).max(3).optional(),
    disableLimits: z.boolean().optional().default(true),
    managerRuns: z.literal(true).optional(),
    ongoing: z.boolean().optional().default(false),
    managerContinuation: z.literal(true).optional(),
    departments: z.literal(true).optional(),
    localTools: z.literal(true).optional(),
    homepage: z.string().url().max(320).optional(),
    consent: z.literal(true),
  })
  .strict()
  .refine((input) => !input.homepage || input.ongoing, {
    message: "Homepage research requires an ongoing goal.",
  })
  .refine((input) => !input.managerContinuation || input.ongoing, {
    message: "Manager continuation requires an ongoing goal.",
  });

type LaunchRow = {
  office: string;
  request_id: string;
  stage: "created" | "hired" | "started";
  payload_hash: string;
  project_id: string | null;
  design_id: string | null;
  error: string | null;
  updated_at: number;
};

const statusInput = z.string().uuid();

export type ManagerLaunchStatus =
  | { found: false }
  | {
      found: true;
      requestId: string;
      stage: "pending";
      busy: true;
      id: null;
      company: null;
      manager: null;
      hired: string[];
      projectId: null;
      error: null;
      recoverable: false;
    }
  | {
      found: true;
      requestId: string;
      stage: "created" | "hired" | "started";
      busy: boolean;
      id: Office;
      company: string;
      manager: string;
      hired: string[];
      projectId: string | null;
      error: string | null;
      limitsOff: boolean;
      recoverable: boolean;
    };

export type ManagerLaunchResult =
  | {
      ok: true;
      id: Office;
      stage: "started";
      projectId: string;
      hired: string[];
      limitsOff: boolean;
      reused: boolean;
    }
  | {
      ok: false;
      id: Office;
      stage: "created" | "hired";
      recoverable: true;
      error: string;
      hired: string[];
    };

function ongoingGoalIdForLaunch(office: Office) {
  const bytes = createHash("sha256")
    .update(`manager-launch-ongoing-v1:${office}`)
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

function hashPayload(input: z.infer<typeof launchInput>) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        input.company,
        input.manager,
        input.brief,
        input.goal,
        input.remember,
        input.managerSettings ?? null,
        ...(input.specialistSettings ? [input.specialistSettings] : []),
        input.limit ?? null,
        input.disableLimits,
        ...(input.managerRuns ? [{ managerRuns:true }] : []),
        input.ongoing,
        ...(input.homepage ? [input.homepage] : []),
        ...(input.departments ? [{ departments: true }] : []),
        ...(input.localTools ? [{ localTools: true }] : []),
        ...(input.managerContinuation ? [{ managerContinuation: true }] : []),
      ]),
    )
    .digest("hex");
}

function safeError(error: unknown, fallback: string) {
  if (
    error instanceof Error &&
    !(error instanceof z.ZodError) &&
    !error.message.includes("SQL")
  )
    return error.message.slice(0, 220);
  return fallback;
}

export class ManagerLaunch {
  private activeRequests = new Set<string>();
  private activeOffices = new Set<string>();

  constructor(
    private readonly r: Runner,
    private readonly desk: OfficeService,
    private readonly hasOwner: () => boolean,
  ) {
    r.db.exec(
      `CREATE TABLE IF NOT EXISTS manager_launches(
        office TEXT PRIMARY KEY,
        request_id TEXT NOT NULL UNIQUE,
        stage TEXT NOT NULL,
        payload_hash TEXT NOT NULL,
        project_id TEXT,
        design_id TEXT,
        error TEXT,
        updated_at INTEGER NOT NULL
      )`,
    );
    const columns = r.db.prepare("PRAGMA table_info(manager_launches)").all();
    if (!columns.some((column) => column.name === "design_id"))
      r.db.exec("ALTER TABLE manager_launches ADD COLUMN design_id TEXT");
  }

  private hiredNames(office: Office) {
    return this.desk.c
      .people(office)
      .filter((person) => person.role !== "Manager")
      .map((person) => person.name);
  }

  private rowByRequest(requestId: string) {
    return this.r.db
      .prepare("SELECT * FROM manager_launches WHERE request_id=?")
      .get(requestId) as LaunchRow | undefined;
  }

  private rowByOffice(office: string) {
    return this.r.db
      .prepare("SELECT * FROM manager_launches WHERE office=?")
      .get(office) as LaunchRow | undefined;
  }

  private updateRow(
    office: Office,
    stage: "created" | "hired" | "started",
    projectId: string | null,
    error: string | null,
  ) {
    this.r.db
      .prepare(
        "UPDATE manager_launches SET stage=?,project_id=?,error=?,updated_at=? WHERE office=?",
      )
      .run(stage, projectId, error, Date.now(), office);
  }

  status(rawRequestId: unknown): ManagerLaunchStatus {
    const parsed = statusInput.safeParse(rawRequestId);
    if (!parsed.success)
      throw new SetupProblem("Invalid launch request ID.");
    if (!this.hasOwner() || this.r.lab.examples || this.desk.localChatOnly)
      return { found: false };

    const requestId = parsed.data;
    const row = this.rowByRequest(requestId);
    if (!row) {
      if (this.activeRequests.has(requestId)) {
        return {
          found: true,
          requestId,
          stage: "pending",
          busy: true,
          id: null,
          company: null,
          manager: null,
          hired: [],
          projectId: null,
          error: null,
          recoverable: false,
        };
      }
      return { found: false };
    }

    const officeId = row.office as Office;
    const templates = this.r.lab.templates();
    if (!Object.hasOwn(templates, officeId)) return { found: false };

    const busy =
      this.activeRequests.has(requestId) || this.activeOffices.has(officeId);
    const profileRow = this.r.db
      .prepare("SELECT name FROM profiles WHERE office=?")
      .get(officeId);
    const company = String(profileRow?.name ?? templates[officeId]?.name ?? "");
    const people = this.desk.c.people(officeId);
    const manager =
      people.find((person) => person.role === "Manager")?.name ?? "";
    const hired = people
      .filter((person) => person.role !== "Manager")
      .map((person) => person.name);
    const ongoingRecord = this.desk.ongoingGoals.get(officeId)?.record;
    const targetProjectId = row.project_id ?? ongoingRecord?.projects[0] ?? null;
    const existingProject = targetProjectId
      ? this.desk.list(officeId).find((project) => project.id === targetProjectId)
      : undefined;
    const started =
      (row.stage === "started" && !!row.project_id) || !!existingProject;
    const stage: "created" | "hired" | "started" = started
      ? "started"
      : row.stage === "hired"
        ? "hired"
        : "created";
    const projectId = started ? (existingProject?.id ?? row.project_id) : null;
    const recoverable = !busy && stage !== "started";
    const error =
      busy || stage === "started"
        ? null
        : (row.error ??
          (stage === "hired"
            ? "Launch was interrupted before work started. Retry to start the first project or open the office."
            : "Launch was interrupted before specialists were hired. Retry on this office or open it as-is."));

    return {
      found: true,
      requestId,
      stage,
      busy,
      id: officeId,
      company,
      manager,
      hired,
      projectId,
      error,
      limitsOff: !this.r.capacity(officeId).enforced,
      recoverable,
    };
  }

  async run(
    raw: unknown,
    confirmRun?: (info: string) => Promise<boolean>,
  ): Promise<ManagerLaunchResult> {
    if (!this.hasOwner())
      throw new SetupProblem("Create your local owner profile first.");
    if (this.r.lab.examples || this.desk.localChatOnly)
      throw new SetupProblem(
        "Manager-led launch is only available for a fresh real office.",
      );

    const parsed = launchInput.safeParse(raw);
    if (!parsed.success) {
      const key = parsed.error.issues[0]?.path[0];
      throw new SetupProblem(
        key === "consent"
          ? "Confirm the one-time hiring and project launch consent before continuing."
          : key === "brief"
            ? "Describe your business in 8–800 characters."
            : key === "goal"
              ? "Enter a goal of 8–600 characters."
              : key === "company"
                ? "Enter an organization name with 2–42 visible characters."
                : key === "manager"
                  ? "Enter a manager name with 2–42 visible characters."
                  : key === "limit"
                    ? "Choose a valid daily AI limit."
                    : "Review your launch details and try again.",
      );
    }

    const input = parsed.data;
    if (needsOutcome(input.goal))
      throw new SetupProblem(
        "Describe a concrete outcome in your goal before starting work.",
      );

    let validatedSettings: Choices | undefined;
    if (input.managerSettings) {
      try {
        validatedSettings = validate(input.managerSettings);
      } catch {
        throw new SetupProblem(
          "Choose an available Codex model and reasoning effort.",
        );
      }
    }
    let validatedSpecialistSettings: Choices | undefined;
    if (input.specialistSettings) {
      try {
        validatedSpecialistSettings = validate(input.specialistSettings);
      } catch {
        throw new SetupProblem(
          "Choose an available Codex model and reasoning effort for specialists.",
        );
      }
    }

    const seatCap = input.departments ? 13 : 4;
    const hireCap = seatCap - 1;
    const dailyLimit = input.limit ?? Math.min(3, this.r.cap);
    if (dailyLimit > this.r.cap)
      throw new SetupProblem(
        "Choose at most " + this.r.cap + " attempts per day.",
      );
    if (dailyLimit === 0)
      throw new SetupProblem(
        "Manager-led launch needs a positive daily AI attempt limit.",
      );

    const projectGoal = (
      input.goal +
      "\n\nBusiness brief: " +
      input.brief
    )
      .trim()
      .slice(0, 1500);
    const projectSuccess = (
      "Deliver the requested internal result for " +
      input.company +
      " with supporting evidence, assumptions, and explicit gaps."
    ).slice(0, 1500);

    if (input.remember) {
      try {
        screenNote(input.goal);
      } catch {
        throw new SetupProblem(
          "Remove possible credentials from your goal before saving it to knowledge.",
        );
      }
    }

    if (input.ongoing) {
      try {
        screenNote(projectGoal);
        screenNote(projectSuccess);
      } catch {
        throw new SetupProblem(
          "Remove possible credentials from your business brief or goal before launching.",
        );
      }
    }

    if (this.activeRequests.has(input.id))
      throw new ManagerLaunchConflict(
        "This launch request is already in progress.",
      );

    const payloadHash = hashPayload(input);
    const existingByRequest = this.rowByRequest(input.id);
    const existingByOffice = input.office
      ? this.rowByOffice(input.office)
      : undefined;

    if (input.office && !existingByOffice)
      throw new SetupProblem(
        "Only a partial office created by manager-led launch can be resumed here.",
      );

    if (
      existingByRequest &&
      existingByOffice &&
      existingByRequest.office !== existingByOffice.office
    )
      throw new SetupProblem(
        "This launch request does not match the selected office.",
      );

    if (existingByRequest && existingByRequest.payload_hash !== payloadHash)
      throw new SetupProblem(
        "This launch request ID was already used with different details.",
      );

    const existing = existingByRequest ?? existingByOffice;
    if (existing) {
      const existingOffice = existing.office as Office;
      if (!Object.hasOwn(this.r.lab.templates(), existingOffice))
        throw new SetupProblem("This partial office is no longer available.");

      if (this.r.team.get(existingOffice).limit !== seatCap && existing.stage !== "started")
        throw new SetupProblem("Keep the original team size when retrying this office.");
      if (existing.stage === "started" && existing.project_id) {
        return {
          ok: true,
          id: existingOffice,
          stage: "started",
          projectId: existing.project_id,
          hired: this.hiredNames(existingOffice),
          limitsOff: !this.r.capacity(existingOffice).enforced,
          reused: true,
        };
      }

      const profileName = String(
        this.r.db
          .prepare("SELECT name FROM profiles WHERE office=?")
          .get(existingOffice)?.name ?? "",
      );
      const currentManager = this.desk.c
        .people(existingOffice)
        .find((person) => person.role === "Manager");
      if (
        !currentManager ||
        profileName !== input.company ||
        currentManager.name !== input.manager
      )
        throw new SetupProblem(
          "Keep the original organization and manager names when retrying this office.",
        );

      if (this.activeOffices.has(existingOffice))
        throw new ManagerLaunchConflict(
          "Launch is already in progress for this office.",
        );
    }

    if (this.desk.paused() || this.r.holds.state("*").held)
      throw new SetupProblem(
        "Workspace controls are paused. Resume before launching an office.",
      );

    this.activeRequests.add(input.id);
    let officeId: Office | undefined = existing?.office as Office | undefined;
    let stage: "created" | "hired" | "started" = existing?.stage ?? "created";
    let projectId: string | null = existing?.project_id ?? null;

    if (officeId) this.activeOffices.add(officeId);

    try {
      if (!officeId) {
        try {
          officeId = createCompany(
            this.r,
            {
              name: input.company,
              type: "Independent workspace",
              job: input.goal,
              employee: input.manager,
              role: "Manager",
              signal: "reviewed evidence",
              contact: "confirmed identity",
            },
            {
              manager: input.manager,
              managerSettings: validatedSettings,
              staff: [],
              limit: dailyLimit,
              remember: input.remember,
              hiring: false,
              departments: input.departments,
            },
            (createdId) => {
              if (input.localTools) this.r.companyTools.act(createdId, {
                op: "allow", version: "new", manager: createdId + "-manager",
              });
              this.r.db
                .prepare(
                  "INSERT INTO manager_launches(office,request_id,stage,payload_hash,project_id,error,updated_at) VALUES(?,?,?,?,NULL,NULL,?)",
                )
                .run(createdId, input.id, "created", payloadHash, Date.now());
            },
          );
          stage = "created";
          this.activeOffices.add(officeId);
        } catch (error) {
          if (error instanceof Error && error.message === "Name already exists")
            throw new SetupProblem(
              "That organization name is taken. Go back and choose another.",
            );
          if (
            error instanceof Error &&
            error.message === "Remove credentials before importing"
          )
            throw new SetupProblem(
              "Remove possible credentials from your goal before saving it to knowledge.",
            );
          throw error;
        }
      } else {
        this.r.db
          .prepare(
            "UPDATE manager_launches SET request_id=?,payload_hash=?,error=NULL,updated_at=? WHERE office=?",
          )
          .run(input.id, payloadHash, Date.now(), officeId);
      }

      // Apply optional explicit limits-off choice through the existing enforcement API.
      if (input.disableLimits && input.limit !== 0) {
        const cap = this.r.capacity(officeId);
        if (cap.enforced) {
          this.r.setEnforcement(officeId, false, cap.version, true);
        }
      }

      const manager = this.desk.c
        .people(officeId)
        .find((person) => person.role === "Manager");
      if (!manager) throw Error("Choose an active manager first.");
      if (!this.desk.checks.list(officeId)[manager.id]) {
        try {
          this.desk.checks.save(officeId, {
            person: manager.id,
            revision: 0,
            minutes: 5,
          });
        } catch {
          // Heartbeat table or checkManager hook unavailable in sample mode.
        }
      }

      if (stage === "created") {
        if (this.desk.paused() || this.r.holds.state(officeId).held)
          throw Error("Office paused. Resume controls before continuing.");
        if (this.r.holds.employee(officeId, manager.id).held)
          throw Error("Manager is paused. Resume before continuing.");

        const roster = this.r.team.get(officeId);
        const active = roster.employees.filter((person) => person.active);
        if (
          roster.allowHiring ||
          roster.limit !== seatCap ||
          active.length !== 1 ||
          active[0].id !== manager.id ||
          temporaryCount(this.r.db, officeId) !== 0 ||
          this.desk.list(officeId).length > 0
        )
          throw Error(
            "This office already has staff or work. Open the office to continue manually.",
          );

        if (existing && validatedSettings) {
          this.r.settings.set(officeId, manager.id, validatedSettings);
        }

        const holdEpoch = this.r.holds.state(officeId).revision;
        const teamRevision = this.desk.teamRevision(officeId);
        const base = chart(this.desk.c, officeId);
        const baseLeads = this.desk.leads.list(officeId);

        const suggestText = [
          "Company: " + input.company,
          "Business brief: " + input.brief,
          "First goal: " + input.goal,
          input.departments
            ? "Design departments around actual services, delivery, acquisition and quality. Choose only necessary staff, up to 12. Use working leads reporting to the CEO and specialists reporting to those leads. Internal drafts only."
            : "Propose 1 to 3 permanent internal specialists (maximum 4 seats including the manager). Choose unique names, concrete specialties, optional departments, and reporting lines under the manager. Internal drafts only.",
        ]
          .join("\n")
          .slice(0, 1500);

        // Retain the work ID across an interrupted attempt. An edited request
        // or an explicit retry after a recorded failure gets a fresh ID.
        const designId =
          existingByRequest && !existingByRequest.error
            ? (existingByRequest.design_id ?? randomUUID())
            : randomUUID();
        const designCheckpoint = this.r.db
          .prepare(
            "UPDATE manager_launches SET design_id=? WHERE office=? AND request_id=? AND stage='created'",
          )
          .run(designId, officeId, input.id);
        if (designCheckpoint.changes !== 1)
          throw Error("Setup changed before team design could start.");

        const savedDesign = this.r.db
          .prepare(
            "SELECT 1 FROM work WHERE office=? AND event=? AND json_extract(body,'$.state')='Answered' AND json_type(body,'$.output')='text'",
          )
          .get(officeId, "talk-" + designId);
        // suggest validates the saved work against the current prompt and
        // manager before returning it. No new quota is needed for saved output.
        const rawSeats = savedDesign
          ? await this.desk.c.suggest(officeId, suggestText, designId)
          : (await this.desk.act(
              officeId,
              { kind: "suggest", text: suggestText, id: designId },
              confirmRun,
            )).seats;

        // Guard office revision, hold state, active manager, and seat cap before applying hires.
        if (
          this.desk.paused() ||
          this.r.holds.state(officeId).held ||
          this.r.holds.state(officeId).revision !== holdEpoch ||
          this.r.holds.employee(officeId, manager.id).held
        )
          throw Error("Office controls changed while designing the team.");

        if (
          this.desk.teamRevision(officeId) !== teamRevision ||
          JSON.stringify(chart(this.desk.c, officeId)) !==
            JSON.stringify(base) ||
          JSON.stringify(this.desk.leads.list(officeId)) !==
            JSON.stringify(baseLeads) ||
          temporaryCount(this.r.db, officeId) !== 0
        )
          throw Error("Staffing changed while designing the team.");

        const liveRoster = this.r.team.get(officeId);
        if (liveRoster.allowHiring || liveRoster.limit > seatCap)
          throw Error("Office seat policy changed while designing the team.");

        if (
          !Array.isArray(rawSeats) ||
          rawSeats.length < 1 ||
          rawSeats.length > hireCap
        )
          throw Error(
            rawSeats?.length === 0
              ? "The manager did not propose any specialists. Adjust your brief and retry."
              : `The manager proposed more than ${hireCap} specialists (${seatCap}-seat cap including manager). Retry or open the office.`,
          );

        const normalizedSeats: Seat[] = rawSeats.map((seat) => {
          if (
            !seat ||
            typeof seat.name !== "string" ||
            !validField(seat.name) ||
            typeof seat.specialty !== "string" ||
            !validField(seat.specialty) ||
            typeof seat.department !== "string" ||
            typeof seat.lead !== "string"
          )
            throw Error(
              "The manager returned an invalid specialist proposal. Retry or edit the brief.",
            );
          const specialty = seat.specialty.trim();
          const hire =
            "hire" in seat && seat.hire
              ? hireProfileSchema.parse(seat.hire)
              : starter("Researcher", specialty);
          return {
            name: seat.name.trim(),
            specialty,
            department: seat.department.trim(),
            lead: seat.lead.trim(),
            role: "Researcher",
            hire,
            ...((validatedSpecialistSettings ?? validatedSettings)
              ? { settings: { ...(validatedSpecialistSettings ?? validatedSettings)! } }
              : {}),
          };
        });

        if (1 + normalizedSeats.length > seatCap)
          throw Error(`Proposed team exceeds the ${seatCap}-seat limit.`);

        const hiredOffice = officeId;
        const launchGoalId = ongoingGoalIdForLaunch(hiredOffice);
        projectId = input.ongoing
          ? ongoingProjectId(hiredOffice, launchGoalId, 1)
          : (projectId ?? randomUUID());
        const nextProjectId = projectId;
        // Commit the roster and launch checkpoint together so a stopped host
        // cannot leave a hired team recorded as manager-only.
        organize(this.desk.c, hiredOffice, normalizedSeats, true, () => {
          const afterRoster = this.r.team.get(hiredOffice);
          if (afterRoster.allowHiring || afterRoster.limit > seatCap)
            throw Error("Office seat policy exceeded expected bounds.");
          if (input.departments) {
            const reportingRows = this.r.db
              .prepare("SELECT id, department, lead FROM reporting WHERE office=?")
              .all(hiredOffice) as { id: string; department: string; lead: string }[];
            const ceoId = afterRoster.employees.find((e) => e.active && e.role === "Manager")?.id;
            const byDept = new Map<string, { id: string; lead: string }[]>();
            for (const row of reportingRows) {
              const dept = String(row.department || "").trim();
              if (!dept) continue;
              const list = byDept.get(dept) ?? [];
              list.push({ id: String(row.id), lead: String(row.lead) });
              byDept.set(dept, list);
            }
            const reportCount = new Map<string, number>();
            for (const row of reportingRows) {
              reportCount.set(String(row.lead), (reportCount.get(String(row.lead)) ?? 0) + 1);
            }
            for (const [dept, members] of byDept) {
              const directToCeo = members.filter((m) => m.lead === ceoId);
              const picked =
                directToCeo.sort(
                  (a, b) => (reportCount.get(b.id) ?? 0) - (reportCount.get(a.id) ?? 0),
                )[0] ?? members[0];
              if (picked) {
                this.r.db
                  .prepare(
                    "INSERT OR IGNORE INTO department_leads(office,department,person,revision) VALUES(?,?,?,1)",
                  )
                  .run(hiredOffice, dept, picked.id);
              }
            }
          }
          const checkpoint = this.r.db
            .prepare(
              "UPDATE manager_launches SET stage='hired',project_id=?,error=NULL,updated_at=? WHERE office=? AND stage='created'",
            )
            .run(nextProjectId, Date.now(), hiredOffice);
          if (checkpoint.changes !== 1)
            throw Error("Setup changed before the hiring checkpoint could be saved.");
        });
        stage = "hired";
      }

      if (stage === "hired") {
        const launchGoalId = ongoingGoalIdForLaunch(officeId);
        const existingOngoing = this.desk.ongoingGoals.get(officeId);
        const expectedProjectId = input.ongoing
          ? ongoingProjectId(officeId, launchGoalId, 1)
          : (projectId ?? randomUUID());
        const knownProjectId =
          existingOngoing?.record.projects[0] ??
          projectId ??
          expectedProjectId;
        const existingProject = this.desk
          .list(officeId)
          .find((project) => project.id === knownProjectId);
        if (existingProject && (!input.ongoing || existingOngoing)) {
          projectId = existingProject.id;
          stage = "started";
          this.updateRow(officeId, "started", projectId, null);
          if (
            !this.desk.paused() &&
            !this.r.holds.state(officeId).held &&
            (existingOngoing?.record.status === "Active" ||
              ["Planning", "Assigned", "Review"].includes(existingProject.state))
          ) {
            void this.desk.resume(officeId);
          }
          return {
            ok: true,
            id: officeId,
            stage: "started",
            projectId,
            hired: this.hiredNames(officeId),
            limitsOff: !this.r.capacity(officeId).enforced,
            reused: true,
          };
        }

        if (this.desk.paused() || this.r.holds.state(officeId).held)
          throw Error("Office paused. Resume controls before starting work.");
        if (this.r.holds.employee(officeId, manager.id).held)
          throw Error("Manager is paused. Resume before starting work.");

        const activePeople = this.desk.c.people(officeId);
        const activeResearchers = activePeople.filter(
          (person) => person.role === "Researcher",
        );
        if (
          activeResearchers.length < 1 ||
          activePeople.length + temporaryCount(this.r.db, officeId) > seatCap
        )
          throw Error("Check the hired team before starting the project.");

        if (input.ongoing) {
          projectId = ongoingProjectId(officeId, launchGoalId, 1);
          await this.desk.act(
            officeId,
            {
              kind: "ongoingGoal",
              op: "start",
              id: launchGoalId,
              goal: projectGoal,
              success: projectSuccess,
              ...(input.homepage ? { homepage: input.homepage } : {}),
              ...(input.managerRuns && input.disableLimits && input.managerContinuation ?
                  {managerRuns:true,...(input.departments && !input.homepage ? {coverDepartments:true} : {})} : {}),
              ...(input.managerContinuation ? { managerContinuation: true } : {}),
              confirm: true,
            },
            confirmRun,
            input.homepage,
          );
        } else {
          projectId = projectId ?? randomUUID();
          await this.desk.act(
            officeId,
            {
              kind: "start",
              inline: "draft",
              teamRevision: this.desk.teamRevision(officeId),
              origin: { person: manager.id },
              goal: projectGoal,
              success: projectSuccess,
              employee: "",
              id: projectId,
              due: "",
              limit: DEFAULT_PROJECT_LIMIT,
              recall: false,
            },
            confirmRun,
          );
        }

        stage = "started";
        this.updateRow(officeId, "started", projectId, null);
      }

      return {
        ok: true,
        id: officeId,
        stage: "started",
        projectId: projectId!,
        hired: this.hiredNames(officeId),
        limitsOff: !this.r.capacity(officeId).enforced,
        reused: false,
      };
    } catch (error) {
      if (
        error instanceof SetupProblem ||
        error instanceof ManagerLaunchConflict ||
        !officeId
      )
        throw error;

      const message = safeError(
        error,
        stage === "hired"
          ? "Team hired, but the first project could not start. Retry to launch work."
          : "Manager team design failed. Retry or open the office.",
      );
      this.updateRow(
        officeId,
        stage === "started" ? "hired" : stage,
        projectId,
        message,
      );
      return {
        ok: false,
        id: officeId,
        stage: stage === "started" ? "hired" : stage,
        recoverable: true,
        error: message,
        hired: this.hiredNames(officeId),
      };
    } finally {
      this.activeRequests.delete(input.id);
      if (officeId) this.activeOffices.delete(officeId);
    }
  }
}
