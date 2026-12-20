// Verify the archived candidate without needing the original machine or a timing threshold.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { startup, verify as inventory } from "../../benchmarks/inventory/run.mjs";
import { verify as reuse } from "../../benchmarks/worker-reuse/run.mjs";
import { distribution } from "../../benchmarks/registered-gui-stats.mjs";

test("portable task measurements use the same clean candidate and distinct paired runs", () => {
  const base = new URL("../../benchmarks/baselines/2026-12-13-macos-arm64/portable-tasks/", import.meta.url);
  const read = name => readFileSync(new URL(name, base));
  const { checkout, artifacts } = JSON.parse(read("inventory.json"));
  assert.equal(checkout.dirty, false);
  verifyControls(base, ["inventory-bindings", "worker-reuse"], checkout.revision, artifacts.worker.sha256);
});

test("0.4.9 inventory baseline ties binding, lifetime and compilation trials to the release", t => {
  const base = new URL("../../benchmarks/baselines/2026-12-20-macos-arm64/portable-tasks/", import.meta.url);
  const manifest = new URL("../../docs/acceptance/0.4.9-macos-arm64.json", import.meta.url);
  const { baseline, checkout, artifacts } = JSON.parse(readFileSync(manifest));
  const driver = "a092a96d5fd98584084910be2a4ae3273cbe2aa4";
  assert.equal(baseline.project_version, "0.4.9");
  assert.deepEqual(checkout, { revision: baseline.source_revision, dirty: false });
  const samples = new Set();
  const { shared, bindings, lifetimes } = verifyControls(base, ["inventory-bindings", "worker-reuse"],
    driver, artifacts.worker.sha256, samples);
  const repeated = verifyCompilation(t, base, "compilation", { samples, driver });
  assert.deepEqual(verifyCompilation(t, base, "alternating", { samples, driver }), repeated);
  assert.equal(repeated.worker, artifacts.worker.sha256);
  assert.equal(repeated.sdk_tgz, artifacts.bridge.sha256);
  assert.equal(repeated.bindings, shared.bindings);
  assert.equal(repeated.cases, shared.cases);
  assert.equal(samples.size, 14);
  reportControls(t, bindings, lifetimes);
});

