import assert from "node:assert/strict";
import test from "node:test";
import { channel } from "node:diagnostics_channel";
import * as sdk from "../dist/node/index.js";
import { createCommitOnlyRegistry, createOperationRegistry } from "../dist/operations/index.js";

const write = { name: "labels.set", parameters: { label: "string" }, result: "string", capability: "labels.write" };
const read = { name: "labels.get", parameters: {}, result: "string", capability: "labels.read" };
const descriptor = {
  schema_version: 1, profile: "lese.interface",
  operations: [{ ...write, effect: "write" }, { ...read, effect: "read" }],
  tasks: [{ id: "rename", summary: "Set the label", steps: [write.name] }],
};
const unused = () => assert.fail("no application callback expected");
function registry(...operations) {
  return createOperationRegistry(operations.map(op => ({ ...op, handle: unused })));
}
const offline = { executable: process.execPath, descriptor, grants: unused, verify: unused };

test("direct discovery is local and exposes only declared tasks with no source or authority", t => {
  assert.equal(typeof sdk.createNodeTaskHost, "function");
  const host = sdk.createNodeTaskHost({ ...offline, registry: registry(read, write) });
  t.after(() => host.close());
  const catalog = host.discover();
  assert.deepEqual(catalog.tasks.map(task => task.id), ["rename"]);
  assert.equal(catalog.tasks[0].parameters.label, "string");
  assert.deepEqual(catalog.tasks[0].capabilities, ["labels.write"]);
  assert.ok(Object.isFrozen(catalog.tasks[0]));
  assert.doesNotMatch(JSON.stringify(catalog), /fn main|grants|handle|labels\.get/);
});

test("direct task binding requires a verifier and every declared signature exactly once", () => {
  const bind = registry => sdk.createNodeTaskHost({ ...offline, registry });
  assert.throws(() => sdk.createNodeTaskHost({ ...offline, registry: registry(write, read), verify: undefined }),
    /invalid_host_options/);
  for (const operations of [
    [write], [write, read, { ...read, name: "labels.extra" }],
    [{ ...write, name: "labels.other" }, read], [{ ...write, parameters: { renamed: "string" } }, read],
    [{ ...write, parameters: { label: "integer" } }, read], [{ ...write, result: "integer" }, read],
    [{ ...write, capability: "labels.read" }, read],
  ]) assert.throws(() => bind(registry(...operations)), /operation_registry_mismatch/);
});

test("bad selections are rejected before any grant check or dispatch", async t => {
  let attempts = 0;
  const host = sdk.createNodeTaskHost({ ...offline, registry: registry(write, read),
    grants() { attempts++; return []; } });
  t.after(() => host.close());
  for (const [task, args] of [
    ["labels.get", {}], ["unknown", { label: "x" }], ["rename", {}], ["rename", { label: 0 }],
    ["rename", { label: "x", source: "fn main() = true" }], ["rename", { label: "x".repeat(4097) }],
  ]) await assert.rejects(host.invoke(task, args));
  assert.equal(attempts, 0);
  host.close();
  await assert.rejects(host.invoke("rename", { label: "x" }), /closed/);
});

test("missing task grants fail before observation or execution, with no possible write", async t => {
  let observations = 0;
  const host = sdk.createNodeTaskHost({ ...offline, registry: registry(write, read),
    grants: () => ["labels.read"], observe() { observations++; return null; } });
  t.after(() => host.close());
  const result = await host.invoke("rename", { label: "unused" });
  assert.deepEqual(result, { status: "failed", possiblePartialEffects: false, error: "task_execution_failed" });
  assert.equal(observations, 0);
});

