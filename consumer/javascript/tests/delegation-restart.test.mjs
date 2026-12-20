import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { executorTest, jobTest } from "../agent/delegation/authority-tests.mjs";
import { createHostDirectory } from "../agent/directory/directory.mjs";
import { startApplication } from "../agent/directory/process.mjs";
import { openJobStore } from "../agent/delegation/store.mjs";
import { jobPrograms, openJobWindow } from "../agent/receipt-jobs.mjs";

const load = async name => JSON.parse(await readFile(new URL(
  "../../../fixtures/discovery/" + name + "-v1.json", import.meta.url), "utf8"));
const fixture = await load("delegation"), restart = await load("delegation-restart");
const options = { timeout: 20000 };

async function setup({ t, executor, outboundOnly }, pause = "after-submit", intentSlots = 1, readerPause = "") {
  const root = await mkdtemp(join(tmpdir(), "lese-restart-"));
  const path = join(root, "jobs.sqlite");
  const rows = [], applications = [];
  t.after(async () => {
    await Promise.all(applications.map(app => app.close()));
    await rm(root, { recursive: true, force: true });
  });
  const directory = createHostDirectory({ log: { minLevel: "debug", sink: row => rows.push(row) } });
  async function start(role, extra) {
    const options = role === "authority" ? { executor, jobStore: { mode: "memory" } } : { outboundOnly };
    const app = await startApplication(directory, fixture.roles[role], { ...options, ...extra });
    if (role === "authority") assert.equal(app.executor, executor);
    applications.push(app);
    return app;
  }
  const a = await start("caller"), d = await start("reader", { pause: readerPause });
  const b = await start("authority", { pause, intentSlots, jobStore: { path, mode: "create" } });
  const reopen = (extra = {}) => start("authority", { jobStore: { path, mode: "recover" }, ...extra });
  const entries = d.agent.discover({ instance: b.instance }).entries;
  async function bind(index = 0) {
    const authority = entries[index].reference;
    const contract = await b.bindDelegation({ ...fixture.contract, caller: a.instance, authority,
      recovery: { ...fixture.contract.recovery, reader: d.instance } });
    const handle = await d.keepRecovery(contract);
    const write = b.grant(authority, "submit", a.agent);
    const read = b.grant(authority, "recover", d.agent);
    return { contract, handle, write, read };
  }
  return { path, rows, a, b, d, start, reopen, bind, ...await bind() };
}

async function crash(group, scenario, value = fixture.input) {
  const { a, b, contract, write, read } = group;
  const pending = a.delegate(contract, value, write.permit);
  const state = await Promise.race([b.paused, pending]);
  assert.equal(state.submissions, scenario.submissions);
  assert.equal(state.jobs, scenario.submissions);
  process.kill(b.pid, "SIGKILL");
  assert.deepEqual(await pending, restart.interrupted);
  await b.exited;
  assert.equal(write.signal.reason, "host_left");
  assert.equal(read.signal.reason, "host_left");
}

// An independent connection inspects application state after the writer is dead.
function retained(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const rows = sql => db.prepare(sql).all().map(row => ({ ...row }));
    return { jobs: rows("SELECT intent, receipt, status, result FROM jobs ORDER BY intent"),
      documents: rows("SELECT intent, value FROM documents ORDER BY intent") };
  } finally { db.close(); }
}

jobTest("killing B after it commits leaves both a business write and matching durable result", options, async t => {
  const group = await setup(t);
  const scenario = restart.cases.lost_delivery;
  await crash(group, scenario);
  const intent = group.contract.authority.object;
  const data = retained(group.path);
  assert.deepEqual(data.documents, [{ intent, value: fixture.input }]);
  assert.equal(data.jobs.length, 1);
  const { receipt } = data.jobs[0];
  assert.ok(receipt && receipt !== intent);
  assert.deepEqual(data.jobs, [{ intent, receipt, status: scenario.status, result: scenario.result }]);
  assert.ok(!group.rows.some(row => row.event === "call_verified"));
});

