import assert from "node:assert/strict";
import test from "node:test";
import { AgentSession } from "@leselang/bridge";
import { proposal } from "../dist/agent/data.js";
import { createNodeOperationHost } from "../dist/node/index.js";
import { createCommitOnlyRegistry, createOperationRegistry } from "../dist/operations/index.js";

// Deliberately misbehaving peer for the parent-side checks. The independent
// Consumer runs these operations against the real Rust compiler and VM.
const peer = `
import { createInterface } from "node:readline";
const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
const start = JSON.parse((await lines.next()).value);
const frame = (kind, fields) => process.stdout.write(JSON.stringify({kind, agent_worker_version:4, ...fields}) + "\\n");
const request = (serial, operation = "test.touch") => frame("request", {challenge:"a".repeat(64), request:{
  ...start.scope, transport_version:1, request_id:serial, budget_ms:5000, operation, arguments:{}
}});
const matchesFirst = reply => reply.transport_version === 1 && reply.request_id === 1
  && reply.window === start.scope.window && reply.epoch === start.scope.epoch && reply.session === start.scope.session;
let result = "4", effects = 0;
if (start.source === "write-eof" || start.source === "read-back") {
  request(1, start.source === "write-eof" ? "test.touch" : "test.read");
  const {reply} = JSON.parse((await lines.next()).value);
  if (!matchesFirst(reply) || reply.status !== "ok" || reply.error !== null) process.exit(7);
  if (start.source === "write-eof") {
    process.stdout.end();
    await lines.next(); // The worker stays alive after dropping the report stream.
    process.exit(0);
  }
  result = reply.value;
  effects = 1;
}
if (start.source.startsWith("failure")) {
  request(1);
  const {reply} = JSON.parse((await lines.next()).value);
  if (!matchesFirst(reply) || reply.status !== "uncertain"
    || reply.value !== null || reply.error !== "operation_failed") process.exit(5);
  if (start.source === "failure-next") request(2);
}
if (start.profile === "javascript.operations") process.exit(6); // Older v4 rejects every explicit profile field.
const profile = start.profile ?? "javascript.operations";
const report = {schema_version:1,kind:"operation_task_run",
  profile:start.source === "swap_profile" ? (profile === "lese.operations" ? "javascript.operations" : "lese.operations") : profile,
  effects:start.source === "extra_effect" ? 1 : effects, fuel_remaining:9999,
  result:{type:"integer",value:start.source === "number" ? 4 : result}};
frame("report", {report_json:JSON.stringify(report)});
process.stdin.destroy();
`;
function fixture(t, verifier, profile, application = {}) {
  let calls = 0, checks = 0;
  const host = createNodeOperationHost({ executable: process.execPath, profile,
    args: ["--input-type=module", "-e", peer, "--"], registry: createOperationRegistry([
      { name: "test.touch", parameters: {}, result: "boolean", capability: "test.write",
        handle(_, context) { context.commit(() => { calls++; }); throw new Error("after commit"); } },
    ]), grants: () => ["test.write"], ...application,
    verify(evidence) { checks++; return verifier ? verifier(evidence) : true; } });
  t.after(() => host.close());
  const signal = new AbortController().signal;
  const plan = (source) => ({ source, summary: source, arguments: {} });
  return { host, calls: () => calls, checks: () => checks, signal, plan };
}

test("only SDK registries reuse the frozen catalog across submissions", async t => {
  async function discover(host, expected = "stop_after_discovery") {
    let seen;
    const session = new AgentSession({ host, provider: {
      async plan({ catalog }) { seen = catalog; throw new Error("stop_after_discovery"); },
    } });
    assert.equal((await session.submit("show operations")).error, expected);
    return seen;
  }
  const fixed = fixture(t);
  const snapshot = await discover(fixed.host);
  assert.ok(Object.isFrozen(snapshot.operations[0].parameters));
  const declarations = Object.freeze(structuredClone(snapshot.operations));
  const custom = fixture(t, undefined, undefined, {
    registry: { describe: () => declarations, dispatch: async () => true },
  });
  const before = await discover(custom.host);
  declarations[0].parameters.item = "string";
  assert.equal(before.operations[0].parameters.item, undefined);
  assert.equal((await discover(custom.host)).operations[0].parameters.item, "string");
  let reads = 0;
  Object.defineProperty(declarations[0].parameters, "item", { get() { reads++; } });
  assert.equal(await discover(custom.host, "invalid_agent_record"), undefined);
  assert.equal(reads, 0);
  assert.equal(await discover(fixed.host), snapshot);
});