// Scripted worker for transport boundaries. The stock Consumer runs the real VM.
const peer = `
import { createInterface } from "node:readline";
const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
const start = JSON.parse((await lines.next()).value);
const send = (kind, fields) => process.stdout.write(JSON.stringify({ kind, agent_worker_version: 4, ...fields }) + "\\n");
const mode = process.argv[1];
let result = { type: "string", value: start.arguments.label };
if (mode !== "skip") {
  send("request", { challenge: "a".repeat(64), request: { ...start.scope, transport_version: 1,
    request_id: 1, budget_ms: 5000, operation: mode === "other" ? "labels.get" : "labels.set",
    arguments: mode === "other" || mode === "missing" ? {} : mode === "change" ? { label: "other" }
      : mode === "extra" ? { ...start.arguments, extra: "x" }
      : mode === "renamed" ? { renamed: start.arguments.label } : start.arguments } });
  const { reply } = JSON.parse((await lines.next()).value);
  if (reply.status !== "ok") process.exit(1);
  result.value = reply.value;
}
const chained = mode === "forward" || mode === "replace";
if (chained) {
  send("request", { challenge: "b".repeat(64), request: { ...start.scope, transport_version: 1,
    request_id: 2, budget_ms: 5000, operation: "labels.get",
    arguments: { expected: mode === "forward" ? result.value : "other" } } });
  const { reply } = JSON.parse((await lines.next()).value);
  if (reply.status !== "ok") process.exit(1);
  result.value = reply.value;
}
if (mode === "type") result = { type: "boolean", value: true };
if (mode === "value") result.value = "different";
send("report", { report_json: JSON.stringify({ schema_version: 1, kind: "operation_task_run",
  profile: start.profile, result, effects: mode === "skip" ? 0 : chained ? 2 : 1, fuel_remaining: 9994 }) });
process.stdin.destroy();
`;

function labelHost(t, mode = "ok", verify = () => true) {
  const calls = [], checks = [];
  const host = sdk.createNodeTaskHost({ descriptor, executable: process.execPath,
    args: ["--input-type=module", "-e", peer, "--", mode],
    registry: createOperationRegistry([
      { ...write, handle({ label }, context) { return context.commit(() => { calls.push(label); return label; }); } },
      { ...read, handle() { calls.push("unexpected"); return ""; } },
    ]),
    grants: () => ["labels.write", "labels.read"],
    verify(evidence) { checks.push(evidence); return verify(evidence); },
  });
  t.after(() => host.close());
  return { host, calls, checks };
}

test("task verification only joins signals on first use, even after returning", async t => {
  const { host, calls, checks } = labelHost(t);
  const any = t.mock.method(AbortSignal, "any");
  const result = await host.invoke("rename", { label: "written" });
  assert.equal(result.status, "verified");
  assert.deepEqual(calls, ["written"]);
  assert.equal(checks.length, 1);
  // The observable timed Effect still needs its own signal.
  assert.equal(any.mock.callCount(), 1);
  assert.equal(any.mock.calls[0].result.aborted, true);
  assert.ok(Object.keys(checks[0]).includes("signal"));
  const late = checks[0].signal;
  assert.ok(late instanceof AbortSignal);
  assert.equal(late.aborted, false);
  assert.equal(checks[0].signal, late);
  assert.equal(any.mock.callCount(), 2);
  let notices = 0;
  late.addEventListener("abort", () => notices++);
  host.close();
  assert.equal(late.aborted, true);
  assert.equal(late.reason.name, "AbortError");
  assert.equal(notices, 1);
});

test("task verification keeps cancellation ahead of close on a delayed first read", async t => {
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  const { host, calls } = labelHost(t, "ok", evidence => {
    entered.resolve(evidence);
    return resume.promise;
  });
  const task = host.invoke("rename", { label: "saved" });
  const evidence = await entered.promise;
  const abort = t.mock.method(AbortController.prototype, "abort");
  try {
    assert.equal(host.cancel(), true);
    assert.equal(host.cancel(), false);
    host.close();
    const [caller, lifetime] = abort.mock.calls.map(call => call.this.signal.reason);
    assert.ok(caller instanceof DOMException && lifetime instanceof DOMException);
    assert.notEqual(caller, lifetime);
    assert.equal(evidence.signal.reason, caller);
    assert.throws(() => evidence.signal.throwIfAborted(), error => error === caller);
  } finally {
    abort.mock.restore();
    resume.resolve(true);
  }
  assert.deepEqual(await task, { status: "cancelled", possiblePartialEffects: true, error: "agent_task_cancelled" });
  assert.deepEqual(calls, ["saved"]);
});

