import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { jobTest } from "../agent/delegation/authority-tests.mjs";
import { createHostDirectory } from "../agent/directory/directory.mjs";
import { startApplication } from "../agent/directory/process.mjs";

const load = async name => JSON.parse(await readFile(new URL(
  "../../../fixtures/discovery/" + name + "-v1.json", import.meta.url), "utf8"));
const fixture = await load("delegation"), cold = await load("delegation-cold");
const options = { timeout: 20000 };

async function workspace({ t, executor, outboundOnly }) {
  const root = await mkdtemp(join(tmpdir(), "lese-cold-"));
  const path = join(root, "jobs.sqlite");
  const owners = [];
  t.after(async () => {
    await Promise.all(owners.map(owner => owner.close()));
    await rm(root, { recursive: true, force: true });
  });
  function launch() {
    const owner = launcher(path, executor, outboundOnly);
    owners.push(owner);
    return owner;
  }
  return { path, launch };
}

function launcher(path, executor, outboundOnly) {
  const rows = [], apps = [];
  const directory = createHostDirectory({ log: { minLevel: "debug", sink: event => rows.push(event) } });
  async function start(host, opts) {
    const options = host === "jobs" ? { executor, jobStore: { mode: "memory" } } : { outboundOnly };
    const app = await startApplication(directory, host, { ...options, ...opts });
    if (host === "jobs") assert.equal(app.executor, executor);
    apps.push(app);
    return app;
  }
  const close = () => Promise.all(apps.map(app => app.close()));
  return { rows, close, start,
    reader: (recoverySubject = cold.reader_subject) => start("editor", { recoverySubject }),
    authority: (mode, extra) => start("jobs", { ...extra, jobStore: { mode, path } }),
  };
}

async function participants(launch, opts) {
  const owner = launch();
  const a = await owner.start("catalog"), d = await owner.reader();
  const b = await owner.authority("create", opts);
  const authority = a.agent.resolve({ instance: b.instance });
  const contract = { ...fixture.contract, caller: a.instance, authority,
    recovery: { ...fixture.contract.recovery, reader: d.instance } };
  return { ...owner, a, b, d, contract };
}

function inspect(path, sql) {
  const db = new DatabaseSync(path, { readOnly: true });
  try { return db.prepare(sql).all().map(row => ({ ...row })); }
  finally { db.close(); }
}

jobTest("an owner can reserve a restart record without storing permissions, results or a receipt", options, async t => {
  const { launch, path } = await workspace(t);
  const { b, d, contract, close } = await participants(launch);
  const record = await b.bindForRestart(contract, d.agent);
  assert.deepEqual(record, { profile: cold.profile, schema_version: cold.schema_version,
    origin: contract, reader_subject: cold.reader_subject });
  assert.ok(Object.isFrozen(record) && Object.isFrozen(record.origin.recovery));
  assert.deepEqual(await b.snapshot(), { submissions: 0, jobs: 0, reads: 0 });
  await close();
  assert.deepEqual(inspect(path, "SELECT intent, contract FROM delegations"),
    [{ intent: contract.authority.object, contract: JSON.stringify(record) }]);
});

async function interrupt(launch, scenario = cold.cases.committed) {
  const owner = await participants(launch, { pause: scenario.pause });
  const { a, b, d, contract } = owner;
  const record = await b.bindForRestart(contract, d.agent);
  const handle = await d.keepRecovery(record.origin);
  const read = b.grant(contract.authority, "recover", d.agent);
  const write = b.grant(contract.authority, "submit", a.agent);
  const pending = a.delegate(contract, scenario.input, write.permit);
  assert.deepEqual(await Promise.race([b.paused, pending]), { submissions: scenario.jobs, jobs: scenario.jobs, reads: 0 });
  process.kill(b.pid, "SIGKILL");
  assert.deepEqual(await pending, { status: "cancelled", error: "host_left", possiblePartialEffects: true });
  await owner.close();
  assert.equal(read.signal.reason, "host_left");
  assert.equal(write.signal.reason, "host_left");
  return { record: structuredClone(record), handle, read, write };
}

