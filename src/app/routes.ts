import type { Office } from "../contracts.ts";

export const destinations = [
  ["lab", "Simulation lab"],
  ["history", "Run history"],
  ["memory", "Company memory"],
  ["team", "Team"],
  ["runner", "Runner"],
  ["extensions", "Extensions"],
  ["decisions", "Decisions"],
  ["portfolio", "Portfolio"],
  ["progress", "Progress"],
  ["manager", "CEO"],
  ["office", "Headquarters"],
  ["inbox", "Inbox"],
  ["work", "Work"],
  ["sales","Sales"],
  ["prospect-lists","Prospect lists"],
  ["discovery","Discovery"],
  ["automations", "Automations"],
  ["usage", "AI usage"],
  ["tools", "Tools"],
  ["apps", "Apps"],
] as const;

export type AppsTab = "overview" | "crm" | "files";

export function readAppsQuery(): { app?: string; tab: AppsTab } {
  const params = new URLSearchParams(location.search);
  const app = params.get("app")?.trim() || undefined;
  if (app) return { app, tab: "overview" };
  const tab = params.get("tab");
  if (tab === "crm" || tab === "files") return { tab };
  return { tab: "overview" };
}

export function visitApps(
  office: Office,
  opts?: { app?: string; tab?: AppsTab },
): void {
  const params = new URLSearchParams();
  if (opts?.app) {
    params.set("app", opts.app);
  } else if (opts?.tab && opts.tab !== "overview") {
    params.set("tab", opts.tab);
  }
  const qs = params.toString();
  const path = workspacePath(office, 19) + (qs ? "?" + qs : "");
  if (location.pathname + location.search !== path) {
    history.pushState(null, "", path);
  }
  window.dispatchEvent(new PopStateEvent("popstate"));
  window.scrollTo(0, 0);
}

export function visitInbox(office: Office, person: string) {
  history.pushState(null, "", workspacePath(office, 11) + "?" + new URLSearchParams({ person }));
  window.dispatchEvent(new PopStateEvent("popstate"));
}

export function visitProject(office: Office, projectId: string): void {
  const path =
    workspacePath(office, 12) +
    "?" +
    new URLSearchParams({ project: projectId });
  history.pushState(null, "", path);
  window.dispatchEvent(new PopStateEvent("popstate"));
  window.scrollTo(0, 0);
}

export const profileSections = ["skills","find-skills","heartbeat","settings","access","reports"] as const;
export type ProfileSection = typeof profileSections[number];
export function visitProfile(office: Office, person: string, section?:ProfileSection) {
  const params=new URLSearchParams({person});
  if(section)params.set("section",section);
  history.pushState(null, "", workspacePath(office, 3) + "?" + params);
  window.dispatchEvent(new PopStateEvent("popstate"));
}

export function workspacePath(id: Office, page: number) {
  return "/workspace/" + id + "/" + destinations[page][0];
}

export function parsePath(path: string) {
  const match = /^\/workspace\/([a-z][a-z0-9]{0,31})\/([a-z-]+)\/?$/.exec(path);
  if (!match) return;
  const page = destinations.findIndex(([slug]) => slug === match[2]);
  if (page >= 0) return { id: match[1] as Office, page, explicit: true };
}

// Capture the actual default before a new preference changes what Back would show.
export function visitDesk(previous: string, next: string) {
  if (next === previous) return;
  history.replaceState(null, "", location.pathname + "?" + previous);
  history.pushState(null, "", location.pathname + "?" + next);
  window.dispatchEvent(new PopStateEvent("popstate"));
}

export function readRoute() {
  const slug = location.hash === "#canvas" ? "team" : location.hash.slice(1);
  const page = destinations.findIndex(([key]) => key === slug);
  const current = parsePath(location.pathname);
  if (current) return {
    ...current,
    page: page < 0 ? current.page : page,
    normalize: Boolean(location.hash) || location.pathname.endsWith("/"),
  };
  return {
    normalize: true,
    id: "studio" as Office, page: page < 0 ? 7 : page, explicit: false,
  };
}

export function managerSection() {
  const view = new URLSearchParams(location.search).get("view");
  return view === "tasks" || view === "workflows" ? view : "chat";
}
export function visitManager(office:string, view: "chat" | "tasks" | "workflows") {
  const path = workspacePath(office as Office,9) + (view==="chat" ? "" : "?view="+view);
  if (location.pathname + location.search === path) return;
  history.pushState(null,"",path);
  window.dispatchEvent(new PopStateEvent("popstate"));
  window.scrollTo(0,0);
}
