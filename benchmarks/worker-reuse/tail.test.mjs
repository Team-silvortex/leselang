import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, constants } from "node:zlib";
import { sha } from "./archive.mjs";
import { verify } from "./run.mjs";

const root = fileURLToPath(new URL("../baselines/2026-12-13-macos-arm64/worker-handoff/", import.meta.url));
const sdkRoot = fileURLToPath(new URL("../baselines/2026-12-13-macos-arm64/strict-json/", import.meta.url));

function changeSummary(run, mutate) {
  return path => {
    const bytes = readFileSync(path);
    if (!path.includes(run) || !path.endsWith("summary.json")) return bytes;
    const summary = JSON.parse(bytes);
    mutate(summary);
    return JSON.stringify(summary);
  };
}

// Exercise the reader with known timings. Only these test fixtures are
// relabelled. An actual change of order requires new measurements.
function balancedFixtures(directory) {
  const files = new Map();
  for (const version of ["v1", "v2"]) for (const trial of ["trial", "repeat", "reverse", "reverse-repeat"]) {
    const prefix = directory + version + "-" + trial + "/";
    const meta = JSON.parse(readFileSync(prefix + "summary.json"));
    const raw = verify(meta, readFileSync(prefix + "samples.json.br"));
    meta.configuration.order = "lifetime-abba";
    for (const rows of Object.values(raw)) for (const row of rows) {
      if ([1, 2].includes(Math.floor(row.pair / 64) % 4)) {
        row.first = row.first === "before" ? "after" : "before";
      }
    }
    // Timing statistics don't change with the order labels. Keep the old
    // expectations and use fast compression for these in-memory fixtures.
    const bytes = Buffer.from(JSON.stringify(raw));
    const compressed = brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 1 } });
    files.set(prefix + "summary.json", JSON.stringify({ ...meta, samples_sha256: sha(bytes), archive_sha256: sha(compressed) }));
    files.set(prefix + "samples.json.br", compressed);
  }
  return path => files.get(path);
}

test("balanced lifetimes retain both launch positions and cannot be pooled with the old order", async () => {
  const { analyze } = await import("./tail.mjs");
  for (const dir of [root, sdkRoot]) {
    const load = balancedFixtures(dir);
    const result = analyze(dir, 50, load);
    assert.equal(result.identity.order, "lifetime-abba");
    for (const version of ["v1", "v2"]) for (const task of ["read_stock", "reserve_stock"]) {
      const { sustained, lifecycle } = result[version][task];
      assert.deepEqual(Object.values(lifecycle).map(group => group.pairs), [64, 64, 3904, 64]);
      assert.equal(Object.values(lifecycle).reduce((sum, group) => sum + group.pairs, 0), sustained.pairs);
      for (const phase of [lifecycle.launch, lifecycle.retirement]) {
        assert.equal(phase.order.before_first.pairs, 32);
        assert.equal(phase.order.after_first.pairs, 32);
        assert.equal(phase.p95_delta_ns, phase.after_ns.p95 - phase.before_ns.p95);
      }
    }
    assert.throws(() => analyze(dir, 50, path => path.includes("v2-reverse-repeat") ? readFileSync(path) : load(path)));
  }
});

test("whole lifetime p95 keeps the phases of the same 64 calls when the SDK order reverses", async () => {
  const { analyze } = await import("./tail.mjs");
  const load = balancedFixtures(sdkRoot);
  const { lifetime_sums: totals } = analyze(sdkRoot, 50, load).v2.reserve_stock;
  assert.ok(totals, "missing distribution of 64-call sums");
  assert.equal(totals.pairs, 64);
  assert.equal(totals.order.before_first.pairs, 32);
  assert.equal(totals.order.after_first.pairs, 32);
  const trials = ["trial", "reverse", "repeat", "reverse-repeat"].map(name => {
    const prefix = sdkRoot + "v2-" + name + "/";
    return verify(JSON.parse(load(prefix + "summary.json")), load(prefix + "samples.json.br")).reserve_stock;
  });
  for (const arm of ["before", "after"]) {
    const blocks = trials.flatMap((rows, trial) => {
      const field = (trial % 2 ? (arm === "before" ? "after" : "before") : arm) + "_ns";
      return Array.from({ length: 16 }, (_, i) => {
        const calls = rows.slice(i * 64, i * 64 + 64).map(row => row[field]);
        return { calls, total: calls.reduce((sum, ns) => sum + ns) };
      });
    });
    const { calls, total } = blocks.toSorted((a, b) => a.total - b.total)[60];
    assert.equal(totals[arm + "_ns"].p95, total);
    assert.deepEqual(totals.p95_phases_ns[arm], {
      launch: calls[0], first_reuse: calls[1], steady: calls.slice(2, 63).reduce((sum, ns) => sum + ns),
      retirement: calls[63],
    });
  }
  assert.equal(totals.p95_delta_ns, totals.after_ns.p95 - totals.before_ns.p95);
  assert.ok(totals.p95_delta_ci95_ns[0] <= totals.p95_delta_ci95_ns[1]);
});

