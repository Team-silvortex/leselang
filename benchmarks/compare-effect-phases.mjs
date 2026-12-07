import assert from "node:assert/strict";
import { comparePairs, rustToolchain } from "./paired-binaries.mjs";

const stages = ["start", "poll-1", "authorize-1", "dispatch-1", "accept-1",
  "poll-2", "authorize-2", "dispatch-2", "accept-2", "poll-final", "verify-drop", "clock"];
const widths = [0, 1];

await comparePairs({
  suite: "short-effect-phases",
  toolchain: rustToolchain(),
  modes: widths.flatMap(width => stages.map(stage => `args-${width}/${stage}`)),
  configuration: { pairs: 32, warmup_rounds_per_mode: 2, sessions_per_batch: 4_000,
    clock_control: "adjacent timestamps after verification and session drop" },
  args: pair => [String(pair % widths.length), "--phases"],
  units(sample) {
    const width = Number(sample.mode.split("/")[0].slice(5));
    assert.equal(sample.sessions, 4_000);
    assert.equal(sample.calls, 2 * sample.sessions);
    assert.equal(sample.total, 2 + width * (width + 1));
    assert.equal(sample.fuel_left, 997 - 2 * width);
    return sample.sessions;
  },
});
