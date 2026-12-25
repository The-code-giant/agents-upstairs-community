import { matches } from "./permissionMatch";
import { useState } from "react";
import type { Permission } from "../../server/extensions/managerSkills";
export function ManagerPermission({
  item,
  people,
  permissions,
  busy,
  save,
  update,
  run,
}: {
  item: {
    id: string;
    title: string;
    revision: string;
    version: string;
    users: string[];
  };
  people: { id: string; name: string }[];
  permissions: Permission[];
  busy: boolean;
  save: (input: object) => Promise<any>;
  update: (library: any) => void;
  run: (fn: () => Promise<void>) => Promise<void>;
}) {
  const [recipient, select] = useState(""),
    [message, say] = useState(""),
    [error, warn] = useState("");
  const available = people.filter(
    (p) =>
      !item.users.includes(p.id) &&
      !permissions.some((x) => x.employee === p.id),
  );
  const person = available.find((p) => p.id === recipient);
  function act(token?: string) {
    say("");
    warn("");
    void run(async () => {
      try {
        const library = await save(
          token
            ? { op: "revoke", token }
            : {
                op: "allow",
                id: item.id,
                employee: recipient,
                pin: item.revision,
                confirm: true,
              },
        );
        select("");
        update(library);
        say(
          token
            ? "Approval withdrawn."
            : "Approved once. No access granted yet.",
        );
      } catch (e) {
        warn(
          e instanceof Error ? e.message : "Reload the library and try again.",
        );
      }
    });
  }
  return (
    <details className="managerPermission">
      <summary>Let the manager install this later</summary>
      <p>
        Approve version {item.version} for one named specialist. In Work, select
        this approval for a manager-led project. A matching assignment gives
        that person access until you revoke it.
      </p>
      {!matches(item, item.title) && (
        <small>
          Choose a more specific checklist title so the manager can match it to
          a task.
        </small>
      )}
      {permissions.map((x) => (
        <div key={x.token}>
          <strong>
            {people.find((p) => p.id === x.employee)?.name} · Pending
          </strong>{" "}
          <button
            type="button"
            disabled={busy}
            className="btn"
            onClick={() => act(x.token)}
          >
            Withdraw approval
          </button>
        </div>
      ))}
      {matches(item, item.title) &&
        (available.length ? (
          <>
            <label>
              Specialist for future access
              <select
                disabled={busy}
                value={person?.id ?? ""}
                onChange={(e) => {
                  select(e.target.value);
                  say("");
                  warn("");
                }}
              >
                <option value="">Select a specialist…</option>
                {available.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            {person && (
              <button
                className="btn"
                type="button"
                disabled={busy}
                onClick={() => act()}
              >
                Approve once for {person.name}
              </button>
            )}
          </>
        ) : (
          <small>No other specialists need approval.</small>
        ))}
      <small role="status">{message}</small>
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
