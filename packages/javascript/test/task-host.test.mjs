import assert from "node:assert/strict";
import test from "node:test";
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
    arguments: mode === "other" ? {} : mode === "change" ? { label: "other" } : start.arguments } });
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

test("an invocation owns its arguments and returns only verified output", async t => {
  const { host, calls, checks } = labelHost(t);
  const args = { label: "original" };
  const pending = host.invoke("rename", args);
  args.label = "replacement";
  await assert.rejects(host.invoke("rename", args), /busy/);
  assert.deepEqual(await pending, { status: "verified", possiblePartialEffects: false,
    result: { type: "string", value: "original" }, effects: 1, fuel_remaining: 9994 });
  assert.equal(checks[0].plan.task, "rename");
  assert.equal(checks[0].report.profile, "lese.operations");
  assert.deepEqual(calls, ["original"]);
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
