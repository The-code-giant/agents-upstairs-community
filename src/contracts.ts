import {offices} from "../plugins/templates/templates";
export {offices};
export type Office = keyof typeof offices;
export const providers = ["Codex", "Test slot B", "Test slot C"] as const;
export type Provider = (typeof providers)[number];
export type Mode = "normal" | "handoff" | "exhausted";
export type Status =
  | "Waiting"
  | "Review"
  | "Adopted"
  | "Rejected"
  | "Rolled back"
  | "Verified"
  | "Superseded";
export type Harness = "contact" | "evidence";
export type Run = {
  event: string;
  status: Status;
  mode: Mode;
  at: string;
  version: number;
  policy: Harness;
  step: number;
  units: number;
  attempts: { provider: Provider; result: string }[];
  reason: string;
  evaluation?: {
    report?: ReturnType<typeof import("../server/research/evaluate.ts").evaluate>["report"];
    change: string;
    baseline: number;
    candidate: number;
    total: number;
    safety: boolean;
    digest: string;
    eligible: boolean;
  };
  score?: number;
  candidate?: number;
  cases?: { name: string; baseline: boolean; candidate: boolean }[];
};
export type Revision = {
  id: number;
  event: string;
  at: string;
  policy: Harness;
  note: string;
};
export type State = {
  office: Office;
  limit: number;
  used: number;
  blocked: Provider[];
  runs: Run[];
  history: Revision[];
};
export type Action =
  | { kind: "run"; event: string; mode: Mode }
  | { kind: "adopt" | "reject" | "rollback" | "resume"; event: string }
  | { kind: "refresh" };
export const stamp = () => new Date().toISOString();