test("0.5.0 inventories bind the clean trials to one candidate and the 0.4.9 control", async t => {
  const { analyze } = await import("../../benchmarks/worker-reuse/tail.mjs");
  const { fileURLToPath } = await import("node:url");
  const readJson = url => JSON.parse(readFileSync(url));
  const manifest = name => readJson(new URL("../../docs/acceptance/" + name + "-macos-arm64.json", import.meta.url));
  const previous = manifest("0.4.9");
  const release = manifest("0.5.0");
  const { baseline, checkout, artifacts } = release;
  assert.equal(baseline.project_version, "0.5.0");
  assert.deepEqual(checkout, { revision: baseline.source_revision, dirty: false });
  assert.deepEqual(manifest("0.5.0-candidate"), { ...release, baseline: previous.baseline });

  const root = new URL("../../benchmarks/baselines/2026-12-20-macos-arm64/candidate-0.5.0/", import.meta.url);
  const base = new URL("portable-tasks/", root);
  const samples = new Set();
  const driver = checkout.revision;
  const { shared, bindings, lifetimes } = verifyControls(base, ["inventory-bindings", "worker-reuse"],
    driver, artifacts.worker.sha256, samples);
  const compiled = verifyCompilation(t, base, "compilation", { samples, driver });
  assert.deepEqual(verifyCompilation(t, base, "alternating", { samples, driver }), compiled);
  assert.equal(compiled.worker, artifacts.worker.sha256);
  assert.equal(compiled.sdk_tgz, artifacts.bridge.sha256);
  for (const key of ["bindings", "cases"]) assert.equal(compiled[key], shared[key]);
  reportControls(t, bindings, lifetimes);

  function load(path) {
    const bytes = readFileSync(path);
    if (String(path).endsWith("summary.json")) {
      const summary = JSON.parse(bytes);
      assert.equal(summary.driver_checkout, driver);
      assert.equal(summary.driver_checkout_dirty, false);
      assert.ok(!samples.has(summary.samples_sha256), "duplicated trial " + path);
      samples.add(summary.samples_sha256);
    }
    return bytes;
  }
  const reference = readJson(new URL("inventory-bindings/trial/summary.json", base));
  for (const run of ["trial", "repeat", "confirm"]) {
    const read = name => load(new URL("recheck/bindings/" + run + "/" + name, root));
    const summary = JSON.parse(read("summary.json"));
    for (const key of ["configuration", "machine", "sha256"]) assert.deepEqual(summary[key], reference[key]);
    inventory(summary, read("samples.json.br"));
  }
  const compare = dir => analyze(fileURLToPath(new URL(dir, root)), 10_000, load);
  const { identity } = compare("workers/");
  assert.deepEqual(compare("recheck/workers/").identity, identity);
  // Only the binding benchmark runs the TypeScript source mapper.
  assert.deepEqual(reference.machine, { ...identity.machine, typescript: "5.9.3" });
  assert.deepEqual(identity.workers, [previous.artifacts.worker.sha256, artifacts.worker.sha256]);
  for (const key of Object.keys(shared)) assert.equal(identity.shared[key], shared[key]);
  let harness;
  const concurrent = readJson(new URL("concurrency.json", root));
  for (const set of ["workers", "recheck/workers", "load-1", "load-2"]) {
    const spans = [];
    for (const run of ["trial", "reverse", "repeat", "reverse-repeat"]) {
      const read = file => load(new URL(set + "/fresh-" + run + "/" + file, root));
      const summary = JSON.parse(read("summary.json"));
      const { before_worker, after_worker, driver, archive, ...common } = summary.sha256;
      harness ??= { driver, archive };
      assert.deepEqual({ driver, archive }, harness);
      assert.deepEqual({ ...common, driver: identity.shared.driver }, identity.shared);
      const workers = [before_worker, after_worker];
      assert.deepEqual(run.startsWith("reverse") ? workers.reverse() : workers, identity.workers);
      assert.deepEqual(summary.machine, identity.machine);
      assert.deepEqual(summary.configuration, { pairs: 256, warmup: 32 });
      startup.verify(summary, read("samples.json.br"));
      if (set.startsWith("load-")) {
        const span = concurrent[set + "/fresh-" + run];
        assert.equal(span.samples, summary.samples_sha256);
        spans.push(span);
      }
    }
    if (spans.length) assert.ok(Math.max(...spans.map(s => s.start)) < Math.min(...spans.map(s => s.end)),
      set + " requires four overlapping drivers");
  }
  assert.equal(samples.size, 49);
});

