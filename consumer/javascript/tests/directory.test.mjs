import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readObjectReference } from "@leselang/bridge";
import { createHostDirectory } from "../agent/directory/directory.mjs";

const { participants } = JSON.parse(readFileSync(new URL("../../../fixtures/discovery/v1.json", import.meta.url)));
const [catalog, service, editor] = participants;
const unexpected = () => assert.fail("discovery cannot execute a task");

test("discovery follows joins and departures without guessing between identical task or object names", () => {
  const { join, agent } = createHostDirectory();
  assert.deepEqual(agent.discover().entries, []);
  assert.throws(() => agent.resolve({ host: "editor" }), /not_found/);
  const selected = join(catalog, unexpected);
  const a = agent.resolve({ host: "catalog", task: "inspect" });
  assert.equal(a.instance, selected.instance);
  assert.deepEqual(readObjectReference(JSON.stringify(a)), a);
  const copy = structuredClone(editor);
  const first = join(copy, unexpected);
  copy.objects[0].tasks[1].inputs[0] = "changed";
  const b = agent.resolve({ task: "save_draft" });
  const old = agent.discover({ object: "title" }).entries;
  assert.deepEqual(old, [{ reference: b, tasks: editor.objects[0].tasks }]);
  assert.throws(() => old[0].tasks[1].inputs.push("forged"), TypeError);
  assert.throws(() => { b.visit = "forged"; }, TypeError);
  const third = join(service, unexpected);
  assert.equal(agent.discover({ task: "inspect" }).entries.length, 3);
  assert.throws(() => agent.resolve({ task: "inspect" }), /ambiguous/);
  const other = join(editor, unexpected);
  assert.throws(() => agent.resolve({ host: "editor", object: "title" }), /ambiguous/);
  assert.deepEqual(agent.resolve({ instance: first.instance, task: "save_draft" }), b);
  assert.throws(() => agent.resolve({ instance: first.instance, host: "catalog" }), /not_found/);
  assert.equal(first.leave(), true);
  assert.equal(first.leave(), false);
  assert.equal(agent.resolve({ host: "editor" }).instance, other.instance);
  assert.deepEqual(agent.resolve({ host: "catalog" }), a);
  assert.equal(old.length, 1);
  assert.equal(old[0].reference.instance, first.instance);
  assert.throws(() => agent.resolve({ ...b }), /invalid_query/);
  assert.throws(() => agent.resolve({ task: "save_draft", alias: "title" }), /invalid_query/);
  selected.leave();
  third.leave();
  other.leave();
  assert.deepEqual(agent.discover().entries, []);
});

test("a failed registration publishes nothing, even when only the second object is invalid", () => {
  const { agent, join } = createHostDirectory();
  const item = editor.objects[0];
  for (const bad of [
    item, { ...item, object: "" }, { ...item, object: "a", tasks: [] },
    { ...item, object: "a", tasks: [...item.tasks, item.tasks[0]] },
    { ...item, object: "a", authority: true },
    { object: "a", tasks: [{ id: "bad", inputs: ["x", "x"], effect: "write" }] },
    { object: "a", tasks: [{ id: "bad", inputs: [], effect: "unknown" }] },
  ]) assert.throws(() => join({ host: "x", objects: [item, bad] }, unexpected), /invalid_manifest/);
  assert.throws(() => join({ ...editor, instance: "reuse" }, unexpected), /invalid_manifest/);
  assert.deepEqual(agent.discover().entries, []);
});