async function reopenForReader(group, extra) {
  const b = await group.reopen(extra);
  const { d, contract } = group;
  const ref = d.agent.resolve({ instance: b.instance, object: contract.authority.object });
  return { b, ref };
}

jobTest("a restarted B serves D's original evidence only on a newly bound read route", options, async t => {
  const group = await setup(t);
  const { a, b, d, contract, read, write, handle, path, rows } = group;
  const scenario = restart.cases.lost_delivery;
  await crash(group, scenario);
  const before = retained(path);
  const bytes = await readFile(path);
  const { b: replacement, ref } = await reopenForReader(group);
  assert.notEqual(replacement.instance, b.instance);
  assert.notEqual(ref.visit, contract.authority.visit);
  assert.equal(ref.object, contract.authority.object);
  const [entry] = a.agent.discover({ instance: replacement.instance }).entries;
  assert.deepEqual(entry.tasks, restart.reopened_tasks);
  assert.throws(() => replacement.grant(ref, "submit", a.agent), /unknown_task/);
  assert.equal((await a.delegate(contract, fixture.input, write.permit)).error, "stale_reference");
  assert.equal((await a.agent.invoke(ref, "submit", { value: fixture.input }, write.permit)).error, "unknown_task");
  assert.equal((await d.recover(handle, read.permit)).error, "stale_reference");
  await a.close();
  const rebound = await d.rebindRecovery(handle, ref);
  assert.notEqual(rebound, handle);
  assert.deepEqual(await d.recover(rebound), fixture.denied);
  assert.deepEqual(await d.recover(rebound, read.permit), fixture.denied);
  assert.deepEqual(await d.recover(rebound, write.permit), fixture.denied);
  const fresh = replacement.grant(ref, "recover", d.agent);
  assert.equal((await d.recover(handle, fresh.permit)).error, "stale_reference");
  assert.equal((await d.agent.invoke(ref, "submit", { value: fixture.input }, fresh.permit)).error, "unknown_task");
  const [job] = before.jobs;
  const expected = { receipt: job.receipt, result: scenario.result, status: scenario.status };
  for (let i = 0; i < 2; i++) {
    const reply = await d.recover(rebound, fresh.permit);
    assert.deepEqual(reply, { status: "verified", effects: scenario.read_effects,
      possiblePartialEffects: false, observation: expected });
  }
  assert.deepEqual(await replacement.snapshot(), { submissions: 0, jobs: 1, reads: 4 });
  assert.deepEqual(retained(path), before);
  assert.deepEqual(await readFile(path), bytes);
  assert.equal(rows.filter(row => row.event === "call_dispatched" && row.task === "submit").length, 1);
  assert.equal(rows.filter(row => row.event === "call_verified" && row.callee_instance === replacement.instance).length, 2);
  for (const privateValue of [job.receipt, fixture.input, fixture.result, path, handle, rebound, ref.object])
    assert.ok(!JSON.stringify(rows).includes(privateValue));
});

async function reconnect(group, extra) {
  const { b, ref } = await reopenForReader(group, extra);
  const handle = await group.d.rebindRecovery(group.handle, ref);
  const read = b.grant(ref, "recover", group.d.agent);
  return { b, ref, handle, read, query: () => group.d.recover(handle, read.permit) };
}

jobTest("a pre-submit crash leaves only the binding, so read-only recovery reports unknown", options, async t => {
  const scenario = restart.cases.unknown;
  const group = await setup(t, scenario.pause);
  await crash(group, scenario);
  assert.deepEqual(retained(group.path), { jobs: [], documents: [] });
  const { b, query } = await reconnect(group);
  for (let i = 0; i < 2; i++) assert.deepEqual(await query(), fixture.before_submit.reply);
  assert.deepEqual(await b.snapshot(), { submissions: 0, jobs: 0, reads: 2 });
  assert.deepEqual(retained(group.path), { jobs: [], documents: [] });
});