test("local worker output keeps the released SDK, tasks and two builds across both comparison sets", async t => {
  const { analyze } = await import("../../benchmarks/worker-reuse/tail.mjs");
  const { fileURLToPath } = await import("node:url");
  const root = new URL("../../benchmarks/baselines/2026-12-20-macos-arm64/", import.meta.url);
  const reference = JSON.parse(readFileSync(new URL("portable-tasks/inventory-bindings/trial/summary.json", root)));
  const candidate = "f6f20299530d53e67cdd26b3c89719a715599460db5968ae27148c0152ea41d8";
  const samples = new Set();
  function load(path) {
    const bytes = readFileSync(path);
    if (String(path).endsWith("summary.json")) {
      const record = JSON.parse(bytes);
      assert.equal(record.driver_checkout_dirty, true);
      assert.equal(record.driver_checkout, reference.driver_checkout);
      assert.ok(!samples.has(record.samples_sha256), "duplicated trial " + path);
      samples.add(record.samples_sha256);
    }
    return bytes;
  }
  const sets = ["first", "recheck"];
  let identity;
  for (const set of sets) {
    const base = new URL("worker-output/" + set + "/", root);
    const result = analyze(fileURLToPath(base), 10_000, load);
    identity ??= result.identity;
    assert.deepEqual(result.identity, identity);
    assert.deepEqual(identity.workers, [reference.sha256.worker, candidate]);
    for (const key of ["sdk_js", "bindings", "cases"]) assert.equal(identity.shared[key], reference.sha256[key]);
    for (const mode of ["v1", "v2"]) {
      for (const [task, { sustained, reused }] of Object.entries(result[mode])) {
        assert.equal(sustained.pairs, 4096);
        assert.equal(reused.pairs, 4032);
        t.diagnostic(JSON.stringify({ set, task, mode, sustained, reused }));
      }
    }
  }
  // The extra four trials vary only the placement of fresh executables.
  let freshDriver;
  for (const set of [...sets, "equal-path"]) {
    const base = new URL("worker-output/" + set + "/", root);
    const trials = ["trial", "reverse", "repeat", "reverse-repeat"].map(run => {
      const read = file => load(new URL("fresh-" + run + "/" + file, base));
      const summary = JSON.parse(read("summary.json"));
      const arms = run.startsWith("reverse") ? ["after", "before"] : ["before", "after"];
      const { before_worker, after_worker, driver, archive, ...shared } = summary.sha256;
      freshDriver ??= { driver, archive };
      assert.deepEqual({ driver, archive }, freshDriver);
      assert.deepEqual({ ...shared, driver: identity.shared.driver }, identity.shared);
      const workers = { before: before_worker, after: after_worker };
      assert.deepEqual(arms.map(arm => workers[arm]), identity.workers);
      assert.deepEqual(summary.machine, identity.machine);
      assert.deepEqual(summary.configuration, { pairs: 256, warmup: 32 });
      return startup.verify(summary, read("samples.json.br")).map(row => ({ task: row.task,
        pair: arms.map(arm => ({ ...row[arm], ready_wait_ns: row[arm].startup_ns - row[arm].spawn_call_ns })) }));
    });
    for (const task of ["read_stock", "reserve_stock"]) {
      const batches = trials.map(rows => rows.filter(row => row.task === task));
      for (const phase of ["invoke_ns", "spawn_call_ns", "ready_wait_ns", "startup_ns", "exchange_ns", "shutdown_ns"]) {
        const groups = batches.map(rows => rows.map(row => row.pair.map(arm => arm[phase])));
        const trial_p95_delta_ns = groups.map(pairs => {
          assert.equal(pairs.length, 256);
          return distribution(pairs.map(p => p[1])).p95 - distribution(pairs.map(p => p[0])).p95;
        });
        reportPairs(t, { set, task, phase, trial_p95_delta_ns }, groups.flat());
      }
    }
  }
  assert.equal(samples.size, 28);
});

function reportControls(t, bindings, lifetimes) {
  for (const task of ["read_stock", "reserve_stock"]) {
    function report(comparison, first, second, a, b, phases = {}) {
      assert.equal(a.length, 300);
      assert.equal(b.length, a.length);
      const change = distribution(a.map((ns, i) => 100 * (b[i] - ns) / ns));
      t.diagnostic(JSON.stringify({ comparison, task, pairs: a.length,
        [first]: distribution(a), [second]: distribution(b), median_change_pct: change.p50, ...phases }));
    }
    for (const host of ["rust", "typescript"]) {
      const rows = bindings.flatMap(run => run[host]).filter(r => r.task === task);
      // The profiled replay is separate from invoke_ns. Subtract within each observation.
      const generated = rows.map(r => r.generated);
      const phases = host === "typescript" ? {
        spawn_call_ns: distribution(generated.map(r => r.spawn_call_ns)),
        after_spawn_ns: distribution(generated.map(r => r.startup_ns - r.spawn_call_ns)),
        startup_share_pct: distribution(generated.map(r => 100 * r.startup_ns / r.worker_ns)),
      } : {};
      report(host, "manual_ns", "generated_ns",
        rows.map(r => r.manual.invoke_ns), generated.map(r => r.invoke_ns), phases);
    }
    for (const series of ["cold", "sustained"]) {
      const rows = lifetimes.flatMap(run => run[task][series]);
      report(series, "default_ns", "sequential_ns", rows.map(r => r.default_ns), rows.map(r => r.sequential_ns));
    }
  }
}

