import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { jobTest } from "../agent/delegation/authority-tests.mjs";
import { createHostDirectory } from "../agent/directory/directory.mjs";
import { startApplication } from "../agent/directory/process.mjs";

const fixture = JSON.parse(await readFile(new URL(
  "../../../fixtures/discovery/delegation-v1.json", import.meta.url), "utf8"));
const options = { timeout: 20000 };

async function setup({ t, executor, outboundOnly }, pause, intentSlots = 1, onRow) {
  const rows = [];
  const directory = createHostDirectory({ log: { minLevel: "debug", sink(row) { rows.push(row); onRow?.(row); } } });
  async function start(role) {
    const jobs = role === "authority" ? { executor, jobStore: { mode: "memory" } } : { outboundOnly };
    const member = await startApplication(directory, fixture.roles[role], { pause, intentSlots, ...jobs });
    if (role === "authority") assert.equal(member.executor, executor);
    t.after(() => member.close());
    return member;
  }
  const b = await start("authority");
  const { entries } = directory.agent.discover({ instance: b.instance });
  const a = await start("caller"), d = await start("reader");
  return { a, b, d, entries, rows, start };
}

jobTest("a task grant alone cannot submit or query before B accepts a delegation", options, async t => {
  const { a, b, d, entries } = await setup(t);
  const { reference, tasks } = entries[0];
  assert.deepEqual(tasks, fixture.tasks);
  for (const [actor, task, args] of [[a, "submit", { value: fixture.input }], [d, "recover", {}]]) {
    const grant = b.grant(reference, task, actor.agent);
    assert.deepEqual(await actor.agent.invoke(reference, task, args, grant.permit), fixture.unbound);
  }
  assert.deepEqual(await b.snapshot(), { submissions: 0, jobs: 0, reads: 0 });
});

function proposal({ a, d, entries }, index = 0) {
  return { ...fixture.contract, caller: a.instance, authority: entries[index].reference,
    recovery: { ...fixture.contract.recovery, reader: d.instance } };
}

jobTest("B binds the exact live roles and query-only fallback once, before the first effect", options, async t => {
  const group = await setup(t);
  const { b, a } = group;
  const contract = proposal(group);
  const { authority, recovery } = contract;
  for (const change of [
    { profile: "other" }, { schema_version: 2 }, { caller: "" }, { permit: {} },
    { authority: { ...authority, receipt: "x" } }, { submit_task: "recover" },
    { recovery: null }, { recovery: { ...recovery, mode: "retry" } },
    { recovery: { ...recovery, receipt: "x" } }, { recovery: { ...recovery, task: "submit" } },
    { recovery: { ...recovery, reader: a.instance } },
  ]) await assert.rejects(b.bindDelegation({ ...contract, ...change }), /invalid_delegation/);
  for (const field of Object.keys(authority)) {
    await assert.rejects(b.bindDelegation({ ...contract, authority: { ...authority, [field]: "different" } }),
      /stale_reference/);
  }
  await assert.rejects(b.bindDelegation({ ...contract, recovery: { ...recovery, reader: "other" } }), /participant_missing/);
  const accepted = await b.bindDelegation(contract);
  assert.deepEqual(accepted, contract);
  assert.ok([accepted, accepted.authority, accepted.recovery].every(Object.isFrozen));
  contract.recovery.task = "submit";
  assert.equal(accepted.recovery.task, "recover");
  await assert.rejects(b.bindDelegation(accepted), /delegation_bound/);
  assert.deepEqual(await b.snapshot(), { submissions: 0, jobs: 0, reads: 0 });
});

async function bound(t, pause) {
  const group = await setup(t, pause);
  const { b, a } = group;
  const contract = await b.bindDelegation(proposal(group));
  const write = b.grant(contract.authority, contract.submit_task, a.agent);
  return { ...group, contract, write };
}

jobTest("B checks the actual calling instance even with a valid but misassigned task grant", options, async t => {
  const { b, a, d, contract } = await bound(t);
  const ref = contract.authority;
  for (const [actor, task, args] of [[d, "submit", { value: fixture.input }], [a, "recover", {}]]) {
    const mistaken = b.grant(ref, task, actor.agent);
    assert.deepEqual(await actor.agent.invoke(ref, task, args, mistaken.permit), fixture.wrong_actor);
  }
  assert.deepEqual(await b.snapshot(), { submissions: 0, jobs: 0, reads: 0 });
});