test("operation input checks retain the transport's NUL limits for source and single inputs", async t => {
  const f = fixture(t);
  for (const plan of [
    { ...f.plan("ok"), arguments: { item: "one\0two" } },
    { ...f.plan("ok"), inputMode: "named_strings", arguments: { item: "one\0two" } },
    { ...f.plan("fn\0"), inputMode: "named_strings" },
  ]) {
    const reason = plan.source.includes("\0") ? /node_worker_invalid_source/
      : plan.inputMode ? /invalid_plan_text/ : /node_worker_invalid_arguments/;
    await assert.rejects(f.host.execute(plan, new AbortController().signal), reason);
  }
  assert.equal(f.calls(), 0);
  assert.equal(f.checks(), 0);
});

test("reusing a detached plan shares no verification authority across submissions", async t => {
  let verified;
  const f = fixture(t, ({ plan }) => { verified = plan; return true; });
  const plan = proposal(f.plan("ok"));
  const first = await f.host.execute(plan, f.signal);
  const next = new AbortController().signal;
  const second = await f.host.execute(plan, next);
  assert.equal(first, second);
  assert.equal(await f.host.verify(first, plan, f.signal), false);
  assert.equal(await f.host.verify(second, plan, next), true);
  assert.equal(await f.host.verify(second, plan, next), false);
  assert.equal(f.checks(), 1);
  assert.equal(verified, plan);
});

test("discovery, execution and verification pin the profile selected by the application", async (t) => {
  for (const selected of [undefined, "javascript.operations", "lese.operations"]) {
    const expected = selected ?? "javascript.operations";
    const f = fixture(t, ({ report }) => report.profile === expected, selected);
    assert.equal((await f.host.describe(f.signal)).profile, expected);
    await assert.rejects(f.host.execute(f.plan("swap_profile"), f.signal), /operation_invalid_report/);
    assert.equal(f.checks(), 0);
    const plan = f.plan("ok");
    const raw = await f.host.execute(plan, f.signal);
    assert.equal(JSON.parse(raw).profile, expected);
    assert.equal(await f.host.verify(raw, plan, f.signal), true);
  }
  for (const profile of [null, "unknown.operations", 4]) {
    assert.throws(() => fixture(t, undefined, profile), /operation_invalid_profile/);
  }
});

for (const source of ["read-back", "write-eof", "failure-report"]) {
  test(`Effect retirement calls abort once and preserves the outcome for ${source}`, async t => {
    let context, writes = 0;
    const registry = createOperationRegistry([
      { name: "test.read", parameters: {}, result: "integer", capability: "test.read",
        handle(_, current) { context = current; return BigInt(writes); } },
      { name: "test.touch", parameters: {}, result: "integer", capability: "test.write",
        handle(_, current) {
          context = current;
          current.commit(() => writes++);
          if (source === "failure-report") throw new Error("after commit");
          return BigInt(writes);
        } },
    ]);
    const f = fixture(t, undefined, "lese.operations", { registry, grants: () => ["test.write", "test.read"] });
    const abort = t.mock.method(AbortController.prototype, "abort");
    const plan = f.plan(source);
    const result = f.host.execute(plan, f.signal);
    if (source === "read-back") {
      const raw = await result;
      assert.equal(context.signal.aborted, true);
      assert.equal(await f.host.verify(raw, plan, f.signal), true);
    } else {
      await assert.rejects(result, source === "write-eof" ? /node_worker_incomplete_result/ : /operation_after_failure/);
      assert.equal(f.checks(), 0);
    }
    assert.equal(context.signal.reason.name, "AbortError");
    assert.throws(() => context.commit(() => writes++), /operation_scope_closed/);
    assert.equal(writes, source === "read-back" ? 0 : 1);
    // The action receives a composite signal. Match its reason to the parent
    // controller so unrelated aborts cannot affect the count.
    assert.equal(abort.mock.calls.filter(call => call.this.signal.reason === context.signal.reason).length, 1);
  });
}