test("task verification cancellation stays synchronous and cannot affect a later task", async t => {
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  const { host, calls, checks } = labelHost(t, "ok", evidence => {
    if (checks.length === 2) return true;
    entered.resolve(evidence.signal);
    return resume.promise;
  });
  const task = host.invoke("rename", { label: "old" });
  const signal = await entered.promise;
  const events = [];
  signal.addEventListener("abort", () => events.push(signal.reason));
  try {
    assert.equal(host.cancel(), true);
    assert.equal(signal.aborted, true);
    assert.deepEqual(events, [signal.reason]);
    assert.equal(signal.reason.name, "AbortError");
  } finally { resume.resolve(true); }
  assert.deepEqual(await task, { status: "cancelled", possiblePartialEffects: true, error: "agent_task_cancelled" });
  assert.equal((await host.invoke("rename", { label: "new" })).status, "verified");
  assert.equal(checks[0].signal, signal);
  assert.equal(checks[1].signal.aborted, false);
  host.close();
  assert.equal(checks[1].signal.aborted, true);
  assert.notEqual(checks[1].signal.reason, signal.reason);
  assert.deepEqual(calls, ["old", "new"]);
  assert.equal(events.length, 1);
});

for (const timing of ["during", "after"]) {
  test("task verification avoids a repeated getter for signal reads " + timing + " verification", async t => {
    const observed = [], ready = [];
    const { host, calls, checks } = labelHost(t, "ok", evidence => {
      ready.push(any.mock.callCount());
      if (timing === "during") observed.push(evidence.signal);
      return true;
    });
    const any = t.mock.method(AbortSignal, "any");
    for (const label of ["first", "second"]) {
      assert.equal((await host.invoke("rename", { label })).status, "verified");
      if (timing === "after") observed.push(checks.at(-1).signal);
    }
    // One timed signal per Effect, one join per verifier that needs it.
    assert.equal(any.mock.callCount(), 4);
    assert.equal(ready[1], 4);
    assert.equal(Object.hasOwn(Object.getOwnPropertyDescriptor(checks[1], "signal"), "value"), true);
    assert.notEqual(observed[0], observed[1]);
    assert.ok(observed.every(signal => !signal.aborted));
    const events = [];
    for (const signal of observed) {
      signal.addEventListener("abort", () => events.push(observed.every(s => s.aborted)));
    }
    host.close();
    assert.deepEqual(events, [true, true]);
    assert.equal(observed[0].reason, observed[1].reason);
    assert.deepEqual(calls, ["first", "second"]);
  });
}

test("task verification ignores a signal first read on superseded evidence", async t => {
  const { host, checks, calls } = labelHost(t);
  const any = t.mock.method(AbortSignal, "any");
  for (const label of ["first", "second"]) {
    assert.equal((await host.invoke("rename", { label })).status, "verified");
  }
  const late = checks[0].signal;
  assert.equal(late.aborted, false);
  const count = any.mock.callCount();
  assert.equal((await host.invoke("rename", { label: "third" })).status, "verified");
  assert.equal(any.mock.callCount(), count + 1);
  assert.deepEqual(calls, ["first", "second", "third"]);
  host.close();
  assert.equal(late.aborted, true);
});