function verifyControls(base, suites, revision, worker, archives = new Set()) {
  let shared;
  const trials = { bindings: [], lifetimes: [] };
  for (const [suite, verify, runs] of [[suites[0], inventory, trials.bindings], [suites[1], reuse, trials.lifetimes]]) {
    let first;
    for (const run of ["trial", "repeat", "confirm"]) {
      const dir = suite + "/" + run + "/";
      const read = file => readFileSync(new URL(dir + file, base));
      const summary = JSON.parse(read("summary.json"));
      // Only the matched 0.4.6 binding harness required a local driver change.
      assert.equal(summary.driver_checkout_dirty, suite === "fair", dir);
      assert.equal(summary.driver_checkout, revision);
      assert.equal(summary.sha256.worker, worker);
      assert.deepEqual(summary.configuration, { pairs: 100, warmup: 20,
        ...(verify === inventory && { rust_batch: 100, registry_batch: 250 }) });
      const { sdk_js, bindings, cases } = summary.sha256;
      shared ??= { sdk_js, bindings, cases };
      assert.deepEqual({ sdk_js, bindings, cases }, shared);
      first ??= summary;
      assert.deepEqual(summary.sha256, first.sha256);
      assert.deepEqual(summary.machine, first.machine);
      runs.push(verify(summary, read("samples.json.br")));
      assert.ok(!archives.has(summary.samples_sha256), dir + " reuses a sample set");
      archives.add(summary.samples_sha256);
    }
  }
  return { shared, ...trials };
}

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
  verifyCompilation(t, base);
});

test("alternating and repeated calls share the prepared SDK, worker and matched rotations", t => {
  const base = new URL("../../benchmarks/baselines/2026-12-13-macos-arm64/node-plan/switching/", import.meta.url);
  const reference = JSON.parse(readFileSync(new URL("../installed/v1-trial/summary.json", base)));
  const repeated = verifyCompilation(t, base, "compilation");
  assert.deepEqual(verifyCompilation(t, base, "alternating"), repeated);
  const { before_tgz, after_tgz, driver, ...shared } = reference.sha256;
  assert.deepEqual(repeated, { ...shared, sdk_tgz: after_tgz, driver: repeated.driver });
});

function verifyCompilation(t, base, mode, { samples = new Set(), driver } = {}) {
  const prefix = mode ? mode + "-" : "";
  const comparison = mode ?? "compilation";
  const pooled = { read_stock: [], reserve_stock: [] };
  let fixed;
  for (const run of ["trial", "reverse", "repeat", "reverse-repeat"]) {
    const read = path => readFileSync(new URL(prefix + run + "/" + path, base));
    const summary = JSON.parse(read("summary.json"));
    if (driver !== undefined) {
      assert.equal(summary.driver_checkout, driver);
      assert.equal(summary.driver_checkout_dirty, false);
    }
    const { sha256, configuration } = summary;
    assert.deepEqual(configuration, { comparison, pairs: 1024, warmup: 128, reverse: run.startsWith("reverse") });
    fixed ??= sha256;
    assert.deepEqual(sha256, fixed);
    for (const file of ["worker", "sdk_tgz"]) assert.match(sha256[file], /^[a-f0-9]{64}$/);
    assert.ok(!samples.has(summary.samples_sha256));
    samples.add(summary.samples_sha256);
    const raw = reuse(summary, read("samples.json.br"));
    for (const task of Object.keys(pooled)) {
      const compiled = comparison === "alternating" ? 1024 : 16;
      assert.deepEqual(summary.results[task].sustained.compilation, { compiled, reused: 1024 - compiled });
      pooled[task].push(...raw[task]);
    }
  }
  for (const [task, rows] of Object.entries(pooled)) {
    for (const arm of ["v1_spawns", "v2_spawns"]) assert.equal(rows.filter(r => r[arm]).length, 64);
    for (const group of [rows, rows.filter(r => !r.v2_spawns)]) {
      const change = distribution(group.map(r => 100 * (r.v2_ns - r.v1_ns) / r.v1_ns));
      t.diagnostic(JSON.stringify({ comparison, task, pairs: group.length, v1_ns: distribution(group.map(r => r.v1_ns)),
        v2_ns: distribution(group.map(r => r.v2_ns)), median_change_pct: change.p50 }));
    }
  }
  return fixed;
}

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

