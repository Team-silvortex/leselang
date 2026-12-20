import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createHostDirectory } from "../agent/directory/directory.mjs";
import { prepareSave } from "../agent/directory/transfer.mjs";

const fixture = name => JSON.parse(readFileSync(new URL("../../../fixtures/discovery/" + name, import.meta.url)));
const { participants, values } = fixture("v1.json");
const cases = fixture("call-log-v1.json");
const [catalog, service, editor] = participants;
const success = { status: "verified", possiblePartialEffects: false, result: { type: "string", value: "private-return" } };
const input = { title: "private-title" };
const events = rows => rows.filter(row => row.call_id && row.event !== "runtime").map(row => row.event);

function setup(minLevel = "debug") {
  const rows = [];
  const directory = createHostDirectory({ log: { minLevel, sink: row => rows.push(row) } });
  return { ...directory, directory, rows };
}

test("the directory correlates a caller, its grant and an addressed task without exposing payload or authority", async () => {
  const { join, agent, rows } = setup();
  const caller = join(catalog, () => assert.fail("unexpected invocation"));
  let writes = 0;
  const owner = join(editor, () => { writes++; return success; });
  const ref = agent.resolve({ host: "editor" });
  const grant = owner.grant(ref, "save_draft", caller.agent);
  const save = permit => caller.agent.invoke(ref, "save_draft", input, permit);
  assert.deepEqual(await save(grant.permit), success);
  assert.deepEqual(events(rows), cases.verified);
  const approval = rows.find(row => row.event === "grant_issued");
  const authorized = rows.find(row => row.event === "call_authorized");
  assert.ok(approval.grant_id);
  assert.equal(authorized.grant_id, approval.grant_id);
  for (const row of rows) {
    assert.equal(row.kind, "lese_call");
    assert.equal(row.schema_version, cases.schema_version);
    assert.ok(Object.isFrozen(row));
    if (!row.call_id) continue;
    assert.equal(row.caller_instance, caller.instance);
    assert.equal(row.callee_instance, owner.instance);
    assert.equal(row.host, "editor");
    assert.equal(row.task, "save_draft");
    assert.equal(row.trace_id, authorized.trace_id);
    assert.equal(row.call_id, authorized.call_id);
    assert.ok(row.call_id && row.trace_id);
  }
  assert.doesNotMatch(JSON.stringify(rows), /private-|arguments|permit|signal|result|title|visit/);
  grant.revoke();
  for (const proof of [approval.grant_id, authorized, JSON.parse(JSON.stringify(approval)), grant.permit]) {
    assert.equal((await save(proof)).error, "permission_denied");
  }
  assert.equal(rows.find(row => row.event === "grant_retired").grant_id, approval.grant_id);
  assert.equal(writes, 1);
  const denied = rows.filter(row => row.event === "call_rejected");
  assert.equal(new Set(denied.map(row => row.call_id)).size, 4);
  for (const row of denied) {
    assert.equal(row.reason, "permission_denied");
    assert.equal(row.grant_id, undefined);
    assert.equal(row.possible_partial_effects, false);
    assert.deepEqual(events(rows.filter(one => one.call_id === row.call_id)), cases.rejected);
  }
});

test("revocation stops delivery immediately, the late reply drains without certifying the write", async () => {
  const { agent, join, rows } = setup();
  const gate = Promise.withResolvers();
  let writes = 0;
  const owner = join(editor, () => { writes++; return gate.promise; });
  const ref = agent.resolve({ host: "editor" });
  const grant = owner.grant(ref, "save_draft");
  const pending = agent.invoke(ref, "save_draft", input, grant.permit);
  grant.revoke();
  assert.deepEqual(await pending, { status: "cancelled", possiblePartialEffects: true, error: "permission_revoked" });
  assert.deepEqual(events(rows), cases.revoked.slice(0, -1));
  const stopped = rows.find(row => row.event === "delivery_cancelled");
  assert.equal(stopped.possible_partial_effects, true);
  assert.equal(stopped.reason, "permission_revoked");
  gate.resolve(success);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(events(rows), cases.revoked);
  assert.equal(rows.at(-1).call_id, stopped.call_id);
  assert.equal(writes, 1);
});

