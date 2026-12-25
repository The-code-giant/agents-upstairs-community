import { Lab } from "../lab.ts";
import { Runner } from "../runtime/runner.ts";
import { Routines } from "../operations/routines.ts";
import { upcoming } from "../operations/calendar.ts";
import { prospects } from "../../plugins/prospects/prospects.ts";

// An isolated rehearsal runs the real schedule and Sales transactions on a fixed clock.
export function inquiryPractice() {
  const lab = new Lab(":memory:");
  try {
    const r = new Runner(lab, async () => {
      throw Error("No providers in practice");
    });
    const s = new Routines(r);
    const rule = { zone: "UTC", days: [5], time: "16:00" };
    const start = Date.UTC(2026, 11, 17, 12);
    const preview = upcoming(rule, start);
    const person = "studio-manager";
    const cmd = { kind: "routine", person, inquiries: true };
    prospects(lab.db, "studio", { kind: "enable" });
    s.act(
      "studio",
      {
        ...cmd,
        op: "draft",
        revision: 0,
        rule,
        hours: { start: "09:00", end: "17:00" },
      },
      start,
    );
    s.act("studio", { ...cmd, op: "enable", revision: 1, preview }, start);
    prospects(lab.db, "studio", {
      kind: "assess",
      candidate: {
        domain: "sample.invalid",
        profile: "Fictional bakery",
        role: "Owner",
        signal: "Asked for a quote",
        observed: "2026-12-17",
        source: "https://sample.invalid",
        verified: true,
        matches: true,
        history: "replied",
      },
    });
    const morning = Date.UTC(2026, 11, 18, 9);
    if (
      s.tick(morning - 60000) !== 0 ||
      s.tick(morning) !== 1 ||
      s.tick(preview[0]) !== 1 ||
      s.tick(preview[1]) !== 1
    )
      throw Error("Practice failed");
    return s
      .list("studio")
      [person].history.reverse()
      .map((x) => ({ at: x.created, report: x.report }));
  } finally {
    lab.db.close();
  }
}
