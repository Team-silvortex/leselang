// Install the public Bridge in an isolated application. Supply the Rust B
// and JS peers only, with no GUI application, Node authority or worker.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const source = relative => fileURLToPath(new URL("../../../" + relative, import.meta.url));
const agent = "consumer/javascript/agent/";
const fixture = "fixtures/discovery/delegation-cold-v1.json";
const rules = "fixtures/discovery/delegation-v2.json";

test("an installed Bridge and one embedded Rust executor recover without a standalone worker", { timeout: 60000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "lese-installed-jobs-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const run = async (command, args, cwd = root) =>
    (await promisify(execFile)(command, args, { cwd, timeout: 15000 })).stdout;
  const flags = ["--ignore-scripts", "--offline", "--cache", join(root, "empty-cache")];
  const [archive] = JSON.parse(await run("npm", ["pack", ...flags, "--json", "--pack-destination", root],
    source("packages/javascript")));
  await writeFile(join(root, "package.json"), '{"name":"external-job-client","private":true,"type":"module"}');
  await run("npm", ["install", ...flags, "--no-audit", "--no-fund", join(root, archive.filename)]);
  const suffix = process.platform === "win32" ? ".exe" : "";
  const modules = [
    "delegation-cold-demo", "remote-log", "delegation/contract", "delegation/native-pipe", "delegation/process",
    "delegation/restart-launcher", "delegation/account-trial", "directory/call-log", "directory/child", "directory/directory",
    "directory/accounts", "directory/process", "directory/records",
  ];
  for (const path of [fixture, rules, "fixtures/discovery/delegation-v1.json", "target/lean/leselang-job-authority" + suffix,
    ...modules.map(name => agent + name + ".mjs")]) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await copyFile(source(path), join(root, path));
  }

  const { cases } = JSON.parse(await readFile(join(root, fixture), "utf8"));
  for (const [mode, expected] of Object.entries(cases)) {
    const report = JSON.parse(await run(process.execPath, [agent + "delegation-cold-demo.mjs", mode, "rust"]));
    assert.deepEqual([report.writer, report.recovery], ["rust", "rust"]);
    assert.equal(report.query, "verified");
    assert.deepEqual([report.status, report.result, report.jobs, report.documents],
      [expected.status, expected.result, expected.jobs, expected.documents]);
    assert.equal(report.evidenceAgrees, true);
    assert.equal(report.evidenceUnchanged, true);
    assert.equal(report.recoverySubmissions, 0);
    assert.equal(report.withoutGrant, "permission_denied");
    assert.equal(report.submit, "unknown_task");
  }
  const trials = JSON.parse(await readFile(join(root, rules), "utf8"));
  for (const [name, trial] of Object.entries(trials.cases)) {
    for (const [basis, conclusion] of Object.entries(trial.conclusions)) {
      const report = JSON.parse(await run(process.execPath, [agent + "delegation-cold-demo.mjs", name, "rust", "rust", basis]));
      assert.deepEqual([report.writer, report.recovery, report.query], ["rust", "rust", "verified"]);
      assert.deepEqual([report.basis, report.conclusion, report.goalState], [basis, conclusion, trial.goal]);
      assert.deepEqual([report.status, report.result, report.jobs, report.documents],
        [trial.request, trial.result, trial.jobs, trial.documents]);
      assert.equal(report.originalSubmissions, Number(trial.request !== "unknown"));
      assert.equal(report.otherSubmissions, Number(!!trial.other));
      assert.equal(report.recoverySubmissions, 0);
      assert.ok(report.evidenceAgrees && report.evidenceUnchanged);
      assert.ok(report.priorProcessesExited && report.freshLauncher && report.freshExecutor && report.freshReader);
      assert.equal(report.withoutGrant, "permission_denied");
      assert.equal(report.submit, "unknown_task");
    }
  }
  const switched = JSON.parse(await run(process.execPath, [agent + "delegation-cold-demo.mjs", "--account-switch"]));
  assert.deepEqual(switched.accountSwitch.lateReply,
    { status: "cancelled", error: "account_changed", possiblePartialEffects: false });
  assert.equal(switched.accountSwitch.wrongAccount, "restart_not_eligible");
  assert.equal(switched.accountSwitch.oldGrantRevoked, true);
  assert.equal(switched.accountSwitch.oldHandle, "not_found");
  assert.equal(switched.accountSwitch.oldApproval, "permission_denied");
  assert.ok(switched.sameReceipt && switched.evidenceAgrees && switched.evidenceUnchanged);
  assert.deepEqual([switched.originalSubmissions, switched.recoverySubmissions], [1, 0]);

  // The optional host session source is needed only for this last trial.
  for (const path of ["fixtures/discovery/delegation-account-v1.json", agent + "delegation/local-sessions.mjs"])
    await copyFile(source(path), join(root, path));
  const hosted = JSON.parse(await run(process.execPath, [agent + "delegation-cold-demo.mjs", "--host-sessions"]));
  assert.deepEqual([hosted.writer, hosted.recovery, hosted.query], ["rust", "rust", "verified"]);
  assert.deepEqual([hosted.originalSubmissions, hosted.otherSubmissions, hosted.recoverySubmissions], [1, 0, 0]);
  assert.deepEqual([hosted.jobs, hosted.documents, hosted.reads], [1, 1, 102]);
  assert.deepEqual([hosted.hostSessions.orders, hosted.hostSessions.blockedUpdates], [6, 18]);
  assert.ok(hosted.hostSessions.matchedBothAccounts && hosted.hostSessions.grantsPreserved);
  assert.ok(hosted.freshLauncher && hosted.priorProcessesExited && hosted.freshReader && hosted.freshExecutor);
  assert.ok(hosted.sameReceipt && hosted.evidenceAgrees && hosted.evidenceUnchanged);
});