jobTest("A delegates one real submit Effect, a second grant or changed input cannot repeat it", options, async t => {
  const { b, a, contract, write, rows } = await bound(t);
  const reply = await a.delegate(contract, fixture.input, write.permit);
  assert.equal(reply.status, "verified");
  assert.equal(reply.effects, 1);
  assert.ok(reply.receipt && reply.receipt !== contract.authority.object);
  const fresh = b.grant(contract.authority, "submit", a.agent);
  for (const value of [fixture.input, "changed"])
    assert.deepEqual(await a.delegate(contract, value, fresh.permit), fixture.replay);
  assert.deepEqual(await b.snapshot(), { submissions: 1, jobs: 1, reads: 0 });
  const delivered = rows.filter(row => row.event === "call_verified");
  assert.deepEqual(delivered.map(row => [row.caller_instance, row.callee_instance, row.task]),
    [[a.instance, b.instance, "submit"]]);
  assert.equal(rows.filter(row => row.runtime?.event === "session_completed").length, 1);
  for (const privateValue of [fixture.input, reply.receipt, contract.authority.object])
    assert.ok(!JSON.stringify(rows).includes(privateValue));
});

jobTest("A exits after commit without its receipt, D recovers only by its own query grant", options, async t => {
  const scenario = fixture.lost_reply;
  const { a, b, d, rows, contract, write } = await bound(t, scenario.pause);
  assert.equal(new Set([a.pid, b.pid, d.pid, process.pid]).size, 4);
  const handle = await d.keepRecovery(structuredClone(contract));
  const pending = a.delegate(contract, fixture.input, write.permit);
  assert.deepEqual(await Promise.race([b.paused, pending]), scenario.committed);
  process.kill(a.pid, "SIGKILL");
  assert.deepEqual(await pending, scenario.action);
  await a.exited;
  assert.equal(write.signal.reason, "caller_left");
  await b.resume();
  assert.deepEqual(await b.snapshot(), scenario.committed);
  const ref = contract.authority;
  const lost = rows.find(row => row.event === "delivery_cancelled" && row.task === "submit");
  assert.equal(lost.reason, "caller_left");
  assert.ok(rows.some(row => row.event === "late_reply_discarded" && row.call_id === lost.call_id));
  assert.ok(!rows.some(row => row.event === "call_verified" && row.task === "submit"));
  for (const credential of [undefined, write.permit, contract, lost.grant_id])
    assert.deepEqual(await d.recover(handle, credential), fixture.denied);
  const read = b.grant(ref, contract.recovery.task, d.agent);
  assert.deepEqual(await d.agent.invoke(ref, "submit", { value: fixture.input }, read.permit), fixture.denied);
  assert.deepEqual(await b.snapshot(), scenario.committed);
  const query = async () => {
    const reply = await d.recover(handle, read.permit);
    assert.equal(reply.status, "verified");
    assert.equal(reply.effects, 2);
    return reply.observation;
  };
  const queued = await query();
  assert.ok(queued.receipt && queued.receipt !== ref.object);
  assert.equal(queued.result, null);
  const stored = await b.finish(ref, "succeeded", fixture.result);
  assert.deepEqual(stored, { receipt: queued.receipt, status: "succeeded", result: fixture.result });
  const first = await query(), second = await query();
  assert.deepEqual([queued.status, first.status, second.status], scenario.observations);
  assert.deepEqual(first, stored);
  assert.deepEqual(second, stored);
  assert.deepEqual(await b.snapshot(), scenario.retained);
  const calls = rows.filter(row => row.event === "call_verified");
  assert.equal(calls.length, 3);
  for (const row of calls) {
    assert.equal(row.caller_instance, d.instance);
    assert.equal(row.callee_instance, b.instance);
    assert.equal(row.context_id, lost.context_id);
    assert.equal(row.task, "recover");
    assert.notEqual(row.grant_id, lost.grant_id);
    assert.equal(rows.filter(event => event.call_id === row.call_id && event.runtime?.event === "session_completed").length, 2);
  }
  for (const value of [fixture.input, fixture.result, queued.receipt, ref.object, handle])
    assert.ok(!JSON.stringify(rows).includes(value));
});

