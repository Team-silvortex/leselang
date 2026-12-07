import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { createReportStore, openReportReader } from "../consumer/javascript/agent/report-pages.mjs";

const executable = resolve(process.argv[2] ?? "target/release/leselang-agent-worker");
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
  return { body, store, samples: [] };
});

for (let round = 0; round <= 5; round++) {
  for (let offset = 0; offset < workloads.length; offset++) {
    const { store, body, samples } = workloads[(round + offset) % workloads.length];
    const reader = openReportReader(store, { executable, grants: () => ["reports.read"] });
    try {
      const signal = new AbortController().signal;
      const start = performance.now();
      const result = await reader.read(signal);
      const elapsed = performance.now() - start;
      assert.equal(result, body);
      if (round > 0) samples.push(Number(elapsed.toFixed(2)));
    } finally {
      reader.close();
    }
  }
}

console.log(JSON.stringify({
  node: process.version, platform: process.platform, arch: process.arch,
  worker_sha256: createHash("sha256").update(await readFile(executable)).digest("hex"),
  cases: cases.map((input, i) => ({
    ...input, sessions: 1 + input.pages, samples_ms: workloads[i].samples,
    median_ms: workloads[i].samples.toSorted((a, b) => a - b)[2],
  })),
}, null, 2));
