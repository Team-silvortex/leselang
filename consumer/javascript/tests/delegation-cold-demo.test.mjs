import assert from "node:assert/strict";
import { execFile, fork } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { executorTest } from "../agent/delegation/authority-tests.mjs";

const demo = fileURLToPath(new URL("../agent/delegation-cold-demo.mjs", import.meta.url));
const launcher = fileURLToPath(new URL("../agent/delegation/restart-launcher.mjs", import.meta.url));
const fixture = JSON.parse(await readFile(new URL(
  "../../../fixtures/discovery/delegation-cold-v1.json", import.meta.url), "utf8"));

const pairs = [["node", "node"], ["rust", "rust"], ["rust", "node"], ["node", "rust"]];
for (const [writer, recovery] of pairs) {
  for (const [mode, scenario] of Object.entries(fixture.cases)) {
    test("a separate launcher runs after all three applications exit: " + writer + " -> " + recovery + " / " + mode,
      async () => {
        const args = writer === "node" && recovery === "node"
          ? (mode === "committed" ? [demo] : [demo, mode]) : [demo, mode, writer, recovery];
        const { stdout } = await promisify(execFile)(process.execPath, args, { timeout: 25000 });
        assert.deepEqual(JSON.parse(stdout), {
          writer, recovery, priorProcessesExited: true, freshLauncher: true, freshExecutor: true, freshReader: true,
          delivery: { status: "cancelled", error: "host_left", possiblePartialEffects: true },
          withoutGrant: "permission_denied", submit: "unknown_task", query: "verified",
          status: scenario.status, result: scenario.result, sameReceipt: scenario.jobs ? true : null,
          reads: 2 * scenario.reads, originalSubmissions: scenario.jobs, recoverySubmissions: 0,
          jobs: scenario.jobs, documents: scenario.documents, evidenceUnchanged: true, evidenceAgrees: true,
        });
      });
  }
}

executorTest("killing the launcher at commit leaves one independently recoverable document", { timeout: 20000 }, async ({ t, executor }) => {
  const root = await mkdtemp(join(tmpdir(), "lese-launcher-"));
  const flags = executor === "rust" ? ["--rust"] : [];
  const child = fork(launcher, [...flags, "submit-paused", root, "committed"], {
    execArgv: [], stdio: ["ignore", "ignore", "pipe", "ipc"],
  });
  let errors = "";
  child.stderr.setEncoding("utf8").on("data", chunk => { errors += chunk; });
  const closed = once(child, "close");
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await closed;
    await rm(root, { recursive: true, force: true });
  });
  const checkpoint = await Promise.race([once(child, "message").then(([message]) => message),
    closed.then(() => { throw new Error("missing commit barrier: " + errors); })]);
  assert.deepEqual(checkpoint, { submissions: 1, jobs: 1, reads: 0 });
  assert.equal(child.kill("SIGKILL"), true);
  assert.deepEqual(await closed, [null, "SIGKILL"]);
  const path = join(root, "jobs.sqlite");
  const before = await readFile(path);
  const { stdout } = await promisify(execFile)(process.execPath, [launcher, ...flags, "recover", root], { timeout: 10000 });
  const recovered = JSON.parse(stdout);
  assert.equal(recovered.implementation, executor);
  assert.equal(recovered.withoutGrant, "permission_denied");
  assert.equal(recovered.submit, "unknown_task");
  assert.deepEqual(recovered.snapshot, { submissions: 0, jobs: 1, reads: 4 });
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const docs = db.prepare("SELECT receipt, value FROM documents").all();
    assert.equal(docs.length, 1);
    assert.equal(docs[0].value, fixture.cases.committed.input);
    assert.deepEqual(recovered.observation, { status: "succeeded", receipt: docs[0].receipt,
      result: fixture.cases.committed.result });
  } finally { db.close(); }
  assert.deepEqual(await readFile(path), before);
});

