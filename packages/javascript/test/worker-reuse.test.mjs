import assert from "node:assert/strict";
import { channel } from "node:diagnostics_channel";
import { syncBuiltinESMExports } from "node:module";
import timers from "node:timers";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createNodeOperationHost } from "../dist/node/index.js";
import * as transport from "../dist/node/transport.js";
import { createOperationRegistry } from "../dist/operations/index.js";

const peer = fileURLToPath(new URL("./fixtures/sequential-worker.mjs", import.meta.url));
function fixture(t, mode = "ok", overrides = {}) {
  let writes = 0;
  const host = createNodeOperationHost({
    executable: process.execPath, args: [peer, mode], timeoutMs: 2500,
    profile: "lese.operations", workerReuse: "sequential-v1",
    registry: createOperationRegistry([{ name: "app.write", parameters: {}, result: "integer",
      capability: "app.write", handle: (_, context) => context.commit(() => BigInt(++writes)) }]),
    grants: () => ["app.write"], verify: () => true, ...overrides,
  });
  t.after(() => host.close());
  const run = async (source = "read") => {
    const plan = { source, summary: "Test", arguments: {} }, signal = new AbortController().signal;
    const raw = await host.execute(plan, signal);
    assert.equal(await host.verify(raw, plan, signal), true);
    return Number(JSON.parse(raw).result.value);
  };
  return { host, run, writes: () => writes };
}

test("the exchange benchmark marks only request decoding, dispatch and reply submission", async t => {
  const marks = [];
  const { run, writes } = fixture(t, "ok", { workerReuse: "sequential-v2", [transport.exchangeProbe]: marks });
  assert.equal(await run(), 1);
  assert.deepEqual(marks, [], "ready and report frames are outside an Effect");
  await assert.rejects(run("drop"), /node_worker_/);
  assert.equal(writes(), 1);
  assert.equal(marks.length, 1);
  const [request] = marks;
  assert.deepEqual(Object.keys(request), ["decode", "decoded", "dispatch", "encode", "encoded", "write"]);
  const stamps = Object.values(request);
  assert.ok(stamps.every((n, i) => typeof n === "bigint" && n > 0n && (!i || n >= stamps[i - 1])));
  assert.equal(await run(), 1);
  assert.deepEqual(marks, [], "the next task cannot inherit timing evidence from a failed task");
});

test("private report clocks bracket a single sequential admission and discard failed attempts", async t => {
  const marks = Object.assign([], { report: [] });
  const { run, writes } = fixture(t, "ok", { [transport.exchangeProbe]: marks });
  const start = process.hrtime.bigint();
  assert.equal(await run(), 1);
  assert.equal(marks.report.length, 9);
  const end = process.hrtime.bigint();
  assert.ok(marks.report.every((at, i) => typeof at === "bigint" && at <= end &&
    at >= (i ? marks.report[i - 1] : start)));
  await assert.rejects(run("malformed"), /node_worker_invalid_frame/);
  assert.deepEqual(marks.report, []);
  await assert.rejects(run("drop"), /node_worker_/);
  assert.deepEqual(marks.report, []);
  assert.equal(writes(), 1);
  assert.equal(await run(), 1);
  assert.equal(marks.report.length, 9);
  assert.ok(marks.report[0] >= end);
  const fresh = fixture(t, "ok", { workerReuse: undefined, [transport.exchangeProbe]: marks });
  marks.report.length = 0;
  assert.equal(await fresh.run(), 1);
  assert.deepEqual(marks.report, []);
});

test("a quiet sequential worker allocates no per-task diagnostic decoder", async t => {
  const { run } = fixture(t);
  const decoder = t.mock.method(globalThis, "TextDecoder");
  assert.equal(await run(), 1);
  assert.equal(await run(), 2);
  assert.equal(decoder.mock.callCount(), 0);
});

test("a resumed worker needs no empty frame buffer for each new task", async t => {
  const { run } = fixture(t);
  assert.equal(await run(), 1);
  const alloc = t.mock.method(Buffer, "alloc");
  try {
    assert.equal(await run(), 2);
    assert.equal(await run(), 3);
  } finally {
    alloc.mock.restore();
  }
  assert.equal(alloc.mock.calls.filter(call => call.arguments[0] === 0).length, 0);
});

test("only an explicit scalar v4 opt-in may reuse a worker, rotating after 64 reports", async t => {
  const fresh = fixture(t, "ok", { workerReuse: undefined });
  assert.deepEqual([await fresh.run(), await fresh.run()], [1, 1]);
  const { run } = fixture(t);
  for (let i = 1; i <= 64; i++) assert.equal(await run(), i);
  assert.equal(await run(), 1);
});

test("one idle callback handles independent deadlines cleared once through rotation", async t => {
  const { run } = fixture(t);
  // Observe real timers without changing delivery or waiting for idle expiry.
  const scheduled = t.mock.method(timers, "setTimeout");
  const cleared = t.mock.method(timers, "clearTimeout");
  try {
    syncBuiltinESMExports();
    for (let i = 1; i <= 64; i++) assert.equal(await run(), i);
    const idle = scheduled.mock.calls.filter(call => call.arguments[1] === 1000);
    assert.equal(idle.length, 63);
    assert.equal(new Set(idle.map(call => call.result)).size, 63);
    assert.equal(new Set(idle.map(call => call.arguments[0])).size, 1);
    const cancellations = cleared.mock.calls.map(call => call.arguments[0]);
    for (const { result } of idle) {
      assert.equal(cancellations.filter(handle => handle === result).length, 1);
    }
  } finally {
    scheduled.mock.restore();
    cleared.mock.restore();
    syncBuiltinESMExports();
  }
});