jobTest("a recovered query still needs a live permit between the lookup and observation", options, async t => {
  const group = await setup(t);
  await crash(group, restart.cases.lost_delivery);
  const { b, ref, handle, read, query } = await reconnect(group, { pause: "after-lookup" });
  const before = retained(group.path);
  const pending = query();
  assert.deepEqual(await Promise.race([pending, b.paused]), { submissions: 0, jobs: 1, reads: 1 });
  read.revoke();
  const reply = await pending;
  assert.equal(reply.status, "cancelled");
  assert.equal(reply.error, "permission_revoked");
  assert.equal(reply.observation, undefined);
  await b.resume();
  assert.deepEqual(await query(), fixture.denied);
  const fresh = b.grant(ref, "recover", group.d.agent);
  assert.equal((await group.d.recover(handle, fresh.permit)).observation.receipt, before.jobs[0].receipt);
  assert.deepEqual(await b.snapshot(), { submissions: 0, jobs: 1, reads: 3 });
  assert.deepEqual(retained(group.path), before);
});

function edit(path, sql, ...args) {
  const db = new DatabaseSync(path);
  try { db.prepare(sql).run(...args); } finally { db.close(); }
}

jobTest("a different saved caller for the same object cannot redirect D's route", options, async t => {
  const group = await setup(t);
  await crash(group, restart.cases.lost_delivery);
  edit(group.path, "UPDATE delegations SET contract = ?", JSON.stringify({ ...group.contract, caller: "unrelated" }));
  const { b, ref } = await reopenForReader(group);
  await assert.rejects(group.d.rebindRecovery(group.handle, ref), /evidence_mismatch/);
  const permit = b.grant(ref, "recover", group.d.agent).permit;
  assert.deepEqual(await group.d.agent.invoke(ref, "recover", {}, permit), fixture.unbound);
  assert.deepEqual(await b.snapshot(), { submissions: 0, jobs: 1, reads: 0 });
});

for (const [fault, change] of [
  ["missing document", "DELETE FROM documents"],
  ["different receipt", "UPDATE jobs SET receipt = 'unrelated'"],
  ["another result", "UPDATE jobs SET result = 'previous-validation'"],
  ["unsupported terminal state", "UPDATE jobs SET status = 'done'"],
]) {
  jobTest("inconsistent evidence cannot verify a result after restart: " + fault, options, async t => {
    const group = await setup(t);
    await crash(group, restart.cases.lost_delivery);
    edit(group.path, change);
    const before = await readFile(group.path);
    const { b, query } = await reconnect(group);
    assert.deepEqual(await query(), restart.inconsistent);
    assert.equal((await b.snapshot()).submissions, 0);
    assert.deepEqual(await readFile(group.path), before);
  });
}

for (const [pause, change, reason] of [
  ["after-lookup", "UPDATE documents SET value = 'other-document'", "changed document"],
  ["after-observe", "UPDATE delegations SET contract = '{}'", "changed binding"],
  ["after-observe", "DROP TABLE documents", "unavailable storage"],
]) {
  jobTest("durable evidence is rechecked before delivery at " + pause + " with " + reason, options, async t => {
    const group = await setup(t);
    await crash(group, restart.cases.lost_delivery);
    const { b, query } = await reconnect(group, { pause });
    const pending = query();
    assert.equal((await Promise.race([pending, b.paused])).submissions, 0);
    edit(group.path, change);
    await b.resume();
    assert.deepEqual(await pending, restart.inconsistent);
    assert.deepEqual(await query(), restart.inconsistent);
    assert.equal((await b.snapshot()).submissions, 0);
  });
}

jobTest("B dies between the SQLite commit and its very first Effect reply", options, async t => {
  const scenario = restart.cases.success;
  const group = await setup(t, scenario.pause);
  await crash(group, scenario);
  const data = retained(group.path);
  assert.equal(data.documents.length, scenario.documents);
  const route = await reconnect(group);
  assert.deepEqual(await route.query(), { status: "verified", possiblePartialEffects: false, effects: 2,
    observation: { receipt: data.jobs[0].receipt, status: scenario.status, result: scenario.result } });
  assert.equal(group.rows.some(row => row.task === "submit" && row.event === "ended_without_reply"), true);
  assert.equal(group.rows.some(row => row.task === "submit" && row.event === "call_verified"), false);
  assert.deepEqual(await route.b.snapshot(), { submissions: 0, jobs: 1, reads: 2 });
  assert.deepEqual(retained(group.path), data);
});