jobTest("a caller lost before submission leaves no job and D reports unknown without replay", options, async t => {
  const scenario = fixture.before_submit;
  const { a, b, d, contract, write } = await bound(t, scenario.pause);
  const handle = await d.keepRecovery(contract);
  const read = b.grant(contract.authority, contract.recovery.task, d.agent);
  const pending = a.delegate(contract, fixture.input, write.permit);
  assert.deepEqual(await Promise.race([b.paused, pending]), scenario.before);
  await a.close();
  assert.deepEqual(await pending, fixture.lost_reply.action);
  await b.resume();
  assert.equal(read.signal.aborted, false);
  assert.deepEqual(await b.snapshot(), scenario.before);
  assert.deepEqual(await d.recover(handle, read.permit), scenario.reply);
  assert.deepEqual(await b.snapshot(), scenario.after);
});

jobTest("a verified query can report a confirmed failure without retrying or promoting a result", options, async t => {
  const { a, b, d, contract, write } = await bound(t);
  const handle = await d.keepRecovery(contract);
  const { receipt } = await a.delegate(contract, fixture.input, write.permit);
  assert.ok(receipt);
  const stored = await b.finish(contract.authority, "failed");
  assert.deepEqual(stored, { receipt, ...fixture.failed });
  const read = b.grant(contract.authority, contract.recovery.task, d.agent);
  assert.deepEqual(await d.recover(handle, read.permit),
    { status: "verified", effects: 2, possiblePartialEffects: false, observation: stored });
  assert.deepEqual(await a.delegate(contract, fixture.input, write.permit), fixture.replay);
  assert.deepEqual(await b.snapshot(), { submissions: 1, jobs: 1, reads: 2 });
});

for (const { pause, reads } of fixture.revoked) {
  jobTest("D loses its grant " + pause + " and cannot collect the in-flight result", options, async t => {
    const { a, b, d, contract, write, rows } = await bound(t, pause);
    const handle = await d.keepRecovery(contract);
    const { authority: ref } = contract;
    const read = b.grant(ref, "recover", d.agent);
    const { receipt } = await a.delegate(contract, fixture.input, write.permit);
    const stored = await b.finish(ref, "succeeded", fixture.result);
    assert.equal(stored.receipt, receipt);
    const pending = d.recover(handle, read.permit);
    const expected = { submissions: 1, jobs: 1, reads };
    assert.deepEqual(await Promise.race([b.paused, pending]), expected);
    read.revoke();
    const stopped = await pending;
    assert.equal(stopped.status, "cancelled");
    assert.equal(stopped.error, "permission_revoked");
    assert.equal(stopped.observation, undefined);
    assert.equal(stopped.receipt, undefined);
    const fresh = b.grant(ref, "recover", d.agent);
    assert.equal((await d.recover(handle, fresh.permit)).error, "busy");
    await b.resume();
    assert.deepEqual(await b.snapshot(), expected);
    assert.ok(!rows.some(row => row.task === "recover" && row.event === "call_verified"));
    assert.deepEqual(await d.recover(handle, read.permit), fixture.denied);
    assert.deepEqual((await d.recover(handle, fresh.permit)).observation, stored);
    assert.deepEqual(await b.snapshot(), { ...expected, reads: reads + 2 });
  });
}

jobTest("two intents in B cannot exchange read grants, arguments, receipts or prior successes", options, async t => {
  const group = await setup(t, "after-submit", 2);
  const { a, b, d, entries } = group;
  assert.equal(entries.length, 2);
  const [first, second] = await Promise.all([0, 1].map(async index => {
    const contract = await b.bindDelegation(proposal(group, index));
    const ref = contract.authority;
    return { ref, contract, handle: await d.keepRecovery(contract),
      write: b.grant(ref, "submit", a.agent), read: b.grant(ref, "recover", d.agent) };
  }));
  const submit = intent => a.delegate(intent.contract, fixture.input, intent.write.permit);
  const pending = submit(first);
  assert.deepEqual(await Promise.race([pending, b.paused]), fixture.lost_reply.committed);
  assert.equal((await submit(first)).error, "busy");
  assert.equal((await submit(second)).error, "busy");
  await b.resume();
  const { receipt } = await pending;
  await b.finish(first.ref, "succeeded", fixture.result);
  assert.deepEqual(await d.recover(second.handle, first.read.permit), fixture.denied);
  assert.equal((await d.agent.invoke(first.ref, "recover", { receipt }, first.read.permit)).error, "invalid_arguments");
  assert.deepEqual(await d.recover(second.handle, second.read.permit), fixture.before_submit.reply);
  const next = await submit(second);
  assert.notEqual(next.receipt, receipt);
  await b.finish(second.ref, "failed");
  const read = async intent => (await d.recover(intent.handle, intent.read.permit)).observation;
  assert.deepEqual(await read(second), { receipt: next.receipt, ...fixture.failed });
  assert.deepEqual(await read(first), { receipt, status: "succeeded", result: fixture.result });
  assert.deepEqual(await b.snapshot(), { submissions: 2, jobs: 2, reads: 5 });
});

