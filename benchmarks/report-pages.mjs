import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { createReportStore, openReportReader } from "../consumer/javascript/agent/report-pages.mjs";

const flags = process.argv.slice(2);
const paired = flags.includes("--worker-phases");
const paths = flags.filter(arg => arg !== "--worker-phases");
if (paths.length > 1 || paths.some(path => path.startsWith("--"))) {
  throw new Error("Usage: node benchmarks/report-pages.mjs [worker] [--worker-phases]");
}
const executable = resolve(paths[0] ?? "target/release/leselang-agent-worker");
const cases = [
  { character: "x", bytes: 4096, pages: 1 },
  { character: "x", bytes: 65536, pages: 16 },
  { character: "中", bytes: 65536, pages: 17 },
];

// Publish once outside the timed reads. Each read starts at the manifest.
const workloads = cases.map(({ character, bytes, pages }) => {
  const width = Buffer.byteLength(character);
  const budget = bytes - 2; // Two JSON string quotes.
  const body = JSON.stringify(character.repeat(Math.floor(budget / width)) + "a".repeat(budget % width));
  const store = createReportStore();
  store.publish(body);
  assert.equal(store.summary().bytes, bytes);
  assert.equal(store.summary().pages, pages);
  return { body, store, samples: [], pairs: [] };
});

async function measure({ body, store }, profile) {
  const reader = openReportReader(store, { executable, grants: () => ["reports.read"] });
  try {
    const signal = new AbortController().signal;
    const start = performance.now();
    if (profile) {
      const { body: result, sessions } = await reader.readProfiled(signal);
      const elapsed = performance.now() - start;
      assert.equal(result, body);
      assert.equal(sessions.length, store.summary().pages + 1);
      return { elapsed, phases: sumPhases(sessions) };
    }
    const result = await reader.read(signal);
    const elapsed = performance.now() - start;
    assert.equal(result, body);
    return { elapsed };
  } finally {
    reader.close();
  }
}

function sumPhases(sessions) {
  const totals = {};
  for (const { execution, verify_ns } of sessions) {
    const worker = execution.worker_profile;
    assert.equal(execution.request_count, 1);
    assert.equal(worker.exchange_count, 1);
    assert.equal(worker.effects_accepted, 1);
    const fields = {
      wall_ns: execution.wall_ns, startup_ns: execution.startup_ns, spawn_call_ns: execution.spawn_call_ns,
      shutdown_ns: execution.shutdown_ns, handler_ns: execution.handler_ns, verify_ns,
      compile_ns: worker.compile_ns, vm_local_ns: worker.vm_local_ns, exchange_ns: worker.exchange_ns,
      request_count: execution.request_count, exchange_count: worker.exchange_count, effects_accepted: worker.effects_accepted,
    };
    for (const [key, value] of Object.entries(fields)) {
      assert.ok(Number.isSafeInteger(value) && value >= 0, `incomplete profile: ${key}`);
      totals[key] = (totals[key] ?? 0) + value;
    }
  }
  return totals;
}

function median(values) {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

const warmup = paired ? 2 : 1;
const rounds = paired ? 12 : 5;
for (let round = 0; round < warmup + rounds; round++) {
  for (let offset = 0; offset < workloads.length; offset++) {
    const workload = workloads[(round + offset) % workloads.length];
    if (!paired) {
      const { elapsed } = await measure(workload, false);
      if (round >= warmup) workload.samples.push(Number(elapsed.toFixed(2)));
      continue;
    }
    const profileFirst = round % 2 === 1;
    const first = await measure(workload, profileFirst);
    const second = await measure(workload, !profileFirst);
    if (round >= warmup) {
      const [ordinary, profiled] = profileFirst ? [second, first] : [first, second];
      workload.pairs.push({ profile_first: profileFirst, ordinary_ms: ordinary.elapsed, profiled_ms: profiled.elapsed,
        change_pct: 100 * (profiled.elapsed / ordinary.elapsed - 1), phases: profiled.phases });
    }
  }
}

function describe(input, i) {
  const { samples, pairs } = workloads[i];
  const common = { ...input, sessions: 1 + input.pages };
  if (!paired) return { ...common, samples_ms: samples, median_ms: median(samples) };
  return {
    ...common, pairs, median_paired_change_pct: median(pairs.map(pair => pair.change_pct)),
    median_ordinary_ms: median(pairs.map(pair => pair.ordinary_ms)),
    median_profiled_ms: median(pairs.map(pair => pair.profiled_ms)),
  };
}

console.log(JSON.stringify({
  node: process.version, platform: process.platform, arch: process.arch,
  worker_sha256: createHash("sha256").update(await readFile(executable)).digest("hex"),
  cases: cases.map(describe),
}, null, 2));
