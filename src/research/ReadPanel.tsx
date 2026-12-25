import { readAllowance } from "./readAllowance";
import type { OfficeService } from "../../server/operations/officeService";
import { BookOpen, CheckCircle2 } from "lucide-react";
import "./readPanel.css";
type Desk = ReturnType<OfficeService["view"]>;
type Project = Desk["projects"][number];
type People = Desk["people"];
export const emptyReads = () =>
  [0, 1].map(() => ({ employee: "", question: "" }));
type Reads = ReturnType<typeof emptyReads>;
export function ReadSetup({
  people,
  writer,
  reviewers,
  reads,
  update,
  attachment,
  attach,
  limit,
}: {
  people: People;
  writer: string;
  reviewers: string[];
  reads: Reads;
  update: (items: Reads) => void;
  attachment: string;
  attach: (value: string) => void;
  limit: number;
}) {
  const minimum = readAllowance(reads.length, reviewers);
  const change = (i: number, key: "employee" | "question", value: string) =>
    update(reads.map((t, j) => (i === j ? { ...t, [key]: value } : t)));
  const questions = reads.map((t) =>
    t.question.trim().toLowerCase().replace(/\s+/g, " "),
  );
  return (
    <div className="readPanel" role="group" aria-label="Independent research">
      <strong>
        <BookOpen size={17} /> One reference,{" "}
        {reads.length === 3 ? "three" : "two"} questions
      </strong>
      <small>
        Each reader gets the goal, this text and their own question. The writer
        and reviewers see all answers. No browsing, saved notes or private
        files.
      </small>
      <label>
        Shared reference
        <textarea
          required
          maxLength={3000}
          value={attachment}
          placeholder="Paste the material all readers can use…"
          onChange={(e) => attach(e.target.value)}
        />
      </label>
      <div className="readPair">
        {reads.map((t, i) => (
          <div key={i}>
            <label>
              Reader {i + 1}
              <select
                required
                value={t.employee}
                onChange={(e) => change(i, "employee", e.target.value)}
              >
                <option value="">Choose a specialist</option>
                {people.map((e) => (
                  <option
                    key={e.id}
                    value={e.id}
                    disabled={
                      writer === e.id ||
                      reads.some(
                        (other, j) => j !== i && other.employee === e.id,
                      )
                    }
                  >
                    {e.name}
                    {writer === e.id ? " · Writer" : ""}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Question {i + 1}
              <textarea
                required
                minLength={3}
                maxLength={500}
                value={t.question}
                placeholder={
                  i === 2
                    ? "Which claims need checking?"
                    : i
                      ? "Which details are missing?"
                      : "What does the evidence support?"
                }
                onChange={(e) => change(i, "question", e.target.value)}
              />
            </label>
          </div>
        ))}
      </div>
      {reads.length === 3 ? (
        <button type="button" onClick={() => update(reads.slice(0, 2))}>
          Remove third reader
        </button>
      ) : people.length >= 4 && minimum < 20 ? (
        <button
          type="button"
          onClick={() => update([...reads, { employee: "", question: "" }])}
        >
          Add third reader · 1 more run
        </button>
      ) : people.length < 4 ? (
        <small>
          A third reader needs four available specialists including the writer.
        </small>
      ) : null}
      <small role="status">
        {reviewers.length > 0 && (
          <span>
            Review order · {reviewers.join(" → ")}
            <br />
          </span>
        )}
        {minimum > 20
          ? "This review chain exceeds the 20-run limit. Choose a writer with fewer reviewers."
          : limit < minimum
            ? "Choose at least " + minimum + " runs below."
            : reads.some((t) => t.employee === writer)
              ? "The writer must be different from every reader."
              : questions.some((q, i) => q && questions.indexOf(q) !== i)
                ? "Give each reader a different question."
                : (reads.length === 3 ? "Three" : "Two") +
                  " reads → one draft → review. At least " +
                  minimum +
                  " runs. Readers run in parallel when capacity allows. For a simple question, use one specialist to save runs."}
      </small>
    </div>
  );
}
export function ReadResults({
  project: p,
  name,
}: {
  project: Project;
  name: (id: string) => string;
}) {
  if (!p.reads) return null;
  return (
    <div className="readPanel" role="group" aria-label="Research evidence">
      <strong>
        <BookOpen size={17} />{" "}
        {p.reads.length === 1
          ? "Specialist response"
          : "Independent observations"}
      </strong>
      <div className="readPair">
        {p.reads.map((t, i) => {
          const status = p.readStatus?.[i];
          return (
            <div key={t.step}>
              <strong>
                {status?.output && <CheckCircle2 size={16} />}
                {name(t.employee)}
              </strong>
              <small>
                {status?.state}
                {status?.tokens !== undefined
                  ? " · " + status.tokens.toLocaleString() + " tokens"
                  : status?.attempts
                    ? " · Usage pending"
                    : ""}
              </small>
              <b>{t.question}</b>
              {status?.output && <p>{status.output}</p>}
            </div>
          );
        })}
      </div>
      <small>
        Writer · {name(p.tickets[0]?.employee ?? p.actor)} · Based on the shared
        reference
      </small>
    </div>
  );
}
export function ResumeReads({
  project: p,
  people,
  increase,
}: {
  project: Project;
  people: People;
  increase: number;
}) {
  return (
    <div className="readPanel">
      <strong>Resume unfinished reads</strong>
      <small>
        Completed answers stay in the project. Feedback below goes to the
        writer.
      </small>
      {p.peerRetries ? (
        <label>
          Specialist for “{p.reads?.[0].question}”
          <select required name="reader0" defaultValue="">
            <option value="">Review who receives the shared reference</option>
            {p.peerRetries.map((e) => (
              <option key={e.processor} value={e.id}>
                {e.name} · {e.model === "default" ? "Default model" : e.model} ·{" "}
                {e.effort} effort
              </option>
            ))}
          </select>
        </label>
      ) : (
        p.reads?.map((t, i) =>
          t.result ? null : (
            <label key={i}>
              Reader {i + 1} · {t.question}
              <select
                name={"reader" + i}
                required
                defaultValue={
                  people.some((x) => x.id === t.employee) ? t.employee : ""
                }
              >
                <option value="">Choose a new reader</option>
                {people
                  .filter(
                    (x) =>
                      x.id !== p.tickets[0].employee &&
                      !(
                        p.reads?.length === 1 &&
                        p.tickets[0].reviewRoute?.includes(x.id)
                      ) &&
                      !p.reads?.some(
                        (other, j) => j !== i && other.employee === x.id,
                      ),
                  )
                  .map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name}
                    </option>
                  ))}
              </select>
            </label>
          ),
        )
      )}
      {increase > 0 &&
        (p.limit + increase > 20 ? (
          <p>
            Project limit reached. Keep the evidence and start a new project.
          </p>
        ) : (
          <label>
            <input type="checkbox" required name="approveReads" /> Allow{" "}
            {increase} additional project {increase === 1 ? "run" : "runs"} for
            the remaining work. Daily limits still apply. Unused extra runs
            expire at the next project stop.
          </label>
        ))}
    </div>
  );
}