test("bounded discovery can page thousands of overlapping hosts without mixing membership snapshots", () => {
  const { join, agent } = createHostDirectory();
  const hosts = Array.from({ length: 2048 }, (_, i) => join(i % 2 ? editor : service, unexpected));
  const query = { task: "inspect" };
  let page = agent.discover(query, 37);
  query.task = "none";
  const seen = new Set();
  for (;;) {
    assert.ok(page.entries.length <= 37);
    for (const entry of page.entries) seen.add(entry.reference.instance);
    if (!page.next) break;
    const next = page.next;
    page = next();
    assert.throws(next, /cursor_spent/);
  }
  assert.equal(seen.size, hosts.length);
  for (const host of hosts) assert.ok(seen.has(host.instance));
  const cursor = agent.discover({ host: "editor" }).next;
  hosts[1023].leave();
  assert.throws(cursor, /discovery_changed/);
  assert.equal(agent.resolve({ instance: hosts[1].instance }).host, "editor");
  assert.throws(() => agent.resolve({ instance: hosts[1023].instance }), /not_found/);
  for (const limit of [0, 65, 0.1, Infinity]) assert.throws(() => agent.discover({}, limit), /invalid_query/);
  for (const host of hosts) host.leave();
  assert.deepEqual(agent.discover().entries, []);
});

const args = { title: "document-7" };
const success = Object.freeze({ status: "verified", possiblePartialEffects: false, result: "confirmed" });
const rejected = error => ({ status: "rejected", possiblePartialEffects: false, error });
const stopped = error => ({ status: "cancelled", possiblePartialEffects: true, error });

test("only a grant bound to the exact connection, object and task authorizes a call", async () => {
  const { join, agent } = createHostDirectory();
  const calls = [];
  const owner = join({ host: "editor", objects: [
    ...editor.objects, { ...editor.objects[0], object: "other" },
  ] }, async request => { calls.push(request); return success; });
  const a = agent.resolve({ object: "title" }), b = agent.resolve({ object: "other" });
  const other = join(editor, unexpected);
  const c = agent.resolve({ instance: other.instance });
  const save = (ref, permission, values = args) => agent.invoke(ref, "save_draft", values, permission);
  const grant = owner.grant(a, "save_draft");
  assert.throws(() => other.grant(a, "save_draft"), /stale_reference/);
  assert.throws(() => owner.grant(a, "unlisted"), /unknown_task/);
  assert.deepEqual(await save(a), rejected("permission_denied"));
  assert.deepEqual(await save(a, structuredClone(grant.permit)), rejected("permission_denied"));
  assert.deepEqual(await save(b, grant.permit), rejected("permission_denied"));
  assert.deepEqual(await save(c, grant.permit), rejected("permission_denied"));
  assert.deepEqual(await agent.invoke(a, "inspect", {}, grant.permit), rejected("permission_denied"));
  assert.deepEqual(await agent.invoke(a, "other", {}, grant.permit), rejected("unknown_task"));
  for (const field of ["instance", "host", "object", "revision", "visit"]) {
    assert.deepEqual(await save({ ...a, [field]: "changed" }, grant.permit), rejected("stale_reference"));
  }
  assert.deepEqual(await save({ ...a, grant: true }, grant.permit), rejected("invalid_reference"));
  for (const input of [null, [], {}, { ...args, extra: "" }, { title: null }, { title: "中".repeat(1400) },
    { title: "bad\0" }, { title: "\ud800" }, { get title() { assert.fail("getter called"); } }]) {
    assert.deepEqual(await save(a, grant.permit, input), rejected("invalid_arguments"));
  }
  assert.equal(calls.length, 0);
  const mutable = { ...args };
  const call = save(structuredClone(a), grant.permit, mutable);
  mutable.title = "changed";
  assert.deepEqual(await call, success);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].arguments.title, args.title);
  assert.deepEqual(calls[0].reference, a);
  assert.equal(calls[0].task, "save_draft");
  assert.ok(Object.isFrozen(calls[0].arguments));
  assert.equal(grant.revoke(), true);
  assert.equal(grant.revoke(), false);
  const fresh = owner.grant(a, "save_draft");
  assert.deepEqual(await save(a, grant.permit), rejected("permission_denied"));
  assert.deepEqual(await save(a, fresh.permit), success);
  assert.equal(calls.length, 2);
});