jobTest("a rejected document insert rolls back the receipt row and is never retried on open", options, async t => {
  const group = await setup(t, "");
  const { b, a, contract, write, path } = group;
  edit(path, "CREATE TRIGGER reject_document BEFORE INSERT ON documents BEGIN SELECT RAISE(ABORT, 'test'); END");
  const outcome = await a.delegate(contract, fixture.input, write.permit);
  assert.equal(outcome.status, "failed");
  assert.equal(outcome.receipt, undefined);
  assert.deepEqual(await b.snapshot(), { submissions: 1, jobs: 0, reads: 0 });
  await b.close();
  assert.deepEqual(retained(path), { jobs: [], documents: [] });
  const route = await reconnect(group);
  assert.deepEqual(await route.query(), fixture.before_submit.reply);
  assert.deepEqual(await route.b.snapshot(), { submissions: 0, jobs: 0, reads: 1 });
});

jobTest("one origin survives two recovery restarts, with no transferred permits or new submissions", options, async t => {
  const group = await setup(t);
  await crash(group, restart.cases.lost_delivery);
  const { path, d } = group;
  const before = await readFile(path);
  const first = await reconnect(group);
  const observed = await first.query();
  process.kill(first.b.pid, "SIGKILL");
  await first.b.exited;
  assert.equal(first.read.signal.reason, "host_left");
  const { b, ref } = await reopenForReader(group);
  const current = await d.rebindRecovery(first.handle, ref);
  assert.equal(await d.rebindRecovery(group.handle, ref), current);
  const permit = b.grant(ref, "recover", d.agent).permit;
  assert.deepEqual(await d.recover(current, first.read.permit), fixture.denied);
  assert.equal((await d.recover(first.handle, permit)).error, "stale_reference");
  assert.deepEqual(await d.recover(current, permit), observed);
  assert.deepEqual(await b.snapshot(), { submissions: 0, jobs: 1, reads: 2 });
  assert.deepEqual(await readFile(path), before);
});

jobTest("D cannot exchange two durable intents or use a different application as the recovery host", options, async t => {
  const group = await setup(t, "", 2);
  const { b, d, a, contract, write, handle, start } = group;
  const two = await group.bind(1);
  const first = await a.delegate(contract, fixture.input, write.permit);
  const second = await a.delegate(two.contract, "document-8", two.write.permit);
  assert.ok(first.receipt && second.receipt && first.receipt !== second.receipt);
  assert.deepEqual(await a.delegate(contract, "different", write.permit), fixture.replay);
  const { b: next, ref } = await reopenForReader(group);
  await assert.rejects(d.rebindRecovery(handle, ref), /authority_live/);
  await b.close();
  const unrelated = await start("authority");
  const different = d.agent.resolve({ instance: unrelated.instance });
  await assert.rejects(d.rebindRecovery(handle, different), /evidence_mismatch/);
  const ref2 = d.agent.resolve({ instance: next.instance, object: two.contract.authority.object });
  await assert.rejects(d.rebindRecovery(handle, ref2), /evidence_mismatch/);
  const left = await d.rebindRecovery(handle, ref);
  const right = await d.rebindRecovery(two.handle, ref2);
  const permit = next.grant(ref2, "recover", d.agent).permit;
  assert.deepEqual(await d.recover(left, permit), fixture.denied);
  const observed = await d.recover(right, permit);
  assert.deepEqual(observed.observation, { receipt: second.receipt, status: "succeeded", result: "validated-document-8" });
  const stranger = await start("reader");
  await assert.rejects(stranger.rebindRecovery(handle, ref), /not_found/);
  const misissued = next.grant(ref, "recover", stranger.agent);
  assert.deepEqual(await stranger.agent.invoke(ref, "recover", {}, misissued.permit), fixture.wrong_actor);
  assert.deepEqual(await next.snapshot(), { submissions: 0, jobs: 2, reads: 2 });
});

