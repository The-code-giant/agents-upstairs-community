import type { DatabaseSync } from "node:sqlite";
export type Insights = {
  office: string;
  employee: string;
  accepted: number;
  rejected: number;
  calls: number;
}[];
export const edition: {
  themeReady?: () => boolean;
  paint?: (input: unknown) => Promise<Buffer>;
  insights?: (db: DatabaseSync) => Insights | undefined;
} = {};