test("returning to identical content rotates only that object's address and permissions", async () => {
  const { join, agent } = createHostDirectory();
  const registration = join({ host: "shelf", objects: [...catalog.objects, ...editor.objects] }, () => success);
  const first = agent.resolve({ object: "title" });
  const original = registration.grant(first, "save_draft");
  const neighbor = agent.resolve({ object: "selection" });
  const read = registration.grant(neighbor, "inspect");
  const cursor = agent.discover({}, 1).next;
  const changed = registration.changed("title");
  assert.throws(cursor, /discovery_changed/);
  assert.equal(changed.visit, first.visit);
  assert.notEqual(changed.revision, first.revision);
  const restored = registration.revisit("title");
  assert.equal(restored.revision, first.revision);
  assert.notEqual(restored.visit, first.visit);
  assert.deepEqual(await agent.invoke(first, "save_draft", args, original.permit), rejected("stale_reference"));
  assert.deepEqual(await agent.invoke(restored, "save_draft", args, original.permit), rejected("permission_denied"));
  assert.throws(() => registration.grant(changed, "save_draft"), /stale_reference/);
  assert.deepEqual(await agent.invoke(neighbor, "inspect", {}, read.permit), success);
  assert.equal(original.revoke(), false);
  registration.leave();
  assert.throws(() => registration.revisit("title"), /host_left/);
  assert.throws(() => registration.grant(neighbor, "inspect"), /stale_reference/);
});

for (const cut of ["revoke", "changed", "revisit", "leave", "cancel"]) {
  test(cut + " withdraws delivery immediately, blocks reuse until drain and fences a later success", { timeout: 4000 }, async () => {
    const { join, agent } = createHostDirectory();
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    let attempts = 0, writes = 0;
    const endpoint = join(editor, async (_, signal) => {
      if (++attempts === 1) {
        entered.resolve(signal);
        await release.promise;
      }
      if (!signal.aborted) writes++;
      return success;
    });
    const ref = agent.resolve({ host: "editor" });
    const grant = endpoint.grant(ref, "save_draft");
    const caller = new AbortController();
    const call = agent.invoke(ref, "save_draft", args, grant.permit, caller.signal);
    const signal = await Promise.race([entered.promise, call]);
    assert.equal(signal.aborted, false);
    if (cut === "revoke") grant.revoke();
    else if (cut === "cancel") caller.abort();
    else endpoint[cut]("title");
    const error = { revoke: "permission_revoked", cancel: "caller_cancelled", leave: "host_left" }[cut] ?? "stale_reference";
    assert.deepEqual(await call, stopped(error));
    assert.equal(signal.aborted, true);
    const current = cut === "leave" ? join(editor, () => success) : endpoint;
    const fresh = agent.resolve({ host: "editor" });
    const approval = current.grant(fresh, "save_draft");
    if (cut === "leave") {
      assert.notEqual(ref.instance, fresh.instance);
      assert.deepEqual(await agent.invoke(ref, "save_draft", args, approval.permit), rejected("stale_reference"));
      assert.deepEqual(await agent.invoke(fresh, "save_draft", args, grant.permit), rejected("permission_denied"));
      assert.deepEqual(await agent.invoke(fresh, "save_draft", args, approval.permit), success);
    } else {
      assert.deepEqual(await agent.invoke(fresh, "save_draft", args, approval.permit), rejected("busy"));
    }
    release.resolve();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(writes, 0);
    assert.equal(attempts, 1);
    assert.deepEqual(await agent.invoke(fresh, "save_draft", args, approval.permit), success);
    assert.equal(writes, cut === "leave" ? 0 : 1);
    assert.deepEqual(await call, stopped(error));
  });
}

