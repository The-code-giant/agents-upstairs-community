import { ReviewTickets } from "../projects/reviewTickets.ts";
import { canonical } from "../extensions/manifest.ts";
import { chart, organize } from "./organization.ts";
import type { OfficeService } from "../operations/officeService.ts";
import type { Office } from "../../src/contracts.ts";

const changed =
  "This hiring review changed or expired. Review again before approval.";

export class StructureReviews {
  private tickets: ReviewTickets;
  constructor(now = Date.now) {
    this.tickets = new ReviewTickets(now);
  }
  private check(desk: OfficeService, office: Office, action: any) {
    const base = chart(desk.c, office);
    if (
      action?.kind !== "structure" ||
      !Array.isArray(action.seats) ||
      action.teamRevision !== desk.teamRevision(office) ||
      canonical(action.base) !== canonical(base)
    )
      throw Error(
        "Staffing changed. Keep your draft and review it against the current team.",
      );
    return action.seats.length > base.length;
  }
  issue(desk: OfficeService, office: Office, proposal: any) {
    this.check(desk, office, proposal);
    organize(desk.c, office, proposal.seats);
    return this.tickets.issue(office, proposal);
  }
  consume(desk: OfficeService, office: Office, input: any) {
    const { ticket, ...proposal } = input;
    const hiring = this.check(desk, office, proposal);
    if (!hiring && ticket === undefined) return;
    if (!this.tickets.consume(office, proposal, ticket)) throw Error(changed);
  }
}