jobTest("missing or existing storage cannot silently become a writable job service", options, async t => {
  const group = await setup(t);
  await crash(group, restart.cases.lost_delivery);
  const { path, reopen } = group;
  const original = await readFile(path);
  await assert.rejects(reopen({ jobStore: { path, mode: "create" } }), /job_store_exists/);
  await assert.rejects(reopen({ jobStore: { path: path + ".absent", mode: "recover" } }), /job_store_unavailable/);
  await assert.rejects(readFile(path + ".absent"), { code: "ENOENT" });
  assert.deepEqual(await readFile(path), original);
});

jobTest("an incompatible store revision is refused before discovery", options, async t => {
  const group = await setup(t);
  await crash(group, restart.cases.lost_delivery);
  const { path, reopen } = group;
  edit(path, "PRAGMA user_version = 2");
  const original = await readFile(path);
  await assert.rejects(reopen(), /incompatible_job_store/);
  assert.deepEqual(await readFile(path), original);
});

jobTest("an unrelated database with the same schema version is not a job authority", options, async t => {
  const group = await setup(t);
  await crash(group, restart.cases.lost_delivery);
  edit(group.path, "PRAGMA application_id = 0");
  await assert.rejects(group.reopen(), /incompatible_job_store/);
});

jobTest("the owner supplies inert store options and recovery never falls back to memory", options, async t => {
  const { start, path } = await setup(t);
  let touched = false;
  const config = { get mode() { touched = true; return "recover"; }, path };
  for (const jobStore of [config, { path, mode: "open" }, { mode: "recover", path: "relative" },
    { mode: "recover", path, permit: {} }, null]) {
    await assert.rejects(start("authority", { jobStore }), /invalid_job_store/);
  }
  assert.equal(touched, false);
});

jobTest("a durable validation failure is distinct from missing evidence", options, async t => {
  const scenario = restart.cases.failure;
  const group = await setup(t, scenario.pause);
  await crash(group, scenario, scenario.input);
  const data = retained(group.path);
  assert.equal(data.documents.length, scenario.documents);
  assert.equal(data.jobs.length, 1);
  const { receipt } = data.jobs[0];
  assert.ok(receipt);
  const route = await reconnect(group);
  const outcome = await route.query();
  assert.deepEqual(outcome, { status: "verified", possiblePartialEffects: false, effects: scenario.read_effects,
    observation: { status: scenario.status, receipt, result: null } });
  assert.deepEqual(retained(group.path), data);
});

jobTest("the read-only authority never substitutes another document's successful record", options, async t => {
  const group = await setup(t, "", 2);
  const two = await group.bind(1);
  const previous = await group.a.delegate(group.contract, fixture.input, group.write.permit);
  const failed = await group.a.delegate(two.contract, "", two.write.permit);
  assert.ok(previous.receipt && failed.receipt && previous.receipt !== failed.receipt);
  await group.b.close();
  const route = await reconnect({ ...group, ...two });
  assert.deepEqual((await route.query()).observation, { receipt: failed.receipt, status: "failed", result: null });
  const data = retained(group.path);
  assert.equal(data.jobs.length, 2);
  assert.deepEqual(data.documents, [{ intent: group.contract.authority.object, value: fixture.input }]);
});

jobTest("a read-only store exposes no submit method or binding writer", options, async t => {
  const group = await setup(t);
  await crash(group, restart.cases.lost_delivery);
  const store = openJobStore(group.path, "recover");
  try {
    assert.equal(store.submit, undefined);
    assert.equal(store.record, undefined);
    assert.equal(store.size, 1);
  } finally { store.close(); }
});

