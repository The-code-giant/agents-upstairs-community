import { customerPilot } from "./operations/customerPilot.ts";
import {installedAuth} from "./extensions/managedAuth.ts";
import {dirname} from "node:path";
import {ServiceOAuth,localOAuthConfig} from "./extensions/serviceOAuth.ts";
import { ServiceConnections } from "./extensions/serviceConnections.ts";
import { historyTargets } from "./extensions/historyTargets.ts";
import { GoogleTools, desktopClient } from "./extensions/googleTools.ts";
import { diagnostics } from "./runtime/runDiagnostics.ts";
import { RestoreOffice } from "./workspace/restoreOffice.ts";
import {managerResearch} from "./research/managerResearch.ts";
import {inquiryPractice} from "./templates/inquiryPractice.ts";
import { ownerBrief } from "./operations/ownerBrief.ts";
import {initTemplates,templateInfo,manageTemplate} from "./templates/templateLifecycle.ts";
import { RequestControl } from "./workspace/requestControl.ts";
import { usageOverview } from "./runtime/usageOverview.ts";
import { InstalledChecks } from "./extensions/installedChecks.ts";
import { importPersonaFromGitHub } from "./extensions/personaImport.ts";
import { ExtensionTrials } from "./extensions/extensionTrials.ts";
import { CodeGraph } from "./knowledge/codeGraph.ts";
import {offlineComparison} from "./knowledge/lessons.ts";
import { lessonExample } from "./knowledge/lessonExample.ts";
import { auditExample } from "./research/auditExample.ts";
import { DeadlineConflict } from "./projects/taskDeadlines.ts";
import { randomBytes } from "node:crypto";
import { buildArtifactAppPreview } from "./projects/artifactPreview.ts";
import { listInternalApps } from "./projects/internalApps.ts";
import { projectAttempts } from "./projects/projectAttempts.ts";
import {StructureReviews} from "./team/structureReviews.ts";
import { formerChat } from "./conversation/formerChat.ts";
import {Readiness,TrialProblem} from "./runtime/readiness.ts"
import {LocalDesk} from "./conversation/localDesk.ts"
import {LocalError,type Transport} from "./runtime/lmStudio.ts"
import { Devices, DeviceError, practiceVerifier } from "./workspace/devices.ts";
import {waiting} from "./workspace/deviceSchema.ts";
import { ContainerError } from "./runtime/containerCheck.ts"
import { PatchDesk, PatchError, patchCommand } from "./research/patchDesk.ts";
import { AnalyticsDesk } from "./reports/analyticsDesk.ts";
import { ReceiptHooks } from "./extensions/receiptHooks.ts";
import { queueSummary } from "./runtime/dispatch.ts";
import { readPageRequest } from "./research/publicPage.ts";
import { privateReview } from "./knowledge/documentAccess.ts";
import { ManagerSkills } from "./extensions/managerSkills.ts";
import { GroupAccess, GroupChanged } from "./projects/groupAccess.ts";
import { SkillWorkshop, DraftChanged } from "./extensions/skillWorkshop.ts";
import { previewSkill } from "./extensions/manifest.ts";
import { DirectoryError, SkillDirectory, configuredToken } from "./extensions/directory.ts";
import { RepositorySkills } from "./extensions/repository.ts";
import { assigned } from "./extensions/employeeSkills.ts";
import { projectEvidence } from "./knowledge/projectMemory.ts";
import { reviewNotes } from "./knowledge/recallReview.ts";
import { chatImpact, workEvidence } from "./knowledge/chatMemory.ts";
import { parsePath } from "../src/app/routes.ts";
import { StaffingError } from "./team/temporary.ts";
import { installReviewed } from "./workspace/installDraft.ts";
import { prototype } from "../plugins/pilots/prototype.ts";
import { practice } from "../plugins/sales/agency.ts";
import { Obsidian } from "./knowledge/obsidian.ts";
import {findTargets} from "./research/finder.ts";
import { ReportPacks } from "./reports/reportPacks.ts";
import { inspectReport } from "../sdk/reports/report.ts";
import { OfficeService } from "./operations/officeService.ts";
import { Conversations } from "./conversation/conversations.ts";
import { edition } from "./edition.ts";
import { ListError, SalesLists } from "../plugins/sales/salesLists.ts";
import { MailDesk } from "../plugins/outreach/mailDesk.ts";
import { SalesPlaybook } from "../plugins/sales/salesPlaybook.ts";
import { ProspectExport } from "../plugins/prospects/prospectExport.ts";
import { ContactDirectory } from "../plugins/prospects/contactEvidence.ts";
import { WebsiteEvidence } from "../plugins/prospects/websiteEvidence.ts";
import {rehearseHandoff} from "./templates/handoffPractice.ts";
import { Discovery, DiscoveryError } from "../plugins/prospects/discovery.ts";
import { Positioning } from "../plugins/prospects/positioning.ts";
import { SalesKeys } from "../plugins/sales/salesKeys.ts";
import { SalesError } from "../plugins/sales/salesToday.ts";
import { prospects } from "../plugins/prospects/prospects.ts";
import { catalog } from "./runtime/runSettings.ts";
import { Setup, SetupProblem } from "./workspace/setup.ts";
import {
  ManagerLaunch,
  ManagerLaunchConflict,
} from "./workspace/managerLaunch.ts";
import { accept } from "./operations/events.ts";
import { createCompany } from "./team/companies.ts";
import { ToolReads } from "./extensions/toolReads.ts";
import { HoursError } from "./operations/workflowHours.ts";
import { reviewPage, decide as decideWorkflow } from "./operations/workflowReviews.ts";
import { staffingPage,decideStaffing } from "./team/staffingRecovery.ts";
import { Host } from "./operations/workflows.ts";
import { audit } from "./research/audit.ts";
import { progress } from "./projects/progress.ts";
import { setup, monitor } from "../plugins/crm/duty.ts";
import { objectivePreview } from "./operations/objectiveRoutes.ts"
import { buildPlan } from "./operations/objectives.ts";
import { offices, type Office } from "../src/contracts.ts";
import { z } from "zod";
import { Backups } from "./workspace/backup.ts";
import { Vault } from "./workspace/vault.ts";
import { Hub } from "../plugins/pilots/hub.ts";
import { inspect, inspectCatalog } from "./extensions/publish.ts";
import { report } from "../plugins/analytics/analytics.ts";
import { Registry, manifest, readSkill } from "./extensions/extensions.ts";
import { Runner } from "./runtime/runner.ts";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { Lab, isOffice, markdown } from "./lab.ts";
export function serve(
  lab: Lab,
  token?: string,
  assets = "dist",
  paused = () => false,
  confirmRun?: (info: string) => Promise<boolean>,
  pair?: (code: string) => boolean,
  execute?: import("./runtime/cli.ts").Invoke,
  directory = new SkillDirectory(() => configuredToken(lab.examples)),
  localChatOnly = false,
  localFixture?:Transport,
  server = createServer(),
  openConsent?: (url:string)=>Promise<void>,
  registration?: ReturnType<typeof import("./workspace/startup.ts").browserRegistration>,
) {
  const runner = new Runner(lab, execute);
  const requests = new RequestControl(runner.holds);
  const fixture=lab.examples?localFixture:undefined
  const localOff=!token||localChatOnly||(!fixture&&(lab.examples||!!execute))
  const localDesk=new LocalDesk(runner,localOff,fixture)
  const salesLists = new SalesLists(lab.db);
  const downloads = new ProspectExport(runner);
  const devices=new Devices(lab.db,runner.holds);
  const patches = new PatchDesk(runner,lab.examples || localChatOnly);
  const evidence = new WebsiteEvidence(runner);
  const discovery = new Discovery(runner);
  const positioning = new Positioning(runner);
  const playbook = new SalesPlaybook(runner);
  const mailDesk = new MailDesk(runner, playbook);
  const salesKeys = new SalesKeys(runner);
  const artifactPreviews = new Map<
    string,
    { office: Office; html: string; expiresAt: number }
  >();
  let closed = false;
  const setupOwner = new Setup(runner);
  const canTest=!!token&&!localChatOnly&&!execute&&!lab.examples;
  const officeFile=String(lab.db.prepare("PRAGMA database_list").get()?.file??"");
  if (canTest && (!confirmRun || openConsent)) {
    const allowedManager = (office: Office, manager: string) =>
      !closed && !paused() && !runner.holds.state(office).held &&
      !runner.holds.employee(office, manager).held &&
      runner.team.get(office).employees.some(e => e.active && e.id === manager && e.role === "Manager");
    const epoch=(o:Office,m:string)=>JSON.stringify([interruptions,runner.holds.state(o).revision,runner.holds.employee(o,m).revision]);
    const managed=officeFile?installedAuth(dirname(officeFile),allowedManager,epoch):undefined;
    if(managed?.native)managed.activate=async(o,m,id)=>{
      if(["gmail","sender","history"].includes(id))await runner.companyTools.google!.restore(o,m,id)
      else await runner.companyTools.services!.restore(o,m,id)
    };
    if (!confirmRun || managed) {
    runner.companyTools.services = new ServiceConnections(allowedManager);
    runner.companyTools.oauth = new ServiceOAuth(runner.companyTools.services,allowedManager,managed?{}:localOAuthConfig(),fetch,Date.now,
      epoch,managed?undefined:localOAuthConfig);
    runner.companyTools.google = new GoogleTools(allowedManager,
      managed?undefined:desktopClient(), fetch, Date.now, (o, m) => historyTargets(runner.companyTools.view(o, false), m), managed?undefined:desktopClient, (o) => lab.templates()[o]?.name);
    runner.companyTools.services.managed=runner.companyTools.oauth.managed=runner.companyTools.google.managed=managed;
    }
  }
  const readiness=new Readiness(runner,canTest);
  let checking: Promise<unknown> | undefined;
  const hostWork = new Host(runner, () => closed || paused(), confirmRun);
  setup(lab.db);
  runner.recover();
  const structureReviews = new StructureReviews();
  const desk = new OfficeService(
    new Conversations(runner),
    () => closed || paused(),
    localChatOnly,
    token && !localOff ? localDesk : undefined,
  );
  const managerLaunch = new ManagerLaunch(
    runner,
    desk,
    () => !!setupOwner.status().owner,
  );
  const journals = new ReceiptHooks(lab.db, (o) => closed || paused() || runner.holds.state(o).held, runner.holds.recovery);
  if (token) journals.drain();
  const vault = new Vault(lab);
  const backups = new Backups(lab);
  const recovery = new RestoreOffice(runner);
  const codeGraph = new CodeGraph(vault, lab.examples, localChatOnly);
  const portable = new Obsidian(lab, vault);
  const hub = new Hub(runner);
  audit(lab.db);
  const registry = new Registry(lab.db, runner.team);
  const extensionTrials = new ExtensionTrials(registry, runner);
  const installedChecks = new InstalledChecks(lab.db, registry, runner);
  const toolReads = new ToolReads(lab.db, registry);
  const reports = new ReportPacks(lab.db, registry, toolReads, runner.holds, lab.examples);
  desk.c.reportSuggestion = (o) => {
    const pack = reports.view(o);
    const connection = registry.list(o).installed.some(x => x.enabled && x.spec.id === "pipeline-summary");
    return [
      pack ? "We have a " + (pack.enabled ? "configured" : "disabled") + " report called " + pack.info.spec.title + "." : "I suggest the weekly sales review. It flags leads that are due or missing a next date.",
      connection ? "Our CRM connector can provide counts. Check the specialist and business before approving a read." : "We can try fictional leads first. Real counts need a separate CRM connection.",
      "The Friday routine is off. I haven’t scheduled anything or sent email."
    ].join(" ");
  };
  const analyticsDesk = new AnalyticsDesk(registry, toolReads, runner.holds, lab.examples);
  const permissions = new ManagerSkills(lab.db, runner.team, registry);
  const groups = new GroupAccess(lab.db, runner.team, registry);
  const workshop = new SkillWorkshop(runner, !!execute);
  const repositories = new RepositorySkills(registry, lab.examples);
  lab.db.exec(
    "CREATE TABLE IF NOT EXISTS profiles(office TEXT PRIMARY KEY,name TEXT,objective TEXT)",
  );
  initTemplates(runner);
  const portfolio = () =>
    Object.entries(lab.templates()).map(([key, o]) => {
      const id = key as Office;
      const p = lab.db
        .prepare("SELECT name,objective FROM profiles WHERE office=?")
        .get(id);
      const count = (sql: string) =>
        Number(lab.db.prepare(sql).get(id)?.n ?? 0);
      return {
        id,
        template: o,
        installedDraft:templateInfo(runner,id),
        monitor: monitor(lab.db, id),
        name: p?.name ?? o.name,
        objective: p?.objective ?? o.job,
        people: runner.team.get(id).employees.filter((e) => e.active).length,
        pending: count(
          "SELECT count(*) n FROM tickets WHERE office=? AND json_extract(body,'$.state')='Review'",
        ),
        reviews: count(
          "SELECT count(*) n FROM work WHERE office=? AND json_extract(body,'$.state')='Awaiting review'",
        ),
        paused: count(
          "SELECT count(*) n FROM work WHERE office=? AND json_extract(body,'$.state') IN ('Waiting for quota','Budget paused','Interrupted · review required')",
        ),
      };
    });
  let pending = 0,
    interruptions = 0;
  server.on("request", (req, res) => {
    if (closed) {
      res.writeHead(503);
      res.end();
      return;
    }
    pending++;
    handle(req, res)
      .catch(() => {
        if (!res.headersSent) res.writeHead(500);
        res.end();
      })
      .finally(() => {
        if (req.method === "POST") analyticsDesk.reconcile(false, true);
        pending--;
      });
  });
  async function handle(
    req: import("node:http").IncomingMessage,
    res: import("node:http").ServerResponse,
  ) {
    const before = interruptions;
    const check = () => {
      if (closed || paused() || interruptions !== before)
        throw Error("Request interrupted");
    };
    function readTool<T>(office: string, epoch: number, operation: (signal: AbortSignal) => Promise<T>) {
      return requests.run(office, epoch, res,
        () => !closed && !paused() && before === interruptions, operation, "read");
    }
    async function* chunks() {
      for await (const part of req) {
        yield part;
      }
      check();
    }
    const address = server.address();
    const host =
      address && typeof address === "object" ? "127.0.0.1:" + address.port : "";
    const path = req.url ?? "";
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'",
    );
    function reply(
      status: number,
      body: string | Buffer,
      type = "text/plain; charset=utf-8",
    ) {
      res.writeHead(status, { "Content-Type": type });
      res.end(body);
    }
    if (pair && lab.examples && localChatOnly && req.method==="GET" &&
        host==="127.0.0.1:4318" && req.headers.host==="localhost:4318" &&
        !req.headers.authorization && !req.headers.origin &&
        (path==="/" || (!!parsePath(path.split("?")[0]) && /^\/workspace\/[a-z0-9]+\/[a-z-]+\/?(?:\?[^#\\]*)?$/.test(path)))) {
      res.writeHead(302,{Location:"http://"+host+path});
      return res.end();
    }
    if (
      pair &&
      req.method === "GET" &&
      host === "127.0.0.1:4317" &&
      req.headers.host === "localhost:4317" &&
      path === "/"
    ) {
      res.writeHead(302, { Location: "http://" + host + "/" });
      return res.end();
    }
    const oauthRoute = /^\/oauth\/(github|slack)\?/.exec(path);
    if(oauthRoute && runner.companyTools.oauth && req.method==="GET" && address && typeof address !== "string"){
      const provider=oauthRoute[1]==="github"?"github":"slack";
      const expected=provider==="github"?host:"localhost:"+address.port;
      if(req.headers.host!==expected || closed || paused() || req.headers.authorization || req.headers.origin && req.headers.origin!=="http://"+expected)
        return reply(403,"Invalid callback.");
      res.setHeader("Referrer-Policy","no-referrer");
      const auth=runner.companyTools.oauth.managed;
      const params=new URLSearchParams(path.slice(path.indexOf("?")+1));
      const ok=auth?.native&&auth.activate&&provider==="slack"?await auth.callback(params,auth.activate,"slack"):await runner.companyTools.oauth.callback(provider,params);
      return reply(ok?200:400,ok?"Connected. Return to Tools in Agents Upstairs.":"Sign-in was declined or expired. Return to Tools and try again.");
    }
    if (
      req.headers.host !== host ||
      (req.headers.origin && req.headers.origin !== "http://" + host)
    )
      return reply(403, "Local requests only");
    if (path.startsWith("/oauth/return?") && req.method==="GET" && !closed && !paused() && !req.headers.authorization) {
      res.setHeader("Referrer-Policy","no-referrer");
      const tools=runner.companyTools;
      const ok=await tools.services?.managed?.callback(new URLSearchParams(path.slice(path.indexOf("?")+1)),async(o,m,id)=>{
        if(tools.google?.view(o).some(x=>x.service===id))await tools.google.restore(o,m,id);
        else await tools.services!.restore(o,m,id);
      }).catch(()=>false);
      return reply(ok?200:400,ok?"Connected. Return to Agents Upstairs.":"Sign-in did not finish. Return to Tools and try again.");
    }
    if ((closed || paused()) && path.startsWith("/api/"))
      return reply(423, "Paused");
    if (
      token &&
      (path === "/api/events" || path === "/api/report-events") &&
      req.method === "POST" &&
      !paused() &&
      req.headers["content-type"] === "application/json"
    ) {
      try {
        let body = "";
        req.setEncoding("utf8");
        for await (const chunk of chunks()) {
          body += chunk;
          if (body.length > 3000) return reply(413, "Too large");
        }
        const event = JSON.parse(body);
        if(closed || paused())return reply(423,"Paused");
        if(path==="/api/report-events")return reply(202,desk.routines.signed(event));
        const state = accept(hostWork.manager, event);
        if (state === "Queued") void hostWork.resume(event.body.office);
        return reply(202, state);
      } catch {
        return reply(403, "Event denied");
      }
    }
    if (runner.companyTools.google && req.method === "GET" && path.startsWith("/?") && new URLSearchParams(path.slice(2)).has("state") && /[?&](code|error)=/.test(path)) {
      res.setHeader("Referrer-Policy", "no-referrer");
      const auth=runner.companyTools.google.managed;
      const params=new URLSearchParams(path.slice(path.indexOf("?")+1));
      const ok=auth?.native&&auth.activate?await auth.callback(params,auth.activate,"gmail"):await runner.companyTools.google.callback(params);
      return reply(ok ? 200 : 400, ok
        ? "Google connected. Close this tab and refresh status in Tools."
        : "Authorization failed or expired. Return to Tools and try again.");
    }
    if (pair && token && path === "/api/pair") {
      if (
        req.method !== "POST" ||
        req.headers.origin !== "http://" + host ||
        !pair(String(req.headers["x-pair"] ?? ""))
      )
        return reply(403, "Expired pairing");
      return reply(200, token);
    }
    const jsonPost =
      req.method === "POST" &&
      req.headers.origin === "http://" + host &&
      req.headers["content-type"] === "application/json";
    const payload = async () => {
      let data = "";
      req.setEncoding("utf8");
      for await (const part of chunks()) {
        data += part;
        if (data.length > 4096) throw Error();
      }
      return JSON.parse(data);
    };
    const agentSales = /^\/api\/([a-z0-9]+)\/sales-agent$/.exec(path);
    if (token && agentSales) {
      if (
        req.headers.origin !== undefined ||
        req.headers.cookie !== undefined ||
        req.headers.referer !== undefined ||
        Object.keys(req.headers).some(
          (h) =>
            h.startsWith("sec-fetch-") &&
            !(h === "sec-fetch-mode" && req.headers[h] === "cors"),
        ) ||
        req.method !== "POST" ||
        req.headers["content-type"] !== "application/json" ||
        !isOffice(agentSales[1])
      )
        return reply(403, "Local tools only");
      try {
        return reply(
          200,
          JSON.stringify(
            salesKeys.agent(
              agentSales[1],
              req.headers.authorization ?? "",
              await payload(),
            ),
          ),
          "application/json",
        );
      } catch {
        return reply(403, "Research access denied");
      }
    }
    if (token && jsonPost && (path==="/api/browser/challenge" || path==="/api/browser/renew")) {
      try {
        const {id,nonce,signature}=await payload();
        const origin="http://"+host;
        const result=path==="/api/browser/challenge" ? setupOwner.browsers.challenge(id,origin) :
          setupOwner.renew(origin,id,nonce,signature);
        return reply(200,JSON.stringify(result),"application/json");
      } catch { return reply(403,"Sign in again."); }
    }
    if (token && !lab.examples && !localChatOnly && path === "/api/browser/register" && jsonPost) {
      try {
        const { proof, spki, check } = await payload();
        const hasOwner = !!lab.db.prepare("SELECT 1 FROM local_owner WHERE id=1").get();
        if (check === true)
          return reply(
            200,
            JSON.stringify({
              available: Boolean(registration && !closed && !paused() && hasOwner && registration.available()),
              needsSetup: !hasOwner,
            }),
            "application/json",
          );
        if (!registration || closed || paused() || !hasOwner)
          return reply(403, "Local owner required");
        if (!registration.consume(proof)) return reply(403, "Invalid registration file");
        return reply(200, JSON.stringify(setupOwner.registerBrowser(spki, "http://" + host)), "application/json");
      } catch { return reply(403, "Could not register browser"); }
    }
    if (token && path === "/api/unlock" && jsonPost) {
      try {
        const {password,spki}=await payload();
        return reply(
          200,
          JSON.stringify(await setupOwner.login(password,spki,"http://"+host)),
          "application/json",
        );
      } catch {
        return reply(
          403,
          "Could not unlock. Check the password or retry in a minute.",
        );
      }
    }
    const artifactPreviewMatch =
      req.method === "GET"
        ? /^\/api\/([a-z0-9]+)\/artifact-preview\/([A-Za-z0-9_-]{32,64})$/.exec(
            path,
          )
        : null;
    if (artifactPreviewMatch) {
      const [, previewOffice, previewId] = artifactPreviewMatch;
      const entry = artifactPreviews.get(previewId);
      if (
        !entry ||
        entry.office !== previewOffice ||
        entry.expiresAt <= Date.now()
      ) {
        if (entry && entry.expiresAt <= Date.now())
          artifactPreviews.delete(previewId);
        return reply(404, "Preview expired or unavailable");
      }
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; form-action 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'",
      );
      return reply(200, entry.html, "text/html; charset=utf-8");
    }
    if (
      token &&
      !setupOwner.valid(req.headers.authorization) &&
      path.startsWith("/api/") &&
      req.headers.authorization !== "Bearer " + token
    ) {
      if (pair && lab.examples)
        res.setHeader("X-CompanyOS-Mode", "paired-sample");
      res.setHeader("X-Office-Locked","1");
      if (!lab.examples && !localChatOnly && !lab.db.prepare("SELECT 1 FROM local_owner WHERE id=1").get())
        res.setHeader("X-Office-Setup", "1");
      return reply(401, "Workspace locked");
    }

    if(token && path==="/api/sign-out" && jsonPost) {
      artifactPreviews.clear();
      setupOwner.logout(req.headers.authorization ?? "");
      return reply(200,"Signed out");
    }
    if(path==="/api/inquiry-practice"&&token&&jsonPost){
      try{return reply(200,JSON.stringify(inquiryPractice()),"application/json")}
      catch{return reply(503,"Practice unavailable")}
    }
    const staffing = /^\/api\/([a-z0-9]+)\/staffing(?:\?after=(\d+))?$/.exec(path);
    if(staffing){
      const o=staffing[1];
      if(!token||!isOffice(o)||!Object.hasOwn(lab.templates(),o))return reply(403,"Owner required");
      try{
        if(req.method==="GET")return reply(200,JSON.stringify(staffingPage(hostWork,o,Number(staffing[2]??0))),"application/json");
        if(!jsonPost||staffing[2])return reply(403,"Local owner required");
        const input=await payload();
        if(!setupOwner.valid(req.headers.authorization)&&req.headers.authorization!=="Bearer "+token)return reply(401,"Workspace locked");
        if(decideStaffing(hostWork,o,input))void hostWork.resume(o);
        return reply(200,"Saved");
      }catch{return reply(409,"Refresh and review current staffing before deciding.");}
    }
    const reviews = /^\/api\/([a-z0-9]+)\/workflow-reviews(?:\?after=(\d+))?$/.exec(path);
    if (reviews) {
      const o = reviews[1];
      if (!token || !isOffice(o) || !Object.hasOwn(lab.templates(),o)) return reply(403,"Owner required");
      try {
        if(req.method==="GET") return reply(200,JSON.stringify(reviewPage(runner,o,Number(reviews[2]??0))),"application/json");
        if(!jsonPost || reviews[2]) return reply(403,"Use the local owner dashboard.");
        const input = await payload();
        if(!setupOwner.valid(req.headers.authorization) && req.headers.authorization !== "Bearer "+token)return reply(401,"Workspace locked");
        decideWorkflow(runner,o,input);
        return reply(200,"Saved");
      } catch { return reply(409,"Check the current result before deciding again."); }
    }
    const briefing = /^\/api\/([a-z0-9]+)\/owner-brief$/.exec(path);
    if (briefing) {
      const office = briefing[1];
      if (!token || req.method !== "GET" || !isOffice(office) || !Object.hasOwn(lab.templates(), office))
        return reply(403, "Owner access required.");
      try {
        return reply(200, JSON.stringify(ownerBrief(desk, office)), "application/json");
      } catch {
        return reply(503, "Unable to check this company.");
      }
    }
    if(path==="/api/restore-office"){
      if(!token||!jsonPost||lab.examples||localChatOnly) return reply(403,"Restore requires an empty local installation.");
      try{
        let data="";
        req.setEncoding("utf8");
        for await(const part of chunks()){
          data+=part;
          if(data.length>90*1024*1024)throw Error("Size");
        }
        if(!setupOwner.valid(req.headers.authorization)&&req.headers.authorization!=="Bearer "+token)
          return reply(401,"Workspace locked");
        check();
        const result=recovery.act(JSON.parse(data),req.headers.authorization!);
        return reply(200,JSON.stringify(result),"application/json");
      }catch{return reply(409,"Check the original company ID, files and trusted fingerprint. Review again on an empty installation.");}
    }
    const backupRoute=/^\/api\/([a-z0-9]+)\/backups$/.exec(path);
    if (backupRoute) {
      const office=backupRoute[1];
      if(!token || !isOffice(office) || !Object.hasOwn(lab.templates(),office))return reply(403,"Owner access required.");
      if(req.method==="GET")return reply(200,JSON.stringify({...backups.status(office),recovered:recovery.status(office)}),"application/json");
      if(!jsonPost)return reply(403,"Use the local owner dashboard.");
      try{
        const epoch=runner.holds.state(office).revision;
        let data="";
        req.setEncoding("utf8");
        for await(const part of chunks()){
          data+=part;
          if(data.length>48*1024*1024+512)throw Error("Size");
        }
        if(!setupOwner.valid(req.headers.authorization) && req.headers.authorization !== "Bearer "+token)return reply(401,"Workspace locked");
        const input=JSON.parse(data);
        if(epoch!==runner.holds.state(office).revision || (input.op==="enable" && runner.holds.state(office).held))
          return reply(409,"Run controls changed or paused. Check the office before continuing.");
        const result=input.op==="readRecovered"?recovery.read(office,input):backups.act(office,input);
        if (Buffer.isBuffer(result)) {
          const label = backups.archiveLabel(office, result);
          if (label) res.setHeader("X-Backup-Key-Label", label);
          return reply(200, result, "application/octet-stream");
        }
        return reply(200, JSON.stringify(result), "application/json");
      }catch{return reply(409,"Could not complete backup operation. Check the company, archive, recovery key and verification status.");}
    }
    if (path === "/api/audit-example" || path === "/api/lesson-example") {
      if (!token || !lab.examples || !localChatOnly || !jsonPost)
        return reply(403, "Sample preview only");
      try {
        z.strictObject({kind:z.literal("practice")}).parse(await payload());
        check();
        const example = path === "/api/lesson-example" ? await lessonExample() : await auditExample();
        check();
        return reply(200, JSON.stringify(example), "application/json");
      } catch {
        return reply(409, "Could not open the sample.");
      }
    }
    const testRoute=/^\/api\/([a-z0-9]+)\/codex-trial$/.exec(path);
    if(testRoute){
      const o=testRoute[1];
      if(!canTest||!jsonPost)return reply(403,"Trial unavailable");
      if(!isOffice(o)||!Object.hasOwn(lab.templates(),o))return reply(404,"Office unavailable");
      try{
        const epoch = runner.holds.state(o).revision;
        const input = await payload();
        const result = await requests.run(o, epoch, res,
          () => !closed && !paused() && before === interruptions,
          (signal, valid) => readiness.act(o, input, valid, confirmRun, signal));
        return reply(200,JSON.stringify(result),"application/json");
      }catch(e){return reply(409,e instanceof TrialProblem?e.message:"Could not complete the test. Check agent settings and work receipts.")}
    }
    const localRoute=/^\/api\/([a-z0-9]+)\/(lm-studio|ollama)$/.exec(path)
    if(localRoute){
      const o=localRoute[1]
      if(!token||!jsonPost||localOff)return reply(403,"Local AI is disabled for this session.")
      if(!isOffice(o)||!Object.hasOwn(lab.templates(),o))return reply(404,"Office unavailable.")
      try{
        const epoch = runner.holds.state(o).revision;
        const input = await payload();
        const result = await requests.run(o, epoch, res,
          () => !closed && !paused() && before === interruptions,
          (signal, valid) => localDesk.run(o, input, signal, valid, confirmRun,
            localRoute[2] === "ollama" ? "ollama" : "lmstudio", desk));
        return reply(200,JSON.stringify(result),"application/json")
      }catch(e){return reply(409,e instanceof LocalError?e.message:"Local request unavailable. Check Work receipts before trying again.")}
    }
    if(token&&path==="/api/handoff-practice"){
      if(!jsonPost)return reply(405,"Owner POST required");
      try{
        const result=await rehearseHandoff(await payload());
        return reply(200,JSON.stringify(result),"application/json");
      }catch{return reply(400,"Choose a provider and a practice scenario.")}
    }
    const deviceRoute=/^\/api\/([a-z0-9]+)\/verifier$/.exec(path);
    if(deviceRoute){
      if(!token)return reply(403,"Owner required");
      const o=deviceRoute[1];
      if(!isOffice(o)||!Object.hasOwn(lab.templates(),o))return reply(404,"Unknown office");
      const sample=lab.examples||localChatOnly;
      try{
        if(req.method==="GET")return reply(200,JSON.stringify(sample?{sample:true}:devices.view(o)),"application/json");
        if(!jsonPost)return reply(403,"Owner confirmation required");
        const input=await payload();
        check();
        if(sample) {
          z.object({kind:z.literal("practice")}).strict().parse(input);
          return reply(200,JSON.stringify({sample:true,practice:practiceVerifier()}),"application/json");
        }
        return reply(200,JSON.stringify(devices.run(o,input)),"application/json");
      }catch(e){return reply(409,e instanceof DeviceError?e.message:"Check the verifier details and refresh.");}
    }
    if (token && path === "/api/holds") {
      const holds = runner.holds;
      if (jsonPost) {
        let stop: string | undefined;
        try {
          const input = z
            .object({
              scope: z.string(),
              held: z.boolean(),
              action: z.enum(["emergency", "review", "check", "release"]).optional(),
              receipt:z.string().uuid().optional(),
              selected:z.array(z.string().regex(/^[0-9a-f]{64}$/)).optional(),
              revision: z.number().int().nonnegative(),
            })
            .strict()
            .parse(await payload());
          if (
            input.scope !== "*" &&
            !Object.hasOwn(lab.templates(), input.scope)
          )
            return reply(404, "Unknown company");
          if ((!input.held || input.action === "review" || input.action === "check") && requests.status(input.scope).pendingRequests)
            return reply(409, "Wait for pending requests to settle before resuming.");
          if(input.action!=="release" && (input.selected || input.receipt))return reply(409,"Unexpected recovery selection.");
          holds.change(input.scope, input.held, input.revision, input.action,input.receipt,input.selected);
          if (input.held && (!input.action || input.action==="emergency")) stop = input.scope;
          if (!input.held && input.action!=="check") {
            journals.drain();
            void desk.resume(input.scope);
            void hostWork.resume(input.scope);
          }
        } catch {
          return reply(
            409,
            "Refresh controls. Wait for active jobs to settle and repeat the local check if the queue changed.",
          );
        }
        if (stop) {
          requests.stop(stop);
          desk.pages.clear(stop);
          desk.ongoingGoals.pauseForHold(stop);
          positioning.clear(stop);
          discovery.clear(stop);
          evidence.clear(stop);
          downloads.clear(stop);
          playbook.pause(stop);
          if (stop === "*") interruptions++;
          for (const [id, c] of runner.active) {
            try {
              if (
                stop === "*" ||
                runner.db.prepare("SELECT office FROM work WHERE id=?").get(id)
                  ?.office === stop
              )
                c.abort();
            } catch {
              console.warn(
                "Hold saved. Cancellation unconfirmed for one worker.",
              );
            }
          }
        }
      } else if (req.method !== "GET")
        return reply(403, "Same-origin JSON required");
      const profiles = lab.templates();
      const scopes = ["*", ...Object.keys(profiles)];
      const recoveryView = (scope:string) => {
        const current = holds.current(scope);
        const check = holds.recovery.view(scope,current.revision,current.held);
        if (!check) return;
        return { ...check, items: check.items.map(item => ({
          ...item, officeName: isOffice(item.office) ? profiles[item.office]?.name : undefined,
        })) };
      };
      const counts =
        req.headers["x-queue-summary"] === "1"
          ? queueSummary(lab.db)
          : undefined;
      return reply(
        200,
        JSON.stringify(
          scopes.map((s) => ({
            ...holds.current(s),
            incident: holds.incident(s),
            stopEvidence: counts && holds.current(s).held ? holds.evidence(s).map(({office,...entry})=>({
              ...entry,officeName:isOffice(office)?lab.templates()[office]?.name??"Former office":"Former office",
            })) : undefined,
            recovery: counts && (!holds.current(s).held || holds.incident(s)?.reviewed)
              ? recoveryView(s) : undefined,
            ...(holds.current(s).held&&waiting(lab.db,s)?{pendingDevices:waiting(lab.db,s),deviceOffices:Object.entries(lab.templates()).filter(([id])=> (s==="*"||id===s)&&waiting(lab.db,id)).map(([,profile])=>profile.name)}:{}),
            running: holds.running(s),
            ...requests.status(s),
            queue: counts?.(s),
          })),
        ),
        "application/json",
      );
    }
    const life=/^\/api\/([a-z0-9]+)\/company-template$/.exec(path);
    if(life){
      const office=life[1];
      if(!isOffice(office)||!token||!jsonPost)return reply(403,"Use the owner dashboard.");
      try{
        let body="";
        req.setEncoding("utf8");
        for await(const part of chunks()){
          body+=part;
          if(body.length>98304)return reply(413,"Choose a smaller template.");
        }
        if(!setupOwner.valid(req.headers.authorization)&&req.headers.authorization!=="Bearer "+token)return reply(401,"Workspace locked");
        const review=manageTemplate(runner,office,JSON.parse(body));
        return reply(200,JSON.stringify(review),"application/json");
      }catch(e){
        const message=e instanceof Error && /^(A role is missing|Choose a newer|Resolve each|Workspace changed|Company name already|Check reporting lines|Check names)/.test(e.message)?e.message:"Check the template and review the current company again.";
        return reply(409,message);
      }
    }
    if (token && jsonPost && path === "/api/company-draft") {
      try {
        let raw = "";
        req.setEncoding("utf8");
        for await (const chunk of chunks()) {
          raw += chunk;
          if (raw.length > 68000) return reply(413, "Draft too large");
        }
        const { draft, digest } = JSON.parse(raw);
        const result = installReviewed(runner, draft, digest);
        return reply(result.created ? 201 : 200, JSON.stringify(result), "application/json");
      } catch {
        return reply(
          409,
          "Check the draft, use a unique company name and review it again.",
        );
      }
    }
    if (token && path === "/api/artwork") {
      const ready = !!edition.themeReady?.();
      if (req.method === "GET")
        return reply(200, JSON.stringify({ ready }), "application/json");
      if (!ready || !jsonPost || !edition.paint)
        return reply(403, "Artwork generation unavailable");
      try {
        return reply(200, await edition.paint(await payload()), "image/png");
      } catch {
        return reply(400, "Could not generate a valid preview.");
      }
    }
    const managerLaunchLookup =
      /^\/api\/setup\/manager-launch\/([^/?#]+)$/.exec(path);
    if (token && managerLaunchLookup) {
      if (req.method !== "GET") return reply(405, "GET required");
      try {
        return reply(
          200,
          JSON.stringify(managerLaunch.status(managerLaunchLookup[1])),
          "application/json",
        );
      } catch (e) {
        if (e instanceof SetupProblem) return reply(400, e.message);
        return reply(500, "Could not check launch status.");
      }
    }
    if (token && path === "/api/setup") {
      try {
        if (req.method === "GET")
          return reply(
            200,
            JSON.stringify(setupOwner.status()),
            "application/json",
          );
        if (jsonPost) {
          const { kind, data } = await payload();
          if (kind === "managerLaunch") {
            check();
            const result = await managerLaunch.run(data, confirmRun);
            if (token && result.ok) journals.drain(result.id);
            return reply(
              result.ok ? 200 : 409,
              JSON.stringify(result),
              "application/json",
            );
          }
          return reply(
            200,
            JSON.stringify(kind === "check"
              ? localChatOnly ? { connected: false, result: "sample" }
              : execute ? { connected: false, result: "simulation" }
              : await (checking ??= readiness.check().finally(() => {checking = undefined;}))
              : await setupOwner.act(kind, data)),
            "application/json",
          );
        }
      } catch (e) {
        if (e instanceof SetupProblem) return reply(400, e.message);
        if (e instanceof ManagerLaunchConflict)
          return reply(
            409,
            JSON.stringify({
              ok: false,
              error: e.message,
              inProgress: true,
              recoverable: false,
            }),
            "application/json",
          );
        return reply(
          500,
          "Could not save setup on this device. Keep this window open and try again.",
        );
      }
    }
    if (path === "/api/progress" && req.method === "GET")
      return reply(200, JSON.stringify(progress(runner)), "application/json");
    if (path === "/api/portfolio") {
      if (req.method === "GET")
        return reply(200, JSON.stringify(portfolio()), "application/json");
      if (
        req.method !== "POST" ||
        !req.headers.origin ||
        req.headers["content-type"] !== "application/json"
      )
        return reply(403, "Same-origin JSON required");
      try {
        let body = "";
        req.setEncoding("utf8");
        for await (const chunk of chunks()) {
          body += chunk;
          if (body.length > 2048) return reply(413, "Too large");
        }
        const payload = JSON.parse(body);
        if (payload?.kind === "create" && token) {
          const id = createCompany(runner, payload.template);
          return reply(201, JSON.stringify({ id }), "application/json");
        }
        const row = z
          .object({
            id: z.string(),
            name: z.string().trim().min(1).max(42),
            objective: z.string().trim().min(1).max(600),
          })
          .strict()
          .parse(JSON.parse(body));
        if (!Object.hasOwn(lab.templates(), row.id)) throw Error();
        lab.db
          .prepare(
            "INSERT INTO profiles VALUES(?,?,?) ON CONFLICT(office) DO UPDATE SET name=excluded.name,objective=excluded.objective",
          )
          .run(row.id, row.name, row.objective);
        return reply(200, "{}", "application/json");
      } catch {
        return reply(400, "Invalid profile");
      }
    }
    const previewRoute = /^\/api\/([a-z0-9]+)\/prototype$/.exec(path);
    if (
      token &&
      jsonPost &&
      previewRoute &&
      isOffice(previewRoute[1]) &&
      Object.hasOwn(lab.templates(), previewRoute[1])
    ) {
      try {
        return reply(
          200,
          JSON.stringify(prototype(lab.db, previewRoute[1], await payload())),
          "application/json",
        );
      } catch {
        return reply(409, "Check the current preview and evidence");
      }
    }
    const inspectSite = /^\/api\/([a-z0-9]+)\/website-evidence$/.exec(path);
    if (
      token &&
      jsonPost &&
      inspectSite &&
      isOffice(inspectSite[1]) &&
      Object.hasOwn(lab.templates(), inspectSite[1])
    ) {
      try {
        const office = inspectSite[1];
        const epoch = runner.holds.state(office).revision;
        const command = await payload();
        // A browser owner explicitly approves the displayed business, office and exact URL.
        const consent =
          confirmRun ??
          (async () =>
            command?.kind === "preview" &&
            command.confirm === true &&
            command.office === office);
        const run = (signal: AbortSignal) => evidence.run(office, command, check, signal, consent);
        const state = command?.kind === "preview"
          ? await readTool(office, epoch, run)
          : await run(new AbortController().signal);
        return reply(200, JSON.stringify(state), "application/json");
      } catch {
        return reply(
          409,
          "Check the approved page, workspace and business. Reload the evidence if the draft expired or changed.",
        );
      }
    }
    const findBusiness = /^\/api\/([a-z0-9]+)\/discovery$/.exec(path);
    if (
      token &&
      jsonPost &&
      findBusiness &&
      isOffice(findBusiness[1]) &&
      Object.hasOwn(lab.templates(), findBusiness[1])
    ) {
      try {
        let body = "";
        req.setEncoding("utf8");
        for await (const part of chunks()) {
          body += part;
          if (body.length > 560000)
            return reply(413, "Directory too large. Use a CSV up to 256 KB.");
        }
        const input = JSON.parse(body);
        const result = discovery.run(findBusiness[1], input);
        if (input.kind === "remove" || input.kind === "stage")
          evidence.clear(findBusiness[1]);
        return reply(200, JSON.stringify(result), "application/json");
      } catch (error) {
        return reply(
          409,
          error instanceof DiscoveryError
            ? error.message
            : "Check the directory, region, category and approval.",
        );
      }
    }
    const lists = /^\/api\/([a-z0-9]+)\/prospect-lists$/.exec(path);
    if (
      token &&
      jsonPost &&
      lists &&
      isOffice(lists[1]) &&
      Object.hasOwn(lab.templates(), lists[1])
    ) {
      try {
        return reply(
          200,
          JSON.stringify(salesLists.run(lists[1], await payload())),
          "application/json",
        );
      } catch (error) {
        return reply(
          409,
          error instanceof ListError
            ? error.message
            : "Check Sales access, names, phrases and age limits (1–30 days).",
        );
      }
    }
    const product = /^\/api\/([a-z0-9]+)\/positioning$/.exec(path);
    if (
      token &&
      jsonPost &&
      product &&
      isOffice(product[1]) &&
      Object.hasOwn(lab.templates(), product[1])
    ) {
      try {
        const office = product[1];
        const epoch = runner.holds.state(office).revision;
        const command = await payload();
        const run = (signal: AbortSignal) => positioning.run(office, command, check, signal, confirmRun);
        const result = command?.kind === "preview"
          ? await readTool(office, epoch, run)
          : await run(new AbortController().signal);
        return reply(200, JSON.stringify(result), "application/json");
      } catch {
        return reply(
          409,
          "Check the page, selected lines and access. Refresh the profile if it changed or expired.",
        );
      }
    }
    const keyControl = /^\/api\/([a-z0-9]+)\/sales-keys$/.exec(path);
    if (
      token &&
      jsonPost &&
      keyControl &&
      isOffice(keyControl[1]) &&
      Object.hasOwn(lab.templates(), keyControl[1])
    ) {
      try {
        const input = await payload();
        check();
        return reply(
          200,
          JSON.stringify(salesKeys.owner(keyControl[1], input)),
          "application/json",
        );
      } catch {
        return reply(
          409,
          "Refresh Sales and check your shortlist, researcher availability and existing keys.",
        );
      }
    }
    const mailRoute = /^\/api\/([a-z0-9]+)\/message-review$/.exec(path);
    if (
      token &&
      jsonPost &&
      mailRoute &&
      isOffice(mailRoute[1]) &&
      Object.hasOwn(lab.templates(), mailRoute[1])
    ) {
      try {
        let body = "";
        req.setEncoding("utf8");
        for await (const part of chunks()) {
          body += part;
          if (body.length > 12000) throw Error();
        }
        const cmd = JSON.parse(body);
        check();
        return reply(
          200,
          JSON.stringify(mailDesk.run(mailRoute[1], cmd)),
          "application/json",
        );
      } catch {
        return reply(
          409,
          "The draft or its permissions changed. Check the message and refresh the review.",
        );
      }
    }
    const salesStage = /^\/api\/([a-z0-9]+)\/sales-playbook$/.exec(path);
    if (
      token &&
      jsonPost &&
      salesStage &&
      isOffice(salesStage[1]) &&
      Object.hasOwn(lab.templates(), salesStage[1])
    ) {
      try {
        const cmd = await payload();
        const state = await playbook.run(
          salesStage[1],
          cmd,
          () => {
            check();
            if (res.destroyed) throw Error();
          },
          confirmRun,
        );
        return reply(200, JSON.stringify(state), "application/json");
      } catch {
        return reply(
          409,
          "Review the current assignment, evidence and available runs. Remove private details before trying again.",
        );
      }
    }
    const exportRoute = /^\/api\/([a-z0-9]+)\/prospect-export$/.exec(path);
    if (
      token &&
      jsonPost &&
      exportRoute &&
      isOffice(exportRoute[1]) &&
      Object.hasOwn(lab.templates(), exportRoute[1])
    ) {
      try {
        const cmd = await payload();
        check();
        return reply(
          200,
          JSON.stringify(
            downloads.run(exportRoute[1], cmd, req.headers.authorization ?? ""),
          ),
          "application/json",
        );
      } catch {
        return reply(
          409,
          "Export unavailable. Reload Sales and review current approvals.",
        );
      }
    }
    const research = /^\/api\/([a-z0-9]+)\/prospects$/.exec(path);
    if (
      token &&
      jsonPost &&
      research &&
      isOffice(research[1]) &&
      Object.hasOwn(lab.templates(), research[1])
    ) {
      try {
        const input = await payload();
        if (
          input &&
          typeof input === "object" &&
          "kind" in input &&
          input.kind === "practice"
        ) {
          try {
            return reply(
              200,
              JSON.stringify(practice(lab.db, research[1], input)),
              "application/json",
            );
          } catch {
            return reply(
              409,
              "Practice changed or unavailable. Reload and check research access.",
            );
          }
        }

        const result = prospects(
          lab.db,
          research[1],
          input,
          new ContactDirectory(lab.examples, undefined, research[1]),
        );
        if (input.kind === "assess") evidence.clear(research[1]);
        if (!result.enabled) {
          salesKeys.clear(research[1]);
          positioning.clear(research[1]);
          discovery.clear(research[1]);
          evidence.clear(research[1]);
          downloads.clear(research[1]);
          playbook.clear(research[1]);
        }
        return reply(200, JSON.stringify(result), "application/json");
      } catch (error) {
        if (error instanceof SalesError) return reply(409, error.message);
        return reply(400, "Check grant, evidence and domain uniqueness");
      }
    }
    const patchRoute = /^\/api\/([a-z0-9]+)\/patches$/.exec(path);
    if(patchRoute) {
      if(!token || !jsonPost) return reply(403,"Owner confirmation required.");
      const o=patchRoute[1];
      if(!isOffice(o)||!Object.hasOwn(lab.templates(),o))return reply(404,"Office unavailable");
      try {
        const epoch = runner.holds.state(o).revision;
        let raw="";
        req.setEncoding("utf8");
        for await (const part of chunks()){
          raw+=part;
          if(raw.length>65536)return reply(413,"Replacement too large.");
        }
        const parsed=patchCommand.safeParse(JSON.parse(raw));
        if(!parsed.success)return reply(400,"Check the replacement and reopen the file.");
        if(closed||paused())return reply(409,"Workspace paused.");
        const command = parsed.data;
        const result = command.kind === "discard"
          ? await patches.run(o, command)
          : await requests.run(o, epoch, res,
              () => !closed && !paused() && interruptions === before,
              (signal, valid) => patches.run(o, command, valid, signal), "patch");
        return reply(200,JSON.stringify(result),"application/json");
      }catch(e){return reply(409,e instanceof PatchError||e instanceof ContainerError?e.message:"Check the shared file and host settings.");}
    }
    const diagnosticRoute = /^\/api\/([a-z0-9]+)\/diagnostics$/.exec(path);
    if (diagnosticRoute) {
      if (!token || !jsonPost) return reply(403,"Owner and same-origin JSON required");
      const office=diagnosticRoute[1];
      if (!isOffice(office) || !Object.hasOwn(lab.templates(),office)) return reply(404,"Office unavailable");
      try {
        const {person}=z.strictObject({person:z.string().min(1).max(160)}).parse(await payload());
        return reply(200,JSON.stringify(diagnostics(runner,office,person)),"application/json");
      } catch {
        return reply(400,"Refresh the team and select an employee.");
      }
    }
    const workers = /^\/api\/([a-z0-9]+)\/workers$/.exec(path);
    if (workers) {
      if (!token) return reply(403,"Owner required");
      const office=workers[1];
      if(!isOffice(office)||!Object.hasOwn(lab.templates(),office))return reply(404,"Office unavailable");
      try{
        const command=jsonPost?z.object({event:z.string().min(1).max(48),handle:z.string().uuid()}).strict().parse(await payload()):null;
        if(!command&&req.method!=="GET")return reply(405,"Use same-origin JSON");
        runner.recover();
        if(command)runner.cancelWorker(office,command.event,command.handle);
        return reply(200,JSON.stringify(runner.workers.list(office)),"application/json");
      }catch{return reply(409,"Activity changed. Refresh before requesting cancellation.");}
    }
    const finder = /^\/api\/([a-z0-9]+)\/finder$/.exec(path);
    if(finder){
      if(!token) return reply(403,"Unlock your workspace first.");
      if(req.method!=="GET")return reply(405,"Read only");
      const o=finder[1];
      if(!isOffice(o)||!Object.hasOwn(lab.templates(),o))return reply(404,"Workspace unavailable");
      return reply(200,JSON.stringify(findTargets(desk,o)),"application/json");
    }
    const workspace = /^\/api\/([a-z0-9]+)\/desk$/.exec(path);
    if (
      workspace &&
      isOffice(workspace[1]) &&
      Object.hasOwn(lab.templates(), workspace[1])
    ) {
      if (!token) return reply(403, "Unlock your workspace first.");
      const o = workspace[1];
      const requestEpoch = runner.holds.state(o).revision;
      let chatId:string|undefined;
      try {
        if (jsonPost) {
          let input = "";
          req.setEncoding("utf8");
          for await (const part of chunks()) {
            input += part;
            if (input.length > 65536) return reply(413, "Message too long");
          }
          const action = JSON.parse(input);
          if(action?.kind==="ask"&&typeof action.id==="string"&&action.id.length===36)chatId=action.id;
          if (action?.kind === "scoreLesson") {
            check();
            return reply(200, JSON.stringify(offlineComparison(desk.c,o,action)), "application/json");
          }
          if (action?.kind === "recoveryPreview") {
            check();
            return reply(200,JSON.stringify(desk.recoveryPreview(o,action)),"application/json");
          }
          if (action?.kind === "lessonTrial") {
            check();
            return reply(200,JSON.stringify(desk.lessonTrial(o,action)),"application/json");
          }
          if (action?.kind === "reviewStructure")
            return reply(200, JSON.stringify(structureReviews.issue(desk,o,action.proposal)), "application/json");
          if (action?.kind === "structure") structureReviews.consume(desk,o,action);
          if (action?.kind === "replacementOptions") {
            check();
            return reply(200, JSON.stringify(desk.replacementOptions(o,action)), "application/json");
          }
          if (action?.kind === "previewNoteCorrection") {
            check();
            return reply(200, JSON.stringify(desk.notes.preview(o,action)), "application/json");
          }
          if (action?.kind === "projectAttempts") {
            check();
            return reply(200, JSON.stringify(projectAttempts(runner,o,action)), "application/json");
          }
          if (action?.kind === "projectThread") {
            check();
            const result = await desk.projectThread(o, action, confirmRun);
            check();
            return reply(200, JSON.stringify(result), "application/json");
          }
          if(action?.kind==="researchPage"){
            await readTool(o,requestEpoch,signal=>managerResearch(desk,o,action,check,signal,confirmRun))
            return reply(200,JSON.stringify(desk.view(o)),"application/json")
          }
          if (action?.kind === "readPage") {
            const input = readPageRequest.parse(action);
            const epoch = requestEpoch;
            const availability = runner.holds.employee(o, input.employee);
            const guard = () => {
              check();
              if (
                availability.held ||
                runner.holds.employee(o, input.employee).revision !==
                  availability.revision
              )
                throw Error("Employee availability changed. Check Team.");
              if (
                res.destroyed ||
                runner.holds.state(o).revision !== epoch ||
                desk.person(o, input.employee).role !== "Researcher" ||
                !runner.team.authorized(o, input.employee)
              )
                throw Error(
                  "Refresh the office and choose an available specialist.",
                );
            };
            guard();
            if (!desk.pages.choices(o).urls.includes(input.url))
              throw Error("Choose a configured page.");
            const preview = await readTool(o, epoch, async signal => {
              if (!lab.examples && confirmRun &&
                !(await confirmRun("Read public page once: " + input.url)))
                throw Error("Canceled");
              signal.throwIfAborted();
              guard();
              return desk.pages.preview(o, input, guard, signal);
            });
            guard();
            return reply(200, JSON.stringify(preview), "application/json");
          }
          if (action?.kind === "privateReview")
            return reply(
              200,
              JSON.stringify(
                privateReview(
                  lab.db,
                  o,
                  z.string().uuid().parse(action.id),
                  z.number().int().parse(action.revision),
                ),
              ),
              "application/json",
            );
          if (action?.kind === "formerChat") {
            check();
            return reply(200, JSON.stringify(formerChat(desk, o, action)), "application/json");
          }
          if (action?.kind === "readArtifact") {
            check();
            const reqArtifact = z
              .strictObject({
                kind: z.literal("readArtifact"),
                path: z.string().min(1).max(120),
              })
              .parse(action);
            return reply(
              200,
              JSON.stringify({
                artifact: desk.artifacts.read(o, reqArtifact.path) ?? null,
              }),
              "application/json",
            );
          }
          if (action?.kind === "previewArtifactApp") {
            check();
            const reqPreview = z
              .strictObject({
                kind: z.literal("previewArtifactApp"),
                path: z.string().min(1).max(120),
              })
              .parse(action);
            const built = buildArtifactAppPreview(
              desk.artifacts,
              o,
              reqPreview.path,
            );
            if (!built) {
              return reply(
                200,
                JSON.stringify({ preview: null }),
                "application/json",
              );
            }
            const now = Date.now();
            for (const [k, v] of artifactPreviews) {
              if (v.expiresAt <= now) artifactPreviews.delete(k);
            }
            while (artifactPreviews.size >= 32) {
              const oldest = artifactPreviews.keys().next().value;
              if (!oldest) break;
              artifactPreviews.delete(oldest);
            }
            const previewId = randomBytes(24).toString("base64url");
            artifactPreviews.set(previewId, {
              office: o,
              html: built.html,
              expiresAt: now + 10 * 60_000,
            });
            return reply(
              200,
              JSON.stringify({
                preview: {
                  ...built,
                  url: "/api/" + o + "/artifact-preview/" + previewId,
                },
              }),
              "application/json",
            );
          }
          if (action?.kind === "importPersona") {
            check();
            if (localChatOnly)
              throw Error("GitHub persona import is available in local workspaces.");
            const imported = await importPersonaFromGitHub(action.url);
            return reply(200, JSON.stringify({ imported }), "application/json");
          }
          if (action?.kind === "departure")
            return reply(
              200,
              JSON.stringify(desk.departure(o, String(action.employee), action.handover)),
              "application/json",
            );
          return reply(
            200,
            JSON.stringify(
              await desk.act(o, action, confirmRun).then((view) => {
                if (token && action?.kind !== "taskDeadline") journals.drain(o);
                if (action?.kind === "employeeHold" && !action.held)
                  void hostWork.resume(o);
                return view;
              }),
            ),
            "application/json",
          );
        } else if (req.method !== "GET") return reply(405, "Invalid method");
        return reply(200, JSON.stringify(desk.view(o)), "application/json");
      } catch (e) {
        if(e instanceof DeadlineConflict) return reply(409,e.message);
        // 400 can also occur while rendering a committed turn. Only mark a rejection
        // if no matching dialogue row exists. Ambiguous failures keep their retry ID.
        if(chatId&&!res.headersSent){
          try{
            if(!lab.db.prepare("SELECT 1 FROM dialogue WHERE office=? AND id=?").get(o,chatId))
              res.setHeader("X-CompanyOS-Chat","declined");
          }catch{ /* Storage unavailable. Leave delivery unconfirmed. */ }
        }
        return reply(
          400,
          e instanceof Error &&
            !(e instanceof z.ZodError) &&
            !e.message.includes("SQL")
            ? e.message.slice(0, 180)
            : "Check your entries and try again.",
        );
      }
    }
    const wf = /^\/api\/([a-z0-9]+)\/workflows$/.exec(path);
    if (wf && isOffice(wf[1]) && Object.hasOwn(lab.templates(), wf[1])) {
      const o = wf[1];
      if (req.method === "GET")
        return reply(200, JSON.stringify(hostWork.view(o)), "application/json");
      if (
        !token ||
        req.method !== "POST" ||
        !req.headers.origin ||
        req.headers["content-type"] !== "application/json"
      )
        return reply(403, "Owner required");
      try {
        let body = "";
        req.setEncoding("utf8");
        for await (const chunk of chunks()) {
          body += chunk;
          if (body.length > 16384) return reply(413, "Too large");
        }
        return reply(
          200,
          JSON.stringify(await hostWork.handle(o, JSON.parse(body))),
          "application/json",
        );
      } catch (error) {
        if (error instanceof HoursError || error instanceof StaffingError)
          return reply(409, error.message);
        return reply(
          400,
          "Check signature, roles and grants. Revoke existing versions before upgrading.",
        );
      }
    }
    const usageRoute = /^\/api\/([a-z0-9]+)\/usage\/(0|[1-9][0-9]{0,6})(?:\?days=(1|7|30)(?:&end=([0-9]{13}))?)?$/.exec(path);
    if (usageRoute && isOffice(usageRoute[1]) && Object.hasOwn(lab.templates(), usageRoute[1])) {
      if (!token) return reply(403, "Owner required");
      if (req.method !== "GET") return reply(405, "Read only");
      const now = Date.now();
      const end = usageRoute[4] ? Number(usageRoute[4]) : now;
      if (end > now || end < now - 3600000) return reply(400, "Refresh the reporting period");
      const days = usageRoute[3] === "30" ? 30 : usageRoute[3] === "7" ? 7 : 1;
      return reply(200, JSON.stringify(usageOverview(runner, usageRoute[1], Number(usageRoute[2]), end, days, now)), "application/json");
    }
    const receiptRoute = /^\/api\/([a-z0-9]+)\/crew\?receipt=([a-f0-9]{64}|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/.exec(path);
    if (receiptRoute && (!token || req.method !== "GET")) return reply(403,"Owner read only");
    const route =
      /^\/api\/([a-z0-9]+)(\/obsidian\.zip|\/memory\.md|\/simulation\.md|\/crew|\/extensions|\/inbox|\/notes)?$/.exec(
        receiptRoute ? path.split("?")[0] : path,
      );
    if (
      route &&
      isOffice(route[1]) &&
      Object.hasOwn(lab.templates(), route[1])
    ) {
      const id = route[1];
      const epoch = runner.holds.state(id).revision;
      if (route[2] === "/obsidian.zip") {
        if (!token) return reply(403, "Owner required");
        if (req.method !== "GET") return reply(405, "Read only");
        try {
          const zip = portable.export(id);
          res.setHeader(
            "Content-Disposition",
            'attachment; filename="' + id + '-obsidian.zip"',
          );
          return reply(200, zip, "application/zip");
        } catch {
          return reply(400, "Unable to prepare the office export.");
        }
      }
      if (route[2] === "/simulation.md") {
        if (req.method !== "GET") return reply(405, "Read only");
        const profile = lab.db
          .prepare("SELECT name FROM profiles WHERE office=?")
          .get(id);
        res.setHeader(
          "Content-Disposition",
          'attachment; filename="' + id + '-simulation.md"',
        );
        return reply(
          200,
          markdown(
            lab.get(id),
            String(profile?.name || lab.templates()[id].name),
          ),
          "text/markdown; charset=utf-8",
        );
      }
      const notes = route[2] === "/notes";
      if (notes && req.method === "GET")
        return reply(200, JSON.stringify(chatImpact(desk.c, id, vault.read(id))), "application/json");
      const inbox = route[2] === "/inbox";
      if (inbox && req.method === "GET")
        return reply(200, JSON.stringify(hub.list(id)), "application/json");
      const crew = route[2] === "/crew";
      const status = () => ({
        ...runner.list(id,receiptRoute?.[2]),
        checklists: registry.checklists(id),
        rosterSkills: Object.fromEntries(
          runner.team
            .get(id)
            .employees.filter((e) => e.active)
            .map((e) => [e.id, assigned(runner, id, e).items]),
        ),
        temporaryPolicy: hostWork.manager.temps.policy(id),
        models: catalog(),
        readiness:readiness.view(id),
        localStatus:token?localDesk.status(id):null,
        native: !!confirmRun,
        chatMode: localChatOnly ? "sample" : !token ? "unavailable" : execute ? "simulation" : "codex",
        internalApps: listInternalApps(
          id,
          desk.artifacts,
          desk.verifications,
          runner.companyTools,
        ),
      });
      const extensions = route[2] === "/extensions";
      const library = () => {
        const list = registry.list(id);
        return {
          ...list,
          companyTools: token ? runner.companyTools.view(id) : undefined,
          removalHistory: token ? registry.recent(id) : [],
          checks: token ? installedChecks.list(id, list.installed) : [],
          gateways: token ? analyticsDesk.describe(id) : [],
          reportPack: token ? reports.view(id) : undefined,
          journals: token ? journals.list(id) : undefined,
          toolReads: toolReads.recent(id),
          managerPermissions: permissions.list(id),
          groups: groups.choices(id),
          repositorySample: lab.examples,
          access: registry.access(id, list),
          team: runner.team.get(id),
        };
      };
      if (extensions && req.method === "GET") {
        await runner.companyTools.services?.managed?.discover();
        return reply(200, JSON.stringify(library()), "application/json");
      }
      if (
        req.method === "GET" &&
        route[2] &&
        !crew &&
        !extensions &&
        !inbox &&
        !notes
      ) {
        res.setHeader(
          "Content-Disposition",
          'attachment; filename="' + id + '-memory.md"',
        );
        return reply(
          200,
          vault.exportNotes(id),
          "text/markdown; charset=utf-8",
        );
      }
      if (req.method === "GET")
        return reply(
          200,
          JSON.stringify(
            crew
              ? status()
              : {
                  ...lab.get(id),
                  internalApps: listInternalApps(
                    id,
                    desk.artifacts,
                    desk.verifications,
                    runner.companyTools,
                  ),
                },
          ),
          "application/json",
        );
      if (
        req.method !== "POST" ||
        (route[2] && !crew && !extensions && !inbox && !notes)
      )
        return reply(405, "Unsupported method");
      if (
        !req.headers.origin ||
        req.headers["content-type"] !== "application/json"
      )
        return reply(403, "Same-origin JSON required");
      try {
        let body = "";
        req.setEncoding("utf8");
        for await (const chunk of chunks()) {
          body += chunk;
          if (body.length > (extensions ? 16384 : crew || notes ? 8192 : 2048))
            return reply(413, "Request too large");
        }
        if (notes) {
          const input = JSON.parse(body);
          if (input?.kind === "codeGraph") {
            if (!token) return reply(403, "Owner required");
            try {
              const result = await codeGraph.inspect(id, input, () => {
                check();
                if (res.destroyed) throw Error();
              });
              return reply(200, JSON.stringify(result), "application/json");
            } catch {
              return reply(409, "Cannot map this revision. Check the local Graphify install and Python syntax, then reopen Files.");
            }
          }
          if (input?.kind === "reviewNotes") {
            if (!token) return reply(403, "Owner required");
            const person = z.string().min(1).max(200).parse(input.person);
            const text = z.string().trim().min(1).max(1500).parse(input.text);
            return reply(200, JSON.stringify(reviewNotes(desk.c,id,person,text)), "application/json");
          }
          if (input?.kind === "workEvidence") {
            if (!token) return reply(403, "Owner required");
            const evidence = workEvidence(desk.c, id, z.string().parse(input.event));
            return reply(200, JSON.stringify(evidence), "application/json");
          }
          if (input?.kind === "projectEvidence") {
            if (!token) return reply(403, "Owner required");
            const evidence = projectEvidence(
              desk.c, id, z.string().uuid().parse(input.project), z.string().parse(input.event)
            );
            return reply(200, JSON.stringify(evidence), "application/json");
          }
          if (input?.kind === "chatEvidence") {
            if (!token) return reply(403, "Owner required");
            const evidence = desk.c.evidence(
              id,
              z.string().parse(input.person),
              z.string().uuid().parse(input.message),
            );
            return reply(200, JSON.stringify(evidence), "application/json");
          }
          if (input?.kind === "preview" || input?.kind === "confirm" || input?.kind === "compareFolder") {
            if (!token) return reply(403, "Owner required");
            try {
              return reply(
                200,
                JSON.stringify(input.kind === "compareFolder" ? portable.fingerprints(id) : portable.transfer(id, input)),
                "application/json",
              );
            } catch (e) {
              return reply(
                409,
                e instanceof Error && e.name === "Error"
                  ? e.message
                  : "Review the exported note and remove sensitive content.",
              );
            }
          }
          if (input?.kind === "browse") {
            if (!token) return reply(403, "Owner required");
            const page = vault.browse(id, input);
            return reply(200, JSON.stringify({...page, graphMode:codeGraph.mode, rows:chatImpact(desk.c,id,page.rows)}), "application/json");
          }
          if (input?.kind === "history") {
            if (!token) return reply(403, "Owner required");
            return reply(
              200,
              JSON.stringify(vault.history(id, input.current)),
              "application/json",
            );
          }
          if (input?.kind === "restore" && !token)
            return reply(403, "Owner required");
          return reply(
            200,
            JSON.stringify(chatImpact(desk.c, id, vault.handle(id, input))),
            "application/json",
          );
        }
        if (inbox) {
          hub.handle(id, JSON.parse(body));
          return reply(200, JSON.stringify(hub.list(id)), "application/json");
        }
        if (extensions) {
          if (!token) return reply(403, "Owner required");
          const data = JSON.parse(body);
          if (data?.kind === "companyTools") {
            check();
            if(data.input?.op==="partnership"){
              const tools=runner.companyTools, a=data.input;
              try{
                const v=tools.view(id);
                if(a.action==="stop")tools.outbox.revokePolicy(id);
                else if(a.action==="enable" && v.manager && a.manager===v.manager && v.version===a.version &&
                  v.research?.enabled && !v.partnership && v.google && ["sender","history"].every(k=>
                    v.google?.some(g=>g.service===k && g.account===a.sender && g.manager===v.manager && g.checked && !g.error && g.persistent))){
                  tools.outbox.setPolicy(id,v.manager,a.sender,a.template);
                }else if(a.action==="check" && v.partnership)await tools.partnerships(id,()=>closed||paused());
                else throw Error();
                return reply(200,JSON.stringify(tools.view(id)),"application/json");
              }catch{return reply(409,"Check the manager, both Gmail connections, research access and partnership rule.");}
            }
            if(data.input?.op==="outbox"){
              if(!runner.companyTools.google)return reply(403,"Use the private local office.");
              const revision=runner.holds.state(id).revision;
              try {
                const manager=runner.companyTools.view(id,false).manager;
                if(manager&&data.input.action!=="hold")await runner.companyTools.renew(id,manager,true);
                check();
                await runner.companyTools.outbox.act(id,data.input,()=>{
                  check();
                  if(res.destroyed||runner.holds.state(id).revision!==revision)throw Error();
                });
                return reply(200,JSON.stringify(runner.companyTools.view(id)),"application/json");
              } catch {
                return reply(409,"Review the current message, permissions and evidence. Check any unknown attempt before continuing.");
              }
            }
            if(data.input?.op==="oauth"){
              const auth=runner.companyTools.oauth;
              if(!auth || !address || typeof address==="string")return reply(403,"Sign-in requires a private local office.");
              try{
                const result=await auth.act(id,address.port,data.input);
                check();
                if(openConsent && req.headers["x-office-desktop"]==="1" && "authorizationUrl" in result && result.authorizationUrl)await openConsent(result.authorizationUrl);
                return reply(200,JSON.stringify(result),"application/json");
              }catch{return reply(409,"Check the manager, provider registration and current connection status.");}
            }
            if (data.input?.op === "service") {
              const services = runner.companyTools.services;
              if (!services || data.input.action==="connect") return reply(403,"Use provider sign-in from Tools.");
              try {
                await services.act(id,data.input,()=>{ check(); if(res.destroyed) throw Error(); });
                return reply(200, JSON.stringify(runner.companyTools.view(id)), "application/json");
              } catch {
                return reply(409,"Unable to check the service. Verify the selected manager, token and provider permissions.");
              }
            }
            if (data.input?.op === "google") {
              const google = runner.companyTools.google;
              if (!google || !address || typeof address === "string") return reply(403, "Use a private local browser host.");
              try {
                const authorizationUrl = await google.act(id, address.port, data.input);
                if(openConsent && req.headers["x-office-desktop"]==="1" && authorizationUrl)await openConsent(authorizationUrl);
                check();
                return reply(200, JSON.stringify({...runner.companyTools.view(id), authorizationUrl}), "application/json");
              } catch {
                return reply(409, "Check the Google connection, manager and account permissions, then refresh status.");
              }
            }
            try {
              return reply(200, JSON.stringify(runner.companyTools.act(id, data.input)), "application/json");
            } catch {
              return reply(409, "Refresh status and check manager access, company domain and next step.");
            }
          }
          if (data?.kind === "reportPack") {
            const a = data.input;
            const result = a?.op === "trial" ? inspectReport(a.file)
              : a?.op === "review" ? reports.review(id, a.revision)
              : a?.op === "read" ? await readTool(id, epoch, signal => reports.read(id, a.ticket, signal))
              : (reports.act(id, a), library());
            check();
            return reply(200, JSON.stringify(result), "application/json");
          }
          if (data?.kind === "analyticsDesk") {
            const result = await readTool(id, epoch, signal => analyticsDesk.act(id, data.input, signal));
            check();
            return reply(200, JSON.stringify(result), "application/json");
          }
          if (data?.kind === "previewJournal")
            return reply(200, JSON.stringify(journals.preview(data.file)), "application/json");
          if (data?.kind === "journal") {
            journals.act(id, data.input);
            return reply(200, JSON.stringify(library()), "application/json");
          }
          if (data?.kind === "previewGroup" || data?.kind === "assignGroup") {
            try {
              if (data.kind === "previewGroup")
                return reply(
                  200,
                  JSON.stringify(groups.preview(id, data.input)),
                  "application/json",
                );
              groups.apply(id, data.input);
              return reply(200, JSON.stringify(library()), "application/json");
            } catch (e) {
              if (e instanceof GroupChanged) return reply(409, e.message);
              throw e;
            }
          }
          if (data?.kind === "managerPermission") {
            permissions.change(id, data.input);
            return reply(200, JSON.stringify(library()), "application/json");
          }
          if (data?.kind === "previewLoan") {
            const item = registry
              .list(id)
              .installed.find(
                (x) =>
                  x.hash === data.hash &&
                  x.enabled &&
                  x.spec.tool === "local_checklist",
              );
            if (!item)
              return reply(409, "This checklist changed. Choose it again.");
            return reply(
              200,
              JSON.stringify({ steps: item.spec.skill }),
              "application/json",
            );
          }
          if (data?.kind === "workshop") {
            try {
              const input = data.input;
              const result =
                input?.op === "list"
                  ? workshop.list(id, z.string().parse(input.employee))
                  : await workshop.act(
                      id,
                      input,
                      confirmRun,
                      () =>
                        closed ||
                        paused() ||
                        before !== interruptions ||
                        epoch !== runner.holds.state(id).revision,
                    );
              return reply(200, JSON.stringify(result), "application/json");
            } catch (e) {
              if (e instanceof DraftChanged) return reply(409, e.message);
              throw e;
            }
          }
          if (data?.kind === "discoverSkills") {
            if (
              data.confirm !== true ||
              !registry.canAssign(id, z.string().parse(data.employee))
            )
              throw Error("Choose an active specialist and confirm search.");
            try {
              const result = await directory.search(id, data.query, data.curated === true);
              return reply(200, JSON.stringify(result), "application/json");
            } catch (error) {
              if (!(error instanceof DirectoryError)) throw error;
              // A rejected catalog credential must never lock the local owner session.
              if (error.retryAt !== undefined)
                res.setHeader("Retry-After", Math.max(1, Math.ceil((error.retryAt - Date.now()) / 1000)));
              return reply(error.retryAt === undefined ? 403 : 429, error.message);
            }
          }
          if (data?.kind === "repoScan")
            return reply(
              200,
              JSON.stringify(await repositories.scan(id, data.repository)),
              "application/json",
            );
          if (data?.kind === "repoPreview")
            return reply(
              200,
              JSON.stringify(
                await repositories.preview(
                  id,
                  data.token,
                  data.path,
                  data.employee,
                ),
              ),
              "application/json",
            );
          if (data?.kind === "repoTrial") {
            const { change, binding } = repositories.prepare(id, data.token, data.employee, data.checklist);
            const trial = await extensionTrials.test(id, change, binding);
            check();
            return reply(200, JSON.stringify(trial), "application/json");
          }
          if (data?.kind === "repoApprove") {
            if (data.confirm !== true)
              throw Error("Review the skill before approval.");
            const { change, binding } = repositories.prepare(id, data.token, data.employee, data.checklist);
            const tested = extensionTrials.consume(id, change, data.ticket, binding);
            installedChecks.install(id, change.id, tested, () =>
              repositories.approve(id, data.token, data.employee, data.checklist));
            return reply(200, JSON.stringify(library()), "application/json");
          }
          if (data?.kind === "repoInstallBatch") {
            if (data.confirm !== true)
              throw Error("Confirm review before installing selected skills.");
            const batchResult = await repositories.installBatch(
              id,
              data.token,
              data.paths,
              data.employee,
            );
            return reply(
              200,
              JSON.stringify({ ...library(), batchResult }),
              "application/json",
            );
          }
          if (data?.kind === "probe") {
            const spec = inspect(data.bundle);
            if (
              spec.permission !== "analytics.summary" ||
              typeof data.property !== "string"
            )
              throw Error("Choose a signed Analytics package and property");
            const metrics = await report(
              () => ({ office: id, property: data.property, key: "fixture" }),
              data.property,
              async () =>
                Response.json({
                  rows: [
                    {
                      metricValues: ["5", "4", "3", "2"].map((value) => ({
                        value,
                      })),
                    },
                  ],
                }),
              id,
            );
            return reply(200, JSON.stringify({ metrics }), "application/json");
          }
          if (
            data?.kind === "previewMarkdown" &&
            typeof data.skill === "string"
          )
            return reply(
              200,
              JSON.stringify(previewSkill(data.skill)),
              "application/json",
            );
          if (data?.kind === "catalogTrial") {
            const trial = await extensionTrials.testCatalog(id,data.input);
            check();
            return reply(200,JSON.stringify(trial),"application/json");
          }
          if (data?.kind === "installCatalog") {
            check();
            installedChecks.installCatalog(id,data.input,data.ticket,extensionTrials);
            return reply(200,JSON.stringify(library()),"application/json");
          }
          if (data?.kind === "previewCatalog")
            return reply(200, JSON.stringify(inspectCatalog(data.catalog)), "application/json");
          if (data?.kind === "preview")
            return reply(
              200,
              JSON.stringify(
                typeof data.skill === "string"
                  ? readSkill(data.skill)
                  : data.bundle
                    ? inspect(data.bundle)
                    : manifest(data.spec),
              ),
              "application/json",
            );
          if (data?.kind === "extensionTrial") {
            const trial = await extensionTrials.test(id, data.change);
            check();
            return reply(200, JSON.stringify(trial), "application/json");
          }
          if (data?.kind === "retestInstalled") {
            await installedChecks.retest(id, data.target, check);
          } else if (data?.kind === "install" || data?.kind === "upgrade") {
            const { ticket, ...change } = data;
            const tested = extensionTrials.consume(id, change, ticket);
            const description = typeof change.markdown === "string"
              ? previewSkill(change.markdown).details.description : undefined;
            installedChecks.install(id, change.id, tested, () =>
              registry.apply(id, change, undefined, description));
          } else registry.apply(id, data);
          return reply(200, JSON.stringify(library()), "application/json");
        }
        if (crew) {
          const input = JSON.parse(body);
          if (input?.kind === "temporaryPolicy") {
            if (!token) return reply(403, "Owner required");
            try {
              hostWork.manager.temps.configure(id, input);
            } catch (e) {
              if (e instanceof StaffingError) return reply(409, e.message);
              throw e;
            }
            return reply(200, JSON.stringify(status()), "application/json");
          }
          if (input?.kind === "setMonitoring") {
            if (!token || typeof input.enabled !== "boolean")
              return reply(403, "Owner access required");
            const result = lab.db
              .prepare("UPDATE duty SET enabled=? WHERE office=?")
              .run(Number(input.enabled), id);
            if (!result.changes) return reply(404, "No connection");
            return reply(200, "{}", "application/json");
          }
          if (input?.kind === "previewGoal" || input?.kind === "executeGoal") {
            const plan = buildPlan(runner, id, input.spec);
            const reviewed=objectivePreview(runner,id,plan,input.selection)
            if (input.kind === "previewGoal")
              return reply(200, JSON.stringify({...reviewed,sample:localChatOnly}), "application/json");
            if(localChatOnly)return reply(409,"This sample previews objectives without running AI.")
            if(reviewed.route.blocked)return reply(409,reviewed.route.blocked)
            if (
              !token ||
              input.digest !== reviewed.digest ||
              input.confirm !== true
            )
              return reply(409, "Review the current prompt first");
            if (confirmRun && !(await confirmRun("Codex · "+reviewed.route.settings.model+" · "+reviewed.route.settings.effort+" effort\n"+plan.prompt)))
              return reply(409, "No subscription request made");
            if (
              closed ||
              before !== interruptions ||
              epoch !== runner.holds.state(id).revision ||
              paused() ||
              objectivePreview(runner,id,buildPlan(runner, id, input.spec),input.selection).digest !== reviewed.digest
            )
              return reply(
                409,
                "Workspace paused or inputs changed. Preview again.",
              );
            const prior = lab.db
              .prepare("SELECT body FROM work WHERE office=? AND event=?")
              .get(id, plan.event);
            const result = await runner.run(
              id,
              { event: plan.event, employee: plan.employee, chain: ["codex"] },
              !!prior,
              plan,false,undefined,undefined,reviewed.digest,reviewed.route.selection,
            );
            return reply(
              200,
              JSON.stringify({ ...status(), receipt: result }),
              "application/json",
            );
          } else if (input?.kind === "forgetLesson")
            runner.forgetLesson(id, input.event);
          else if (input?.kind === "cancel") runner.stop(id, input.event);
          else if (input?.kind === "native") {
            if (
              !confirmRun ||
              !runner.team.authorized(id, input.employee) ||
              input.order !== "codex"
            )
              return reply(403, "Desktop approval required");
            const accepted = await confirmRun(
              [id, input.order, status().brief].join(" · "),
            );
            if (
              !accepted ||
              closed ||
              paused() ||
              before !== interruptions ||
              epoch !== runner.holds.state(id).revision
            )
              return reply(409, "No subscription request made");
            const event =
              "pilot-" +
              lab.get(id).history.at(-1)!.id +
              "-" +
              input.order.replace(",", "-") +
              "-" +
              input.employee.slice(-12);
            const resume = status().jobs.some((j) => j.event === event);
            await runner.run(
              id,
              {
                event,
                employee: input.employee,
                chain: input.order.split(","),
              },
              resume,
            );
          } else if (input?.kind === "keepOriginal") {
            if (!token) return reply(403, "Owner required");
            runner.keepOriginal(id, input.event, input.stamp);
          } else if (input?.kind === "reconcileUsage") {
            if (!token) return reply(403, "Owner required");
            runner.reconcileUsage(
              id,
              input.event,
              input.idx,
              input.stamp,
              input.tokens,
            );
          } else if (input?.kind === "enforcement") {
            if (!token) return reply(403, "Owner required");
            runner.setEnforcement(
              id,
              input.enabled,
              input.version,
              input.confirm,
            );
          } else if (input?.kind === "limits") {
            if (!token) return reply(403, "Owner required");
            runner.limits(id, input.limit, input.reserve, input.tokenCap);
          } else if (input?.kind === "review")
            runner.review(id, input.event, input.accept, input.learn);
          else if (input?.kind === "local") runner.local(id, input.employee);
          else {
            if (input.kind === "ownerHire" && !token)
              return reply(403, "Owner required");
            if (input.kind === "ownerHire")
              return reply(400, "Review permanent hires in Team first.");
            if (input.kind === "retire")
              return reply(400, "Review the departure in Team first.");
            runner.team.apply(id, input);
          }
          return reply(200, JSON.stringify(status()), "application/json");
        }
        return reply(
          200,
          JSON.stringify({
            ...lab.apply(id, JSON.parse(body)),
            internalApps: listInternalApps(
              id,
              desk.artifacts,
              desk.verifications,
              runner.companyTools,
            ),
          }),
          "application/json",
        );
      } catch (e) {
        return reply(
          400,
          e instanceof SyntaxError
            ? "Invalid JSON"
            : e instanceof Error && e.constructor === Error
              ? e.message
              : "Operation failed",
        );
      }
    }
    // Only Work accepts deep-link parameters. Serve the same shell before
    // authentication regardless of whether a project or ticket exists.
    const shell =
      path === "/" ||
      !!parsePath(path) ||
      (/\?view=(tasks|workflows)$/.test(path) && parsePath(path.split("?")[0])?.page === 9) ||
      (path.endsWith("?tab=files") && parsePath(path.slice(0, -"?tab=files".length))?.page === 2) ||
      (path.includes("?") && [3,4,10,11,12,16,19].includes(parsePath(path.split("?", 1)[0])?.page ?? -1));
    if (
      req.method === "GET" &&
      (shell || /^\/assets\/[a-zA-Z0-9_-]+\.(js|css|png)$/.test(path))
    ) {
      try {
        return reply(
          200,
          await readFile(assets + (shell ? "/index.html" : path)),
          shell
            ? "text/html; charset=utf-8"
            : path.endsWith("png")
              ? "image/png"
              : path.endsWith("js")
                ? "text/javascript"
                : "text/css",
        );
      } catch {}
    }
    reply(404, "Not found");
  }
  // Only local, previously approved duties. Keep this synchronous so the
  // first view after manual resume sees committed receipts and review holds.
  function resumeDuties() {
    if (!token || closed || paused()) return;
    const now = Date.now();
    try {
      desk.checks.tick(now);
    } catch {
      console.warn("Local employee check failed. Will retry while due.");
    }
    try {
      desk.routines.tick(now);
    } catch {
      console.warn("Assignment report failed. Will retry while due.");
    }
    try {
      const launched = desk.recurringOperations.tick(now);
      for (const office of launched) void desk.resume(office);
    } catch {
      console.warn("Recurring operation check failed. Will retry while due.");
    }
  }
  if (token) {
    const pilot = canTest && officeFile && !confirmRun
      ? customerPilot(desk,dirname(officeFile),()=>closed||paused()) : undefined;
    pilot?.();
    let nextPartnershipCheck=0;
    const timer = setInterval(() => {
      if (closed || paused()) return;
      try {
        journals.drain();
      } catch {
        console.warn("Journal update failed. Will retry while due.");
      }
      resumeDuties();
      pilot?.();
      if(runner.companyTools.google && Date.now()>=nextPartnershipCheck){
        nextPartnershipCheck=Date.now()+900000;
        for(const office of Object.keys(lab.templates()) as Office[]){
          if(runner.companyTools.outbox.policy(office))
            void runner.companyTools.partnerships(office,()=>closed||paused()).catch(()=>console.warn("Partnership check paused. Review Tools."));
        }
      }
      try {
        backups.tick(Date.now(),o=>runner.holds.state(o).held || runner.holds.recovery.blocked(o,"backup",o));
      } catch { console.warn("Local backup check failed."); }
      void hostWork.resume();
      void desk.resume();
    }, 60000);
    const startupTimer = setTimeout(() => {
      if (closed || paused()) return;
      resumeDuties();
      void hostWork.resume();
      void desk.resume();
    }, 2000);
    startupTimer.unref();
    timer.unref();
    server.once("close", () => {
      closed = true;
      clearTimeout(startupTimer);
      clearInterval(timer);
    });
  }
  const pauseRuns = () => {
    requests.stop("*");
    analyticsDesk.reconcile(true);
    desk.pages.clear();
    salesKeys.clear();
    positioning.clear();
    discovery.clear();
    evidence.clear();
    downloads.clear();
    playbook.clear();
    interruptions++;
    for (const controller of runner.active.values()) controller.abort();
  };
  async function drain(timeout = 5000) {
    artifactPreviews.clear();
    registration?.clear();
    try {desk.recordManagerDrain?.()}catch{console.warn("Manager checkpoint unavailable")}
    closed = true;
    const deadline = performance.now() + timeout;
    server.close();
    server.closeIdleConnections();
    pauseRuns();
    while (pending || hostWork.draining || desk.busy || runner.active.size) {
      if (performance.now() >= deadline) {
        server.closeAllConnections();
        return false;
      }
      await new Promise((done) => setTimeout(done, 20));
      pauseRuns();
    }
    server.closeAllConnections();
    return true;
  }
  return Object.assign(server, { pauseRuns, resumeDuties, drain });
}
