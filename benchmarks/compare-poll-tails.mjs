import assert from "node:assert/strict";
import { comparePairs, rustToolchain } from "./paired-binaries.mjs";
import { summarizeTails } from "./poll-tail-stats.mjs";

const sessions = 4_000;
const durations = ["poll_1_ns", "accept_1_ns", "poll_2_ns", "clock_ns"];
const nonnegativeNs = ns => Number.isSafeInteger(ns) && ns >= 0;
const sum = values => values.reduce((total, ns) => total + ns, 0);

await comparePairs({
  suite: "second-poll-tails",
  modes: ["args-0", "args-1"],
  toolchain: rustToolchain(),
  configuration: { pairs: 32, sessions_per_batch: sessions, warmup_rounds_per_mode: 2,
    width_order: "flip every two pairs, independent of alternating build order",
    clock_control: "adjacent timestamps immediately after the second poll",
    batch_thread_cpu: "nanoseconds on macOS when available, otherwise null" },
  args: pair => [String(Math.floor(pair / 2) % 2), "--poll-tails"],
  summarizeSamples: summarizeTails,
  units(row) {
    const single = row.mode === "args-1";
    assert.equal(row.sessions, sessions);
    assert.equal(row.calls, 2 * sessions);
    assert.equal(row.total, single ? 4 : 2);
    assert.equal(row.fuel_left, single ? 995 : 997);
    assert.ok(nonnegativeNs(row.batch_elapsed_ns) && row.batch_elapsed_ns > 0);
    assert.ok(row.batch_thread_cpu_ns === null || nonnegativeNs(row.batch_thread_cpu_ns));
    for (const field of [...durations, "poll_2_offset_ns"]) {
      assert.ok(Array.isArray(row[field]) && row[field].length === sessions, field);
      assert.ok(row[field].every(nonnegativeNs), field);
    }
    assert.equal(row.elapsed_ns, sum(row.poll_2_ns));
    assert.ok(sum(durations.map(field => sum(row[field]))) <= row.batch_elapsed_ns);
    let previousEnd = 0;
    for (let i = 0; i < sessions; i++) {
      const start = row.poll_2_offset_ns[i];
      assert.ok(start >= previousEnd + row.poll_1_ns[i] + row.accept_1_ns[i]);
      previousEnd = start + row.poll_2_ns[i] + row.clock_ns[i];
    }
    assert.ok(previousEnd <= row.batch_elapsed_ns);
    return sessions;
  },
});
