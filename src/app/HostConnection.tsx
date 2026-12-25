import { useEffect, useRef } from "react";
import { RefreshCw, Server } from "lucide-react";
import "./hostConnection.css";

export type HostIssueKind = "offline" | "timeout" | "server" | "network";

export interface HostStatus {
  unreachable: boolean;
  checking: boolean;
  stale?: boolean;
  lastContact: number | null;
  issue: HostIssueKind | null;
  statusCode: number | null;
}

export const HOST_REFRESH_INTERVAL_MS = 30_000;
export const HOST_STALE_AFTER_MS = 45_000;

export const initialHostStatus: HostStatus = {
  unreachable: false,
  checking: false,
  lastContact: null,
  issue: null,
  statusCode: null,
};

function formatContact(timestamp: number) {
  const date = new Date(timestamp);
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  return sameDay
    ? date.toLocaleTimeString([], {
        hour: "numeric",
        minute: "2-digit",
        second: "2-digit",
      })
    : date.toLocaleString([], {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      });
}

function issueTitle(issue: HostIssueKind | null, initial: boolean) {
  if (issue === "server") {
    return initial
      ? "Local Agents Upstairs host returned an error"
      : "Local host returned an error";
  }
  return initial
    ? "Can’t reach the local Agents Upstairs host"
    : "Local host unreachable";
}

function issueSummary(
  issue: HostIssueKind | null,
  statusCode: number | null,
  initial: boolean,
) {
  if (issue === "server") {
    const detail =
      statusCode !== null && statusCode >= 400
        ? `responded with HTTP ${statusCode}`
        : "returned an unexpected response";
    return initial
      ? `The local Agents Upstairs host ${detail} while loading your workspace directory.`
      : `The local host ${detail} while checking your workspace directory. Your current workspace and drafts stay intact.`;
  }
  if (initial) {
    if (issue === "offline")
      return "Your browser appears offline, so this page couldn’t reach the local host.";
    if (issue === "timeout")
      return "The local Agents Upstairs host didn’t respond in time.";
    return "No response from the local Agents Upstairs host.";
  }
  if (issue === "offline")
    return "Your browser appears offline, so the workspace directory couldn’t refresh. Your current workspace and drafts stay intact.";
  if (issue === "timeout")
    return "The local host timed out while checking the workspace directory. Your current workspace and drafts stay intact.";
  return "No response from the local host while checking the workspace directory. Your current workspace and drafts stay intact.";
}

function issueGuidance(issue: HostIssueKind | null) {
  if (issue === "server") {
    return "The host answered, but the portfolio check failed. Wait a moment or check the local host logs, then retry. Retrying only checks local contact—it won’t resend changes or run AI.";
  }
  return "Check that the computer hosting this workspace is awake and running Agents Upstairs, then retry. Retrying only checks the connection.";
}

export function HostConnection({
  status,
  initial = false,
  onRetry,
}: {
  status: HostStatus;
  initial?: boolean;
  onRetry: () => void;
}) {
  const retryButton = useRef<HTMLButtonElement>(null);
  const retried = useRef(false);

  useEffect(() => {
    if (status.checking || !retried.current) return;
    retried.current = false;
    if (
      status.unreachable &&
      (!document.activeElement ||
        document.activeElement === document.body ||
        document.activeElement === document.documentElement)
    ) {
      retryButton.current?.focus();
    }
  }, [status.checking, status.unreachable]);

  const checkingStale = status.stale && status.checking && !status.unreachable;
  if (!status.unreachable && !checkingStale) return null;

  const title = checkingStale
    ? "Reconnecting to the local host"
    : issueTitle(status.issue, initial);

  return (
    <section
      className={
        initial ? "hostRecovery hostRecoveryInitial" : "hostRecovery"
      }
      role={initial ? "alert" : "status"}
      aria-live={initial ? "assertive" : "polite"}
      aria-atomic="true"
      aria-busy={status.checking || undefined}
      aria-label="Local host connection status"
    >
      <div className="hostRecoveryBody">
        <span className="hostRecoveryIcon" aria-hidden="true">
          <Server size={18} />
        </span>
        <div className="hostRecoveryCopy">
          <strong className="hostRecoveryTitle">{title}</strong>
          <p className="hostRecoveryText">
            {checkingStale
              ? "You’re viewing the last loaded workspace. Checking for current status and results."
              : issueSummary(status.issue, status.statusCode, initial)}
          </p>
          <p className="hostRecoveryMeta">
            {status.lastContact !== null && (
              <>
                Last local contact{" "}
                <time dateTime={new Date(status.lastContact).toISOString()}>
                  {formatContact(status.lastContact)}
                </time>
                .{" "}
              </>
            )}
            {!checkingStale && issueGuidance(status.issue)}
          </p>
        </div>
      </div>
      <div className="hostRecoveryActions">
        <button
          ref={retryButton}
          type="button"
          className="hostRecoveryRetry"
          disabled={status.checking}
          onClick={() => {
            retried.current = true;
            onRetry();
          }}
        >
          <RefreshCw
            size={15}
            aria-hidden="true"
            className={status.checking ? "hostRecoverySpin" : undefined}
          />
          <span>
            {status.checking ? "Checking local host…" : "Retry connection"}
          </span>
        </button>
      </div>
    </section>
  );
}
