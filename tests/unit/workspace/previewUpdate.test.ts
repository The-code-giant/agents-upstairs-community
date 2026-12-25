import { test } from "node:test";
import assert from "node:assert/strict";
import { changedBuild } from "../../../src/app/PreviewUpdate";
test("Preview only offers reload for a different known bundle", () => {
  const html =
    '<script type="module" crossorigin src="/assets/index-a_8-4.js"></script>';
  assert.equal(changedBuild("/assets/index-a_8-4.js", html), false);
  assert.equal(changedBuild("/assets/index-old.js", html), true);
  assert.equal(changedBuild("/assets/index-old.js", "Restarting"), false);
});

test("A style-only refresh is offered when the application script stays the same", () => {
  const js = "/assets/index-same.js";
  const html =
    '<script src="' +
    js +
    '"></script><link rel="stylesheet" href="/assets/index-next.css">';
  assert.equal(changedBuild(js, html, "/assets/index-old.css"), true);
  assert.equal(changedBuild(js, html, "/assets/index-next.css"), false);
  assert.equal(
    changedBuild(js, "<html>Unavailable</html>", "/assets/index-old.css"),
    false,
  );
});
