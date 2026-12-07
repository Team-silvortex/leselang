import assert from "node:assert/strict";
import test from "node:test";
import { summarizeTails } from "./poll-tail-stats.mjs";

function row(pair, poll, mode = "args-1", build = "after") {
  const sessions = poll.length;
  return {
    pair, build, mode, sessions,
    batch_elapsed_ns: 100_000 * sessions, batch_thread_cpu_ns: null,
    poll_2_ns: poll, poll_1_ns: Array(sessions).fill(12),
    accept_1_ns: Array(sessions).fill(8), clock_ns: Array(sessions).fill(0),
    poll_2_offset_ns: poll.map((_, i) => 100_000 * i),
  };
}

test("identical batch means distinguish one rare delay from an entire slower batch", () => {
  const rare = Array(100).fill(1);
  rare[13] = 901;
  const steady = Array(100).fill(10);
  const spike = row(1, rare);
  spike.batch_thread_cpu_ns = 25_000;
  spike.accept_1_ns[13] = 11;
  const groups = summarizeTails([spike, row(1, steady, "args-1", "before"), row(1, [3], "args-0")]);
  const { before, after } = groups["args-1"];
  assert.deepEqual(before.poll_2_batch_mean_ns, after.poll_2_batch_mean_ns);
  assert.deepEqual(after.poll_2_call_ns, { p50: 1, p95: 1, p99: 1, p999: 901, max: 901 });
  assert.equal(before.poll_2_call_ns.p95, 10);
  assert.equal(before.by_batch_mean.max.top_1pct_share, 0.01);
  const batch = after.by_batch_mean.max;
  assert.equal(batch.top_1pct_share, 0.901);
  assert.equal(batch.mean_without_max_ns, 1);
  assert.equal(batch.max_index, 13);
  assert.equal(batch.max_offset_ns, 1_300_000);
  assert.equal(batch.batch_elapsed_ns, 10_000_000);
  assert.equal(batch.batch_thread_cpu_ns, 25_000);
  assert.deepEqual(batch.at_max, { poll_1_ns: 12, accept_1_ns: 11, clock_ns: 0 });
  assert.equal(groups["args-0"].after.poll_2_call_ns.p50, 3);
  assert.equal(groups["args-0"].after.by_batch_mean.max.mean_without_max_ns, null);
  assert.equal(before.by_batch_mean.max.batch_thread_cpu_ns, null);
  assert.equal(after.reference_call_ns.clock_ns.max, 0);
});

test("nearest-rank p95 of batch means picks the actual determining batch", () => {
  const rows = Array.from({ length: 18 }, (_, i) => row(i + 1, Array(100).fill(10)));
  const rare = Array(100).fill(10);
  rare[99] = 1010;
  rows.push(row(19, rare), row(20, Array(100).fill(31)));
  const s = summarizeTails(rows.reverse())["args-1"].after;
  assert.deepEqual([s.batches, s.calls], [20, 2000]);
  assert.equal(s.median_poll_2_batch_p95_ns, 10);
  assert.equal(s.poll_2_call_ns.p95, 31);
  assert.deepEqual(s.poll_2_batch_mean_ns, { p50: 10, p95: 20, max: 31 });
  assert.equal(s.by_batch_mean.p95.pair, 19);
  assert.equal(s.by_batch_mean.p95.poll_2_p95_ns, 10);
  assert.equal(s.by_batch_mean.p95.poll_2_max_ns, 1010);
  assert.equal(s.by_batch_mean.max.pair, 20);
  assert.equal(s.by_batch_mean.max.poll_2_p50_ns, 31);
  assert.equal(s.by_batch_mean.max.max_index, 0);
});
