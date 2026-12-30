import assert from "node:assert/strict";
import test from "node:test";
import { gmailSentUrl } from "../../../src/operations/gmailSentLink.ts";

test("gmailSentUrl builds a safe Gmail Sent URL for valid message IDs", () => {
  assert.equal(
    gmailSentUrl("1a2b503a1ba39985"),
    "https://mail.google.com/mail/#sent/1a2b503a1ba39985",
  );
  assert.equal(
    gmailSentUrl("  msg_1234-ABCD  "),
    "https://mail.google.com/mail/#sent/msg_1234-ABCD",
  );
});

test("gmailSentUrl rejects empty, short, oversized, or injection values", () => {
  for (const bad of [
    undefined,
    "",
    "   ",
    "short12",
    "a".repeat(129),
    "1a2b503a1ba39985/../../inbox",
    "1a2b503a?foo=bar",
    "1a2b503a#other",
    "javascript:alert(1)",
    "<script>alert(1)</script>",
    "1a2b 503a1ba39985",
  ]) {
    assert.equal(gmailSentUrl(bad), null, String(bad));
  }
});