function pairedTrials(suite, artifact) {
  const base = new URL("../../benchmarks/baselines/2026-12-13-macos-arm64/" + suite + "/", import.meta.url);
  const seen = new Set();
  let fixed;
  return (version, comparison, timed = false) => ["trial", "reverse", "repeat", "reverse-repeat"].map(run => {
    const dir = version + "-" + run + (timed ? "-decode/" : "/");
    const read = file => readFileSync(new URL(dir + file, base));
    const summary = JSON.parse(read("summary.json"));
    assert.deepEqual(summary.configuration, { pairs: 1024, warmup: 128, comparison,
      ...(timed ? { timeDecode: true } : {}) });
    assert.ok(!seen.has(summary.samples_sha256));
    seen.add(summary.samples_sha256);
    const reverse = run.startsWith("reverse");
    const { ["before_" + artifact]: before, ["after_" + artifact]: after, ...shared } = summary.sha256;
    const builds = reverse ? [after, before] : [before, after];
    assert.notEqual(builds[0], builds[1]);
    const identity = { shared, builds, machine: summary.machine };
    fixed ??= identity;
    assert.deepEqual(identity, fixed);
    return { summary, raw: reuse(summary, read("samples.json.br")),
      arms: reverse ? ["after", "before"] : ["before", "after"] };
  });
}

function reportPairs(t, labels, pairs) {
  const change = distribution(pairs.map(([a, b]) => 100 * (b - a) / a));
  t.diagnostic(JSON.stringify({ ...labels, pairs: pairs.length,
    before: distribution(pairs.map(r => r[0])), after: distribution(pairs.map(r => r[1])),
    paired_change_pct: change.p50, ...(labels.group ? { paired_change_p95_pct: change.p95 } : {}) }));
}

test("strict JSON comparisons pair both SDKs with clocks on and off in both worker modes", t => {
  const trials = pairedTrials("strict-json", "tgz");
  for (const version of ["v1", "v2"]) {
    const comparison = version === "v1" ? "sdk" : "sdk-v2";
    for (const timed of [false, true]) {
      const runs = trials(version, comparison, timed);
      for (const task of ["read_stock", "reserve_stock"]) {
        const duration = (row, arm) => timed ? row[arm + "_decode_ns"].reduce((a, b) => a + b) : row[arm + "_ns"];
        const pairs = runs.flatMap(({ raw, arms }) => raw[task].map(row => arms.map(arm => duration(row, arm))));
        reportPairs(t, { version, task, clock: timed ? "decode" : "invoke" }, pairs);
      }
    }
  }
});

