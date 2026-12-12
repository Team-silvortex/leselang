# Second poll latency per call and per batch

In the single-argument repeat of the operand-storage comparison, two adjacent
batches determined the jump from 395 to 1,570 ns. Each observation was the mean of 4,000
second calls to `Session::poll`. With 32 batches, nearest-rank p95 is the
second-largest mean. The original archive contains stage totals, so the
number and duration of individual stalls in those two batches are unknown.
[Original repeat](../baselines/2026-12-07-macos-arm64/operand-storage-outer-phases/repeat-samples.ndjson.gz)

| Candidate, single argument (ns per call, batch means) | Median of 32 batches | Pair 29 | Pair 30 |
| --- | ---: | ---: | ---: |
| Start session | 65 | 11,646 | 75 |
| First poll | 298 | 311 | 1,742 |
| Accept first reply | 49 | 2,359 | 147 |
| Second poll | 348 | 1,570 | 1,799 |
| Dispatch second request | 64 | 3,635 | 75 |
| Adjacent timestamp control | 17 | 17 | 18 |

At the median of the other 30 batches (347.17 ns), the same 4,000 calls
would have taken 1.39 ms. The two batches accumulated an extra 4.89 and
5.81 ms inside the second poll. Pair 31 returned to 348 ns. As a
sensitivity check, removing pairs 29 and 30 from both builds gives a p95
of 393 → 422 ns. All reported runs below retain every batch. Several stages
were affected, but the old timestamps cannot identify the VM operation or
OS event responsible for the delay.

## Repeating the original two-Effect benchmark

Two fresh comparisons on an Apple M2 used the original release executables,
verified by SHA-256, with alternating build order and two warmup batches.
Each measured batch ran 4,000 fresh sessions against a precompiled program.
The public-stage probe accumulates wall time in each stage. A separate run
times complete sessions with a single batch timer.

| Workload and statistic (ns) | Run 1, before → after | Run 2, before → after |
| --- | ---: | ---: |
| Zero arguments, second poll, p95 of batch means | 280 → 281 | 283 → 276 |
| One argument, second poll, p95 of batch means | 373 → 359 | 391 → 353 |
| Zero arguments, full session, median of batch means | 688 → 677 | 685 → 680 |
| One argument, full session, median of batch means | 911 → 857 | 910 → 862 |

The single-argument second poll was faster in all 64 pairs. Its paired
median change was −4.45% and −5.39%. For complete single-argument sessions
the paired median changes were −6.64% and −5.77%. The corresponding changes
for complete zero-argument sessions were −0.40% and −1.22%.
[Stage results](../baselines/2026-12-07-macos-arm64/poll-tail-outer-phases/summary.json) ·
[Stage repeat](../baselines/2026-12-07-macos-arm64/poll-tail-outer-phases/repeat-summary.json) ·
[Session results](../baselines/2026-12-07-macos-arm64/poll-tail-sessions/summary.json) ·
[Session repeat](../baselines/2026-12-07-macos-arm64/poll-tail-sessions/repeat-summary.json)

## Individual calls

The new `--poll-tails` probe records the wall time of each public second
poll. Each build and argument count contributes 128,000 ordered samples per
run. Both builds use identical measurement code. A third run (A/A) uses the
candidate executable on both sides. All three runs retain their own raw
samples. Each row below shows the first and second build's values in ns.

| Workload and statistic | Run 1 | Run 2 | A/A |
| --- | ---: | ---: | ---: |
| Zero arguments, p95 of calls | 334 → 375 | 292 → 292 | 292 → 292 |
| Zero arguments, p95 of batch means | 349 → 431 | 297 → 286 | 294 → 294 |
| One argument, p95 of calls | 500 → 417 | 375 → 375 | 375 → 375 |
| One argument, p95 of batch means | 741 → 462 | 370 → 354 | 354 → 366 |

Two single-argument baseline batches in run 1 illustrate how the statistics
diverge. In pair 15 a single poll took 1.984 ms. Dropping that one sample
would lower the batch mean from 1,069 to 573 ns. The slowest 1% of calls
accounted for 51.5% of total second-poll time. The whole batch took 8.660 ms
of wall time and 6.246 ms of thread CPU time. That difference is measured
over the entire workflow and cannot be assigned to one call.

