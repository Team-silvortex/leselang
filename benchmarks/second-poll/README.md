# Inside the second Effect poll

The same precompiled program calls `canvas.update` twice. After the caller
accepts the first receipt, the second `Session::poll` restores the suspended
computation and produces the next pending request. The caller then authorizes
and dispatches it. Each run checks two writes, the returned value, the final
host state and remaining Fuel. With no arguments the result and host state
are both 2, with 997 of 1,000 Fuel left. With one integer they are both 4,
with 995 Fuel left.

## Measurements on 2026-12-07

Apple M2, macOS arm64, Rust 1.98.0, optimized builds. Each of 32 pairs
alternated build order (AB, BA), with two warm-up batches and 4,000 fresh
sessions per measured batch per workload. Times are medians of batch means.
Percent changes below are medians of within-pair changes.
The baseline was built from `39cffec` and matches the binary used for the
preceding public-call measurements. Both rows used the same two binaries.
Only the second row enabled the public-call timers.

| Measured boundary | Zero arguments, before → after (ns) | Paired change | One integer, before → after (ns) | Paired change |
| --- | ---: | ---: | ---: | ---: |
| Whole session, with one timer around the batch | 749.36 → 704.08 | −6.33% | 1,083.42 → 1,005.59 | −8.36% |
| Second public `poll`, with timers around the public calls | 306.99 → 282.85 | −8.56% | 463.15 → 425.37 | −8.49% |

The whole-session comparison was faster in 31/32 zero-argument pairs and
28/32 one-argument pairs. The eight ordered, eight reversed and seven-of-eight
optional-argument controls also improved, by 2.86%, 3.53% and 2.20%.
[Whole-session summary and binary digests](../baselines/2026-12-07-macos-arm64/second-poll-sessions/summary.json) ·
[Whole-session samples](../baselines/2026-12-07-macos-arm64/second-poll-sessions/samples.ndjson.gz) ·
[Public call summary](../baselines/2026-12-07-macos-arm64/second-poll-outer-phases/summary.json) ·
[Public call samples](../baselines/2026-12-07-macos-arm64/second-poll-outer-phases/samples.ndjson.gz)

A second 32-pair run of the same binaries reproduced the median improvements.
Whole sessions took 5.91% less time with zero arguments and 8.37% less with
one. The second public poll improved by 8.10% and 9.60%, respectively.
Two batch p95s changed direction. For a whole one-argument session the first
run measured 1,156 → 1,253 ns and the repeat measured 1,697 → 1,574 ns.
For the zero-argument second poll those runs measured 351 → 387 ns and
324 → 306 ns. Each p95 describes variation between 32 batch means.
Those runs retained only batch totals. The later tail probe records each
second poll in call order. [Per-call measurements and batching](tails.md)
[Repeat session summary](../baselines/2026-12-07-macos-arm64/second-poll-sessions/repeat-summary.json) ·
[Repeat session samples](../baselines/2026-12-07-macos-arm64/second-poll-sessions/repeat-samples.ndjson.gz) ·
[Repeat public call summary](../baselines/2026-12-07-macos-arm64/second-poll-outer-phases/repeat-summary.json) ·
[Repeat public call samples](../baselines/2026-12-07-macos-arm64/second-poll-outer-phases/repeat-samples.ndjson.gz)

### Where the second poll spends time

A separate build places consecutive clock marks on the successful resume
path. Each stage includes the overhead of a timestamp. Two adjacent marks
after the poll measured about 18 ns. The table gives the observed intervals
without subtracting that control. Use the independently measured public call
and whole session above for the change users experience.

| Consecutive intervals inside the poll | Zero, before → after (ns) | One, before → after (ns) |
| --- | ---: | ---: |
| Enter the session and reach stacked resume | 27.9 → 28.1 | 27.9 → 27.9 |
| Check saved frame bodies and current permissions at every candidate Effect | 65.0 → 46.6 | 83.5 → 53.4 |
| Restore the saved scope, charge Fuel and bind the first reply | 116.8 → 119.1 | 102.1 → 101.7 |
| Select the next call and charge its root | 19.6 → 19.7 | 19.6 → 19.7 |
| Prepare the request, including signature checks and argument evaluation | 50.4 → 58.1 | 217.1 → 207.9 |
| Leave the restored scope and return the request to the session | 70.0 → 70.0 | 70.7 → 72.4 |
| Correlate and return the pending request to the caller | 48.2 → 48.7 | 48.9 → 49.0 |

With zero arguments, restoring the scope and binding the first reply took
the largest share, 29.3% before and 30.5% after. With one integer, preparing
the request dominated at 38.1% before and 39.0% after. These are median
per-batch shares of the seven intervals in the table. The largest saving for
both workloads came from the checks before restoration, faster in all 32
pairs. Zero-argument request preparation itself took about 8 ns longer in all
32 pairs. The whole-session timing includes that cost.
[Internal stage distributions](../baselines/2026-12-07-macos-arm64/second-poll/summary.json) ·
[Internal stage samples](../baselines/2026-12-07-macos-arm64/second-poll/samples.ndjson.gz)

## Preparing the next request

