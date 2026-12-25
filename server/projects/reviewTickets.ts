import { createHash, randomUUID } from "node:crypto";
import { canonical } from "../extensions/manifest.ts";
import type { Office } from "../../src/contracts.ts";

type Entry = { digest: string; expires: number };
export class ReviewTickets {
  private pending = new Map<string, Entry>();
  constructor(private now = Date.now) {}
  private digest(office: Office, action: unknown) {
    return createHash("sha256")
      .update(canonical([office, action]))
      .digest("hex");
  }
  issue(office: Office, proposal: unknown) {
    const time = this.now();
    for (const [id, x] of this.pending)
      if (x.expires <= time) this.pending.delete(id);
    if (this.pending.size >= 256)
      this.pending.delete(this.pending.keys().next().value!);
    const ticket = randomUUID(),
      expires = time + 600000;
    this.pending.set(ticket, {
      digest: this.digest(office, proposal),
      expires,
    });
    return { ticket, expires };
  }
  consume(office: Office, proposal: unknown, ticket: unknown) {
    if (typeof ticket !== "string") return;
    const entry = this.pending.get(ticket);
    if (!entry || entry.digest !== this.digest(office, proposal)) return;
    this.pending.delete(ticket);
    if (entry.expires > this.now()) return entry.expires;
  }
}