test("installed SDK tails normalize package order and require one untimed worker across both modes", async () => {
  const { analyze } = await import("./tail.mjs");
  const { identity, v1, v2 } = analyze(sdkRoot, 50);
  const { worker, before_tgz, after_tgz } = JSON.parse(readFileSync(sdkRoot + "v1-trial/summary.json")).sha256;
  assert.deepEqual(identity.sdks, [before_tgz, after_tgz]);
  assert.equal(identity.shared.worker, worker);
  assert.deepEqual(v1.read_stock.sustained.before_ns, { p50: 152417, p95: 336167 });
  assert.deepEqual(v1.read_stock.sustained.after_ns, { p50: 148125, p95: 321167 });
  assert.equal(v2.read_stock.sustained.p95_delta_ns, -8750);
  assert.equal(v2.reserve_stock.reused.pairs, 4032);
  for (const mutate of [
    s => s.sha256.worker = "1".repeat(64), s => s.sha256.before_tgz = "2".repeat(64),
    s => s.configuration.timeDecode = true, s => s.configuration.comparison = "sdk",
  ]) {
    assert.throws(() => analyze(sdkRoot, 50, changeSummary("v2-reverse", mutate)));
  }
});

test("worker tails normalize reversed builds and resample paired process lifetimes within runs", async () => {
  const { analyze } = await import("./tail.mjs");
  const { v1, v2 } = analyze(root, 100);
  const { sustained, reused } = v1.read_stock;
  assert.equal(sustained.pairs, 4096);
  assert.deepEqual(sustained.before_ns, { p50: 137833, p95: 343250 });
  assert.deepEqual(sustained.after_ns, { p50: 135292, p95: 359542 });
  assert.equal(sustained.p95_delta_ns, 16292);
  assert.deepEqual(sustained.p95_delta_ci95_ns, [-2041, 39750]);
  assert.equal(reused.pairs, 4032);
  assert.deepEqual(reused.p95_delta_ci95_ns, [-11083, 26709]);
  assert.equal(reused.p95_delta_ns, 7209);
  assert.equal(v1.reserve_stock.sustained.after_ns.p50, 187770.5);
  assert.equal(v2.read_stock.reused.before_ns.p50, 127958);
  assert.equal(v2.reserve_stock.sustained.paired_change_pct.toFixed(2), "-1.86");
});

test("warm v1 reads retain actual call order and never count neighbors across rotation", async () => {
  const { analyze } = await import("./tail.mjs");
  const { order, adjacent } = analyze(root, 50).v1.read_stock.reused;
  assert.deepEqual(order.before_first, { pairs: 2016, before_p95_ns: 303916, after_p95_ns: 324875 });
  assert.deepEqual(order.after_first, { pairs: 2016, before_p95_ns: 285125, after_p95_ns: 278375 });
  assert.deepEqual(adjacent, { threshold_ns: 300000,
    same_worker: { prev_slow: 187, both_slow: 81, prev_fast: 3781, only_next_slow: 101 },
    other_worker: { prev_slow: 188, both_slow: 81, prev_fast: 3844, only_next_slow: 121 } });
});