Pair 32 set the same run's baseline batch-mean p95 of 741 ns. Its median
call took 792 ns and its p95 call took 917 ns. Of its 4,000 calls, 2,778
(69.45%) took at least 750 ns. Dropping its longest call
(47.125 µs) would still leave a 729 ns mean. A single extreme observation
can explain much of the first batch's delay, while typical calls in the
second batch were slower too. These are observations of the new runs.
[Run 1](../baselines/2026-12-07-macos-arm64/poll-tail-calls/summary.json) ·
[Run 2](../baselines/2026-12-07-macos-arm64/poll-tail-calls/repeat-summary.json) ·
[A/A](../baselines/2026-12-07-macos-arm64/poll-tail-calls/aa-summary.json)

The subsequent live-grant comparison used the same per-call probe. Its two
runs found a pooled second-poll p95 of 292 ns with zero arguments and 375 ns
with one argument on both builds. [Live-grant timings](grants.md#timing-the-retained-implementation)

## Measurement boundaries and reproduction

The driver alternates build order every pair and swaps argument-width order
every two pairs. The Rust harness timestamps the first poll, the first
accept, the second poll and an adjacent clock read. Zero-duration clock
samples are valid. In these runs the clock control had p50 0 and p95 42 ns,
so single-call percentiles have visible quantization. Times are reported
as measured, including clock overhead. Per-batch wall time includes the
entire session loop, assertions and writes to preallocated sample storage.
On macOS the probe reads thread CPU time at the batch boundaries. Sorting
and serialization happen after both widths finish.

Both programs explicitly authorize, dispatch and accept two writes. Each
session checks the terminal value against the actual host balance (2 or 4)
and remaining Fuel (997 or 995). The driver checks the write count, sample
lengths, chronological bounds and sum of all second-poll durations.
The summary includes pooled p95/p99/p99.9, the distribution of batch means,
the median within-batch p95 and the first-poll, accept and clock timings from
the session containing the worst second poll in each selected batch. Raw
arrays retain the original order. [Restore and verify the samples offline](#restore-the-archived-samples).
[Run 1 samples](../baselines/2026-12-07-macos-arm64/poll-tail-calls/samples.delta-v1.ndjson.br) ·
[Run 2 samples](../baselines/2026-12-07-macos-arm64/poll-tail-calls/repeat-samples.delta-v1.ndjson.br) ·
[A/A samples](../baselines/2026-12-07-macos-arm64/poll-tail-calls/aa-samples.delta-v1.ndjson.br)

Use two private source trees at `7b1bd91`. In the before tree, reverse the
[operand ownership change](../baselines/2026-12-07-macos-arm64/operand-storage-sessions/runtime-change.patch).
Build the ordinary benchmark in each tree and save the two executables as
`BEFORE_BINARY` and `AFTER_BINARY`. For the sampled pair, copy
`crates/leselang-vm/benches/effect-arguments.rs` and
`crates/leselang-vm/benches/support/effect_poll_tails.rs` from `952d66a`
into both trees, then rebuild and save the two sampled executables.
Run the drivers from `952d66a` sequentially after all four builds finish.
[Sampled build fingerprints](../baselines/2026-12-07-macos-arm64/poll-tail-calls/builds.json)

```sh
cargo bench --locked --offline -p leselang-vm --bench effect-arguments --no-run
node benchmarks/compare-effect-arguments.mjs BEFORE_BINARY AFTER_BINARY
node benchmarks/compare-effect-phases.mjs BEFORE_BINARY AFTER_BINARY
node benchmarks/compare-poll-tails.mjs SAMPLED_BEFORE_BINARY SAMPLED_AFTER_BINARY
node benchmarks/compare-poll-tails.mjs SAMPLED_AFTER_BINARY SAMPLED_AFTER_BINARY
node --test benchmarks/poll-tail-stats.test.mjs
```

## Restore the archived samples

From the repository root, use Node to extract a run or verify all five
archives. The [decoder](../poll-tail-archive.mjs) checks the restored
NDJSON against `samples_sha256` in the adjacent summary before writing
to stdout. The tests also recompute each summary's `sample_analysis`.

```sh
mkdir -p target
run=benchmarks/baselines/2026-12-07-macos-arm64/poll-tail-calls
node benchmarks/poll-tail-archive.mjs "$run/samples.delta-v1.ndjson.br" > target/poll-tail-samples.ndjson
node --test benchmarks/poll-tail-archive.test.mjs
```

The three runs here and the [two live-grant runs](grants.md#timing-the-retained-implementation)
use the `delta-v1` archive format. Each row replaces `poll_2_offset_ns`
in place with `poll_2_delta_ns`. The first entry of each batch keeps its
original offset. Each later interval is the difference between consecutive
start times. All other fields, row order and the final newline stay
intact. Brotli quality 10 compresses the resulting NDJSON. The five
archives occupy 4,215,944 bytes and reconstruct all 54,103,159 original
bytes. The measurement driver still emits absolute offsets.