test("a commit-only operation retires its private gate without a default error or dependent signals", async t => {
  let gate, writes = 0;
  const registry = createCommitOnlyRegistry([
    { name: "test.touch", parameters: {}, result: "integer", capability: "test.write",
      handle(_, current) { gate = current; return current.commit(() => BigInt(++writes)); } },
    { name: "test.read", parameters: {}, result: "integer", capability: "test.read", handle: () => BigInt(writes) },
  ]);
  const f = fixture(t, undefined, "lese.operations", { registry, grants: () => ["test.write", "test.read"] });
  const abort = t.mock.method(AbortController.prototype, "abort");
  const combine = t.mock.method(AbortSignal, "any");
  const timer = t.mock.method(AbortSignal, "timeout");
  await assert.rejects(f.host.execute(f.plan("write-eof"), f.signal), /node_worker_incomplete_result/);
  assert.equal(writes, 1);
  assert.throws(() => gate.commit(() => writes++), /scope_closed/);
  const raw = await f.host.execute(f.plan("read-back"), new AbortController().signal);
  assert.equal(JSON.parse(raw).result.value, "1");
  assert.equal(writes, 1);
  assert.equal(combine.mock.callCount(), 0);
  assert.equal(timer.mock.callCount(), 0);
  assert.deepEqual(abort.mock.calls.map(c => c.this.signal.reason), [null, null]);
});

test("custom registries with more than 32 capabilities keep the first and last grants distinct", async t => {
  const declarations = Array.from({ length: 33 }, (_, i) => ({
    name: i === 32 ? "test.read" : "test.field" + i, parameters: {}, result: "integer", capability: "test.cap" + i,
  }));
  const all = declarations.map(op => op.capability);
  let permitted = all;
  const registry = {
    describe: () => declarations,
    async dispatch(name, _args, authority) {
      assert.equal(name, "test.read");
      assert.ok(authority.allows(all[32]));
      permitted = [all[0]];
      assert.equal(authority.allows(all[32]), false);
      permitted = [all[0], all[32]];
      return "1";
    },
  };
  const f = fixture(t, undefined, "lese.operations", { registry, grants: () => permitted });
  const plan = f.plan("read-back");
  const raw = await f.host.execute(plan, f.signal);
  assert.equal(await f.host.verify(raw, plan, f.signal), true);
});

test("commit-only handlers cannot write at the deadline even before the event loop can deliver a timeout", async t => {
  let now = 100, writes = 0, refusal;
  t.mock.method(performance, "now", () => now);
  const registry = createCommitOnlyRegistry([
    { name: "test.touch", parameters: {}, result: "integer", capability: "test.write",
      handle(_, ctx) {
        now += 5000; // The peer gave this Effect exactly 5,000 ms.
        try { return ctx.commit(() => BigInt(++writes)); }
        catch (error) { refusal = error.message; throw error; }
      } },
  ]);
  const f = fixture(t, undefined, "lese.operations", { registry, grants: () => ["test.write"] });
  await assert.rejects(f.host.execute(f.plan("failure-report"), f.signal), /operation_after_failure/);
  assert.equal(refusal, "operation_permission_denied");
  assert.equal(writes, 0);
  assert.equal(f.checks(), 0);
});

test("a worker cannot continue or complete after a failed operation", async (t) => {
  const f = fixture(t);
  for (const source of ["failure-report", "failure-next"]) {
    await assert.rejects(f.host.execute(f.plan(source), f.signal), /operation_after_failure/);
  }
  assert.equal(f.calls(), 2, "only each run's first side effect happened");
  assert.equal(f.checks(), 0);
});

test("receipt selection admits only distinct declared identifier results and defaults to no collection", async t => {
  const registry = createOperationRegistry([
    { name: "test.id", parameters: {}, result: "optional_string", capability: "test.read", handle: () => null },
    { name: "test.flag", parameters: {}, result: "boolean", capability: "test.read", handle: () => false },
  ]);
  let reads = 0;
  const getter = Object.defineProperty([], "0", { enumerable: true, get() { reads++; } });
  for (const receiptOperations of [["test.unknown"], ["test.flag"], ["test.id", "test.id"], null, getter]) {
    assert.throws(() => fixture(t, undefined, undefined, { registry, receiptOperations }), /invalid_operation/);
  }
  assert.equal(reads, 0);
  for (const selected of [undefined, ["test.id"]]) {
    const f = fixture(t, evidence => {
      if (selected) assert.deepEqual(evidence.receipts, []);
      else assert.equal(Object.hasOwn(evidence, "receipts"), false);
      return true;
    }, undefined, { registry, receiptOperations: selected, grants: () => ["test.read"] });
    const plan = f.plan("ok");
    const raw = await f.host.execute(plan, f.signal);
    assert.equal(await f.host.verify(raw, plan, f.signal), true);
  }
});