test("damaged, missing or oversized restart notes fail before pairing without echoing data", async t => {
  const root = await mkdtemp(join(tmpdir(), "lese-notes-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const note = join(root, "intent.json");
  for (const bytes of ["private-marker", "private-marker".repeat(400), Buffer.from([0xff]), null]) {
    if (bytes === null) await rm(note);
    else await writeFile(note, bytes);
    await assert.rejects(promisify(execFile)(process.execPath, [launcher, "recover", root], { timeout: 10000 }),
      error => {
        assert.equal(error.stdout, "");
        assert.doesNotMatch(error.stderr, /private-marker/);
        assert.match(error.stderr, /Error: invalid_restart_record/);
        return true;
      });
    assert.deepEqual(await readdir(root), bytes === null ? [] : ["intent.json"]);
  }
});

executorTest("independent recovery launchers can read the same evidence concurrently without resubmitting", {}, async ({ t, executor }) => {
  const root = await mkdtemp(join(tmpdir(), "lese-readers-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  async function run(...args) {
    const { stdout } = await promisify(execFile)(process.execPath, [launcher, ...args], { timeout: 15000 });
    return JSON.parse(stdout);
  }
  const flags = executor === "rust" ? ["--rust"] : [];
  const original = await run(...flags, "submit", root, "committed");
  assert.equal(original.implementation, executor);
  const bytes = await readFile(join(root, "jobs.sqlite"));
  const note = await readFile(join(root, "intent.json"));
  await assert.rejects(run("submit", root, "rejected"), /job_store_exists/);
  await assert.rejects(run("--rust", "submit", root, "rejected"), /job_store_exists/);
  assert.deepEqual(await readFile(join(root, "intent.json")), note);
  const [left, right] = await Promise.all([run("recover", root), run("--rust", "recover", root)]);
  assert.deepEqual([left.implementation, right.implementation], ["node", "rust"]);
  for (const key of ["reader", "executor"]) assert.equal(new Set([original[key], left[key], right[key]]).size, 3);
  for (const outcome of [left, right]) {
    assert.equal(outcome.withoutGrant, "permission_denied");
    assert.equal(outcome.submit, "unknown_task");
    assert.deepEqual(outcome.snapshot, { submissions: 0, jobs: 1, reads: 4 });
    assert.equal(outcome.observation.status, "succeeded");
    assert.equal(outcome.observation.result, fixture.cases.committed.result);
  }
  assert.deepEqual(left.observation, right.observation);
  assert.deepEqual(await readFile(join(root, "intent.json")), note);
  assert.deepEqual(await readFile(join(root, "jobs.sqlite")), bytes);
});

test("a valid note from another store or a duplicate JSON name cannot select a job", async t => {
  const left = await mkdtemp(join(tmpdir(), "lese-success-"));
  const right = await mkdtemp(join(tmpdir(), "lese-failure-"));
  t.after(() => Promise.all([left, right].map(path => rm(path, { recursive: true, force: true }))));
  const run = (...args) => promisify(execFile)(process.execPath, [launcher, ...args], { timeout: 15000 });
  await run("submit", left, "committed");
  await run("submit", right, "rejected");
  const path = join(right, "jobs.sqlite"), note = join(right, "intent.json");
  const bytes = await readFile(path), original = await readFile(note, "utf8");
  await writeFile(note, await readFile(join(left, "intent.json")));
  await assert.rejects(run("recover", right), /Error: not_found/);
  await writeFile(note, '{"profile":"lese.restart",' + original.slice(1));
  await assert.rejects(run("recover", right), /Error: invalid_restart_record/);
  await writeFile(note, original);
  const { stdout } = await run("recover", right);
  const outcome = JSON.parse(stdout);
  assert.equal(outcome.observation.status, "failed");
  assert.equal(outcome.observation.result, null);
  assert.deepEqual(outcome.snapshot, { submissions: 0, jobs: 1, reads: 4 });
  assert.deepEqual(await readFile(path), bytes);
});

const proofTrial = JSON.parse(await readFile(new URL(
  "../../../fixtures/discovery/delegation-v2.json", import.meta.url), "utf8"));
for (const [writer, recovery, name] of [
  ["rust", "rust", "other_completed"], ["rust", "node", "other_after_failure"],
  ["node", "rust", "superseded"], ["node", "node", "lost_reply"],
]) {
  const scenario = proofTrial.cases[name];
  for (const [basis, conclusion] of Object.entries(scenario.conclusions)) {
    test("proof after launcher exit / " + name + " by " + basis, async () => {
      const { stdout } = await promisify(execFile)(process.execPath, [demo, name, writer, recovery, basis], { timeout: 25000 });
      assert.deepEqual(JSON.parse(stdout), {
        writer, recovery, priorProcessesExited: true, freshLauncher: true, freshExecutor: true, freshReader: true,
        delivery: { status: "unconfirmed", error: "participant_closed", possiblePartialEffects: true },
        withoutGrant: "permission_denied", submit: "unknown_task", query: "verified",
        status: scenario.request, result: scenario.result, sameReceipt: scenario.request === "unknown" ? null : true,
        basis, conclusion, goalState: scenario.goal, reads: 2 * scenario.reads,
        originalSubmissions: Number(scenario.request !== "unknown"), otherSubmissions: Number(!!scenario.other),
        recoverySubmissions: 0, jobs: scenario.jobs, documents: scenario.documents,
        evidenceUnchanged: true, evidenceAgrees: true,
      });
    });
  }
}

for (const [writer, recovery, name] of [
  ["rust", "rust", "lost_reply"], ["rust", "node", "other_completed"],
  ["node", "rust", "same_goal_twice"], ["node", "node", "other_after_failure"],
]) {
  test("account switch with separate owners / " + writer + " to " + recovery + " / " + name, async () => {
    const scenario = proofTrial.cases[name];
    const args = writer === "rust" && recovery === "rust" ? [] : [name, writer, recovery, "per_request"];
    const { stdout } = await promisify(execFile)(process.execPath, [demo, "--account-switch", ...args], { timeout: 25000 });
    const report = JSON.parse(stdout);
    assert.equal(report.writer, writer);
    assert.equal(report.recovery, recovery);
    assert.ok(report.freshLauncher && report.priorProcessesExited && report.freshExecutor && report.freshReader);
    assert.equal(report.delivery.status, "unconfirmed");
    assert.deepEqual(report.accountSwitch, {
      initialMismatch: "restart_not_eligible", sameReader: true, verifiedBeforeSwitch: true,
      oldGrantRevoked: true, wrongAccount: "restart_not_eligible",
      lateReply: { status: "cancelled", error: "account_changed", possiblePartialEffects: false },
      oldHandle: "not_found", oldApproval: "permission_denied",
    });
    assert.equal(report.withoutGrant, "permission_denied");
    assert.equal(report.submit, "unknown_task");
    assert.equal(report.query, "verified");
    assert.deepEqual([report.status, report.result], [scenario.request, scenario.result]);
    assert.equal(report.sameReceipt, scenario.request === "unknown" ? null : true);
    assert.equal(report.basis, "per_request");
    assert.equal(report.conclusion, scenario.conclusions.per_request);
    assert.equal(report.reads, 3 * scenario.reads);
    assert.equal(report.originalSubmissions, Number(scenario.request !== "unknown"));
    assert.equal(report.otherSubmissions, Number(!!scenario.other));
    assert.equal(report.recoverySubmissions, 0);
    assert.deepEqual([report.jobs, report.documents], [scenario.jobs, scenario.documents]);
    assert.ok(report.evidenceAgrees && report.evidenceUnchanged);
    assert.doesNotMatch(stdout, /"issuer"|"subject"|reader_subject|reviewer-7/);
  });
}

test("the account supervisor closes an unexpected login exchange without accepting a report", { timeout: 5000 }, async t => {
  const { demoAccountSource } = await import("../agent/delegation/account-trial.mjs");
  const root = await mkdtemp(join(tmpdir(), "lese-account-protocol-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const peer = join(root, "extra-login.mjs");
  await writeFile(peer, `
    import { once } from "node:events";
    process.send("next-login");
    await once(process, "message");
    process.send("next-login");
    await once(process, "disconnect");
    console.log("{}");
  `);
  await assert.rejects(demoAccountSource()(peer, "submit", []), /account_trial_failed/);
});
