import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { batchTransport, createBatchView } from "../agent/batch-observation.mjs";
import { createJobService, jobPrograms, openJobWindow } from "../agent/receipt-jobs.mjs";

const sample = JSON.parse(await readFile(new URL(
  "../../../fixtures/application-operations/batch-evidence.json", import.meta.url)));
const { request, observations, completed } = sample;
const cases = Object.fromEntries(observations.map(item => [item.name, item]));
const target = { runId: "B", inputVersion: request.inputVersion, total: request.total };
const signal = () => AbortSignal.timeout(10000);

test("a verified terminal read can lack a decision and a fresh observation never submits again", async () => {
  const jobs = createJobService(), submissions = [];
  const writer = openJobWindow({ ...jobs, submit(key, value) {
    submissions.push({ key, value });
    return jobs.submit(key, value);
  } }, { grants: () => ["jobs.submit"] });
  const args = { key: request.key, value: request.inputVersion };
  try {
    assert.equal((await writer.run(jobPrograms.submit, args)).status, "verified");
  } finally { writer.close(); }
  const runId = jobs.lookup(args.key);
  jobs.start(runId);
  jobs.succeed(runId, "computed");
  const before = jobs.observe(runId);
  const shown = [];
  const view = createBatchView(value => shown.push(value));
  view.select({ ...target, runId });
  let snapshot = { ...completed, runId, inputVersion: request.inputVersion };
  const first = await view.refresh(() => snapshot, signal());
  assert.deepEqual(first, { verification: { verified: true }, effects: 2, decision: cases.missing.expected });
  assert.deepEqual(shown, [null, cases.missing.expected]);
  snapshot = { ...snapshot, selection: cases.winner.selection };
  const second = await view.refresh(() => snapshot, signal());
  assert.deepEqual(second, { verification: { verified: true }, effects: 2, decision: cases.winner.expected });
  assert.deepEqual(shown, [null, cases.missing.expected, cases.winner.expected]);
  assert.deepEqual(submissions, [args]);
  assert.equal(jobs.size, 1);
  assert.deepEqual(jobs.observe(runId), before);
});

test("verified values keep missing, negative, positive and contradictory evidence distinct", async () => {
  const view = createBatchView(() => {});
  view.select(target);
  for (const { name, selection, expected } of observations) {
    const report = { ...target, ...completed, selection };
    const read = await view.refresh(() => report, signal());
    assert.deepEqual(read, { verification: { verified: true }, effects: 2, decision: expected }, name);
  }
});

test("only a complete internally consistent report can settle a selection", async () => {
  const view = createBatchView(() => {});
  view.select(target);
  const winner = cases.winner.selection;
  for (const [patch, state] of [
    [{ status: "running", completed: 2 }, "unknown"],
    [{ status: "failed" }, "unknown"],
    [{ selection: { outcome: "infeasible" } }, "unknown"],
    [{ selection: {}, completed: 11 }, "conflict"],
    [{ selection: winner, total: 11, completed: 11 }, "conflict"],
    [{ selection: winner, completed: 13 }, "conflict"],
    [{ selection: winner, completed: "12" }, "conflict"],
    [{ selection: { ...winner, ids: ["D2", "D2"] } }, "conflict"],
    [{ selection: { ...winner, ids: [""] } }, "conflict"],
    [{ selection: { ...winner, ids: "D2" } }, "conflict"],
    [{ selection: { outcome: "invalid", ids: [] } }, "conflict"],
  ]) {
    const read = await view.refresh(() => ({ ...target, ...completed, ...patch }), signal());
    assert.equal(read.verification.verified, true);
    assert.equal(read.decision.state, state);
    assert.equal(read.decision.ids, undefined);
  }
});

function intercept(afterWorker) {
  return () => {
    const transport = batchTransport();
    return { ...transport, async execute(run, signal) {
      const report = await transport.execute(run, signal);
      await afterWorker();
      return report;
    } };
  };
}

test("a worker read followed by a changed control retains the SDK mismatch and no decision", async () => {
  const shown = [];
  let current = { ...target, ...completed, selection: cases.winner.selection };
  const view = createBatchView(value => shown.push(value), intercept(() => {
    current = { ...current, runId: "C" };
  }));
  view.select(target);
  const result = await view.refresh(() => current, signal());
  assert.equal(result.effects, 2);
  assert.equal(result.verification.verified, false);
  assert.equal(result.verification.diagnostic.code, "after_observation_mismatch");
  assert.equal(result.decision, null);
  assert.deepEqual(shown, [null]);
});

test("a stable value for a different batch or input version cannot update the selected page", async () => {
  const shown = [];
  const view = createBatchView(value => shown.push(value));
  view.select(target);
  for (const patch of [{ runId: "C" }, { inputVersion: "revision-8" }, { inputVersion: undefined }]) {
    const report = { ...target, ...completed, selection: cases.winner.selection, ...patch };
    assert.deepEqual(await view.refresh(() => report, signal()), {
      verification: { verified: true }, effects: 2, decision: null, withheld: "stale_context",
    });
    assert.deepEqual(shown, [null]);
  }
});

