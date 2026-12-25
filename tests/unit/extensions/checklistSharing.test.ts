import { test } from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Registry, catalog } from "../../../server/extensions/extensions.ts";

const PRIMARY = "studio-researcher";

function withEnv(
  run: (env: { lab: Lab; r: Runner; reg: Registry }) => void,
): void {
  const lab = new Lab(":memory:");
  const r = new Runner(lab);
  const reg = new Registry(r.db, r.team);
  try {
    run({ lab, r, reg });
  } finally {
    lab.db.close();
  }
}

function hire(r: Runner, office: "studio" | "apps", name = "Jay"): string {
  return r.team
    .apply(office, {
      kind: "ownerHire",
      name,
      role: "Researcher",
      specialty: "Writing",
    })
    .employees.at(-1)!.id;
}

function install(reg: Registry, spec = catalog[0]) {
  return reg.apply("studio", {
    kind: "install",
    employee: PRIMARY,
    spec,
  }).installed[0];
}

function assertDenied(fn: () => unknown) {
  assert.throws(fn);
}
test("shares local checklist with second employee, keeps primary independent, and revokes with second nonce", () => {
  withEnv(({ r, reg }) => {
    const second = hire(r, "studio");
    const app = install(reg, catalog[0]);

    const primaryNonce = reg.check("studio", app.spec.id, PRIMARY).nonce;
    assert.ok(primaryNonce);
    assertDenied(() => reg.check("studio", app.spec.id, second));

    reg.apply("studio", {
      kind: "share",
      employee: second,
      id: app.spec.id,
      hash: app.hash,
      confirm: true,
    });

    const secondNonce = reg.check("studio", app.spec.id, second).nonce;
    assert.ok(secondNonce);
    assert.notEqual(secondNonce, primaryNonce);
    assert.equal(reg.check("studio", app.spec.id, PRIMARY).nonce, primaryNonce);

    reg.apply("studio", {
      kind: "unshare",
      hash: app.hash,
      confirm: true,
      employee: second,
      id: app.spec.id,
      nonce: secondNonce,
    });

    assertDenied(() => reg.check("studio", app.spec.id, second));
    assert.equal(reg.check("studio", app.spec.id, PRIMARY).nonce, primaryNonce);
  });
});

test("fails closed on duplicate share for primary or already shared employee", () => {
  withEnv(({ r, reg }) => {
    const second = hire(r, "studio");
    const app = install(reg, catalog[0]);
    const primaryNonce = reg.check("studio", app.spec.id, PRIMARY).nonce;

    assert.throws(() =>
      reg.apply("studio", {
        kind: "share",
        employee: PRIMARY,
        id: app.spec.id,
        hash: app.hash,
        confirm: true,
      }),
    );

    reg.apply("studio", {
      kind: "share",
      employee: second,
      id: app.spec.id,
      hash: app.hash,
      confirm: true,
    });
    const secondNonce = reg.check("studio", app.spec.id, second).nonce;

    assert.throws(() =>
      reg.apply("studio", {
        kind: "share",
        employee: second,
        id: app.spec.id,
        hash: app.hash,
        confirm: true,
      }),
    );

    assert.equal(reg.check("studio", app.spec.id, second).nonce, secondNonce);
    assert.equal(reg.check("studio", app.spec.id, PRIMARY).nonce, primaryNonce);
  });
});

