import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createNodeOperationHost } from "../dist/node/index.js";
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
  return { run, writes: () => writes };
}

test("only an explicit scalar v4 opt-in may reuse a worker, rotating after 64 reports", async t => {
  const fresh = fixture(t, "ok", { workerReuse: undefined });
  assert.deepEqual([await fresh.run(), await fresh.run()], [1, 1]);
  const { run } = fixture(t);
  for (let i = 1; i <= 64; i++) assert.equal(await run(), i);
  assert.equal(await run(), 1);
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