test("worker handoff comparisons keep one SDK and verify both workers through every rotation", t => {
  const trials = pairedTrials("worker-handoff", "worker");
  const baseline = JSON.parse(readFileSync(new URL("../../docs/acceptance/0.4.4-macos-arm64.json", import.meta.url)));
  for (const version of ["v1", "v2"]) {
    const runs = trials(version, version === "v1" ? "workers" : "workers-v2");
    for (const { summary, arms } of runs) {
      for (const key of ["before_worker", "after_worker", "sdk_js"]) assert.match(summary.sha256[key], /^[a-f0-9]{64}$/);
      assert.equal(summary.sha256[arms[0] + "_worker"], baseline.artifacts.worker.sha256);
    }
    for (const task of ["read_stock", "reserve_stock"]) {
      for (const { summary } of runs) {
        const { sustained } = summary.results[task];
        for (const arm of ["before", "after"]) {
          assert.equal(sustained[arm + "_spawns"], 16);
          if (version === "v2") assert.deepEqual(sustained[arm + "_compilation"], { compiled: 16, reused: 1008 });
        }
      }
      for (const group of ["sustained", "reused"]) {
        const pairs = runs.flatMap(({ raw, arms }) => raw[task]
          .filter(row => group === "sustained" || !row.before_spawns)
          .map(row => arms.map(arm => row[arm + "_ns"])));
        assert.equal(pairs.length, group === "sustained" ? 4096 : 4032);
        reportPairs(t, { version, task, group }, pairs);
        if (group === "reused") {
          // Each matched process pair contributes 63 warm calls after its launch.
          const faster = { p50: 0, p95: 0 };
          for (let i = 0; i < pairs.length; i += 63) {
            const block = pairs.slice(i, i + 63);
            const [before, after] = [0, 1].map(arm => distribution(block.map(pair => pair[arm])));
            for (const key of Object.keys(faster)) if (after[key] < before[key]) faster[key]++;
          }
          t.diagnostic(JSON.stringify({ version, task, process_pairs: pairs.length / 63, faster }));
        }
      }
    }
  }
});

test("Node retirement trials keep the released worker and split each call around both observations", t =>
  verifyNodeTrials(t, "node-retirement"));

test("Node report trials start at the retirement SDK and account for all ten intervals", t =>
  verifyNodeTrials(t, "node-report"));

test("Node plan trials connect the released SDKs, binding controls and prepared calls", t =>
  verifyNodeTrials(t, "node-plan"));