jobTest("a new D cannot inherit recovery, even with the same application name and a new grant", options, async t => {
  const { a, b, d, contract, write, start } = await bound(t);
  const handle = await d.keepRecovery(contract);
  const ref = contract.authority;
  const old = b.grant(ref, "recover", d.agent);
  await a.delegate(contract, fixture.input, write.permit);
  await d.close();
  assert.ok(old.signal.aborted);
  const newcomer = await start("reader");
  const fresh = b.grant(ref, "recover", newcomer.agent);
  await assert.rejects(newcomer.keepRecovery(contract), /delegation_mismatch/);
  assert.equal((await newcomer.recover(handle, fresh.permit)).error, "not_found");
  assert.deepEqual(await newcomer.agent.invoke(ref, "recover", {}, fresh.permit), fixture.wrong_actor);
  await assert.rejects(b.bindDelegation({ ...contract, recovery: { ...contract.recovery, reader: newcomer.instance } }),
    /delegation_bound/);
  assert.deepEqual(await b.snapshot(), fixture.lost_reply.committed);
});

jobTest("a visit change or new B retires recovery without looking up another job", options, async t => {
  const { b, d, a, contract, write, start } = await bound(t);
  const handle = await d.keepRecovery(contract);
  await a.delegate(contract, fixture.input, write.permit);
  const old = b.grant(contract.authority, "recover", d.agent);
  const freshRef = b.revisit(contract.authority.object);
  const fresh = b.grant(freshRef, "recover", d.agent);
  assert.ok(old.signal.aborted);
  assert.equal((await d.recover(handle, old.permit)).error, "stale_reference");
  assert.deepEqual(await d.agent.invoke(freshRef, "recover", {}, fresh.permit), fixture.wrong_actor);
  assert.deepEqual(await b.snapshot(), fixture.lost_reply.committed);
  await b.close();
  const replacement = await start("authority");
  const ref = d.agent.resolve({ instance: replacement.instance });
  const read = replacement.grant(ref, "recover", d.agent);
  assert.equal((await d.recover(handle, read.permit)).error, "stale_reference");
  assert.deepEqual(await d.agent.invoke(ref, "recover", {}, read.permit), fixture.unbound);
  assert.deepEqual(await replacement.snapshot(), fixture.before_submit.before);
});

jobTest("A and D must present the same data B accepted even with a live grant", options, async t => {
  const { a, b, d, contract, write, rows } = await bound(t);
  const wrongReader = { ...contract, recovery: { ...contract.recovery, reader: "different" } };
  assert.deepEqual(await a.delegate(wrongReader, fixture.input, write.permit), fixture.wrong_actor);
  for (const change of [
    { caller: "different" }, { submit_task: "another" },
    { recovery: { ...contract.recovery, task: "another" } },
    { submit_task: "recover", recovery: { ...contract.recovery, task: "submit" } },
  ]) await assert.rejects(d.keepRecovery({ ...contract, ...change }), /delegation_mismatch/);
  assert.equal(rows.some(row => row.event === "call_dispatched"), false);
  assert.deepEqual(await b.snapshot(), fixture.before_submit.before);
  const handle = await d.keepRecovery(JSON.parse(JSON.stringify(contract)));
  assert.deepEqual(await d.recover(handle), fixture.denied);
  assert.deepEqual(await b.snapshot(), fixture.before_submit.before);
});

