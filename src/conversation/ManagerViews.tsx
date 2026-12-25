import { MessagesSquare, ListChecks, RefreshCw, Workflow } from "lucide-react";
import { managerSection, visitManager } from "../app/routes";
import "./managerViews.css";

export function ManagerViews({
  office,
  busy,
  reload,
  showWorkflows = true,
}: {
  office: string;
  busy: boolean;
  reload: () => void;
  showWorkflows?: boolean;
}) {
  const active = managerSection();
  const tabs = showWorkflows
    ? ([
        ["chat", "Chat", MessagesSquare],
        ["tasks", "Tasks & team", ListChecks],
        ["workflows", "Workflows", Workflow],
      ] as const)
    : ([
        ["chat", "Chat", MessagesSquare],
        ["tasks", "Tasks & team", ListChecks],
      ] as const);
  return (
    <div role="group" aria-label="CEO views" className="managerViews">
      <h1 className="managerTitle">CEO</h1>
      {tabs.map(([id, label, Icon]) => (
        <button
          type="button"
          key={id}
          aria-pressed={
            active === id || (!showWorkflows && active === "workflows" && id === "chat")
          }
          onClick={() => visitManager(office, id)}
        >
          <Icon size={16} aria-hidden />
          {label}
        </button>
      ))}
      <button
        className="managerReload"
        aria-label="Reload"
        title="Reload"
        disabled={busy}
        onClick={reload}
      >
        <RefreshCw size={16} />
      </button>
    </div>
  );
}