test("a batch switch, return visit or newer read retires the pending publication", async () => {
  for (const change of ["switch", "return", "refresh"]) {
    const reached = Promise.withResolvers(), release = Promise.withResolvers(), shown = [];
    let first = true;
    const view = createBatchView(value => shown.push(value), intercept(async () => {
      if (first) { first = false; reached.resolve(); await release.promise; }
    }));
    const selected = { ...target };
    view.select(selected);
    const pending = view.refresh(() => ({ ...target, ...completed, selection: cases.winner.selection }), signal());
    await Promise.race([reached.promise, pending.then(() => assert.fail("read missed the barrier"))]);
    try {
      if (change === "refresh") {
        await view.refresh(() => ({ ...target, ...completed }), signal());
        assert.deepEqual(shown.at(-1), cases.missing.expected);
      } else {
        selected.runId = "C";
        view.select(selected);
        if (change === "return") view.select(target);
      }
    } finally { release.resolve(); }
    const before = structuredClone(shown);
    assert.deepEqual(await pending, {
      verification: { verified: true }, effects: 2, decision: null, withheld: "stale_context",
    }, change);
    assert.deepEqual(shown, before, change);
  }
});

test("the application must supply a bounded input identity before observing a batch", async () => {
  const view = createBatchView(() => {});
  for (const invalid of [null, { ...target, runId: "" }, { ...target, inputVersion: undefined },
    { ...target, runId: "x".repeat(129) }, { ...target, total: 0 }, { ...target, total: 1.5 }]) {
    view.select(target);
    assert.throws(() => view.select(invalid), /invalid_batch/);
    await assert.rejects(view.refresh(() => ({ ...target, ...completed }), signal()), /no_batch_selected/);
  }
});

test("missing progress evidence stays unknown and a conflicting candidate count cannot establish a finding", async () => {
  const view = createBatchView(() => {});
  view.select(target);
  const yes = cases.winner.selection, no = cases.none.selection;
  for (const [patch, state] of [
    [{ completed: undefined }, "unknown"], [{ total: undefined }, "unknown"],
    [{ selection: { ...no, feasibleCount: 1 } }, "conflict"],
    [{ selection: { ...yes, feasibleCount: 0 } }, "conflict"],
    [{ selection: { ...yes, feasibleCount: 13 } }, "conflict"],
    [{ selection: { ...yes, feasibleCount: 2 } }, "feasible"],
  ]) {
    const { decision } = await view.refresh(() => ({ ...target, ...completed, selection: yes, ...patch }), signal());
    assert.equal(decision.state, state);
  }
});

test("the batch examples run separately and report the retained write and per-request counts", async () => {
  async function run(name) {
    const entry = fileURLToPath(new URL(name, import.meta.url));
    const { stdout } = await promisify(execFile)(process.execPath, [entry], { timeout: 20000 });
    assert.ok(stdout.length, "missing report from " + name);
    return JSON.parse(stdout);
  }
  assert.deepEqual(await run("../agent/batch-observation.mjs"), {
    submissions: 1, jobs: 1, status: "succeeded",
    reads: [cases.missing, cases.winner].map(({ expected }) => ({
      verification: { verified: true }, effects: 2, decision: expected,
    })),
  });
  assert.deepEqual(await run("../agent/result-sources.mjs"), {
    accepted: { complete: true, contributions: sample.contributions, pages: 1 },
    duplicate: { complete: false, reason: "duplicate_job" },
    missing: { complete: false, reason: "missing_job" },
    wrongVersion: { complete: false, reason: "input_mismatch" },
    swapped: { complete: false, reason: "source_mismatch" },
  });
});

test("withdrawn read authority withholds the decision when the worker has already replied", async () => {
  const shown = [], stop = new AbortController();
  let replies = 0;
  const view = createBatchView(value => shown.push(value), intercept(() => {
    replies++;
    stop.abort();
  }));
  view.select(target);
  const read = () => ({ ...target, ...completed, selection: cases.winner.selection });
  await assert.rejects(view.refresh(read, stop.signal), { name: "AbortError" });
  await assert.rejects(view.refresh(read, stop.signal), { name: "AbortError" });
  assert.equal(replies, 1);
  assert.deepEqual(shown, [null]);
});

test("leaving the batch page invalidates an in-flight read even without a replacement selection", async () => {
  const shown = [];
  const view = createBatchView(value => shown.push(value), intercept(() => view.clear()));
  view.select(target);
  const report = { ...target, ...completed, selection: cases.winner.selection };
  const pending = await view.refresh(() => report, signal());
  assert.equal(pending.withheld, "stale_context");
  assert.equal(pending.decision, null);
  assert.deepEqual(shown, [null, null]);
  await assert.rejects(view.refresh(() => report, signal()), /no_batch_selected/);
});

test("an owner withholding the report yields no finding until a separate explicit read", async () => {
  const shown = [];
  const view = createBatchView(value => shown.push(value));
  view.select(target);
  let attempts = 0;
  await assert.rejects(view.refresh(() => {
    attempts++;
    throw new Error("report_not_ready");
  }, signal()), /report_not_ready/);
  assert.equal(attempts, 1);
  assert.deepEqual(shown, [null]);
  const accepted = await view.refresh(() => ({ ...target, ...completed, selection: cases.none.selection }), signal());
  assert.deepEqual(accepted.decision, cases.none.expected);
  assert.deepEqual(shown, [null, cases.none.expected]);
});
