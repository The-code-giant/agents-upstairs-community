import { api } from "../api";
import type { OfficeService } from "../../server/operations/officeService";
import type { LocalState } from "../../server/conversation/localDesk";
type Info = NonNullable<ReturnType<OfficeService["view"]>["draftBackup"]>;

export function AdvanceBackup({ info }: { info: Info }) {
  return (
    <div className="noteChoice">
      <label className="planChoice">
        <input name="automaticBackup" type="checkbox" /> Use {info.label} if
        Codex hits its limit
      </label>
      <small>
        Optional for {info.name} · One short, non-sensitive task. A fictional
        test uses one office run. Only a confirmed limit can switch the first
        draft. Review pauses after a switch.
      </small>
    </div>
  );
}
export async function approveBackup(
  office: string,
  info: Info,
  goal: string,
  limit: number,
  current: () => boolean,
) {
  const post = async (body: object) => {
    const response = await api(
      "/api/" + office + (info.engine === "ollama" ? "/ollama" : "/lm-studio"),
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
    );
    if (!response.ok) throw Error((await response.text()).slice(0, 190));
    const value: LocalState = await response.json();
    if (!current())
      throw Error("The assignment changed. Review it before starting.");
    return value;
  };
  const detected = await post({ kind: "check" });
  if (
    detected.state !== "detected" ||
    detected.model !== info.model ||
    detected.endpoint?.address !== info.address ||
    detected.endpoint?.employee !== info.employee ||
    detected.endpoint?.digest !== info.digest ||
    detected.employee !== info.name
  )
    throw Error("The local setup changed. Reload Work before trying again.");
  const target =
    info.label +
    " · " +
    info.model +
    " · " +
    info.address +
    (info.digest ? " · SHA256 " + info.digest : "");
  if (
    !window.confirm(
      [
        "Test the backup with fictional data?",
        "One office run. No project text is sent during this test.",
        target,
        "Only continue if you trust this offline server. Agents Upstairs cannot verify its billing or isolation.",
      ].join("\n\n"),
    )
  )
    return;
  const trial = await post({
    kind: "trial",
    ticket: detected.ticket,
    confirm: true,
  });
  const { offer, tracking } = trial;
  if (!offer || !tracking || trial.state !== "passed")
    throw Error(
      trial.reason ||
        "No compatible backup available. Check Runner or turn off backup.",
    );
  const needed = 2 + tracking.ids.length;
  if (limit < needed)
    throw Error(
      "Allow at least " +
        needed +
        " runs for both attempts and the review team.",
    );
  if (
    !window.confirm(
      [
        "Approve one automatic backup for " + info.name + "?",
        "Codex first · " +
          offer.connection +
          " · " +
          offer.settings.model +
          " · " +
          offer.settings.effort +
          " effort.",
        "Only after a confirmed quota limit, send the following non-sensitive text and fixed drafting instructions to " +
          target +
          " without an effort setting.",
        goal.trim(),
        "Each attempt reserves 24,000 tokens. A switch pauses review by " +
          tracking.reviewers.join(" → ") +
          ". Approval expires in 10 minutes or at host restart.",
      ].join("\n\n"),
    )
  )
    return;
  return {
    ticket: trial.ticket,
    seal: tracking.seal,
    brief: goal.trim(),
    automatic: true,
    nonSensitive: true,
  };
}
