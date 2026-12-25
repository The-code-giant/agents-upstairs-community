import { TemplateReview } from "../templates/TemplateReview";
import { DraftImport } from "../templates/DraftImport";
import type { Monitor } from "../../plugins/crm/duty";
import { useState, useEffect, useRef } from "react";
import { offices, type Office } from "../contracts";
import { api } from "../api";
import {
  ArrowUpRight,
  Plus,
  LayoutTemplate,
  Building2,
  UsersRound,
  ListChecks,
  ClipboardCheck,
  Pencil,
  RefreshCw,
  X,
  PenTool,
  Cloud,
  MapPin,
  Smartphone,
  Server,
} from "lucide-react";
export type Profile = {
  installedDraft?: { name: string; version: string; rollback: boolean };
  id: Office;
  monitor?: Monitor & { enabled: boolean };
  name: string;
  objective: string;
  people: number;
  pending: number;
  paused: number;
  reviews: number;
};
export function Portfolio({
  items,
  open,
  reload,
}: {
  items: Profile[];
  open: (o: Office, n: number) => void;
  reload: () => void;
}) {
  const [edit, select] = useState<Office>();
  const [mode, setMode] = useState<"create" | "template">();
  const [saving, save] = useState(false);
  const [message, warn] = useState("");
  const [error, fail] = useState("");
  const trigger = useRef<HTMLButtonElement | null>(null);
  const current = items.find((p) => p.id === edit);
  const total = (k: "pending" | "people" | "reviews") =>
    items.reduce((sum, p) => sum + p[k], 0);
  const stats = [
    { label: "Businesses", value: items.length, Icon: Building2 },
    { label: "Employees", value: total("people"), Icon: UsersRound },
    { label: "Decisions", value: total("pending"), Icon: ListChecks },
    {
      label: "Results to review",
      value: total("reviews"),
      Icon: ClipboardCheck,
    },
  ];
  function close() {
    if (saving) return;
    setMode(undefined);
    select(undefined);
    fail("");
    requestAnimationFrame(() => trigger.current?.focus());
  }
  function toggle(next: "create" | "template", button: HTMLButtonElement) {
    if (next === mode) return close();
    trigger.current = button;
    select(undefined);
    setMode(next);
    warn("");
    fail("");
  }
  useEffect(() => {
    if (!mode && !edit) return;
    const box = document.getElementById(
      mode === "template"
        ? "portfolioTemplate"
        : edit
          ? "portfolioEdit"
          : "portfolioCreate",
    );
    box
      ?.querySelector<HTMLElement>(mode === "template" ? "h2" : "input")
      ?.focus({ preventScroll: true });
    box?.scrollIntoView({ block: "start" });
  }, [mode, edit]);
  return (
    <div className="portfolioPage">
      <div className="portfolioHero">
        <h1>Business portfolio</h1>
        <p>Local workspaces · No automatic sends</p>
        <div className="portfolioTools">
          <button
            className="primary"
            aria-controls="portfolioCreate"
            aria-expanded={mode === "create"}
            disabled={saving}
            onClick={(e) => toggle("create", e.currentTarget)}
          >
            <Plus aria-hidden />
            Create a company
          </button>
          <button
            className="btn"
            aria-controls="portfolioTemplate"
            aria-expanded={mode === "template"}
            disabled={saving}
            onClick={(e) => toggle("template", e.currentTarget)}
          >
            <LayoutTemplate aria-hidden />
            Start from a company template
          </button>
        </div>
      </div>
      <div
        id="portfolioTemplate"
        hidden={mode !== "template"}
        onKeyDown={(e) => {
          if (
            e.key === "Escape" &&
            !e.defaultPrevented &&
            !document.querySelector("dialog[open]")
          )
            close();
        }}
      >
        <button
          className="btn closeTemplate"
          aria-label="Close template"
          onClick={close}
        >
          <X />
        </button>
        <DraftImport reload={reload} />
      </div>
      <section
        id="portfolioCreate"
        hidden={mode !== "create"}
        className="panel companyForm"
        onKeyDown={(e) => {
          if (e.key === "Escape") close();
        }}
      >
        <div className="top">
          <h2>New company</h2>
          <button className="subtle" disabled={saving} onClick={close}>
            <X />
            Cancel
          </button>
        </div>
        <p>
          Start with a manager, a researcher and private memory. Connections and
          automatic work stay off.
        </p>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (saving) return;
            const form = e.currentTarget;
            const template = Object.fromEntries(new FormData(form));
            if (
              items.some(
                (item) =>
                  item.name.trim().toLowerCase() ===
                  String(template.name).trim().toLowerCase(),
              )
            ) {
              fail("A company already uses this name. Choose another name.");
              form.querySelector("input")?.focus();
              return;
            }
            save(true);
            fail("");
            try {
              const res = await api("/api/portfolio", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ kind: "create", template }),
              });
              if (!res.ok) {
                fail("Check the company fields and choose a unique name.");
                return;
              }
              form.reset();
              reload();
              setMode(undefined);
              warn(template.name + " was created.");
              requestAnimationFrame(() => trigger.current?.focus());
            } catch {
              fail(
                "Couldn’t confirm creation. Reload the directory before trying again.",
              );
            } finally {
              save(false);
            }
          }}
        >
          {[
            ["name", "Business name", "Juniper Studio"],
            ["type", "Industry", "Interior design"],
            [
              "job",
              "Team objective",
              "Find commercial projects that fit our studio",
            ],
            ["employee", "First employee", "Maya Chen"],
            ["role", "Specialty", "Market research"],
            ["signal", "Evidence required", "Published project brief"],
            ["contact", "Identity requirement", "Verified company contact"],
          ].map(([key, label, hint]) => (
            <label key={key} className={key === "job" ? "wideField" : ""}>
              {label}
              <input
                name={key}
                placeholder={hint}
                required
                minLength={2}
                maxLength={key === "name" ? 42 : key === "job" ? 180 : 80}
                readOnly={saving}
              />
            </label>
          ))}
          {error && (
            <p className="wideField" role="alert">
              {error}
            </p>
          )}
          <button className="primary" disabled={saving}>
            {saving ? "Creating…" : "Create workspace"}
          </button>
        </form>
      </section>
      {message && (
        <p className="notice" role="status">
          {message}
        </p>
      )}
      {current && (
        <section
          className="panel companyForm"
          id="portfolioEdit"
          onKeyDown={(e) => {
            if (e.key === "Escape") close();
          }}
        >
          <div className="top">
            <h2>Workspace profile</h2>
            <button className="subtle" onClick={close}>
              Cancel
            </button>
          </div>
          <form
            key={current.id}
            onSubmit={async (e) => {
              e.preventDefault();
              const fd = new FormData(e.currentTarget);
              try {
                const res = await api("/api/portfolio", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    id: current.id,
                    name: fd.get("name"),
                    objective: fd.get("objective"),
                  }),
                });
                if (!res.ok) throw Error(await res.text());
                warn("");
                select(undefined);
                reload();
              } catch (e) {
                warn(String(e));
              }
            }}
          >
            <label>
              Company name
              <input
                required
                name="name"
                maxLength={42}
                defaultValue={current.name}
              />
            </label>
            <label>
              Operating objective
              <input
                required
                name="objective"
                maxLength={180}
                defaultValue={current.objective}
              />
            </label>
            <button className="primary">Save workspace</button>
          </form>
        </section>
      )}
      <dl className="portfolioMetrics">
        {stats.map(({ label, value, Icon }) => (
          <div key={label}>
            <dt>
              <Icon aria-hidden />
              {label}
            </dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <section className="panel portfolioDirectory">
        <div className="top">
          <h2>Companies</h2>
          <button className="subtle" onClick={reload}>
            <RefreshCw /> Reload
          </button>
        </div>
        {!items.length && (
          <p className="portfolioEmpty">
            Create a company or preview a template to get started.
          </p>
        )}
        <div className="businesses">
          {items.map((p) => (
            <article className={p.id} key={p.id}>
              <div className="glyph">
                {p.id === "studio" ? (
                  <PenTool />
                ) : p.id === "cloud" ? (
                  <Cloud />
                ) : p.id === "gateway" ? (
                  <Server />
                ) : p.id === "apps" ? (
                  <Smartphone />
                ) : (
                  <MapPin />
                )}
              </div>
              <div className="job receipt">
                <div>
                  <small>
                    {offices[p.id].type} · {p.people} employees
                  </small>
                  <h3 className="result">{p.name}</h3>
                </div>
                <button
                  className="subtle portfolioEdit"
                  title={"Edit " + p.name}
                  disabled={saving}
                  onClick={(e) => {
                    trigger.current = e.currentTarget;
                    setMode(undefined);
                    select(p.id);
                    warn("");
                  }}
                >
                  <Pencil aria-hidden />
                  Edit workspace
                </button>
              </div>
              <p className="result">{p.objective}</p>
              {p.installedDraft && (
                <TemplateReview
                  office={p.id}
                  name={p.name}
                  installed={p.installedDraft}
                  reload={reload}
                />
              )}
              {p.monitor && (
                <section className="livecrm">
                  <div className="job">
                    <strong>{p.monitor.name} · CRM</strong>
                    <span className="tag">
                      {!p.monitor.enabled
                        ? "Paused"
                        : Date.now() - p.monitor.checked > 2100000
                          ? "Check service"
                          : p.monitor.state}
                    </span>
                  </div>
                  <p>
                    {p.monitor.stats
                      ? p.monitor.stats.total +
                        " leads · " +
                        (Object.entries(p.monitor.stats.counts)
                          .map(([stage, count]) => stage + " " + count)
                          .join(" · ") || "No activity")
                      : "Waiting for first sync"}
                  </p>
                  <small>
                    Last successful read ·{" "}
                    {p.monitor.success
                      ? new Date(p.monitor.success).toLocaleString()
                      : "None"}
                  </small>
                  <p>
                    Read only · Codex analyzes changed totals. No names or
                    emails sent.
                  </p>
                  {!!p.monitor.priorities?.length && (
                    <details>
                      <summary>
                        Priority checks · {p.monitor.priorities.length}
                      </summary>
                      {p.monitor.priorities.map((t) => (
                        <p key={t.stage}>
                          <strong>
                            {t.stage} · {t.count}
                          </strong>{" "}
                          {t.action}
                        </p>
                      ))}
                    </details>
                  )}
                  {!!p.monitor.movement?.length && (
                    <details>
                      <summary>Recent pipeline changes</summary>
                      {p.monitor.movement.map((x) => (
                        <p key={x.at}>
                          {new Date(x.at).toLocaleString()} · First seen{" "}
                          {x.firstSeen} · No longer seen {x.removed}{" "}
                          {Object.entries(x.changes).map(
                            ([stage, n]) => " · " + stage + " (" + n + ")",
                          )}
                        </p>
                      ))}
                      <small>First seen includes imports.</small>
                    </details>
                  )}
                  {p.monitor.expires - Date.now() < 30 * 86400000 && (
                    <p>
                      Renew CRM access by{" "}
                      {new Date(p.monitor.expires).toLocaleDateString()}
                    </p>
                  )}
                  <button
                    className="btn"
                    onClick={async () => {
                      try {
                        const r = await api("/api/" + p.id + "/crew", {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({
                            kind: "setMonitoring",
                            enabled: !p.monitor?.enabled,
                          }),
                        });
                        if (!r.ok) throw Error("Unable to change monitoring");
                        reload();
                      } catch (e) {
                        warn(String(e));
                      }
                    }}
                  >
                    {p.monitor.enabled
                      ? "Pause monitoring"
                      : "Resume monitoring"}
                  </button>
                </section>
              )}
              <div className="actions">
                <button
                  className={p.pending ? "primary" : "btn"}
                  onClick={() => open(p.id, 6)}
                >
                  Decisions · {p.pending}
                  <ArrowUpRight />
                </button>
                <button className="btn" onClick={() => open(p.id, 4)}>
                  Runner · {p.reviews} to review
                </button>
                <button className="subtle" onClick={() => open(p.id, 3)}>
                  Team
                </button>
                {!!p.paused && <small>{p.paused} blocked jobs</small>}
              </div>
            </article>
          ))}
        </div>
      </section>
    </div>
  );
}