jobTest("revocation after B verifies the query but before D receives it withholds the result", options, async t => {
  let read;
  const group = await setup(t, "before-recovery-delivery", 1, row => {
    // The observer is also the grant owner in this test. It can retire its
    // grant at the directory boundary before the second IPC hop.
    if (row.event === "call_verified" && row.task === "recover") read.revoke();
  });
  const { a, b, d } = group;
  const contract = await b.bindDelegation(proposal(group));
  const ref = contract.authority;
  const write = b.grant(ref, "submit", a.agent);
  const handle = await d.keepRecovery(contract);
  await a.delegate(contract, fixture.input, write.permit);
  await b.finish(ref, "succeeded", fixture.result);
  read = b.grant(ref, "recover", d.agent);
  const pending = d.recover(handle, read.permit);
  assert.deepEqual(await Promise.race([d.paused, pending]), { status: "cancelled", hasObservation: false });
  await d.resume();
  const result = await pending;
  assert.equal(read.signal.aborted, true);
  assert.deepEqual(result, { status: "cancelled", possiblePartialEffects: false, error: "permission_revoked" });
  assert.deepEqual(await b.snapshot(), { submissions: 1, jobs: 1, reads: 2 });
});

jobTest("revoking A after submission leaves D's independently granted read valid", options, async t => {
  const { a, b, d, contract, write } = await bound(t, "after-submit");
  const ref = contract.authority;
  const read = b.grant(ref, "recover", d.agent);
  const handle = await d.keepRecovery(contract);
  assert.deepEqual(await d.agent.invoke(ref, "submit", { value: fixture.input }, write.permit), fixture.denied);
  const pending = a.delegate(contract, fixture.input, write.permit);
  assert.deepEqual(await Promise.race([b.paused, pending]), fixture.lost_reply.committed);
  write.revoke();
  assert.deepEqual(await pending, { status: "cancelled", possiblePartialEffects: true, error: "permission_revoked" });
  await b.resume();
  const stored = await b.finish(ref, "succeeded", fixture.result);
  const fresh = b.grant(ref, "submit", a.agent);
  assert.deepEqual(await a.delegate(contract, fixture.input, fresh.permit), fixture.replay);
  assert.deepEqual((await d.recover(handle, read.permit)).observation, stored);
  assert.deepEqual(await b.snapshot(), { submissions: 1, jobs: 1, reads: 2 });
});

jobTest("D rechecks a verified read when publishing it to its caller", options, async t => {
  const { a, b, d, contract, write } = await bound(t, "before-recovery-delivery");
  const handle = await d.keepRecovery(contract);
  const read = b.grant(contract.authority, "recover", d.agent);
  await a.delegate(contract, fixture.input, write.permit);
  const pending = d.recover(handle, read.permit);
  assert.deepEqual(await Promise.race([d.paused, pending]), { status: "verified", hasObservation: true });
  read.revoke();
  await d.resume();
  assert.deepEqual(await pending, { status: "cancelled", error: "permission_revoked", possiblePartialEffects: false });
  assert.deepEqual(await b.snapshot(), { submissions: 1, jobs: 1, reads: 2 });
});

jobTest("D can forget a local recovery address without cancelling B or changing its grant", options, async t => {
  const { a, b, d, contract, write } = await bound(t);
  const first = await d.keepRecovery(contract);
  const read = b.grant(contract.authority, "recover", d.agent);
  const { receipt } = await a.delegate(contract, fixture.input, write.permit);
  await a.close();
  assert.equal(await d.keepRecovery(structuredClone(contract)), first);
  assert.equal(await d.forgetRecovery(first), true);
  assert.equal(await d.forgetRecovery(first), false);
  assert.equal((await d.recover(first, read.permit)).error, "not_found");
  assert.deepEqual(await b.snapshot(), fixture.lost_reply.committed);
  const fresh = await d.keepRecovery(contract);
  assert.notEqual(fresh, first);
  assert.equal((await d.recover(fresh, read.permit)).observation.receipt, receipt);
});