test("only a known commit-only registry skips per-Effect signal setup through the task wrapper", async t => {
  const writes = [], signals = [];
  const direct = createCommitOnlyRegistry([
    { ...write, handle: ({ label }, ctx) => ctx.commit(() => { writes.push(label); return label; }) },
    { ...read, handle: unused },
  ]);
  const wrapped = { describe: direct.describe, dispatch(name, args, authority) {
    signals.push(authority.signal);
    return direct.dispatch(name, args, authority);
  } };
  const timer = t.mock.method(AbortSignal, "timeout");
  for (const registry of [direct, wrapped]) {
    const host = sdk.createNodeTaskHost({ ...offline, registry, grants: () => ["labels.write"],
      args: ["--input-type=module", "-e", peer, "--", "ok"], verify: () => true });
    t.after(() => host.close());
    assert.equal((await host.invoke("rename", { label: "A" })).status, "verified");
    assert.equal(timer.mock.callCount(), signals.length);
  }
  assert.deepEqual(writes, ["A", "A"]);
  assert.equal(signals.length, 1);
  assert.equal(signals[0].reason.name, "AbortError");
});

for (const action of ["cancel", "revoke"]) {
  test(`a queued ${action} after a synchronous commit still withholds the reply`, async t => {
    const writes = [], events = [];
    let allowed = true;
    const registry = createCommitOnlyRegistry([
      { ...write, handle({ label }, context) {
        return context.commit(() => {
          writes.push(label);
          events.push("commit");
          queueMicrotask(() => {
            events.push(action);
            if (action === "cancel") host.cancel();
            else allowed = false;
          });
          return label;
        });
      } },
      { ...read, handle: unused },
    ]);
    const host = sdk.createNodeTaskHost({ ...offline, registry,
      args: ["--input-type=module", "-e", peer, "--", "ok"],
      grants() { events.push("grant"); return allowed ? ["labels.write"] : []; },
      verify() { events.push("verify"); return true; },
    });
    t.after(() => host.close());
    const outcome = await host.invoke("rename", { label: "one" });
    assert.equal(outcome.status, action === "cancel" ? "cancelled" : "failed");
    assert.equal(outcome.possiblePartialEffects, true);
    assert.equal("result" in outcome, false);
    assert.deepEqual(writes, ["one"]);
    assert.deepEqual(events.slice(0, 7), ["grant", "grant", "grant", "grant", "commit", "grant", action]);
    assert.ok(!events.includes("verify"));
    if (action === "revoke") assert.equal(events[7], "grant");
  });
}

test("a rejected reply cancels on the existing turn and leaves the committed value alone", async t => {
  const children = channel("child_process");
  let turn = 0, stopped;
  const watch = ({ process: child }) => child.once("spawn", () => {
    const { write, destroy } = child.stdin;
    child.stdin.write = function (line, ...args) {
      if (JSON.parse(String(line)).kind !== "reply") return write.call(this, line, ...args);
      queueMicrotask(function advance() {
        if (++turn < 3) queueMicrotask(advance);
      });
      throw new Error("reply unavailable");
    };
    child.stdin.destroy = function (...args) {
      stopped ??= turn;
      return destroy.apply(this, args);
    };
  });
  children.subscribe(watch);
  t.after(() => children.unsubscribe(watch));
  const { host, calls, checks } = labelHost(t);
  const result = await host.invoke("rename", { label: "once" });
  assert.deepEqual(result, { status: "failed", error: "task_execution_failed", possiblePartialEffects: true });
  assert.equal(stopped, 2);
  assert.deepEqual(calls, ["once"]);
  assert.deepEqual(checks, []);
});

test("a late reply write error cannot cancel the next task on the same host", async t => {
  const children = channel("child_process");
  let late, released = 0;
  const watch = ({ process: child }) => child.once("spawn", () => {
    if (late) {
      // Fail the old write as the new request arrives, before its final grant.
      child.stdout.prependOnceListener("data", () => {
        released++;
        late(new Error("late write error"));
      });
      return;
    }
    const send = child.stdin.write;
    child.stdin.write = function (line, ...args) {
      if (JSON.parse(String(line)).kind !== "reply") return send.call(this, line, ...args);
      // Let the worker receive the reply and finish, but hold local completion.
      late = args.pop();
      return send.call(this, line, ...args);
    };
  });
  children.subscribe(watch);
  t.after(() => children.unsubscribe(watch));
  const { host, calls, checks } = labelHost(t);
  for (const label of ["one", "two"]) {
    const result = await host.invoke("rename", { label });
    assert.equal(result.status, "verified");
    assert.equal(result.result.value, label);
  }
  assert.equal(released, 1);
  assert.deepEqual(calls, ["one", "two"]);
  assert.equal(checks.length, 2);
});

