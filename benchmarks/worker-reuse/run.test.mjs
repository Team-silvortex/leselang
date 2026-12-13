import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { runtimePaths } from "../../scripts/consumer-observations.mjs";

const tasks = ["read_stock", "reserve_stock"];
const pairs = 100;
function sample() {
  const raw = {};
  for (const [index, task] of tasks.entries()) {
    raw[task] = {};
    for (const phase of ["cold", "sustained"]) {
      raw[task][phase] = Array.from({ length: pairs }, (_, pair) => {
        const start = phase === "cold" || pair % 64 === 0;
        return { pair, first: (pair + index) % 2 ? "sequential" : "default",
          default_ns: 100, sequential_ns: start ? 120 : 10, default_spawns: 1, sequential_spawns: Number(start) };
      });
    }
  }
  return raw;
}

test("sustained includes rotation costs even when they fall outside p95", async () => {
  const { summarize } = await import("./run.mjs");
  const { cold, sustained, reused } = summarize(sample(), pairs).reserve_stock;
  assert.equal(cold.sequential_ns.p50, 120);
  assert.equal(cold.paired_change_pct, 20);
  assert.equal(sustained.sequential_ns.mean, 12.2);
  assert.equal(sustained.sequential_ns.p95, 10);
  assert.equal(sustained.sequential_spawns, 2);
  assert.equal(reused.pairs, 98);
  assert.equal(reused.sequential_ns.mean, 10);
  assert.equal(reused.paired_change_pct, -90);
});

test("a missing rotation, silent fallback, timing gap or swapped order fails verification", async () => {
  const { summarize } = await import("./run.mjs");
  for (const mutate of [
    rows => rows[64].sequential_spawns = 0, rows => rows[12].sequential_spawns = 1,
    rows => rows[0].default_spawns = 0, rows => rows[0].default_ns = 0,
    rows => rows[2].first = "sequential", rows => rows.pop(),
  ]) {
    const raw = sample();
    mutate(raw.read_stock.sustained);
    assert.throws(() => summarize(raw, pairs));
  }
});

test("archive preserves raw pairs and rejects corrupted timings or statistics", async () => {
  const { archive, verify } = await import("./run.mjs");
  const raw = sample();
  const { summary, compressed } = archive(raw, { configuration: { pairs } });
  assert.deepEqual(verify(summary, compressed), raw);
  assert.throws(() => verify(summary, compressed.subarray(1)));
  summary.results.read_stock.sustained.sequential_spawns++;
  assert.throws(() => verify(summary, compressed));
});

test("the verifier fails on missing archives instead of starting a new run", () => {
  const run = (...args) => spawnSync(process.execPath, ["benchmarks/worker-reuse/run.mjs", "--verify", ...args],
    { encoding: "utf8" });
  assert.match(run().stderr, /Usage:/);
  assert.match(run("benchmarks/worker-reuse").stderr, /ENOENT.*summary\.json/);
});

test("the generated stock tasks reuse only sustained workers after discarding warmups", async () => {
  const { measure } = await import("./measure.mjs");
  const samples = await measure(runtimePaths().worker, 2, 1);
  for (const [i, task] of tasks.entries()) {
    const { cold, sustained } = samples[task];
    assert.deepEqual(cold.map(r => r.sequential_spawns), [1, 1]);
    assert.deepEqual(sustained.map(r => r.sequential_spawns), [1, 0]);
    for (const phase of [cold, sustained]) {
      assert.deepEqual(phase.map(r => r.first), i ? ["sequential", "default"] : ["default", "sequential"]);
      assert.deepEqual(phase.map(r => r.pair), [0, 1]);
      assert.ok(phase.every(row => row.default_spawns === 1 && row.default_ns > 0 && row.sequential_ns > 0));
    }
  }
});
