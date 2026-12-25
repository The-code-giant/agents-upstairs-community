import { useId, useState } from "react";
import { BookOpenCheck, CheckCircle2, RefreshCw } from "lucide-react";
import type { Registry } from "../../server/extensions/extensions";
import type { InstalledChecks } from "../../server/extensions/installedChecks";
import type { Office } from "../contracts";
import { api } from "../api";

type Library = ReturnType<Registry["list"]> & {
  checks: ReturnType<InstalledChecks["list"]>;
};
type Props = {
  office: Office;
  person: { id: string; name: string };
  disabled: boolean;
  refresh: () => Promise<unknown>;
};

export function EmployeeChecklists({
  office,
  person,
  disabled,
  refresh,
}: Props) {
  const id = useId();
  const [visible, show] = useState(false);
  const [library, update] = useState<Library>();
  const [review, choose] = useState("");
  const [busy, lock] = useState(false);
  const [error, warn] = useState("");
  const [notice, announce] = useState("");
  async function load(change?: object, message = "") {
    if (busy) return;
    lock(true);
    warn("");
    announce("");
    choose("");
    try {
      const response = await api(
        "/api/" + office + "/extensions",
        change
          ? {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(change),
            }
          : {},
      );
      if (!response.ok) throw Error(await response.text());
      const data: Library = await response.json();
      if (!Array.isArray(data.checks) || !Array.isArray(data.installed))
        throw Error("Reopen Team with the current office server.");
      update(data);
      announce(message);
      if (change) await refresh();
    } catch (e) {
      update(undefined);
      warn(
        e instanceof Error
          ? e.message
          : "Reload access to see current assignments.",
      );
    } finally {
      lock(false);
    }
  }
  const list = library?.installed.filter(
    (app) => app.spec.tool === "local_checklist",
  );
  const blocked = busy || disabled;
  return (
    <div className="employeeChecks">
      <button
        type="button"
        aria-expanded={visible}
        aria-controls={id}
        disabled={blocked}
        onClick={() => {
          show(!visible);
          if (!visible) {
            update(undefined);
            void load();
          }
        }}
      >
        <BookOpenCheck size={17} />
        {visible ? "Close checklist access" : "Manage checklist access"}
      </button>
      {visible && (
        <section id={id} aria-label="Checklist access" aria-busy={busy}>
          <header>
            <strong>Checklists for {person.name}</strong>
            <button
              type="button"
              aria-label="Reload checklist access"
              disabled={blocked}
              onClick={() => void load()}
            >
              <RefreshCw size={16} />
            </button>
          </header>
          {error && <p role="alert">{error}</p>}
          <div role="status">{busy ? "Checking access…" : notice}</div>
          {list?.length === 0 && (
            <p>Install a checklist in Extensions to share it here.</p>
          )}
          {list?.map((app) => {
            const { spec, hash, shareDigest } = app;
            const primary = app.employee === person.id;
            const grant = app.shares.find((s) => s.employee === person.id);
            const proof = library?.checks.find(
              (c) => c.id === spec.id && c.employee === person.id,
            );
            const target = {
              id: spec.id,
              employee: person.id,
              hash,
              shareDigest,
              confirm: true,
            };
            const reviewing = review === spec.id;
            return (
              <article key={spec.id} aria-label={spec.title}>
                <strong>{spec.title}</strong>
                <small>
                  Version {spec.version} ·{" "}
                  {primary
                    ? "Primary installation"
                    : (grant?.origin ??
                      (grant ? "Individual access" : "Not assigned"))}
                </small>
                {proof && (
                  <>
                    <b>
                      {proof.status === "Tested offline" && (
                        <CheckCircle2 size={15} />
                      )}
                      {proof.status}
                    </b>
                    <small>
                      Codex · {proof.model} · {proof.effort} effort
                    </small>
                    {proof.tested !== undefined && (
                      <small>
                        Last test · {new Date(proof.tested).toLocaleString()}
                      </small>
                    )}
                    <small>
                      {proof.lastUse
                        ? (proof.lastUse.kind === "read"
                            ? "Last tool read · "
                            : "Last checklist delivery · ") +
                          new Date(proof.lastUse.at).toLocaleString()
                        : "No use recorded for this grant"}
                    </small>
                    {proof.allowed && !reviewing && (
                      <>
                        <button
                          type="button"
                          disabled={blocked}
                          onClick={() =>
                            void load(
                              {
                                kind: "retestInstalled",
                                target: {
                                  id: spec.id,
                                  employee: person.id,
                                  revision: proof.revision,
                                },
                              },
                              "Sample check passed for " + person.name + ".",
                            )
                          }
                        >
                          Test offline
                        </button>
                        <small>
                          Sample data only. No AI calls or live reads.
                        </small>
                      </>
                    )}
                  </>
                )}
                {primary ? (
                  <p>
                    Manage this installation in Extensions. Removing it ends
                    access for everyone using it.
                  </p>
                ) : !grant && !app.enabled ? (
                  <p>
                    Check the installation in Extensions before assigning it.
                  </p>
                ) : reviewing ? (
                  <>
                    {grant ? (
                      <p>
                        Remove {person.name}’s access to this checklist? Other
                        employees keep their access. Work relying on this grant
                        may pause.
                      </p>
                    ) : (
                      <>
                        <p>
                          Share these instructions with {person.name}. This
                          grants no account access and starts no work.
                        </p>
                        <blockquote>{spec.skill}</blockquote>
                      </>
                    )}
                    <div>
                      <button
                        type="button"
                        disabled={blocked}
                        onClick={() => choose("")}
                      >
                        {grant ? "Keep access" : "Cancel"}
                      </button>
                      <button
                        type="button"
                        className="confirmAccess"
                        disabled={blocked}
                        onClick={() =>
                          void load(
                            {
                              ...target,
                              kind: grant ? "unshare" : "share",
                              nonce: grant?.nonce,
                            },
                            spec.title +
                              (grant ? " revoked for " : " assigned to ") +
                              person.name +
                              ".",
                          )
                        }
                      >
                        {grant ? "Revoke for " : "Assign to "}
                        {person.name}
                      </button>
                    </div>
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={blocked}
                    onClick={() => {
                      announce("");
                      choose(spec.id);
                    }}
                  >
                    {grant ? "Revoke access" : "Review assignment"}
                  </button>
                )}
              </article>
            );
          })}
        </section>
      )}
    </div>
  );
}