jobTest("D bounds retained recovery records and never silently evicts a live address", options, async t => {
  const group = await setup(t, "", 64);
  const { a, b, d, start } = group;
  const firstPage = d.agent.discover({ instance: b.instance }, 64);
  const keep = async (authority, target) => d.keepRecovery(await target.bindDelegation({
    ...fixture.contract, authority, caller: a.instance, recovery: { ...fixture.contract.recovery, reader: d.instance },
  }));
  const handles = [];
  for (const { reference } of firstPage.entries) handles.push(await keep(reference, b));
  assert.equal(new Set(handles).size, 64);
  const next = await start("authority");
  const [entry] = d.agent.discover({ instance: next.instance }).entries;
  const extra = await next.bindDelegation({ ...proposal(group), authority: entry.reference });
  await assert.rejects(d.keepRecovery(extra), /recovery_capacity/);
  assert.equal(await d.forgetRecovery(handles[0]), true);
  assert.ok(await d.keepRecovery(extra));
  const last = firstPage.entries.at(-1).reference;
  const read = b.grant(last, "recover", d.agent);
  assert.deepEqual(await d.recover(handles.at(-1), read.permit), fixture.before_submit.reply);
  assert.deepEqual(await next.snapshot(), fixture.before_submit.before);
});

jobTest("delegate values and recovery handles must be inert bounded strings before crossing IPC", options, async t => {
  const { a, b, d, contract, write } = await bound(t);
  const handle = await d.keepRecovery(contract);
  const read = b.grant(contract.authority, "recover", d.agent);
  let serialized = false;
  const wrapper = value => ({ toJSON() { serialized = true; return value; } });
  const invalid = { status: "rejected", possiblePartialEffects: false, error: "invalid_arguments" };
  for (const value of [wrapper(fixture.input), "中".repeat(1366), "bad\0input", "\ud800", 1n])
    assert.deepEqual(await a.delegate(contract, value, write.permit), invalid);
  assert.deepEqual(await d.recover(wrapper(handle), read.permit), invalid);
  assert.equal(await d.forgetRecovery(wrapper(handle)), false);
  assert.equal(serialized, false);
  assert.deepEqual(await b.snapshot(), fixture.before_submit.before);
  assert.deepEqual(await d.recover(handle, read.permit), fixture.before_submit.reply);
  assert.equal((await a.delegate(contract, fixture.input, write.permit)).status, "verified");
});

jobTest("B keeps the queued job when a proposed completion would not fit its readback", options, async t => {
  const { a, b, d, contract, write } = await bound(t);
  const ref = contract.authority;
  const handle = await d.keepRecovery(contract);
  const read = b.grant(ref, "recover", d.agent);
  const { receipt } = await a.delegate(contract, fixture.input, write.permit);
  let serialized = false;
  const empty = JSON.stringify({ receipt, status: "succeeded", result: "" });
  const exact = "x".repeat(4096 - Buffer.byteLength(empty));
  for (const bad of [exact + "x", '"'.repeat(2050), { toJSON() { serialized = true; return fixture.result; } }])
    await assert.rejects(b.finish(ref, "succeeded", bad), /invalid_completion/);
  assert.equal(serialized, false);
  assert.deepEqual((await d.recover(handle, read.permit)).observation, { receipt, status: "queued", result: null });
  const completion = await b.finish(ref, "succeeded", exact);
  assert.deepEqual((await d.recover(handle, read.permit)).observation, completion);
  assert.deepEqual(await b.snapshot(), { submissions: 1, jobs: 1, reads: 4 });
});

jobTest("a departed caller cannot start a call and an interrupted reader publishes no evidence", options, async t => {
  const { a, b, d, contract, write } = await bound(t, "after-lookup");
  const handle = await d.keepRecovery(contract);
  const read = b.grant(contract.authority, "recover", d.agent);
  await a.delegate(contract, fixture.input, write.permit);
  await a.close();
  const stopped = { status: "rejected", error: "caller_left", possiblePartialEffects: false };
  assert.deepEqual(await a.delegate(contract, fixture.input, write.permit), stopped);
  const pending = d.recover(handle, read.permit).catch(error => ({ exception: error.message }));
  const retained = { submissions: 1, jobs: 1, reads: 1 };
  assert.deepEqual(await Promise.race([b.paused, pending]), retained);
  await d.close();
  assert.deepEqual(await pending, { status: "cancelled", error: "caller_left", possiblePartialEffects: false });
  await b.resume();
  assert.deepEqual(await d.recover(handle, read.permit), stopped);
  assert.deepEqual(await b.snapshot(), retained);
});
