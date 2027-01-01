// Offline analysis of four paired worker or SDK comparisons in each sequential mode.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { distribution } from "../registered-gui-stats.mjs";
import { pairedOrder } from "./order.mjs";
import { verify } from "./run.mjs";

const runs = ["trial", "reverse", "repeat", "reverse-repeat"];
const seed = 0x4c455345;

// Sort once per arm. Walking down the upper tail by block multiplicity gives
// the nearest-rank p95 without sorting thousands of resampled arrays.
function interval(rows, resamples) {
  const weights = new Uint8Array(64);
  function quantile(arm) {
    const sorted = rows.toSorted((a, b) => b[arm] - a[arm]);
    return () => {
      let skip = rows.length - Math.ceil(0.95 * rows.length);
      for (const row of sorted) {
        skip -= weights[row.block];
        if (skip < 0) return row[arm];
      }
      assert.fail("incomplete process blocks");
    };
  }
  const before = quantile("before"), after = quantile("after");
  let state = seed;
  const deltas = Array.from({ length: resamples }, () => {
    weights.fill(0);
    // Draw 16 matched lifetimes with replacement in each of four trials.
    // Both arms and every call in a lifetime receive the same weight.
    for (let start = 0; start < 64; start += 16) {
      for (let i = 0; i < 16; i++) {
        state ^= state << 13;
        state ^= state >>> 17;
        state ^= state << 5;
        weights[start + (state >>> 28)]++;
      }
    }
    return after() - before();
  }).sort((a, b) => a - b);
  return [0.025, 0.975].map(p => deltas[Math.ceil(p * resamples) - 1]);
}

function summarize(rows, resamples) {
  const before_ns = distribution(rows.map(r => r.before));
  const after_ns = distribution(rows.map(r => r.after));
  return { pairs: rows.length, before_ns, after_ns,
    paired_change_pct: distribution(rows.map(r => 100 * (r.after - r.before) / r.before)).p50,
    p95_delta_ns: after_ns.p95 - before_ns.p95, p95_delta_ci95_ns: interval(rows, resamples) };
}

// The verified runs contain complete 64-call lifetimes. Two calls apart
// keeps the same arm first, even when a trial swaps the executables.
function comparePosition(rows, reused, call, reference) {
  const samples = [], controls = [];
  for (let start = 0; start < rows.length; start += 64) {
    const row = rows[start + call - 1], control = rows[start + reference - 1];
    assert.ok(row.block === control.block && row.first === control.first && !row.launch && !control.launch);
    samples.push(row);
    controls.push(control);
  }
  function arm(key) {
    const values = samples.map(row => row[key]);
    const deltas = values.map((ns, i) => ns - controls[i][key]);
    return {
      p50_ns: distribution(values).p50,
      reference_p50_ns: distribution(controls.map(row => row[key])).p50,
      paired_delta_p50_ns: distribution(deltas).p50,
      slower: deltas.filter(ns => ns > 0).length,
      at_or_above_p95: values.filter(ns => ns >= reused[key + "_ns"].p95).length,
    };
  }
  return { call, reference, lifetimes: samples.length, before: arm("before"), after: arm("after") };
}

function byFirst(rows) {
  const order = {};
  for (const arm of ["before", "after"]) {
    const half = rows.filter(r => r.first === arm);
    order[arm + "_first"] = { pairs: half.length, before_p95_ns: distribution(half.map(r => r.before)).p95,
      after_p95_ns: distribution(half.map(r => r.after)).p95 };
  }
  return order;
}

function readOrder(rows) {
  const counts = () => ({ prev_slow: 0, both_slow: 0, prev_fast: 0, only_next_slow: 0 });
  const adjacent = { threshold_ns: 300000, same_worker: counts(), other_worker: counts() };
  let prev;
  for (const row of rows) {
    for (const arm of [row.first, row.first === "before" ? "after" : "before"]) {
      const slow = row[arm] >= adjacent.threshold_ns;
      if (prev?.block === row.block) {
        const c = prev.arm === arm ? adjacent.same_worker : adjacent.other_worker;
        c[prev.slow ? "prev_slow" : "prev_fast"]++;
        if (slow) c[prev.slow ? "both_slow" : "only_next_slow"]++;
      }
      prev = { block: row.block, arm, slow };
    }
  }
  return { order: byFirst(rows), adjacent };
}

function phase(index) {
  const slot = index % 64;
  return slot === 0 ? "launch" : slot === 1 ? "first_reuse" : slot === 63 ? "retirement" : "steady";
}

// Keep all 64 blocks in each estimate, with an equal number of calls
// per block. The first and last calls can overlap a different worker.
function lifecycle(rows, resamples) {
  const groups = { launch: [], first_reuse: [], steady: [], retirement: [] };
  for (const [i, row] of rows.entries()) groups[phase(i)].push(row);
  return Object.fromEntries(Object.entries(groups).map(([phase, calls]) =>
    [phase, { ...summarize(calls, resamples), order: byFirst(calls) }]));
}