test("a reused start goes to stdin as one UTF-8 line with the new scope and challenge", async t => {
  const { host } = fixture(t, "v2", { workerReuse: "sequential-v2" });
  const children = channel("child_process");
  let write;
  const watch = ({ process: child }) => child.once("spawn", () => { write = t.mock.method(child.stdin, "write"); });
  children.subscribe(watch);
  try {
    const plan = { source: "雪🌿", summary: "Test", inputMode: "named_strings", arguments: { label: "first" } };
    const first = new AbortController().signal, second = new AbortController().signal;
    const raw = await host.execute(plan, first);
    assert.equal(await host.verify(raw, plan, first), true);
    plan.arguments.label = "改写";
    const pending = host.execute(plan, second);
    plan.arguments.label = "later";
    // The wire owns the submitted value. The edited plan cannot verify it.
    assert.equal(await host.verify(await pending, plan, second), false);
  } finally {
    children.unsubscribe(watch);
    write?.mock.restore();
  }
  assert.equal(write.mock.callCount(), 2);
  const starts = write.mock.calls.map(({ arguments: [line, encoding] }) => {
    assert.equal(typeof line, "string");
    assert.equal(encoding, "utf8");
    assert.equal(line.indexOf("\n"), line.length - 1);
    return JSON.parse(line);
  });
  assert.deepEqual(starts.map(start => start.source), ["雪🌿", "雪🌿"]);
  assert.deepEqual(starts.map(start => start.arguments), [{ label: "first" }, { label: "改写" }]);
  assert.notEqual(starts[0].scope.session, starts[1].scope.session);
  assert.notEqual(starts[0].start_challenge, starts[1].start_challenge);
});

test("sequential-v2 requires its own handshake and keeps compilation outside the operation report", async t => {
  const options = { workerReuse: "sequential-v2" };
  const { run } = fixture(t, "v2", options);
  assert.deepEqual([await run(), await run()], [1, 2]);
  for (const mode of ["previous", "future"]) {
    await assert.rejects(fixture(t, mode, options).run(), /node_worker_missing_ready/);
  }
  for (const profile of [undefined, "javascript.operations"]) {
    assert.throws(() => fixture(t, "ok", { ...options, profile }), /operation_invalid_host_options/);
  }
});

test("sequential-v2 retires malformed reports and cannot claim reuse on a fresh worker", async t => {
  const { run } = fixture(t, "v2", { workerReuse: "sequential-v2" });
  await assert.rejects(run("cold-reuse"), /node_worker_invalid_frame/);
  for (const source of ["missing-compilation", "invalid-compilation", "stale", "replay", "unscoped"]) {
    assert.equal(await run(), 1);
    await assert.rejects(run(source), /node_worker_/, source);
  }
  assert.equal(await run(), 1);
  await assert.rejects(fixture(t).run("extra-compilation"), /node_worker_invalid_frame/);
});

test("unsupported reuse options and unsupported workers never fall back to execution", async t => {
  for (const options of [{ workerReuse: true }, { workerReuse: "v2" }, { profile: "javascript.operations" }]) {
    assert.throws(() => fixture(t, "ok", options), /operation_invalid_host_options/);
  }
  for (const mode of ["legacy", "future"]) {
    await assert.rejects(fixture(t, mode).run(), /node_worker_/);
  }
});

test("old scopes, repeated challenges and incomplete reports retire the process before the next task", async t => {
  const { run } = fixture(t);
  for (const source of ["stale", "replay", "unscoped", "trailing", "malformed"]) {
    assert.equal(await run(), 1);
    await assert.rejects(run(source), /node_worker_/, source);
  }
  assert.equal(await run(), 1);
});

test("sequential runs retire each Effect controller once even when the worker drops a reply", async t => {
  const { run, writes } = fixture(t);
  const abort = t.mock.method(AbortController.prototype, "abort");
  assert.equal(await run(), 1);
  assert.equal(await run(), 2);
  await assert.rejects(run("drop"), /node_worker_/);
  assert.equal(await run(), 1);
  assert.equal(writes(), 1);
  const controllers = abort.mock.calls.map(call => call.this);
  assert.equal(new Set(controllers).size, 4);
  assert.equal(controllers.length, 4);
});

test("a worker lost after a write cannot replay the request or complete a later run", async t => {
  const { run, writes } = fixture(t);
  assert.equal(await run(), 1);
  await assert.rejects(run("drop"), /node_worker_/);
  assert.equal(writes(), 1);
  assert.equal(await run(), 1);
  assert.equal(writes(), 1);
});

test("a reused child has a new deadline and cannot queue a concurrent call", { timeout: 10_000 }, async t => {
  const { run } = fixture(t, "ok", { timeoutMs: 1500 });
  assert.equal(await run(), 1);
  const stalled = run("stall");
  await assert.rejects(run(), /operation_host_busy/);
  await assert.rejects(stalled, /node_worker_deadline/);
  assert.equal(await run(), 1);
});