executorTest("a read-only window omits the write from its VM catalog even with an incorrect grant list", options, async t => {
  const group = await setup(t);
  await crash(group, restart.cases.lost_delivery);
  const store = openJobStore(group.path, "recover");
  const reader = openJobWindow(store, { grants: () => ["jobs.read", "jobs.submit"] });
  const before = retained(group.path);
  try {
    const rejected = await reader.run(jobPrograms.submit, { key: group.contract.authority.object, value: "again" });
    assert.equal(rejected.status, "failed");
    assert.equal(rejected.possiblePartialEffects, false);
    assert.equal(rejected.report, undefined);
    assert.deepEqual(reader.describe().map(operation => operation.name), ["jobs.lookup", "jobs.observe"]);
    assert.deepEqual(retained(group.path), before);
  } finally { reader.close(); store.close(); }
});

jobTest("directory retirement alone is insufficient while the original process still owns its store", options, async t => {
  const group = await setup(t, "");
  const { a, b, d, contract, write, handle } = group;
  const { receipt } = await a.delegate(contract, fixture.input, write.permit);
  const { b: replacement, ref } = await reopenForReader(group);
  assert.equal(b.leave(), true);
  assert.ok(write.signal.aborted);
  assert.deepEqual(await b.snapshot(), fixture.lost_reply.committed);
  await assert.rejects(d.rebindRecovery(handle, ref), /authority_live/);
  await b.close();
  const fresh = await d.rebindRecovery(handle, ref);
  const permit = replacement.grant(ref, "recover", d.agent).permit;
  assert.equal((await d.recover(fresh, permit)).observation.receipt, receipt);
  assert.equal((await replacement.snapshot()).submissions, 0);
});

jobTest("a versioned store missing its application table is refused before discovery", options, async t => {
  const group = await setup(t);
  await crash(group, restart.cases.lost_delivery);
  edit(group.path, "DROP TABLE documents");
  const before = await readFile(group.path);
  await assert.rejects(group.reopen(), /incompatible_job_store/);
  assert.equal(group.d.agent.discover({ host: "jobs" }).entries.length, 0);
  assert.deepEqual(await readFile(group.path), before);
});

jobTest("a fresh grant cannot release a verified reply waiting in D from a dead reader process", options, async t => {
  const group = await setup(t, restart.cases.success.pause, 1, "before-recovery-delivery");
  await crash(group, restart.cases.success);
  const { d, path } = group;
  const before = retained(path);
  const original = await reconnect(group);
  const pending = original.query();
  assert.deepEqual(await Promise.race([d.paused, pending]), { status: "verified", hasObservation: true });
  process.kill(original.b.pid, "SIGKILL");
  await original.b.exited;
  const next = await reconnect({ ...group, handle: original.handle });
  assert.equal((await next.query()).observation.receipt, before.jobs[0].receipt);
  await d.resume();
  assert.deepEqual(await pending, { status: "cancelled", error: "host_left", possiblePartialEffects: false });
  assert.deepEqual(await next.b.snapshot(), { submissions: 0, jobs: 1, reads: 2 });
  assert.deepEqual(retained(path), before);
});

jobTest("losing the stored declaration during rebind withholds the route without losing B", options, async t => {
  const group = await setup(t);
  await crash(group, restart.cases.lost_delivery);
  const { b, ref } = await reopenForReader(group);
  edit(group.path, "ALTER TABLE delegations RENAME COLUMN contract TO unavailable");
  await assert.rejects(group.d.rebindRecovery(group.handle, ref), /evidence_mismatch/);
  const grant = b.grant(ref, "recover", group.d.agent);
  assert.deepEqual(await group.d.agent.invoke(ref, "recover", {}, grant.permit), fixture.unbound);
  assert.deepEqual(await b.snapshot(), { submissions: 0, jobs: 1, reads: 0 });
});

