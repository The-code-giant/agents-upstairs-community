import type { Office } from "../../src/contracts.ts";
import type { Project } from "./projects.ts";
import type { Registry } from "../extensions/extensions.ts";
import { z } from "zod";

export const loanRequest = z
  .object({
    id: z.string().min(1),
    hash: z.string().length(64),
    employee: z.string().min(1),
    confirm: z.literal(true),
  })
  .strict();
export type Loan = Omit<z.infer<typeof loanRequest>, "confirm"> & {
  nonce: string;
  title: string;
  version: string;
};
export function loanItem(
  reg: Registry,
  o: Office,
  loan: Pick<Loan, "employee" | "id" | "hash">,
) {
  if (!reg.canAssign(o, loan.employee)) return;
  const item = reg
    .list(o)
    .installed.find((x) => x.spec.id === loan.id && x.hash === loan.hash);
  if (item?.enabled && item.spec.tool === "local_checklist") return item;
}
export function draftLoan(reg: Registry, o: Office, p: Project) {
  if (
    !p.loan ||
    p.state !== "Assigned" ||
    p.actor !== p.loan.employee ||
    p.tickets.at(-1)?.employee !== p.actor
  )
    return;
  const item = loanItem(reg, o, p.loan);
  if (item) return { ...item.spec, nonce: p.loan.nonce };
}
