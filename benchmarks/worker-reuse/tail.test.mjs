import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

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

test("worker tail CLI prints one deterministic JSON record per root and rejects invalid counts", () => {
  const run = (...args) => spawnSync(process.execPath, [fileURLToPath(new URL("./tail.mjs", import.meta.url)),
    ...args], { encoding: "utf8" });
  const { status, stdout, stderr } = run("--resamples", "50", root, root);
  assert.equal(status, 0, stderr);
  const records = stdout.trim().split("\n");
  assert.equal(records.length, 2);
  assert.equal(records[0], records[1]);
  assert.equal(JSON.parse(records[0]).resamples, 50);
  assert.match(run().stderr, /Usage:/);
  assert.match(run("--resamples", "0", root).stderr, /resamples/);
});
