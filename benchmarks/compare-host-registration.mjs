import assert from "node:assert/strict";
import { comparePairs, rustToolchain } from "./paired-binaries.mjs";

const sizes = [1, 25, 32, 64];
await comparePairs({
  suite: "host-registration",
  modes: sizes.map(String),
  configuration: { pairs: 24, warmup_rounds_per_process: 2, operations_per_registry: sizes,
    parameters_per_operation: 1, registries_per_batch: sizes.map(n => Math.floor(4096 / n)) },
  toolchain: rustToolchain(),
  args: pair => [String(pair % sizes.length)],
  units(sample) {
    assert.equal(sample.registries, Math.floor(4096 / Number(sample.mode)));
    return sample.registries;
  },
});
