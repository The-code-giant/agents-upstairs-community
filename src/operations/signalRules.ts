import { z } from "zod";
export const clean = (v: string) =>
  v
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
const phrase = z
  .string()
  .trim()
  .min(2)
  .max(64)
  .refine((x) => clean(x).length >= 2 && !/\p{C}/u.test(x));
export const criteria = z.strictObject({
  name: phrase,
  role: z
    .string()
    .trim()
    .pipe(z.union([phrase, z.literal("")])),
  match: z.enum(["any", "all"]),
  rules: z
    .array(
      z.strictObject({
        phrase,
        enabled: z.boolean(),
        days: z.number().int().min(1).max(30),
      }),
    )
    .min(1)
    .max(8),
});
