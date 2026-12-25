import { CompanyBlueprint } from "../templates/CompanyBlueprint";
import { useRef, useState } from "react";
import { Download, FileUp } from "lucide-react";
import type { OfficeService } from "../../server/operations/officeService";
import type { Seat } from "../../server/team/organization";
import { samples } from "./roleGuide";
import { maxTeam } from "./specialties";
import { buildBundle, byteLimit, localSeats, parseBundle } from "./teamBundle";

export function TeamFiles({
  data,
  propose,
}: {
  data: ReturnType<OfficeService["view"]>;
  propose: (seats: Seat[]) => void;
}) {
  const [company, whole] = useState(false);
  const [sharing, share] = useState(false);
  const [selected, select] = useState<number[]>([]);
  const [mapping, map] = useState<Record<number, string>>({});
  const [preview, show] = useState<{ seats: Seat[]; digest: string }>();
  const [error, warn] = useState("");
  const generation = useRef(0);
  const picker = useRef<HTMLInputElement>(null);
  const [filename, setFile] = useState("");
  const root = data.people.find((p) => p.role === "Manager")!;
  const options = data.seats.map((seat, i) => {
    const person = data.people.find((p) => p.name === seat.name)!;
    const builtin =
      person.role === "Reviewer"
        ? "Review"
        : seat.specialty !== "Review" && Object.hasOwn(samples, seat.specialty)
          ? seat.specialty
          : "";
    return {
      ...seat,
      builtin,
      specialty: builtin || mapping[i] || "",
      packs: data.employeeSkills[person.id].packs,
    };
  });
  const included = options.filter((_, i) => selected.includes(i));
  const mapped = included.every((p) => p.specialty);
  const excludedLead = included.some(
    (p) => p.lead !== root.name && !included.some((a) => a.name === p.lead),
  );
  const total = data.seats.length + 1 + data.temporarySeats;
  const count = total + (preview?.seats.length ?? 0);
  let text = "",
    issue = "";
  if (mapped && included.length) {
    try {
      text = buildBundle(included);
    } catch {
      issue = "Check selected roles and skills before downloading.";
    }
  }
  async function read(file?: File) {
    const id = ++generation.current;
    setFile(file?.name ?? "");
    warn("");
    show(undefined);
    if (!file) return;
    try {
      if (file.size > byteLimit) throw Error("Choose a team file up to 16 KB.");
      const bytes = await file.arrayBuffer();
      const hash = await crypto.subtle.digest("SHA-256", bytes);
      const bundle = parseBundle(
        new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      );
      if (id !== generation.current) return;
      show({
        seats: localSeats(
          bundle,
          root.name,
          data.people.map((p) => p.name),
          data.departments,
        ),
        digest: Array.from(new Uint8Array(hash), (b) =>
          b.toString(16).padStart(2, "0"),
        ).join(""),
      });
    } catch (e) {
      if (id === generation.current)
        warn(e instanceof Error ? e.message : "Cannot read this file.");
    }
  }
  function download() {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(
      new Blob([text], { type: "application/json" }),
    );
    link.download = "agents-upstairs-team.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
  return (
    <section className="teamFiles" aria-label="Team files">
      <div className="fileSwitch">
        <button
          aria-pressed={!company && !sharing}
          onClick={() => {
            whole(false);
            share(false);
          }}
        >
          <FileUp size={16} />
          Import roles
        </button>
        <button
          aria-pressed={!company && sharing}
          onClick={() => {
            whole(false);
            share(true);
          }}
        >
          <Download size={16} />
          Export roles
        </button>
        <button aria-pressed={company} onClick={() => whole(true)}>
          Company blueprint
        </button>
      </div>
      {company ? (
        <CompanyBlueprint data={data} />
      ) : sharing ? (
        <>
          <h3>Share a role or a team</h3>
          <p>
            Only templates, built-in skills, group numbers and reporting lines
            travel. Names, custom instructions, AI settings and permissions stay
            here.
          </p>
          {options.length ? (
            <button
              onClick={() =>
                select(
                  selected.length === options.length
                    ? []
                    : options.map((_, i) => i),
                )
              }
            >
              {selected.length === options.length
                ? "Clear selection"
                : "Select everyone"}
            </button>
          ) : (
            <p>Add a team member to export a role.</p>
          )}
          <div className="fileList">
            {options.map((p, i) => (
              <div key={i}>
                <label>
                  <input
                    type="checkbox"
                    checked={selected.includes(i)}
                    onChange={(e) =>
                      select(
                        e.target.checked
                          ? [...selected, i]
                          : selected.filter((n) => n !== i),
                      )
                    }
                  />
                  {p.name}
                </label>
                <span>
                  {p.builtin ||
                    data.seats[i].specialty + " · Choose a template to share"}
                </span>
                {p.packs.length > 0 && (
                  <small>Extra skills · {p.packs.join(", ")}</small>
                )}
                {selected.includes(i) && !p.builtin && (
                  <select
                    aria-label={"Template for " + p.name}
                    value={p.specialty}
                    onChange={(e) => map({ ...mapping, [i]: e.target.value })}
                  >
                    <option value="">Choose a public template</option>
                    {Object.keys(samples).map((s) => (
                      <option key={s}>{s}</option>
                    ))}
                  </select>
                )}
              </div>
            ))}
          </div>
          {excludedLead && (
            <p>
              Anyone whose supervisor is left out will report to the receiving
              manager.
            </p>
          )}
          {!mapped && <p>Choose a template for each selected custom role.</p>}
          {issue && <p role="alert">{issue}</p>}
          {text && (
            <details>
              <summary>See exactly what’s in the file</summary>
              <pre>{text}</pre>
            </details>
          )}
          <button className="hot" disabled={!text} onClick={download}>
            Download team file · {included.length}
          </button>
        </>
      ) : (
        <>
          <h3>Start from a team file</h3>
          <p>
            Choose an Agents Upstairs team JSON file. Preview it locally, then edit
            names, skills and supervisors before you hire. Nothing starts
            automatically.
          </p>
          <button onClick={() => picker.current?.click()}>
            {filename ? "Choose another file" : "Choose team file"}
          </button>
          {filename && (
            <strong style={{ overflowWrap: "anywhere" }}>{filename}</strong>
          )}
          <input
            ref={picker}
            hidden
            style={{ display: "none" }}
            type="file"
            aria-label="Choose team file"
            accept=".json,application/json"
            onChange={(e) => {
              void read(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
          {error && <p role="alert">{error}</p>}
          {preview && (
            <>
              <h4>
                {preview.seats.length} proposed · {count} of {maxTeam} seats
                after hiring
              </h4>
              <small>Unverified file · No tools or permissions included</small>
              <details>
                <summary>File fingerprint · SHA-256</summary>
                <code>{preview.digest}</code>
              </details>
              <div className="fileList">
                {preview.seats.map((s) => (
                  <div key={s.name}>
                    <strong>{s.name}</strong>
                    <span>
                      {s.department || "No department"} · Reports to {s.lead}
                    </span>
                    {s.hire?.packs.length ? (
                      <small>Extra skills · {s.hire.packs.join(", ")}</small>
                    ) : null}
                  </div>
                ))}
              </div>
              {count > maxTeam ? (
                <p role="alert">
                  Only {maxTeam - total} seats are free. Export a smaller
                  selection.
                </p>
              ) : (
                count > data.teamLimit && (
                  <p>
                    Approval would raise your seat limit from {data.teamLimit}{" "}
                    to {count}.
                  </p>
                )
              )}
              <button
                className="hot"
                disabled={count > maxTeam}
                onClick={() => propose(preview.seats)}
              >
                Edit hiring proposal
              </button>
            </>
          )}
        </>
      )}
    </section>
  );
}