test("fails closed on wrong or stale nonce when unsharing", () => {
  withEnv(({ r, reg }) => {
    const second = hire(r, "studio");
    const app = install(reg, catalog[0]);
    const primaryNonce = reg.check("studio", app.spec.id, PRIMARY).nonce;

    reg.apply("studio", {
      kind: "share",
      employee: second,
      id: app.spec.id,
      hash: app.hash,
      confirm: true,
    });
    const secondNonce = reg.check("studio", app.spec.id, second).nonce;

    assert.throws(() =>
      reg.apply("studio", {
        kind: "unshare",
        hash: app.hash,
        confirm: true,
        employee: second,
        id: app.spec.id,
        nonce: "wrong-nonce",
      }),
    );
    assert.throws(() =>
      reg.apply("studio", {
        kind: "unshare",
        hash: app.hash,
        confirm: true,
        employee: second,
        id: app.spec.id,
        nonce: primaryNonce,
      }),
    );
    assert.equal(reg.check("studio", app.spec.id, second).nonce, secondNonce);

    reg.apply("studio", {
      kind: "unshare",
      hash: app.hash,
      confirm: true,
      employee: second,
      id: app.spec.id,
      nonce: secondNonce,
    });
    assertDenied(() => reg.check("studio", app.spec.id, second));

    assert.throws(() =>
      reg.apply("studio", {
        kind: "unshare",
        hash: app.hash,
        confirm: true,
        employee: second,
        id: app.spec.id,
        nonce: secondNonce,
      }),
    );
  });
});

test("fails closed across wrong company office", () => {
  withEnv(({ r, reg }) => {
    const second = hire(r, "studio");
    const appsEmployee = hire(r, "apps", "Sam");
    const app = install(reg, catalog[0]);

    assertDenied(() => reg.check("apps", app.spec.id, PRIMARY));

    assert.throws(() =>
      reg.apply("apps", {
        kind: "share",
        employee: second,
        id: app.spec.id,
        hash: app.hash,
        confirm: true,
      }),
    );
    assert.throws(() =>
      reg.apply("studio", {
        kind: "share",
        employee: appsEmployee,
        id: app.spec.id,
        hash: app.hash,
        confirm: true,
      }),
    );

    reg.apply("studio", {
      kind: "share",
      employee: second,
      id: app.spec.id,
      hash: app.hash,
      confirm: true,
    });
    const secondNonce = reg.check("studio", app.spec.id, second).nonce;

    assertDenied(() => reg.check("apps", app.spec.id, second));
    assert.throws(() =>
      reg.apply("apps", {
        kind: "unshare",
        hash: app.hash,
        confirm: true,
        employee: second,
        id: app.spec.id,
        nonce: secondNonce,
      }),
    );
    assert.equal(reg.check("studio", app.spec.id, second).nonce, secondNonce);
  });
});

test("regrant rotates second employee nonce and rejects prior nonce", () => {
  withEnv(({ r, reg }) => {
    const second = hire(r, "studio");
    const app = install(reg, catalog[0]);

    reg.apply("studio", {
      kind: "share",
      employee: second,
      id: app.spec.id,
      hash: app.hash,
      confirm: true,
    });
    const firstNonce = reg.check("studio", app.spec.id, second).nonce;

    reg.apply("studio", {
      kind: "unshare",
      hash: app.hash,
      confirm: true,
      employee: second,
      id: app.spec.id,
      nonce: firstNonce,
    });
    assertDenied(() => reg.check("studio", app.spec.id, second));

    reg.apply("studio", {
      kind: "share",
      employee: second,
      id: app.spec.id,
      hash: app.hash,
      confirm: true,
    });
    const rotatedNonce = reg.check("studio", app.spec.id, second).nonce;
    assert.ok(rotatedNonce);
    assert.notEqual(rotatedNonce, firstNonce);

    assert.throws(() =>
      reg.apply("studio", {
        kind: "unshare",
        hash: app.hash,
        confirm: true,
        employee: second,
        id: app.spec.id,
        nonce: firstNonce,
      }),
    );
    assert.equal(reg.check("studio", app.spec.id, second).nonce, rotatedNonce);

    reg.apply("studio", {
      kind: "unshare",
      hash: app.hash,
      confirm: true,
      employee: second,
      id: app.spec.id,
      nonce: rotatedNonce,
    });
    assertDenied(() => reg.check("studio", app.spec.id, second));
  });
});

