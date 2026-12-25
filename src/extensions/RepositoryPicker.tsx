import { ExtensionTest } from "./ExtensionTest";
import { SkillRequirements, resourceLabel } from "./SkillRequirements";
import { editorialStarter } from "../knowledge/editorial";
import type { DirectoryEntry } from "../../server/extensions/directory";
import { useState, useRef, useImperativeHandle, type Ref } from "react";
import type { RepositorySkills, RepositoryPin } from "../../server/extensions/repository";
import { GitBranch } from "lucide-react";
type Scan = Awaited<ReturnType<RepositorySkills["scan"]>>;
type Preview = Awaited<ReturnType<RepositorySkills["preview"]>>;

function catalogTarget(value: string) {
  const cleaned = value
    .trim()
    .replace(/^(?:npx|pnpx|bunx)\s+skills\s+add\s+/i, "")
    .replace(/\s+--.*$/, "")
    .trim();
  const skillsSh =
    /^https?:\/\/(?:www\.)?skills\.sh\/([\w.-]+\/[\w.-]+)(?:\/([\w.-]+))?\/?(?:[?#].*)?$/i.exec(
      cleaned,
    );
  if (skillsSh) return { source: skillsSh[1], slug: skillsSh[2] ?? "" };
  const gh =
    /^https?:\/\/(?:www\.)?github\.com\/([\w.-]+\/[\w.-]+?)(?:\.git)?(?:\/(?:tree|blob)\/[^/]+(?:\/(.+))?)?\/?(?:[?#].*)?$/i.exec(
      cleaned,
    );
  if (gh) {
    const sub = gh[2]?.replace(/\/SKILL\.md$/i, "").split("/").filter(Boolean).at(-1) ?? "";
    return { source: gh[1].replace(/\.git$/i, ""), slug: sub };
  }
  return undefined;
}

type FilePin = RepositoryPin["files"][number];
function status(current?: FilePin, previous?: FilePin) {
  if (!current) return "Removed";
  if (!previous) return "Added";
  return current.hash === previous.hash &&
    current.mode === previous.mode &&
    current.size === previous.size
    ? "Unchanged"
    : "Changed";
}
function starter(p: Preview) {
  return (
    editorialStarter(p.source) ??
    (p.body.length > 900 ? p.suggestedChecklist : p.body)
  );
}
export type CheckUpdate = (source: RepositoryPin, hash: string) => void;
export function Provenance({
  source,
  before,
}: {
  source: RepositoryPin;
  before?: RepositoryPin;
}) {
  const paths = [
    ...new Set([...source.files, ...(before?.files ?? [])].map((f) => f.path)),
  ];
  const entries = paths
    .map((path) => {
      const current = source.files.find((f) => f.path === path);
      const prev = before?.files.find((f) => f.path === path);
      return {
        path,
        current,
        prev,
        state: before ? status(current, prev) : "",
      };
    })
    .sort(
      (a, b) =>
        Number(a.state === "Unchanged") - Number(b.state === "Unchanged"),
    );
  const changes = entries.filter((e) => e.state !== "Unchanged").length;
  return (
    <div className="skillSource">
      {before && (
        <div className="revisionSummary">
          <strong>
            {changes} {changes === 1 ? "file" : "files"} changed
          </strong>
          <span>
            {entries.find((e) => e.path === source.path)?.state === "Unchanged"
              ? "SKILL.md is unchanged. Only supporting files changed."
              : "SKILL.md changed. Review the original before approving."}
          </span>
          <small>
            {before.commit.slice(0, 12)} → {source.commit.slice(0, 12)}
          </small>
        </div>
      )}
      <strong>
        {source.repository} · {source.path}
      </strong>
      <details className="repoHashes">
        <summary>
          Revision {source.commit.slice(0, 12)} · View fingerprints
        </summary>
        <small>Commit {source.commit}</small>
        <small>Folder SHA-256 · {source.digest}</small>
      </details>
      {entries.map(({ path, current, prev, state: status }) => {
        return (
          <details key={path}>
            <summary>
              {status && status + " · "}
              {resourceLabel(path, source.path)} · {path} ·{" "}
              {(current ?? prev)!.size} bytes
            </summary>
            <small>SHA-256 · {(current ?? prev)!.hash}</small>
            {prev && current && current.hash !== prev.hash && (
              <small>Previous · {prev.hash}</small>
            )}
          </details>
        );
      })}
    </div>
  );
}

export function RepositoryPicker({
  sample,
  suggestion,
  employee,
  busy,
  run,
  request,
  installed,
  updateRef,
  employeeName,
}: {
  employeeName: (id: string) => string;
  updateRef: Ref<CheckUpdate>;
  sample: boolean;
  suggestion?: DirectoryEntry;
  employee: { id: string; name: string };
  busy: boolean;
  run: (fn: () => Promise<void>) => Promise<void>;
  request: (data: object) => Promise<any>;
  installed: () => Promise<void>;
}) {
  const [repo, setRepo] = useState(
    sample ? "sample/team-skills" : (suggestion?.source ?? ""),
  );
  const picker = useRef<HTMLDetailsElement>(null);
  const [index, list] = useState<Scan>();
  const [preview, show] = useState<Preview>();
  const [query, filter] = useState("");
  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);
  const [batchConfirmed, setBatchConfirmed] = useState(false);
  const [batchSummary, setBatchSummary] = useState("");
  const [text, edit] = useState("");
  const [confirmed, confirm] = useState(false);
  const [problem, warn] = useState("");
  const catalogSkill = catalogTarget(repo);
  const directSkill = catalogSkill?.slug ? catalogSkill : undefined;
  const suggestionSlug = suggestion?.source === repo ? suggestion.slug : "";
  const proposed = preview && starter(preview);
  function stage(next: Preview) {
    edit(next.priorText ?? starter(next) ?? "");
    confirm(false);
    show(next);
  }
  function replaceText(value: string) {
    if (
      preview &&
      text !== preview.priorText &&
      text !== proposed &&
      text.trim() &&
      !window.confirm("Replace your unsaved checklist edits?")
    )
      return;
    edit(value);
    confirm(false);
  }
  useImperativeHandle(updateRef, () => (source, hash) => {
    if (
      busy ||
      (preview &&
        !window.confirm(
          "Close the current skill preview and discard any unsaved edits?",
        ))
    )
      return;
    const root = picker.current;
    if (!root) return;
    root.open = true;
    root.querySelector("summary")?.focus({ preventScroll: true });
    root.scrollIntoView({ block: "start" });
    setRepo(source.repository);
    show(undefined);
    list(undefined);
    filter("");
    confirm(false);
    attempt(async () => {
      const found: Scan = await request({
        kind: "repoScan",
        repository: source.repository,
      });
      if (!found.paths.includes(source.path))
        throw Error(
          "The installed folder was not found. Your current version is unchanged.",
        );
      const next: Preview = await request({
        kind: "repoPreview",
        token: found.token,
        path: source.path,
        employee: employee.id,
      });
      if (
        !next.before ||
        next.hash !== hash ||
        next.before.digest !== source.digest
      )
        throw Error(
          "The installation changed. Reload Extensions before reviewing.",
        );
      stage(next);
    });
  });
  const paths =
    index?.paths.filter((p) =>
      p.toLowerCase().includes(query.trim().toLowerCase()),
    ) ?? [];
  function attempt(fn: () => Promise<void>) {
    warn("");
    void run(async () => {
      try {
        await fn();
      } catch (e) {
        warn(e instanceof Error ? e.message : "Try again.");
      }
    });
  }
  return (
    <details
      ref={picker}
      className="repoPicker"
      open={suggestion ? true : undefined}
    >
      <summary>
        <GitBranch size={16} /> Import from a repository
      </summary>
      {!preview && (
        <>
          <p>
            {sample
              ? "Offline example. Explore two sample skills without contacting GitHub."
              : "Public GitHub only. Listing sends the repository name to GitHub. Preview fetches the selected folder by file ID. No company data, credentials or analytics are sent."}
          </p>
          {suggestion && repo === suggestion.source && (
            <p>
              <strong>
                {suggestion.name} for {employee.name}
              </strong>
              <br />
              Look for {suggestion.slug}/SKILL.md. Check the source before
              importing.
            </p>
          )}
          <label>
            GitHub repository
            <input
              value={repo}
              placeholder="owner/repository, GitHub URL, skills.sh link, or npx skills add …"
              readOnly={sample}
              disabled={busy}
              onChange={(e) => {
                setRepo(e.target.value);
                list(undefined);
                show(undefined);
                setSelectedPaths([]);
                setBatchConfirmed(false);
                setBatchSummary("");
                warn("");
              }}
            />
          </label>
          <button
            className="btn"
            disabled={busy || !repo.trim()}
            onClick={() =>
              attempt(async () => {
                show(undefined);
                list(undefined);
                setSelectedPaths([]);
                setBatchConfirmed(false);
                setBatchSummary("");
                const found: Scan = await request({
                  kind: "repoScan",
                  repository: catalogSkill?.source ?? repo.trim(),
                });
                const directSlug = directSkill?.slug ?? found.slug ?? "";
                const filterSlug = directSlug || suggestionSlug;
                const exact = directSlug
                  ? found.paths.filter(
                      (path) =>
                        path.split("/").at(-2)?.toLowerCase() ===
                        directSlug.toLowerCase(),
                    )
                  : [];
                filter(
                  filterSlug &&
                    found.paths.some((p) =>
                      p.toLowerCase().includes(filterSlug.toLowerCase()),
                    )
                    ? filterSlug
                    : "",
                );
                list(found);
                if (exact.length === 1) {
                  const next: Preview = await request({
                    kind: "repoPreview",
                    token: found.token,
                    path: exact[0],
                    employee: employee.id,
                  });
                  stage(next);
                }
              })
            }
          >
            {directSkill ? "Preview skill" : "List skills"}
          </button>
        </>
      )}
      {index && !preview && (
        <>
          <p>
            {index.paths.length} available · {index.commit.slice(0, 12)}
          </p>
          {(index.paths.length > 5 || !!query) && (
            <input
              value={query}
              aria-label="Filter skill folders"
              placeholder="Find a skill"
              onChange={(e) => filter(e.target.value)}
            />
          )}
          <div className="repoBatchBar">
            <button
              type="button"
              className="btn"
              disabled={busy || !paths.length}
              onClick={() => {
                setSelectedPaths(paths.slice(0, 16));
                setBatchConfirmed(false);
                setBatchSummary("");
              }}
            >
              Select visible (max 16)
            </button>
            {selectedPaths.length > 0 && (
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => {
                  setSelectedPaths([]);
                  setBatchConfirmed(false);
                }}
              >
                Clear ({selectedPaths.length})
              </button>
            )}
          </div>
          <div className="repoChoices">
            {paths.map((path) => {
              const checked = selectedPaths.includes(path);
              return (
                <div className="repoChoiceRow" key={path}>
                  <input
                    type="checkbox"
                    aria-label={"Select " + path}
                    checked={checked}
                    disabled={
                      busy || (!checked && selectedPaths.length >= 16)
                    }
                    onChange={(e) => {
                      const on = e.target.checked;
                      setSelectedPaths((prev) =>
                        on
                          ? prev.includes(path)
                            ? prev
                            : [...prev, path].slice(0, 16)
                          : prev.filter((p) => p !== path),
                      );
                      setBatchConfirmed(false);
                    }}
                  />
                  <button
                    className="btn"
                    disabled={busy}
                    onClick={() =>
                      attempt(async () => {
                        const next: Preview = await request({
                          kind: "repoPreview",
                          token: index.token,
                          path,
                          employee: employee.id,
                        });
                        stage(next);
                      })
                    }
                  >
                    {path}
                  </button>
                </div>
              );
            })}
          </div>
          {selectedPaths.length > 0 && (
            <div className="repoBatchInstall">
              <label className="repoConsent">
                <input
                  type="checkbox"
                  checked={batchConfirmed}
                  disabled={busy}
                  onChange={(e) => setBatchConfirmed(e.target.checked)}
                />
                I reviewed {index.repository} and approve installing{" "}
                {selectedPaths.length}{" "}
                {selectedPaths.length === 1 ? "skill" : "skills"} (distilled to
                local checklists) for {employee.name}.
              </label>
              <button
                type="button"
                className="btn primary"
                disabled={busy || !batchConfirmed}
                onClick={() =>
                  attempt(async () => {
                    const res = await request({
                      kind: "repoInstallBatch",
                      token: index.token,
                      paths: selectedPaths,
                      employee: employee.id,
                      confirm: true,
                    });
                    const b = res?.batchResult as
                      | {
                          installed: string[];
                          skipped: string[];
                          failed: { path: string; reason: string }[];
                        }
                      | undefined;
                    const parts: string[] = [];
                    if (b?.installed.length)
                      parts.push(
                        `Installed ${b.installed.length} for ${employee.name}`,
                      );
                    if (b?.skipped.length)
                      parts.push(`${b.skipped.length} already installed`);
                    if (b?.failed.length)
                      parts.push(
                        `${b.failed.length} skipped (${b.failed[0].reason})`,
                      );
                    setBatchSummary(parts.join(" · ") || "Done.");
                    setSelectedPaths([]);
                    setBatchConfirmed(false);
                    await installed();
                  })
                }
              >
                Install {selectedPaths.length}{" "}
                {selectedPaths.length === 1 ? "skill" : "skills"} for{" "}
                {employee.name}
              </button>
            </div>
          )}
          {batchSummary && <p role="status">{batchSummary}</p>}
          {!paths.length && (
            <small>No matching skills. Try a different name.</small>
          )}
        </>
      )}
      {preview && (
        <>
          <h3>{preview.title}</h3>
          <p>
            For {employee.name} · {preview.source.files.length} files checked ·
            Unverified publisher
          </p>
          <div className="revisionGrid">
            <Provenance source={preview.source} before={preview.before} />
            {preview.details && <SkillRequirements info={preview.details} />}
          </div>
          <details
            open={
              preview.body.length > 900 && !editorialStarter(preview.source)
            }
          >
            <summary>Read original SKILL.md</summary>
            <pre>{preview.markdown}</pre>
          </details>
          {preview.before && (
            <>
              {preview.shares > 0 && (
                <p className="revisionWarning">
                  Updating removes {preview.shares} additional{" "}
                  {preview.shares === 1 ? "assignment" : "assignments"}.{" "}
                  {preview.affected.map(employeeName).join(", ")} will need
                  access again after review.
                </p>
              )}
              {preview.priorDescription !== preview.description && (
                <p>
                  Task matching will use “{preview.description}”.{" "}
                  {preview.priorDescription
                    ? "Previous description was “" +
                      preview.priorDescription +
                      "”."
                    : "Previous description unavailable."}
                </p>
              )}
              <details>
                <summary>Previously approved checklist</summary>
                <pre>{preview.priorText}</pre>
              </details>
            </>
          )}
          <p>
            Only the checklist below can be used in work you approve. Helpers
            and scripts never run. Remove instructions that need files, tools or
            private information.
          </p>
          {preview.before && (
            <div className="revisionChoices">
              <strong>
                {text === preview.priorText
                  ? "Keeping your approved checklist"
                  : "Your checklist will change"}
              </strong>
              <div className="actions">
                <button
                  className="btn"
                  disabled={busy || !proposed || text === proposed}
                  onClick={() => proposed && replaceText(proposed)}
                >
                  {preview.body.length > 900 && proposed
                    ? "Use Agents Upstairs starter"
                    : "Use publisher text"}
                </button>
                <button
                  className="btn"
                  disabled={busy || text === preview.priorText}
                  onClick={() => replaceText(preview.priorText ?? "")}
                >
                  Restore approved text
                </button>
              </div>
            </div>
          )}
          {preview.body.length > 900 && (
            <p>
              {editorialStarter(preview.source)
                ? "Agents Upstairs supplied an editable starter for this revision. Compare it with the original before approving."
                : "Auto-distilled to a concise checklist (up to 900 characters) from SKILL.md. Edit anything you want before approving."}
            </p>
          )}
          <label>
            Checklist for {employee.name}
            <textarea
              rows={4}
              maxLength={900}
              value={text}
              disabled={busy}
              onChange={(e) => {
                edit(e.target.value);
                confirm(false);
              }}
            />
          </label>
          <label className="repoConsent">
            <input
              type="checkbox"
              checked={confirmed}
              disabled={busy}
              onChange={(e) => confirm(e.target.checked)}
            />
            I reviewed this source and the exact checklist.
          </label>
          <div className="actions">
            <ExtensionTest
              key={JSON.stringify([preview.token, employee.id, text])}
              name={employee.name}
              change={{ kind: preview.before ? "upgrade" : "install" }}
              consent={confirmed}
              actionLabel={
                preview.before
                  ? "Update checklist for "
                  : "Install checklist for "
              }
              disabled={!text.trim()}
              busy={busy}
              test={() =>
                request({
                  kind: "repoTrial",
                  token: preview.token,
                  employee: employee.id,
                  checklist: text,
                })
              }
              approve={(ticket, onFailure) =>
                run(async () => {
                  try {
                    await request({
                      kind: "repoApprove",
                      token: preview.token,
                      employee: employee.id,
                      checklist: text,
                      confirm: true,
                      ticket,
                    });
                    show(undefined);
                    list(undefined);
                    await installed();
                  } catch (error) {
                    onFailure(
                      error instanceof Error ? error.message : "Preview again.",
                    );
                  }
                })
              }
            />
            <button
              className="btn"
              disabled={busy}
              onClick={() => {
                if (
                  text !== (preview.priorText ?? proposed ?? "") &&
                  !window.confirm("Discard unsaved checklist edits?")
                )
                  return;
                show(undefined);
                warn("");
              }}
            >
              {index ? "Back to skills" : "Close update"}
            </button>
          </div>
        </>
      )}
      {busy && <small role="status">Checking…</small>}
      {problem && <p role="alert">{problem}</p>}
    </details>
  );
}
