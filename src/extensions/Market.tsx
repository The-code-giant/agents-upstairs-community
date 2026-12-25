import {workspacePath} from "../app/routes";
import type {CompanyToolsView} from "../../server/extensions/companyTools";
import {ExtensionHistory} from "./ExtensionHistory";
import {InstalledReadiness} from "./InstalledReadiness";
import type {InstalledChecks} from "../../server/extensions/installedChecks";
import { ExtensionTest } from "./ExtensionTest";
import {ExtensionShelf, capability} from "./ExtensionShelf";
import { AnalyticsReview } from "./AnalyticsReview";
import {ReportPack} from "../reports/ReportPack";
import { Journals } from "./Journals";
import { ManagerPermission } from "./ManagerPermission";
import type { Permission } from "../../server/extensions/managerSkills";
import { GroupAssignment } from "../projects/GroupAssignment";
import type { GroupAccess } from "../../server/projects/groupAccess";
import { Workshop } from "./Workshop";
import { SkillRequirements } from "./SkillRequirements";
import type { SkillDetails } from "../../server/extensions/skillFile";
import type { DirectoryEntry } from "../../server/extensions/directory";
import {
  RepositoryPicker,
  Provenance,
  type CheckUpdate,
} from "./RepositoryPicker";
import { WhoHasAccess } from "../team/HireAccess";
import "../projects/assignments.css";
import { api } from "../api";
import { useEffect, useState, useRef } from "react";
import type { Registry, Manifest } from "../../server/extensions/extensions";
import type { Bundle } from "../../server/extensions/publish";
import type { Office } from "../contracts";
import type { Runner } from "../../server/runtime/runner";
import { Boxes } from "lucide-react";
type Library = ReturnType<Registry["list"]> & {
  companyTools?: CompanyToolsView;
  removalHistory: ReturnType<Registry["recent"]>;
  checks: ReturnType<InstalledChecks["list"]>;
  gateways: ReturnType<import("../../server/reports/analyticsDesk").AnalyticsDesk["describe"]>;
  reportPack?: ReturnType<import("../../server/reports/reportPacks").ReportPacks["view"]>;
  journals?: ReturnType<import("../../server/extensions/receiptHooks").ReceiptHooks["list"]>;
  toolReads: ReturnType<import("../../server/extensions/toolReads").ToolReads["recent"]>;
  managerPermissions: Permission[];
  groups: ReturnType<GroupAccess["choices"]>;
  repositorySample: boolean;
  team: ReturnType<Runner["list"]>["team"];
  access: ReturnType<Registry["access"]>;
};
type Draft = {
  markdown?: string;
  spec: Manifest;
  bundle?: Bundle;
  details?: SkillDetails;
};
const permissions = {
  "sample.read": "Read checklist text",
  "analytics.summary": "Read four Analytics totals",
  "crm.summary": "Read CRM pipeline counts",
};
export function Market({ office, tick }: { office: Office; tick: number }) {
  const [lib, set] = useState<Library>();
  const [chosen, assign] = useState(
    () => sessionStorage.getItem("extension-person-" + office) ?? "",
  );
  const [source, suggest] = useState<
    DirectoryEntry | "file" | "repository" | undefined
  >(() => {
    try {
      return (
        JSON.parse(
          sessionStorage.getItem("extension-source-" + office) ?? "null",
        ) ?? undefined
      );
    } catch {
      return undefined;
    }
  });
  useEffect(() => {
    sessionStorage.removeItem("extension-source-" + office);
  }, [office]);
  const suggestion = typeof source === "object" ? source : undefined;
  const container = useRef<HTMLDivElement>(null);
  const jump = useRef(source);
  const updateRef = useRef<CheckUpdate>(null);
  const checkingCatalog = useRef(false);
  const [err, warn] = useState("");
  const [collection, browse] = useState<Bundle[]>([]);
  const [catalogFile, saveFile] = useState<ReturnType<typeof import("../../server/extensions/publish").signCatalog>>();
  const [catalogRecovery, setCatalogRecovery] = useState<CatalogRecovery>();
  const [draft, preview] = useState<Draft>();
  const [keep, retain] = useState<Record<string, boolean>>({});
  const [trusted, trust] = useState("");
  const [property, bind] = useState("");

  const [busy, pending] = useState(false);
  const [message, notify] = useState("");
  async function request(input?: object) {
    const res = await api(
      "/api/" + office + "/extensions",
      input
        ? {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(input),
          }
        : {},
    );
    if (!res.ok) throw Error(await res.text());
    return res.json();
  }
  function clear() {
    preview(undefined);
    trust("");
    bind("");
  }
  async function run(fn: () => Promise<void>, onFailure: (message:string)=>void = warn) {
    pending(true);
    warn("");
    notify("");
    try {
      await fn();
    } catch (e) {
      onFailure(e instanceof Error ? e.message : "Unable to load extensions");
    } finally {
      pending(false);
    }
  }
  function refresh() {
    return run(async () => {
      set(await request());
      clear();
    });
  }
  useEffect(() => {
    void refresh();
  }, [tick]);
  function action(
    input: { id?: string; kind?: string; [key: string]: unknown },
    label: string,
    onFailure?: (message:string)=>void,
  ) {
    if (
      input.kind &&
      ["upgrade", "rollback", "suspend", "remove"].includes(input.kind)
    ) {
      const app = lib?.installed.find((x) => x.spec.id === input.id);
      if(app && input.kind==="remove"){
        const saved=lib?.archived.find(x=>x.id===input.id);
        const people=[app.employee,...app.shares.map(x=>x.employee)].map(id=>lib?.team.employees.find(e=>e.id===id)?.name??"Former employee");
        const copy=input.retain?(saved?"Replace the earlier export with this version.":"Keep this version for export only."):(saved?"Your earlier saved copy stays available.":"No copy will be kept here.");
        if(!confirm("Remove "+app.spec.title+" for "+people.join(", ")+"?"+(app.previous?" This deletes the rollback version too.":"")+" "+copy+" Reinstall and grant access again to use it."))return;
        input={...input,archive:saved?.receipt??null};
      }else if (app?.shares.length) {
        const names = app.shares.map(
          (x) =>
            lib?.team.employees.find((e) => e.id === x.employee)?.name ??
            "Former employee",
        );
        if (
          !confirm(
            "This will clear " +
              names.length +
              " additional checklist assignment(s) for " +
              names.join(", ") +
              ". You will need to grant access again. Continue?",
          )
        )
          return;
      }
    }
    return run(async () => {
      set(await request(input));
      clear();
      notify(label);
    }, onFailure);
  }
  async function upload(file: File) {
    browse([]);
    saveFile(undefined);
    setCatalogRecovery(undefined);
    clear();
    if (file.size > 8192) throw Error("Select a file under 8 KB.");
    const text = await file.text();
    if (file.name.toLowerCase().endsWith(".md")) {
      preview({
        ...(await request({ kind: "previewMarkdown", skill: text })),
        markdown: text,
      });
      return;
    }
    const raw = JSON.parse(text);
    if (raw && typeof raw === "object" && ("format" in raw || "items" in raw)) {
      browse(await request({kind:"previewCatalog",catalog:raw}));
      saveFile(raw);
      return;
    }
    const bundle =
      raw && typeof raw === "object" && "spec" in raw ? raw : undefined;
    const spec: Manifest = await request({
      kind: "preview",
      ...(bundle ? { bundle } : { spec: raw }),
    });
    preview({ spec, bundle });
  }
  useEffect(() => {
    if (!lib || busy || !jump.current) return;
    const local = jump.current === "file";
    jump.current = undefined;
    const root = container.current;
    const picker = root?.querySelector<HTMLDetailsElement>(".repoPicker");
    if (!picker) return;
    if (!local) picker.open = true;
    const target = local
      ? root?.querySelector<HTMLInputElement>(".skillfile input")
      : picker.querySelector<HTMLInputElement>("input");
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "center" });
  }, [lib, busy]);
  if (!lib)
    return (
      <p>
        {err || "Reading extensions…"}
        {err && (
          <button className="btn" onClick={refresh}>
            Retry
          </button>
        )}
      </p>
    );
  const members = lib.team.employees.filter(
    (e) => e.active && e.role === "Researcher",
  );
  const employee = chosen ? members.find((e) => e.id === chosen) : members[0];
  const cards = [
    ...(draft ? [draft.spec] : []),
    ...lib.installed.map((i) => i.spec),
    ...lib.catalog.filter(
      (s) => !lib.installed.some((i) => i.spec.id === s.id),
    ),
  ];
  const picker = members.length ? (
            <select
              className="employee"
              aria-label="Grant access to"
              disabled={busy}
              value={employee?.id ?? ""}
              onChange={(e) => {
                sessionStorage.setItem(
                  "extension-person-" + office,
                  e.target.value,
                );
                trust("");
                bind("");
                suggest(undefined);
                assign(e.target.value);
              }}
            >
              {!employee && (
                <option value="" disabled>
                  Choose an active specialist
                </option>
              )}
              {members.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name}
                </option>
              ))}
            </select>
          ) : (
            <small>Hire a researcher in Team to grant access.</small>
          );
  const entries=cards.map(spec=>{
    const installed=lib.installed.find(i=>i.spec.id===spec.id)
    const draftItem=spec===draft?.spec
    const publisher=draftItem?draft?.bundle?.publisher:installed?.publisher
    const pin = draftItem ? undefined : installed?.source;
    const sourceType = publisher ? "Signed package" : pin ? "Repository" :
      draftItem || (installed && installed.descriptor.publisher !== "builtin") ? "Unsigned file" : "Built-in";
    const origin = publisher ? "Signed · " + publisher.slice(0,12) + "…" :
      pin ? pin.repository + " · " + pin.commit.slice(0,10) :
      sourceType === "Built-in" ? "Built into Agents Upstairs" : "Unsigned file";
    return {sourceType,spec,installed,draft:draftItem,origin,permission:permissions[spec.permission],owner:lib.team.employees.find(e=>e.id===installed?.employee)?.name,key:(draftItem?"draft-":"item-")+spec.id}
  })
  const readiness=(app:Library["installed"][number])=>{
    const people=lib.team.employees.filter(e=>e.id===app.employee || members.includes(e) || app.shares.some(g=>g.employee===e.id))
    return <InstalledReadiness key={app.hash} proofs={lib.checks.filter(p=>p.id===app.spec.id)} people={people} initial={app.employee} busy={busy}
      retest={(proof,onFailure)=>run(async()=>{
        const {id,employee,revision}=proof
        set(await request({kind:"retestInstalled",target:{id,employee,revision}}))
      },onFailure)}/>
  }
  const renderCard = (spec:Manifest) => {
        const current = lib.installed.find((i) => i.spec.id === spec.id);
        const candidate = spec === draft?.spec;
        const bundle = candidate ? draft?.bundle : undefined;
        const owner = lib.team.employees.find(
          (e) => e.id === current?.employee,
        );
        const recipient = current ? owner : employee;
        const analytics = spec.permission === "analytics.summary";
        const needKey = bundle && !current;
        const mismatch =
          candidate && current && current.publisher !== bundle?.publisher;
        const changed =
          current &&
          (spec.permission !== current.spec.permission ||
            (analytics && current.property !== property));
        const target = {
          id: spec.id,
          hash: current?.hash,
          shareDigest: current?.shareDigest,
        };
        const change = {
          ...target,
          kind: current ? "upgrade" : "install",
          employee: recipient?.id,
          ...(bundle ? {bundle, trusted} : {spec, markdown: candidate ? draft?.markdown : undefined}),
          property: analytics ? property : undefined,
        };
        const exportFile = JSON.stringify(
          current?.bundle ?? current?.spec,
          null,
          2,
        );
        return (
          <section
            className="panel"
            tabIndex={-1} id={(candidate?"draft-":"item-")+spec.id}
            key={(candidate ? "draft" : "item") + spec.id}
          >
            <div className="top">
              <h2>{spec.title}</h2>
              <small>
                {candidate ? "Preview · " : ""}
                {spec.id} · {spec.version}
              </small>
            </div>
            <article>
              <p className="extensionCapability">{capability(spec)}</p>
              {!candidate && (
                <WhoHasAccess
                  access={lib.access}
                  id={spec.id}
                  name={(id) =>
                    lib.team.employees.find((e) => e.id === id)?.name ??
                    "Former employee"
                  }
                />
              )}
              {current?.source && !candidate && (
                <details>
                  <summary>
                    Pinned repository · {current.source.commit.slice(0, 12)}
                  </summary>
                  <Provenance source={current.source} />
                  {current.enabled && owner && employee?.id === owner.id ? (
                    <>
                      <p>
                        {lib.repositorySample
                          ? "Uses the offline sample."
                          : "Sends the repository name and file requests to GitHub."}{" "}
                        Review changes before updating {owner.name}’s checklist.
                      </p>
                      <button
                        className="btn"
                        disabled={busy}
                        onClick={() =>
                          updateRef.current?.(current.source!, current.hash)
                        }
                      >
                        Check for updates
                      </button>
                    </>
                  ) : (
                    <p>
                      {!owner
                        ? "The original specialist is no longer available. Check the team before updating."
                        : current.enabled
                          ? "Select " +
                            owner.name +
                            " in Grant access to before checking for updates."
                          : "Resolve this inactive installation before updating."}
                    </p>
                  )}
                </details>
              )}
              {candidate && draft?.details && (
                <SkillRequirements info={draft.details} />
              )}
              {candidate && current && (
                <details open={current.spec.skill!==spec.skill}>
                  <summary>{current.spec.skill===spec.skill?"Instructions unchanged":"Compare changed instructions"}</summary>
                  <strong>Installed · {current.spec.version}</strong>
                  <p className="result">{current.spec.skill}</p>
                  <strong>Proposed · {spec.version}</strong>
                </details>
              )}
              {current || candidate ? <p className="result">{spec.skill}</p> : <details className="reviewInstructions"><summary>Built-in instructions</summary><p>{spec.skill}</p></details>}
              {!candidate &&
                spec.tool === "local_checklist" &&
                (!current ||
                  (current.enabled && !current.bundle && !current.source)) && (
                  <ManagerPermission
                    key={current?.hash ?? spec.id}
                    item={lib.access.choices.find((x) => x.id === spec.id)!}
                    people={members}
                    permissions={lib.managerPermissions.filter(
                      (p) => p.id === spec.id,
                    )}
                    busy={busy}
                    save={(input) =>
                      request({ kind: "managerPermission", input })
                    }
                    update={(library) => {
                      set(library);
                      clear();
                    }}
                    run={run}
                  />
                )}
              <p>
                {candidate && current && (
                  <>
                    From {current.spec.version} ·{" "}
                    {permissions[current.spec.permission]}{" "}
                    {current.property && " · Property " + current.property}{" "}
                    →{" "}
                  </>
                )}
                {permissions[spec.permission]}{" "}
                {!candidate &&
                  current?.property &&
                  " · Property " + current.property}
              </p>
              {candidate && (
                <>
                  {bundle ? (
                    <p>Signed package · {bundle.publisher.slice(0, 12)}…</p>
                  ) : (
                    <p>Unsigned file · Verify the source and instructions before granting access.</p>
                  )}
                  {mismatch && (
                    <p role="alert">
                      The publisher differs from the installed version. This
                      update is blocked.
                    </p>
                  )}
                  {needKey && (
                    <label className="skillfile">
                      Publisher fingerprint from a separate trusted source
                      <input
                        value={trusted}
                        disabled={busy}
                        maxLength={64}
                        autoComplete="off"
                        onChange={(e) => trust(e.target.value.trim())}
                      />
                      {trusted && trusted !== bundle.publisher && (
                        <small>Fingerprint does not match</small>
                      )}
                    </label>
                  )}
                  {analytics && (
                    <div className="actions">
                      <label>
                        Analytics property ID{" "}
                        <input
                          inputMode="numeric"
                          disabled={busy}
                          value={property}
                          onChange={(e) => {
                            bind(e.target.value);
                          }}
                        />
                      </label>
                    </div>
                  )}
                  {changed && (
                    <p>Access will pause until you approve the change.</p>
                  )}
                </>
              )}
              {current && !candidate && (
                <>
                  <small
                    style={
                      current.paused
                        ? {
                            display: "inline-block",
                            padding: "6px 10px",
                            borderRadius: 8,
                            background: "#ffe3cb",
                            color: "#782b06",
                            fontWeight: 650,
                          }
                        : undefined
                    }
                  >
                    {current.paused
                      ? "Paused · review access for " + owner?.name
                      : current.suspended
                        ? "Access paused"
                        : current.enabled
                          ? "Granted to " + owner?.name
                          : "Access revoked"}
                    {current.publisher ? " · Signed" : ""}
                  </small>
                  {current.spec.id === "pipeline-summary" && lib.reportPack?.employee === current.employee && (
                    <p>Used by {lib.reportPack.info.spec.title}. Removing or pausing access blocks CRM reads. The report and its fictional trial remain available.</p>
                  )}
                  {current.spec.tool === "local_checklist" && (
                    <div className="checklistAccess">
                      <h3>Additional employees</h3>
                      <p>
                        Only the checklist text is shared. Choose it when
                        starting new work. Changing the package or pausing
                        access clears additional assignments.
                      </p>
                      {current.shares.map((grant) => {
                        const name =
                          lib.team.employees.find(
                            (p) => p.id === grant.employee,
                          )?.name ?? "Former employee";
                        return (
                          <div key={grant.nonce}>
                            <span>
                              {name} · {grant.enabled ? "Assigned" : "Inactive"}
                              {grant.origin && <small> · {grant.origin}</small>}
                            </span>
                            <button
                              className="btn"
                              disabled={busy}
                              aria-label={"Revoke checklist for " + name}
                              onClick={() =>
                                action(
                                  {
                                    ...target,
                                    kind: "unshare",
                                    employee: grant.employee,
                                    nonce: grant.nonce,
                                    confirm: true,
                                  },
                                  "Checklist access revoked",
                                )
                              }
                            >
                              Revoke
                            </button>
                          </div>
                        );
                      })}
                      {current.enabled && (
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            const employee = String(
                              new FormData(e.currentTarget).get("additional"),
                            );
                            if (employee)
                              void action(
                                {
                                  ...target,
                                  kind: "share",
                                  employee,
                                  confirm: true,
                                },
                                "Checklist assigned",
                              );
                          }}
                        >
                          <select
                            required
                            name="additional"
                            aria-label={"Assign " + spec.title + " to"}
                            disabled={busy}
                            defaultValue=""
                          >
                            <option value="">Choose a specialist</option>
                            {members
                              .filter(
                                (p) =>
                                  p.id !== owner?.id &&
                                  !current.shares.some(
                                    (g) => g.employee === p.id,
                                  ),
                              )
                              .map((p) => (
                                <option key={p.id} value={p.id}>
                                  {p.name}
                                </option>
                              ))}
                          </select>
                          <button disabled={busy} className="btn">
                            Assign checklist
                          </button>
                        </form>
                      )}
                      {current.enabled && (
                        <GroupAssignment
                          key={current.hash}
                          grants={JSON.stringify(current.shares)}
                          options={lib.groups}
                          id={spec.id}
                          hash={current.hash}
                          version={current.spec.version}
                          busy={busy}
                          run={run}
                          request={request}
                          updated={(library) => {
                            set(library);
                            clear();
                          }}
                        />
                      )}
                    </div>
                  )}
                  {current.enabled && analytics && current.property && lib.gateways?.filter(g=>g.id===spec.id).map(g=>
                    <AnalyticsReview key={current.hash+(g.binding??"")} gateway={g} hash={current.hash} property={current.property!} employee={owner?.name??"Assigned employee"} request={request} busy={busy} disconnect={()=>action({...target,kind:"suspend"},"Access paused")} />
                  )}
                  {current.enabled && analytics && current.property && (
                    <details key={current.hash} className="propertyEdit">
                      <summary>Change Analytics property</summary>
                      <p>
                        Current property · {current.property}. Changing it
                        pauses access for {owner?.name} until you approve. This
                        replaces the previous rollback point. Live access is
                        untested.
                      </p>
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          const next = String(
                            new FormData(e.currentTarget).get("nextProperty"),
                          );
                          if (next === current.property) {
                            warn("Choose a different property.");
                            return;
                          }
                          if (
                            confirm(
                              "Change property " +
                                current.property +
                                " to " +
                                next +
                                " and pause access for " +
                                owner?.name +
                                "?",
                            )
                          )
                            void action(
                              {
                                ...target,
                                kind: "configure",
                                property: next,
                                confirm: true,
                              },
                              "Property changed. Review before granting access.",
                            );
                        }}
                      >
                        <label>
                          New property ID
                          <input
                            name="nextProperty"
                            inputMode="numeric"
                            required
                            pattern="[1-9][0-9]{0,19}"
                            disabled={busy}
                          />
                        </label>
                        <button className="btn" disabled={busy}>
                          Change and pause access
                        </button>
                      </form>
                    </details>
                  )}
                  {current.previous && (
                    <p>
                      {current.previous.version === current.spec.version
                        ? "Previous configuration"
                        : "Previous version"}{" "}
                      · {current.previous.version} ·{" "}
                      {permissions[current.previous.permission]}{" "}
                      {current.previousProperty &&
                        " · Property " + current.previousProperty}
                    </p>
                  )}
                  <p>
                    Removing access deletes the installed package
                    {current.previous ? " and its previous version" : ""}.{" "}
                    {current.publisher &&
                      "The publisher fingerprint stays pinned."}
                  </p>
                  <label className="flag">
                    <input
                      type="checkbox"
                      checked={!!keep[current.hash]}
                      disabled={busy}
                      onChange={(e) =>
                        retain({ ...keep, [current.hash]: e.target.checked })
                      }
                    />{" "}
                    Keep a copy for export after removal (replaces any earlier
                    copy)
                  </label>
                </>
              )}
              <div className="actions">
                {current && !candidate ? (
                  <>
                    {!current.paused && owner?.active && (
                      <button
                        className="btn"
                        disabled={busy}
                        onClick={() =>
                          action(
                            {
                              ...target,
                              kind: current.suspended ? "resume" : "suspend",
                            },
                            current.suspended
                              ? "Access resumed"
                              : "Access paused",
                          )
                        }
                      >
                        {current.suspended ? "Resume access" : "Pause access"}
                      </button>
                    )}
                    {current.paused && (
                      <button
                        className="primary"
                        disabled={busy || !owner?.active}
                        onClick={() =>
                          action(
                            { ...target, kind: "approve" },
                            "Access approved",
                          )
                        }
                      >
                        Approve access
                      </button>
                    )}
                    {current.previous && (
                      <button
                        className="btn"
                        disabled={busy || !owner?.active}
                        onClick={() =>
                          action(
                            { ...target, kind: "rollback" },
                            "Previous version restored. Check access below.",
                          )
                        }
                      >
                        Roll back to{" "}
                        {current.previous.version === current.spec.version
                          ? "property " + current.previousProperty
                          : current.previous.version}
                      </button>
                    )}
                    <a
                      className="btn"
                      download={spec.id + ".json"}
                      href={
                        "data:application/json;charset=utf-8," +
                        encodeURIComponent(exportFile)
                      }
                    >
                      Export package
                    </a>
                    <button
                      className="btn"
                      disabled={busy}
                      onClick={() =>
                        action(
                          {
                            ...target,
                            kind: "remove",
                            retain: !!keep[current.hash],
                          },
                          "Grant removed",
                        )
                      }
                    >
                      Remove grant
                    </button>
                  </>
                ) : (
                  <>
                    <ExtensionTest
                      key={JSON.stringify(change)}
                      change={change}
                      name={recipient?.name ?? "researcher"}
                      busy={busy}
                      disabled={!!(!recipient?.active || current?.suspended || current?.paused || mismatch ||
                        (needKey && trusted !== bundle.publisher) ||
                        (analytics && !/^[1-9][0-9]{0,19}$/.test(property)))}
                      test={()=>request({kind:"extensionTrial",change})}
                      approve={(ticket,onFailure)=>action({...change,ticket},changed?"Update paused for approval":"Extension installed",onFailure)}
                    />
                    {candidate && (
                      <button className="btn" disabled={busy} onClick={clear}>
                        Cancel preview
                      </button>
                    )}
                  </>
                )}
              </div>
            </article>
          </section>
        );
  };
  return (
    <div ref={container} aria-busy={busy} style={{ overflowWrap: "anywhere" }}>
      {lib.companyTools && <a className="btn" href={workspacePath(office,18)}>
        Open Tools to connect accounts and manage access →
      </a>}
      <ExtensionShelf office={office} readiness={readiness} renderCard={renderCard} entries={entries} busy={busy} picker={picker} refresh={refresh} canImport={!!employee}/>
      <section className="panel">
        <div className="top">
          <h2>
            <Boxes />
            Imports and activity
          </h2>

        </div>
        <article>
          <p>
            Choose who can use a new extension. Updates keep the current
            researcher. CRM counts require a separate business connection.
          </p>
          {lib.reportPack !== undefined && <ReportPack key={office} office={office} data={lib.reportPack} chosen={employee?.id} people={members} busy={busy} request={request} update={set} run={run}/>}
          {lib.journals && <Journals key={office} office={office} data={lib.journals} busy={busy} request={request} update={set} run={run} />}
          <details className="readHistory" id="extensionReads">
            <summary>Connected tool activity · {lib.toolReads.length}</summary>
            <p>
              Last 20 read attempts with a matching grant in this office. Read
              results and credentials are excluded.
            </p>
            <button
              className="btn"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  const latest: Library = await request();
                  set((prev) =>
                    prev ? { ...prev, toolReads: latest.toolReads } : prev,
                  );
                })
              }
            >
              Refresh activity
            </button>
            {!lib.toolReads.length && (
              <small>No connected tool reads recorded.</small>
            )}
            {lib.toolReads.map((r) => (
              <div key={r.operation}>
                <strong>
                  {lib.team.employees.find((e) => e.id === r.employee)?.name ??
                    "Former employee"}{" "}
                  ·{" "}
                  {
                    {
                      local_checklist: "Checklist",
                      pipeline_leads: "CRM summary",
                      analytics_report: "Analytics summary",
                      analytics_inspect: "Analytics tool inspection",
                    }[r.action]
                  }
                </strong>
                <span>{r.state}</span>
                <small>
                  {r.resource} · {new Date(r.started).toLocaleString()} · Run{" "}
                  {r.run.slice(0, 8)} · Action {r.operation.slice(0, 8)}
                </small>
              </div>
            ))}
          </details>
          {lib.access.requests
            .filter((r) => !lib.access.choices.some((c) => c.id === r.id))
            .map((r) => (
              <div className="whoHasAccess" key={r.employee + "-" + r.id}>
                <strong>{r.title} · No longer installed</strong>
                <span>
                  Requested for{" "}
                  {members.find((e) => e.id === r.employee)?.name ??
                    "Former employee"}
                </span>
                <small>
                  Preview a trusted replacement or dismiss this request from the
                  employee’s Team profile.
                </small>
              </div>
            ))}
          {employee && (
            <Workshop
              key={"workshop-" + employee.id}
              employee={employee}
              request={request}
              busy={busy}
              run={run}
              refresh={async () => {
                set(await request());
                clear();
              }}
            />
          )}
          {employee && (
            <RepositoryPicker
              updateRef={updateRef}
              employeeName={(id) =>
                lib.team.employees.find((e) => e.id === id)?.name ??
                "Former employee"
              }
              key={employee.id}
              suggestion={suggestion}
              sample={lib.repositorySample}
              employee={employee}
              busy={busy}
              request={request}
              run={run}
              installed={async () => {
                set(await request());
                clear();
                notify("Repository checklist saved for " + employee.name);
              }}
            />
          )}
          <label className="skillfile">
            Preview a checklist, signed package, private catalog or SKILL.md
            {employee && " for " + employee.name}
            <input
              type="file"
              accept=".md,.json"
              disabled={busy}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) void run(() => upload(file));
              }}
            />
          </label>
          {collection.length > 0 && (() => {
            const employeeName = (id: string) =>
              lib.team.employees.find((e) => e.id === id)?.name ??
              "Former employee";
            const recoveryKey = catalogFile
              ? office + ":" + catalogFile.signature
              : "";
            const installKey =
              employee && recoveryKey ? recoveryKey + ":" + employee.id : "";
            const recovery =
              recoveryKey && catalogRecovery?.key === recoveryKey
                ? catalogRecovery
                : undefined;
            const checkCatalog = () => {
              if (!recoveryKey || checkingCatalog.current || busy) return;
              checkingCatalog.current = true;
              void run(
                async () => {
                  try {
                    const next: Library = await request();
                    set(next);
                    setCatalogRecovery({ key: recoveryKey, phase: "checked" });
                  } finally {
                    checkingCatalog.current = false;
                  }
                },
                (msg) => {
                  setCatalogRecovery((prev) => ({
                    key: recoveryKey,
                    phase: "unknown",
                    detail: prev?.key === recoveryKey ? prev.detail : undefined,
                    checkError: msg || "office unavailable",
                  }));
                },
              );
            };
            const states = employee
              ? collection.map((b) =>
                  catalogItemState(b, lib.installed, employee, employeeName),
                )
              : undefined;
            return (
            <section className="privateCatalog" aria-label="Private catalog">
              <h3>Private catalog · {collection.length}</h3>
              <p>Signatures match. Confirm the publisher and latest version independently. Previewing grants no access.</p>
              <details>
                <summary>Publisher fingerprint</summary>
                <code>{collection[0].publisher}</code>
              </details>
              {collection.map((bundle, index) => {
                const spec = bundle.spec;
                const current = lib.installed.find(x => x.spec.id === spec.id);
                const itemState = states?.[index];
                return <div key={spec.id}>
                  <div>
                    <strong>{spec.title} · {spec.version}</strong>
                    <small>
                      {spec.id}
                      {recovery?.phase === "unknown"
                        ? ""
                        : itemState && (current || recovery?.phase === "checked")
                          ? " · " + itemState.label
                          : current
                            ? " · Installed " + current.spec.version
                            : ""}
                    </small>
                    <p>{capability(spec)}</p>
                    {spec.tool === "local_checklist" && <p className="catalogSkill">{spec.skill}</p>}
                  </div>
                  <button type="button" className="btn" disabled={busy} aria-label={"Review " + spec.id}
                    onClick={() => {
                      clear();
                      preview({spec, bundle});
                      requestAnimationFrame(() => document.getElementById("draft-"+spec.id)?.focus());
                    }}>Review</button>
                </div>
              })}
              {recovery && employee && states && (() => {
                const counts = {
                  off: states.filter((s) => s.kind === "off").length,
                  enabled: states.filter((s) => s.kind === "enabled").length,
                  changed: states.filter((s) => s.kind === "changed").length,
                  missing: states.filter((s) => s.kind === "missing").length,
                };
                const parts = [
                  counts.off && counts.off + " access off",
                  counts.enabled && counts.enabled + " enabled",
                  counts.changed && counts.changed + " changed",
                  counts.missing && counts.missing + " missing",
                ].filter(Boolean);
                const summary =
                  counts.missing === states.length
                    ? "None of these " +
                      states.length +
                      " checklists are currently installed. Run Test all offline again before starting a new install."
                    : counts.off === states.length
                      ? "All " +
                        states.length +
                        " matching packages are currently installed with access off. Open each checklist below and choose Resume access to enable it."
                      : counts.enabled === states.length
                        ? "All " +
                          states.length +
                          " matching packages are currently installed with access enabled."
                        : "Current state: " +
                          parts.join(", ") +
                          ". Review items separately before changing access.";
                return (
                  <div
                    className="catalogRecovery"
                    style={{
                      display: "grid",
                      gap: 8,
                      padding: 14,
                      marginBlock: 10,
                      borderRadius: 12,
                      border: "1px solid #e4d3bf",
                      background: "#fffaf2",
                      minWidth: 0,
                    }}
                  >
                    {recovery.phase === "unknown" && (
                      <p role="alert" style={{ margin: 0, color: "#932905" }}>
                        {recovery.checkError
                          ? "Could not check installed checklists (" +
                            recovery.checkError +
                            "). Current office state is still unconfirmed. Checking never installs checklists."
                          : "Could not confirm whether installation finished (" +
                            (recovery.detail || "connection interrupted") +
                            "). The test ticket was discarded. Check installed checklists before trying again."}
                      </p>
                    )}
                    {recovery.phase === "checked" && (
                      <p role="status" style={{ margin: 0 }}>
                        Checked current office library for {employee.name}. {summary}
                      </p>
                    )}
                    <button
                      type="button"
                      className="btn"
                      style={{ justifySelf: "start", whiteSpace: "normal" }}
                      disabled={busy}
                      onClick={checkCatalog}
                    >
                      Check installed checklists
                    </button>
                  </div>
                );
              })()}
              {collection.length > 1 && employee && catalogFile && (
                collection.every(b => b.spec.tool === "local_checklist" &&
                  !lib.installed.some(app => app.spec.id === b.spec.id))
                  ? <CatalogInstall key={installKey}
                      employee={employee} items={collection} busy={busy}
                      needsCheck={recovery?.phase === "unknown"}
                      run={run} request={request} catalog={catalogFile}
                      onTestStart={() => setCatalogRecovery(undefined)}
                      onInstallFailure={(msg) =>
                        setCatalogRecovery({
                          key: recoveryKey,
                          phase: "unknown",
                          detail: msg || "connection interrupted",
                        })
                      }
                      installed={next=>{
                        set(next);
                        clear();
                        browse([]);
                        saveFile(undefined);
                        setCatalogRecovery(undefined);
                        notify(collection.length+" checklists installed with access off for "+employee.name+". Open each checklist and choose Resume access to enable it.");
                      }}/>
                  : recovery?.phase === "unknown"
                    ? null
                    : <p>Review items separately when the file contains a connector or an existing installation.</p>
              )}
              <button type="button" className="btn" disabled={busy} onClick={() => {clear();browse([]);saveFile(undefined);setCatalogRecovery(undefined);}}>Close catalog</button>
            </section>
            );
          })()}
          {err && (
            <div role="alert" className="notice">
              {err}{" "}
              <button className="btn" disabled={busy} onClick={refresh}>
                Reload library
              </button>
            </div>
          )}
          <small role="status">{busy ? "Checking…" : message}</small>
        </article>
      </section>
      {entries.filter(e=>e.draft||e.installed).map(e=>renderCard(e.spec))}
      <section className="panel"><ExtensionHistory rows={lib.removalHistory??[]} /></section>
      {lib.archived.map((x) => (
        <section className="panel" key={x.receipt}>
          <div className="top">
            <h2>{x.id}</h2>
            <small>Saved copy · No access</small>
          </div>
          <article>
            <div className="actions">
              <a
                className="btn"
                download={x.id + ".json"}
                href={
                  "data:application/json;charset=utf-8," +
                  encodeURIComponent(x.body)
                }
              >
                Export saved copy
              </a>
              <button
                disabled={busy}
                className="btn"
                onClick={() =>
                  confirm("Permanently delete the saved copy of "+x.id+"? This cannot be undone. Installed access and downloaded files are unchanged.") && action(
                    { kind: "purge", id: x.id, receipt: x.receipt },
                    "Saved copy deleted",
                  )
                }
              >
                Delete saved copy
              </button>
            </div>
          </article>
        </section>
      ))}
    </div>
  );
}

