import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJobService, openJobWindow } from "../agent/receipt-jobs.mjs";

const fixture = JSON.parse(await readFile(
  new URL("../../../fixtures/application-operations/receipt-jobs.json", import.meta.url), "utf8"));
const { sources, previous, current } = fixture;

async function result(window, source, args) {
  const outcome = await window.run(source, args);
  assert.equal(outcome.status, "verified", outcome.error);
  const report = JSON.parse(outcome.report);
  assert.equal(report.effects, 1);
  return report.result.value;
}

async function denied(window, source, args) {
  const outcome = await window.run(source, args);
  assert.equal(outcome.status, "failed");
  assert.equal(outcome.report, undefined);
  return outcome;
}

test("a host-issued receipt tracks the submitted intent through separate read-only VM runs", async t => {
  const jobs = createJobService();
  const writer = openJobWindow(jobs, { grants: () => ["jobs.submit"] });
  const reader = openJobWindow(jobs, { grants: () => ["jobs.read"] });
  t.after(() => { writer.close(); reader.close(); });

  const args = { key: current.key, value: current.value };
  const receipt = await result(writer, sources.submit, args);
  assert.ok(typeof receipt === "string" && receipt !== current.key);
  assert.equal(await result(reader, sources.lookup, { key: current.key }), receipt);
  const inspect = async () => JSON.parse(await result(reader, sources.observe, { receipt }));
  assert.deepEqual(await inspect(), { receipt, status: "queued", result: null });
  await denied(writer, sources.submit, { key: current.key, value: previous.value });
  await denied(reader, sources.submit, { key: fixture.unknown_key, value: current.value });
  assert.equal(jobs.size, 1);

  writer.close();
  jobs.start(receipt);
  assert.deepEqual(await inspect(), { receipt, status: "running", result: null });
  jobs.succeed(receipt, "this result");
  assert.deepEqual(await inspect(), { receipt, status: "succeeded", result: "this result" });
  assert.equal(await result(reader, sources.lookup, { key: fixture.unknown_key }), null);
  assert.equal(await result(reader, sources.observe, { receipt: fixture.unknown_receipt }), null);
});

test("window loss after commit is reconciled with fresh read authority, including a failed job after a previous success", async t => {
  const jobs = createJobService();
  const old = jobs.submit(previous.key, previous.value);
  jobs.start(old);
  jobs.succeed(old, previous.result);
  let submits = 0;
  const endpoint = {
    ...jobs,
    submit(key, value) {
      submits++;
      const receipt = jobs.submit(key, value);
      // Close the window after storing the job but before the worker receives
      // the successful action reply. The application service stays alive.
      writer.close();
      return receipt;
    },
  };
  const writer = openJobWindow(endpoint, { grants: () => ["jobs.submit", "jobs.read"] });
  t.after(() => writer.close());
  const lost = await denied(writer, sources.submit, { key: current.key, value: current.value });
  assert.equal(lost.possiblePartialEffects, true);
  assert.equal(submits, 1);
  assert.equal(jobs.size, 2);
  await denied(writer, sources.lookup, { key: current.key });
  jobs.start(jobs.lookup(current.key));

  let grants = [];
  const reopened = openJobWindow(endpoint, { grants: () => grants });
  t.after(() => reopened.close());
  await denied(reopened, sources.lookup, { key: current.key });
  await denied(reopened, sources.observe, { receipt: old });
  grants = ["jobs.read"];
  const receipt = await result(reopened, sources.lookup, { key: current.key });
  assert.notEqual(receipt, old);
  const inspect = async id => JSON.parse(await result(reopened, sources.observe, { receipt: id }));
  assert.deepEqual(await inspect(receipt), { receipt, status: "running", result: null });
  assert.deepEqual(await inspect(old), { receipt: old, status: "succeeded", result: previous.result });
  jobs.fail(receipt);
  assert.deepEqual(await inspect(receipt), { receipt, status: "failed", result: null });
  await denied(reopened, sources.submit, { key: current.key, value: current.value });
  assert.equal(submits, 1);
  assert.equal(jobs.size, 2);
});

test("a stale result from the application reader cannot masquerade as the requested job", async t => {
  const jobs = createJobService();
  const old = jobs.submit(previous.key, previous.value);
  jobs.start(old);
  jobs.succeed(old, previous.result);
  const receipt = jobs.submit(current.key, current.value);
  jobs.start(receipt);
  jobs.fail(receipt);
  // Model a results panel that still exposes its last successful run.
  const stale = openJobWindow({ ...jobs, observe: () => jobs.observe(old) }, { grants: () => ["jobs.read"] });
  t.after(() => stale.close());
  await denied(stale, sources.observe, { receipt });
  assert.deepEqual(jobs.observe(receipt), { receipt, status: "failed", result: null });
});

test("a job finishing between observe and verification requires a fresh read", async t => {
  const jobs = createJobService();
  const receipt = jobs.submit(current.key, current.value);
  jobs.start(receipt);
  const reads = [];
  const reader = openJobWindow({ ...jobs, observe(id) {
    const snapshot = jobs.observe(id);
    reads.push(snapshot.status);
    if (reads.length === 1) jobs.fail(id);
    return snapshot;
  } }, { grants: () => ["jobs.read"] });
  t.after(() => reader.close());

  const stale = await denied(reader, sources.observe, { receipt });
  assert.equal(stale.error, "application_verification_failed");
  assert.deepEqual(reads, ["running", "failed"]);
  assert.deepEqual(JSON.parse(await result(reader, sources.observe, { receipt })),
    { receipt, status: "failed", result: null });
  assert.equal(jobs.size, 1);
});

for (const when of ["during readback", "before delivery"]) {
  test(`revocation ${when} withholds the worker report from the window`, async t => {
    const jobs = createJobService();
    const receipt = jobs.submit(current.key, current.value);
    let reads = 0, granted = true;
    const reader = openJobWindow({ ...jobs, observe(id) {
      const snapshot = jobs.observe(id);
      if (++reads === 2) {
        if (when === "during readback") granted = false;
        else queueMicrotask(() => { granted = false; });
      }
      return snapshot;
    } }, { grants: () => granted ? ["jobs.read"] : [] });
    t.after(() => reader.close());

    const outcome = await denied(reader, sources.observe, { receipt });
    assert.equal(outcome.error, when === "during readback" ? "application_verification_failed" : "job_report_withheld");
    assert.equal(reads, 2);
    await denied(reader, sources.observe, { receipt });
    assert.equal(reads, 2);
    assert.equal(jobs.size, 1);
  });
}