test("a single addressed call reports an uncertain lost reply without retry or inherited permission", async () => {
  const { agent, join } = createHostDirectory();
  let saves = 0;
  const host = join(editor, () => { saves++; throw new Error("private-data"); });
  const ref = agent.resolve({ task: "save_draft" });
  const { permit } = host.grant(ref, "save_draft");
  assert.deepEqual(await agent.invoke(ref, "save_draft", args, permit, AbortSignal.abort()), rejected("caller_cancelled"));
  assert.equal(saves, 0);
  assert.deepEqual(await agent.invoke(ref, "save_draft", args, permit),
    { status: "failed", possiblePartialEffects: true, error: "unconfirmed" });
  assert.equal(saves, 1);
  host.leave();
  const replacement = join(editor, unexpected);
  const next = agent.resolve({ host: "editor" });
  assert.deepEqual(await agent.invoke(next, "save_draft", args, permit), rejected("permission_denied"));
  assert.equal(host.leave(), false);
  assert.equal(agent.resolve({ host: "editor" }).instance, replacement.instance);
});

test("the recipient of a grant is one live caller, including when a caller restarts with the same name", async () => {
  const { agent, join } = createHostDirectory();
  const source = join(catalog, unexpected);
  const peer = join(catalog, unexpected);
  let calls = 0;
  const destination = join(editor, () => { calls++; return success; });
  const target = source.agent.resolve({ host: "editor" });
  const permission = destination.grant(target, "save_draft", source.agent);
  const invoke = caller => caller.invoke(target, "save_draft", args, permission.permit);
  assert.deepEqual(await invoke(agent), rejected("permission_denied"));
  assert.deepEqual(await invoke(peer.agent), rejected("permission_denied"));
  assert.throws(() => destination.grant(target, "save_draft", createHostDirectory().agent), /caller_left/);
  assert.deepEqual(await invoke(source.agent), success);
  source.leave();
  const replacement = join(catalog, unexpected);
  assert.throws(() => source.agent.discover(), /caller_left/);
  assert.throws(() => source.agent.resolve({ host: "editor" }), /caller_left/);
  assert.throws(() => destination.grant(target, "save_draft", source.agent), /caller_left/);
  assert.deepEqual(await invoke(source.agent), rejected("caller_left"));
  assert.deepEqual(await invoke(replacement.agent), rejected("permission_denied"));
  const approved = destination.grant(target, "save_draft", replacement.agent);
  assert.deepEqual(await replacement.agent.invoke(target, "save_draft", args, approved.permit), success);
  assert.equal(calls, 2);
});

test("departure invalidates every object and outbound call before any cancellation listener runs", async () => {
  const { join, agent } = createHostDirectory();
  const source = join({ host: "source", objects: [...editor.objects, ...catalog.objects] }, unexpected);
  const calls = [], observations = [];
  function pending(_, signal) {
    const reply = Promise.withResolvers();
    signal.addEventListener("abort", () => {
      observations.push(agent.discover({ host: "source" }).entries.length);
      reply.resolve(success);
    }, { once: true });
    return reply.promise;
  }
  for (const destination of [join(service, pending), join(service, pending)]) {
    const ref = agent.resolve({ instance: destination.instance });
    const grant = destination.grant(ref, "inspect", source.agent);
    calls.push(source.agent.invoke(ref, "inspect", {}, grant.permit));
  }
  source.leave();
  assert.deepEqual(await Promise.all(calls), [stopped("caller_left"), stopped("caller_left")]);
  assert.deepEqual(observations, [0, 0]);
  assert.equal(agent.discover().entries.length, 2);
});

