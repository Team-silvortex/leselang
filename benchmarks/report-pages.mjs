import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { createReportStore, openReportReader } from "../consumer/javascript/agent/report-pages.mjs";

const flags = process.argv.slice(2);
const workerPhases = flags.includes("--worker-phases");
const compareReads = flags.includes("--compare-reads");
const paths = flags.filter(arg => arg !== "--worker-phases" && arg !== "--compare-reads");
if ((workerPhases && compareReads) || paths.length > 1 || paths.some(path => path.startsWith("--"))) {
  throw new Error("Usage: node benchmarks/report-pages.mjs [worker] [--worker-phases | --compare-reads]");
}
const executable = resolve(paths[0] ?? "target/release/leselang-agent-worker");
const cases = [
  { character: "x", bytes: 4096, pages: 1 },
  ...(compareReads ? [{ character: "中", bytes: 4096, pages: 1 }] : []),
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

async function measure({ body, store }, profile, pagesPerSession = 1) {
  const reader = openReportReader(store, { executable, grants: () => ["reports.read"], pagesPerSession });
  try {
    const signal = new AbortController().signal;
    const start = performance.now();
    if (profile) {
      const { body: result, sessions } = await reader.readProfiled(signal);
      const elapsed_ms = performance.now() - start;
      assert.equal(result, body);
      const pages = store.summary().pages;
      const effects = [1]; // Reading the manifest always has its own session.
      for (let first = 0; first < pages; first += pagesPerSession) {
        effects.push(Math.min(pages - first, pagesPerSession));
      }
      const phases = sumPhases(sessions, effects);
      return { elapsed_ms, phases, sessions: sessions.length };
    }
    const result = await reader.read(signal);
    const elapsed_ms = performance.now() - start;
    assert.equal(result, body);
    return { elapsed_ms };
  } finally {
    reader.close();
  }
}

function sumPhases(sessions, expectedEffects) {
  assert.equal(sessions.length, expectedEffects.length);
  const totals = {};
  for (const [i, { execution, verify_ns }] of sessions.entries()) {
    const worker = execution.worker_profile;
    assert.equal(execution.request_count, expectedEffects[i]);
    assert.equal(worker.exchange_count, expectedEffects[i]);
    assert.equal(worker.effects_accepted, expectedEffects[i]);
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

const pairedRun = workerPhases || compareReads;
const warmup = pairedRun ? 2 : 1;
const rounds = pairedRun ? 12 : 5;
for (let round = 0; round < warmup + rounds; round++) {
  for (let offset = 0; offset < workloads.length; offset++) {
    const workload = workloads[(round + offset) % workloads.length];
    if (!pairedRun) {
      const { elapsed_ms } = await measure(workload, false);
      if (round >= warmup) workload.samples.push(Number(elapsed_ms.toFixed(2)));
      continue;
    }
    const candidateFirst = round % 2 === 1;
    const run = candidate => measure(workload, workerPhases && candidate, compareReads && candidate ? 8 : 1);
    const first = await run(candidateFirst);
    const second = await run(!candidateFirst);
    if (round >= warmup) {
      const [ordinary, candidate] = candidateFirst ? [second, first] : [first, second];
      const change_pct = 100 * (candidate.elapsed_ms / ordinary.elapsed_ms - 1);
      workload.pairs.push(compareReads
        ? { batched_first: candidateFirst, single_ms: ordinary.elapsed_ms, batched_ms: candidate.elapsed_ms, change_pct }
        : { profile_first: candidateFirst, ordinary_ms: ordinary.elapsed_ms, profiled_ms: candidate.elapsed_ms, change_pct,
          phases: candidate.phases });
    }
  }
}

async function describe(input, workload) {
  const { samples, pairs } = workload;
  if (compareReads) {
    // Collect counts after the ordinary pairs, on isolated fresh readers.
    const single = await measure(workload, true, 1);
    const batched = await measure(workload, true, 8);
    return { ...input, pages_per_session: [1, 8], pairs,
      median_single_ms: median(pairs.map(pair => pair.single_ms)),
      median_batched_ms: median(pairs.map(pair => pair.batched_ms)),
      median_paired_change_pct: median(pairs.map(pair => pair.change_pct)),
      profiled: { single, batched } };
  }
  const common = { ...input, sessions: 1 + input.pages };
  if (!workerPhases) return { ...common, samples_ms: samples, median_ms: median(samples) };
  return {
    ...common, pairs, median_paired_change_pct: median(pairs.map(pair => pair.change_pct)),
    median_ordinary_ms: median(pairs.map(pair => pair.ordinary_ms)),
    median_profiled_ms: median(pairs.map(pair => pair.profiled_ms)),
  };
}

const measurements = [];
for (const [i, workload] of workloads.entries()) measurements.push(await describe(cases[i], workload));
console.log(JSON.stringify({
  node: process.version, platform: process.platform, arch: process.arch,
  worker_sha256: createHash("sha256").update(await readFile(executable)).digest("hex"),
  cases: measurements,
}, null, 2));