jobTest("failure to persist the original delegation leaves no executable binding", options, async t => {
  const group = await setup(t, "", 2);
  const { a, b, d, path } = group;
  const [, { reference }] = d.agent.discover({ instance: b.instance }).entries;
  edit(path, "CREATE TRIGGER reject_binding BEFORE INSERT ON delegations BEGIN SELECT RAISE(ABORT, 'test'); END");
  await assert.rejects(group.bind(1), /job_store_unavailable/);
  const write = b.grant(reference, "submit", a.agent);
  assert.deepEqual(await a.agent.invoke(reference, "submit", { value: fixture.input }, write.permit), fixture.unbound);
  assert.deepEqual(await b.snapshot(), { submissions: 0, jobs: 0, reads: 0 });
  await b.close();
  const replacement = await group.reopen();
  assert.deepEqual(d.agent.discover({ instance: replacement.instance }).entries.map(row => row.reference.object),
    [group.contract.authority.object]);
  assert.deepEqual(retained(path), { jobs: [], documents: [] });
});

jobTest("A exits first and B crashes before replying without cancelling the committed job", options, async t => {
  const group = await setup(t, restart.cases.success.pause);
  const { a, b, d, path, write, read, contract } = group;
  const pending = a.delegate(contract, fixture.input, write.permit);
  assert.deepEqual(await Promise.race([b.paused, pending]), fixture.lost_reply.committed);
  const before = retained(path);
  await a.close();
  assert.deepEqual(await pending, fixture.lost_reply.action);
  assert.equal(write.signal.reason, "caller_left");
  assert.equal(read.signal.aborted, false);
  assert.deepEqual(await b.snapshot(), fixture.lost_reply.committed);
  process.kill(b.pid, "SIGKILL");
  await b.exited;
  assert.equal(read.signal.reason, "host_left");
  const route = await reconnect(group);
  assert.deepEqual(await d.recover(route.handle, read.permit), fixture.denied);
  const observation = { receipt: before.jobs[0].receipt, status: "succeeded", result: fixture.result };
  assert.deepEqual(await route.query(), { status: "verified", effects: 2, possiblePartialEffects: false, observation });
  assert.deepEqual(await route.b.snapshot(), { submissions: 0, jobs: 1, reads: 2 });
  assert.deepEqual(retained(path), before);
});

// Both authorities budget the entire serialized observation, including
// escaped characters and the 36-byte receipt. Keep the input itself in bounds.
for (const extra of [0, 1]) {
  jobTest("UTF-8 observation at 4096 + " + extra + " bytes survives restart without truncation", options, async t => {
    const group = await setup(t, "");
    const { a, b, path, contract, write } = group;
    const prefix = '图纸🌱"\n';
    const base = JSON.stringify({ receipt: "x".repeat(36), status: "succeeded", result: "validated-" + prefix });
    const room = 4096 + extra - Buffer.byteLength(base);
    const input = prefix + "中".repeat(Math.floor(room / 3)) + "a".repeat(room % 3);
    assert.ok(Buffer.byteLength(input) < 4096);
    const reply = await a.delegate(contract, input, write.permit);
    assert.equal(reply.status, extra ? "failed" : "verified");
    assert.deepEqual(await b.snapshot(), { jobs: 1 - extra, reads: 0, submissions: 1 });
    await b.close();
    const before = retained(path);
    const route = await reconnect(group);
    const result = await route.query();
    if (extra) {
      assert.deepEqual(before, { jobs: [], documents: [] });
      assert.equal(reply.receipt, undefined);
      assert.deepEqual(result, fixture.before_submit.reply);
    } else {
      const intent = contract.authority.object;
      const job = { receipt: reply.receipt, status: "succeeded", result: "validated-" + input };
      assert.equal(Buffer.byteLength(JSON.stringify(job)), 4096);
      assert.deepEqual(before, { jobs: [{ ...job, intent }], documents: [{ intent, value: input }] });
      assert.deepEqual(result.observation, job);
    }
    assert.deepEqual(retained(path), before);
    assert.deepEqual(await route.b.snapshot(), { jobs: 1 - extra, submissions: 0, reads: 2 - extra });
  });
}
