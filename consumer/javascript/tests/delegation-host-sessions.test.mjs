// No account or login events are supplied over IPC. Each owner starts
// independently. Only the local application selects its authenticated profile.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { executorTest } from "../agent/delegation/authority-tests.mjs";
import { openLocalSessions } from "../agent/delegation/local-sessions.mjs";
import { currentAccount } from "../agent/directory/accounts.mjs";

const launcher = fileURLToPath(new URL("../agent/delegation/restart-launcher.mjs", import.meta.url));
const demo = fileURLToPath(new URL("../agent/delegation-cold-demo.mjs", import.meta.url));
const fixture = JSON.parse(await readFile(new URL(
  "../../../fixtures/discovery/delegation-account-v1.json", import.meta.url)));
const { visits, jobs_per_account } = fixture.host_sessions;

async function localOwner(t) {
  const root = await mkdtemp(join(tmpdir(), "lese-local-owner-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const account = await openLocalSessions(root);
  t.after(account.close);
  return account;
}

test("closing the application clears the displayed receipt and pending updates", async t => {
  const account = await localOwner(t);
  const outcome = { status: "verified", observation: { receipt: "job-1" } };
  const reader = { recover: async () => outcome };
  const grant = { signal: new AbortController().signal };
  const show = await account.prepareDisplay(reader, "handle", grant);
  assert.equal(show(), true);
  assert.equal(account.visible, outcome);
  account.close();
  assert.equal(account.visible, null);
  assert.equal(show(), false);
  assert.throws(() => account.login("primary"), /session_source_closed/);
});

test("a deferred display pins the login and approval from before the read", async t => {
  const account = await localOwner(t);
  const pending = Promise.withResolvers();
  const reader = { recover: () => pending.promise };
  const grant = { signal: new AbortController().signal };
  const update = account.prepareDisplay(reader, "handle", grant);
  account.login("other");
  account.login("primary");
  pending.resolve({ status: "verified", observation: { receipt: "job-1" } });
  assert.equal((await update)(), false);
  assert.equal(account.visible, null);
  const controller = new AbortController();
  grant.signal = controller.signal;
  const next = account.prepareDisplay(reader, "new", grant);
  controller.abort();
  grant.signal = new AbortController().signal;
  assert.equal((await next)(), false);
  assert.equal(account.visible, null);
});

test("a login triggered by retirement supersedes the outer account change in the host", async t => {
  const account = await localOwner(t);
  const first = currentAccount(account.pairing);
  first.signal.addEventListener("abort", () => account.login("primary"), { once: true });
  const delayed = account.login("other");
  const fresh = currentAccount(account.pairing);
  assert.notEqual(first, fresh);
  assert.ok(first.signal.aborted && !fresh.signal.aborted);
  assert.deepEqual(fresh.subject, first.subject);
  delayed("sign_in");
  delayed("sign_out");
  assert.equal(currentAccount(account.pairing), fresh);
});

async function launch(root, executor, phase, ...args) {
  const flags = executor === "rust" ? ["--rust"] : [];
  const { stdout } = await promisify(execFile)(process.execPath,
    [launcher, "--host-sessions", ...flags, phase, root, ...args], { timeout: 15000 });
  return JSON.parse(stdout);
}

function inspect(root) {
  const db = new DatabaseSync(join(root, "jobs.sqlite"), { readOnly: true });
  try {
    return db.prepare(`SELECT d.intent, d.contract, j.receipt, j.status, j.result,
      doc.receipt AS saved, doc.value FROM delegations d
      LEFT JOIN jobs j USING(intent) LEFT JOIN documents doc USING(intent) ORDER BY d.intent`)
      .all().map(row => ({ ...row, contract: JSON.parse(row.contract) }));
  } finally { db.close(); }
}

async function submit(t, executor) {
  const root = await mkdtemp(join(tmpdir(), "lese-local-profiles-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const first = await launch(root, executor, "submit", "same_goal_twice", "per_request");
  assert.equal(first.implementation, executor);
  assert.equal(first.exited, 4);
  assert.deepEqual(first.delivery, { status: "unconfirmed", error: "participant_closed", possiblePartialEffects: true });
  assert.equal(first.submissions, jobs_per_account);
  assert.equal(first.other.submissions, jobs_per_account);
  const rows = inspect(root);
  assert.equal(rows.length, 2);
  const primary = rows.find(row => row.intent !== first.other.intent);
  const other = rows.find(row => row.intent === first.other.intent);
  for (const row of [primary, other]) {
    assert.equal(row.contract.schema_version, fixture.schema_version);
    assert.equal(row.intent, row.contract.origin.authority.object);
    assert.equal(row.contract.origin.recovery.proof.basis, "per_request");
    assert.equal(row.status, "succeeded");
    assert.equal(row.result, "validated-" + row.value);
    assert.ok(row.receipt && row.receipt === row.saved);
  }
  assert.notEqual(primary.receipt, other.receipt);
  assert.equal(other.receipt, first.other.receipt);
  assert.equal(primary.value, other.value);
  const accounts = await readFile(join(root, "profiles.json"), "utf8");
  const profiles = JSON.parse(accounts);
  assert.deepEqual(primary.contract.reader_subject, profiles[visits[0]]);
  assert.deepEqual(other.contract.reader_subject, profiles[visits[1]]);
  assert.notDeepEqual(primary.contract.reader_subject, other.contract.reader_subject);
  assert.ok(!JSON.stringify(first).includes(primary.contract.reader_subject.issuer));
  return { root, first, primary, other, rows, accounts };
}

executorTest("the host owns both logins and reserves separate receipts for identical results",
  { timeout: 20000 }, async ({ t, executor }) => { await submit(t, executor); });

executorTest("unavailable host profiles cannot be replaced by the restart notes or the other subject",
  { timeout: 25000 }, async ({ t, executor }) => {
    const { root, rows, accounts } = await submit(t, executor);
    const file = join(root, "profiles.json");
    const { primary, other } = JSON.parse(accounts);
    const bytes = await readFile(join(root, "jobs.sqlite"));
    await rm(file);
    for (const [source, reason] of [
      [null, "identity_source_unavailable"],
      [{ primary, other: primary }, "identity_source_unavailable"],
      [{ primary: other, other: primary }, "restart_not_eligible"],
    ]) {
      if (source) await writeFile(file, JSON.stringify(source), { mode: 0o600 });
      await assert.rejects(launch(root, executor, "recover"), error => {
        assert.equal(error.stdout, "");
        assert.ok(error.stderr.includes("Error: " + reason), error.stderr);
        for (const value of [primary.issuer, primary.subject, other.subject, ...rows.map(row => row.receipt)])
          assert.equal(error.stderr.includes(value), false);
        return true;
      });
      if (!source) await assert.rejects(readFile(file), { code: "ENOENT" });
      assert.deepEqual(inspect(root), rows);
      assert.deepEqual(await readFile(join(root, "jobs.sqlite")), bytes);
    }
    await writeFile(file, accounts);
    const again = await launch(root, executor, "recover");
    assert.equal(again.snapshot.submissions, 0);
    assert.deepEqual(inspect(root), rows);
  });

function checkDelivery(read, expected) {
  assert.equal(read.status, "verified");
  assert.deepEqual(read.observation, {
    status: expected.status, result: expected.result, receipt: expected.receipt,
  });
  assert.equal(read.proof.intent, expected.intent);
  assert.equal(read.proof.conclusion, "request_succeeded");
}

executorTest("one lost reply stays one job when the second account has only a reservation",
  { timeout: 30000 }, async ({ t, executor }) => {
    const root = await mkdtemp(join(tmpdir(), "lese-profile-one-write-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const { single_write, late_orders } = fixture.host_sessions;
    const first = await launch(root, executor, "submit", single_write.case, "per_request");
    assert.equal(first.delivery.status, "unconfirmed");
    assert.equal(first.submissions, 1);
    assert.equal(first.other.submissions, 0);
    const rows = inspect(root);
    assert.equal(rows.length, 2);
    assert.equal(rows.filter(r => r.receipt).length, single_write.jobs);
    assert.equal(rows.filter(r => r.saved).length, single_write.documents);
    const primary = rows.find(row => row.intent !== first.other.intent);
    assert.ok(primary.receipt && primary.receipt === primary.saved);
    assert.equal(primary.status, "succeeded");
    const bytes = await readFile(join(root, "jobs.sqlite"));
    for (const index of late_orders.keys()) {
      const { sessions, snapshot } = await launch(root, executor, "recover", String(index));
      assert.deepEqual(sessions.other.observation, { status: single_write.other_request, result: null, receipt: null });
      assert.equal(sessions.other.proof.intent, first.other.intent);
      assert.equal(sessions.other.proof.conclusion, "unresolved");
      assert.deepEqual(sessions.interrupted, fixture.delivery);
      assert.deepEqual(sessions.latePublications, [false, false, false]);
      checkDelivery(sessions.returned, primary);
      assert.deepEqual(snapshot, { submissions: 0, jobs: 1, reads: 17 });
      assert.deepEqual(inspect(root), rows);
      assert.deepEqual(await readFile(join(root, "jobs.sqlite")), bytes);
    }
  });

executorTest("the restarted host reassigns each read to the current account and never submits",
  { timeout: 20000 }, async ({ t, executor }) => {
    const { root, first, primary, other, rows } = await submit(t, executor);
    const recovered = await launch(root, executor, "recover");
    assert.notEqual(first.pid, recovered.pid);
    assert.notEqual(first.reader, recovered.reader);
    assert.notEqual(first.executor, recovered.executor);
    assert.equal(recovered.implementation, executor);
    assert.equal(recovered.withoutGrant, "permission_denied");
    assert.equal(recovered.submit, "unknown_task");
    assert.equal(recovered.sessions.verifiedBeforeSwitch, true);
    assert.deepEqual(recovered.sessions.interrupted, fixture.delivery);
    assert.equal(recovered.sessions.sameReader, true);
    assert.deepEqual(recovered.sessions.wrongAccount, [fixture.unpaired, fixture.unpaired]);
    assert.deepEqual(recovered.sessions.retired.at(-1).handle, fixture.retired_handle);
    assert.deepEqual(recovered.sessions.retired.at(-1).grant, fixture.retired_grant);
    checkDelivery(recovered.sessions.other, other);
    checkDelivery({ status: recovered.query, observation: recovered.observation, proof: recovered.proof }, primary);
    assert.equal(recovered.snapshot.submissions, fixture.host_sessions.recovery_submissions);
    assert.equal(recovered.snapshot.jobs, rows.length);
    assert.deepEqual(inspect(root), rows);
  });

executorTest("all six orders of old login, logout and verified delivery preserve both active accounts",
  { timeout: 30000 }, async ({ t, executor }) => {
    const { root, rows, primary, other, accounts } = await submit(t, executor);
    const bytes = await readFile(join(root, "jobs.sqlite"));
    const { late_orders, recovery_submissions } = fixture.host_sessions;
    assert.equal(new Set(late_orders.map(order => order.join())).size, 6);
    for (const [index, order] of late_orders.entries()) {
      assert.deepEqual([...order].sort(), ["receipt", "sign_in", "sign_out"]);
      const recovered = await launch(root, executor, "recover", String(index));
      const { sessions } = recovered;
      assert.deepEqual(sessions.interrupted, fixture.delivery);
      assert.deepEqual(sessions.wrongAccount, [fixture.unpaired, fixture.unpaired]);
      // A1 to B, B to A2, and A1 to A2 (same account and receipt).
      assert.deepEqual(sessions.replays, [order, order, order]);
      assert.deepEqual(sessions.latePublications, [false, false, false]);
      assert.deepEqual(sessions.retired, Array.from({ length: 3 }, () => ({
        reason: fixture.delivery.error, handle: fixture.retired_handle, grant: fixture.retired_grant,
      })));
      assert.equal(sessions.clearedOnReturn, true);
      assert.equal(sessions.freshGrantsLive, true);
      checkDelivery(sessions.other, other);
      checkDelivery(sessions.returned, primary);
      assert.deepEqual(recovered.observation, sessions.returned.observation);
      assert.deepEqual(recovered.snapshot, { submissions: recovery_submissions, jobs: 2, reads: 18 });
      assert.deepEqual(inspect(root), rows);
      assert.deepEqual(await readFile(join(root, "jobs.sqlite")), bytes);
      assert.equal(await readFile(join(root, "profiles.json"), "utf8"), accounts);
    }
  });

for (const basis of ["goal_state", "per_request"]) {
  test("a second profile reached the goal with no evidence for the first request / " + basis, async t => {
    const root = await mkdtemp(join(tmpdir(), "lese-profiles-goal-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const writer = basis === "goal_state" ? "rust" : "node";
    const first = await launch(root, writer, "submit", "other_completed", basis);
    assert.equal(first.submissions, 0);
    assert.equal(first.other.submissions, 1);
    const rows = inspect(root);
    const primary = rows.find(row => row.intent !== first.other.intent);
    const other = rows.find(row => row.intent === first.other.intent);
    assert.equal(primary.receipt, null);
    assert.equal(primary.saved, null);
    assert.equal(other.receipt, first.other.receipt);
    const recovered = await launch(root, writer === "rust" ? "node" : "rust", "recover");
    checkDelivery(recovered.sessions.other, other);
    assert.deepEqual(recovered.observation, { status: "unknown", receipt: null, result: null });
    assert.equal(recovered.proof.intent, primary.intent);
    assert.equal(recovered.proof.goal.state, "met");
    assert.equal(recovered.proof.conclusion, basis === "goal_state" ? "goal_met" : "unresolved");
    assert.deepEqual(recovered.sessions.interrupted, fixture.delivery);
    assert.deepEqual(recovered.snapshot, { submissions: 0, jobs: 1, reads: 13 });
    assert.deepEqual(inspect(root), rows);
  });
}

for (const [writer, recovery, mode, basis, conclusion] of [
  ["rust", "node", "same_goal_twice", "per_request", "request_succeeded"],
  ["node", "rust", "other_completed", "goal_state", "goal_met"],
]) {
  test("host session demo checks every order without printing private records / " + writer + " to " + recovery,
    { timeout: 35000 }, async () => {
      const { stdout } = await promisify(execFile)(process.execPath,
        [demo, "--host-sessions", mode, writer, recovery, basis], { timeout: 30000 });
      const report = JSON.parse(stdout);
      const committed = mode === "same_goal_twice";
      assert.deepEqual([report.writer, report.recovery, report.basis, report.conclusion],
        [writer, recovery, basis, conclusion]);
      assert.deepEqual(report.hostSessions, {
        orders: 6, cancelledReads: 6, wrongAccountDenials: 12, blockedUpdates: 18,
        grantsPreserved: true, retiredAccessDenied: true, matchedBothAccounts: true,
      });
      assert.ok(report.priorProcessesExited && report.freshLauncher && report.freshExecutor && report.freshReader);
      assert.equal(report.delivery.status, "unconfirmed");
      assert.equal(report.withoutGrant, "permission_denied");
      assert.equal(report.submit, "unknown_task");
      assert.equal(report.query, "verified");
      assert.equal(report.status, committed ? "succeeded" : "unknown");
      assert.equal(report.sameReceipt, committed ? true : null);
      assert.equal(report.reads, committed ? 108 : 78);
      assert.deepEqual([report.originalSubmissions, report.otherSubmissions, report.recoverySubmissions],
        [Number(committed), 1, 0]);
      assert.deepEqual([report.jobs, report.documents], committed ? [2, 2] : [1, 1]);
      assert.ok(report.evidenceUnchanged && report.evidenceAgrees);
      assert.doesNotMatch(stdout, /"issuer"|"subject"|"receipt"|"intent"|"handle"|"permit"|reader_subject|[a-f0-9]{8}-[a-f0-9]{4}-/);
    });
}
