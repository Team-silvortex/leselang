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
    const signals = new Set();
    const sdk = { ...generated, createNodeTaskHost(options) {
      const host = createNodeTaskHost({ ...options, verify(evidence) {
        // The previous task's signal use must not pre-join this task's signal.
        assert.equal(combine.mock.callCount(), signals.size);
        const signal = evidence.signal;
        assert.equal(signal.aborted, false);
        signals.add(signal);
        return options.verify(evidence);
      } });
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
    // Only the verifiers that read the signal should combine sources.
    assert.equal(timer.mock.callCount(), 0);
    assert.equal(combine.mock.callCount(), endpoints.flat().length);
    assert.equal(signals.size, endpoints.flat().length);
    assert.ok([...signals].every(signal => signal.aborted));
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

test("short task bursts separate warm switches, hits and a restart inside a burst", async () => {
  const { measure } = await import("./measure.mjs");
  const { archive, verify } = await import("./run.mjs");
  const { createNodeTaskHost } = await import("../../packages/javascript/dist/node/index.js");
  const generated = await import("../../consumer/javascript/agent/generated/bindings.mjs");
  const sdk = { ...generated, createNodeTaskHost };
  for (const reverse of [false, true]) {
    const raw = await measure(runtimePaths().worker, 128, 4, { v1: sdk, v2: sdk, alternating: true, burst: 3 }, reverse);
    const [a, b] = reverse ? [...tasks].reverse() : tasks;
    assert.deepEqual(raw[a].slice(0, 5).map(row => row.pair), [0, 1, 2, 6, 7]);
    assert.deepEqual(raw[b].slice(-3).map(row => row.pair), [251, 254, 255]);
    const rows = [...raw[a], ...raw[b]].sort((x, y) => x.pair - y.pair);
    assert.deepEqual(rows.slice(62, 68).map(r => [r.v2_spawns, r.compilation]), [
      [0, "reused"], [0, "compiled"], [1, "compiled"], [0, "reused"], [0, "compiled"], [0, "reused"],
    ]);
    assert.deepEqual(rows.filter(r => r.v1_spawns).map(r => r.first), ["v1", "v2", "v2", "v1"]);
    const configuration = { pairs: 128, comparison: "alternating", burst: 3, reverse, order: "lifetime-abba" };
    const { summary, compressed } = archive(raw, { configuration });
    assert.deepEqual(verify(summary, compressed), raw);
    assert.equal(summary.results[a].sustained.compilation.compiled, 44);
    assert.equal(summary.results[b].sustained.compilation.compiled, 44);
    for (const change of [{ burst: undefined }, { burst: 2 }, { order: undefined }, { reverse: !reverse }]) {
      assert.throws(() => archive(raw, { configuration: { ...configuration, ...change } }));
    }
    for (const i of [63, 64, 65]) {
      const saved = rows[i].compilation;
      rows[i].compilation = saved === "compiled" ? "reused" : "compiled";
      assert.throws(() => archive(raw, { configuration }));
      rows[i].compilation = saved;
    }
  }
});

test("only alternating comparisons accept an explicit burst of 1 to 32 calls", () => {
  const run = (flag, ...args) => spawnSync(process.execPath, ["benchmarks/worker-reuse/run.mjs",
    flag, "missing.tgz", "--burst", ...args], { encoding: "utf8" }).stderr;
  for (const args of [["1"], ["3", "--reverse"], ["32"]]) {
    assert.match(run("--compare-alternating", ...args), /ENOENT.*missing\.tgz/);
  }
  for (const args of [[], ["0"], ["1.5"], ["33"], ["02"], ["2", "--other"]]) {
    assert.match(run("--compare-alternating", ...args), /Usage:/);
  }
  assert.match(run("--compare-compilation", "2"), /Usage:/);
});

test("burst costs cover each stored pair once and never report a time for an empty group", async () => {
  const { archive, verify } = await import("./run.mjs");
  for (const burst of [1, 2, 32]) {
    const raw = { read_stock: [], reserve_stock: [] };
    for (let pair = 0; pair < 128; pair++) {
      const spawn = Number(pair % 64 === 0);
      const task = tasks[Math.floor(pair / burst) % 2];
      raw[task].push({ pair, first: (pair + Number(pair >= 64)) % 2 ? "v2" : "v1",
        v1_ns: 100, v2_ns: spawn ? 500 : pair % burst ? 60 : 120, v1_spawns: spawn, v2_spawns: spawn,
        compilation: pair % burst ? "reused" : "compiled" });
    }
    const configuration = { pairs: 64, comparison: "alternating", burst, order: "lifetime-abba" };
    const { summary, compressed } = archive(raw, { configuration });
    for (const [index, id] of tasks.entries()) {
      const { launch, warm_compile, warm_hit } = summary.results[id].by_compilation;
      const groups = [launch, warm_compile, warm_hit];
      assert.deepEqual(groups.map(g => g?.pairs ?? 0), [index ? 0 : 2, 64 / burst - (index ? 0 : 2), 64 - 64 / burst]);
      for (const [i, group] of groups.entries()) {
        if (group !== null) assert.equal(group.v2_ns.p50, [500, 120, 60][i]);
      }
    }
    summary.results.read_stock.by_compilation.launch.pairs++;
    assert.throws(() => verify(summary, compressed));
  }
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

test("first use of another worker file can outlast the idle lease during warmup", async t => {
  const { measureWorkers } = await import("./measure.mjs");
  const { worker: before } = runtimePaths();
  const dir = mkdtempSync(join(tmpdir(), "lese-worker-warmup-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const after = join(dir, basename(before));
  copyFileSync(before, after);

  // Let the first child park, then advance past its deadline during the
  // other binary's first launch. Neither a sleep nor a slow machine is required.
  let time = 0;
  t.mock.method(performance, "now", () => time);
  const children = channel("child_process");
  const advance = ({ process }) => {
    process.once("spawn", () => {
      if (process.spawnargs[0] === after && time === 0) time += 1001;
    });
  };
  children.subscribe(advance);
  t.after(() => children.unsubscribe(advance));
  const samples = await measureWorkers({ before, after }, 2, 2, true);
  assert.equal(time, 1001);
  for (const task of tasks) {
    for (const arm of ["before", "after"]) {
      assert.deepEqual(samples[task].map(row => row[arm + "_spawns"]), [1, 0]);
      assert.deepEqual(samples[task].map(row => row[arm + "_compilation"]), ["compiled", "reused"]);
    }
  }
  // The same extra launch inside a measured series must still invalidate it.
  time = 0;
  await assert.rejects(measureWorkers({ before, after }, 2, 0, true),
    { code: "ERR_ASSERTION", actual: 1, expected: 0 });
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
      [before, after, before, after, after, before, after, before, after, before, before, after]
        .map(path => [path, "--serve-operations=" + version]));
    assert.equal(summary.configuration.order, "lifetime-abba");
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
  const raw = await measure(runtimePaths().worker, 256, 1, { before: sdk, after: sdk, sequentialV2: true });
  for (const [task, launches] of [
    ["read_stock", ["before", "after", "after", "before"]],
    ["reserve_stock", ["after", "before", "before", "after"]],
  ]) {
    const opposite = launches.map(arm => arm === "before" ? "after" : "before");
    for (const slot of [0, 1, 2, 61, 63]) {
      assert.deepEqual(raw[task].filter(row => row.pair % 64 === slot).map(row => row.first),
        slot % 2 ? opposite : launches, task + " call " + (slot + 1));
    }
  }
  const metadata = { configuration: { pairs: 256, comparison: "sdk-v2", order: "lifetime-abba" } };
  const { summary, compressed } = archive(raw, metadata);
  assert.deepEqual(verify(summary, compressed), raw);
  for (const order of [undefined, null, "alternating", "abba"]) {
    const changed = structuredClone(summary);
    changed.configuration.order = order;
    assert.throws(() => verify(changed, compressed));
  }
  for (const task of tasks) {
    for (const arm of ["before", "after"]) {
      const key = arm + "_compilation";
      assert.deepEqual(summary.results[task].sustained[key], { compiled: 4, reused: 252 });
      assert.deepEqual(summary.results[task].reused[key], { compiled: 0, reused: 252 });
      assert.deepEqual(raw[task].slice(63, 66).map(row => row[key]), ["reused", "compiled", "reused"]);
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
