import {usePanelWidths} from "../app/PanelWidths";
import { ScoreCard } from "../conversation/AnswerComparison";
import { useState, useEffect, useRef } from "react";
import {
  BookOpen,
  FileText,
  ArrowRight,
  Check,
  Repeat2,
  ShieldOff,
  X,
} from "lucide-react";
import { api } from "../api";
import { Face } from "../office/Face";
import { RelationshipMap } from "./KnowledgeViews";
import type { lessonExample } from "../../server/knowledge/lessonExample";
type Example = Awaited<ReturnType<typeof lessonExample>>;
const steps = [
  "Review correction",
  "Check scope",
  "See reuse",
  "Verify withdrawal",
];
export function LessonExample({ exit }: { exit: () => void }) {
  const panels=usePanelWidths();
  const [data, set] = useState<Example>();
  const [graph, setGraph] = useState(true);
  const [jump, navigate] = useState<{ target: string }>();
  const [step, move] = useState(0);
  const [failed, fail] = useState(false);
  const [retry, bump] = useState(0);
  const relationships = useRef<HTMLDivElement>(null);
  const reader = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const c = new AbortController();
    fail(false);
    void api("/api/lesson-example", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "practice" }),
      signal: c.signal,
    })
      .then(async (r) => {
        if (!r.ok) throw Error();
        const d = await r.json();
        if (!c.signal.aborted) set(d);
      })
      .catch(() => {
        if (!c.signal.aborted) fail(true);
      });
    return () => c.abort();
  }, [retry]);
  useEffect(() => {
    const el = reader.current;
    const target =
      jump &&
      el?.querySelector<HTMLElement>('[data-evidence="' + jump.target + '"]');
    if (target) {
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: "center" });
      return;
    }
    el?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [step, data, failed, jump]);
  function visit(i: number, target?: string) {
    navigate(target ? { target } : undefined);
    move(i);
  }
  const links = data
    ? [
        {
          target: "source",
          step: 0,
          title: data.task,
          caption: "Source",
          icon: <FileText />,
        },
        {
          target: "correction",
          step: 0,
          title: "Full months",
          caption: "Correction",
          icon: <BookOpen />,
        },
        {
          target: "audience",
          step: 1,
          title: data.person,
          caption:
            step === 3
              ? "Former audience"
              : step === 2
                ? "Selected for"
                : "Proposed audience",
          icon: <Face index={data.portrait} />,
        },
        {
          target: "reuse",
          step: 2,
          title: "Second comparison",
          caption: "Reuse",
          icon: <Repeat2 />,
        },
        {
          target: "withdrawal",
          step: 3,
          title: "Approval blocked",
          caption: "After withdrawal",
          icon: <ShieldOff />,
        },
      ]
    : [];
  return (
    <section
      aria-label="Sample lesson"
      style={panels.style} className="knowledgeGrid lessonPractice"
      onKeyDown={(e) => {
        if (e.key === "Escape") exit();
      }}
    >
      <div className="shelves">
        <div className="kTop">
          <h2>Lesson walkthrough</h2>
        </div>
        <div className="kShelves">
          {steps.map((name, i) => (
            <button
              key={name}
              disabled={!data}
              aria-pressed={step === i}
              onClick={() => visit(i)}
            >
              {i + 1}. {name}
            </button>
          ))}
        </div>
      </div>
      {panels.first}
        <div className="kReader" tabIndex={-1} ref={reader}>
        <div className="kTop">
          <b>Scripted example</b>
          <button onClick={exit}>
            <X size={16} /> Exit example
          </button>
        </div>
        <small>No AI calls or changes to your notebook.</small>
        {data && (
          <button
            className="lessonJump"
            onClick={() => {
              const target = relationships.current;
              target
                ?.querySelector<HTMLButtonElement>(
                  'button[aria-pressed="true"]',
                )
                ?.focus({ preventScroll: true });
              target?.scrollIntoView({ block: "start" });
            }}
          >
            Explore relationships <ArrowRight size={15} />
          </button>
        )}
        {failed ? (
          <div role="alert">
            <p>Couldn’t load the walkthrough.</p>
            <button onClick={() => bump((n) => n + 1)}>Retry example</button>
          </div>
        ) : !data ? (
          <p role="status">Checking a sample assignment…</p>
        ) : (
          <>
            <h2>Compare full months</h2>
            <span className="kBadge">
              Step {step + 1} of 4 · {steps[step]}
            </span>
            {step === 0 && (
              <>
                <p>Maya compared a full month with just ten days of April.</p>
                <table>
                  <caption tabIndex={-1} data-evidence="source">
                    Website visits
                  </caption>
                  <tbody>
                    {[
                      ["February", "1,000"],
                      ["March", "1,120"],
                      ["April 1–10", "448"],
                    ].map(([label, value]) => (
                      <tr key={label}>
                        <th scope="row">{label}</th>
                        <td>{value}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <h3>First draft</h3>
                <p>{data.original}</p>
                <h3 tabIndex={-1} data-evidence="correction">
                  Manager’s correction
                </h3>
                <p>{data.correction}</p>
                <h3>Accepted draft</h3>
                <p>{data.accepted}</p>
              </>
            )}
            {step === 1 && (
              <>
                <h3 tabIndex={-1} data-evidence="audience">
                  Proposed guidance
                </h3>
                <p>{data.wording}</p>
                <p>
                  Only {data.person} can use it, and only when you select it for
                  a matching assignment.
                </p>
                <small>
                  {data.checks.length} assignment checks · {data.bytes} bytes of
                  guidance
                </small>
                <table>
                  <caption>Where the rule applies</caption>
                  <tbody>
                    {data.checks.map((x) => (
                      <tr key={x.label}>
                        <th scope="row">{x.label}</th>
                        <td>{x.applies ? "Included" : "Excluded"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <small>
                  The checks verify scope. They don’t measure writing quality.
                </small>
              </>
            )}
            {step === 2 && (
              <>
                <h3>Two fresh examples</h3>
                <p>
                  The first answer misclassified nine days of August as a full
                  month. Both versions correctly classified all 30 days of
                  September.
                </p>
                <ScoreCard score={data.score} sample />
                <h3 tabIndex={-1} data-evidence="reuse">
                  Selected for a new assignment
                </h3>
                <p>
                  The sample owner saved version {data.version} and chose it for
                  Maya’s next monthly comparison.
                </p>
                <p>
                  May had 1,000 visits and June had 1,050. July only covers
                  seven days.
                </p>
                <h3>Scripted answer</h3>
                <p>{data.output}</p>
                <p>
                  <Check size={16} /> The rule reached Maya’s draft. The
                  reviewer’s instructions excluded it.
                </p>
              </>
            )}
            {step === 3 && (
              <>
                <h3 tabIndex={-1} data-evidence="withdrawal">
                  Withdrawn · Version {data.version}
                </h3>
                <p>
                  The sample owner withdrew the rule. Its text was removed from
                  the lesson record.
                </p>
                <h3>What happens to existing work?</h3>
                <p>
                  The second comparison still exists, but approval is blocked
                  because its source changed. Review it again before accepting
                  it.
                </p>
                <p>
                  The walkthrough used a temporary office. It has already been
                  discarded.
                </p>
              </>
            )}
            <div className="lessonActions">
              <button
                className="btn"
                onClick={() => (step === 3 ? exit() : visit(step + 1))}
              >
                {step === 3 ? "Return to notebook" : steps[step + 1]}{" "}
                <ArrowRight size={16} />
              </button>
            </div>
          </>
        )}
      </div>
      {data && panels.second}
      {data && (
        <div className="kRelations" ref={relationships}>
          <div className="kTop">
            <h2>Relationships</h2>
            <div role="group" aria-label="Relationship view">
              <button aria-pressed={graph} onClick={() => setGraph(true)}>
                Graph
              </button>
              <button aria-pressed={!graph} onClick={() => setGraph(false)}>
                List
              </button>
            </div>
          </div>
          <RelationshipMap graph={graph} label="Scripted lesson evidence" fan key={step}>
            {links.map((link) => (
              <button
                key={link.target}
                className={
                  "kNode" + (link.target === "correction" ? " kCentral" : "")
                }
                onClick={() => visit(link.step, link.target)}
              >
                {link.icon}
                <span>
                  <small>{link.caption}</small>
                  {link.title}
                </span>
              </button>
            ))}
            </RelationshipMap>
        </div>
      )}
    </section>
  );
}