test("lost responses and host exceptions never turn into success or leak private error text", async () => {
  const { agent, join, rows } = setup();
  let writes = 0;
  const owner = join(editor, () => {
    if (++writes === 1) throw new Error("sensitive host error");
    return { status: "failed", possiblePartialEffects: true, error: "sensitive reply" };
  });
  const ref = agent.resolve({ host: "editor" });
  const grant = owner.grant(ref, "save_draft");
  for (let i = 0; i < 2; i++) {
    const outcome = await agent.invoke(ref, "save_draft", input, grant.permit);
    assert.equal(outcome.status, "failed");
    const end = rows.at(-1);
    assert.deepEqual(events(rows.filter(row => row.call_id === end.call_id)), cases.unconfirmed);
    assert.equal(end.possible_partial_effects, true);
  }
  assert.equal(writes, 2);
  assert.doesNotMatch(JSON.stringify(rows), /sensitive|private/);
});

test("severity is local to a subscription and invalid log configuration fails at setup", async () => {
  const { agent, join, rows } = setup("warn");
  const owner = join(catalog, () => success);
  const ref = agent.resolve({ host: "catalog" });
  const grant = owner.grant(ref, "inspect");
  assert.deepEqual(await agent.invoke(ref, "inspect", {}, grant.permit), success);
  grant.revoke();
  const refusal = await agent.invoke(ref, "inspect", {}, grant.permit);
  assert.equal(refusal.error, "permission_denied");
  assert.deepEqual(rows.map(row => row.event), ["call_rejected"]);
  assert.equal(rows[0].level, "warn");
  assert.throws(() => setup("trace"), /invalid_call_log/);
  assert.throws(() => createHostDirectory({ log: {} }), /invalid_call_log/);
});

test("disabled and throwing observers preserve the same single invocation and output", async () => {
  let failures = 0;
  for (const log of [undefined, false, { sink() { failures++; throw new Error("observer"); } },
    { async sink() { failures++; throw new Error("subscriber"); } }]) {
    const { join, agent } = createHostDirectory({ log });
    let writes = 0;
    const owner = join(editor, (request, signal, session) => {
      assert.equal(signal.aborted, false);
      if (!log) assert.equal(session, undefined);
      writes++;
      return success;
    });
    const ref = agent.resolve({ host: "editor" });
    const grant = owner.grant(ref, "save_draft");
    assert.deepEqual(await agent.invoke(ref, "save_draft", input, grant.permit), success);
    assert.equal(writes, 1);
  }
  assert.ok(failures > 0);
});

function prepareDemo(agent, join, suffix) {
  const approvals = new Map(), selections = new Map();
  for (const [index, manifest] of participants.entries()) {
    const { host, task } = cases.workflow[index];
    const member = join(manifest, () => ({ ...success, result: {
      type: "string", value: host === "service" ? values.status : "private-" + suffix,
    } }));
    const ref = agent.resolve({ instance: member.instance });
    approvals.set(member.instance, member.grant(ref, task, agent));
    selections.set(host, member.instance);
  }
  return { plan: prepareSave(agent, approvals, selections), approvals, selections };
}

test("interleaved routes have distinct roots and sibling calls, including a route retired before running", async () => {
  const { agent, join, rows } = setup();
  const a = prepareDemo(agent, join, "first");
  const b = prepareDemo(agent, join, "second");
  const c = prepareDemo(agent, join, "third");
  c.approvals.get(c.selections.get("service")).revoke();
  const outcomes = await Promise.all([a.plan.run(), b.plan.run(), c.plan.run()]);
  assert.deepEqual(outcomes.map(outcome => outcome.status), ["verified", "verified", "cancelled"]);
  const roots = rows.filter(row => row.event === "workflow_started");
  assert.equal(new Set(roots.map(row => row.trace_id)).size, 3);
  for (const [index, root] of roots.entries()) {
    const run = rows.filter(row => row.trace_id === root.trace_id);
    const calls = run.filter(row => row.event === "call_dispatched");
    assert.equal(new Set(calls.map(row => row.call_id)).size, index === 2 ? 0 : 3);
    assert.deepEqual(calls.map(row => row.callee_instance),
      index === 2 ? [] : [a, b][index].plan.references.map(ref => ref.instance));
    for (const call of calls) {
      assert.equal(call.parent_call_id, root.call_id);
      assert.equal(call.caller_instance, root.caller_instance);
      assert.notEqual(call.call_id, root.call_id);
    }
    assert.equal(run.at(-1).event, "workflow_finished");
    assert.equal(run.at(-1).status, outcomes[index].status);
    assert.equal(run.at(-1).possible_partial_effects, false);
  }
  assert.deepEqual(rows.map(row => row.sequence), rows.map((_, i) => i + 1));
  assert.doesNotMatch(JSON.stringify(rows), /private-/);
});

