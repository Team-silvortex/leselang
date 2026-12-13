// Verify the archived candidate without needing the original machine or a timing threshold.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { verify as inventory } from "../../benchmarks/inventory/run.mjs";
import { verify as reuse } from "../../benchmarks/worker-reuse/run.mjs";
import { distribution } from "../../benchmarks/registered-gui-stats.mjs";

test("portable task measurements use the same clean candidate and distinct paired runs", () => {
  const base = new URL("../../benchmarks/baselines/2026-12-13-macos-arm64/portable-tasks/", import.meta.url);
  const read = name => readFileSync(new URL(name, base));
  const { checkout, artifacts } = JSON.parse(read("inventory.json"));
  assert.equal(checkout.dirty, false);
  const archives = new Set();
  let shared;
  for (const [suite, verify] of [["inventory-bindings", inventory], ["worker-reuse", reuse]]) {
    let first;
    for (const run of ["trial", "repeat", "confirm"]) {
      const dir = suite + "/" + run + "/";
      const summary = JSON.parse(read(dir + "summary.json"));
      assert.equal(summary.driver_checkout_dirty, false, dir + " has local changes");
      assert.equal(summary.driver_checkout, checkout.revision);
      assert.equal(summary.sha256.worker, artifacts.worker.sha256);
      assert.equal(summary.configuration.pairs, 100);
      assert.equal(summary.configuration.warmup, 20);
      const { sdk_js, bindings, cases } = summary.sha256;
      shared ??= { sdk_js, bindings, cases };
      assert.deepEqual({ sdk_js, bindings, cases }, shared);
      first ??= summary;
      assert.deepEqual(summary.sha256, first.sha256);
      assert.deepEqual(summary.configuration, first.configuration);
      assert.deepEqual(summary.machine, first.machine);
      verify(summary, read(dir + "samples.json.br"));
      assert.ok(!archives.has(summary.samples_sha256), dir + " reuses a sample set");
      archives.add(summary.samples_sha256);
    }
  }
});

test("installed SDK comparisons change only the two packages and reverse their order once", t => {
  const base = new URL("../../benchmarks/baselines/2026-12-13-macos-arm64/", import.meta.url);
  const read = path => readFileSync(new URL(path, base));
  const { artifacts } = JSON.parse(read("portable-tasks/inventory.json"));
  const samples = new Set();
  const pooled = { read_stock: [], reserve_stock: [] };
  let candidate, fixed;
  for (const run of ["trial", "repeat", "confirm", "reverse"]) {
    const dir = "bridge-cost/" + run + "/";
    const summary = JSON.parse(read(dir + "summary.json"));
    const { before_tgz, after_tgz, ...shared } = summary.sha256;
    assert.equal(shared.worker, artifacts.worker.sha256);
    assert.deepEqual(summary.configuration, { comparison: "sdk", pairs: 1024, warmup: 128 });
    fixed ??= shared;
    assert.deepEqual(shared, fixed);
    const reverse = run === "reverse";
    const [old, current] = reverse ? [after_tgz, before_tgz] : [before_tgz, after_tgz];
    assert.equal(old, artifacts.bridge.sha256);
    candidate ??= current;
    assert.match(current, /^[a-f0-9]{64}$/);
    assert.equal(current, candidate);
    assert.notEqual(current, old);
    assert.ok(!samples.has(summary.samples_sha256));
    samples.add(summary.samples_sha256);
    const raw = reuse(summary, read(dir + "samples.json.br"));
    for (const task of Object.keys(pooled)) {
      for (const { before_ns, after_ns } of raw[task]) {
        pooled[task].push(reverse ? [after_ns, before_ns] : [before_ns, after_ns]);
      }
    }
  }
  for (const [task, rows] of Object.entries(pooled)) {
    const change = distribution(rows.map(([old, current]) => 100 * (current - old) / old));
    t.diagnostic(JSON.stringify({ task, pairs: rows.length, baseline_ns: distribution(rows.map(r => r[0])),
      candidate_ns: distribution(rows.map(r => r[1])), median_change_pct: change.p50 }));
  }
});

test("compiled worker trials use one SDK and worker and count every compilation on both task paths", t => {
  const base = new URL("../../benchmarks/baselines/2026-12-13-macos-arm64/compiled-worker/", import.meta.url);
  const pooled = { read_stock: [], reserve_stock: [] };
  const samples = new Set();
  let fixed;
  for (const run of ["trial", "reverse", "repeat", "reverse-repeat"]) {
    const read = path => readFileSync(new URL(run + "/" + path, base));
    const summary = JSON.parse(read("summary.json"));
    const { sha256, configuration } = summary;
    assert.deepEqual(configuration, { comparison: "compilation", pairs: 1024, warmup: 128, reverse: run.startsWith("reverse") });
    fixed ??= sha256;
    assert.deepEqual(sha256, fixed);
    for (const file of ["worker", "sdk_tgz"]) assert.match(sha256[file], /^[a-f0-9]{64}$/);
    assert.ok(!samples.has(summary.samples_sha256));
    samples.add(summary.samples_sha256);
    const raw = reuse(summary, read("samples.json.br"));
    for (const task of Object.keys(pooled)) {
      assert.deepEqual(summary.results[task].sustained.compilation, { compiled: 16, reused: 1008 });
      pooled[task].push(...raw[task]);
    }
  }
  for (const [task, rows] of Object.entries(pooled)) {
    for (const group of [rows, rows.filter(r => r.compilation === "reused")]) {
      const change = distribution(group.map(r => 100 * (r.v2_ns - r.v1_ns) / r.v1_ns));
      t.diagnostic(JSON.stringify({ task, pairs: group.length, v1_ns: distribution(group.map(r => r.v1_ns)),
        v2_ns: distribution(group.map(r => r.v2_ns)), median_change_pct: change.p50 }));
    }
  }
});

