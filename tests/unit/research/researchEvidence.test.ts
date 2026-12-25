import assert from "node:assert/strict";
import { researchEvidence } from "../../../server/research/researchEvidence.ts";

const page = [
  "Home",
  "About",
  "Login",
  "We use cookies to track visitors. Accept all.",
  "Acme Cloud Platform",
  "Acme automates billing workflows for 5,000+ finance teams in real time.",
  "How it works",
  "Step 1: Connect your ERP via API in under 5 minutes with SOC 2 security.",
  "Acme automates billing workflows for 5,000+ finance teams in real time.",
  "Home | Pricing | Blog | Terms",
  "© 2026 Acme Inc. All rights reserved.",
];
assert.deepStrictEqual(
  researchEvidence(page, "Acme features and how it works").map((x) => x.line),
  [5, 6, 7, 8],
);
const longDoc = Array.from(
  { length: 120 },
  (_, i) =>
    `Section ${i + 1}: Product module ${i + 1} processes ${i + 10}k events/s with automated API sync. ${"Detail ".repeat(22)}`,
);
const r2 = researchEvidence(longDoc, "product API events");
assert.ok(r2.length <= 36 && r2.reduce((a, b) => a + b.text.length, 0) <= 4600);
assert.ok(
  r2[0].line <= 20 &&
    r2[r2.length - 1].line > 100 &&
    r2.every((x, i) => i === 0 || x.line > r2[i - 1].line),
);
assert.deepStrictEqual(r2, researchEvidence(longDoc, "product API events"));
const intl = [
  "プライバシーポリシー",
  "Datenschutz",
  "Acmeは企業向けの自動請求プラットフォームです。導入は5分で完了します。",
  "Funktionen: Echtzeit-Analyse für 1000+ Teams mit 99.9% Verfügbarkeit.",
];
assert.deepStrictEqual(
  researchEvidence(intl, "導入 Funktionen").map((x) => x.line),
  [3, 4],
);
assert.deepStrictEqual(researchEvidence([], "brand"), []);
assert.ok(
  researchEvidence(
    ["Acme builds enterprise tools. " + "word ".repeat(1500)],
    "Acme",
  )[0].text.length <= 360,
);
