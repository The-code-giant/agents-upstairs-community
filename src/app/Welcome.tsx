import {browserRegisterStatus, unlock} from "./browserSignIn";
import { RestoreDialog } from "../recovery/RestoreDialog";
import { HireSettings } from "../execution/RunOptions";
import type { Choices } from "../../server/runtime/runSettings";
import { Specialty } from "../team/Specialty";
import { skills, maxTeam } from "../team/specialties";
import { needsOutcome, teamProblem, validField } from "../team/specialties";
import brandMark from "../brand.png";
import juniper from "../assets/juniper-studio.png";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowRight,
  ArrowLeft,
  Monitor,
  HardDrive,
  Terminal,
  LockKeyhole,
  FileText,
} from "lucide-react";
import { api } from "../api";
import type { Office } from "../contracts";
import type { Setup } from "../../server/workspace/setup";
import { MANAGER_CONTINUATION_RUN_CAP, ONGOING_RUN_CAP } from "../operations/ongoingRunCaps";
import {
  clearLaunchRecovery,
  fetchManagerLaunchStatus,
  loadLaunchRecovery,
  matchesLaunchDraft,
  saveLaunchRecovery,
  type LookupOutcome,
  type ManagerLaunchDraft,
  type ManagerLaunchRecovery,
} from "./managerLaunchRecovery";
import "./welcome.css";
const pictures = import.meta.glob("./office[0-9]*.png", { base: "../assets",
  eager: true,
  query: "?url",
  import: "default",
}) as Record<string, string>;
const titles = [
  "Let’s set up your office.",
  "Check your device",
  "Make it yours",
  "Stay local",
  "Connect Codex",
  "Start your office",
  "Your first workspace",
  "Meet your CEO",
  "What’s the goal?",
  "Review your team",
  "Set the ground rules",
  "Your first assignment",
  "Weekly sales review",
];
export function Brand({ showTagline = false }: { showTagline?: boolean }) {
  return (
    <span className="brandOS" role="img" aria-label={showTagline ? "Agents Upstairs. Send it upstairs." : "Agents Upstairs"} title="Agents Upstairs">
      <img src={brandMark} width={28} height={28} alt="" />
      <span>
        Agents Upstairs
        {showTagline && <small>Send it upstairs.</small>}
      </span>
    </span>
  );
}
const groups = [
  ["Welcome", "Device and owner profile"],
  ["Workspace", "Choose how to start"],
  ["Team", "Meet your CEO"],
  ["Permissions", "Set access and limits"],
  ["First task", "Review your plan"],
];
function SetupHelp({group, rehearsal}: {group:number; rehearsal?:boolean}) {
  const ref = useRef<HTMLDialogElement>(null);
  const answers = [
    "Choose a local password and keep your owner key somewhere safe. You can skip Codex sign-in and connect it later.",
    "Try Juniper Studio to practice reviewing a report. It uses fictional data and no AI. Choose an empty office to name your own team.",
    "Your CEO coordinates departments and work. Give each employee a unique name and choose a specialty. You can add people later in Team.",
    "The daily limit counts AI attempts, including retries. A provider may have its own limit. Hiring permission lets you add specialists during workflow setup.",
    "Review the team and objective before you approve. You decide when to give your CEO an assignment. Setup leaves schedules off.",
  ];
  return <>
    <button type="button" className="setupHelpButton" aria-haspopup="dialog"
      onClick={()=>ref.current?.showModal()}>Help</button>
    <dialog ref={ref} className="setupHelp" aria-labelledby="setupHelpTitle">
      <small>Setup help · {group+1} of 5</small>
      <h2 id="setupHelpTitle">{groups[group][0]}</h2>
      <p>{answers[group]}</p>
      <p>{rehearsal ? "This is a preview. Use practice details. No office will be created." :
        "Your office runs on the host computer. Keep it awake for scheduled work."}</p>
      <button type="button" className="go" onClick={()=>ref.current?.close()}>Return to setup</button>
    </dialog>
  </>;
}

function Frame({
  action,
  rehearsal,
  sample,
  step,
  heading,
  children,
  back,
  busy = false,
}: {
  busy?: boolean;
  step: number;
  heading?: string;
  children: ReactNode;
  action?: ReactNode;
  rehearsal?: boolean;
  sample?: boolean;
  back?: () => void;
}) {
  const group =
    step === 12
      ? 1
      : step < 5
        ? 0
        : step === 5 || step === 6
          ? 1
          : step < 10
            ? 2
            : step === 10
              ? 3
              : 4;
  const wizard = step >= 0;
  return (
    <main className={wizard ? "firstRun guidedSetup" : "firstRun"}>
      {wizard && (
        <>
          <div className="setupHeader">
            <Brand showTagline />
            <div className="setupLinks">
            <SetupHelp group={group} rehearsal={rehearsal}/>
            {rehearsal ? (
              <a href="/" className="closeRehearsal">
                Exit preview
              </a>
            ) : (
              <span>Community · Local setup</span>
            )}
            </div>
          </div>
          <aside className="setupRail" aria-label="Setup progress">
            <h2>Set up Agents Upstairs</h2>
            <ol>
              {groups.map(([label, hint], i) => (
                <li key={label} aria-current={i === group ? "step" : undefined}>
                  <span aria-hidden="true">{i + 1}</span>
                  <div>
                    <b>{label}</b>
                    <small>{hint}</small>
                  </div>
                </li>
              ))}
            </ol>
          </aside>
        </>
      )}
      <section>
        {!wizard && <Brand showTagline />}
        <div className="setupContent">
          {wizard && (
            <div className="stage">
              {groups[group][0]} · {group + 1} of 5
            </div>
          )}
          {rehearsal && (
            <small className="setupLocal">Preview · Nothing is saved</small>
          )}
          <h1 tabIndex={-1} id="setupTitle">
            {heading ?? (step < 0 ? "Welcome back" : titles[step])}
          </h1>
          {children}
        </div>
        <footer>
          {back ? (
            <button disabled={busy} onClick={back}>
              <ArrowLeft size={18} />
              Back
            </button>
          ) : (
            <span>Community　 /　 Local edition</span>
          )}
          {action}
        </footer>
      </section>
      <div className="setupPicture" aria-hidden="true">
        {(step === 12 || sample) && (
          <span className="setupStamp">Juniper Studio · Offline sample</span>
        )}
        <img
          key={step}
          src={
            sample ? juniper : pictures[
              "./office" +
                (step < 0
                  ? 2
                  : step === 12
                      ? 9
                      : step === 11
                        ? 10
                        : step === 6
                          ? 11
                          : step) +
                ".png"
            ]
          }
          className={sample ? "whole juniperScene" : step === 6 ? "whole" : ""}
        />
      </div>
    </main>
  );
}
export function Unlock({
  done,
  preview = false,
}: {
  done: () => void;
  preview?: boolean;
}) {
  const [err, warn] = useState(""),
    [key, manual] = useState(preview);
  const [available, offer] = useState(false);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [remember, setRemember] = useState(true);
  const toggled = useRef(false);
  const file = useRef<HTMLInputElement>(null);
  const keyFile = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (preview) return;
    let alive = true;
    void browserRegisterStatus()
      .then((status) => {
        if (!alive) return;
        offer(status.available);
        setNeedsSetup(status.needsSetup);
        if (status.needsSetup && !toggled.current) manual(true);
      })
      .catch(() => {
        if (!alive) return;
        offer(false);
        setNeedsSetup(false);
      });
    return () => {
      alive = false;
    };
  }, [preview]);
  return (
    <Frame
      step={-1}
      heading={
        !preview && needsSetup ? "Welcome to Agents Upstairs" : undefined
      }
    >
      <p>
        {preview
          ? "Sample office · No password needed. Open a paired tab or paste your preview key below."
          : key
            ? needsSetup
              ? "First time here? Confirm you’re on this computer using the setup key in .data/owner-key."
              : "Paste your local owner key."
            : "Enter the local password you created during setup."}
      </p>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const password = String(new FormData(e.currentTarget).get("pass"));
          try {
            if(key){
              const r=await fetch("/api/portfolio",{headers:{authorization:"Bearer "+password.trim()},redirect:"error"});
              if(!r.ok)throw Error();
              sessionStorage.setItem("owner",password.trim());
            }else await unlock(password,new FormData(e.currentTarget).has("rememberDevice"));
            done();
          } catch (error) {
            warn(error instanceof Error && error.message==="storage" ? "Browser storage is unavailable. Uncheck Remember this computer to unlock this tab." :
              "Could not unlock. Check your credentials or retry in a minute.",
            );
          }
        }}
      >
        <input
          key={String(key)}
          name="pass"
          type="password"
          required
          aria-label={key ? "Owner key" : "Local password"}
        />
        {!key && <>
          <label className="setupCheck">
            <input type="checkbox" name="rememberDevice" checked={remember} onChange={e => setRemember(e.target.checked)} />
            Remember this computer
          </label>
          <small>Stay signed in until you sign out. Use only on a private computer.</small>
        </>}
        {err && <p role="alert">{err}</p>}
        <button className="go">Unlock</button>
      </form>
      {!preview && key && needsSetup && (
        <>
          <input
            hidden
            ref={keyFile}
            type="file"
            aria-label="Owner key file"
            onChange={async (e) => {
              const selected = e.target.files?.[0];
              e.target.value = "";
              if (!selected) return;
              try {
                const trimmed = (await selected.text()).trim();
                if (!trimmed) throw Error();
                const r = await fetch("/api/portfolio", {
                  headers: { authorization: "Bearer " + trimmed },
                  redirect: "error",
                });
                if (!r.ok) throw Error();
                sessionStorage.setItem("owner", trimmed);
                done();
              } catch {
                warn(
                  "Choose the current .data/owner-key file from your local office folder.",
                );
              }
            }}
          />
          <button
            type="button"
            className="outline setupKeyFileButton"
            onClick={() => keyFile.current?.click()}
          >
            Choose .data/owner-key file
          </button>
        </>
      )}
      {!key && available && remember && <>
        <small>No password? Choose .data/remember-browser from your local office folder once. This grants owner access on this browser until sign-out.</small>
        <input hidden ref={file} type="file" aria-label="Local registration file" onChange={async e => {
          const selected = e.target.files?.[0];
          e.target.value = "";
          if (!selected) return;
          try {
            await unlock("", true, selected);
            done();
          } catch {
            warn("Choose the current remember-browser file. If already used, restart the local office for a new file.");
          }
        }} />
        <button type="button" onClick={() => file.current?.click()}>Choose registration file</button>
      </>}
      {!preview && (
        <button
          type="button"
          className="setupModeSwitch"
          onClick={() => {
            toggled.current = true;
            manual(!key);
            warn("");
          }}
        >
          {key
            ? needsSetup
              ? "Already have a password? Use password"
              : "Use password"
            : "First time? Use owner key"}
        </button>
      )}
      {key && (
        <p>
          {preview
            ? location.port === "4318"
              ? "Use your sample launcher to open a paired tab. For manual access, use .data/preview-4318-key. Start with Alder Studio."
              : "Open your sample launcher for a paired tab."
            : location.port === "4317"
              ? "Run npm run dashboard -- open in the project for a paired tab."
              : needsSetup
                ? "You’ll create your own local password on the next step."
                : "Find your setup key in .data/owner-key."}
        </p>
      )}
    </Frame>
  );
}
type Device = ReturnType<Setup["status"]>;
type ManagerLaunchResponse =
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
      id?: Office;
      stage?: "created" | "hired";
      recoverable?: boolean;
      inProgress?: boolean;
      error: string;
      hired?: string[];
    };