test("normal dispatch does not attach an extra catch between a synchronous commit and the first job", async t => {
  let observer;
  const writes = [];
  const registry = createCommitOnlyRegistry([
    { ...write, handle: ({ label }, ctx) => ctx.commit(() => {
      writes.push(label);
      observer = t.mock.method(Promise.prototype, "catch");
      queueMicrotask(() => observer.mock.restore());
      return label;
    }) },
    { ...read, handle: unused },
  ]);
  const host = sdk.createNodeTaskHost({ ...offline, registry,
    args: ["--input-type=module", "-e", peer, "--", "ok"],
    grants: () => ["labels.write"], verify: () => true,
  });
  t.after(() => host.close());
  const outcome = await host.invoke("rename", { label: "once" });
  assert.equal(outcome.status, "verified");
  assert.deepEqual(writes, ["once"]);
  assert.equal(observer.mock.callCount(), 0);
});

// The synchronous handler has already returned. A decision queued within
// the existing promise chain must still precede the host's reply check.
for (const [action, next, status, reply] of [
  ["allow", ["labels.write", "labels.read"], "verified", "ok"],
  ["cancel", null, "cancelled", null],
  ["revoke", ["labels.read"], "failed", "uncertain"],
  ["duplicate grant", ["labels.write", "labels.write"], "failed", "uncertain"],
  ["unknown grant", ["labels.write", "other.write"], "failed", "uncertain"],
]) {
  test(`the host checks the fourth microtask before replying (${action})`, async t => {
    const writes = [], checks = [], replies = [];
    let turn = 0, permitted = ["labels.write"], verified = false;
    const children = channel("child_process");
    const watch = ({ process: child }) => child.once("spawn", () => {
      const send = child.stdin.write;
      child.stdin.write = function (line, ...args) {
        const frame = JSON.parse(String(line));
        if (frame.kind === "reply") replies.push([turn, frame.reply.status]);
        return send.call(this, line, ...args);
      };
    });
    children.subscribe(watch);
    t.after(() => children.unsubscribe(watch));
    const registry = createCommitOnlyRegistry([
      { ...write, handle: ({ label }, ctx) => ctx.commit(() => {
        writes.push(label);
        queueMicrotask(function advance() {
          if (++turn < 5) queueMicrotask(advance);
          if (turn !== 4) return;
          if (action === "cancel") host.cancel();
          else permitted = next;
        });
        return label;
      }) },
      { ...read, handle: unused },
    ]);
    const host = sdk.createNodeTaskHost({ ...offline, registry,
      args: ["--input-type=module", "-e", peer, "--", "ok"],
      grants() {
        if (writes.length && !verified) checks.push(turn);
        return permitted;
      },
      verify() { verified = true; return true; },
    });
    t.after(() => host.close());
    const result = await host.invoke("rename", { label: "edited" });
    assert.deepEqual(writes, ["edited"]);
    assert.equal(verified, action === "allow");
    assert.equal(result.status, status);
    if (status === "failed") assert.equal(result.error, "task_execution_failed");
    assert.equal(result.possiblePartialEffects, action !== "allow");
    assert.equal("result" in result, action === "allow");
    assert.deepEqual(replies, reply ? [[4, reply]] : []);
    if (action !== "cancel") assert.deepEqual(checks, [0, 4]);
  });
}

