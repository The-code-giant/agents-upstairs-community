import { createPortal } from "react-dom";
import { useLayoutEffect, useState, useRef, type ReactNode } from "react";
import {
  BookOpen,
  RefreshCw,
  ChevronDown,
  MessageCircle,
  ClipboardList,
  UserRound,
  Search,
} from "lucide-react";
import { Face } from "../office/Face";
import { FocusTasks, Processing, ProfileFacts } from "../team/FocusProfile";
import type { OfficeService } from "../../server/operations/officeService";
import type { Office } from "../contracts";
import { visitInbox, workspacePath } from "../app/routes";
import { requestsFor } from "../projects/ProjectRequests";
import "./inboxDesk.css";
function historyPush(url: string) {
  window.history.pushState(null, "", url);
  window.dispatchEvent(new PopStateEvent("popstate"));
}
type Desk = ReturnType<OfficeService["view"]>;
export function InboxDesk({
  office,
  desk,
  slot,
  person,
  open,
  busy,
  choose,
  children,
  select,
  brief,
  refresh,
}: {
  office: Office;
  desk: Desk;
  slot?: HTMLElement | null;
  person: Desk["people"][number];
  open: (n: number) => void;
  busy: boolean;
  choose: (id: string) => void;
  children: ReactNode;
  select: (token: string) => void;
  brief: () => void;
  refresh: () => void;
}) {
  const [panel, show] = useState("Chat"),
    [query, search] = useState("");
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const list = root.current?.querySelector<HTMLElement>(".wsList");
    if (!list) return;
    const center = () => {
      const chosen = list.querySelector<HTMLElement>("[aria-pressed=true]");
      if (chosen)
        list.scrollLeft +=
          chosen.getBoundingClientRect().left -
          list.getBoundingClientRect().left -
          (list.clientWidth - chosen.clientWidth) / 2;
    };
    const resize = new ResizeObserver(center);
    resize.observe(list);
    center();
    return () => resize.disconnect();
  }, [person.id, query]);
  const members = desk.people.filter((p) =>
    [p.name, p.specialty, p.role]
      .join(" ")
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  const seat = desk.seats.find((s) => s.name === person.name);
  const manager = desk.people.find((p) => p.name === seat?.lead);
  const status = person.availability.held
    ? "Paused"
    : desk.projects.some((p) => requestsFor(p, person.id))
      ? "Needs your input"
      : desk.projects.some((p) => p.actor === person.id && p.running)
        ? "Working"
        : "Available";
  const role =
    person.role === "Manager"
      ? "CEO"
      : person.specialty || person.role;
  function history() {
    show("Chat");
    requestAnimationFrame(() => {
      const el =
        root.current?.querySelector<HTMLDetailsElement>(".otherActions");
      if (el) {
        el.open = true;
        el.querySelector("summary")?.focus();
        el.scrollIntoView({ block: "nearest" });
      }
    });
  }
  return (
    <div ref={root} className="wsGrid inboxDesk" data-panel={panel}>
      {slot &&
        createPortal(
          <div className="viewBar inboxViews">
            <div role="group" aria-label="Office view">
              {["Living Office", "Focus", "Operations"].map((label, i) => (
                <button
                  key={label}
                  aria-pressed={i === 1}
                  onClick={() => {
                    const floor =
                      1 +
                      Math.floor(
                        desk.people.findIndex((p) => p.id === person.id) / 12,
                      );
                    const query = new URLSearchParams({
                      person: person.id,
                      panel: "chat",
                      floor: String(floor),
                      view: ["living", "focus", "operations"][i],
                    });
                    historyPush(workspacePath(office, 10) + "?" + query);
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>,
          slot,
        )}
      <div className="inboxRoster">
        <h1>Inbox</h1>
        {desk.people.length > 6 && (
          <label>
            <Search size={16} />
            <input
              aria-label="Find a teammate"
              value={query}
              onChange={(e) => search(e.target.value)}
              placeholder="Find a teammate"
              onKeyDown={(e) => {
                if (e.key === "Escape") search("");
              }}
            />
          </label>
        )}
        <div
          className="wsList"
          role="group"
          aria-label="Conversations"
          onKeyDown={(e) => {
            if (!["ArrowRight", "ArrowLeft"].includes(e.key)) return;
            const buttons = Array.from(
              e.currentTarget.querySelectorAll<HTMLButtonElement>(
                "button[aria-pressed]",
              ),
            );
            const i = buttons.indexOf(e.target as HTMLButtonElement);
            if (i >= 0) {
              e.preventDefault();
              buttons[
                (i + (e.key === "ArrowRight" ? 1 : -1) + buttons.length) %
                  buttons.length
              ].focus();
            }
          }}
        >
          {members.map((p) => (
            <button
              type="button"
              key={p.id}
              disabled={busy}
              aria-pressed={person.id === p.id}
              onClick={() => {
                search("");
                show("Chat");
                choose(p.id);
              }}
            >
              <Face index={p.portrait} />
              <span>
                {p.name}
                {desk.projects.some((x) => requestsFor(x, p.id)) && (
                  <small>Needs your decision</small>
                )}
              </span>
            </button>
          ))}
          {!members.length && <span>No matches</span>}
          {!!desk.former.length && (
            <details>
              <summary>Retired · {desk.former.length}</summary>
              {desk.former.map((p) => (
                <button key={p.id} onClick={() => visitInbox(office, p.id)}>
                  {p.name}
                  <small>{p.role} · Read only</small>
                </button>
              ))}
            </details>
          )}
        </div>
        <button
          className="inboxRefresh"
          aria-label="Reload"
          title="Reload inbox"
          disabled={busy}
          onClick={refresh}
        >
          <RefreshCw size={16} />
        </button>
      </div>
      <div className="inboxTabs" role="group" aria-label="Conversation panels">
        {[
          ["Profile", UserRound],
          ["Chat", MessageCircle],
          ["Tasks", ClipboardList],
        ].map(([title, Icon]) => (
          <button
            aria-label={String(title) + " panel"}
            key={String(title)}
            aria-pressed={panel === title}
            onClick={() => show(String(title))}
          >
            <Icon size={16} />
            {String(title)}
          </button>
        ))}
      </div>
      <div className="inboxBio" key={person.id}>
        <div className="inboxArt">
          <Face index={person.portrait} />
        </div>
        <div className="inboxFacts">
          <h2>{person.name}</h2>
          <p>
            {role}
            {seat?.department &&
              seat.department.toLowerCase() !== role.toLowerCase() &&
              " · " + seat.department}
          </p>
          {person.profile.pronouns && <p>{person.profile.pronouns}</p>}
          <p>
            Reports to{" "}
            {person.role === "Manager" ? (
              "you"
            ) : manager ? (
              <button
                className="inboxLead"
                disabled={busy}
                onClick={() => {
                  show("Chat");
                  choose(manager.id);
                }}
              >
                {manager.name}
              </button>
            ) : (
              seat?.lead || "Unassigned"
            )}
          </p>
          <span className="inboxAvailability" data-status={status}>
            {status}
          </span>
          <details className="inboxAbout">
            <summary>
              <BookOpen size={17} /> Overview <ChevronDown size={14} />
            </summary>
            <p>{person.profile.remit}</p>
            <strong>Communication style</strong>
            <p>{person.profile.voice}</p>
          </details>
          <ProfileFacts
            desk={desk}
            office={office}
            id={person.id}
            open={open}
          />
        </div>
      </div>
      <div className="inboxCenter">
        <div className="inboxPerson chatHeader">
          <Face index={person.portrait} />
          <div>
            <h2>{person.name}</h2>
            <small>
              You and {person.name}
              {person.profile.pronouns && " · " + person.profile.pronouns}
            </small>
          </div>
          <Processing office={office} desk={desk} id={person.id} />
        </div>
        {children}
      </div>
      <FocusTasks
        key={"work-" + person.id}
        desk={desk}
        office={office}
        id={person.id}
        brief={
          person.role === "Reviewer" || person.availability.held
            ? undefined
            : { start: brief, disabled: busy }
        }
        tasks={history}
        review={(_, token) => {
          show("Chat");
          select(token);
        }}
      />
    </div>
  );
}
