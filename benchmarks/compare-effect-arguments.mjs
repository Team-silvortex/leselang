import assert from "node:assert/strict";
import { comparePairs, rustToolchain } from "./paired-binaries.mjs";

const expected = new Map([
  ["args-0", [2, 997]], ["args-1", [4, 995]], ["args-8", [74, 981]],
  ["args-8-reverse", [74, 981]], ["args-8-omit-scale", [64, 983]],
]);
await comparePairs({
  suite: "effect-argument-pairs",
  toolchain: rustToolchain(),
  modes: [...expected.keys()],
  configuration: { pairs: 32, warmup_rounds_per_mode: 2, sessions_per_batch: 4_000 },
  args: pair => [String(pair % expected.size)],
  units(sample) {
    const [total, fuel] = expected.get(sample.mode);
    assert.equal(sample.sessions, 4_000);
    assert.equal(sample.calls, 2 * sample.sessions);
    assert.equal(sample.total, total);
    assert.equal(sample.fuel_left, fuel);
    return sample.sessions;
  },
});
