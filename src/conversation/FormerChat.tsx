import { visitManager } from "../app/routes";
import { useEffect, useState, useRef } from "react";
import { Archive, ArrowUpRight, ChevronUp } from "lucide-react";
import type { formerChat } from "../../server/conversation/formerChat";
import type { OfficeService } from "../../server/operations/officeService";
import type { Office } from "../contracts";
import { api } from "../api";
import { Face } from "../office/Face";
import { visitWork } from "../projects/workLinks";
import { useConversation } from "./Conversation";
import "./formerChat.css";

type Page = ReturnType<typeof formerChat>;
type Person = ReturnType<OfficeService["view"]>["former"][number];

export function FormerChat({
  office,
  person,
  open,
  leave,
}: {
  office: Office;
  person: Person;
  open: (n: number) => void;
  leave: () => void;
}) {
  const [page, set] = useState<Page>();
  const [error, warn] = useState(false);
  const [loading, lock] = useState(true);
  const pending = useRef<AbortController | undefined>(undefined);
  const chat = useConversation();
  const draft = chat.drafts[person.id];
  async function load(before?: string) {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    lock(true);
    warn(false);
    try {
      const res = await api("/api/" + office + "/desk", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "formerChat", person: person.id, before }),
        signal: controller.signal,
      });
      if (!res.ok) throw Error();
      const next: Page = await res.json();
      if (controller.signal.aborted) return;
      set((old) =>
        before && old
          ? { ...next, messages: [...next.messages, ...old.messages] }
          : next,
      );
    } catch {
      if (!controller.signal.aborted) warn(true);
    } finally {
      if (!controller.signal.aborted) lock(false);
    }
  }
  useEffect(() => {
    void load();
    return () => pending.current?.abort();
  }, [office, person.id]);
  return (
    <section className="formerChat" aria-label="Archived conversation">
      <div className="formerProfile">
        <div className="formerHeading">
          <Face index={person.portrait} />
          <div>
            <small>
              <Archive size={14} /> Retired · Read only
            </small>
            <h2>{person.name}</h2>
            <span>{person.role}</span>
          </div>
          <button onClick={leave}>Active inbox</button>
        </div>
        <p>
          This conversation is closed. Reassigning work does not share these
          messages.
        </p>
        {draft && (
          <details>
            <summary>Unsent draft · copy only</summary>
            <p>{draft}</p>
          </details>
        )}
        {page &&
          page.projects.length + page.goals.length + page.missions.length >
            0 && (
            <div
              className="formerHandoffs"
              role="region"
              aria-label="Unfinished work"
            >
              <h3>Who takes over?</h3>
              <p>
                Choose a replacement or review the next step. Access stays with
                each person.
              </p>
              {page.projects.map((item) => (
                <button
                  key={item.id}
                  onClick={() => visitWork(office, item.id)}
                >
                  <span>
                    {item.goal}
                    <small>{item.choice}</small>
                  </span>
                  <ArrowUpRight size={16} />
                </button>
              ))}
              {page.goals.map((title, i) => (
                <button key={"g" + i} onClick={() => open(12)}>
                  <span>
                    {title}
                    <small>Work → Company goals · Choose an owner</small>
                  </span>
                  <ArrowUpRight size={16} />
                </button>
              ))}
              {page.missions.map((title, i) => (
                <button key={"m" + i} onClick={() => visitManager(office,"workflows")}>
                  <span>
                    {title}
                    <small>
                      Manager → Workflows · Review
                      assignment
                    </small>
                  </span>
                  <ArrowUpRight size={16} />
                </button>
              ))}
            </div>
          )}
      </div>
      <div className="formerHistory">
        <h3>Direct messages</h3>
        {loading && <p role="status">Loading messages…</p>}
        {error ? (
          <div role="alert">
            Couldn’t load these messages.{" "}
            <button onClick={() => load(page?.before)}>Try again</button>
          </div>
        ) : (
          page?.before && (
            <button disabled={loading} onClick={() => load(page.before)}>
              <ChevronUp size={14} /> Earlier messages
            </button>
          )
        )}
        {page?.messages.length === 0 && <p>No direct messages were saved.</p>}
        {page?.messages.map((m) => (
          <article key={m.id}>
            <small>You · {new Date(m.at).toLocaleString()}</small>
            <p>{m.question}</p>
            <small>{person.name}</small>
            <p>{m.reply ?? "No reply recorded"}</p>
          </article>
        ))}
      </div>
    </section>
  );
}