async function recovery(launch, record, extra) {
  const owner = launch();
  const b = await owner.authority("recover", extra);
  const d = await owner.reader();
  const ref = d.agent.resolve({ instance: b.instance, object: record.origin.authority.object });
  return { ...owner, b, d, ref };
}

jobTest("a new directory requires a fresh reader assignment and an independent read grant", options, async t => {
  const { launch, path } = await workspace(t);
  const { record, handle, read, write } = await interrupt(launch);
  const bytes = await readFile(path);
  const { b, d, ref, rows } = await recovery(launch, record);
  assert.notEqual(d.instance, record.origin.recovery.reader);
  assert.notEqual(b.instance, record.origin.authority.instance);
  assert.deepEqual(d.agent.discover({ instance: b.instance }).entries[0].tasks, cold.assigned_tasks);
  assert.equal((await d.recover(handle, read.permit)).error, "not_found");
  await assert.rejects(d.rebindRecovery(handle, ref), /not_found/);
  assert.equal((await d.agent.invoke(record.origin.authority, "recover", {}, read.permit)).error, "stale_reference");
  const before = b.grant(ref, "recover", d.agent);
  assert.deepEqual(await d.agent.invoke(ref, "recover", {}, before.permit), fixture.unbound);
  before.revoke();
  const assigned = await b.assignRecovery(record, ref, d.agent);
  assert.notEqual(assigned, handle);
  for (const stale of [undefined, read.permit, write.permit, before.permit, record, structuredClone(read.permit)])
    assert.deepEqual(await d.recover(assigned, stale), cold.denied);
  const fresh = b.grant(ref, "recover", d.agent);
  const [job] = inspect(path, "SELECT receipt, status, result FROM jobs");
  assert.equal(job.result, fixture.result);
  for (let i = 0; i < 2; ++i) assert.deepEqual(await d.recover(assigned, fresh.permit),
    { status: "verified", possiblePartialEffects: false, effects: 2, observation: job });
  assert.equal((await d.agent.invoke(ref, "submit", { value: fixture.input }, fresh.permit)).error, "unknown_task");
  assert.deepEqual(await b.snapshot(), { submissions: 0, jobs: 1, reads: 4 });
  assert.deepEqual(inspect(path, "SELECT receipt, value FROM documents"), [{ receipt: job.receipt, value: fixture.input }]);
  assert.deepEqual(await readFile(path), bytes);
  for (const sensitive of [record.reader_subject, ref.object, assigned, path, job.receipt, job.result, fixture.input])
    assert.ok(!JSON.stringify(rows).includes(sensitive));
});

jobTest("another launcher cannot reopen an opted-in store while its writer still holds it", options, async t => {
  const { launch } = await workspace(t);
  const { a, b, d, contract, close } = await participants(launch);
  const record = await b.bindForRestart(contract, d.agent);
  const write = b.grant(contract.authority, "submit", a.agent);
  const submitted = await a.delegate(contract, fixture.input, write.permit);
  assert.equal(submitted.status, "verified");
  const second = launch();
  await assert.rejects(second.authority("recover"), /job_store_busy/);
  assert.equal(b.leave(), true);
  await assert.rejects(second.authority("recover"), /job_store_busy/);
  await close();
  const next = await recovery(launch, record);
  const handle = await next.b.assignRecovery(record, next.ref, next.d.agent);
  const read = next.b.grant(next.ref, "recover", next.d.agent);
  assert.equal((await next.d.recover(handle, read.permit)).observation.receipt, submitted.receipt);
  assert.deepEqual(await next.b.snapshot(), { submissions: 0, jobs: 1, reads: 2 });
});

jobTest("a live recovery assignment cannot be replaced by another copy of the same reader", options, async t => {
  const { launch } = await workspace(t);
  const { record } = await interrupt(launch);
  const { b, ref, d, reader } = await recovery(launch, record, { pause: "after-lookup" });
  const other = await reader();
  const handle = await b.assignRecovery(record, ref, d.agent);
  assert.equal(await b.assignRecovery(structuredClone(record), ref, d.agent), handle);
  const grant = b.grant(ref, "recover", d.agent);
  const pending = d.recover(handle, grant.permit);
  assert.equal((await Promise.race([b.paused, pending])).reads, 1);
  await assert.rejects(b.assignRecovery(record, ref, other.agent), /delegation_bound/);
  await b.resume();
  assert.equal((await pending).observation.result, fixture.result);
  const second = b.grant(ref, "recover", other.agent);
  assert.deepEqual(await other.agent.invoke(ref, "recover", {}, second.permit), fixture.wrong_actor);
  assert.equal((await d.recover(handle, grant.permit)).observation.result, fixture.result);
  assert.deepEqual(await b.snapshot(), { submissions: 0, jobs: 1, reads: 4 });
});