test("identical direct reports cannot reuse a verification signal to mix receipts", async t => {
  let reads = 0;
  const registry = createOperationRegistry([
    { name: "test.read", parameters: {}, result: "integer", capability: "test.read",
      handle() { reads++; return 1n; } },
  ]);
  const f = fixture(t, ({ receipts }) => receipts[0].value === "1", "lese.operations",
    { registry, grants: () => ["test.read"], receiptOperations: ["test.read"] });
  const plan = f.plan("read-back");
  const raw = await f.host.execute(plan, f.signal);
  await assert.rejects(f.host.execute(plan, f.signal), /operation_receipt_signal_reused/);
  assert.equal(reads, 1);
  assert.equal(await f.host.verify(raw, plan, f.signal), true);
  const next = new AbortController().signal;
  assert.equal(await f.host.execute(plan, next), raw);
  assert.equal(await f.host.verify(raw, plan, f.signal), false);
  assert.equal(await f.host.verify(raw, plan, next), true);
});

test("early stdout EOF after a write releases the worker for a fresh read-only run", async (t) => {
  let writes = 0n, grants = ["test.write"];
  const f = fixture(t, ({ report }) => report.effects === 1 && report.result.value === writes.toString(),
    "lese.operations", { timeoutMs: 2000, grants: () => grants, registry: createOperationRegistry([
      { name: "test.touch", parameters: {}, result: "integer", capability: "test.write",
        handle(_, context) { return context.commit(() => ++writes); } },
      { name: "test.read", parameters: {}, result: "integer", capability: "test.read", handle: () => writes },
    ]) });
  await assert.rejects(f.host.execute(f.plan("write-eof"), f.signal), /node_worker_incomplete_result/);
  assert.equal(writes, 1n);
  assert.equal(f.checks(), 0);
  grants = ["test.read"];
  const plan = f.plan("read-back"), signal = new AbortController().signal;
  const report = await f.host.execute(plan, signal);
  assert.equal(await f.host.verify(report, plan, signal), true);
  assert.equal(writes, 1n);
});

test("the parent rejects invented effect counts and ill-typed result reports", async (t) => {
  const f = fixture(t);
  for (const source of ["extra_effect", "number"]) {
    await assert.rejects(f.host.execute(f.plan(source), f.signal), /invalid_(report|operation_integer)/);
  }
  assert.equal(f.checks(), 0);
});

test("operation verification consumes only the exact completed report and plan", async (t) => {
  const f = fixture(t);
  const plan = f.plan("ok");
  for (const mutation of ["report", "plan", "none"]) {
    const raw = await f.host.execute(plan, f.signal);
    assert.equal(await f.host.verify(raw, plan, new AbortController().signal), false);
    const checked = await f.host.verify(mutation === "report" ? raw + " " : raw,
      mutation === "plan" ? f.plan("different") : plan, f.signal);
    assert.equal(checked, mutation === "none");
    assert.equal(await f.host.verify(raw, plan, f.signal), false);
  }
  assert.equal(f.checks(), 1);
});

test("plain observations avoid mixed key lists and enumerate each Proxy only once per read", async t => {
  const visits = [];
  const control = new Proxy({ value: "pending" }, {
    ownKeys() { visits.push("keys"); return ["value"]; },
    getOwnPropertyDescriptor(target, key) {
      visits.push(key);
      return Reflect.getOwnPropertyDescriptor(target, key);
    },
    get() { throw new Error("read through Proxy"); },
  });
  const record = { __proto__: null, status: "pending" };
  const row = { control, record };
  const f = fixture(t, ({ before, after }) => {
    return before.record.status === "pending" && after.record.status === "done"
      && before.control.value === after.control.value;
  }, undefined, { observe: () => row });
  const plan = f.plan("ok");
  const keys = t.mock.method(Reflect, "ownKeys");
  const raw = await f.host.execute(plan, f.signal);
  record.status = "done";
  assert.equal(await f.host.verify(raw, plan, f.signal), true);
  keys.mock.restore();
  assert.deepEqual(visits, ["keys", "value", "keys", "value"]);
  assert.equal(keys.mock.calls.filter(({ arguments: [value] }) => value === row || value === record).length, 0);
});