// Rank actual sums. A slow launch and a slow last call can belong to
// different children. Neither invocation includes waiting for child close.
function lifetimeSums(rows, resamples) {
  const blocks = Map.groupBy(rows, row => row.block);
  const sums = Array.from(blocks, ([block, calls]) => {
    assert.equal(calls.length, 64);
    const total = arm => calls.reduce((sum, row) => sum + row[arm], 0);
    return { block, first: calls[0].first, before: total("before"), after: total("after") };
  });
  const stats = summarize(sums, resamples);
  function atP95(arm) {
    const { block } = sums.find(row => row[arm] === stats[arm + "_ns"].p95);
    const times = { launch: 0, first_reuse: 0, steady: 0, retirement: 0 };
    for (const [i, row] of blocks.get(block).entries()) times[phase(i)] += row[arm];
    return times;
  }
  return { ...stats, order: byFirst(sums), p95_phases_ns: { before: atP95("before"), after: atP95("after") } };
}

// Argument order is fixed for a trial. The caller going first changes
// within it. Keep the baseline on the same side for both directions.
function splitOrder(rows) {
  const steady = rows.filter((_, i) => phase(i) === "steady");
  const threshold = distribution(steady.map(r => r.before)).p95;
  function describe(group) {
    const a = distribution(group.map(r => r.before)).p95;
    const b = distribution(group.map(r => r.after)).p95;
    let before_only = 0, after_only = 0, both = 0;
    for (const row of group) {
      if (row.before > threshold && row.after > threshold) both++;
      else if (row.before > threshold) before_only++;
      else if (row.after > threshold) after_only++;
    }
    return { pairs: group.length, before_p95_ns: a, after_p95_ns: b, p95_delta_ns: b - a,
      before_only, after_only, both };
  }
  const sets = [...Map.groupBy(steady, r => r.set).values()].map(describe);
  return { pooled: describe(steady), forward: describe(steady.filter(r => !r.reverse)),
    reverse: describe(steady.filter(r => r.reverse)), sets };
}

function readComparison(directories, load, describe) {
  const result = { v1: {}, v2: {} };
  const seen = new Set();
  for (const version of ["v1", "v2"]) {
    const trials = directories.flatMap(directory => runs.map(name => {
      const read = file => load(join(directory, version + "-" + name, file));
      const summary = JSON.parse(read("summary.json"));
      const sdk = ["sdk", "sdk-v2"].includes(summary.configuration.comparison);
      const comparison = (sdk ? "sdk" : "workers") + (version === "v1" ? "" : "-v2");
      const order = summary.configuration.order === pairedOrder ? { order: pairedOrder } : {};
      assert.deepEqual(summary.configuration, { pairs: 1024, warmup: 128, comparison, ...order });
      assert.ok(!seen.has(summary.samples_sha256), "duplicate sample set");
      seen.add(summary.samples_sha256);
      const arms = name.startsWith("reverse") ? ["after", "before"] : ["before", "after"];
      const suffix = sdk ? "_tgz" : "_worker";
      const { [arms[0] + suffix]: baseline, [arms[1] + suffix]: candidate, ...shared } = summary.sha256;
      for (const hash of [baseline, candidate, sdk ? shared.worker : shared.sdk_js]) assert.match(hash, /^[0-9a-f]{64}$/);
      assert.notEqual(baseline, candidate);
      const identity = { [sdk ? "sdks" : "workers"]: [baseline, candidate],
        shared, machine: summary.machine, revision: summary.driver_checkout, ...order };
      result.identity ??= identity;
      assert.deepEqual(identity, result.identity);
      return { arms, raw: verify(summary, read("samples.json.br")) };
    }));
    for (const task of ["read_stock", "reserve_stock"]) {
      const rows = trials.flatMap(({ arms: [a, b], raw }, t) => raw[task].map(row => ({
        block: 16 * t + Math.floor(row.pair / 64), launch: row.before_spawns,
        reverse: a === "after", set: Math.floor(t / 2),
        before: row[a + "_ns"], after: row[b + "_ns"], first: row.first === a ? "before" : "after",
      })));
      result[version][task] = describe(rows, version, task, result.identity);
    }
  }
  return result;
}

export function analyze(directory, resamples = 2000, load = readFileSync) {
  assert.ok(Number.isSafeInteger(resamples) && resamples > 0 && resamples <= 10000,
    "resamples must be an integer from 1 to 10000");
  const result = readComparison([directory], load, (rows, version, task, identity) => {
    const warm = rows.filter(r => !r.launch);
    const reused = summarize(warm, resamples);
    reused.first_reuse = comparePosition(rows, reused, 2, 4);
    reused.rotation = comparePosition(rows, reused, 64, 62);
    if (version === "v1" && task === "read_stock") Object.assign(reused, readOrder(warm));
    return { sustained: summarize(rows, resamples), reused,
      ...(identity.order && { lifecycle: lifecycle(rows, resamples), lifetime_sums: lifetimeSums(rows, resamples) }) };
  });
  return { directory, resamples, seed, ...result };
}

if (import.meta.main) {
  const dirs = process.argv.slice(2);
  const split = dirs[0] === "--split-order";
  if (split) dirs.shift();
  const resamples = !split && dirs[0] === "--resamples" ? Number(dirs.splice(0, 2)[1]) : undefined;
  if (!dirs.length || dirs.some(dir => dir.startsWith("--"))) {
    throw new Error("Usage: node benchmarks/worker-reuse/tail.mjs [--resamples N | --split-order] ROOT ...");
  }
  if (split) console.log(JSON.stringify({ directories: dirs, ...readComparison(dirs, readFileSync, splitOrder) }));
  else for (const dir of dirs) console.log(JSON.stringify(analyze(dir, resamples)));
}