type CatalogRecovery = {
  key: string;
  phase: "unknown" | "checked";
  detail?: string;
  checkError?: string;
};
function catalogItemState(
  bundle: Bundle,
  installed: Library["installed"],
  employee: { id: string; name: string },
  employeeName: (id: string) => string,
) {
  const current = installed.find((app) => app.spec.id === bundle.spec.id);
  if (!current) {
    return {
      kind: "missing" as const,
      label: "Missing · not installed",
    };
  }
  const samePackage =
    current.bundle?.signature === bundle.signature &&
    current.publisher === bundle.publisher &&
    current.bundle?.publisher === bundle.publisher &&
    current.employee === employee.id;
  if (!samePackage) {
    const diffs: string[] = [];
    if (current.bundle?.signature !== bundle.signature) {
      diffs.push(
        "different package" +
          (current.spec.version !== bundle.spec.version
            ? " (" + current.spec.version + ")"
            : ""),
      );
    }
    if (current.publisher !== bundle.publisher) diffs.push("different publisher");
    if (current.employee !== employee.id)
      diffs.push("assigned to " + employeeName(current.employee));
    return {
      kind: "changed" as const,
      label: "Changed · " + (diffs.join(", ") || "different installation"),
    };
  }
  if (current.enabled) {
    return {
      kind: "enabled" as const,
      label: "Installed · access enabled for " + employee.name,
    };
  }
  return {
    kind: "off" as const,
    label: "Installed · access off for " + employee.name,
  };
}
type CatalogTrial = Awaited<ReturnType<import("../../server/extensions/extensionTrials").ExtensionTrials["testCatalog"]>>;
function CatalogInstall({employee,items,busy,needsCheck,request,run,catalog,installed,onTestStart,onInstallFailure}:{
  employee:{id:string;name:string};
  items:Bundle[];
  busy:boolean;
  needsCheck:boolean;
  request:(data:object)=>Promise<any>;
  run:(fn:()=>Promise<void>,fail:(msg:string)=>void)=>Promise<void>;
  catalog:unknown;
  installed:(next:Library)=>void;
  onTestStart:()=>void;
  onInstallFailure:(msg:string)=>void;
}) {
  const [trusted, trust] = useState("");
  const [trial, receipt] = useState<CatalogTrial>();
  const [error, fail] = useState("");
  const submitting = useRef(false);
  const input = {catalog,employee:employee.id,trusted};
  const verified = trusted === items[0].publisher;
  useEffect(()=>{
    if (!trial) return;
    const timer = setTimeout(()=>{
      receipt(undefined);
      fail("The test expired. Run the offline checks again.");
    }, Math.max(0,trial.expires-Date.now()));
    return ()=>clearTimeout(timer);
  },[trial]);
  function submit(install:boolean) {
    if (submitting.current || busy || needsCheck || !verified) return;
    if (install && !trial) return;
    submitting.current = true;
    fail("");
    const current = trial;
    receipt(undefined);
    if (!install) onTestStart();
    void run(async()=>{
      try {
        if (install && current) installed(await request({kind:"installCatalog",input,ticket:current.ticket}));
        else receipt(await request({kind:"catalogTrial",input}));
      } finally {
        submitting.current = false;
      }
    }, install ? onInstallFailure : fail);
  }
  return <fieldset className="catalogInstall" disabled={busy}>
    <legend>Install together for {employee.name}</legend>
    <p>Test all {items.length} checklists locally. No AI runs or company records. Each checklist starts disabled. You choose which ones to enable later.</p>
    <label>Catalog publisher fingerprint
      <textarea rows={3} value={trusted} spellCheck={false} autoComplete="off" placeholder="Paste the fingerprint from the publisher"
        onChange={e=>{trust(e.target.value.trim()); receipt(undefined); fail("");}}/>
    </label>
    {trusted && !verified && <small role="alert">This fingerprint doesn't match the signed catalog.</small>}
    {trial && <section aria-label="Offline results" role="status">
      <strong>All {trial.results.length} checklists passed</strong>
      {trial.results.map(row=><small key={row.id}>{row.id} · {row.result}</small>)}
    </section>}
    {error && <p role="alert">{error}</p>}
    <button type="button" className="btn" disabled={!verified || needsCheck} onClick={()=>submit(false)}>
      {trial ? "Test all again" : "Test all offline"}
    </button>
    {trial && <button type="button" className="primary" disabled={!verified || needsCheck} onClick={()=>submit(true)}>
      Install all {items.length} with access off
    </button>}
  </fieldset>;
}