type PartialOffice = {
  id: Office;
  stage: "created" | "hired";
  error: string;
  hired: string[];
};
const PENDING_POLL_MS = 1000;
const MAX_PENDING_POLLS = 15;
class LaunchRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}
function defaultLaunchSettings(models: Device["models"], preferredModel = "gpt-6.1-terra"): Choices {
  const preferred = models.find((m) => m.model === preferredModel);
  if (preferred) {
    const effort = preferred.efforts.includes("low")
      ? "low"
      : preferred.efforts[0];
    return {
      model: preferred.model,
      effort: effort as Choices["effort"],
      priority: "normal",
    };
  }
  return { model: "default", effort: "low", priority: "normal" };
}
function compatibleLaunchSettings(
  saved: Choices | undefined,
  models: Device["models"],
): Choices {
  if (saved) {
    const model = saved.model || "default";
    const effort = saved.effort || "low";
    const match = models.find((m) => m.model === model);
    if (match && match.efforts.includes(effort)) {
      return {
        model,
        effort: effort as Choices["effort"],
        priority: saved.priority ?? "normal",
      };
    }
  }
  return defaultLaunchSettings(models);
}
function launchPayloadKey(args: {
  office: Office | null;
  company: string;
  manager: string;
  brief: string;
  homepage?: string;
  goal: string;
  remember: boolean;
  settings: Choices | undefined;
  specialistSettings?: Choices;
  limit: number;
  disableLimits: boolean;
  ongoing: boolean;
  managerContinuation?: true;
  departments?: true;
  localTools?: true;
}) {
  return JSON.stringify([
    args.office,
    args.company.trim(),
    args.manager.trim(),
    args.brief.trim(),
    args.goal.trim(),
    args.remember,
    args.settings ?? null,
    ...(args.specialistSettings ? [args.specialistSettings] : []),
    args.limit,
    args.disableLimits,
    args.ongoing,
    ...(args.homepage ? [args.homepage.trim()] : []),
    ...(args.departments ? [{ departments: true }] : []),
    ...(args.localTools ? [{ localTools: true }] : []),
    ...(args.managerContinuation ? [{ managerContinuation: true }] : []),
  ]);
}
async function setup(kind?: string, data?: unknown) {
  const r = await api(
    "/api/setup",
    kind
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ kind, data }),
        }
      : {},
  );
  if (!r.ok) throw Error(await r.text());
  return r.json();
}
async function launchOffice(data: unknown): Promise<ManagerLaunchResponse> {
  const r = await api("/api/setup", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind: "managerLaunch", data }),
  });
  const text = await r.text();
  if (r.ok || r.status === 409) {
    try {
      const parsed = JSON.parse(text) as ManagerLaunchResponse;
      if (parsed && typeof parsed === "object" && "ok" in parsed) return parsed;
    } catch {
      // Fall through to plain-text error handling below.
    }
  }
  throw new LaunchRequestError(text || "Could not launch office.", r.status);
}
type SetupProps =
  | { rehearsal: true }
  | {
      rehearsal?: false;
      finish: (id: Office, destination?: "work") => void;
      blank: () => void;
      keepMounted?: (hold: boolean) => void;
      initialRecovery?: ManagerLaunchRecovery | null;
      dismissRecovery?: () => void;
    };
