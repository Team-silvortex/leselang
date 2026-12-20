import assert from "node:assert/strict";
import test from "node:test";
import { createGuardedSubmitApplication, guardedSubmitSource, readSubmitReasonSource } from "../agent/guarded-submit.mjs";
import { runGuardedProgram } from "../agent/guarded-submit-worker.mjs";

async function readReason(app, expected) {
  const report = await runGuardedProgram(app, readSubmitReasonSource, {
    beforeRequest(request) { assert.ok(["gui.list", "gui.find", "gui.observe"].includes(request.operation)); },
  });
  assert.deepEqual(report.result, { type: "string", value: expected });
  const button = report.objects_after.find(row => row.identifier === "submit");
  assert.equal(button.value, expected);
  assert.equal(button.enabled, expected === "ready");
}

test("a confirmed submission and its refusal reasons are readable through the GUI worker", async () => {
  const jobs = [], app = createGuardedSubmitApplication({ onSubmit: value => jobs.push(value) });
  await readReason(app, "ready");
  app.edit("37 N");
  await readReason(app, "draft_conflict");
  assert.throws(() => app.submitManually(), /draft_conflict/);
  assert.deepEqual((await runGuardedProgram(app, guardedSubmitSource)).result, { type: "boolean", value: false });
  assert.deepEqual(jobs, []);

  app.confirm();
  const first = await runGuardedProgram(app, guardedSubmitSource);
  assert.deepEqual(first.result, { type: "boolean", value: true });
  await readReason(app, "busy");
  assert.throws(() => app.submitManually(), /busy/);
  const repeat = await runGuardedProgram(app, guardedSubmitSource, {
    beforeRequest(request) { assert.notEqual(request.operation, "gui.click"); },
  });
  assert.deepEqual(repeat.result, { type: "boolean", value: false });
  assert.deepEqual(jobs, ["37 N"]);
  app.invalidateContext();
  await readReason(app, "stale_context");
  assert.throws(() => app.submitManually(), /stale_context/);
});

test("human editing after observation fences the old click, even after same-value confirmation", async () => {
  for (const confirmSame of [false, true]) {
    const jobs = [], app = createGuardedSubmitApplication({ onSubmit: value => jobs.push(value) });
    const clicks = [];
    const report = await runGuardedProgram(app, guardedSubmitSource, {
      beforeRequest(request) {
        if (request.operation !== "gui.click") return;
        app.edit(confirmSame ? "350 N" : "37 N");
        if (confirmSame) app.confirm();
      },
      beforeReply(request, reply) {
        if (request.operation === "gui.click") clicks.push([reply.status, reply.error]);
      },
    });
    assert.equal(report.status, "failed");
    assert.deepEqual(clicks, [["rejected", "stale_revision"]]);
    assert.deepEqual(jobs, []);
    assert.deepEqual(app.snapshot(), { draft: confirmSame ? "350 N" : "37 N", confirmed: "350 N",
      reason: confirmSame ? "ready" : "draft_conflict", submissions: 0 });
  }
});

test("editing or retiring the context while an invoked click waits prevents the commit", async () => {
  for (const cause of ["draft_conflict", "stale_context"]) {
    const jobs = [], entered = Promise.withResolvers(), resume = Promise.withResolvers(), clicks = [];
    const app = createGuardedSubmitApplication({ onSubmit: value => jobs.push(value),
      beforeCommit() { entered.resolve(); return resume.promise; } });
    const pending = runGuardedProgram(app, guardedSubmitSource, { beforeReply(request, reply) {
      if (request.operation === "gui.click") clicks.push([reply.status, reply.error]);
    } });
    try {
      await Promise.race([entered.promise, pending.then(() => assert.fail("click did not reach the handler"))]);
      if (cause === "draft_conflict") app.edit("37 N"); else app.invalidateContext();
    } finally { resume.resolve(); }
    assert.equal((await pending).status, "failed");
    assert.deepEqual(clicks, [["uncertain", "stale_revision"]]);
    assert.deepEqual(jobs, []);
    assert.equal(app.snapshot().draft, cause === "draft_conflict" ? "37 N" : "350 N");
    await readReason(app, cause);
  }
});

test("a callback that loses its receipt after handing off a task never replays the submission", async () => {
  const jobs = [], app = createGuardedSubmitApplication({ onSubmit(value) {
    jobs.push(value);
    throw new Error("acknowledgement unavailable");
  } });
  const report = await runGuardedProgram(app, guardedSubmitSource);
  assert.equal(report.status, "failed");
  assert.equal(report.possible_partial_effects, true);
  await readReason(app, "busy");
  assert.deepEqual((await runGuardedProgram(app, guardedSubmitSource)).result, { type: "boolean", value: false });
  assert.deepEqual(jobs, ["350 N"]);
  assert.equal(app.snapshot().submissions, 1);
});