for (const size of [2, 32]) {
  test(`live checks read all ${size} capabilities without rebuilding a snapshot on return`, async t => {
    // Put the requested capability last, including at the registry limit.
    const extras = Array.from({ length: size - 2 }, (_, i) => ({
      ...read, name: "labels.field" + i, capability: "labels.read" + i,
    }));
    const operations = [...extras, read, write];
    const grants = operations.map(op => op.capability);
    let committed = false, rechecks = 0;
    const registry = createCommitOnlyRegistry([
      ...operations.slice(0, -1).map(op => ({ ...op, handle: unused })),
      { ...write, handle: ({ label }, ctx) => ctx.commit(() => {
        committed = true;
        return label;
      }) },
    ]);
    const host = sdk.createNodeTaskHost({ ...offline, registry,
      descriptor: { ...descriptor, operations: operations.map(op => ({ ...op, effect: op === write ? "write" : "read" })) },
      args: ["--input-type=module", "-e", peer, "--", "ok"],
      grants() {
        if (committed) rechecks++;
        return rechecks % 2 ? grants : [...grants].reverse();
      },
      verify: () => true,
    });
    t.after(() => host.close());
    const adds = t.mock.method(Set.prototype, "add");
    assert.equal((await host.invoke("rename", { label: "edited" })).status, "verified");
    adds.mock.restore();
    assert.equal(rechecks, 3); // result, reply, then final delivery after verification
    // Only execution admission needs a detached snapshot for the worker.
    const inserted = adds.mock.calls.map(call => call.arguments[0]).filter(cap => grants.includes(cap));
    assert.deepEqual(inserted, [...grants].reverse());
  });
}

test("a two-step task checks the full live list once before execution and once at delivery", async t => {
  const input = structuredClone(descriptor);
  const extra = { ...read, name: "labels.list", capability: "labels.list" };
  input.operations[1].parameters = { expected: "string" };
  input.operations.push({ ...extra, effect: "read" });
  input.tasks[0].steps.push(read.name);
  const grants = ["labels.write", "labels.read"];
  const writes = [];
  let phase, preflight, delivery, atDelivery;
  const host = sdk.createNodeTaskHost({ descriptor: input, executable: process.execPath,
    args: ["--input-type=module", "-e", peer, "--", "forward"],
    registry: createCommitOnlyRegistry([
      { ...write, handle({ label }, ctx) { return ctx.commit(() => { writes.push(label); return "id"; }); } },
      { ...read, parameters: { expected: "string" }, handle: () => "ok" },
      { ...extra, handle: unused },
    ]),
    grants() {
      if (phase === "preflight") preflight++;
      if (phase === "delivery") delivery++;
      return grants;
    },
    observe() { phase = "executing"; return null; },
    verify() {
      phase = "delivery";
      grants.splice(0, grants.length, ...atDelivery);
      return true;
    },
  });
  t.after(() => host.close());
  // The last two cases include both required grants and fit the declared
  // list length. Only checking their trailing entry can reject them.
  for (const invalid of [["labels.write"], ["labels.read"], ["labels.write", "labels.read", "labels.write"],
    ["labels.write", "labels.read", "labels.unknown"]]) {
    atDelivery = invalid;
    const before = writes.length;
    phase = "preflight";
    preflight = delivery = 0;
    const outcome = await host.invoke("rename", { label: "once" });
    assert.deepEqual(outcome, { status: "failed", possiblePartialEffects: true, error: "task_delivery_withheld" });
    assert.deepEqual([preflight, delivery, writes.length], [1, 1, before + 1]);
    phase = "preflight";
    assert.deepEqual(await host.invoke("rename", { label: "never" }),
      { status: "failed", possiblePartialEffects: false, error: "task_execution_failed" });
    assert.deepEqual([preflight, delivery, writes.length], [2, 1, before + 1]);
    grants.splice(0, grants.length, "labels.read", "labels.write");
  }
});