test("removing checklist revokes both primary and shared employee grants", () => {
  withEnv(({ r, reg }) => {
    const second = hire(r, "studio");
    const app = install(reg, catalog[0]);

    reg.apply("studio", {
      kind: "share",
      employee: second,
      id: app.spec.id,
      hash: app.hash,
      confirm: true,
    });
    assert.ok(reg.check("studio", app.spec.id, PRIMARY).nonce);
    assert.ok(reg.check("studio", app.spec.id, second).nonce);

    const removal = { kind: "remove", hash: app.hash, id: app.spec.id };
    for (const kind of ["remove", "suspend"]) {
      assert.throws(
        () =>
          reg.apply("studio", {
            ...removal,
            kind,
            shareDigest: app.shareDigest,
          }),
        /assignments changed/,
      );
      assert.throws(
        () => reg.apply("studio", { ...removal, kind }),
        /assignments changed/,
      );
      assert.ok(reg.check("studio", app.spec.id, second).nonce);
    }
    reg.apply("studio", {
      ...removal,
      shareDigest: reg.list("studio").installed[0].shareDigest,
    });

    assertDenied(() => reg.check("studio", app.spec.id, PRIMARY));
    assertDenied(() => reg.check("studio", app.spec.id, second));
    assert.throws(() =>
      reg.apply("studio", {
        kind: "share",
        employee: second,
        id: app.spec.id,
        hash: app.hash,
        confirm: true,
      }),
    );
  });
});

test("retired employee cannot be granted share and loses existing shared access", () => {
  withEnv(({ r, reg }) => {
    const retiredBefore = hire(r, "studio", "Rae");
    const second = hire(r, "studio", "Jay");
    const app = install(reg, catalog[0]);
    const primaryNonce = reg.check("studio", app.spec.id, PRIMARY).nonce;

    r.team.apply("studio", { kind: "retire", employee: retiredBefore });
    assert.throws(() =>
      reg.apply("studio", {
        kind: "share",
        employee: retiredBefore,
        id: app.spec.id,
        hash: app.hash,
        confirm: true,
      }),
    );
    assertDenied(() => reg.check("studio", app.spec.id, retiredBefore));

    reg.apply("studio", {
      kind: "share",
      employee: second,
      id: app.spec.id,
      hash: app.hash,
      confirm: true,
    });
    assert.ok(reg.check("studio", app.spec.id, second).nonce);

    r.team.apply("studio", { kind: "retire", employee: second });
    assertDenied(() => reg.check("studio", app.spec.id, second));
    assert.equal(reg.check("studio", app.spec.id, PRIMARY).nonce, primaryNonce);
  });
});

test("rejects sharing catalog[1] CRM extension", () => {
  withEnv(({ r, reg }) => {
    const second = hire(r, "studio");
    const crm = install(reg, catalog[1]);
    const primaryNonce = reg.check("studio", crm.spec.id, PRIMARY).nonce;
    assert.ok(primaryNonce);

    assert.throws(() =>
      reg.apply("studio", {
        kind: "share",
        employee: second,
        id: crm.spec.id,
        hash: crm.hash,
        confirm: true,
      }),
    );

    assertDenied(() => reg.check("studio", crm.spec.id, second));
    assert.equal(reg.check("studio", crm.spec.id, PRIMARY).nonce, primaryNonce);
  });
});
test("retiring the primary recipient disables all dependent shares while allowing cleanup", () => {
  withEnv(({ r, reg }) => {
    const employee = hire(r, "studio"),
      next = hire(r, "studio", "Jan"),
      app = install(reg);
    const grant = {
      kind: "share",
      employee,
      confirm: true,
      id: app.spec.id,
      hash: app.hash,
    };
    reg.apply("studio", grant);
    const nonce = reg.check("studio", app.spec.id, employee).nonce;
    r.team.apply("studio", { kind: "retire", employee: PRIMARY });
    assert.throws(() => reg.check("studio", app.spec.id, employee));
    assert.equal(reg.list("studio").installed[0].shares[0].enabled, false);
    assert.deepEqual(reg.checklists("studio"), []);
    assert.throws(() => reg.apply("studio", { ...grant, employee: next }));
    reg.apply("studio", { ...grant, kind: "unshare", nonce });
    assert.equal(reg.list("studio").installed[0].shares.length, 0);
  });
});
