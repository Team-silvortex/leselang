# Evaluating and storing a single Effect operand

This experiment follows the [request preparation comparison](README.md#inside-request-preparation).
It uses the same precompiled two-call program, with either no operand or
the integer literal `left: 1`. The baseline executable has SHA-256
`84c9e351d0208d65e5ce60d4e5a6f6b45430a00268826a8dcaea5e66b4b5a53e`.
On the Apple M2 each pair alternated build order, warmed each workload twice,
then timed 4,000 fresh sessions per build. Each run checked the two host
writes, the result and the final host state (2 or 4), and remaining Fuel
(997 or 995 out of 1,000).

## Measurement boundaries

The `--operand` probe covers the second request, from entry into the HIR
operand loop through storing the evaluated row. It times reserving storage,
matching the supplied name, interpreting the expression, checking that its
value is scalar and charging its copy cost, and storing the row. The final
interval includes leaving the loop. Domain validation and conversion into
an independently owned VM request follow these intervals. The zero-argument
case records only container initialization, the empty loop and the clock
control. The benchmark checks that it saw precisely the expected marks.

These numbers describe an integer literal. Expressions that read a field,
copy a string or evaluate other operands do different work. Adjacent reads
of the same clock give the timing floor. Independent whole-session runs use
one batch timer and the ordinary release build.

| Single operand, second poll | Baseline (ns) | Final (ns) |
| --- | ---: | ---: |
| Reserve temporary operand storage | 31.45 | 30.96 |
| Match the supplied name | 23.63 | 23.59 |
| Interpret the integer literal | 19.30 | 19.42 |
| Check the scalar and charge the copy cost | 18.02 | 17.88 |
| Store the evaluated row and leave the loop | 18.17 | 18.16 |
| Clock control | 17.92 | 18.29 |

The table reports medians of batch means in ns per session. The paired median changes
for all five work intervals were within 1%. The coarser `--prepare` probe
located the change at the VM handoff. Taking ownership of the evaluated
arguments and dropping temporary storage fell from 58.81 to 26.87 ns,
faster in all 32 pairs. The coarser probe also measured 116.09 → 66.03 ns
for its combined evaluation interval. The HIR code for that interval is
identical in the two builds, and the finer probe did not reproduce a change
of that size. Each probe adds different clock boundaries. Use the ordinary
builds below for the net effect.
[Operand intervals](../baselines/2026-12-07-macos-arm64/second-poll-operand/summary.json) ·
[Raw samples](../baselines/2026-12-07-macos-arm64/second-poll-operand/samples.ndjson.gz) ·
[Request preparation intervals](../baselines/2026-12-07-macos-arm64/second-poll-operand/preparation-summary.json)

## Allocation and ownership

The baseline allocates a HIR operand row and copies `left` into a separately
allocated string when the VM takes ownership. On this target the conversion
reuses the row buffer, shrinking it to fit the VM's original row layout.
The retained implementation stores short names directly alongside their
owned scalar value. Longer names use an owned boxed string. The HIR evaluator,
its buffer and the dimensions of the public request stay the same.

| Allocation probe, per request-producing poll | Before | After |
| --- | ---: | ---: |
| Zero arguments, allocations / reallocations | 1 / 0 | 1 / 0 |
| One integer, allocations / reallocations | 3 / 1 | 2 / 0 |
| Zero arguments, requested bytes | 192 | 192 |
| One integer, requested bytes | 316 | 256 |

Both the first and the second poll produced these counts in all three
measured rounds. Requested bytes include the size passed to `realloc`.
Peak live memory is a separate measurement. On this 64-bit build,
`left` fits inside the row and the final VM row has the same stride as
the HIR row. Reading a detached request still works after the host, program
and session have been dropped. The independent Consumer exercises names
around the inline limit and the 64-byte maximum.

The size tradeoff is 56 → 64 bytes per stored VM argument row on this build.
`Arguments` remains 24 bytes and `Request` remains 80 bytes. Names up to
23 bytes fit inline here. On a 32-bit target the inline limit is 11 bytes.
In a separate two-Effect workload, the callback read each operand through
`Arguments::get`. For 23-, 24- and 64-byte names, median paired session
time fell by 6.29%, 4.74% and 2.83%. Each case performed both writes,
returned the actual balance of 4 and retained 995 Fuel.
[Lookup measurements](../baselines/2026-12-07-macos-arm64/operand-storage-sessions/get-summary.json) ·
[Lookup samples](../baselines/2026-12-07-macos-arm64/operand-storage-sessions/get-samples.ndjson.gz)

## Whole sessions and the second public poll

Each run used 32 alternating pairs on an Apple M2 with Rust 1.98.0.
Times below are medians of the batch means. Percentages are medians of the
changes computed within each pair.

| Workload | First run, before → after (ns) | Paired change | Repeat, before → after (ns) | Paired change |
| --- | ---: | ---: | ---: | ---: |
| Zero arguments, whole session | 689.06 → 672.42 | −2.07% | 671.56 → 664.05 | −1.11% |
| Zero arguments, second public poll | 260.64 → 263.05 | +0.46% | 266.78 → 269.00 | +0.68% |
| One integer, whole session | 910.97 → 849.17 | −6.23% | 895.57 → 838.99 | −4.89% |
| One integer, second public poll | 357.29 → 336.58 | −5.72% | 368.43 → 347.86 | −4.50% |

The single-argument session improved in 29/32 and 32/32 pairs. The wide
controls (eight ordered, eight reversed, seven supplied with one optional
omission) improved by 5.60% to 9.69% across the two runs. Single-argument
whole-session batch p95 fell on both runs. Second-poll batch p95 for one
argument went from 370 to 356 ns in the first run, and from 395 to 1,570 ns
in the repeat. All batches in those runs are included. They measure variation
between batches of 4,000 sessions. An earlier session run overlapped a probe
build and was replaced by a fresh run with the same binaries.
[Whole sessions](../baselines/2026-12-07-macos-arm64/operand-storage-sessions/summary.json) ·
[Repeated sessions](../baselines/2026-12-07-macos-arm64/operand-storage-sessions/repeat-summary.json) ·
[Public polls](../baselines/2026-12-07-macos-arm64/operand-storage-outer-phases/summary.json) ·
[Repeated public polls](../baselines/2026-12-07-macos-arm64/operand-storage-outer-phases/repeat-summary.json)

The follow-up identifies the two batches behind the 1,570 ns result and
repeats the comparison with individual calls recorded in order.
[Second poll latency per call and per batch](tails.md)

An earlier prototype kept the entire single row inline in the HIR and VM
request objects. Reserving temporary storage fell from 30.57 to 17.61 ns.
It enlarged the common request representation. Complete zero-argument sessions
took 5.46% and 4.38% longer in the two runs, and all three wide controls
regressed by at least 2%. That representation was discarded.
[Prototype operand intervals](../baselines/2026-12-07-macos-arm64/second-poll-operand/prototype-summary.json) ·
[Prototype sessions](../baselines/2026-12-07-macos-arm64/operand-storage-sessions/prototype-summary.json) ·
[Repeated prototype sessions](../baselines/2026-12-07-macos-arm64/operand-storage-sessions/prototype-repeat-summary.json)

## Reproduce

Use the same drivers for both trees. The probe builder inserts markers in
temporary copies. For the ordinary session and public poll comparisons, run
`cargo bench --locked --offline -p leselang-vm --bench effect-arguments --no-run`
in each tree and use the executable paths printed by Cargo. Start both trees
at this experiment's final revision, `7b1bd91`. To reconstruct its baseline,
reverse the archived
[two-file runtime change](../baselines/2026-12-07-macos-arm64/operand-storage-sessions/runtime-change.patch)
in a private copy before building. Release binary digests are in the summaries.

```sh
python3 benchmarks/second-poll/build.py --operand BEFORE_CHECKOUT target/before-operand
python3 benchmarks/second-poll/build.py --operand AFTER_CHECKOUT target/after-operand
node benchmarks/compare-second-poll.mjs --operand target/before-operand target/after-operand
node benchmarks/compare-effect-arguments.mjs BEFORE_BINARY AFTER_BINARY
node benchmarks/compare-effect-phases.mjs BEFORE_BINARY AFTER_BINARY
cargo bench --locked --offline -p leselang-vm --bench effect-allocations -- --check-polls
```