async function verifyNodeTrials(t, name) {
  const { analyze } = await import("../../benchmarks/worker-reuse/tail.mjs");
  const { verify } = await import("../../benchmarks/effect-exchange/run.mjs");
  const { warmTail, reportFields } = await import("../../benchmarks/effect-exchange/stats.mjs");
  const { fileURLToPath } = await import("node:url");
  const root = new URL("../../benchmarks/baselines/2026-12-13-macos-arm64/" + name + "/", import.meta.url);
  const detailed = name !== "node-retirement";
  const release = version => JSON.parse(readFileSync(new URL(
    "../../docs/acceptance/" + version + "-macos-arm64.json", import.meta.url))).artifacts;
  const artifacts = release(name === "node-plan" ? "0.4.6" : "0.4.5");
  const samples = new Set();
  function read(path, dirty = true) {
    const data = readFileSync(path);
    if (String(path).endsWith("summary.json")) {
      const { samples_sha256, driver_checkout_dirty } = JSON.parse(data);
      if (name === "node-plan") assert.equal(driver_checkout_dirty, dirty);
      assert.ok(!samples.has(samples_sha256), "repeated trial");
      samples.add(samples_sha256);
    }
    return data;
  }
  const { identity } = analyze(fileURLToPath(new URL("installed/", root)), 100, read);
  assert.deepEqual(analyze(fileURLToPath(new URL("repeat/", root)), 100, read).identity, identity);
  assert.equal(identity.shared.worker, artifacts.worker.sha256);
  const baseline = name === "node-report"
    ? JSON.parse(readFileSync(new URL("../node-retirement/installed/v1-trial/summary.json", root))).sha256.after_tgz
    : artifacts.bridge.sha256;
  assert.equal(identity.sdks[0], baseline);
  let common, firstSDK;
  for (const build of ["before", "after"]) {
    const runs = ["trial", "reverse"].map(name => {
      const dir = new URL(build + "/" + name + "/", root);
      const summary = JSON.parse(read(new URL("summary.json", dir)));
      assert.deepEqual(summary.configuration,
        { pairs: 1024, warmup: 128, reverse: name === "reverse", invocations: true, nodePhases: true,
          ...(detailed && { reportPhases: true }) });
      assert.equal(summary.driver_checkout, identity.revision);
      assert.deepEqual(summary.machine, identity.machine);
      const { sdk_js, ...other } = summary.sha256;
      common ??= other;
      assert.deepEqual(other, common);
      for (const key of ["bindings", "stock", "verifier", "operations", "cases", "catalog"]) {
        assert.equal(other[key], identity.shared[key]);
      }
      return { sdk_js, raw: verify(summary, read(new URL("samples.json.br", dir))) };
    });
    assert.equal(runs[0].sdk_js, runs[1].sdk_js);
    assert.match(runs[0].sdk_js, /^[a-f0-9]{64}$/);
    if (build === "before") firstSDK = runs[0].sdk_js;
    else assert.notEqual(runs[0].sdk_js, firstSDK);
    for (const version of ["v1", "v2"]) {
      for (const task of ["read_stock", "reserve_stock"]) {
        const { calls, middle, tail, durations } = warmTail(runs.flatMap(r => r.raw[version][task]));
        assert.equal(calls, 2016);
        for (const band of [middle, tail]) {
          assert.ok(Math.abs(band.pre_start_ns - band.plan_ns - band.start_ns) < 1e-6);
          assert.ok(Math.abs(band.post_report_ns - band.report_ns - band.verify_ns) < 1e-6);
          if (detailed) {
            const elapsed = reportFields.reduce((total, field) => total + band[field], 0);
            assert.ok(Math.abs(elapsed - band.report_ns) < 1e-6);
          }
        }
        t.diagnostic(JSON.stringify({ build, version, task, calls, plan: durations.plan_ns, before_write: durations.pre_start_ns,
          after_arrival: durations.post_report_ns, report: durations.report_ns }));
      }
    }
  }
  if (name === "node-plan") {
    const released = analyze(fileURLToPath(new URL("release/", root)), 100, path => read(path, false));
    assert.deepEqual(released.identity, { ...identity, sdks: [release("0.4.5").bridge.sha256, baseline] });
    const { shared } = verifyControls(root, ["fair", "lifetime"], identity.revision, artifacts.worker.sha256, samples);
    const { bindings, cases } = identity.shared;
    assert.deepEqual(shared, { sdk_js: firstSDK, bindings, cases });
  }
}

test("Node cancellation trials link native abort costs, private gates and the installed SDKs", async () => {
  const { analyze } = await import("../../benchmarks/worker-reuse/tail.mjs");
  const { verify: abort } = await import("../../benchmarks/worker-reuse/abort.mjs");
  const { verify: invocation } = await import("../../benchmarks/effect-exchange/run.mjs");
  const { fileURLToPath } = await import("node:url");
  const root = new URL("../../benchmarks/baselines/2026-12-13-macos-arm64/node-abort/", import.meta.url);
  const read = path => readFileSync(new URL(path, root));
  const { identity } = analyze(fileURLToPath(new URL("installed/", root)), 100);
  assert.deepEqual(analyze(fileURLToPath(new URL("repeat/", root)), 100).identity, identity);
  const previous = JSON.parse(read("../node-report/installed/v1-trial/summary.json"));
  assert.equal(identity.sdks[0], previous.sha256.after_tgz);
  for (const key of ["worker", "stock", "verifier", "operations", "cases", "catalog"]) {
    assert.equal(identity.shared[key], previous.sha256[key]);
  }
  const feature = JSON.parse(read("../node-report/after/trial/summary.json")).sha256.worker;
  const seen = new Set();
  let sdk, gate;
  for (const name of ["trial", "reverse"]) {
    for (const kind of ["diagnostic", "gate"]) {
      const path = kind + "/" + name + "/";
      const summary = JSON.parse(read(path + "summary.json"));
      const compressed = read(path + "samples.json.br");
      assert.ok(!seen.has(summary.samples_sha256));
      seen.add(summary.samples_sha256);
      const { sdk_js, ...shared } = summary.sha256;
      sdk ??= sdk_js;
      assert.match(sdk_js, /^[a-f0-9]{64}$/);
      assert.equal(sdk_js, sdk);
      assert.equal(summary.driver_checkout, identity.revision);
      assert.deepEqual(summary.machine, identity.machine);
      const reverse = name === "reverse";
      if (kind === "diagnostic") {
        assert.deepEqual(summary.configuration, { calls: 1024, warmup: 128, reverse });
        assert.deepEqual(shared, identity.shared);
        abort(summary, compressed);
      } else {
        assert.deepEqual(summary.configuration, { pairs: 1024, warmup: 128, reverse,
          invocations: true, nodePhases: true, reportPhases: true });
        gate ??= shared;
        assert.deepEqual(shared, gate);
        assert.equal(shared.worker, feature);
        for (const key of ["bindings", "stock", "verifier", "operations", "cases", "catalog"]) {
          assert.equal(shared[key], identity.shared[key]);
        }
        invocation(summary, compressed);
      }
    }
  }
});

