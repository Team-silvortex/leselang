import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

const readStats = () => import("./stats.mjs");
const pairs = 20;

test("startup comparison accepts exactly two worker paths and checks them before launch", () => {
  const run = (...args) => spawnSync(process.execPath, ["benchmarks/inventory/run.mjs", "--compare-workers", ...args],
    { encoding: "utf8" }).stderr;
  assert.match(run("first"), /Usage:/);
  assert.match(run("first", "second", "--sequential-v2"), /Usage:/);
  assert.match(run("missing-worker", "other-worker"), /ENOENT.*missing-worker/);
});

function sample() {
  // Independent generation probes. Each runtime pair has its own order.
  const raw = { generation: {}, rust: [], typescript: [] };
  for (const host of ["rust", "typescript"]) {
    raw.generation[host] = Array.from({ length: pairs }, (_, i) => i + 1);
    for (let pair = 0; pair < pairs; pair++) {
      for (const [index, task] of ["read_stock", "reserve_stock"].entries()) {
        const timings = { setup_ns: 80, discover_ns: 2, invoke_ns: 100, verify_ns: 3, compile_ns: 40 };
        if (host === "typescript") Object.assign(timings, {
          registry_ns: 10, registry_batch_ns: 5, worker_ns: 90, startup_ns: 20, spawn_call_ns: 12, shutdown_ns: 4,
          vm_local_ns: 3, exchange_ns: 16, handler_ns: 9, dispatch_ns: 5, probe_verify_ns: 10,
        });
        raw[host].push({ pair, task, first: (pair + index) % 2 ? "generated" : "manual",
          manual: timings, generated: { ...timings, invoke_ns: pair < 11 ? 102 : 90 } });
      }
    }
  }
  return raw;
}

test("startup uses each worker's wait after spawn and a separate ordinary call", async () => {
  const { summarizeStartup } = await readStats();
  const rows = sample().typescript.map(({ pair, task, first, manual, generated }) => {
    const { registry_batch_ns, ...before } = manual;
    before.worker_ns = 100;
    const after = { ...before, invoke_ns: generated.invoke_ns };
    if (pair === 0) before.spawn_call_ns = 2;
    if (pair === 1) before.startup_ns = 30;
    return { pair, task, first: first === "manual" ? "before" : "after", before, after };
  });
  const read = summarizeStartup(rows, pairs).read_stock;
  assert.deepEqual(read.ready_wait_ns.before, { p50: 8, p95: 18 });
  assert.deepEqual(read.ready_wait_ns.after, { p50: 8, p95: 8 });
  assert.equal(read.invoke_ns.paired_change_pct, 2);
  assert.equal(read.worker_ns.paired_change_pct, 0);
  for (const corrupt of [
    r => r.pop(), r => r[0].first = "after", r => r[1].pair = 1, r => r[1].task = "read_stock",
    r => r[0].after.spawn_call_ns = 21, r => r[0].before.startup_ns = 80,
    r => r[0].after.invoke_ns = 0, r => r[1].after.worker_ns = 90.1,
  ]) {
    const copy = structuredClone(rows);
    corrupt(copy);
    assert.throws(() => summarizeStartup(copy, pairs));
  }
});

test("summaries use per-pair differences and nearest-rank p95", async () => {
  const { summarize } = await readStats();
  const raw = sample();
  const result = summarize(raw, pairs);
  assert.deepEqual(result.rust.generation_ns, { p50: 10.5, p95: 19 });
  const invoke = result.typescript.reserve_stock.invoke_ns;
  assert.deepEqual(invoke.generated, { p50: 102, p95: 102 });
  assert.equal(invoke.paired_delta_ns, 2);
  assert.equal(invoke.faster_pairs, 9);
  assert.equal(invoke.paired_change_pct, 2);
  // Shifting the second half in one pair changes the difference of medians only.
  raw.rust[0].manual.invoke_ns = 15;
  raw.rust[0].generated.invoke_ns = 17;
  assert.equal(summarize(raw, pairs).rust.read_stock.invoke_ns.paired_delta_ns, 2);
});

test("incomplete or unbalanced comparisons and impossible nested timings are refused", async () => {
  const { summarize } = await readStats();
  for (const breakIt of [
    d => d.rust.pop(),
    d => d.typescript[1].task = "read_stock",
    d => d.rust[2].pair = 0,
    d => d.typescript[0].first = "generated",
    d => d.generation.rust.pop(),
    d => d.rust[1].manual.verify_ns = 200,
    d => d.typescript[0].manual.compile_ns = null,
    d => d.typescript[1].generated.compile_ns = 80,
    d => delete d.typescript[0].manual.registry_batch_ns,
    d => d.typescript[0].generated.dispatch_ns = 10,
    d => d.typescript[1].manual.spawn_call_ns = 30,
    d => d.typescript[0].manual.invoke_ns = 0,
    d => d.typescript[0].manual.shutdown_ns = -1,
  ]) {
    const raw = sample();
    breakIt(raw);
    assert.throws(() => summarize(raw, pairs));
  }
});

test("the archive preserves paired samples and detects a modified summary or data", async () => {
  const { archive, verify } = await import("./run.mjs");
  const raw = sample();
  const { summary, compressed } = archive(raw, { configuration: { pairs } });
  assert.deepEqual(verify(summary, compressed), raw);
  const corrupt = Buffer.from(compressed);
  corrupt[0] ^= 1;
  assert.throws(() => verify(summary, corrupt));
  summary.results.typescript.read_stock.invoke_ns.faster_pairs++;
  assert.throws(() => verify(summary, compressed));
});
