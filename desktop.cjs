function formatApprovalDialog(detail, provider) {
  const raw = typeof provider === "string" ? provider.trim() : "";
  const lower = raw.toLowerCase();
  const isCodex = lower === "codex" || lower === "codex cli";
  const isAgy =
    lower === "agy" ||
    lower === "antigravity" ||
    lower === "antigravity cli";
  const label = isCodex
    ? "Codex CLI"
    : isAgy
      ? "Antigravity CLI"
      : raw || "your configured AI provider";
  const channel = isCodex
    ? "The reviewed content will be sent to Codex CLI through your configured login."
    : isAgy
      ? "The reviewed content will be sent to Antigravity CLI through your configured login."
      : raw
        ? `The reviewed content will be sent to ${label} through your configured provider connection.`
        : "The reviewed content will be sent to your configured AI provider.";
  return {
    type: "question",
    buttons: ["Cancel", "Approve run"],
    defaultId: 0,
    cancelId: 0,
    message: `Run this task with ${label}?`,
    detail:
      `${detail}\n\n${channel} A quota limit pauses the task. No silent paid fallback is enabled. Actual usage may exceed the estimate. Check account limits before proceeding.`,
  };
}
module.exports = { formatApprovalDialog };
if (!process.versions.electron) return;

const {
  app,
  BrowserWindow,
  session,
  powerMonitor,
  Menu,
  Tray,
  shell,
  nativeImage,
  dialog,
} = require("electron");
const { randomBytes } = require("node:crypto");
const { mkdirSync } = require("node:fs");
const path = require("node:path");
const smoke = process.argv.includes("--smoke");
const recoveryDrill = process.argv.includes("--recovery-drill");
const data = app.isPackaged
  ? path.join(app.getPath("appData"), "CompanyOS Community")
  : path.join(__dirname, ".data");
const archiveCheck = smoke && !app.isPackaged && __dirname.endsWith(".asar");
if (
  (recoveryDrill && !archiveCheck) ||
  process.argv.some((a) => a.startsWith("--recovery-drill="))
) {
  console.error("Recovery drill requires archived smoke mode.");
  app.exit(1);
  process.exit(1);
}
const profile = archiveCheck
  ? __dirname + ".profile"
  : path.join(data, smoke ? "desktop-test" : "desktop");
mkdirSync(profile, { recursive: true, mode: 0o700 });
app.setName("Agents Upstairs Community");
app.setPath("userData", profile);
let releaseHost,
  ticket = "",
  deadline = 0,
  win,
  server,
  db,
  tray,
  quitting = false,
  paused = false;