test("small observation records keep fresh frozen values without allocating dictionaries", async t => {
  const model = { status: "pending", ["__proto__"]: "own", constructor: -0 };
  const row = Object.freeze({ control: model, record: model, editing: false });
  let snapshots;
  const f = fixture(t, ({ before, after }) => {
    snapshots = [before, before.control, before.record, after, after.control, after.record];
    return before.record.status === "pending" && after.record.status === "done";
  }, undefined, { observe: () => row });
  const plan = f.plan("ok");
  const create = t.mock.method(Object, "create");
  const raw = await f.host.execute(plan, f.signal);
  model.status = "done";
  assert.equal(await f.host.verify(raw, plan, f.signal), true);
  create.mock.restore();
  model.status = "later";
  assert.equal(new Set(snapshots).size, 6);
  for (const [i, value] of snapshots.entries()) {
    assert.equal(Object.getPrototypeOf(value), null);
    assert.ok(Object.isFrozen(value));
    if (i % 3 === 0) continue;
    assert.equal(value.status, i < 3 ? "pending" : "done");
    assert.equal(value.__proto__, "own");
    assert.equal(value.constructor, -0);
  }
  assert.equal(Object.getPrototypeOf(model), Object.prototype);
  const dictionaries = create.mock.calls.filter(call => call.arguments[0] === null && snapshots.includes(call.result));
  assert.equal(dictionaries.length, 0);
});

test("a changing observation layout falls back without reusing a key or value", async t => {
  const observed = [];
  let visit = 0;
  const f = fixture(t, ({ before, after }) => {
    observed.push(before, after);
    return true;
  }, undefined, { observe() {
    visit++;
    return { ["item" + visit]: visit };
  } });
  const create = t.mock.method(Object, "create");
  for (let i = 0; i < 2; i++) {
    const plan = f.plan("ok");
    const raw = await f.host.execute(plan, f.signal);
    assert.ok(await f.host.verify(raw, plan, f.signal));
  }
  create.mock.restore();
  assert.equal(visit, 4);
  assert.equal(observed.length, 4);
  for (const [i, value] of observed.entries()) {
    assert.deepEqual(Object.entries(value), [["item" + (i + 1), i + 1]]);
    assert.equal(Object.getPrototypeOf(value), null);
    assert.ok(Object.isFrozen(value));
  }
  const dictionaries = create.mock.calls.filter(call => call.arguments[0] === null && observed.includes(call.result));
  assert.equal(dictionaries.length, 3);
});

test("observation keys reject symbols, hidden fields and accessors before admission", async t => {
  let record, getters = 0, grants = 0;
  const f = fixture(t, undefined, undefined, {
    observe: () => ({ record }),
    grants() { grants++; return ["test.write"]; },
  });
  for (record of [
    { status: "done", [Symbol()]: true },
    Object.defineProperty({ status: "done" }, "extra", { value: 1 }),
    { get status() { getters++; return "done"; } },
    Object.defineProperty({}, "status", { enumerable: true, get: undefined }),
    new Proxy({ status: "done", [Symbol()]: true }, {}),
  ]) {
    await assert.rejects(f.host.execute(f.plan("ok"), f.signal), /invalid_agent_record/);
  }
  assert.equal(getters, 0);
  assert.equal(grants, 0);
  assert.equal(f.checks(), 0);
});

test("matching field names cannot admit an accessor on the independent read", async t => {
  const record = { status: "pending" };
  const f = fixture(t, undefined, undefined, { observe: () => ({ record }) });
  const plan = f.plan("ok");
  const raw = await f.host.execute(plan, f.signal);
  let reads = 0;
  Object.defineProperty(record, "status", { enumerable: true, get() { reads++; return "done"; } });
  await assert.rejects(f.host.verify(raw, plan, f.signal), /invalid_agent_record/);
  assert.equal(await f.host.verify(raw, plan, f.signal), false);
  assert.equal(reads, 0);
  assert.equal(f.checks(), 0);
});

test("closing a host fences a verifier awaiting application evidence", async (t) => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const f = fixture(t, async ({ signal }) => {
    entered.resolve(signal);
    await release.promise;
    return true;
  });
  const plan = f.plan("ok");
  const raw = await f.host.execute(plan, f.signal);
  const pending = f.host.verify(raw, plan, f.signal);
  const signal = await entered.promise;
  try {
    await assert.rejects(f.host.execute(plan, f.signal), /operation_host_busy/);
    f.host.close();
    assert.equal(signal.aborted, true);
  } finally { release.resolve(); }
  assert.equal(await pending, false);
});

