import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { createCommitOnlyRegistry, createOperationRegistry, defineOperation, readOperationValue } from "../dist/operations/index.js";

const grant = (allows = () => true) => ({ signal: new AbortController().signal, allows });
const definition = (overrides = {}) => defineOperation({
  name: "batch.reserve", parameters: { quantity: "integer" }, result: "integer", capability: "batch.write",
  handle: ({ quantity }) => quantity, ...overrides,
});

test("ordinary registry creation still accepts batches via Array.map without interpreting the index", async () => {
  const signals = [];
  const operations = [definition({ handle: ({ quantity }, context) => {
    signals.push(context.signal);
    return quantity;
  } })];
  const authority = grant();
  for (const registry of [operations, operations].map(createOperationRegistry)) {
    assert.equal(await registry.dispatch("batch.reserve", { quantity: "1" }, authority), "1");
  }
  assert.deepEqual(signals, [authority.signal, authority.signal]);
});

test("commit-only handlers receive a closed-over gate without a signal and still require live authority", async () => {
  let context, writes = 0;
  const operation = definition({ handle({ quantity }, current) {
    context = current;
    return current.commit(() => { writes++; return quantity; });
  } });
  const registry = createCommitOnlyRegistry([operation]);
  const run = authority => registry.dispatch("batch.reserve", { quantity: "1" }, authority);
  assert.equal(await run(grant()), "1");
  assert.deepEqual(Reflect.ownKeys(context), ["commit"]);
  assert.ok(Object.isFrozen(context));
  assert.throws(() => context.commit(() => writes++), /operation_scope_closed/);
  let checks = 0;
  await assert.rejects(run(grant(() => ++checks === 1)), /permission_denied/);
  await assert.rejects(run({ signal: AbortSignal.abort(), allows: () => true }), /scope_closed/);
  assert.equal(writes, 1);
});

test("discovery owns public schemas independently of grants and handler identities", async () => {
  let called = 0;
  const def = definition({ handle({ quantity }) { called++; return quantity; } });
  const registry = createOperationRegistry([def]);
  def.capability = "other.write"; def.parameters.quantity = "string"; def.handle = () => assert.fail();
  const [schema] = registry.describe();
  assert.equal(schema.capability, "batch.write");
  assert.equal(schema.parameters.quantity, "integer");
  assert.equal(Object.hasOwn(schema, "handle"), false);
  assert.ok([schema, schema.parameters, registry.describe()].every(Object.isFrozen));
  await assert.rejects(registry.dispatch("batch.reserve", { quantity: "7" }, grant(() => false)), /permission_denied/);
  assert.equal(called, 0);
  const huge = "18446744073709551615";
  assert.equal(await registry.dispatch("batch.reserve", { quantity: huge }, grant((cap) => cap === "batch.write")), huge);
  assert.equal(called, 1);
});

test("zero and single parameter Effects each own one fresh argument record", async t => {
  const seen = [];
  const operation = parameters => definition({ parameters, handle(args) {
    seen.push(args);
    return args.quantity ?? 0n;
  } });
  const registry = createOperationRegistry([operation({ quantity: "integer" })]);
  const empty = createCommitOnlyRegistry([operation({})]);
  const authority = grant();
  const input = Object.freeze({ quantity: "9007199254740999" });
  const create = t.mock.method(Object, "create");
  const calls = [empty, registry, empty, registry].map(current =>
    current.dispatch("batch.reserve", current === empty ? {} : input, authority));
  const records = create.mock.calls.filter(call => call.arguments[0] === null).map(call => call.result);
  create.mock.restore();
  assert.deepEqual(await Promise.all(calls), ["0", input.quantity, "0", input.quantity]);
  assert.equal(input.quantity, "9007199254740999");
  assert.equal(new Set(seen).size, 4);
  assert.ok(seen.every(args => Object.isFrozen(args) && Object.getPrototypeOf(args) === null));
  assert.equal(records.length, 4);
  seen.forEach((args, i) => assert.equal(args, records[i]));
});

