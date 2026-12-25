import { picks } from "../knowledge/editorial";
import { useEffect, useState } from "react";
import { ArrowUpRight, Search, FileUp, GitBranch } from "lucide-react";
import type { DirectoryEntry, SkillDirectory } from "../../server/extensions/directory";
import type { Office } from "../contracts";
import { api } from "../api";

const practice: DirectoryEntry[] = [
  {
    name: "Outline a brief",
    slug: "brief-outline",
    source: "sample/team-skills",
  },
  {
    name: "Check a source",
    slug: "source-check",
    source: "sample/team-skills",
  },
];
type Results = Awaited<ReturnType<SkillDirectory["search"]>>;
export function SkillDiscovery({
  office,
  person,
  sample,
  online,
  review,
}: {
  office: Office;
  person: { id: string; name: string };
  sample: boolean;
  online: boolean;
  review: (entry: DirectoryEntry | "file" | "repository") => void;
}) {
  const [query, search] = useState("");
  const [results, show] = useState<Results>();
  const [busy, lock] = useState(false);
  const [error, warn] = useState("");
  const [retryAt, hold] = useState(0);
  const [denied, deny] = useState(false);
  const paused = denied || retryAt > 0;
  useEffect(() => {
    if (!retryAt) return;
    let timer: number;
    function check() {
      const left = retryAt - Date.now();
      if (left <= 0) {
        hold(0);
        warn("");
      } else timer = window.setTimeout(check, Math.min(left, 2147483647));
    }
    check();
    return () => window.clearTimeout(timer);
  }, [retryAt]);
  const local = (sample ? practice : picks).filter((item) =>
    [item.name, item.slug, item.source]
      .join(" ")
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  async function find(curated: boolean) {
    if (!online || busy || paused) return;
    lock(true);
    warn("");
    show(undefined);
    try {
      const res = await api("/api/" + office + "/extensions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "discoverSkills",
          employee: person.id,
          confirm: true,
          query: curated ? "" : query,
          curated,
        }),
      });
      if (!res.ok) {
        if (res.status === 403) deny(true);
        const seconds = Number(res.headers.get("Retry-After"));
        if (seconds > 0 && Number.isFinite(seconds))
          hold(Math.min(8640000000000000, Date.now() + seconds * 1000));
        throw Error(await res.text());
      }
      const found: Results = await res.json();
      if (found.retryAt && found.retryAt > Date.now()) hold(found.retryAt);
      show(found);
    } catch (e) {
      warn(e instanceof Error ? e.message : "Search unavailable.");
    } finally {
      lock(false);
    }
  }
  function cards(items: DirectoryEntry[]) {
    return items.length ? (
      items.map((item) => (
        <button
          type="button"
          key={item.source + "/" + item.slug}
          disabled={busy}
          onClick={() => review(item)}
        >
          <span>
            <strong>{item.name}</strong>
            <small>
              {item.source} · {item.slug}
            </small>
          </span>
          <ArrowUpRight size={16} />
        </button>
      ))
    ) : (
      <small>No matches here. Try another keyword.</small>
    );
  }
  return (
    <details className="discoverSkills">
      <summary>Find skills for {person.name}</summary>
      <p>Search or import a skill, then review the exact instructions for {person.name}.</p>
      <label>
        <Search size={16} />
        <input
          type="search"
          maxLength={60}
          value={query}
          disabled={busy}
          aria-label="Search skill suggestions"
          placeholder={online ? "Search skills.sh by task or keyword" : "Search local skill suggestions"}
          onChange={(e) => {
            search(e.target.value);
            show(undefined);
            if (!paused) warn("");
          }}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || !online || query.trim().length < 2) return;
            e.preventDefault();
            void find(false);
          }}
        />
      </label>
      <strong>
        {sample ? "Offline practice" : "Agents Upstairs picks"} · Dec 14, 2026
      </strong>
      {cards(local)}
      {online ? (
        <>
          <strong>skills.sh</strong>
          <small>
            Search sends your keywords to skills.sh. Use public terms only.
            Leave out customer names, company details and secrets.
          </small>
          <div>
            <button
              type="button"
              disabled={paused || busy || query.trim().length < 2}
              onClick={() => void find(false)}
            >
              Search skills.sh
            </button>
            <button
              type="button"
              disabled={busy || paused}
              onClick={() => void find(true)}
            >
              Browse featured skills
            </button>
          </div>
          {busy && <small role="status">Searching…</small>}
          {error && <small role="alert">{error}</small>}
          {denied && (
            <small>
              Reopen this profile after the host updates its authorization.
            </small>
          )}
          {retryAt > 0 && (
            <small role="status">
              Search again after {new Date(retryAt).toLocaleString()}. No
              automatic retries.
            </small>
          )}
          {results && (
            <>
              <small>
                skills.sh · {results.cached ? "Cached" : "Checked"}{" "}
                {new Date(results.checked).toLocaleString()}
              </small>
              {cards(results.items)}
            </>
          )}
        </>
      ) : (
        sample ? <small>This preview stays offline.</small> : (
          <p>
            In-app search needs host authorization.{" "}
            <a href="https://skills.sh/" target="_blank" rel="noreferrer">
              Browse skills.sh
            </a>{" "}
            and paste a skill link under Public repository.
          </p>
        )
      )}
      <strong>Import for {person.name}</strong>
      <div>
        <button type="button" onClick={() => review("file")}>
          <FileUp size={16} /> Local file
        </button>
        <button type="button" onClick={() => review("repository")}>
          <GitBranch size={16} />
          {sample ? "Sample repository" : "Public repository"}
        </button>
      </div>
    </details>
  );
}