test("worker tail replay links the repeated binaries, framing change and timed task boundaries", async t => {
  const { analyze } = await import("../../benchmarks/worker-reuse/tail.mjs");
  const { verify } = await import("../../benchmarks/effect-exchange/run.mjs");
  const { warmTail } = await import("../../benchmarks/effect-exchange/stats.mjs");
  const { fileURLToPath } = await import("node:url");
  const root = new URL("../../benchmarks/baselines/2026-12-13-macos-arm64/", import.meta.url);
  const original = analyze(fileURLToPath(new URL("worker-handoff/", root)), 100);
  const repeat = analyze(fileURLToPath(new URL("worker-tail/recheck/", root)), 100);
  const frames = analyze(fileURLToPath(new URL("worker-tail/framing/", root)), 100);
  const combined = analyze(fileURLToPath(new URL("worker-tail/combined/", root)), 100);
  assert.deepEqual(repeat.identity.workers, original.identity.workers);
  assert.equal(frames.identity.workers[0], repeat.identity.workers[1]);
  assert.deepEqual(repeat.identity.shared, frames.identity.shared);
  assert.deepEqual(combined.identity.workers, [original.identity.workers[0], frames.identity.workers[1]]);
  assert.deepEqual(combined.identity.shared, frames.identity.shared);
  const records = ["trial", "reverse"].map(name => {
    const read = file => readFileSync(new URL("worker-tail/diagnostic/" + name + "/" + file, root));
    const summary = JSON.parse(read("summary.json"));
    assert.deepEqual(summary.configuration, { pairs: 1024, warmup: 128, reverse: name === "reverse", invocations: true });
    return { summary, raw: verify(summary, read("samples.json.br")) };
  });
  const [a, b] = records.map(r => r.summary);
  assert.deepEqual(a.sha256, b.sha256);
  assert.notEqual(a.samples_sha256, b.samples_sha256);
  for (const identity of [original.identity, repeat.identity, frames.identity, combined.identity]) {
    for (const key of ["sdk_js", "bindings", "stock", "verifier", "cases", "catalog"]) {
      assert.equal(identity.shared[key], a.sha256[key]);
    }
    assert.deepEqual(identity.machine, a.machine);
    assert.deepEqual(identity.machine, b.machine);
  }
  for (const version of ["v1", "v2"]) {
    for (const task of ["read_stock", "reserve_stock"]) {
      const { calls, middle, tail } = warmTail(records.flatMap(r => r.raw[version][task]));
      assert.equal(calls, 2016);
      const parts = ["handoff_ns", "pipe_ns", "start_decode_ns", "local_work_ns", "effect_work_ns", "outside_wire_ns"];
      for (const band of [middle, tail]) {
        assert.ok(Math.abs(parts.reduce((sum, key) => sum + band[key], 0) - band.total_ns) < 1e-6);
      }
      t.diagnostic(JSON.stringify({ version, task, calls, middle, tail }));
    }
  }
});
