import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Lab } from "../../../server/lab";
import { Runner } from "../../../server/runtime/runner";
import { Conversations } from "../../../server/conversation/conversations";
import { OfficeService } from "../../../server/operations/officeService";
import { hashText, reviewDigest } from "../../../server/projects/projects";
import { privateReview, readExcerpt } from "../../../server/knowledge/documentAccess";
const employee = "studio-researcher",
  text = "PRIVATE_LINE_772\nSecond line",
  draft = "PRIVATE_DRAFT_123 " + text;
function fixture(wait?: () => Promise<void>, response = draft) {
  const lab = new Lab(":memory:"),
    calls: string[] = [];
  const runner = new Runner(
    lab,
    async (_, prompt) => {
      calls.push(prompt);
      if (wait) await wait();
      return {
        status: "ok",
        tokens: 7,
        text:
          calls.length === 1
            ? response
            : JSON.stringify({
                action: "finish",
                reason: "Ready for internal acceptance",
              }),
      };
    },
    8,
    180000,
  );
  const board = new OfficeService(new Conversations(runner));
  const document = {
    employee,
    text,
    confirm: true,
    name: "budget.md",
    fileHash: hashText("before\n" + text),
    excerptHash: hashText(text),
    first: 2,
    last: 3,
  };
  const start = {
    employee,
    document,
    id: randomUUID(),
    goal: "Review our invoice",
    limit: 4,
    due: "",
    recall: false,
  };
  const count = () =>
    lab.db.prepare("SELECT count(*) n FROM private_excerpts").get()?.n;
  return { lab, board, runner, calls, document, start, count };
}
test("raw text and output stay outside lists and the manager sees only reviewed edits", async () => {
  const { lab, board, runner, calls, start, count } = fixture();
  try {
    board.start("studio", start);
    assert.throws(() => board.start("studio", start));
    const p = board.list("studio")[0];
    const pin = {
      id: p.id,
      revision: p.revision,
      step: p.step,
      nonce: p.document!.nonce,
      hash: p.document!.excerptHash,
    };
    assert.equal(readExcerpt(lab.db, "studio", employee, pin), text);
    assert.equal(readExcerpt(lab.db, "cloud", employee, pin), undefined);
    assert.equal(
      readExcerpt(lab.db, "studio", "studio-manager", pin),
      undefined,
    );
    assert.equal(
      readExcerpt(lab.db, "studio", employee, { ...pin, id: randomUUID() }),
      undefined,
    );
    await board.advance("studio", p);
    assert.match(calls[0], /PRIVATE_LINE/);
    assert(!calls[0].includes("budget.md"));
    assert.equal(p.state, "Needs input");
    assert.equal(count(), 1);
    const reopened = new OfficeService(new Conversations(runner));
    assert.doesNotMatch(
      JSON.stringify([reopened.view("studio"), runner.list("studio")]),
      /PRIVATE_DRAFT|PRIVATE_LINE/,
    );
    assert.throws(() => privateReview(lab.db, "cloud", p.id, p.revision));
    assert.throws(() => privateReview(lab.db, "studio", p.id, 0));
    assert.equal(
      privateReview(lab.db, "studio", p.id, p.revision).draft,
      draft,
    );
    const edit = {
      id: p.id,
      revision: p.revision,
      op: "releaseDraft",
      release: "Approved summary",
    };
    assert.throws(() => board.change("studio", edit));
    assert.throws(() =>
      board.change("studio", {
        ...edit,
        digest: hashText(draft),
        release: "   ",
      }),
    );
    const [job] = runner.list("studio").jobs;
    assert.equal(job.answer, undefined);
    assert.equal(job.output, undefined);
    assert.throws(() =>
      board.change("studio", { ...edit, op: "continue", text: "bypass" }),
    );
    reopened.change("studio", { ...edit, digest: hashText(draft) });
    assert.equal(count(), 0);
    const current = reopened.list("studio")[0];
    assert.equal(current.document?.releasedHash, hashText(edit.release));
    await reopened.advance("studio", current);
    assert.match(calls[1], /Approved summary/);
    assert.doesNotMatch(calls[1], /PRIVATE_LINE|PRIVATE_DRAFT|budget\.md/);
    assert.equal(current.state, "Ready");
    const prior = reviewDigest("studio", current);
    assert.ok(prior);
    current.document!.page = {
      url: "https://juniper.example/services",
      at: 1,
      sample: true,
      hash: "c".repeat(64),
    };
    // A new or altered source cannot mint a fresh decision on an old review.
    assert.equal(reviewDigest("studio", current), undefined);
    current.document!.page.sample = false;
    assert.equal(reviewDigest("studio", current), undefined);
    delete current.document!.page;
    assert.equal(reviewDigest("studio", current), prior);
    current.document!.first++;
    assert.equal(reviewDigest("studio", current), undefined);
  } finally {
    lab.db.close();
  }
});
test("tampering, credential text, hostile paths, out-of-range lines and missing consent cannot dispatch", async () => {
  const { lab, board, document, start, calls, count } = fixture();
  try {
    for (const bad of [
      { text: "edited" },
      { first: 1 },
      { confirm: false },
      { employee: "studio-manager" },
      { name: "../test.md" },
      { name: "C:\\secret.txt" },
      {
        text: "password=123\nsecond",
        excerptHash: hashText("password=123\nsecond"),
      },
    ]) {
      assert.throws(() =>
        board.start("studio", { ...start, document: { ...document, ...bad } }),
      );
    }
    assert.equal(count(), 0);
    board.start("studio", start);
    lab.db.exec("UPDATE private_excerpts SET excerpt='changed'");
    const p = board.list("studio")[0];
    await board.advance("studio", p);
    assert.equal(p.state, "Needs input");
    assert.equal(calls.length, 0);
    board.change("studio", { id: p.id, revision: p.revision, op: "cancel" });
    assert.equal(count(), 0);
  } finally {
    lab.db.close();
  }
});
test("revoking during inference rejects late private output and clears the private source", async () => {
  let begin!: () => void, end!: () => void;
  const started = new Promise<void>((r) => (begin = r)),
    gate = new Promise<void>((r) => (end = r));
  const { lab, board, runner, start, count } = fixture(async () => {
    begin();
    await gate;
  });
  try {
    board.start("studio", start);
    const p = board.list("studio")[0];
    const pending = board.advance("studio", p);
    await started;
    await board.act("studio", {
      kind: "change",
      op: "revokeDocument",
      id: p.id,
      revision: p.revision,
    });
    end();
    await assert.rejects(pending, /Work changed/);
    assert.equal(count(), 0);
    const after = board.list("studio")[0];
    assert.equal(after.used, 1);
    assert.equal(after.document?.state, "Revoked");
    assert.equal(runner.list("studio").jobs[0].state, "Canceled");
    assert.doesNotMatch(
      JSON.stringify(board.view("studio")),
      /PRIVATE_LINE|PRIVATE_DRAFT/,
    );
  } finally {
    end();
    lab.db.close();
  }
});
test("restart after saving private answer recovers without another inference", async () => {
  const { lab, board, runner, calls, start, count } = fixture();
  try {
    board.start("studio", start);
    lab.db.exec(
      "CREATE TRIGGER fail_save BEFORE UPDATE ON projects BEGIN SELECT RAISE(ABORT,'power loss'); END;",
    );
    await assert.rejects(
      board.advance("studio", board.list("studio")[0]),
      /power loss/,
    );
    lab.db.exec("DROP TRIGGER fail_save");
    const other = new OfficeService(new Conversations(runner));
    const p = other.list("studio")[0];
    await other.advance("studio", p);
    assert.equal(calls.length, 1);
    assert.equal(
      privateReview(lab.db, "studio", p.id, p.revision).draft,
      draft,
    );
    lab.db.exec("UPDATE private_excerpts SET draft='tampered'");
    assert.throws(() =>
      other.change("studio", {
        id: p.id,
        revision: p.revision,
        op: "releaseDraft",
        release: "summary",
        digest: hashText(draft),
      }),
    );
    other.change("studio", {
      id: p.id,
      revision: p.revision,
      op: "revokeDocument",
    });
    assert.equal(count(), 0);
  } finally {
    lab.db.close();
  }
});
test("revocation invalidates an open sharing request in another window", async () => {
  const { lab, board, start, count } = fixture();
  try {
    board.start("studio", start);
    await board.advance("studio", board.list("studio")[0]);
    const { id, revision } = board.list("studio")[0];
    const opened = privateReview(lab.db, "studio", id, revision);
    board.change("studio", { id, revision, op: "revokeDocument" });
    assert.throws(() =>
      board.change("studio", {
        id,
        revision,
        op: "releaseDraft",
        digest: hashText(opened.draft!),
        release: "Late sharing decision",
      }),
    );
    assert.throws(() => privateReview(lab.db, "studio", id, revision));
    assert.equal(count(), 0);
    assert.doesNotMatch(
      JSON.stringify(board.list("studio")),
      /Late sharing decision|PRIVATE_DRAFT_123/,
    );
  } finally {
    lab.db.close();
  }
});
test("revoke while paused and continue without private input", async () => {
  const { lab, board, runner, calls, start, count } = fixture();
  try {
    board.start("studio", start);
    runner.holds.change("studio", true, 0);
    await board.advance("studio", board.list("studio")[0]);
    assert.equal(calls.length, 0);
    const current = () => board.list("studio")[0];
    const change = (op: string) =>
      board.change("studio", {
        id: current().id,
        revision: current().revision,
        text: "Continue using public details only.",
        op,
      });
    change("revokeDocument");
    assert.equal(count(), 0);
    runner.holds.change("studio", false, 1);
    change("continue");
    await board.advance("studio", current());
    assert.equal(calls.length, 1);
    assert.doesNotMatch(calls[0], /PRIVATE_LINE|privateExcerpt/);
  } finally {
    lab.db.close();
  }
});
test("replacement and departure cannot transfer an excerpt or private answer", async () => {
  for (const leave of [false, true]) {
    const { lab, board, runner, start, count } = fixture();
    try {
      const peer = runner.team
        .apply("studio", { kind: "ownerHire", name: "Sam", role: "Researcher" })
        .employees.at(-1)!.id;
      board.start("studio", start);
      const p = board.list("studio")[0];
      if (leave) {
        await board.advance("studio", p);
        assert.equal(p.document?.state, "Private draft");
        board.retire(
          "studio",
          employee,
          board.departure("studio", employee).digest,
        );
      } else {
        board.change("studio", {
          id: p.id,
          revision: p.revision,
          op: "delegate",
          employee: peer,
          text: "Use the project description only",
        });
      }
      assert.equal(count(), 0);
      assert.equal(board.list("studio")[0].document?.state, "Revoked");
      assert.doesNotMatch(
        JSON.stringify(board.view("studio")),
        /PRIVATE_LINE|PRIVATE_DRAFT/,
      );
    } finally {
      lab.db.close();
    }
  }
});
test("oversized private output is discarded and cannot enter a job or a review", async () => {
  const { lab, board, runner, start } = fixture(undefined, draft.repeat(200));
  try {
    board.start("studio", start);
    const p = board.list("studio")[0];
    await board.advance("studio", p);
    const [job] = runner.list("studio").jobs;
    assert.match(job.state, /private draft unavailable/);
    assert.equal(job.answer, undefined);
    assert.equal(job.output, undefined);
    assert.equal(
      privateReview(lab.db, "studio", p.id, p.revision).draft,
      undefined,
    );
    assert.equal(
      lab.db.prepare("SELECT draft FROM private_excerpts").get()?.draft,
      null,
    );
  } finally {
    lab.db.close();
  }
});