test("A to B to C links the actual callers without forwarding authority or cancelling C on A's exit", async () => {
  const { join, agent, rows } = setup();
  const started = Promise.withResolvers(), finish = Promise.withResolvers();
  const a = join(catalog, () => assert.fail("no call to A"));
  const c = join(editor, () => { started.resolve(); return finish.promise; });
  const toC = agent.resolve({ instance: c.instance });
  const wrong = c.grant(toC, "save_draft", a.agent);
  let child, permitted;
  const b = join(service, async (_request, _signal, _log, invoke) => {
    const denied = await invoke(toC, "save_draft", input, wrong.permit);
    assert.equal(denied.error, "permission_denied");
    child = invoke(toC, "save_draft", input, permitted.permit);
    return child;
  });
  permitted = c.grant(toC, "save_draft", b.agent);
  const toB = agent.resolve({ instance: b.instance });
  const grant = b.grant(toB, "inspect", a.agent);
  const parent = a.agent.invoke(toB, "inspect", {}, grant.permit);
  assert.equal(await Promise.race([started.promise, parent]), undefined);
  a.leave();
  assert.equal((await parent).status, "cancelled");
  assert.equal(permitted.signal.aborted, false);
  finish.resolve(success);
  assert.deepEqual(await child, success);
  await new Promise(resolve => setImmediate(resolve));
  const [outer, denied, inner] = rows.filter(row => row.event === "call_requested");
  assert.equal(outer.caller_instance, a.instance);
  assert.equal(outer.callee_instance, b.instance);
  for (const call of [denied, inner]) {
    assert.equal(call.parent_call_id, outer.call_id);
    assert.equal(call.trace_id, outer.trace_id);
    assert.equal(call.caller_instance, b.instance);
    assert.equal(call.callee_instance, c.instance);
  }
  const eventsOf = call => events(rows.filter(row => row.call_id === call.call_id));
  assert.deepEqual(eventsOf(outer), cases.revoked);
  assert.deepEqual(eventsOf(denied), cases.rejected);
  assert.deepEqual(eventsOf(inner), cases.verified);
});

test("a bounded relay marks a truncated VM stream and the receiver projects only its own session metadata", async () => {
  const { createSessionLog } = await import("@leselang/bridge");
  const { collectLog, deliverLog, logRequest } = await import("../agent/remote-log.mjs");
  const rows = [];
  const local = createSessionLog({ sessionId: "own", minLevel: "debug", sink: row => rows.push(row) });
  const line = n => JSON.stringify({ schema_version: 1, kind: "lese_log", session_id: "own",
    event: "effect_requested", level: "debug", effect_index: n, arguments: "private-arguments", grant_id: "private-grant" });
  const capture = collectLog(logRequest(local));
  assert.equal(collectLog({ sessionId: "wrong label" }), undefined);
  for (let i = 1; i <= 80; i++) capture.log.acceptRuntimeLine(line(i));
  assert.equal(capture.lines.length, 64);
  deliverLog(local, capture.lines);
  assert.equal(rows.length, 64);
  assert.equal(rows[62].effect_index, 63);
  assert.equal(rows.at(-1).event, "log_truncated");
  deliverLog(local, [line(1).replace("own", "other"), "not JSON", line(100)]);
  assert.equal(rows.length, 65);
  assert.equal(rows.at(-1).effect_index, 100);
  assert.doesNotMatch(JSON.stringify(rows), /private-/);
  deliverLog(local, new Array(65).fill(line(101)));
  assert.equal(rows.length, 65);
});

test("distinct objects, conflicting changes and return visits have opaque context labels", async () => {
  const { join, agent, rows } = setup();
  const owner = join({ host: "app", objects: ["privateA", "privateB"].map(object => ({
    ...editor.objects[0], object,
  })) }, () => success);
  const a = agent.resolve({ object: "privateA" });
  const b = agent.resolve({ object: "privateB" });
  const grant = ref => owner.grant(ref, "save_draft");
  const original = grant(a);
  const another = grant(JSON.parse(JSON.stringify(a)));
  const sibling = grant(b);
  assert.equal((await agent.invoke(a, "save_draft", input, another.permit)).status, "verified");
  const changed = owner.changed("privateA");
  const revised = grant(changed);
  const fresh = grant(owner.revisit("privateA"));
  assert.equal(original.signal.aborted && revised.signal.aborted, true);
  assert.equal(fresh.signal.aborted || sibling.signal.aborted, false);
  assert.equal((await agent.invoke(b, "save_draft", input, sibling.permit)).status, "verified");
  const issued = rows.filter(row => row.event === "grant_issued");
  const ids = issued.map(row => row.context_id);
  assert.ok(ids.every(id => typeof id === "string" && id.length > 0));
  assert.equal(ids[0], ids[1]);
  assert.equal(new Set(ids).size, 4);
  assert.equal(new Set(issued.map(row => row.grant_id)).size, 5);
  for (const row of rows.filter(row => row.grant_id)) {
    assert.equal(row.context_id, issued.find(item => item.grant_id === row.grant_id).context_id);
  }
  const text = JSON.stringify(rows);
  assert.doesNotMatch(text, /privateA|privateB|private-/);
  assert.ok(!text.includes(a.visit) && !text.includes(b.visit));
});