for (const interruptedBy of ["cancel", "close"]) {
  test(`the second observation can ${interruptedBy} before application verification`, async t => {
    const controller = new AbortController();
    let observations = 0;
    const f = fixture(t, undefined, undefined, {
      observe() {
        if (++observations === 2) {
          if (interruptedBy === "cancel") controller.abort();
          else f.host.close();
        }
        return "current";
      },
    });
    const plan = f.plan("ok");
    const raw = await f.host.execute(plan, controller.signal);
    assert.equal(await f.host.verify(raw, plan, controller.signal), false);
    assert.equal(await f.host.verify(raw, plan, controller.signal), false);
    assert.equal(observations, 2);
    assert.equal(f.checks(), 0);
  });

  test(`a before observation can ${interruptedBy} without entering grant policy`, async (t) => {
    const controller = new AbortController();
    let interrupt = true, grantReads = 0;
    const f = fixture(t, undefined, undefined, {
      observe() {
        if (interrupt) {
          interrupt = false;
          if (interruptedBy === "cancel") controller.abort();
          else f.host.close();
        }
        return "current";
      },
      grants() { grantReads++; return ["test.write"]; },
    });
    const plan = f.plan("ok");
    await assert.rejects(f.host.execute(plan, controller.signal), /operation_host_closed/);
    assert.equal(grantReads, 0);
    assert.equal(f.calls(), 0);
    assert.equal(f.checks(), 0);
    if (interruptedBy === "cancel") {
      const fresh = new AbortController().signal;
      const report = await f.host.execute(plan, fresh);
      assert.equal(await f.host.verify(report, plan, fresh), true);
      assert.equal(grantReads, 1);
    }
  });
}

for (const stage of ["grant", "before", "after"]) {
  test(`a refused async ${stage} callback can reject after the host call finishes`, async (t) => {
    const late = Promise.withResolvers();
    let pending = stage !== "after";
    const f = fixture(t, undefined, undefined, {
      grants: () => pending && stage === "grant" ? late.promise : ["test.write"],
      observe: () => pending && stage !== "grant" ? late.promise : "current",
    });
    const plan = f.plan("ok");
    if (stage === "after") {
      const raw = await f.host.execute(plan, f.signal);
      pending = true;
      await assert.rejects(f.host.verify(raw, plan, f.signal), /invalid_agent_record/);
      assert.equal(await f.host.verify(raw, plan, f.signal), false);
    } else {
      await assert.rejects(f.host.execute(plan, f.signal),
        stage === "grant" ? /operation_invalid_grants/ : /invalid_agent_record/);
    }
    late.reject(new Error("application callback failed later"));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.checks(), 0);
    pending = false;
    assert.equal(await f.host.verify(await f.host.execute(plan, f.signal), plan, f.signal), true);
  });
}

test("v4 refuses rounded numeric tokens before dispatch and before admitting a report", async (t) => {
  const peer = `
    import { createInterface } from "node:readline";
    const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
    const { scope, arguments: { field, token } } = JSON.parse((await lines.next()).value);
    const output = (line) => process.stdout.write(line + "\\n");
    const substitute = (record) => JSON.stringify(record).replace('"NUMERIC_TOKEN"', token);
    let effects = 0;
    if (field === "request_id") {
      output(substitute({ agent_worker_version: 4, kind: "request", challenge: "a".repeat(64),
        request: { ...scope, transport_version: 1, request_id: "NUMERIC_TOKEN", budget_ms: 5000,
          operation: "test.touch", arguments: {} } }));
      if ((await lines.next()).done) process.exit(1);
      effects++;
    }
    const report = { schema_version: 1, kind: "operation_task_run", profile: "javascript.operations",
      result: { type: "none", value: null }, effects, fuel_remaining: 9999 };
    if (field !== "request_id") report[field] = "NUMERIC_TOKEN";
    output(JSON.stringify({ agent_worker_version: 4, kind: "report", report_json: substitute(report) }));
    process.stdin.destroy();
  `;
  let calls = 0;
  const host = createNodeOperationHost({ executable: process.execPath,
    args: ["--input-type=module", "-e", peer, "--"], registry: createOperationRegistry([
      { name: "test.touch", parameters: {}, result: "none", capability: "test.write",
        handle() { calls++; return null; } },
    ]), grants: () => ["test.write"], verify: () => true });
  t.after(() => host.close());
  for (const [field, token] of [
    ["request_id", "1.0000000000000000001"],
    ["effects", "1e-999"],
    ["fuel_remaining", "9999.0000000000001"],
    ["schema_version", "1e0"],
  ]) {
    const plan = { source: "test numeric metadata", summary: field, arguments: { field, token }, inputMode: "named_strings" };
    await assert.rejects(host.execute(plan, new AbortController().signal), /node_worker_invalid_json/);
  }
  assert.equal(calls, 0);
});