import { chart, organize } from "../../../server/team/organization";
test("a new reviewer cannot inherit a private release or same-writer excerpt", async () => {
  for (const beforeDraft of [true, false]) {
    const { lab, board, start, count, calls } = fixture();
    board.start("studio", start);
    if (!beforeDraft) await board.resume();
    const [s] = chart(board.c, "studio");
    organize(
      board.c,
      "studio",
      [
        { ...s, lead: "Jo" },
        { ...s, name: "Jo" },
      ],
      true,
    );
    const [p] = board.list("studio");
    const a = { id: p.id, revision: p.revision };
    if (beforeDraft) {
      board.change("studio", { ...a, op: "revise", employee, text: "Retry" });
      assert.equal(board.list("studio")[0].document?.state, "Revoked");
    } else {
      assert.throws(
        () =>
          board.change("studio", {
            ...a,
            op: "releaseDraft",
            release: "Share summary",
            digest: hashText(draft),
          }),
        /Reporting lines/,
      );
      board.change("studio", { ...a, op: "revokeDocument" });
    }
    assert.equal(count(), 0);
    assert.equal(calls.length, beforeDraft ? 0 : 1);
    lab.db.close();
  }
});

test("queued excerpt cannot follow a changed employee configuration", async () => {
  const { lab, board, start, calls, runner } = fixture();
  try {
    board.start("studio", start);
    runner.settings.set("studio", employee, { effort: "high" });
    const p = board.list("studio")[0];
    await board.advance("studio", p);
    assert.match(p.reason ?? "", /Private processing/);
    assert.equal(calls.length, 0);
  } finally {
    lab.db.close();
  }
});
test("inline excerpts reject implicit, mismatched and stale recipients", async () => {
  const { lab, board, start, document, calls, runner } = fixture();
  try {
    runner.team.apply("studio", {
      kind: "ownerHire",
      name: "Tess",
      role: "Researcher",
      specialty: "Design",
    });
    const t = runner.team.get("studio").employees.at(-1)!.id;
    const view = board.view("studio");
    const base = {
      ...start,
      kind: "start",
      inline: "draft",
      origin: { person: employee },
      success: "Review the report",
      teamRevision: view.teamRevision,
      excerptRevision: view.excerptRevisions[employee],
    };
    for (const change of [
      { employee: "" },
      { employee: t },
      { document: { ...document, employee: t } },
      {
        document: { ...document, employee: t },
        employee: t,
        excerptRevision: view.excerptRevisions[t],
      },
      { excerptRevision: undefined },
      { planFirst: true },
      { origin: { person: "studio-manager" }, employee: "" },
      {
        origin: { person: "studio-manager" },
        employee: "studio-manager",
        document: { ...document, employee: "studio-manager" },
        excerptRevision: view.excerptRevisions["studio-manager"],
      },
      { document: { ...document, pageToken: randomUUID() } },
    ]) {
      await assert.rejects(board.act("studio", { ...base, ...change }));
    }
    runner.settings.set("studio", employee, { effort: "high" });
    await assert.rejects(board.act("studio", base));
    assert.equal(board.list("studio").length, 0);
    assert.equal(calls.length, 0);
  } finally {
    lab.db.close();
  }
});
