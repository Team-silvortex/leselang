import assert from "node:assert/strict";
import test from "node:test";
import { summarizePairs } from "./compare-dotnet-startup.mjs";

const row = (round, build, ticks, suite) => ({ round, build, suite_process_ns: suite,
  cases: { cancelled: {
    primary: { spawn_call_ns: ticks, startup_ns: ticks + 5, worker_profile: null },
    read_draft: { spawn_call_ns: ticks + 1, startup_ns: ticks + 3 },
    read_publication: { spawn_call_ns: ticks + 2, startup_ns: ticks + 3 },
  } } });

test("pairs reversed round order and splits all launches, including interrupted primaries", () => {
  const rows = [row(1, "after", 4, 60), row(1, "before", 10, 100), row(2, "before", 8, 200), row(2, "after", 2, 150)];
  const result = summarizePairs(rows, true);
  assert.deepEqual(result.spawn_call_ns.before, { p50: 30, p95: null });
  assert.equal(result.spawn_call_ns.after.p50, 12);
  assert.equal(result.ready_wait_ns.before.p50, 8);
  assert.equal(result.ready_wait_ns.after.p50, 8);
  assert.equal(result.startup_ns.before.p50, 38);
  assert.equal(result.startup_ns.after.p50, 20);
  assert.equal(result.startup_ns.faster_pairs, 2);
  assert.equal(result.ready_wait_ns.faster_pairs, 0);
  assert.equal(result.suite_ns.paired_median_change_pct, -32.5);
  assert.deepEqual(summarizePairs(rows, false), { suite_ns: result.suite_ns });
});

test("requires one measurement from each build at each round", () => {
  const first = row(1, "before", 0, 1);
  assert.throws(() => summarizePairs([first], false), /incomplete pair/);
  assert.throws(() => summarizePairs([first, row(2, "after", 0, 1)], false), /missing or duplicate/);
});