let readyToShow = false, pausePrompt = false, decisionEpoch = 0;
async function inspectPause(ask = (options) => dialog.showMessageBox(options), quit = () => app.quit()) {
  if (!paused || quitting || pausePrompt) return;
  pausePrompt = true;
  const epoch = decisionEpoch;
  try {
    const {response} = await ask({
      type: "info",
      message: "Your workspace is paused",
      detail: "Resume checks overdue duties before reopening the office. Previously approved work may continue. To come back later, choose Show Agents Upstairs from the menu bar.",
      buttons: ["Keep paused", "Resume workspace", "Quit"],
      defaultId: 0,
      cancelId: 0,
    });
    if (epoch !== decisionEpoch || !paused || quitting) return;
    if (response === 1) toggle();
    else if (response === 2) quit();
  } finally {
    pausePrompt = false;
  }
}
async function requestApproval(detail, ask, provider) {
  if (paused || quitting) return false;
  const epoch = decisionEpoch;
  const decision = await ask(formatApprovalDialog(detail, provider));
  return decision.response === 1 && !paused && !quitting && epoch === decisionEpoch;
}
function show() {
  if (!readyToShow || !win || win.isDestroyed() || quitting) return;
  if (paused) {
    if (!smoke) void inspectPause().catch(() =>
      dialog.showErrorBox("Agents Upstairs Community", "Could not open the pause controls. Use the Agents Upstairs menu to resume."));
    return;
  }
  win.show();
  win.focus();
}
function toggle() {
  if (quitting) return;
  db.db
    .prepare("UPDATE duty_control SET paused=? WHERE id=1")
    .run(Number(!paused));
  decisionEpoch++;
  paused = !paused;
  if (paused) {
    ticket = "";
    server?.pauseRuns();
    win.hide();
  } else {
    server?.resumeDuties();
    win.reload();
    if (!smoke) win.show();
  }
  menus();
}
function backgroundEnabled() {
  return !!db.db.prepare("SELECT enabled FROM desktop_background WHERE id=1").get()?.enabled;
}
function setBackground(enabled) {
  db.db.prepare("INSERT OR REPLACE INTO desktop_background VALUES(1,?)").run(Number(enabled));
  menus();
}
function menus() {
  const actions = [
    { label: "Show Agents Upstairs", click: show },
    {
      label: "Open in browser",
      enabled: !paused && !smoke,
      click: async () => {
        if (paused || quitting || smoke) return;
        ticket = randomBytes(32).toString("base64url");
        deadline = Date.now() + 60000;
        try {
          await shell.openExternal(
            "http://127.0.0.1:" + server.address().port + "/#pair=" + ticket,
          );
        } catch {
          ticket = "";
          dialog.showErrorBox("Agents Upstairs Community", "Could not open your browser.");
        }
      },
    },
    { label: paused ? "Resume workspace" : "Pause workspace", click: toggle },
    {
      label: "Keep running when window closes",
      type: "checkbox",
      checked: backgroundEnabled(),
      click: (item) => setBackground(item.checked),
    },
    ...(app.isPackaged
      ? [
          {
            type: "checkbox",
            label: "Open at login",
            checked: app.getLoginItemSettings().openAtLogin,
            click: (i) => app.setLoginItemSettings({ openAtLogin: i.checked }),
          },
        ]
      : []),
    { type: "separator" },
    { label: "Quit dashboard", role: "quit" },
  ];
  tray?.setTitle(paused ? "Agents Upstairs · Paused" : "Agents Upstairs Community");
  tray?.setToolTip(paused ? "Agents Upstairs · Paused" : "Agents Upstairs · Local");
  tray?.setContextMenu(Menu.buildFromTemplate(actions));
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      { label: "Agents Upstairs Community", submenu: actions },
      { role: "editMenu" },
      {
        label: "View",
        submenu: [
          { role: "reload" },
          { role: "resetZoom" },
          { role: "zoomIn" },
          { role: "zoomOut" },
        ],
      },
    ]),
  );
}
app.on("before-quit", (event) => {
  if (!server) return;
  event.preventDefault();
  if (quitting) return;
  decisionEpoch++;
  quitting = true;
  paused = true;
  win?.hide();
  void server
    .drain()
    .then((drained) => {
      if (!drained)
        throw Error(
          "Desktop drain timed out. Pending work will be recovered on restart.",
        );
      db.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      db.db.close();
      releaseHost?.();
      tray?.destroy();
      if (smoke) console.log("Desktop drained and checkpointed");
      app.exit(0);
    })
    .catch((error) => {
      console.error(error.message);
      app.exit(1);
    });
});
app.on("activate", show);
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", show);
  app
    .whenReady()
    .then(async () => {
      const os = require("node:os");
      const fs = require("node:fs");
      const nvm = path.join(os.homedir(), ".nvm/versions/node");
      const nodes = fs.existsSync(nvm)
        ? fs
            .readdirSync(nvm)
            .filter((n) => /^v[0-9.]+$/.test(n))
            .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
            .map((n) => path.join(nvm, n, "bin"))
        : [];
      process.env.PATH = [
        path.join(os.homedir(), ".local/bin"),
        "/opt/homebrew/bin",
        "/usr/local/bin",
        ...nodes,
        "/usr/bin",
        "/bin",
      ].join(":");
      const { Lab, serve, acquireHost, reserveLocal, readDurablePause } = require("./desktop-service.cjs");
      const fileBacked = !smoke || recoveryDrill;
      const officeRoot = smoke ? profile : data;
      const officeFile = path.join(officeRoot, "office.sqlite");
      const slot = await reserveLocal(officeRoot, "0");
      if (fileBacked) releaseHost = acquireHost(officeFile);
      paused = fileBacked && readDurablePause(officeFile);
      if (recoveryDrill) {
        if (!paused)
          throw Error("Recovery drill requires durable desktop pause before serve");
        console.log("Recovery drill durable pause verified before serve");
      }
      db = new Lab(
        fileBacked ? officeFile : ":memory:",
        !fileBacked,
      );
      db.db.exec("CREATE TABLE IF NOT EXISTS desktop_background(id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL CHECK(enabled IN (0,1)))");
      const token = randomBytes(32).toString("hex");
      server = serve(
        db,
        token,
        path.join(__dirname, "dist"),
        () => paused || quitting,
        async (detail, provider) => smoke ? false : requestApproval(detail, (options) => dialog.showMessageBox(win, options), provider),
        smoke
          ? undefined
          : (code) => {
              if (
                paused ||
                quitting ||
                !ticket ||
                Date.now() >= deadline ||
                code !== ticket
              )
                return false;
              ticket = "";
              return true;
            },
        undefined, undefined, false, undefined, slot.server,
        smoke ? undefined : async (target) => {
          const link = new URL(target);
          const native=["https://github.com/login/device","https://slack.com/oauth/v2/authorize","https://accounts.google.com/o/oauth2/v2/auth"].includes(link.origin+link.pathname);
          if (paused || quitting || link.protocol !== "https:" || link.username || link.password || (!native && link.pathname !== "/authorize")) throw Error("Invalid sign-in");
          await shell.openExternal(link.href);
        },
      );
      const url = "http://127.0.0.1:" + server.address().port + "/";
      const ses = session.defaultSession;
      ses.setPermissionRequestHandler((_wc, _p, cb) => cb(false));
      ses.setPermissionCheckHandler(() => false);
      ses.webRequest.onBeforeRequest((d, done) =>
        done({
          cancel: !(d.url.startsWith(url) || d.url.startsWith("blob:" + url)),
        }),
      );
      ses.webRequest.onBeforeSendHeaders((d, done) => {
        if (
          d.url.startsWith(url + "api/") &&
          d.webContentsId === win?.webContents.id
        )
          d.requestHeaders.Authorization = "Bearer " + token;
        done({ requestHeaders: d.requestHeaders });
      });
      win = new BrowserWindow({
        width: 1280,
        height: 890,
        minWidth: 760,
        minHeight: 580,
        show: false,
        backgroundColor: "#101214",
        title: "Agents Upstairs Community",
        webPreferences: {
          preload: path.join(__dirname, "preload.cjs"),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          webviewTag: false,
        },
      });
      win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      win.webContents.on("will-navigate", (e, to) => {
        if (to !== url) e.preventDefault();
      });
      win.on("close", (e) => {
        if (quitting) return;
        e.preventDefault();
        if (backgroundEnabled()) win.hide();
        else setImmediate(() => app.quit());
      });
      if (!smoke) {
        const trayIcon = app.isPackaged
          ? nativeImage.createFromPath(path.join(process.resourcesPath, "icon_32x32.png"))
          : nativeImage.createEmpty();
        tray = new Tray(trayIcon.isEmpty() ? trayIcon : trayIcon.resize({ width: 18, height: 18 }));
        tray.setTitle("Agents Upstairs Community");
        tray.setToolTip("Agents Upstairs · Local");
      }
      menus();
      const interrupt = () => {
        decisionEpoch++;
        if (!paused && !quitting) toggle();
      };
      powerMonitor.on("suspend", interrupt);
      powerMonitor.on("lock-screen", interrupt);
      await win.loadURL(url);
      readyToShow = true;
      if (recoveryDrill) {
        console.log("Testing archived desktop recovery drill");
        const result = await win.webContents.executeJavaScript(
          `(async()=>{for(let i=0;i<120;i++){if(document.readyState==="complete"&&document.body.innerText.trim().length>0)return [typeof process,location.origin,(await fetch('/api/studio/crew')).status,Object.isFrozen(window.companyOS),Object.keys(window.companyOS).join(','),window.companyOS.platform,typeof require,await fetch('https://blocked.invalid').then(()=>false,()=>true)];await new Promise(r=>setTimeout(r,75))}return []})()`,
        );
        console.log("Desktop recovery drill", result, "packaged", app.isPackaged);
        if (
          !paused ||
          db.db.prepare("SELECT paused FROM duty_control WHERE id=1").get()?.paused !== 1 ||
          result[0] !== "undefined" ||
          result[1] + "/" !== url ||
          result[2] !== 423 ||
          !result[3] ||
          result[4] !== "platform" ||
          result[5] !== process.platform ||
          result[6] !== "undefined" ||
          !result[7]
        )
          throw Error("Desktop recovery drill checks failed");
        console.log("Desktop recovery drill checks passed. Closing to drain.");
        app.quit();
      } else if (smoke) {
        if (archiveCheck) console.log("Testing archived desktop UI");
        const result = await win.webContents.executeJavaScript(
          `(async()=>{for(let i=0;i<120;i++){if(document.body.innerText.includes("Pine Apps"))return [typeof process,location.origin,(await fetch('/api/studio/crew')).status,Object.isFrozen(window.companyOS),Object.keys(window.companyOS).join(','),window.companyOS.platform,typeof require,await fetch('https://blocked.invalid').then(()=>false,()=>true)];await new Promise(r=>setTimeout(r,75))}return []})()`,
        );
        console.log("Desktop smoke", result, "packaged", app.isPackaged);
        if (
          result[0] !== "undefined" ||
          result[1] + "/" !== url ||
          result[2] !== 200 ||
          !result[3] ||
          result[4] !== "platform" ||
          result[5] !== process.platform ||
          result[6] !== "undefined" ||
          !result[7]
        )
          throw Error("Desktop checks failed");
        for (const event of ["lock-screen", "suspend"]) {
          let submit;
          const priorDecision = requestApproval("Offline approval state check", options => {
            if (options.defaultId !== 0 || options.cancelId !== 0) throw Error("Unsafe confirmation default");
            return new Promise(resolve => { submit = resolve; });
          });
          powerMonitor.emit(event);
          if (event === "suspend") {
            // This smoke profile uses only the in-memory lab.
            const now = Date.now(), hour = 3600000;
            const due = Math.floor((now - 26 * hour) / 60000) * 60000;
            const rule = {zone:"UTC",days:[0,1,2,3,4,5,6],
              time:new Date(due).toISOString().slice(11,16),policy:"merge"};
            db.db.prepare("INSERT INTO employee_checks VALUES('studio','studio-researcher',1,60,?,0,'')").run(now - 2 * hour);
            db.db.prepare("INSERT INTO report_schedules VALUES('studio','studio-researcher',1,'Scheduled',?,?)")
              .run(due,JSON.stringify(rule));
          }
          powerMonitor.emit("resume");
          server.resumeDuties();
          if (db.db.prepare("SELECT 1 FROM report_receipts").get() ||
              db.db.prepare("SELECT 1 FROM employee_checks WHERE checked>0").get())
            throw Error("Duties ran before manual resume");
          if (
            db.db.prepare("SELECT paused FROM duty_control WHERE id=1").get()?.paused !== 1 ||
            !paused ||
            (await win.webContents.executeJavaScript(
              "fetch('/api/portfolio').then(r=>r.status)",
            )) !== 423
          )
            throw Error("Pause failed");
          let prompts = 0, finish;
          const pending = inspectPause((options) => {
            if (options.defaultId !== 0 || options.cancelId !== 0)
              throw Error("Unsafe resume default");
            prompts++;
            return new Promise(resolve => { finish = resolve; });
          });
          await inspectPause(async () => { prompts++; return {response:1}; });
          powerMonitor.emit(event);
          finish({response:1});
          await pending;
          await inspectPause(async () => ({response:0}));
          let quitSelected = false;
          await inspectPause(async () => ({response:2}), () => { quitSelected = true; });
          if (!quitSelected || prompts !== 1 || !paused || pausePrompt ||
              db.db.prepare("SELECT paused FROM duty_control WHERE id=1").get()?.paused !== 1)
            throw Error("Stale, duplicate or canceled dialog resumed work");
          const loaded = new Promise((resolve) =>
            win.webContents.once("did-finish-load", resolve),
          );
          await inspectPause(async () => ({response:1}));
          if (event === "suspend") {
            const snapshot = () => db.db.prepare(
              "SELECT checked,report,due,(SELECT count(*) FROM report_receipts) AS receipts,(SELECT count(*) FROM work) AS runs FROM employee_checks WHERE office='studio' AND person='studio-researcher'"
            ).get();
            const first = snapshot();
            if (!first?.checked || !first.report.includes("2 missed checks combined") ||
                first.receipts !== 1 || first.runs !== 0 ||
                !db.db.prepare("SELECT report FROM report_receipts").get().report.includes("Combined 2 due dates"))
              throw Error("Manual resume missed local duties");
            server.resumeDuties();
            if (JSON.stringify(snapshot()) !== JSON.stringify(first))
              throw Error("Duplicate resume replayed local duties");
            console.log("Manual resume combined missed duties once without AI");
          }
          await loaded;
          submit({response:1});
          if (await priorDecision || !(await requestApproval("Offline approval state check", async () => ({response:1}))))
            throw Error("Approval crossed a pause boundary or new decision failed");
          if (
            db.db.prepare("SELECT paused FROM duty_control WHERE id=1").get()?.paused !== 0 ||
            (await win.webContents.executeJavaScript(
              "fetch('/api/portfolio').then(r=>r.status)",
            )) !== 200
          )
            throw Error("Resume failed");
        }
        console.log("Lock, sleep and manual resume passed");
        console.log("Expired subscription decision rejected after resume");
        console.log("Pause dialog defaults, duplicate and stale choices passed");
        // This session has a dedicated temporary profile and an in-memory Lab.
        const notebook = url + "workspace/studio/memory";
        for (const checkSaved of [false,true]) {
          await win.loadURL(notebook);
          const ok = await win.webContents.executeJavaScript(
            `(async()=>{
              for(let i=0;i<120;i++){
                const grid=document.querySelector("#company-notebook .knowledgeGrid");
                const split=grid?.querySelector('[role="separator"]');
                if(split && split.getBoundingClientRect().width){
                  const read=()=>Number(split.getAttribute("aria-valuenow"));
                  const press=key=>split.dispatchEvent(new KeyboardEvent("keydown",{key,bubbles:true}));
                  if(${checkSaved}){
                    const restored=read()===22;
                    press("Enter");
                    return restored && grid.scrollWidth<=grid.clientWidth+1;
                  }
                  press("Enter");
                  press("ArrowRight");
                  return true;
                }
                await new Promise(r=>setTimeout(r,75));
              }
              return false;
            })()`
          );
          if(!ok) throw Error("Notebook layout check failed");
        }
        console.log("Desktop notebook reload and saved separator passed");
        if (backgroundEnabled()) throw Error("Background mode must be opt-in");
        setBackground(true);
        win.close();
        await new Promise(resolve => setTimeout(resolve,100));
        if (quitting || win.isDestroyed() || win.isVisible() || !backgroundEnabled())
          throw Error("Background choice failed");
        setBackground(false);
        if (backgroundEnabled()) throw Error("Background mode still active");
        console.log("Background opt-in passed. Closing to drain.");
        win.close();
      } else if (!(paused && app.isPackaged && app.getLoginItemSettings().wasOpenedAtLogin)) show();
    })
    .catch((err) => {
      console.error(err);
      try {
        db?.db?.close();
      } catch {}
      try {
        releaseHost?.();
      } catch {}
      if (!smoke) dialog.showErrorBox("Agents Upstairs could not start", err.message);
      app.exit(1);
    });
}
