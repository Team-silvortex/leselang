import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createGuardedSubmitApplication, guardedSubmitSource, readSubmitReasonSource } from "../agent/guarded-submit.mjs";
import { runGuardedProgram } from "../agent/guarded-submit-worker.mjs";
import { createJobService, openJobWindow } from "../agent/receipt-jobs.mjs";
import { createReceiptView } from "../agent/receipt-view.mjs";

const { previous, current, sources } = JSON.parse(await readFile(
  new URL("../../../fixtures/application-operations/receipt-jobs.json", import.meta.url), "utf8"));

async function readValue(window, source, args) {
  const outcome = await window.run(source, args);
  assert.equal(outcome.status, "verified", outcome.error);
  const { result, effects } = JSON.parse(outcome.report);
  assert.equal(effects, 1);
  return result.value;
}

test("a guarded GUI submits one confirmed job and a fresh read-only window presents its own outcome", async t => {
  const jobs = createJobService();
  const oldReceipt = jobs.submit(previous.key, previous.value);
  jobs.start(oldReceipt);
  jobs.succeed(oldReceipt, previous.result);
  const first = openJobWindow(jobs, { grants: () => ["jobs.read"] });
  t.after(() => first.close());
  let displayed;
  const render = snapshot => { displayed = snapshot; };
  const oldView = createReceiptView(render);
  oldView.select(oldReceipt);
  const previousObservation = JSON.parse(await readValue(first, sources.observe, { receipt: oldReceipt }));
  await oldView.refresh(() => previousObservation);
  assert.equal(displayed.result, previous.result);
  const delayed = Promise.withResolvers();
  const late = oldView.refresh(() => delayed.promise);

  const submitted = [];
  const form = createGuardedSubmitApplication({ onSubmit(value) {
    submitted.push(value);
    return jobs.submit(current.key, value);
  } });
  const stale = await runGuardedProgram(form, guardedSubmitSource, { beforeRequest(request) {
    if (request.operation === "gui.click") form.edit(current.value);
  } });
  assert.equal(stale.status, "failed");
  assert.equal((await runGuardedProgram(form, readSubmitReasonSource)).result.value, "draft_conflict");
  assert.equal(form.snapshot().draft, current.value);
  assert.deepEqual(submitted, []);
  assert.equal(jobs.lookup(current.key), null);
  form.confirm();
  assert.equal((await runGuardedProgram(form, guardedSubmitSource)).result.value, true);
  assert.equal((await runGuardedProgram(form, readSubmitReasonSource)).result.value, "busy");
  form.invalidateContext();
  first.close();
  oldView.close();
  const receipt = jobs.lookup(current.key);
  assert.notEqual(receipt, oldReceipt);
  jobs.start(receipt);
  jobs.fail(receipt);

  let grants = [];
  const reopened = openJobWindow(jobs, { grants: () => grants });
  t.after(() => reopened.close());
  assert.equal((await reopened.run(sources.lookup, { key: current.key })).status, "failed");
  grants = ["jobs.read"];
  const found = await readValue(reopened, sources.lookup, { key: current.key });
  assert.equal(found, receipt);
  const view = createReceiptView(render);
  view.select(found);
  await view.refresh(async id => JSON.parse(await readValue(reopened, sources.observe, { receipt: id })));
  delayed.resolve(previousObservation);
  assert.equal(await late, false);
  assert.deepEqual(displayed, { receipt, status: "failed", result: null });
  assert.deepEqual(submitted, [current.value]);
  assert.equal(jobs.size, 2);
});

test("a new selection clears the old output and out-of-order observations cannot replace it", async () => {
  let shown;
  const view = createReceiptView(snapshot => { shown = snapshot; });
  const previous = { receipt: "older", status: "succeeded", result: "previous output" };
  view.select(previous.receipt);
  await view.refresh(() => previous);
  view.select("current");
  assert.equal(shown, null);
  await assert.rejects(view.refresh(() => previous), /invalid_job_snapshot/);
  const delayed = Promise.withResolvers();
  const late = view.refresh(() => delayed.promise);
  const failed = { receipt: "current", status: "failed", result: null };
  await view.refresh(() => failed);
  delayed.resolve({ receipt: "current", status: "running", result: null });
  assert.equal(await late, false);
  assert.deepEqual(shown, failed);
  await assert.rejects(view.refresh(() => ({ ...failed, result: previous.result })), /invalid_job_snapshot/);
  assert.equal(shown, null);
});