test("a task reuses its SDK parameter names and detaches worker arguments once", async t => {
  let forwarded;
  const bound = createCommitOnlyRegistry([
    { ...write, handle: ({ label }, context) => context.commit(() => label) },
    { ...read, handle: unused },
  ]);
  const registry = { describe: bound.describe, dispatch(name, args, authority) {
    forwarded = args;
    return bound.dispatch(name, args, authority);
  } };
  const host = sdk.createNodeTaskHost({ ...offline, registry, grants: () => ["labels.write"],
    args: ["--input-type=module", "-e", peer, "--", "ok"], verify: () => true });
  t.after(() => host.close());

  // Count only the immutable declaration and the actual worker record.
  const schema = bound.describe()[0].parameters;
  const keys = t.mock.method(Object, "keys");
  const ownKeys = t.mock.method(Reflect, "ownKeys");
  assert.equal((await host.invoke("rename", { label: "fresh" })).status, "verified");
  keys.mock.restore();
  ownKeys.mock.restore();
  assert.equal(forwarded.label, "fresh");
  const count = (method, object) => method.mock.calls.filter(call => call.arguments[0] === object).length;
  assert.deepEqual({ enumerations: count(keys, schema), copies: count(ownKeys, forwarded) },
    { enumerations: 0, copies: 1 });
});

test("an invocation owns its arguments and returns only verified output", async t => {
  const { host, calls, checks } = labelHost(t);
  const args = { label: "original" };
  const scans = t.mock.method(Reflect, "ownKeys");
  const pending = host.invoke("rename", args);
  args.label = "replacement";
  await assert.rejects(host.invoke("rename", args), /busy/);
  assert.deepEqual(await pending, { status: "verified", possiblePartialEffects: false,
    result: { type: "string", value: "original" }, effects: 1, fuel_remaining: 9994 });
  assert.equal(checks[0].plan.task, "rename");
  assert.equal(checks[0].report.profile, "lese.operations");
  assert.deepEqual(calls, ["original"]);
  scans.mock.restore();
  const owned = checks[0].plan.arguments;
  assert.ok(Object.isFrozen(owned));
  assert.equal(Object.getPrototypeOf(owned), null);
  assert.equal(scans.mock.calls.filter(c => c.arguments[0] === args).length, 1);
  assert.equal(scans.mock.calls.filter(c => c.arguments[0] === owned).length, 0);
});

test("failed business verification withholds the value without replaying a write", async t => {
  const { host, calls } = labelHost(t, "ok", () => false);
  const result = await host.invoke("rename", { label: "private" });
  assert.deepEqual(result, { status: "failed", possiblePartialEffects: true, error: "application_verification_failed" });
  assert.deepEqual(calls, ["private"]);
});

test("a verifier exception cannot disclose an unverified value in the agent outcome", async t => {
  for (const verify of [
    ({ report }) => { throw new Error(report.result.value); },
    async ({ report }) => { throw new Error(report.result.value); },
  ]) {
    const { host, calls } = labelHost(t, "ok", verify);
    const outcome = await host.invoke("rename", { label: "unconfirmed label" });
    assert.deepEqual(outcome, { status: "failed", possiblePartialEffects: true, error: "application_verification_failed" });
    assert.deepEqual(calls, ["unconfirmed label"]);
  }
});

test("revoking the live grant during verification withholds a committed result", async t => {
  let grants = ["labels.write"];
  const host = sdk.createNodeTaskHost({ descriptor, executable: process.execPath,
    args: ["--input-type=module", "-e", peer, "--", "ok"], grants: () => grants,
    registry: createOperationRegistry([{ ...write, handle({ label }, ctx) {
      return ctx.commit(() => { writes.push(label); return label; });
    } }, { ...read, handle: unused }]),
    async verify() { grants = []; return true; },
  });
  const writes = [];
  t.after(() => host.close());
  const result = await host.invoke("rename", { label: "one" });
  assert.equal(result.status, "failed");
  assert.equal(result.error, "task_delivery_withheld");
  assert.equal(result.possiblePartialEffects, true);
  assert.equal(result.result, undefined);
  assert.deepEqual(writes, ["one"]);
});

