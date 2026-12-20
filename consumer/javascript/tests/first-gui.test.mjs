import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { firstReview } from "../agent/first-review.mjs";
import { runGuardedProgram } from "../agent/guarded-submit-worker.mjs";

const command = fileURLToPath(new URL("../first-gui.mjs", import.meta.url));

function run(args) {
  // The original JavaScript entry point should run without TypeScript support.
  const result = spawnSync(process.execPath, ["--no-experimental-strip-types", command, ...args], {
    cwd: tmpdir(), encoding: "utf8", timeout: 20_000,
  });
  assert.ifError(result.error);
  assert.equal(result.signal, null, result.stderr);
  return result;
}

const cases = [
  { name: "an explicit review grant commits once", args: ["--allow-review"], exit: 0,
    grant: "review.click", status: "ok", error: null, verified: true, value: "done", writes: 1 },
  { name: "a missing grant leaves the review pending", args: [], exit: 1,
    grant: null, status: "rejected", error: "not_clickable", verified: false, value: "pending", writes: 0 },
  { name: "a failed acknowledgement retains the one completed review", args: ["--allow-review", "--fail-after-commit"], exit: 1,
    grant: "review.click", status: "uncertain", error: "adapter_failed", verified: false, value: "done", writes: 1 },
];

for (const scenario of cases) {
  test(`first GUI workflow: ${scenario.name}`, () => {
    const result = run(scenario.args);
    assert.equal(result.status, scenario.exit, result.stderr);
    const lines = result.stdout.trimEnd().split(/\r?\n/);
    assert.equal(lines.length, 1, "one outcome record per invocation");
    assert.ok(lines[0], result.stderr);
    const record = JSON.parse(lines[0]);
    assert.deepEqual(record.control, { identifier: "review", role: "button", value: "pending" });
    assert.equal(record.grant, scenario.grant);
    assert.deepEqual(record.click, { status: scenario.status, error: scenario.error });
    assert.equal(record.execution, scenario.verified ? "reported" : "failed");
    assert.equal(record.verified, scenario.verified);
    assert.deepEqual(record.readback, { value: scenario.value, clicks: scenario.writes });
    assert.deepEqual(record.application, { status: scenario.value, completions: scenario.writes });
    assert.equal(record.readbackMatchesApplication, true);
  });
}

test("first GUI workflow documents its switches and rejects invalid arguments", () => {
  const help = run(["--help"]);
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /--allow-review/);
  assert.match(help.stdout, /--fail-after-commit/);
  for (const args of [["--unknown"], ["--allow-review", "--allow-review"]]) {
    const result = run(args);
    assert.equal(result.status, 2, result.stderr);
  }
});

