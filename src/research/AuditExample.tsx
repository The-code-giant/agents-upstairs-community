import { visitSampleAudit } from "../projects/workLinks";
import { createPortal } from "react-dom";
import {AddProjectTask} from "../projects/AddProjectTask";
import { useRef, useState, useEffect, useLayoutEffect } from "react";
import { BookOpen, X } from "lucide-react";
import type { auditExample } from "../../server/research/auditExample";
import { ProjectList, WorkIndex, BackToTasks } from "../projects/WorkIndex";
import {
  ProjectTitle,
  Findings,
  ScopeLabel,
  useReviewWidth,
} from "../projects/WorkReview";
import { ProjectActivity } from "../projects/ProjectActivity";
import { api } from "../api";
import "./auditExample.css";

type Example = Awaited<ReturnType<typeof auditExample>>;

function ExampleDesk({ example, step }: { example: Example; step: number }) {
  const { project: p, people, budget } = example;
  const index = step - 1;
  const [choice, decide] = useState("");
  const split = useReviewWidth(true);
  const card = useRef<HTMLElement>(null);
  const name = (id: string) =>
    people.find((person) => person.id === id)?.name ?? "Owner";
  const active = p.tickets[index];
  function inspect(id: string) {
    const next = p.tickets.findIndex((t) => t.id === id);
    if (next < 0) return;
    if (next !== index) decide("");
    visitSampleAudit(next + 1, true);
    requestAnimationFrame(() => {
      card.current?.focus({ preventScroll: true });
      card.current?.scrollIntoView({ block: "start" });
    });
  }
  return (
    <div className="wsGrid workGrid">
      <ProjectList
        projects={[p]}
        selected={p.id}
        choose={() => {
          const tasks = document.getElementById("workIndex");
          tasks?.focus({ preventScroll: true });
          tasks?.scrollIntoView({ block: "start" });
        }}
      />
      <section id="goalProject" style={split.style}>
        {split.divider}
        <div className="workMain">
          <ProjectTitle p={p} data={example} status={p.state} />
          <WorkIndex
            practice
            addTask={<AddProjectTask p={p} name={name} busy={false}/>}
            p={p}
            data={example}
            name={name}
            active={active.id}
            select={inspect}
          />
          <ProjectActivity
            project={p}
            name={name}
            budget={budget}
            people={people}
          />
        </div>
        <div className="workEvidence">
          <div className="sampleTaskBar">
            <BackToTasks />
            <small>Task {index + 1} of {p.tickets.length} · {active.task}</small>
          </div>
          <article
            key={active.id}
            ref={card}
            tabIndex={-1}
            data-inspected="true"
            aria-label={active.task}
          >

            <Findings p={p} i={index} data={example} />
            <div className="reviewShortcuts">
              <ScopeLabel p={p} />
              <button
                type="button"
                aria-pressed={choice === "changes"}
                onClick={() => decide("changes")}
              >
                Try requesting changes
              </button>
              <button
                type="button"
                className="btn"
                aria-pressed={choice === "accept"}
                onClick={() => decide("accept")}
              >
                Try accepting
              </button>
            </div>
            <p role="status">
              {choice === "accept"
                ? "Practice only. Accepting would complete this internal project. No email would be sent."
                : choice === "changes"
                  ? "Practice only. You would give the author feedback and review a new draft before accepting."
                  : "Try either decision to see what it would do."}
            </p>
          </article>
        </div>
      </section>
    </div>
  );
}
export function AuditExample({ step }: { step?: number }) {
  const returning = useRef(false);
  const launch = useRef<HTMLButtonElement>(null);
  const region = useRef<HTMLElement>(null);
  const [slot, open] = useState<HTMLElement | null>(null);
  const pending = useRef<AbortController | null>(null);
  const [data, set] = useState<Example>();
  const [failed, fail] = useState(false);
  useEffect(() => {
    const root = region.current;
    if (slot) root?.querySelector<HTMLButtonElement>(".practiceHeading button")?.focus();
    const header = root?.querySelector(".practiceHeading");
    if (!root || !header) return;
    const observer = new ResizeObserver(() => {
      root.style.scrollPaddingTop = Math.ceil(header.getBoundingClientRect().height + 12) + "px";
    });
    observer.observe(header);
    return () => observer.disconnect();
  }, [slot]);
  useLayoutEffect(() => {
    if (!slot && returning.current) {
      returning.current = false;
      launch.current?.focus();
    }
  }, [slot]);
  const active = step !== undefined;
  useLayoutEffect(() => {
    if (active) {
      open(document.getElementById("practiceSlot"));
      void load();
    } else if (slot) {
      pending.current?.abort();
      set(undefined);
      fail(false);
      open(null);
      returning.current = true;
    }
  }, [active]);
  function exit() {
    visitSampleAudit(undefined, true);
  }
  useEffect(() => () => pending.current?.abort(), []);
  async function load() {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    fail(false);
    try {
      const response = await api("/api/audit-example", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "practice" }),
        signal: controller.signal,
      });
      if (!response.ok) throw Error();
      const result = await response.json();
      if (!controller.signal.aborted) set(result);
    } catch {
      if (!controller.signal.aborted) fail(true);
    }
  }
  return (
    <>
      <button
        type="button"
        ref={launch} className="tryAudit"
        onClick={() => visitSampleAudit(3)}
      >
        <BookOpen size={17} />
        Explore a sample audit
      </button>
      {slot && createPortal(
        <section
          ref={region}
          aria-label="Sample website audit"
          className="auditExample"
          onKeyDown={event => {
            if (event.key === "Escape" && !event.defaultPrevented &&
                !event.currentTarget.querySelector("dialog[open]")) exit();
          }}
        >
        <div className="practiceHeading">
          <div>
            <strong>Practice workspace</strong>
            <small>Scripted example · No AI calls or saved changes</small>
          </div>
          <button
            type="button"
            aria-label="Exit sample"
            onClick={exit}
          >
            Exit sample <X size={16} />
          </button>
        </div>
        {failed ? (
          <div role="alert">
            The sample couldn’t load. Your draft is unchanged.{" "}
            <button type="button" onClick={() => void load()}>
              Retry sample
            </button>
          </div>
        ) : data ? (
          <ExampleDesk example={data} step={step ?? 3} />
        ) : (
          <p role="status">Opening the sample audit…</p>
        )}
      </section>, slot)}
    </>
  );
}