test("a recorded grant cannot be supplied as a live dependency in a newly prepared plan", async () => {
  const { join, agent, rows } = setup();
  const { approvals, selections } = prepareDemo(agent, join, "attempt");
  await Promise.resolve();
  const stale = rows.find(row => row.event === "grant_issued" && row.host === "editor");
  approvals.set(selections.get("editor"), structuredClone(stale));
  assert.throws(() => prepareSave(agent, approvals, selections), /permission_denied/);
  assert.equal(rows.some(row => row.event === "call_dispatched"), false);
});

test("preparation checks each live permission against its recipient, target and task before the first read", async () => {
  const { join, agent, rows } = setup();
  const { approvals, selections } = prepareDemo(agent, join, "original");
  const target = selections.get("editor");
  const read = approvals.get(selections.get("service"));
  approvals.set(target, read);
  assert.throws(() => prepareSave(agent, approvals, selections), /permission_denied/);
  const other = join(editor, () => success);
  const ref = agent.resolve({ instance: other.instance });
  selections.set("editor", other.instance);
  for (const approval of [
    other.grant(ref, "inspect"), other.grant(ref, "save_draft", other.agent),
    { permit: structuredClone(read.permit), signal: read.signal },
  ]) {
    approvals.set(other.instance, approval);
    assert.throws(() => prepareSave(agent, approvals, selections), /permission_denied/);
  }
  await Promise.resolve();
  assert.ok(!rows.some(row => row.event === "call_requested"));
});

test("a copied wrapper cannot detach a prepared read from the grant's real revocation signal", async () => {
  const { join, agent, rows } = setup();
  const { approvals, selections } = prepareDemo(agent, join, "original");
  const source = selections.get("catalog");
  const approval = approvals.get(source);
  approvals.set(source, { permit: approval.permit, signal: new AbortController().signal });
  const plan = prepareSave(agent, approvals, selections);
  approval.revoke();
  const result = await plan.run();
  assert.equal(result.status, "cancelled");
  assert.deepEqual(result.steps, []);
  assert.ok(!rows.some(row => row.event === "call_requested"));
});

test("denied preparation identifies the affected participant without creating a call or disclosing attempted fields", async () => {
  const { join, agent, rows } = setup("warn");
  const { approvals, selections } = prepareDemo(agent, join, "lost");
  const destination = selections.get("editor");
  approvals.delete(destination);
  assert.throws(() => prepareSave(agent, approvals, selections), /permission_denied/);
  const ref = agent.resolve({ instance: destination });
  assert.throws(() => agent.approvalSignal(ref, "private-choice", {}), /permission_denied/);
  await Promise.resolve();
  assert.deepEqual(rows.map(row => row.event), ["approval_denied", "approval_denied"]);
  assert.equal(rows[0].task, "save_draft");
  assert.equal(rows[0].callee_instance, destination);
  assert.equal(rows[0].call_id, undefined);
  assert.equal(rows[0].grant_id, undefined);
  assert.equal(rows[1].task, undefined);
  assert.doesNotMatch(JSON.stringify(rows), /private/);
});

test("an observer burst is bounded, reports its loss and resumes without losing the live permission", async () => {
  const { agent, join, rows } = setup();
  let writes = 0;
  const app = join(editor, () => { writes++; return success; });
  const ref = agent.resolve({ instance: app.instance });
  // No VM or new process is needed for this burst of refused calls.
  const burst = Array.from({ length: 2048 }, () => agent.invoke(ref, "save_draft", input, {}));
  assert.equal(rows.length, 0, "subscribers never run inside dispatch");
  assert.ok((await Promise.all(burst)).every(row => row.error === "permission_denied"));
  assert.equal(rows.length, 256);
  assert.equal(rows.at(-1).event, "trace_truncated");
  assert.equal(rows.at(-1).dropped, 4096 - 255);
  assert.equal(writes, 0);
  const approval = app.grant(ref, "save_draft");
  assert.deepEqual(await agent.invoke(ref, "save_draft", input, approval.permit), success);
  assert.equal(writes, 1);
  assert.equal(rows.at(-1).event, "call_verified");
  assert.equal(rows[256].sequence, 257);
});
