// Compare two Cargo bench-profile builds of the Rust session-log workload.
import assert from "node:assert/strict";
import { comparePairs, rustToolchain } from "./paired-binaries.mjs";

const batch = 4_000;
const warmup = 2;
await comparePairs({
  suite: "embedding-pairs",
  toolchain: rustToolchain(),
  modes: ["off", "filtered", "on", "jsonl"],
  configuration: { pairs: 32, warmup_rounds_per_process: warmup, sessions_per_batch: batch },
  env: { LESE_LOG_BENCH_BATCH: String(batch), LESE_LOG_BENCH_SAMPLES: "1", LESE_LOG_BENCH_WARMUP: String(warmup) },
  units(sample) {
    assert.equal(sample.workload, "rust_two_effects");
    assert.equal(sample.round, 1);
    assert.equal(sample.sessions, batch);
    assert.equal(sample.records, ["on", "jsonl"].includes(sample.mode) ? 10 * batch : 0);
    return sample.sessions;
  },
});
