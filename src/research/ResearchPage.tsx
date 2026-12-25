import { useState, useRef } from "react";
import { researchLink } from "./researchLink";
export function ResearchPage({
  blocked,
  person,
  turn,
  urls,
  send,
  busy,
}: {
  blocked?: string;
  person: string;
  turn: { id: string; question: string };
  urls: string[];
  send: (action: object) => Promise<unknown>;
  busy: boolean;
}) {
  const url = researchLink(turn.question, urls);
  const [notice, say] = useState("");
  const pending = useRef(false);
  if (!url) return null;
  return (
    <details className="inquiryPlan">
      <summary>Research this website</summary>
      <p>
        Read {url} once. The site sees this host’s IP. Agents Upstairs selects public
        text and shares it with Codex alongside your question and the manager’s
        role. Selected excerpts stay in this chat. No other chat history or
        saved notes.
      </p>
      <button
        type="button"
        className="messageAction"
        disabled={!!blocked || busy || pending.current}
        onClick={async () => {
          if (pending.current) return;
          pending.current = true;
          say("Reading the page and preparing a reply…");
          try {
            const result = await send({
              kind: "researchPage",
              message: turn.id,
              person,
              url,
              confirm: true,
            });
            say(
              result
                ? "Check the latest reply in this chat."
                : "Couldn’t confirm the result. Check chat before retrying.",
            );
          } catch (e) {
            say(e instanceof Error ? e.message : "Check chat before retrying.");
          } finally {
            pending.current = false;
          }
        }}
      >
        Read page and research · 1 run
      </button>
      <span role="status">
        {blocked ? " Check AI limits before starting research." : notice}
      </span>
    </details>
  );
}

export { ResearchReply } from "./ResearchReply";

export function ResearchInterruption({
  state,
  original,
  restore,
  disabled,
}: {
  state: string;
  original?: string;
  restore: (text: string) => void;
  disabled: boolean;
}) {
  const question = original?.trim();
  const status = state.trim() || "interrupted";

  return (
    <section aria-label="Web research interruption" data-state={status}>
      <p>
        Research stopped ({status}). Check usage before trying again. This
        request won’t retry automatically.
      </p>
      {question ? (
        <>
          <p>
            Restoring the question only fills the message box. Review it before
            sending.
          </p>
          <button
            type="button"
            className="messageAction"
            disabled={disabled}
            onClick={() => restore(question)}
          >
            Restore question for review
          </button>
        </>
      ) : null}
    </section>
  );
}
