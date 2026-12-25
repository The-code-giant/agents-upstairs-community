import { randomUUID } from "node:crypto";
import { Lab } from "../lab.ts";
import { Runner } from "../runtime/runner.ts";
import { OfficeService } from "../operations/officeService.ts";
import { Conversations } from "../conversation/conversations.ts";
import { chart, organize } from "../team/organization.ts";

// Deliberately accepts no host, office, user text or provider.
export async function auditExample() {
  const lab = new Lab(":memory:", true);
  try {
    const steps = [
      [
        "Jess",
        "Website audit",
        "Identify the path to pricing",
        "Pricing takes two clicks from the home page.",
      ],
      [
        "Priya Desai",
        "Review key pages",
        "Check the navigation labels",
        "The pricing link is labeled Plans in the main menu.",
      ],
      [
        "Maya Chen",
        "Compare monthly visits",
        "Compare complete months",
        "March had 120 more visits than February. The report does not establish a cause.",
      ],
      [
        "Jonas Lee",
        "Check search visibility",
        "Identify missing search data",
        "Visits alone cannot establish search visibility. Request impressions and clicks.",
      ],
      [
        "Maya Chen",
        "Assess conversion data",
        "Check whether leads are measured",
        "The report has no lead counts. Conversion rate is unknown.",
      ],
      [
        "Leo Park",
        "Draft recommendations",
        "Separate findings from next steps",
        "Test a clearer pricing label and track form submissions before comparing conversions.",
      ],
      [
        "Sam Kim",
        "Final review",
        "Verify claims against the report",
        "The visit counts support the comparison. Search and conversion claims remain unverified.",
      ],
    ] as const;
    const script = steps.flatMap(([, , criteria, draft]) => [
      draft,
      {
        action: "finish",
        reason:
          criteria === "Compare complete months"
            ? "Both full months are included. The figures match the source."
            : "Checked the draft against this requirement · " + criteria,
      },
    ]);
    const runner = new Runner(
      lab,
      async () => {
        const response = script.shift();
        if (!response) throw Error("Unexpected sample step");
        return {
          status: "ok",
          tokens: 0,
          text:
            typeof response === "string" ? response : JSON.stringify(response),
        };
      },
      16,
      480000,
    );
    const c = new Conversations(runner);
    const departments = new Map<string, string>([["Maya Chen", "Analysis"]]);
    for (const [name, specialty, department] of [
      ["Jess", "Site structure", "Discovery"],
      ["Priya Desai", "Content", "Discovery"],
      ["Jonas Lee", "SEO", "Analysis"],
      ["Leo Park", "Design", "Delivery"],
      ["Sam Kim", "Quality", "Delivery"],
    ]) {
      runner.team.apply("studio", {
        kind: "ownerHire",
        role: "Researcher",
        name,
        specialty,
      });
      departments.set(name, department);
    }
    organize(
      c,
      "studio",
      chart(c, "studio").map((s) => ({
        ...s,
        department: departments.get(s.name) ?? "Leadership",
      })),
      true,
    );
    const desk = new OfficeService(c);
    const today = Math.floor(Date.now() / 60000) * 60000;
    for (const [i, [name, task, criteria]] of steps.entries()) {
      const employee = c
        .people("studio")
        .find((person) => person.name === name)!.id;
      if (i === 0) {
        desk.start("studio", {
          id: randomUUID(),
          goal: task,
          employee,
          attachment: "Month,Visits\n2025-02,1000\n2025-03,1120",
          limit: 15,
          recall: false,
          due: new Date(today + 7 * 86400000).toISOString().slice(0, 10),
        });
      } else {
        const p = desk.view("studio").projects[0];
        const quote = p.taskOptions?.choices.find(
          (o) => o.employee === employee,
        );
        if (!quote || !p.reviewDigest)
          throw Error("Missing sample scope at " + i + " · " + p.state);
        desk.appendTask("studio", {
          kind: "change",
          op: "appendTask",
          id: p.id,
          revision: p.revision,
          digest: p.reviewDigest,
          employee,
          scope: quote.scope,
          extra: quote.extra,
          confirm: true,
          task,
          criteria,
        });
      }
      const assigned = desk.list("studio")[0];
      desk.deadlines.set("studio", {
        kind: "taskDeadline",
        project: assigned.id,
        ticket: assigned.tickets[i].id,
        revision: assigned.revision,
        version: 0,
        due: today + (i + 1) * 86400000,
      });
      await desk.resume("studio");
    }
    const {
      people,
      seats,
      budget,
      projects: [project],
    } = desk.view("studio");
    if (
      script.length ||
      project.state !== "Ready" ||
      !project.reviewDigest ||
      project.tickets.length !== steps.length
    )
      throw Error("Incomplete sample");
    return { people, seats, budget, project };
  } finally {
    lab.db.close();
  }
}