test("cancellation while verifying keeps the write and cannot return a stale result", async t => {
  const started = Promise.withResolvers(), resume = Promise.withResolvers();
  const { host, calls } = labelHost(t, "ok", async () => { started.resolve(true); return resume.promise; });
  const pending = host.invoke("rename", { label: "first" });
  assert.equal(await Promise.race([started.promise, pending]), true);
  assert.equal(host.cancel(), true);
  await assert.rejects(host.invoke("rename", { label: "second" }), /busy/);
  resume.resolve(true);
  assert.deepEqual(await pending, { status: "cancelled", possiblePartialEffects: true, error: "agent_task_cancelled" });
  assert.equal(host.cancel(), false);
  assert.deepEqual(calls, ["first"]);
  assert.equal((await host.invoke("rename", { label: "second" })).status, "verified");
  assert.deepEqual(calls, ["first", "second"]);
});

test("a custom registry's mutable declarations do not acquire cached SDK parameter names", async t => {
  const schemas = structuredClone(registry(write, read).describe());
  const attempts = [];
  const host = sdk.createNodeTaskHost({ ...offline,
    args: ["--input-type=module", "-e", peer, "--", "ok"], grants: () => ["labels.write"],
    registry: { describe: () => schemas, async dispatch(name) { attempts.push(name); return "only"; } } });
  t.after(() => host.close());
  schemas[0].parameters = { renamed: "string" };
  assert.equal((await host.invoke("rename", { label: "only" })).status, "failed");
  assert.deepEqual(attempts, []);
});

test("the task checks every worker argument name before forwarding to a custom dispatcher", async t => {
  const direct = registry(write, read);
  const attempts = [];
  for (const mode of ["extra", "missing", "renamed"]) {
    const host = sdk.createNodeTaskHost({ ...offline, args: ["--input-type=module", "-e", peer, "--", mode],
      grants: () => ["labels.write"], registry: { describe: direct.describe,
        async dispatch() { attempts.push(mode); return "only"; } } });
    t.after(() => host.close());
    assert.equal((await host.invoke("rename", { label: "only" })).status, "failed");
  }
  assert.deepEqual(attempts, []);
});

for (const mode of ["other", "change", "skip", "type", "value"]) {
  test(`task execution matches the selected operation, arguments and terminal evidence: ${mode}`, async t => {
    const { host, calls, checks } = labelHost(t, mode);
    const result = await host.invoke("rename", { label: "only" });
    assert.deepEqual(calls, ["type", "value"].includes(mode) ? ["only"] : []);
    assert.equal(result.status, "failed");
    assert.equal(result.possiblePartialEffects, true);
    assert.equal("result" in result, false);
    assert.equal(checks.length, 0, "a contradictory report never reaches the business verifier");
  });
}

test("the next handler receives exactly the previous reply in this run", async t => {
  const input = structuredClone(descriptor);
  input.operations[1].parameters = { expected: "string" };
  input.tasks[0].steps.push(read.name);
  for (const mode of ["forward", "replace"]) {
    const calls = [];
    const host = sdk.createNodeTaskHost({ descriptor: input, executable: process.execPath,
      args: ["--input-type=module", "-e", peer, "--", mode],
      registry: createOperationRegistry([
        { ...write, handle({ label }, context) { return context.commit(() => { calls.push(label); return "id"; }); } },
        { ...read, parameters: { expected: "string" }, handle({ expected }) { calls.push(expected); return "ok"; } },
      ]),
      grants: () => ["labels.write", "labels.read"], verify: () => true,
    });
    t.after(() => host.close());
    const result = await host.invoke("rename", { label: "selected" });
    assert.deepEqual(calls, mode === "forward" ? ["selected", "id"] : ["selected"]);
    assert.equal(result.status, mode === "forward" ? "verified" : "failed");
  }
});