test("first GUI help is available before the SDK is built", async t => {
  const directory = await mkdtemp(join(tmpdir(), "first-gui-help-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const entry = join(directory, "first-gui.mjs");
  await copyFile(command, entry);
  const result = spawnSync(process.execPath, [entry, "--help"], { encoding: "utf8" });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /--allow-review/);
});

test("a lost click reply still leads to a fresh read-only check and no second write", async () => {
  let runs = 0;
  const outcome = await firstReview({ allowReview: true }, (app, source, options) => {
    if (++runs === 1) {
      return runGuardedProgram(app, source, { beforeReply(request, reply) {
        options.beforeReply(request, reply);
        if (request.operation === "gui.click") throw new Error("lost click reply");
      } });
    }
    return runGuardedProgram(app, source, { ...options, beforeRequest(request) {
      assert.ok(["gui.list", "gui.find", "gui.observe"].includes(request.operation));
    } });
  });
  assert.equal(runs, 2);
  assert.equal(outcome.execution, "unavailable");
  assert.equal(outcome.verified, false);
  assert.deepEqual(outcome.readback, { value: "done", clicks: 1 });
  assert.equal(outcome.readbackMatchesApplication, true);
  assert.deepEqual(outcome.application, { status: "done", completions: 1 });
});

test("an unavailable readback leaves the worker's success unverified", async () => {
  let runs = 0;
  const outcome = await firstReview({ allowReview: true }, (app, source, options) => {
    if (++runs === 2) return Promise.reject(new Error("readback unavailable"));
    return runGuardedProgram(app, source, options);
  });
  assert.equal(runs, 2);
  assert.equal(outcome.execution, "reported");
  assert.equal(outcome.verified, false);
  assert.equal(outcome.readback, null);
  assert.equal(outcome.readbackMatchesApplication, null);
  assert.deepEqual(outcome.application, { status: "done", completions: 1 });
});

test("a readback that disagrees with the application cannot verify the click", async () => {
  let runs = 0;
  const outcome = await firstReview({ allowReview: true }, async (...args) => {
    const report = await runGuardedProgram(...args);
    if (++runs === 2) {
      report.result.value = "pending";
      report.objects_after.find(row => row.identifier === "review").value = "pending";
    }
    return report;
  });
  assert.equal(outcome.execution, "reported");
  assert.equal(outcome.verified, false);
  assert.equal(outcome.readback.value, "pending");
  assert.equal(outcome.readbackMatchesApplication, false);
  assert.deepEqual(outcome.application, { status: "done", completions: 1 });
});

test("an unreadable control row preserves the application's write as unverified", async () => {
  let runs = 0;
  const outcome = await firstReview({ allowReview: true }, async (...args) => {
    const report = await runGuardedProgram(...args);
    if (++runs === 2) report.objects_after = [null];
    return report;
  });
  assert.equal(outcome.execution, "reported");
  assert.equal(outcome.verified, false);
  assert.equal(outcome.readback, null);
  assert.equal(outcome.readbackMatchesApplication, null);
  assert.deepEqual(outcome.application, { status: "done", completions: 1 });
});

test("the action report cannot serve as the independent readback", async () => {
  let action;
  const outcome = await firstReview({ allowReview: true }, async (...args) => {
    const report = await runGuardedProgram(...args);
    action ??= report;
    return action;
  });
  assert.equal(outcome.execution, "reported");
  assert.equal(outcome.verified, false);
  assert.equal(outcome.readback, null);
  assert.deepEqual(outcome.application, { status: "done", completions: 1 });
});

test("a previous read-only report cannot verify a new click without a fresh observation", async () => {
  let previousProbe;
  await firstReview({ allowReview: true }, async (...args) => {
    previousProbe = await runGuardedProgram(...args);
    return previousProbe;
  });
  let runs = 0;
  const outcome = await firstReview({ allowReview: true }, (...args) =>
    ++runs === 1 ? runGuardedProgram(...args) : previousProbe);
  assert.equal(outcome.execution, "reported");
  assert.equal(outcome.verified, false);
  assert.equal(outcome.readback, null);
  assert.deepEqual(outcome.application, { status: "done", completions: 1 });
});

for (const [stage, field] of [["execution", "objects_after"], ["readback", "objects_before"]]) {
  test(`a contradictory ${stage} snapshot cannot verify the real write`, async () => {
    let runs = 0;
    const outcome = await firstReview({ allowReview: true }, async (...args) => {
      const report = await runGuardedProgram(...args);
      if ((++runs === 1 ? "execution" : "readback") === stage) report[field][0].enabled = true;
      return report;
    });
    assert.equal(outcome.verified, false);
    assert.deepEqual(outcome.readback, { value: "done", clicks: 1 });
    assert.deepEqual(outcome.application, { status: "done", completions: 1 });
  });
}

for (const field of ["fuel_remaining", "effects", "objects_before", "objects_after"]) {
  test(`an action report missing ${field} leaves the real write unverified`, async () => {
    let runs = 0;
    const outcome = await firstReview({ allowReview: true }, async (...args) => {
      const report = await runGuardedProgram(...args);
      if (++runs === 1) delete report[field];
      return report;
    });
    assert.equal(outcome.execution, "unavailable");
    assert.equal(outcome.verified, false);
    assert.deepEqual(outcome.readback, { value: "done", clicks: 1 });
    assert.deepEqual(outcome.application, { status: "done", completions: 1 });
  });
}
