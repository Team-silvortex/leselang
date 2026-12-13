import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { channel } from "node:diagnostics_channel";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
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

test("compilation pairs require a local package and allow only the reverse option", () => {
  const run = (...args) => spawnSync(process.execPath, ["benchmarks/worker-reuse/run.mjs", "--compare-compilation", ...args],
    { encoding: "utf8" });
  assert.match(run().stderr, /Usage:/);
  assert.match(run("missing.tgz", "--other").stderr, /Usage:/);
  assert.match(run("missing.tgz").stderr, /ENOENT.*missing\.tgz/);
  assert.match(run("missing.tgz", "--reverse").stderr, /ENOENT.*missing\.tgz/);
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

test("SDK comparisons alternate two sequential hosts with matching spawns", async () => {
  const { measure } = await import("./measure.mjs");
  const { createNodeTaskHost } = await import("../../packages/javascript/dist/node/index.js");
  const generated = await import("../../consumer/javascript/agent/generated/bindings.mjs");
  const calls = [];
  function sdk(name) {
    return { ...generated, createNodeTaskHost(options) {
      assert.equal(options.workerReuse, "sequential-v1");
      calls.push(name);
      return createNodeTaskHost(options);
    } };
  }
  const raw = await measure(runtimePaths().worker, 2, 1, { before: sdk("before"), after: sdk("after") });
  assert.deepEqual(calls, ["before", "after", "before", "after", "after", "before", "after", "before"]);
  for (const [i, task] of tasks.entries()) {
    assert.deepEqual(raw[task].map(r => r.first), i ? ["after", "before"] : ["before", "after"]);
    assert.deepEqual(raw[task].map(r => [r.before_spawns, r.after_spawns]), [[1, 1], [0, 0]]);
  }
});

test("SDK comparisons retain rotation costs and reject unmatched pairs in the archive", async () => {
  const { archive, verify } = await import("./run.mjs");
  const raw = {};
  for (const [i, task] of tasks.entries()) {
    raw[task] = Array.from({ length: pairs }, (_, pair) => {
      const spawn = Number(pair % 64 === 0);
      return { pair, first: (pair + i) % 2 ? "after" : "before", before_spawns: spawn, after_spawns: spawn,
        before_ns: 100 + 1000 * spawn, after_ns: 80 + 1000 * spawn };
    });
  }
  const metadata = { configuration: { pairs, comparison: "sdk" } };
  const { summary, compressed } = archive(raw, metadata);
  assert.deepEqual(verify(summary, compressed), raw);
  const { sustained, reused } = summary.results.read_stock;
  assert.equal(sustained.before_ns.mean, 120);
  assert.equal(sustained.after_ns.mean, 100);
  assert.equal(reused.pairs, 98);
  assert.equal(reused.paired_change_pct, -20);
  for (const change of [{ first: "before" }, { after_spawns: 0 }, { before_spawns: 0 }, { before_ns: 0 }]) {
    const changed = structuredClone(raw);
    Object.assign(changed.reserve_stock[64], change);
    assert.throws(() => archive(changed, metadata));
  }
});

test("compilation archives verify actual hits, matched starts and reversed order", async () => {
  const { archive, verify } = await import("./run.mjs");
  const raw = {};
  for (const [i, task] of tasks.entries()) {
    raw[task] = Array.from({ length: pairs }, (_, pair) => {
      const spawn = Number(pair % 64 === 0);
      return { pair, first: (pair + i) % 2 ? "v1" : "v2", v1_spawns: spawn, v2_spawns: spawn,
        v1_ns: 100 + 1000 * spawn, v2_ns: spawn ? 1100 : 75, compilation: spawn ? "compiled" : "reused" };
    });
  }
  const metadata = { configuration: { pairs, comparison: "compilation", reverse: true } };
  const { summary, compressed } = archive(raw, metadata);
  assert.deepEqual(verify(summary, compressed), raw);
  const { sustained, reused } = summary.results.read_stock;
  assert.deepEqual(sustained.compilation, { compiled: 2, reused: 98 });
  assert.deepEqual(reused.compilation, { compiled: 0, reused: 98 });
  assert.equal(sustained.v1_ns.p50, 100);
  assert.equal(reused.v2_ns.p95, 75);
  assert.equal(reused.paired_change_pct, -25);
  for (const [pair, change] of [[64, { compilation: "reused" }], [1, { compilation: "compiled" }],
    [0, { v1_spawns: 0 }], [1, { v2_spawns: 1 }], [2, { first: "v1" }]]) {
    const changed = structuredClone(raw);
    Object.assign(changed.read_stock[pair], change);
    assert.throws(() => archive(changed, metadata));
  }
  summary.configuration.reverse = false;
  assert.throws(() => verify(summary, compressed));
});

test("compilation pairs observe the real worker after warmup using one SDK and two hosts", async () => {
  const { measure } = await import("./measure.mjs");
  const { createNodeTaskHost } = await import("../../packages/javascript/dist/node/index.js");
  const generated = await import("../../consumer/javascript/agent/generated/bindings.mjs");
  const sdk = { ...generated, createNodeTaskHost };
  for (const reverse of [false, true]) {
    const raw = await measure(runtimePaths().worker, 2, 1, { v1: sdk, v2: sdk }, reverse);
    for (const [i, task] of tasks.entries()) {
      assert.deepEqual(raw[task].map(r => r.first), i === Number(reverse) ? ["v1", "v2"] : ["v2", "v1"]);
      assert.deepEqual(raw[task].map(r => [r.v1_spawns, r.v2_spawns, r.compilation]),
        [[1, 1, "compiled"], [0, 0, "reused"]]);
    }
  }
});

test("alternating compilation pairs switch tasks and grants on one endpoint per mode through rotation", async t => {
  const { measure } = await import("./measure.mjs");
  const { createNodeTaskHost } = await import("../../packages/javascript/dist/node/index.js");
  const generated = await import("../../consumer/javascript/agent/generated/bindings.mjs");
  const timer = t.mock.method(AbortSignal, "timeout");
  const combine = t.mock.method(AbortSignal, "any");
  for (const reverse of [false, true]) {
    const endpoints = [];
    const sdk = { ...generated, createNodeTaskHost(options) {
      const host = createNodeTaskHost(options);
      const calls = [];
      endpoints.push(calls);
      return { ...host, invoke(id, args) {
        calls.push(id);
        assert.deepEqual(options.grants(), id === "read_stock" ? ["stock.read"] : ["stock.write", "stock.read"]);
        return host.invoke(id, args);
      } };
    } };
    const raw = await measure(runtimePaths().worker, 34, 1, { v1: sdk, v2: sdk, alternating: true }, reverse);
    const sequence = Array.from({ length: 68 }, (_, i) => tasks[(i + Number(reverse)) % 2]);
    assert.deepEqual(endpoints.map(row => row.length), [2, 2, 68, 68]);
    // No per-Effect timer or composite. Only verification combines signals.
    assert.equal(timer.mock.callCount(), 0);
    assert.equal(combine.mock.callCount(), endpoints.flat().length);
    combine.mock.resetCalls();
    assert.deepEqual(endpoints.slice(2), [sequence, sequence]);
    for (const [position, id] of sequence.entries()) {
      const row = raw[id][Math.floor(position / 2)];
      assert.equal(row.pair, position);
      assert.equal(row.compilation, "compiled");
      assert.equal(row.v1_spawns, Number(position % 64 === 0));
      assert.equal(row.v2_spawns, row.v1_spawns);
    }
    for (const id of tasks) assert.equal(raw[id].filter(row => row.first === "v1").length, 17);
    const { archive, verify } = await import("./run.mjs");
    const metadata = { configuration: { pairs: 34, comparison: "alternating", reverse } };
    const { summary, compressed } = archive(raw, metadata);
    assert.deepEqual(verify(summary, compressed), raw);
    const first = sequence[0], second = sequence[1];
    assert.deepEqual(summary.results[first].reused.compilation, { compiled: 32, reused: 0 });
    assert.deepEqual(summary.results[second].reused.compilation, { compiled: 34, reused: 0 });
    for (const change of [{ pair: 1 }, { first: raw[first][1].first }, { v2_spawns: 0 }]) {
      const changed = structuredClone(raw);
      Object.assign(changed[first][0], change);
      assert.throws(() => archive(changed, metadata));
    }
    raw[second][2].compilation = "reused";
    assert.throws(() => archive(raw, metadata));
  }
});

test("alternating compilation accepts one installed SDK and optional reverse order", () => {
  const run = (...args) => spawnSync(process.execPath, ["benchmarks/worker-reuse/run.mjs",
    "--compare-alternating", ...args], { encoding: "utf8" });
  assert.match(run().stderr, /Usage:/);
  assert.match(run("missing.tgz", "--other").stderr, /Usage:/);
  assert.match(run("missing.tgz").stderr, /ENOENT.*missing\.tgz/);
  assert.match(run("missing.tgz", "--reverse").stderr, /ENOENT.*missing\.tgz/);
});

test("SDK comparisons accept sequential-v2 only as an explicit option after both packages", () => {
  const run = (...args) => spawnSync(process.execPath, ["benchmarks/worker-reuse/run.mjs",
    "--compare-sdk", "missing.tgz", "other.tgz", ...args], { encoding: "utf8" });
  assert.match(run("--sequential-v2").stderr, /ENOENT.*missing\.tgz/);
  assert.match(run("--other").stderr, /Usage:/);
});

test("worker comparisons take two binaries and only the optional sequential-v2 flag", () => {
  const run = (...args) => spawnSync(process.execPath, ["benchmarks/worker-reuse/run.mjs",
    "--compare-workers", "missing-worker", ...args], { encoding: "utf8" });
  assert.match(run().stderr, /Usage:/);
  assert.match(run("other-worker", "--time-decode").stderr, /Usage:/);
  assert.match(run("other-worker").stderr, /ENOENT.*missing-worker/);
  assert.match(run("other-worker", "--sequential-v2").stderr, /ENOENT.*missing-worker/);
});

test("worker comparisons launch each binary on the same SDK and verify both rotations", async t => {
  const { compareWorkers, verify, archive } = await import("./run.mjs");
  const { sha } = await import("./archive.mjs");
  const { worker } = runtimePaths();
  const dir = mkdtempSync(join(tmpdir(), "lese-worker-pair-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [before, after] = ["before", "after"].map(name => join(dir, name + "-" + basename(worker)));
  for (const path of [before, after]) copyFileSync(worker, path);
  const launches = [];
  const capture = ({ process }) => launches.push(process);
  const children = channel("child_process");
  children.subscribe(capture);
  t.after(() => children.unsubscribe(capture));
  for (const sequentialV2 of [false, true]) {
    launches.length = 0;
    const { summary, compressed } = await compareWorkers(before, after, sequentialV2, 66, 1);
    const raw = verify(summary, compressed);
    assert.equal(summary.configuration.comparison, sequentialV2 ? "workers-v2" : "workers");
    assert.equal(summary.sha256.before_worker, sha(readFileSync(before)));
    assert.equal(summary.sha256.after_worker, sha(readFileSync(after)));
    assert.match(summary.sha256.sdk_js, /^[a-f0-9]{64}$/);
    const version = sequentialV2 ? "v2" : "v1";
    assert.deepEqual(launches.map(p => p.spawnargs),
      [before, after, before, after, before, after, after, before, after, before, after, before]
        .map(path => [path, "--serve-operations=" + version]));
    for (const task of tasks) {
      const { sustained, reused } = summary.results[task];
      assert.equal(reused.pairs, 64);
      for (const arm of ["before", "after"]) {
        assert.equal(sustained[arm + "_spawns"], 2);
        const key = arm + "_compilation";
        assert.deepEqual(sustained[key], sequentialV2 ? { compiled: 2, reused: 64 } : undefined);
        if (sequentialV2) {
          const changed = structuredClone(raw);
          changed[task][64][key] = "reused";
          assert.throws(() => archive(changed, summary));
        }
      }
    }
  }
});

test("SDK comparisons in sequential-v2 record and verify both real compilation statuses across rotation", async () => {
  const { measure } = await import("./measure.mjs");
  const { archive, verify } = await import("./run.mjs");
  const { createNodeTaskHost } = await import("../../packages/javascript/dist/node/index.js");
  const generated = await import("../../consumer/javascript/agent/generated/bindings.mjs");
  const sdk = { ...generated, createNodeTaskHost(options) {
    assert.equal(options.workerReuse, "sequential-v2");
    return createNodeTaskHost(options);
  } };
  const raw = await measure(runtimePaths().worker, 66, 1, { before: sdk, after: sdk, sequentialV2: true });
  const metadata = { configuration: { pairs: 66, comparison: "sdk-v2" } };
  const { summary, compressed } = archive(raw, metadata);
  assert.deepEqual(verify(summary, compressed), raw);
  for (const task of tasks) {
    for (const arm of ["before", "after"]) {
      const key = arm + "_compilation";
      assert.deepEqual(summary.results[task].sustained[key], { compiled: 2, reused: 64 });
      assert.deepEqual(summary.results[task].reused[key], { compiled: 0, reused: 64 });
      assert.deepEqual(raw[task].slice(63).map(row => row[key]), ["reused", "compiled", "reused"]);
      const changed = structuredClone(raw);
      changed[task][64][key] = "reused";
      assert.throws(() => archive(changed, metadata));
    }
  }
  summary.configuration.comparison = "sdk";
  assert.throws(() => verify(summary, compressed));
});

test("paired SDK decoding keeps both real request intervals for the reservation", async () => {
  const { measure } = await import("./measure.mjs");
  const { archive, verify } = await import("./run.mjs");
  const { createNodeTaskHost } = await import("../../packages/javascript/dist/node/index.js");
  const { exchangeProbe } = await import("../../packages/javascript/dist/node/transport.js");
  const generated = await import("../../consumer/javascript/agent/generated/bindings.mjs");
  const sdk = { ...generated, createNodeTaskHost, exchangeProbe };
  for (const sequentialV2 of [false, true]) {
    const raw = await measure(runtimePaths().worker, 20, 2, { before: sdk, after: sdk, sequentialV2, timeDecode: true });
    const metadata = { configuration: { pairs: 20, comparison: sequentialV2 ? "sdk-v2" : "sdk", timeDecode: true } };
    for (const key of ["before_decode_ns", "after_decode_ns"]) {
      assert.equal(raw.read_stock[0][key]?.length, 1);
      assert.equal(raw.reserve_stock[0][key]?.length, 2);
    }
    const { summary, compressed } = archive(raw, metadata);
    assert.deepEqual(verify(summary, compressed), raw);
    const { sustained } = summary.results.reserve_stock;
    assert.ok(sustained.decode.before_ns.p50 > 0 && sustained.decode.after_ns.p50 > 0);
    for (const bad of [[], [1], [-1, 1], [1, 0.5], [1, raw.reserve_stock[0].before_ns]]) {
      const changed = structuredClone(raw);
      changed.reserve_stock[0].before_decode_ns = bad;
      assert.throws(() => archive(changed, metadata));
    }
    delete summary.configuration.timeDecode;
    assert.throws(() => verify(summary, compressed));
  }
});