test("dispatch preserves declared parameter order and takes fresh values on every call", async () => {
  const seen = [];
  const parameters = { quantity: "integer", label: "string" };
  const registry = createOperationRegistry([definition({ parameters, handle(args) {
    seen.push(args);
    return args.quantity;
  } })]);
  delete parameters.label;
  const input = { label: "备件", quantity: "3" };
  assert.equal(await registry.dispatch("batch.reserve", input, grant()), "3");
  input.quantity = "7";
  assert.equal(await registry.dispatch("batch.reserve", input, grant()), "7");
  await assert.rejects(registry.dispatch("batch.reserve", { quantity: "2" }, grant()));
  assert.deepEqual(seen.map(Object.entries), [
    [["quantity", 3n], ["label", "备件"]],
    [["quantity", 7n], ["label", "备件"]],
  ]);
});

test("schema admission rejects unreadable declarations, duplicates, reserved names and excessive arity", () => {
  let reads = 0;
  const getter = { get quantity() { reads++; return "integer"; } };
  const fnGetter = Object.defineProperty(definition(), "handle", { get() { reads++; } });
  for (const declarations of [[], [definition(), definition()], [fnGetter], [definition({ parameters: getter })],
    [definition({ parameters: Object.fromEntries(Array.from({ length: 9 }, (_, i) => ["a" + i, "boolean"])) })],
    [definition({ name: "batch" })], [definition({ capability: "batch._lese_write" })],
    [definition({ parameters: { body: "string" } })], [definition({ result: "auto" })],
    Array.from({ length: 33 }, (_, i) => definition({ name: "task.op" + i }))]) {
    assert.throws(() => createOperationRegistry(declarations));
  }
  assert.equal(reads, 0);
});

test("invalid wire scalar never reaches handler, async results must match the declared type", async () => {
  let calls = 0, reads = 0;
  const registry = createOperationRegistry([definition({ async handle() { calls++; return 1; } })]);
  for (const input of [{}, { quantity: "1", extra: false }, { get quantity() { reads++; } },
    ...[1, 1n, "-1", "1.0", "01", "18446744073709551616"].map((quantity) => ({ quantity }))]) {
    await assert.rejects(registry.dispatch("batch.reserve", input, grant()));
  }
  await assert.rejects(registry.dispatch("batch.cancel", { quantity: "1" }, grant()), /unknown_operation/);
  assert.equal(calls, 0);
  assert.equal(reads, 0);
  await assert.rejects(registry.dispatch("batch.reserve", { quantity: "1" }, grant()), /invalid_operation_integer/);
  assert.equal(calls, 1);
});

test("strings, optional values and lists retain types and UTF-8 limits without invoking getters", async () => {
  const words = ["one", "二"];
  let reads = 0;
  const a = [];
  Object.defineProperty(a, 0, { enumerable: true, get() { reads++; } });
  const thenable = { get then() { reads++; } };
  assert.equal(readOperationValue("none", null), null);
  assert.equal(readOperationValue("optional_string", null), null);
  assert.equal(readOperationValue("optional_string", ""), "");
  assert.equal(readOperationValue("string", "x".repeat(4096)).length, 4096);
  assert.equal(readOperationValue("boolean", false), false);
  assert.throws(() => readOperationValue("string", "\ud800"));
  assert.throws(() => readOperationValue("string_list", ["文".repeat(1000), "文".repeat(1000)]));
  assert.throws(() => readOperationValue("string_list", new Array(65).fill("")));
  assert.throws(() => readOperationValue("string_list", a));
  const copied = readOperationValue("string_list", words);
  words[0] = "replaced";
  assert.ok(Object.isFrozen(copied));
  assert.deepEqual(copied, ["one", "二"]);
  const registry = createOperationRegistry([definition({ result: "string", handle: () => thenable })]);
  await assert.rejects(registry.dispatch("batch.reserve", { quantity: "1" }, grant()));
  assert.equal(reads, 0);
});