jobTest("a retiring reader cannot collect an assignment that was still on the pipe", options, async t => {
  const { launch } = await workspace(t);
  const { record } = await interrupt(launch);
  const { b, ref, d } = await recovery(launch, record);
  const pending = b.assignRecovery(record, ref, d.agent);
  d.leave();
  await assert.rejects(pending, /restart_not_eligible/);
  assert.deepEqual(await b.snapshot(), { submissions: 0, jobs: 1, reads: 0 });
});

jobTest("names, records and grants cannot replace a fresh, matching owner pairing", options, async t => {
  const { launch } = await workspace(t);
  const { record } = await interrupt(launch);
  const { b, ref, d, start, reader } = await recovery(launch, record);
  const wrong = await reader("reviewer-8"), anonymous = await start("editor");
  const otherDirectory = await launch().reader();
  for (const candidate of [anonymous.agent, wrong.agent, otherDirectory.agent, record, d, { ...d.agent }])
    await assert.rejects(b.assignRecovery(record, ref, candidate), /restart_not_eligible/);
  await assert.rejects(b.assignRecovery({ ...record, reader_subject: "reviewer-8" }, ref, wrong.agent), /evidence_mismatch/);
  await assert.rejects(b.assignRecovery({ ...record, origin: { ...record.origin, caller: "impostor" } }, ref, d.agent),
    /evidence_mismatch/);
  const tampered = structuredClone(record);
  tampered.origin.authority.visit = "other_visit";
  await assert.rejects(b.assignRecovery(tampered, ref, d.agent), /evidence_mismatch/);
  let touched = false;
  for (const candidate of [record.origin, { ...record, permit: {} }, { ...record, schema_version: 2 },
    { ...record, reader_subject: "" }, { ...record, profile: "other" },
    { ...record, get reader_subject() { touched = true; return cold.reader_subject; } }])
    await assert.rejects(b.assignRecovery(candidate, ref, d.agent), /invalid_restart_record/);
  assert.equal(touched, false);
  assert.deepEqual(await b.snapshot(), { submissions: 0, jobs: 1, reads: 0 });
  const fresh = b.grant(ref, "recover", d.agent);
  assert.deepEqual(await d.agent.invoke(ref, "recover", {}, fresh.permit), fixture.unbound);
});

jobTest("a recovery record cannot be manufactured later for a normal instance-only job", options, async t => {
  const { launch } = await workspace(t);
  const owner = await participants(launch);
  const { a, b, d, contract } = owner;
  await assert.rejects(b.bindForRestart(contract, a.agent), /restart_not_eligible/);
  const origin = await b.bindDelegation(contract);
  const grant = b.grant(contract.authority, "submit", a.agent);
  assert.equal((await a.delegate(origin, fixture.input, grant.permit)).status, "verified");
  assert.equal(d.instance, origin.recovery.reader);
  await owner.close();
  const record = { profile: cold.profile, schema_version: 1, origin, reader_subject: cold.reader_subject };
  const next = await recovery(launch, record);
  await assert.rejects(next.b.assignRecovery(record, next.ref, next.d.agent), /evidence_mismatch/);
  assert.deepEqual(await next.b.snapshot(), { submissions: 0, jobs: 1, reads: 0 });
});

