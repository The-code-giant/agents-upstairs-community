import assert from "node:assert/strict";
import test from "node:test";
import {
  keepEscapeInGuide,
  togglesShortcuts,
} from "../../../src/app/KeyboardShortcuts";

const question = {
  key: "?",
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  defaultPrevented: false,
  isComposing: false,
  repeat: false,
};

test("the question mark shortcut leaves typing and form controls alone", () => {
  const button = { tagName: "BUTTON", isContentEditable: false };
  assert.equal(togglesShortcuts(question, button), true);
  for (const tagName of ["INPUT", "TEXTAREA", "SELECT"]) {
    assert.equal(togglesShortcuts(question, { ...button, tagName }), false);
  }
  assert.equal(
    togglesShortcuts(question, { tagName: "SPAN", isContentEditable: true }),
    false,
  );
});

test("only an unhandled question mark toggles help once", () => {
  assert.equal(togglesShortcuts({ ...question, key: "/" }, null), false);
  for (const key of [
    "altKey",
    "ctrlKey",
    "metaKey",
    "defaultPrevented",
    "isComposing",
    "repeat",
  ]) {
    assert.equal(
      togglesShortcuts({ ...question, [key]: true }, null),
      false,
      key,
    );
  }
});

test("the guide keeps Escape from background handlers but lets ? toggle it", () => {
  const stopped: string[] = [];
  for (const key of ["?", "Escape", "Tab"]) {
    keepEscapeInGuide({ key, stopPropagation: () => stopped.push(key) });
  }
  assert.deepEqual(stopped, ["Escape"]);
});