for (const retire of ["deny", "abort"]) {
  test(`a handler held across an await cannot commit after ${retire}`, async () => {
    const controller = new AbortController();
    let allowed = true, writes = 0, wake;
    const held = new Promise((resolve) => { wake = resolve; });
    const registry = createOperationRegistry([definition({ async handle({ quantity }, ctx) {
      ctx.commit(() => writes++);
      await held;
      return ctx.commit(() => { writes++; return quantity; });
    } })]);
    const result = registry.dispatch("batch.reserve", { quantity: "7" }, { signal: controller.signal, allows: () => allowed });
    assert.equal(writes, 1);
    if (retire === "deny") allowed = false;
    else controller.abort();
    wake();
    await assert.rejects(result, /permission_denied|scope_closed/);
    assert.equal(writes, 1);
  });
}

test("settled handlers lose commit authority, including microtasks queued by synchronous handlers", async () => {
  let writes = 0, check;
  const registry = createOperationRegistry([definition({ handle({ quantity }, ctx) {
    ctx.commit(() => writes++);
    check = Promise.resolve().then(() => assert.throws(() => ctx.commit(() => writes++), /scope_closed/));
    return quantity;
  } })]);
  assert.equal(await registry.dispatch("batch.reserve", { quantity: "1" }, grant()), "1");
  await check;
  assert.equal(writes, 1);
});

test("an interruption during a live policy check closes the pending commit even if caught", async () => {
  let handler, writes = 0;
  const registry = createOperationRegistry([definition({ handle({ quantity }, context) {
    handler = context;
    return context.commit(() => { writes++; return quantity; });
  } })]);
  const policy = grant(() => {
    if (handler) assert.throws(() => handler.interrupt("context_changed"), /operation_interrupted/);
    return true;
  });
  await assert.rejects(registry.dispatch("batch.reserve", { quantity: "7" }, policy), /scope_closed/);
  assert.equal(writes, 0);
  assert.throws(() => handler.interrupt("late"), /scope_closed/);
});

test("refused async values from another window settle without leaking a rejection", async () => {
  for (const phase of ["commit", "return"]) {
    const pending = runInNewContext("Promise.withResolvers()");
    let writes = 0;
    const registry = createOperationRegistry([definition({ handle(_args, context) {
      if (phase === "return") return pending.promise;
      return context.commit(() => {
        writes++;
        return pending.promise;
      });
    } })]);
    await assert.rejects(registry.dispatch("batch.reserve", { quantity: "1" }, grant()),
      phase === "return" ? /invalid_operation_integer/ : /operation_async_commit/);
    pending.reject(new Error("late host error"));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(writes, phase === "return" ? 0 : 1);
  }
});

test("malformed authority never invokes a handler and policy exceptions retire an in-flight dispatch", async () => {
  let checks = 0, calls = 0, writes = 0;
  const registry = createOperationRegistry([definition({ handle(args, context) {
    calls++;
    assert.throws(() => context.commit(() => writes++), /policy unavailable/);
    assert.throws(() => context.commit(() => writes++), /scope_closed/);
    return args.quantity;
  } })]);
  for (const authority of [undefined, { allows: () => true }, { signal: {}, allows: () => true }, { signal: grant().signal }]) {
    await assert.rejects(registry.dispatch("batch.reserve", { quantity: "1" }, authority), /invalid_operation_authority/);
  }
  assert.equal(calls, 0);
  await assert.rejects(registry.dispatch("batch.reserve", { quantity: "1" }, grant(() => {
    if (++checks === 2) throw new Error("policy unavailable");
    return true;
  })), /scope_closed/);
  assert.equal(calls, 1);
  assert.equal(writes, 0);
});