test("first reuse and rotation compare calls in the same lifetime and arm order", async () => {
  const { analyze } = await import("./tail.mjs");
  const { reused } = analyze(root, 50).v1.read_stock;
  assert.deepEqual(reused.first_reuse, {
    call: 2, reference: 4, lifetimes: 64,
    before: { p50_ns: 191375, reference_p50_ns: 155791.5, paired_delta_p50_ns: 37478.5, slower: 55, at_or_above_p95: 8 },
    after: { p50_ns: 186500, reference_p50_ns: 151270.5, paired_delta_p50_ns: 28271, slower: 55, at_or_above_p95: 8 },
  });
  assert.deepEqual(reused.rotation, {
    call: 64, reference: 62, lifetimes: 64,
    before: { p50_ns: 164937.5, reference_p50_ns: 135750, paired_delta_p50_ns: 25104, slower: 53, at_or_above_p95: 10 },
    after: { p50_ns: 163416.5, reference_p50_ns: 129042, paired_delta_p50_ns: 31271, slower: 58, at_or_above_p95: 13 },
  });
  const sdk = analyze(sdkRoot, 50).v2.reserve_stock.reused;
  assert.equal(sdk.first_reuse.before.at_or_above_p95, 51);
  assert.equal(sdk.first_reuse.after.at_or_above_p95, 50);
  assert.equal(sdk.rotation.before.paired_delta_p50_ns, 15980);
  assert.equal(sdk.rotation.after.paired_delta_p50_ns, 11667);
});

test("worker tails reject duplicate samples, mixed identities and incorrect summaries", async () => {
  const { analyze } = await import("./tail.mjs");
  assert.throws(() => analyze(root, 50, path => readFileSync(path.replace("v1-repeat", "v1-trial"))));
  for (const mutate of [
    s => s.sha256.after_worker = "1".repeat(64), s => s.sha256.sdk_js = "2".repeat(64),
    s => s.machine.cpu += "X", s => s.configuration.warmup++, s => s.results.read_stock.reused.pairs--,
  ]) {
    assert.throws(() => analyze(root, 50, changeSummary("v1-reverse", mutate)));
  }
});

const run = (...args) => spawnSync(process.execPath, [fileURLToPath(new URL("./tail.mjs", import.meta.url)),
  ...args], { encoding: "utf8" });

test("steady p95 splits by argument order using one strict baseline threshold across all trials", () => {
  const { status, stdout, stderr } = run("--split-order", sdkRoot);
  assert.equal(status, 0, stderr);
  const result = JSON.parse(stdout);
  const { pooled, forward, reverse, sets } = result.v2.reserve_stock;
  // Two baseline timings equal the pooled threshold. Neither is above it.
  assert.deepEqual(pooled, { pairs: 3904, before_p95_ns: 234792, after_p95_ns: 229917,
    p95_delta_ns: -4875, before_only: 107, after_only: 78, both: 87 });
  assert.deepEqual(forward, { pairs: 1952, before_p95_ns: 226125, after_p95_ns: 221000,
    p95_delta_ns: -5125, before_only: 33, after_only: 25, both: 28 });
  assert.deepEqual(reverse, { pairs: 1952, before_p95_ns: 244500, after_p95_ns: 237958,
    p95_delta_ns: -6542, before_only: 74, after_only: 53, both: 59 });
  assert.deepEqual(sets.map(s => s.after_only - s.before_only), [-20, -9]);
  assert.equal(result.v1.read_stock.pooled.pairs, pooled.pairs);
});

test("order split pools matching roots once and refuses duplicate or mixed trials", () => {
  const dir = name => fileURLToPath(new URL("../baselines/2026-12-13-macos-arm64/node-retirement/" + name, import.meta.url));
  const a = dir("installed"), b = dir("repeat");
  const { status, stdout, stderr } = run("--split-order", a, b);
  assert.equal(status, 0, stderr);
  const { pooled, sets } = JSON.parse(stdout).v2.reserve_stock;
  assert.deepEqual(pooled, { pairs: 7808, before_p95_ns: 249875, after_p95_ns: 244542,
    p95_delta_ns: -5333, before_only: 187, after_only: 154, both: 203 });
  assert.deepEqual(sets.map(s => s.after_only - s.before_only), [-8, -11, -1, -13]);
  assert.match(run("--split-order", a, a).stderr, /duplicate sample set/);
  const mixed = run("--split-order", a, root);
  assert.notEqual(mixed.status, 0);
  assert.equal(mixed.stdout, "");
});

test("worker tail CLI prints one deterministic JSON record per root and rejects invalid counts", () => {
  const { status, stdout, stderr } = run("--resamples", "50", root, root);
  assert.equal(status, 0, stderr);
  const records = stdout.trim().split("\n");
  assert.equal(records.length, 2);
  assert.equal(records[0], records[1]);
  assert.equal(JSON.parse(records[0]).resamples, 50);
  assert.match(run().stderr, /Usage:/);
  assert.match(run("--resamples", "0", root).stderr, /resamples/);
});