export function Welcome(props: SetupProps) {
  const { rehearsal } = props;
  const initialRecovery = props.rehearsal
    ? null
    : (props.initialRecovery ?? null);
  const initialDraft = initialRecovery?.draft ?? null;
  const initialStatus = initialRecovery?.status ?? null;
  const initialPartial: PartialOffice | null =
    initialStatus &&
    !initialStatus.busy &&
    initialStatus.recoverable &&
    initialStatus.stage !== "started"
      ? {
          id: initialStatus.id,
          stage: initialStatus.stage,
          error: initialStatus.error ?? "Manager launch did not finish.",
          hired: initialStatus.hired,
        }
      : null;
  const initialPending =
    initialRecovery && initialStatus?.busy ? initialRecovery : null;
  const [step, go] = useState(initialDraft ? 8 : rehearsal ? 5 : 0),
    [start, chooseStart] = useState<"sample" | "empty">(
      rehearsal ? "sample" : "empty",
    ),
    [review, decide] = useState<"needs-revision" | "revised" | "accepted">(),
    [ownerName, setOwnerName] = useState(""),
    [rememberThisDevice, setRememberThisDevice] = useState(true),
    [deviceAttempt, retryDevice] = useState(0),
    [machine, setMachine] = useState<Device>(),
    [err, warn] = useState(initialPartial?.error ?? ""),
    [busy, wait] = useState(false),
    [connected, link] = useState<boolean>(),
    [company, name] = useState(initialDraft?.company ?? ""),
    [manager, boss] = useState(initialDraft?.manager ?? "Maya Chen"),
    [goal, aim] = useState(initialDraft?.goal ?? ""),
    [remember, save] = useState(initialDraft ? initialDraft.remember : true),
    [managerSettings, setManagerSettings] = useState<Choices>(),
    [teamReviewed, markReviewed] = useState(false),
    [staff, edit] = useState<
      { name: string; specialty: string; settings?: Choices }[]
    >([
      { name: "Nina", specialty: "Research" },
      { name: "Jon", specialty: "Writing" },
    ]),
    [limit, cap] = useState(initialDraft?.limit ?? 3),
    [hiring, allow] = useState(false),
    [managerLed, setManagerLed] = useState(Boolean(initialDraft) || !rehearsal),
    [brief, setBrief] = useState(initialDraft?.brief ?? ""),
    [homepage, setHomepage] = useState(initialDraft?.homepage ?? ""),
    [launchSettings, setLaunchSettings] = useState<Choices | undefined>(
      initialDraft?.managerSettings,
    ),
    [specialistSettings, setSpecialistSettings] = useState<Choices | undefined>(initialDraft?.specialistSettings),
    [disableLimits, setDisableLimits] = useState(
      initialDraft?.disableLimits ?? true,
    ),
    [ongoingGoal, setOngoingGoal] = useState(
      initialDraft?.ongoing ?? true,
    ),
    [departments, setDepartments] = useState(
      initialDraft ? Boolean(initialDraft.departments) : true,
    ),
    [localTools, setLocalTools] = useState(
      initialDraft ? Boolean(initialDraft.localTools) : true,
    ),
    [managerContinuation, setManagerContinuation] = useState(
      initialDraft?.managerContinuation ?? !initialDraft,
    ),
    [launchConsent, setLaunchConsent] = useState(false),
    [restoredConsentReset, setRestoredConsentReset] = useState(
      Boolean(initialPartial),
    ),
    [launchStatus, setLaunchStatus] = useState(""),
    [partialOffice, setPartialOffice] = useState<PartialOffice | null>(
      initialPartial,
    ),
    [pendingRecovery, setPendingRecovery] =
      useState<ManagerLaunchRecovery | null>(initialPending),
    [pendingPollsExhausted, setPendingPollsExhausted] = useState(false),
    [checkingRecovery, setCheckingRecovery] = useState(false);
  const hiringRange = departments ? "1–12" : "1–3";
  const continuationOptIn = ongoingGoal && managerContinuation ? true as const : undefined;
  const managerRuns = disableLimits && continuationOptIn;
  const assignmentRunCap = continuationOptIn ? MANAGER_CONTINUATION_RUN_CAP : ONGOING_RUN_CAP;
  const submittingRef = useRef(false);
  const launchIdRef = useRef(initialDraft?.requestId ?? crypto.randomUUID());
  const lastLaunchKeyRef = useRef(
    initialDraft
      ? launchPayloadKey({
          office: initialPartial?.id ?? initialDraft.office,
          company: initialDraft.company,
          manager: initialDraft.manager,
          brief: initialDraft.brief,
          goal: initialDraft.goal,
          remember: initialDraft.remember,
          settings: initialDraft.managerSettings,
          specialistSettings: initialDraft.specialistSettings,
          limit: initialDraft.limit,
          disableLimits: initialDraft.disableLimits,
          ongoing: initialDraft.ongoing,
          departments: initialDraft.departments,
          localTools: initialDraft.localTools,
          managerContinuation: initialDraft.managerContinuation,
          homepage: initialDraft.homepage,
        })
      : "",
  );
  const recoveryActiveRef = useRef(Boolean(initialRecovery));
  const prevStepRef = useRef(step);
  const keepMountedRef = useRef(props.rehearsal ? undefined : props.keepMounted);
  keepMountedRef.current = props.rehearsal ? undefined : props.keepMounted;
  const finishRef = useRef(props.rehearsal ? undefined : props.finish);
  finishRef.current = props.rehearsal ? undefined : props.finish;
  const pendingDraftRef = useRef<ManagerLaunchDraft | null>(
    pendingRecovery?.draft ?? null,
  );
  pendingDraftRef.current = pendingRecovery?.draft ?? null;
  const launchPending = Boolean(pendingRecovery);
  const launchLocked = busy || launchPending;
  useEffect(() => () => keepMountedRef.current?.(false), []);
  const effectiveLaunchSettings =
    launchSettings ??
    (machine ? (initialDraft ? defaultLaunchSettings(machine.models, "gpt-6-luna") : defaultLaunchSettings(machine.models)) : undefined);
  // Preserve inheritance and the request identity for launches saved before separate model choices.
  const effectiveSpecialistSettings = specialistSettings ??
    (!initialDraft && machine ? defaultLaunchSettings(machine.models, "gpt-6-luna") : undefined);
  const applyRecoveryLookup = (
    draft: ManagerLaunchDraft,
    outcome: LookupOutcome,
  ): "continue" | "retry" | "stop" => {
    if (outcome.kind === "locked") return "stop";
    if (outcome.kind === "error") return "retry";
    if (
      outcome.kind === "invalid" ||
      !outcome.status.found ||
      !matchesLaunchDraft(draft, outcome.status)
    ) {
      clearLaunchRecovery();
      recoveryActiveRef.current = false;
      setPendingRecovery(null);
      setPendingPollsExhausted(false);
      setPartialOffice(null);
      setRestoredConsentReset(false);
      setLaunchStatus("");
      warn("This launch request is no longer active on this host.");
      keepMountedRef.current?.(false);
      return "stop";
    }
    const status = outcome.status;
    if (status.stage === "started" && status.id && status.projectId) {
      clearLaunchRecovery();
      recoveryActiveRef.current = false;
      setPendingRecovery(null);
      setPendingPollsExhausted(false);
      setPartialOffice(null);
      setRestoredConsentReset(false);
      setLaunchStatus(
        "Office ready. Hired " +
          status.hired.join(", ") +
          " and started the first project.",
      );
      keepMountedRef.current?.(false);
      finishRef.current?.(status.id, "work");
      return "stop";
    }
    if (status.busy) {
      const updatedDraft =
        status.stage !== "pending" && status.id && !draft.office
          ? { ...draft, office: status.id }
          : draft;
      if (updatedDraft !== draft) saveLaunchRecovery(updatedDraft);
      setPendingRecovery({ draft: updatedDraft, status });
      return "continue";
    }
    if (status.stage !== "started") {
      const updatedDraft =
        status.id && !draft.office ? { ...draft, office: status.id } : draft;
      saveLaunchRecovery(updatedDraft);
      lastLaunchKeyRef.current = launchPayloadKey({
        office: status.id,
        company: updatedDraft.company,
        manager: updatedDraft.manager,
        brief: updatedDraft.brief,
        goal: updatedDraft.goal,
        remember: updatedDraft.remember,
        settings: updatedDraft.managerSettings,
        specialistSettings: updatedDraft.specialistSettings,
        limit: updatedDraft.limit,
        disableLimits: updatedDraft.disableLimits,
        ongoing: updatedDraft.ongoing,
        departments: updatedDraft.departments,
        localTools: updatedDraft.localTools,
        managerContinuation: updatedDraft.managerContinuation,
        homepage: updatedDraft.homepage,
      });
      setPendingRecovery(null);
      setPendingPollsExhausted(false);
      setLaunchConsent(false);
      setRestoredConsentReset(true);
      setLaunchStatus("");
      const message = status.error ?? "Manager launch did not finish.";
      setPartialOffice({
        id: status.id,
        stage: status.stage,
        error: message,
        hired: status.hired,
      });
      warn(message);
      keepMountedRef.current?.(true);
      return "stop";
    }
    clearLaunchRecovery();
    setPendingRecovery(null);
    keepMountedRef.current?.(false);
    return "stop";
  };
  const pendingRequestId = pendingRecovery?.draft.requestId ?? null;
  useEffect(() => {
    if (rehearsal || !pendingRequestId) return;
    let active = true;
    let timer: number | undefined;
    let controller: AbortController | null = null;
    let polls = 0;

    const scheduleNext = () => {
      if (!active) return;
      if (polls >= MAX_PENDING_POLLS) {
        setPendingPollsExhausted(true);
        return;
      }
      if (document.hidden) return;
      timer = window.setTimeout(() => {
        timer = undefined;
        void pollOnce();
      }, PENDING_POLL_MS);
    };

    const pollOnce = async () => {
      if (!active || document.hidden || !pendingDraftRef.current) return;
      polls++;
      controller?.abort();
      const localController = new AbortController();
      controller = localController;
      const outcome = await fetchManagerLaunchStatus(
        pendingRequestId,
        localController.signal,
      );
      if (!active || localController.signal.aborted || !pendingDraftRef.current)
        return;
      const next = applyRecoveryLookup(pendingDraftRef.current, outcome);
      if (next === "continue" || next === "retry") scheduleNext();
    };

    const onVisible = () => {
      if (
        !document.hidden &&
        active &&
        polls < MAX_PENDING_POLLS &&
        timer === undefined
      ) {
        void pollOnce();
      }
    };

    document.addEventListener("visibilitychange", onVisible);
    scheduleNext();

    return () => {
      active = false;
      if (timer !== undefined) window.clearTimeout(timer);
      controller?.abort();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [pendingRequestId, rehearsal]);
  const recheckPendingStatus = async () => {
    if (rehearsal || !pendingRecovery || checkingRecovery) return;
    setCheckingRecovery(true);
    warn("");
    try {
      const outcome = await fetchManagerLaunchStatus(
        pendingRecovery.draft.requestId,
      );
      if (outcome.kind === "error") {
        warn("Could not reach the host to check launch status. Try again.");
      } else {
        applyRecoveryLookup(pendingRecovery.draft, outcome);
      }
    } finally {
      setCheckingRecovery(false);
    }
  };
  const dismissActiveRecovery = () => {
    clearLaunchRecovery();
    recoveryActiveRef.current = false;
    setPendingRecovery(null);
    setPendingPollsExhausted(false);
    setPartialOffice(null);
    setRestoredConsentReset(false);
    setLaunchStatus("");
    warn("");
    if (!props.rehearsal) {
      props.keepMounted?.(false);
      props.dismissRecovery?.();
    }
  };
  useEffect(() => {
    if (rehearsal) {
      setMachine({
        owner: null,
        platform: "darwin",
        codex: false,
        clis: { codex: false, antigravity: false, claude: false },
        limit: 3,
        models: [{ model: "default", efforts: ["low", "medium", "high"] }],
      });
      return;
    }
    let alive = true;
    setup()
      .then((d) => {
        if (alive) {
          setMachine(d);
          if (!recoveryActiveRef.current) cap(Math.min(3, d.limit));
          else cap((prev) => Math.min(prev, d.limit));
          setLaunchSettings((prev) => initialDraft && !prev ? defaultLaunchSettings(d.models, "gpt-6-luna") : compatibleLaunchSettings(prev, d.models));
          if (d.owner && !recoveryActiveRef.current) go(5);
        }
      })
      .catch(() => {
        if (alive) warn("Could not load device settings.");
      });
    return () => {
      alive = false;
    };
  }, [deviceAttempt, rehearsal]);
  useEffect(() => {
    document.getElementById("setupTitle")?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
    if (prevStepRef.current !== step) {
      prevStepRef.current = step;
      warn("");
    }
  }, [step]);
  const check = async () => {
    if (rehearsal) return;
    wait(true);
    warn("");
    try {
      const response = await setup("check");
      link(response.connected);
      if (response.result === "incompatible") warn("Check version");
      else if (response.result === "unsafe") warn("API key found");
      else if (response.result === "unavailable") warn("Not found");
      else if (response.result && !["ok", "auth"].includes(response.result))
        warn("Check failed");
    } catch {
      link(undefined);
      warn("Check failed");
    } finally {
      wait(false);
    }
  };
  const row = (label: string, value: string, icon?: ReactNode) => (
    <div className="setupRow">
      <span>
        {icon}
        {label}
      </span>
      <strong>{value}</strong>
    </div>
  );
  return (
    <Frame
      rehearsal={rehearsal}
      sample={step === 5 && start === "sample"}
      action={
        <button
          form="guidedOffice"
          type="submit"
          disabled={launchLocked || !machine}
          className="go"
        >
          {
            [
              "Set up on this device",
              "Continue",
              "Create local profile",
              "Continue locally",
              connected ? "Continue" : "Set up later",
              "Continue",
              "Continue with a team",
              "Continue with CEO",
              managerLed && !rehearsal
                ? launchPending
                  ? "Launch in progress…"
                  : busy
                    ? "Launching office…"
                    : partialOffice?.stage === "hired"
                      ? "Retry starting work"
                      : partialOffice
                        ? "Retry team design & start"
                        : "Approve, hire team & start work"
                : "Propose a team",
              "Review permissions",
              "Review first assignment",
              rehearsal ? "Finish preview" : "Approve team & enter",
              "Return to workspace choices",
            ][step]
          }{" "}
          <ArrowRight />
        </button>
      }
      step={step}
      busy={launchLocked}
      back={
        step > (rehearsal ? 5 : 0) &&
        step !== 3 &&
        !(step === 8 && (partialOffice || launchPending))
          ? () => go(step === 12 ? 5 : step - 1)
          : undefined
      }
    >
      <form
        id="guidedOffice"
        onSubmit={async (e) => {
          e.preventDefault();
          if (
            submittingRef.current ||
            launchLocked ||
            !machine ||
            (rehearsal && step < 5)
          )
            return;
          submittingRef.current = true;
          const form = e.currentTarget;
          const f = new FormData(form);
          wait(true);
          try {
            warn("");
            if (step === 6 && !validField(company))
              throw Error(
                "Enter an organization name with 2–42 visible characters.",
              );
            if (step === 7 && !validField(manager))
              throw Error("Enter a CEO name with 2–42 visible characters.");
            if (step === 8 && goal.trim().length < 8)
              throw Error("Describe your goal in at least 8 characters.");
            if (step === 8 && managerLed) {
              if (props.rehearsal)
                throw Error(
                  "Manager-led launch is unavailable in offline preview.",
                );
              if (needsOutcome(goal))
                throw Error(
                  "Describe a concrete outcome in your goal before starting work.",
                );
              if (brief.trim().length < 8)
                throw Error("Describe your business in at least 8 characters.");
              if (!launchConsent)
                throw Error(
                  "Confirm the one-time hiring and project launch consent before continuing.",
                );
              const dailyLimit = Math.min(Math.max(1, limit), machine.limit);
              if (dailyLimit < 1)
                throw Error(
                  "Manager-led launch needs a positive daily AI attempt limit.",
                );
              const selectedSettings =
                effectiveLaunchSettings ?? defaultLaunchSettings(machine.models);
              const payloadKey = launchPayloadKey({
                office: partialOffice?.id ?? null,
                company,
                manager,
                brief,
                goal,
                remember,
                settings: selectedSettings,
                specialistSettings: effectiveSpecialistSettings,
                limit: dailyLimit,
                disableLimits,
                ongoing: ongoingGoal,
                departments: departments || undefined,
                localTools: localTools || undefined,
                managerContinuation: continuationOptIn,
                homepage: ongoingGoal ? homepage.trim() : undefined,
              });
              if (
                lastLaunchKeyRef.current &&
                lastLaunchKeyRef.current !== payloadKey
              )
                launchIdRef.current = crypto.randomUUID();
              lastLaunchKeyRef.current = payloadKey;
              const previousRecovery = loadLaunchRecovery();
              const draftInput = {
                requestId: launchIdRef.current,
                office: partialOffice?.id ?? null,
                company: company.trim(),
                manager: manager.trim(),
                goal: goal.trim(),
                brief: brief.trim(),
                remember,
                managerSettings: selectedSettings,
                specialistSettings: effectiveSpecialistSettings,
                limit: dailyLimit,
                disableLimits,
                ongoing: ongoingGoal,
                ...(departments ? { departments: true as const } : {}),
                ...(localTools ? { localTools: true as const } : {}),
                ...(continuationOptIn ? { managerContinuation: continuationOptIn } : {}),
                ...(ongoingGoal && homepage.trim() ? { homepage: homepage.trim() } : {}),
              };
              saveLaunchRecovery(draftInput);
              setLaunchStatus(
                partialOffice?.stage === "hired"
                  ? "Starting the first internal project with " +
                      manager.trim() +
                      "…"
                  : partialOffice
                    ? "Retrying team design and project start on " +
                      company.trim() +
                      "…"
                    : "Creating your office, designing the team with " +
                      manager.trim() +
                      `, hiring ${hiringRange} permanent specialists, and starting work…`,
              );
              let holdAfter = !!partialOffice;
              props.keepMounted?.(true);
              try {
                const res = await launchOffice({
                  id: launchIdRef.current,
                  ...(partialOffice ? { office: partialOffice.id } : {}),
                  company: company.trim(),
                  manager: manager.trim(),
                  brief: brief.trim(),
                  goal: goal.trim(),
                  remember,
                  managerSettings: selectedSettings,
                  specialistSettings: effectiveSpecialistSettings,
                  limit: dailyLimit,
                  disableLimits,
                  ...(managerRuns ? {managerRuns:true} : {}),
                  ongoing: ongoingGoal,
                  ...(departments ? { departments: true as const } : {}),
                ...(localTools ? { localTools: true as const } : {}),
                  ...(continuationOptIn ? { managerContinuation: continuationOptIn } : {}),
                  ...(ongoingGoal && homepage.trim() ? { homepage: homepage.trim() } : {}),
                  consent: true,
                });
                if (res.ok) {
                  holdAfter = false;
                  clearLaunchRecovery();
                  recoveryActiveRef.current = false;
                  setPartialOffice(null);
                  setRestoredConsentReset(false);
                  setLaunchStatus(
                    "Office ready. Hired " +
                      res.hired.join(", ") +
                      " and started the first project.",
                  );
                  props.keepMounted?.(false);
                  props.finish(res.id, "work");
                  return;
                }
                setLaunchStatus("");
                if (res.recoverable && res.id && res.stage) {
                  holdAfter = true;
                  saveLaunchRecovery({ ...draftInput, office: res.id });
                  setPartialOffice({
                    id: res.id,
                    stage: res.stage,
                    error: res.error,
                    hired: res.hired ?? [],
                  });
                } else if (res.inProgress) {
                  holdAfter = true;
                } else {
                  if (previousRecovery && partialOffice)
                    saveLaunchRecovery(previousRecovery);
                  else if (!partialOffice) clearLaunchRecovery();
                }
                throw Error(res.error);
              } catch (launchErr) {
                if (
                  launchErr instanceof LaunchRequestError &&
                  launchErr.status === 400
                ) {
                  if (previousRecovery && partialOffice)
                    saveLaunchRecovery(previousRecovery);
                  else if (!partialOffice) clearLaunchRecovery();
                }
                throw launchErr;
              } finally {
                props.keepMounted?.(holdAfter);
              }
            }
            if (step === 9) {
              const issue = teamProblem(manager, staff);
              if (issue) throw Error(issue);
            }
            if (step === 2) {
              if (!validField(ownerName))
                throw Error("Enter your name with 2–42 visible characters.");
              if (f.get("password") !== f.get("confirm"))
                throw Error("Passwords don’t match.");
              setMachine(
                await setup("owner", {
                  name: f.get("owner"),
                  password: f.get("password"),
                }),
              );
              if (rememberThisDevice && !rehearsal) {
                await unlock(String(f.get("password")), true).catch(() => {});
              }
            }
            if (step === 8 && !teamReviewed) {
              markReviewed(true);
              const specialty = /code|software|release|bug/i.test(goal)
                ? "Engineering"
                : /stock|inventory/i.test(goal)
                  ? "Inventory planning"
                  : /customer|launch|campaign/i.test(goal)
                    ? "Customer research"
                    : "Research";
              edit((old) =>
                old.map((s, i) =>
                  i === 0 && s.specialty === "Research"
                    ? { ...s, specialty }
                    : s,
                ),
              );
            }
            if (step === 5 && start === "sample") {
              decide(undefined);
              go(12);
              return;
            }
            if (step === 12) {
              chooseStart("empty");
              go(5);
              return;
            }
            if (step === 11) {
              if (props.rehearsal) {
                location.reload();
                return;
              }
              const res = await setup("team", {
                company,
                manager,
                managerSettings,
                staff,
                goal,
                remember,
                hiring,
                disableLimits: disableLimits && limit>0,
                limit,
              });
              clearLaunchRecovery();
              props.finish(res.id);
              return;
            }
            go(step + 1);
          } catch (e) {
            setLaunchStatus("");
            const message = e instanceof Error ? e.message : "Setup failed";
            warn(message);
            const employee = message.match(/^Employee (\d+)/)?.[1];
            const field = form.querySelector<HTMLElement>(
              employee
                ? '[aria-label="Employee ' + employee + '"]'
                : message.includes("match")
                  ? '[name="confirm"]'
                  : "input,textarea,select",
            );
            field?.focus();
          } finally {
            submittingRef.current = false;
            wait(false);
          }
        }}
      >
        <div key={step}>
          {step === 0 && (
            <p>
              Your office runs on the computer hosting Agents Upstairs. You choose who
              joins your team and what they can do.
            </p>
          )}
          {step === 1 && machine && (
            <>
              {row(
                "Device",
                machine.platform === "darwin" ? "macOS" : machine.platform,
                <Monitor />,
              )}
              {row("Local database", "Ready", <HardDrive />)}
              {row(
                "Codex CLI",
                machine.codex ? "Detected" : "Optional",
                <Terminal />,
              )}
              {row(
                "Antigravity CLI (agy)",
                machine.clis?.antigravity ? "Detected" : "Optional",
                <Terminal />,
              )}
              {row(
                "Claude Code (claude)",
                machine.clis?.claude ? "Detected" : "Optional",
                <Terminal />,
              )}
              <p>These checks use no AI tokens.</p>
            </>
          )}
          {step === 2 && (
            <>
              <label>
                Your name
                <input
                  required
                  minLength={2}
                  maxLength={42}
                  name="owner"
                  value={ownerName}
                  onChange={(e) => setOwnerName(e.target.value)}
                  autoComplete="name"
                />
              </label>
              <label>
                Local password
                <input
                  required
                  minLength={12}
                  maxLength={256}
                  name="password"
                  type="password"
                  placeholder="At least 12 characters"
                  autoComplete="new-password"
                />
              </label>
              <label>
                Confirm password
                <input
                  required
                  name="confirm"
                  type="password"
                  autoComplete="new-password"
                />
              </label>
              <label className="setupCheck">
                <input
                  type="checkbox"
                  checked={rememberThisDevice}
                  onChange={(e) => setRememberThisDevice(e.target.checked)}
                />
                Remember this computer
              </label>
              <small>
                Stay signed in on this browser until you sign out. Use only on a
                private computer.
              </small>
              <small>
                Use this password to open your workspace in another local
                browser. Keep your owner key for recovery.
              </small>
            </>
          )}
          {step === 3 && (
            <>
              <p>
                Hi {String(machine?.owner)}. Your local profile is ready. No
                online account is required.
              </p>
              {row("Storage", "Host computer", <HardDrive />)}
              {row("Product tracking", "Off", <LockKeyhole />)}
              <p>
                If you run an AI task, its instructions and selected context go
                to Codex.
              </p>
            </>
          )}
          {step === 4 && (
            <>
              <p>
                Use your ChatGPT subscription through the local Codex CLI. You
                can finish setup without it.
              </p>
              <div className="signInStatus" role="status" aria-live="polite">
                {row(
                  "Codex CLI",
                  busy
                    ? "Checking…"
                    : err ||
                        (connected === true
                          ? "Signed in"
                          : connected === false
                            ? "Sign-in needed"
                            : machine?.codex
                              ? "Detected"
                              : "Not found"),
                  <Terminal />,
                )}
              </div>
              <small className="signInHint">
                {err === "Check version" ? (
                  "Use Codex CLI 0.169.0 or later with skill controls. Check again after updating."
                ) : err === "API key found" ? (
                  "Start Agents Upstairs without OpenAI or Codex API keys to use your subscription."
                ) : (
                  <>
                    To sign in or switch accounts, run <code>codex login</code>{" "}
                    in Terminal, then check again.
                  </>
                )}
              </small>
              <button
                type="button"
                className="outline"
                disabled={busy}
                onClick={check}
              >
                Check sign-in
              </button>
              {(machine?.clis?.antigravity || machine?.clis?.claude) && (
                <small>
                  Also detected on this device:{" "}
                  {[
                    machine.clis.antigravity && "Antigravity CLI (agy)",
                    machine.clis.claude && "Claude Code (claude)",
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                  .
                </small>
              )}
            </>
          )}
          {step === 5 && (
            <>
              <p>
                {rehearsal
                  ? "Explore a sample or plan a team with practice details. No account needed."
                  : "Choose how to start. Your owner profile is saved on the host computer."}
              </p>
              <fieldset className="setupOptions">
                <legend>Workspace type</legend>
                <label>
                  <input
                    type="radio"
                    name="start"
                    checked={start === "sample"}
                    onChange={() => chooseStart("sample")}
                  />
                  <span>
                    <b>Try a sample company</b>
                    <small>
                      Review a report with the team at Juniper Studio. Nothing
                      is saved.
                    </small>
                  </span>
                </label>
                <label>
                  <input
                    type="radio"
                    name="start"
                    checked={start === "empty"}
                    onChange={() => chooseStart("empty")}
                  />
                  <span>
                    <b>Create an empty office</b>
                    <small>
                      Start from scratch. Add your team now or later.
                    </small>
                  </span>
                </label>
              </fieldset>
              {!props.rehearsal && <RestoreDialog finish={props.finish}/>}
              <small className="setupLocal">
                <Monitor size={17} /> No API key or subscription needed
              </small>
              <div className="setupMobileScene" aria-hidden="true">
                <img alt="" src={juniper} />
                <span>Juniper Studio · Offline sample</span>
              </div>
            </>
          )}
          {step === 12 && (
            <>
              <p className="setupLocal">Offline sample · Juniper Studio</p>
              <p>
                You asked Maya for a weekly sales review. She assigned Nina to
                check the figures and Jon to draft the summary.
              </p>
              <strong>Source · Juniper Studio sample sales records</strong>
              {row("Last week · 7 days", "20 sales")}
              {row("This week · 3 days", "12 sales")}
              <p>
                {review === "revised" || review === "accepted" ? (
                  <><b>Jon’s revised draft</b> “12 sales in three days. Weekly comparison pending.”</>
                ) : (
                  <><b>Jon’s draft</b> “Sales fell 40% this week.”</>
                )}
              </p>
              <div className="sampleDecision">
                <button
                  type="button"
                  disabled={review === "revised" || review === "accepted"}
                  onClick={() => decide("revised")}
                >
                  Ask for a revision
                </button>
                <button
                  type="button"
                  disabled={review === "accepted"}
                  onClick={() => decide(review === "revised" ? "accepted" : "needs-revision")}
                >
                  {review === "revised" || review === "accepted" ? "Accept revised draft" : "Accept draft"}
                </button>
              </div>
              <div role="status">
                {review && (
                  <p>
                    {review === "accepted"
                      ? "Practice review complete. You accepted the revised draft with the weekly comparison still pending."
                      : review === "revised"
                        ? "Maya reviewed Jon’s revision against both sales records. There isn’t a complete week to compare yet."
                        : "That compares three days with seven. Try asking for a revision before judging the trend."}
                  </p>
                )}
              </div>
              <small>
                Scripted practice only. No messages, saved work or AI calls.
              </small>
            </>
          )}
          {step === 11 && (
            <>
              <p>
                <b>{company}</b> · {manager} will coordinate your team.
              </p>
              <div className="setupBrief">
                <b>First objective</b>
                <p>{goal}</p>
              </div>
              {row("Team", String(staff.length + 1) + " people")}
              {row("Local limits", disableLimits && limit>0 ? "Off" : limit+" attempts per day")}
              {row(
                "Specialist hiring",
                hiring ? "During installation" : "Blocked",
              )}
              {row("Knowledge source", remember ? "Save goal" : "Off")}
              {row("Schedules", "None")}
              <small>
                {rehearsal
                  ? "Finish to return to the start. Your practice team and objective will be discarded."
                  : "Approval creates your office and saves this objective. Give your CEO an assignment in chat when you’re ready. Nothing starts automatically."}
              </small>
            </>
          )}
          {step === 6 && (
            <>
              <label>
                Organization name
                <input
                  required
                  minLength={2}
                  maxLength={42}
                  value={company}
                  onChange={(e) => name(e.target.value)}
                  placeholder="Enter a name"
                />
              </label>
              <p>
                Each workspace keeps its own team, knowledge and permissions.
              </p>
            </>
          )}
          {step === 7 && (
            <>
              <p>
                Your CEO builds your departments, hires department managers and
                specialists, and drives your company goals.
              </p>
              <label>
                CEO name
                <input
                  required
                  minLength={2}
                  maxLength={42}
                  value={manager}
                  onChange={(e) => boss(e.target.value)}
                />
              </label>
              <small>You’ll review the launch plan before anything starts.</small>
            </>
          )}
          {step === 8 && (
            <>
              {managerLed && !rehearsal ? (
                <>
                  <label>
                    Describe your business and services for{" "}
                    {manager.trim() || "your CEO"}
                    <textarea
                      rows={3}
                      required
                      minLength={8}
                      maxLength={800}
                      value={brief}
                      onChange={(e) => setBrief(e.target.value)}
                      placeholder="What your business does, services you offer, who you serve, and what matters most…"
                      disabled={launchLocked}
                    />
                  </label>
                  <label>
                    What should {manager.trim() || "your CEO"} help you
                    accomplish?
                    <textarea
                      rows={3}
                      required
                      minLength={8}
                      maxLength={600}
                      value={goal}
                      onChange={(e) => aim(e.target.value)}
                      placeholder="Describe your first objective…"
                      disabled={launchLocked}
                    />
                  </label>
                </>
              ) : (
                <>
                  <label>
                    What should {manager.trim() || "your CEO"} help you
                    accomplish?
                    <textarea
                      rows={4}
                      required
                      minLength={8}
                      maxLength={600}
                      value={goal}
                      onChange={(e) => aim(e.target.value)}
                      placeholder="Describe your first objective…"
                      disabled={launchLocked}
                    />
                  </label>
                  <label className="setupCheck">
                    <input
                      type="checkbox"
                      checked={remember}
                      onChange={(e) => save(e.target.checked)}
                      disabled={launchLocked || !!partialOffice}
                    />
                    Also save this goal as a knowledge source
                  </label>
                  <small>
                    The goal stays on the profile. Saving a source makes it
                    available for optional recall.
                  </small>
                </>
              )}
              <fieldset className="setupOptions">
                <legend>How should your company start?</legend>
                <label>
                  <input
                    type="radio"
                    name="teamStart"
                    checked={managerLed}
                    disabled={launchLocked || !!rehearsal}
                    onChange={() => {
                      setManagerLed(true);
                      warn("");
                    }}
                  />
                  <span>
                    <b>
                      Let {manager.trim() || "your CEO"} build your company and
                      start now
                    </b>
                    <small>
                      {rehearsal
                        ? "Unavailable in offline preview. Use manual setup to continue preview."
                        : departments
                          ? `Create the office, organize departments (${hiringRange} hires), and start internal work on your first goal.`
                          : `Create the office, hire ${hiringRange} specialists, and start internal work on your first goal.`}
                    </small>
                  </span>
                </label>
                <label>
                  <input
                    type="radio"
                    name="teamStart"
                    checked={!managerLed}
                    disabled={launchLocked || !!partialOffice}
                    onChange={() => {
                      setManagerLed(false);
                      setLaunchStatus("");
                      warn("");
                    }}
                  />
                  <span>
                    <b>Review team manually</b>
                    <small>
                      Edit specialist names, specialties, and permissions
                      yourself. 0 AI calls during setup.
                    </small>
                  </span>
                </label>
              </fieldset>
              {managerLed && !rehearsal && (
                <>
                  <div className="setupBrief setupSummaryCard">
                    {row(
                      "Team",
                      departments
                        ? "Departments · Up to 13 seats (CEO + 1–12 hires)"
                        : "Up to 4 seats (CEO + 1–3 hires)",
                    )}
                    {row(
                      "Models",
                      `${effectiveLaunchSettings?.model ?? "default"} (CEO) · ${(effectiveSpecialistSettings ?? effectiveLaunchSettings)?.model ?? "default"} (team)`,
                    )}
                    {row(
                      "Tools",
                      `${localTools ? "Local CRM ready" : "Drafts only"} · No external sends`,
                    )}
                    {row(
                      "Limits",
                      disableLimits
                        ? managerRuns
                          ? "Off · CEO manages runs"
                          : "Off · Provider quotas apply"
                        : `${Math.min(Math.max(1, limit), machine?.limit ?? 3)} attempts / 24h`,
                    )}
                  </div>
                  <details className="setupAdvanced">
                    <summary>Customize departments, models & run rules</summary>
                    <div className="setupAdvancedBody">
                      <label className="setupCheck">
                        <input
                          type="checkbox"
                          checked={departments}
                          disabled={launchLocked || !!partialOffice}
                          onChange={(event) => {
                            setDepartments(event.target.checked);
                            setLaunchConsent(false);
                          }}
                        />
                        Build departments with department managers and
                        specialists. Allow up to 12 hires plus your CEO.
                      </label>
                      <label className="setupCheck">
                        <input
                          type="checkbox"
                          checked={localTools}
                          disabled={launchLocked || !!partialOffice}
                          onChange={(event) => {
                            setLocalTools(event.target.checked);
                            setLaunchConsent(false);
                          }}
                        />
                        Allow {manager.trim() || "your CEO"} to create a local
                        CRM if needed and see lead counts. Manage access in
                        Tools.
                      </label>
                      <label className="setupCheck">
                        <input
                          type="checkbox"
                          checked={remember}
                          onChange={(e) => save(e.target.checked)}
                          disabled={launchLocked || !!partialOffice}
                        />
                        Also save this goal as a knowledge source
                      </label>
                      <small>
                        The goal stays on the profile. Saving a source makes it
                        available for optional recall.
                      </small>
                      {ongoingGoal && (
                        <label>
                          Public business homepage (optional)
                          <input
                            type="url"
                            maxLength={320}
                            value={homepage}
                            onChange={(event) =>
                              setHomepage(event.target.value)
                            }
                            disabled={launchLocked}
                            placeholder="https://example.com/"
                          />
                          <small>
                            The launch can read this page when the local host
                            has approved its exact address.
                          </small>
                        </label>
                      )}
                      {machine && (
                        <fieldset className="setupModelSettings">
                          <legend>CEO model and effort</legend>
                          <HireSettings
                            models={machine.models}
                            value={effectiveLaunchSettings}
                            update={(next) => {
                              if (!launchLocked) setLaunchSettings(next);
                            }}
                          />
                        </fieldset>
                      )}
                      {machine && (
                        <fieldset className="setupModelSettings">
                          <legend>Specialist model and effort</legend>
                          <HireSettings
                            models={machine.models}
                            value={
                              effectiveSpecialistSettings ??
                              effectiveLaunchSettings
                            }
                            update={(next) => {
                              if (!launchLocked) setSpecialistSettings(next);
                            }}
                          />
                          <small>
                            Used for each new permanent specialist. Existing
                            employees keep their saved settings.
                          </small>
                        </fieldset>
                      )}
                      <label className="setupCheck">
                        <input
                          type="checkbox"
                          checked={ongoingGoal}
                          onChange={(e) => {
                            setOngoingGoal(e.target.checked);
                            setLaunchConsent(false);
                          }}
                          disabled={launchLocked}
                        />
                        Continue automatically for up to 3 sequential internal
                        assignments
                      </label>
                      <small>
                        {managerRuns
                          ? "Your CEO can request revisions until review passes. Stop the goal in Work."
                          : ongoingGoal
                            ? `After each assignment reaches Ready, your CEO starts the next distinct internal deliverable automatically (up to 3 assignments in the initial goal and ${assignmentRunCap} calls each). Work pauses for owner decisions and stops when you click Stop.`
                            : "Off: your CEO will run only the first internal assignment (up to 5 Codex calls) and wait for you."}
                      </small>
                      {ongoingGoal && (
                        <label className="setupCheck">
                          <input
                            type="checkbox"
                            checked={managerContinuation}
                            onChange={(e) => {
                              setManagerContinuation(e.target.checked);
                              setLaunchConsent(false);
                            }}
                            disabled={launchLocked}
                          />
                          {disableLimits
                            ? "Let the CEO choose how many calls to use"
                            : `Allow up to ${MANAGER_CONTINUATION_RUN_CAP} calls per assignment`}{" "}
                          for drafting and reviews, and one internal follow-up
                          assignment. The CEO can fill one approved open seat
                          during initial planning.
                        </label>
                      )}
                      <label className="setupCheck">
                        <input
                          type="checkbox"
                          checked={disableLimits}
                          onChange={(e) => {
                            setDisableLimits(e.target.checked);
                            setLaunchConsent(false);
                          }}
                          disabled={launchLocked || (machine?.limit ?? 3) < 1}
                        />
                        Turn off this office’s daily attempt cap, shared token
                        budget, and personal reserve. Provider quotas and
                        explicit caps still apply.
                      </label>
                      <small>
                        With limits on, work pauses at{" "}
                        {Math.min(Math.max(1, limit), machine?.limit ?? 3)}{" "}
                        attempts per 24 hours. The shared token budget and
                        personal reserve also apply. Holds and approvals stay
                        active either way.
                      </small>
                    </div>
                  </details>
                  {restoredConsentReset && partialOffice && !launchConsent && (
                    <small role="status">
                      Consent was reset after reload. Review your details and
                      re-confirm below before retrying on{" "}
                      {company.trim() || "this office"}.
                    </small>
                  )}
                  <label className="setupCheck">
                    <input
                      type="checkbox"
                      checked={launchConsent}
                      onChange={(e) => {
                        setLaunchConsent(e.target.checked);
                        if (e.target.checked) setRestoredConsentReset(false);
                      }}
                      disabled={launchLocked}
                    />
                    {ongoingGoal
                      ? managerRuns
                        ? `I approve creating ${company.trim() || "this office"}, hiring ${hiringRange} specialists, up to three internal assignments with CEO-controlled runs, one hire within available seats and one reviewed follow-up.${departments && !homepage.trim() ? " Each other staffed department can start a separate card." : ""} No external sends, publishing or spending.`
                        : `I approve creating ${company.trim() || "this office"}, letting ${manager.trim() || "my CEO"} hire ${hiringRange} permanent specialists, and running up to 3 sequential internal assignments with up to ${assignmentRunCap} Codex calls each.${continuationOptIn ? " I also approve filling one approved open seat during initial planning and starting one reviewed internal follow-up assignment under the same cap." : ""} Internal drafts only. No external sends, publishing or spending.`
                      : `I approve creating ${company.trim() || "this office"}, letting ${manager.trim() || "my CEO"} hire ${hiringRange} permanent specialists, and starting this internal project (up to 5 Codex calls) using Codex AI attempts. Internal drafts only — no external sends, publishing, spending, or outside authority.`}
                  </label>
                  {launchStatus && (
                    <p role="status" aria-live="polite">
                      {launchStatus}
                    </p>
                  )}
                  {pendingRecovery && (
                    <div className="setupBrief" role="status" aria-live="polite">
                      <strong>
                        {pendingRecovery.status.stage === "hired"
                          ? "Launch in progress — team hired, starting work"
                          : "Launch in progress on this host"}
                      </strong>
                      <p>
                        {pendingPollsExhausted
                          ? "Your launch is still running on the host. Automatic status checks paused — check again when ready."
                          : pendingRecovery.status.stage === "hired"
                            ? "Hired " +
                              pendingRecovery.status.hired.join(", ") +
                              ". Waiting for the first internal project to start for " +
                              (company.trim() || "this office") +
                              "…"
                            : "Waiting for " +
                              (manager.trim() || "your CEO") +
                              " to finish designing the team and starting work for " +
                              (company.trim() || "this office") +
                              "…"}
                      </p>
                      <button
                        type="button"
                        className="outline"
                        disabled={checkingRecovery}
                        onClick={() => void recheckPendingStatus()}
                      >
                        {checkingRecovery ? "Checking status…" : "Check status"}
                      </button>
                      <button
                        type="button"
                        className="outline"
                        disabled={checkingRecovery}
                        onClick={dismissActiveRecovery}
                      >
                        Dismiss
                      </button>
                    </div>
                  )}
                  {partialOffice && (
                    <div className="setupBrief" role="status">
                      <strong>
                        {partialOffice.stage === "hired"
                          ? "Office and permanent team created — work did not start yet"
                          : "Manager-only office created — no specialists hired yet"}
                      </strong>
                      <p>
                        {partialOffice.stage === "hired"
                          ? "Hired: " +
                            partialOffice.hired.join(", ") +
                            ". Retry below to start the first project without hiring again, or open your office now."
                          : "Your brief and goal are still here. Adjust them or your limit option and retry on this office without creating a duplicate company, or open the office now."}
                      </p>
                      <button
                        type="button"
                        className="outline"
                        disabled={launchLocked}
                        onClick={() => {
                          clearLaunchRecovery();
                          recoveryActiveRef.current = false;
                          setPartialOffice(null);
                          setRestoredConsentReset(false);
                          if (!props.rehearsal) {
                            props.keepMounted?.(false);
                            props.finish(partialOffice.id);
                          }
                        }}
                      >
                        Open office as-is
                      </button>
                      <button
                        type="button"
                        className="outline"
                        disabled={launchLocked}
                        onClick={dismissActiveRecovery}
                      >
                        Dismiss
                      </button>
                    </div>
                  )}
                </>
              )}
            </>
          )}
          {step === 9 && (
            <>
              <p>
                Suggested roles for {company}. Change the names and specialties
                before approving.
              </p>
              {row(manager, "CEO")}
              {machine && (
                <HireSettings
                  models={machine.models}
                  value={managerSettings}
                  update={setManagerSettings}
                />
              )}
              {staff.map((p, i) => (
                <div key={i}>
                  <div className="memberRow">
                    <input
                      aria-label={"Employee " + (i + 1)}
                      value={p.name}
                      required
                      minLength={2}
                      maxLength={42}
                      onChange={(e) =>
                        edit(
                          staff.map((s, j) =>
                            i === j ? { ...s, name: e.target.value } : s,
                          ),
                        )
                      }
                    />
                    <Specialty
                      label={"Specialty " + (i + 1)}
                      value={p.specialty}
                      change={(specialty) =>
                        edit(
                          staff.map((s, j) =>
                            i === j ? { ...s, specialty } : s,
                          ),
                        )
                      }
                    />
                    {staff.length > 1 && (
                      <button
                        type="button"
                        aria-label={"Remove " + p.name}
                        onClick={() => edit(staff.filter((_, j) => j !== i))}
                      >
                        ×
                      </button>
                    )}
                  </div>
                  <small>
                    {skills({
                      role: "Researcher",
                      specialty: p.specialty,
                    }).join(" · ")}
                  </small>
                  {machine && (
                    <HireSettings
                      models={machine.models}
                      value={p.settings}
                      update={(settings) =>
                        edit(
                          staff.map((s, j) =>
                            i === j ? { ...s, settings } : s,
                          ),
                        )
                      }
                    />
                  )}
                </div>
              ))}

              {staff.length < maxTeam - 1 && (
                <button
                  type="button"
                  onClick={() =>
                    edit([...staff, { name: "", specialty: "Research" }])
                  }
                >
                  + Add specialist
                </button>
              )}
              <small>
                {staff.length + 1} of {maxTeam} team members. Choose a specialty
                or type your own for general research skills. Internal work
                only.
              </small>
            </>
          )}
          {step === 10 && (
            <>
              {row("Internal drafts", "On assignment", <FileText />)}
              {row("Email or publish", "Blocked", <LockKeyhole />)}
              {row("Spending", "Blocked", <LockKeyhole />)}
              <label className="setupRow">
                AI attempts per 24h
                <select
                  value={disableLimits && limit>0 ? "off" : limit}
                  onChange={(e) => {
                    setDisableLimits(e.target.value==="off");
                    cap(e.target.value==="off" ? Math.min(machine?.limit ?? 3,3) : Number(e.target.value));
                  }}
                >
                  {!!machine?.limit && <option value="off">Limits off</option>}
                  {[0, 1, 2, 3]
                    .filter((n) => n <= (machine?.limit ?? 3))
                    .map((n) => (
                      <option key={n}>{n}</option>
                    ))}
                </select>
              </label>
              <label className="setupCheck">
                <input
                  type="checkbox"
                  checked={hiring}
                  onChange={(e) => allow(e.target.checked)}
                />
                Allow specialist hiring during workflow installation
              </label>
              <small>
                {staff.length + 1} members · {Math.max(4, staff.length + 1)}{" "}
                approved seats. No work will start automatically.
              </small>
            </>
          )}
        </div>
        {step !== 4 && err && <p role="alert">{err}</p>}
        {!machine && err && (
          <button
            type="button"
            className="outline"
            onClick={() => {
              warn("");
              retryDevice((n) => n + 1);
            }}
          >
            Retry device check
          </button>
        )}
        {step === 6 && (
          <button
            className="outline"
            type="button"
            disabled={busy}
            onClick={() => {
              if (props.rehearsal) location.reload();
              else {
                clearLaunchRecovery();
                props.keepMounted?.(false);
                props.blank();
              }
            }}
          >
            {rehearsal ? "Finish without a team" : "Start with an empty office"}
          </button>
        )}
      </form>
    </Frame>
  );
}
