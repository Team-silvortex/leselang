import assert from "node:assert/strict";
import { channel } from "node:diagnostics_channel";
import { resolve } from "node:path";
import test from "node:test";
import { Stock } from "../../consumer/javascript/agent/stock.mts";
import { bindOperations } from "../../consumer/javascript/agent/generated/bindings.mjs";
import { commitOnlyRegistries } from "../../packages/javascript/dist/operations/schema.js";

const worker = resolve("target/lean/leselang-agent-worker" + (process.platform === "win32" ? ".exe" : ""));
const subject = () => import("./typescript.mjs");

test("startup pairs run each generated task on separate ordinary and profiled workers", async t => {
  const { measureStartup } = await subject();
  const children = channel("child_process");
  const launches = [];
  const capture = ({ process }) => launches.push(process);
  children.subscribe(capture);
  t.after(() => children.unsubscribe(capture));
  const rows = await measureStartup({ before: worker, after: worker }, 2, 1);
  assert.deepEqual(rows.map(({ pair, task, first }) => [pair, task, first]), [
    [0, "read_stock", "before"], [0, "reserve_stock", "after"],
    [1, "read_stock", "after"], [1, "reserve_stock", "before"],
  ]);
  const plain = [worker, "--serve"], profile = [worker, "--profile-operations=v1", "--serve"];
  assert.deepEqual(launches.map(child => child.spawnargs), Array(6).fill([plain, plain, profile, profile]).flat());
  for (const { before, after } of rows) {
    for (const sample of [before, after]) {
      assert.ok(sample.invoke_ns > 0 && sample.spawn_call_ns > 0);
      assert.ok(sample.startup_ns >= sample.spawn_call_ns && sample.worker_ns >= sample.startup_ns);
    }
  }
});

test("both inventory bindings select the Node host's commit-only dispatch path", async () => {
  const { manualBindings } = await subject();
  for (const bind of [bindOperations, manualBindings]) {
    assert.equal(commitOnlyRegistries.has(bind(new Stock())), true, bind.name);
  }
});

test("manual bindings expose the stock signatures and recheck authority inside the commit", async () => {
  const { manualBindings } = await subject();
  const stock = new Stock();
  const registry = manualBindings(stock);
  assert.deepEqual(registry.describe(), bindOperations(stock).describe());
  const before = stock.snapshot();
  let checks = 0;
  await assert.rejects(registry.dispatch("stock.reserve", { item: "Spare parts" }, {
    signal: new AbortController().signal, allows: () => ++checks === 1,
  }));
  assert.ok(checks > 1);
  assert.deepEqual(stock.snapshot(), before);
});

test("the real worker checks both inventory tasks in both orders, excluding warmup", async () => {
  const { measureTypeScript } = await subject();
  const rows = await measureTypeScript(worker, 2, 1, 8);
  assert.equal(rows.length, 4);
  for (const task of ["read_stock", "reserve_stock"]) {
    const pairs = rows.filter(row => row.task === task);
    assert.deepEqual(pairs.map(row => row.pair), [0, 1]);
    assert.deepEqual(pairs.map(row => row.first), task === "read_stock" ? ["manual", "generated"] : ["generated", "manual"]);
    for (const pair of pairs) {
      for (const half of [pair.manual, pair.generated]) {
        assert.ok(half.setup_ns >= half.registry_ns && half.registry_ns > 0);
        assert.ok(half.registry_batch_ns > 0);
        assert.ok(half.invoke_ns >= half.verify_ns && half.verify_ns >= 0);
        assert.ok(half.discover_ns >= 0);
        assert.ok(half.worker_ns >= half.startup_ns && half.startup_ns > 0);
        assert.ok(half.startup_ns >= half.spawn_call_ns);
        assert.ok(half.exchange_ns >= half.handler_ns && half.handler_ns >= half.dispatch_ns);
        assert.ok(half.compile_ns > 0 && half.vm_local_ns > 0);
        assert.ok(half.shutdown_ns >= 0 && half.probe_verify_ns >= 0);
      }
    }
  }
});