The next comparison starts from the candidate above (ordinary binary SHA-256
`0b5160728ea50efc34b1a6276ce4c768328b2b577e204b015d5a0677dc3e95b9`).
To recreate this baseline from the combined changes, keep the same HIR and
benchmark code in a separate copy and use the versions of
`crates/leselang-vm/src/embedding.rs` and
`crates/leselang-vm/src/embedding/environment.rs` from `39cffec`.
The embedding adapter passes a borrowed parameter slice to the HIR evaluator.
For a single declared parameter, it now constructs that view on the stack.
The registered signature still determines names, domains and required flags,
including when a caller omits an optional argument.

Both runs used the same two precompiled programs, warm-ups, batch size and
alternating build order as above. Each number in the change columns is the
median of 32 paired changes. The public poll includes restoring the first
reply and returning the second pending request.

| Workload | First run, median ns before → after | Paired change | Repeat, median ns before → after | Paired change |
| --- | ---: | ---: | ---: | ---: |
| Zero arguments, whole session | 678.28 → 677.77 | −0.41% | 672.31 → 672.53 | +0.24% |
| Zero arguments, second public poll | 282.6 → 281.4 | −1.22% | 267.6 → 260.7 | −2.34% |
| One integer, whole session | 971.24 → 909.73 | −5.68% | 965.79 → 903.98 | −8.04% |
| One integer, second public poll | 425.91 → 389.40 | −8.00% | 391.77 → 358.10 | −7.96% |

The single-argument session improved in 26/32 pairs on the first run and
28/32 on the repeat. Its batch p95 fell on both runs. The zero-argument
second poll's batch p95 rose on both runs (624 → 686 and 278 → 287 ns).
The wide controls (eight ordered, eight reversed and seven supplied with
one optional omission) had median paired changes between −0.18% and +0.62%.
[First session run](../baselines/2026-12-07-macos-arm64/request-preparation-sessions/summary.json) ·
[Repeat session run](../baselines/2026-12-07-macos-arm64/request-preparation-sessions/repeat-summary.json) ·
[First public poll run](../baselines/2026-12-07-macos-arm64/request-preparation-outer-phases/summary.json) ·
[Repeat public poll run](../baselines/2026-12-07-macos-arm64/request-preparation-outer-phases/repeat-summary.json)

### Inside request preparation

The `--prepare` probe times seven adjacent intervals inside the second
call to `Env::prepare_effect`. The first request has already been accepted.
Correlation, authorization of the new pending request and the host handler
all follow the final mark. The same workload, measured with only the public
call timers above, gives the cost of the complete second poll.

| Measured interval | Zero, before → after (ns) | One, before → after (ns) |
| --- | ---: | ---: |
| Select the operation and check the live grant | 29.9 → 29.7 | 29.7 → 30.5 |
| Construct the borrowed signature | 20.8 → 21.1 | 33.7 → 20.8 |
| Check the scope, argument structure and names | 27.0 → 25.8 | 39.0 → 35.6 |
| Match submitted names to the signature | 22.4 → 22.5 | 29.3 → 28.4 |
| Evaluate and store operands, including Fuel charges | 19.5 → 20.1 | 74.4 → 66.1 |
| Check domains and return the evaluated call | 19.7 → 20.4 | 24.4 → 21.2 |
| Move values and copy names into the owned request, drop temporaries | 20.1 → 20.6 | 74.6 → 59.0 |
| Control, two adjacent clock reads | 18.9 → 18.7 | 20.6 → 20.4 |

Each interval includes a clock read. Several empty-argument intervals are
close to the control. For one argument, building the signature was faster
in every pair. The original temporary parameter vector was allocated during
signature construction and released on the way out of request preparation.
After the change the largest interval is evaluating and storing operands,
followed by constructing the owned request and dropping temporaries. The
individual intervals also reflect code layout and timing overhead.
[Stage distributions](../baselines/2026-12-07-macos-arm64/second-poll-prepare/summary.json) ·
[Raw stage samples](../baselines/2026-12-07-macos-arm64/second-poll-prepare/samples.ndjson.gz)

The [operand measurements](operand.md) split evaluation from storing a
scalar and track the allocation through the handoff to the pending request.

## Reproduce

Use the same drivers for both revisions. From each checkout, build the
ordinary benchmark and record the executable path printed by Cargo. Then
pass those two executables to the whole-session and public-call drivers.

```sh
cargo bench --locked --offline -p leselang-vm --bench effect-arguments --no-run
node benchmarks/compare-effect-arguments.mjs BEFORE_BINARY AFTER_BINARY
node benchmarks/compare-effect-phases.mjs BEFORE_BINARY AFTER_BINARY
```

To measure inside the second poll, run the commands below from the checkout
containing this guide. The builder copies the selected source into a temporary
directory, applies the same [clock marks](markers.patch), builds the executable
and removes the private source and Cargo target. Use new output paths. The
ordinary release build has no internal timers. Each comparison writes a JSON
summary and raw NDJSON under `target/benchmarks/`.

```sh
python3 benchmarks/second-poll/build.py BEFORE_CHECKOUT target/before-second-poll
python3 benchmarks/second-poll/build.py AFTER_CHECKOUT target/after-second-poll
node benchmarks/compare-second-poll.mjs target/before-second-poll target/after-second-poll
```

To reproduce the intervals inside request preparation, use `--prepare` for
both builds and their comparison.

```sh
python3 benchmarks/second-poll/build.py --prepare BEFORE_CHECKOUT target/before-prepare
python3 benchmarks/second-poll/build.py --prepare AFTER_CHECKOUT target/after-prepare
node benchmarks/compare-second-poll.mjs --prepare target/before-prepare target/after-prepare
```