jobTest("a full reader cannot leave a usable route behind after failed assignment", options, async t => {
  const { launch } = await workspace(t);
  const { record } = await interrupt(launch);
  const { b, ref, d, start, reader } = await recovery(launch, record);
  const a = await start("catalog");
  const unrelated = await start("jobs", { intentSlots: 64 });
  const page = d.agent.discover({ instance: unrelated.instance }, 64);
  for (const { reference } of page.entries) {
    const contract = await unrelated.bindDelegation({ ...fixture.contract, authority: reference,
      caller: a.instance, recovery: { ...fixture.contract.recovery, reader: d.instance } });
    await d.keepRecovery(contract);
  }
  const permit = b.grant(ref, "recover", d.agent).permit;
  await assert.rejects(b.assignRecovery(record, ref, d.agent), /recovery_capacity/);
  assert.deepEqual(await d.agent.invoke(ref, "recover", {}, permit), fixture.unbound);
  assert.deepEqual(await b.snapshot(), { submissions: 0, jobs: 1, reads: 0 });
  const other = await reader();
  const handle = await b.assignRecovery(record, ref, other.agent);
  const fresh = b.grant(ref, "recover", other.agent);
  assert.equal((await other.recover(handle, fresh.permit)).observation.result, fixture.result);
});

jobTest("concurrent assignments are serialized and retrying the same read route is idempotent", options, async t => {
  const { launch } = await workspace(t);
  const { record } = await interrupt(launch);
  const { b, d, ref } = await recovery(launch, record);
  const first = b.assignRecovery(record, ref, d.agent);
  await assert.rejects(b.assignRecovery(structuredClone(record), structuredClone(ref), d.agent), /busy/);
  const handle = await first;
  assert.equal(await b.assignRecovery(record, ref, d.agent), handle);
  assert.deepEqual(await b.snapshot(), { submissions: 0, jobs: 1, reads: 0 });
  assert.deepEqual(await d.recover(handle), cold.denied);
});

jobTest("a fresh grant cannot revive an observation revoked on the final delivery hop", options, async t => {
  const { launch, path } = await workspace(t);
  const { record } = await interrupt(launch);
  const owner = launch();
  const b = await owner.authority("recover");
  const d = await owner.start("editor", { recoverySubject: cold.reader_subject, pause: "before-recovery-delivery" });
  const ref = d.agent.resolve({ instance: b.instance });
  const handle = await b.assignRecovery(record, ref, d.agent);
  const read = b.grant(ref, "recover", d.agent);
  const pending = d.recover(handle, read.permit);
  assert.deepEqual(await Promise.race([d.paused, pending]), { status: "verified", hasObservation: true });
  read.revoke();
  const fresh = b.grant(ref, "recover", d.agent);
  await d.resume();
  assert.deepEqual(await pending, { status: "cancelled", error: "permission_revoked", possiblePartialEffects: false });
  assert.deepEqual(await d.recover(handle, read.permit), cold.denied);
  assert.equal((await d.recover(handle, fresh.permit)).observation.result, fixture.result);
  assert.deepEqual(await b.snapshot(), { submissions: 0, jobs: 1, reads: 4 });
  assert.equal(inspect(path, "SELECT value FROM documents").length, 1);
});

jobTest("replacing the persisted subject after observation withholds the already computed result", options, async t => {
  const { launch, path } = await workspace(t);
  const { record } = await interrupt(launch);
  const { b, d, ref } = await recovery(launch, record, { pause: "after-observe" });
  const handle = await b.assignRecovery(record, ref, d.agent);
  const read = b.grant(ref, "recover", d.agent);
  const pending = d.recover(handle, read.permit);
  const counters = { submissions: 0, jobs: 1, reads: 2 };
  assert.deepEqual(await Promise.race([b.paused, pending]), counters);
  const db = new DatabaseSync(path);
  try {
    db.prepare("UPDATE delegations SET contract = ?").run(JSON.stringify({ ...record, reader_subject: "reviewer-8" }));
  } finally { db.close(); }
  await b.resume();
  assert.deepEqual(await pending, { status: "rejected", error: "evidence_mismatch", possiblePartialEffects: false });
  assert.deepEqual(await b.snapshot(), counters);
  assert.deepEqual(inspect(path, "SELECT value FROM documents"), [{ value: fixture.input }]);
});

