import assert from "node:assert/strict";
import { comparePairs, rustToolchain } from "./paired-binaries.mjs";

const pollStages = ["enter", "preflight", "restore-bind", "select", "prepare", "resume-exit", "deliver", "clock"];
const prepareStages = ["operation", "schema", "arguments", "signature", "evaluate", "domain", "own", "clock"];
const profiles = {
  poll: {
    suite: "second-poll", stages: [pollStages, pollStages],
    clock: "adjacent marks immediately after second poll",
  },
  prepare: {
    suite: "second-poll-prepare", stages: [prepareStages, prepareStages],
    clock: "adjacent marks at the end of request preparation",
  },
  operand: {
    suite: "second-poll-operand",
    stages: [
      ["reserve", "empty-loop", "clock"],
      ["reserve", "match", "interpret", "charge", "store", "clock"],
    ],
    clock: "adjacent marks after the operand loop and before domain validation",
  },
};
const args = process.argv.slice(2);
const key = args[0]?.startsWith("--") ? args.shift().slice(2) : "poll";
assert.ok(Object.hasOwn(profiles, key), "unknown second-poll profile");
const profile = profiles[key];
const widths = [0, 1];
await comparePairs({
  suite: profile.suite,
  paths: args,
  toolchain: rustToolchain(),
  modes: widths.flatMap(width => profile.stages[width].map(stage => `args-${width}/${stage}`)),
  configuration: {
    pairs: 32, warmup_rounds_per_mode: 2, sessions_per_batch: 4_000,
    clock_control: profile.clock,
  },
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