test("a prepared operation can depend on a grant from a different host without depending on the whole directory", async () => {
  const { agent, join } = createHostDirectory();
  const source = join(service, unexpected);
  const gate = Promise.withResolvers();
  const destination = join(editor, async (_, signal) => {
    await gate.promise;
    assert.equal(signal.aborted, true);
    return success;
  });
  const target = agent.resolve({ host: "editor" });
  const save = destination.grant(target, "save_draft");
  const dependency = source.grant(agent.resolve({ host: "service" }), "inspect");
  assert.equal(dependency.signal.aborted, false);
  const combined = AbortSignal.any([save.signal, dependency.signal]);
  const pending = agent.invoke(target, "save_draft", args, save.permit, combined);
  join(catalog, unexpected).leave();
  assert.equal(combined.aborted, false);
  source.revisit("status");
  assert.equal(combined.aborted, true);
  assert.equal(save.signal.aborted, false);
  gate.resolve();
  assert.deepEqual(await pending, stopped("caller_cancelled"));
  save.revoke();
  assert.equal(save.signal.aborted, true);
  const caller = join(catalog, unexpected);
  const outgoing = destination.grant(target, "save_draft", caller.agent);
  caller.leave();
  assert.equal(outgoing.signal.aborted, true);
});

test("invalid cancellation input cannot occupy an object slot", async () => {
  const { agent, join } = createHostDirectory();
  const app = join(catalog, () => success);
  const ref = agent.resolve({ host: "catalog" });
  const { permit } = app.grant(ref, "inspect");
  assert.deepEqual(await agent.invoke(ref, "inspect", {}, permit, {}), rejected("invalid_signal"));
  assert.deepEqual(await agent.invoke(ref, "inspect", {}, permit), success);
});

test("resolve every dependency before prompting for access, even with a missing later host", async () => {
  const { prepareSave } = await import("../agent/directory/transfer.mjs");
  const { agent, join } = createHostDirectory();
  join(catalog, unexpected);
  join(editor, unexpected);
  assert.throws(() => prepareSave(agent, new Map()), /not_found/);
  join(service, unexpected);
  assert.throws(() => prepareSave(agent, new Map()), /permission_denied/);
});

test("bounded changes carry only identities and support incremental discovery without polling every host", () => {
  const { agent, join } = createHostDirectory();
  const empty = agent.discover().checkpoint;
  assert.ok(empty);
  const first = join(catalog, unexpected);
  const second = join(editor, unexpected);
  const start = agent.discover({}, 1);
  assert.equal(start.checkpoint, undefined, "partial listings cannot serve as a baseline");
  const complete = start.next().checkpoint;
  assert.ok(complete);
  const one = agent.changes(JSON.parse(JSON.stringify(empty)), 1);
  assert.equal(one.more, true);
  assert.deepEqual(one.events, [{ kind: "joined", host: "catalog", instance: first.instance }]);
  const two = agent.changes(one.checkpoint, 1);
  assert.equal(two.more, false);
  assert.deepEqual(two.events, [{ kind: "joined", host: "editor", instance: second.instance }]);
  assert.deepEqual(two.checkpoint, complete);
  const target = agent.resolve({ instance: second.instance });
  const approval = second.grant(target, "inspect");
  approval.revoke();
  assert.deepEqual(agent.changes(complete).events, [], "grants never appear in discovery");
  second.changed("title");
  const replacement = second.revisit("title");
  first.leave();
  const current = agent.changes(complete);
  assert.deepEqual(current.events, [
    { kind: "changed", host: "editor", instance: second.instance },
    { kind: "changed", host: "editor", instance: second.instance },
    { kind: "left", host: "catalog", instance: first.instance },
  ]);
  assert.deepEqual(agent.resolve({ instance: current.events[0].instance }), replacement);
  assert.deepEqual(agent.discover().checkpoint, current.checkpoint);
  assert.throws(() => first.agent.changes(complete), /caller_left/);
  assert.ok(Object.isFrozen(current.checkpoint));
  assert.ok(Object.isFrozen(current.events[0]));
  assert.throws(() => agent.changes(complete, 65), /invalid_query/);
});