test("Effect exchange trials match both arms and retain every ordered round trip", async t => {
  const { verify } = await import("../../benchmarks/effect-exchange/run.mjs");
  const { summarizeTask } = await import("../../benchmarks/effect-exchange/stats.mjs");
  const base = new URL("../../benchmarks/baselines/2026-12-13-macos-arm64/effect-exchange/", import.meta.url);
  const trials = ["trial", "reverse"].map(name => {
    const read = file => readFileSync(new URL(name + "/" + file, base));
    const summary = JSON.parse(read("summary.json"));
    assert.deepEqual(summary.configuration, { pairs: 1024, warmup: 128, reverse: name === "reverse" });
    return { summary, raw: verify(summary, read("samples.json.br")) };
  });
  const [first, second] = trials.map(t => t.summary);
  assert.deepEqual(first.sha256, second.sha256);
  assert.deepEqual(first.machine, second.machine);
  assert.notEqual(first.samples_sha256, second.samples_sha256);
  for (const version of ["v1", "v2"]) {
    for (const task of ["read_stock", "reserve_stock"]) {
      const rows = trials.flatMap(trial => trial.raw[version][task]);
      const { launches, plain_ns, paired_change_pct, exchange } = summarizeTask(task, rows);
      assert.equal(launches, 32);
      const phases = ["json_ns", "ipc_ns", "handler_ns", "other_ns"];
      assert.equal(phases.reduce((sum, key) => sum + exchange[key].total_ns, 0), exchange.exchange_ns.total_ns);
      const shares = Object.fromEntries([...phases, "application_ns"].map(k => [k, exchange[k].share_pct]));
      // Sensitivity check only. The main estimates above retain all pairs.
      const elapsed = row => row.effects.reduce((sum, effect) => sum + effect.exchange_ns, 0);
      const fastest = rows.sort((a, b) => elapsed(a) - elapsed(b)).slice(0, Math.ceil(rows.length * 0.95));
      const ipc_fastest_95_pct = summarizeTask(task, fastest).exchange.ipc_ns.share_pct;
      t.diagnostic(JSON.stringify({ version, task, plain_ns, paired_change_pct,
        round_trip_ns: exchange.exchange_ns, shares, ipc_fastest_95_pct }));
    }
  }
});

test("strict JSON comparisons pair both SDKs with clocks on and off in both worker modes", t => {
  const base = new URL("../../benchmarks/baselines/2026-12-13-macos-arm64/strict-json/", import.meta.url);
  const seen = new Set();
  let fixed;
  for (const version of ["v1", "v2"]) {
    const comparison = version === "v1" ? "sdk" : "sdk-v2";
    for (const timed of [false, true]) {
      const runs = ["trial", "reverse", "repeat", "reverse-repeat"].map(run => {
        const dir = version + "-" + run + (timed ? "-decode/" : "/");
        const read = file => readFileSync(new URL(dir + file, base));
        const summary = JSON.parse(read("summary.json"));
        assert.deepEqual(summary.configuration, { pairs: 1024, warmup: 128, comparison,
          ...(timed ? { timeDecode: true } : {}) });
        assert.ok(!seen.has(summary.samples_sha256));
        seen.add(summary.samples_sha256);
        const reverse = run.startsWith("reverse");
        const { before_tgz, after_tgz, ...shared } = summary.sha256;
        const packages = reverse ? [after_tgz, before_tgz] : [before_tgz, after_tgz];
        assert.notEqual(packages[0], packages[1]);
        const identity = { shared, packages, machine: summary.machine };
        fixed ??= identity;
        assert.deepEqual(identity, fixed);
        return { reverse, raw: reuse(summary, read("samples.json.br")) };
      });
      for (const task of ["read_stock", "reserve_stock"]) {
        const duration = (row, arm) => timed ? row[arm + "_decode_ns"].reduce((a, b) => a + b) : row[arm + "_ns"];
        const pairs = runs.flatMap(({ raw, reverse }) => raw[task].map(row => {
          const pair = [duration(row, "before"), duration(row, "after")];
          return reverse ? pair.reverse() : pair;
        }));
        t.diagnostic(JSON.stringify({ version, task, clock: timed ? "decode" : "invoke", pairs: pairs.length,
          before: distribution(pairs.map(r => r[0])), after: distribution(pairs.map(r => r[1])),
          paired_change_pct: distribution(pairs.map(([a, b]) => 100 * (b - a) / a)).p50 }));
      }
    }
  }
});