jobTest("two reserved objects keep their reader identities, permissions and outcomes separate after restart", options,
  async t => {
    const { launch, path } = await workspace(t);
    const owner = launch();
    const a = await owner.start("catalog");
    const b = await owner.authority("create", { intentSlots: 2 });
    const entries = a.agent.discover({ instance: b.instance }).entries;
    const subjects = [cold.reader_subject, "reviewer-8"], records = [], receipts = [];
    const cases = [cold.cases.committed, cold.cases.rejected];
    for (const [i, { reference: authority }] of entries.entries()) {
      const d = await owner.reader(subjects[i]);
      const record = await b.bindForRestart({ ...fixture.contract, caller: a.instance, authority,
        recovery: { ...fixture.contract.recovery, reader: d.instance } }, d.agent);
      records.push(record);
      const write = b.grant(authority, "submit", a.agent);
      const reply = await a.delegate(record.origin, cases[i].input, write.permit);
      assert.equal(reply.status, "verified");
      receipts.push(reply.receipt);
    }
    assert.notEqual(receipts[0], receipts[1]);
    await owner.close();
    const next = launch();
    const reader = await next.authority("recover");
    const first = await next.reader(subjects[0]), second = await next.reader(subjects[1]);
    const [left, right] = records.map(record => first.agent.resolve({ instance: reader.instance,
      object: record.origin.authority.object }));
    await assert.rejects(reader.assignRecovery(records[0], right, first.agent), /evidence_mismatch/);
    await assert.rejects(reader.assignRecovery(records[1], right, first.agent), /restart_not_eligible/);
    const one = await reader.assignRecovery(records[0], left, first.agent);
    const two = await reader.assignRecovery(records[1], right, second.agent);
    const leftRead = reader.grant(left, "recover", first.agent);
    const rightRead = reader.grant(right, "recover", second.agent);
    assert.deepEqual(await first.recover(one, rightRead.permit), cold.denied);
    assert.deepEqual(await second.recover(two, leftRead.permit), cold.denied);
    const other = reader.grant(right, "recover", first.agent);
    assert.deepEqual(await first.agent.invoke(right, "recover", {}, other.permit), fixture.wrong_actor);
    assert.deepEqual((await first.recover(one, leftRead.permit)).observation,
      { status: "succeeded", receipt: receipts[0], result: fixture.result });
    assert.deepEqual((await second.recover(two, rightRead.permit)).observation,
      { status: "failed", receipt: receipts[1], result: null });
    assert.deepEqual(await reader.snapshot(), { submissions: 0, jobs: 2, reads: 4 });
    assert.deepEqual(inspect(path, "SELECT receipt, value FROM documents"),
      [{ receipt: receipts[0], value: fixture.input }]);
  });

jobTest("a second executor crash during lookup requires another independent route and grant", options, async t => {
  const { launch, path } = await workspace(t);
  const { record } = await interrupt(launch);
  const bytes = await readFile(path);
  const owner = launch();
  const b = await owner.authority("recover", { pause: "after-lookup" });
  const d = await owner.reader();
  const ref = d.agent.resolve({ instance: b.instance });
  const first = await b.assignRecovery(record, ref, d.agent);
  const grant = b.grant(ref, "recover", d.agent);
  const pending = d.recover(first, grant.permit);
  assert.deepEqual(await Promise.race([b.paused, pending]), { submissions: 0, jobs: 1, reads: 1 });
  process.kill(b.pid, "SIGKILL");
  await b.exited;
  const interrupted = await pending;
  assert.equal(interrupted.status, "cancelled");
  assert.equal(interrupted.error, "host_left");
  assert.equal(Object.hasOwn(interrupted, "observation"), false);
  assert.equal(grant.signal.reason, "host_left");
  const next = await owner.authority("recover");
  const destination = d.agent.resolve({ instance: next.instance });
  const handle = await next.assignRecovery(record, destination, d.agent);
  assert.notEqual(handle, first);
  assert.deepEqual(await d.recover(handle, grant.permit), cold.denied);
  const read = next.grant(destination, "recover", d.agent);
  assert.equal((await d.recover(first, read.permit)).error, "stale_reference");
  const [job] = inspect(path, "SELECT receipt, status, result FROM jobs");
  assert.deepEqual((await d.recover(handle, read.permit)).observation, job);
  assert.deepEqual(await next.snapshot(), { submissions: 0, jobs: 1, reads: 2 });
  assert.deepEqual(await readFile(path), bytes);
});