test("a lagging subscriber or a new directory requires fresh discovery instead of a partial history", () => {
  const { agent, join } = createHostDirectory();
  const base = agent.discover().checkpoint;
  const stable = join(service, unexpected);
  const keep = agent.resolve({ instance: stable.instance });
  const recent = agent.discover().checkpoint;
  for (let i = 0; i < 128; i++) join(editor, unexpected).leave();
  for (const expired of [base, { ...recent, sequence: "9007199254740993" },
    { ...recent, sequence: 1 }, { ...recent, extra: true }, createHostDirectory().agent.discover().checkpoint]) {
    assert.throws(() => agent.changes(expired), /resync_required/);
  }
  let cursor = recent, events = 0;
  do {
    const page = agent.changes(cursor, 64);
    events += page.events.length;
    cursor = page.checkpoint;
    if (!page.more) break;
  } while (events <= 256);
  assert.equal(events, 256);
  assert.deepEqual(cursor, agent.discover().checkpoint);
  assert.deepEqual(agent.resolve({ host: "service" }), keep);
});

test("a large directory routes arbitrary names by intersection and retires only the chosen instance", async () => {
  const { agent, join } = createHostDirectory();
  const calls = [];
  const members = Array.from({ length: 128 }, (_, i) => join({
    host: "app-" + (i % 8),
    objects: Array.from({ length: 16 }, (_, j) => ({
      object: "panel-" + j,
      tasks: [{ id: "read-" + (i % 17), inputs: ["field"], effect: "read" }],
    })),
  }, async request => {
    calls.push([i, request.reference.object, request.arguments.field]);
    return success;
  }));
  const query = { host: "app-6", object: "panel-12", task: "read-7" };
  const ref = agent.resolve(query);
  assert.equal(ref.instance, members[126].instance);
  const read = members[126].grant(ref, query.task);
  const checkpoint = agent.discover(query).checkpoint;
  for (let i = 0; i < 125; i++) members[i].leave();
  assert.deepEqual(agent.resolve(query), ref);
  assert.equal((await agent.invoke(ref, query.task, { field: "version" }, read.permit)).status, "verified");
  members[126].leave();
  assert.equal(agent.discover({ instance: ref.instance }).entries.length, 0);
  assert.equal(agent.changes(checkpoint, 64).events.length, 64);
  assert.equal(agent.discover().entries.length, 32);
  assert.deepEqual(await agent.invoke(ref, query.task, { field: "version" }, read.permit), rejected("stale_reference"));
  assert.deepEqual(calls, [[126, "panel-12", "version"]]);
});

test("a paired outbound client has a live identity without publishing a host or inheriting a grant", async () => {
  const directory = createHostDirectory();
  const endpoint = directory.join(catalog, (_request, _signal, _log, _invoke, caller) =>
    ({ status: "verified", caller }));
  const ref = directory.agent.resolve({ host: "catalog" });
  const before = directory.agent.discover();
  const first = directory.connect(), other = directory.connect();
  assert.equal(endpoint.isPaired(first.instance), true);
  assert.equal(endpoint.isPaired(other.instance), true);
  assert.equal(endpoint.isPaired(createHostDirectory().connect().instance), false);
  assert.equal(first.agent.isPaired, undefined);
  assert.equal(first.grant, undefined);
  assert.deepEqual(first.agent.discover(), before);
  const allowed = endpoint.grant(ref, "inspect", first.agent);
  const read = actor => actor.agent.invoke(ref, "inspect", {}, allowed.permit);
  assert.deepEqual(await read(first), { status: "verified", caller: first.instance });
  assert.equal((await read(other)).error, "permission_denied");
  assert.equal(first.leave(), true);
  assert.equal(allowed.signal.reason, "caller_left");
  assert.equal(first.leave(), false);
  assert.equal(endpoint.isPaired(first.instance), false);
  assert.throws(() => endpoint.grant(ref, "inspect", first.agent), /caller_left/);
  assert.equal((await read(first)).error, "caller_left");
  assert.equal((await read(directory.connect())).error, "permission_denied");
  assert.deepEqual(directory.agent.discover(), before);
});
