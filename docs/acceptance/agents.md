# Agent Acceptance Records

These dated records retain their original application, platform, source and test
scope. Historical counts describe the named milestone, not the current suite.
Follow the linked source guides for current setup and contracts; see the
[acceptance index](README.md) for other components. Paths under `target/` identify
local ignored evidence and are not distributed artifacts. References within a
record to “this guide” or “above” retain the context of its linked source guide.

## 2026-12-30 — Rust catalog child deadlines

The 0.5.2 compatibility run had one failure in the old Rust caller. The
example expected `prefix` on stdout and saw no bytes. The log did not
record which error it received or whether the child had written anything.
The example tree was identical at `8452f42`, `18e6d83` and `a39eaab`.

On macOS arm64 we ran the same [capture loop](../../consumer/examples/catalog_agent/process.rs)
with a one-second budget. A local child blocked before writing returned
empty buffers after 1.005 s. Blocking after both writes retained `prefix`
and `trace` after 1.006 s. Delaying the first write reproduced the failed
assertion. This demonstrates a dependency on startup order. The cause of
the earlier failure remains unknown.

The [Unix tests](../../consumer/examples/catalog_agent/tests.rs) separate
the three observations.

- A silent child must reach the real one-second deadline and stop within
  three seconds. Both buffers must remain empty.
- The test can trigger the same expiry branch after both pipe readers
  deliver their bytes. It checks the exact prefixes and the partial-outcome
  error. Expiry does not wait for future output in production.
- Delaying an oversized stream also made the old one-second check report
  a timeout before the limit was reached. The two limit cases use the
  normal host budget and still require a return within three seconds.
  They check the limit error and exactly 33 or 131,073 retained bytes,
  including one excess byte on the affected pipe.

Twelve runs of the two focused tests alternated between one and two test
threads. All 24 passed. The full catalog example passed 60 tests on the
same worktree. These checks cover the current caller on macOS arm64.
They do not turn the historical failure into a pass.

The example still uses a 30-second wall-clock limit and stops only the
direct child. The tests make no guarantee about when a busy machine
will schedule a child. They do not replay a failed operation.

```sh
cargo test --locked --offline --profile lean --target-dir target --jobs 1 \
  --manifest-path consumer/Cargo.toml --example catalog_agent -- \
  tests::subprocess::direct_child_capture --test-threads=1
```

## 2026-12-20 — 0.5.0 candidate inventory

**Repeated calls took less time at the paired median. Cold starts and
p95 remain variable.** Every sequential comparison favored the candidate
at the paired median, across two sets, four trials, two tasks and two
modes. The gain ranged from 3.70% to 6.68% in the first set and 1.44% to
1.88% on a busier recheck. A new worker per task remains the default.

### Comparing the workers

We used the [clean candidate](README.md#2026-12-20--leselang-050-release-candidate)
as driver and changed only the Release executable. The [0.4.9 worker](0.4.9-macos-arm64.json)
was `9f2dce46` and the [0.5.0 worker](0.5.0-macos-arm64.json) was
`71fccd0f`. Both ran with the same compiled SDK JavaScript (`c3a69e29`),
bindings, operations, stock ledger, fixtures and verifier on the Apple M2.
The commands reversed the executable arguments on trials two and four.
The two executables traded equal-length paths before trial three.
Each task kept its grants, expected Effect count and ledger checks.

Tables show p50 / p95 in microseconds. Each percentage is the median
of per-pair percentage changes. The ordinary invocation includes
verification with profiling off. The first set and the recheck used
one driver at a time. Other system load varied, so compare the two
arms within each set. Each fresh row contains four trials of 256 pairs.
Each sequential row has four trials of 1,024 pairs including 64 planned
process starts per arm.

| Task | Worker mode | First set, 0.4.9 → 0.5.0 | Paired | Recheck, 0.4.9 → 0.5.0 | Paired |
| --- | --- | ---: | ---: | ---: | ---: |
| Read | Fresh | 2870 / 6264 → 2786 / 6384 | −0.91% | 6309 / 12795 → 6332 / 12971 | −0.12% |
| Read | v1 | 183 / 386 → 162 / 383 | −4.92% | 328 / 709 → 325 / 771 | −1.44% |
| Read | v2 | 194 / 402 → 172 / 403 | −5.37% | 315 / 1045 → 312 / 962 | −1.88% |
| Reserve + read | Fresh | 2970 / 6773 → 2908 / 6556 | −0.77% | 6521 / 12401 → 6563 / 12727 | +0.10% |
| Reserve + read | v1 | 249 / 482 → 227 / 484 | −6.68% | 458 / 1431 → 454 / 1552 | −1.59% |
| Reserve + read | v2 | 266 / 558 → 245 / 547 | −3.70% | 417 / 1038 → 408 / 1153 | −1.72% |

The largest sequential p95 increase was 121 µs for v1 reservations on the
recheck. Its 95% interval ranged from −100 to +402 µs. All eight sequential
p95 differences had intervals spanning zero with 10,000 [process-block
resamples](../../benchmarks/worker-reuse/tail.mjs). Fresh read p95 rose
by 119 and 176 µs when pooling each set. In the first set the four
individual read p95 differences were −968, −747, −68 and −2 µs. The
control p95 ranged from 2,725 to 9,408 µs. Pooling ranks the individual
calls across those different conditions. In the recheck the four
differences were +2,547, −5,884, −606 and +586 µs.

### Launch, delivery and exit

A separate replay with a new process and ledger measured these phases.
The wait starts when the synchronous spawn call returns and ends on
readiness. The phase quantiles cannot be added to reconstruct an
ordinary invocation.

| Task | Phase | First set, 0.4.9 → 0.5.0 | Paired | Recheck, 0.4.9 → 0.5.0 | Paired |
| --- | --- | ---: | ---: | ---: | ---: |
| Read | Spawn | 356 / 833 → 357 / 844 | −0.36% | 873 / 3650 → 877 / 3682 | +0.54% |
| Read | Wait | 1806 / 3734 → 1815 / 3664 | +0.94% | 3676 / 7439 → 3675 / 6466 | +0.09% |
| Read | Exchange | 118 / 294 → 108 / 287 | −2.16% | 274 / 560 → 270 / 527 | −1.72% |
| Read | Shutdown | 371 / 678 → 294 / 646 | −7.95% | 668 / 2517 → 599 / 2118 | −9.61% |
| Reserve + read | Spawn | 361 / 828 → 364 / 855 | −0.32% | 883 / 3766 → 885 / 3528 | −0.19% |
| Reserve + read | Wait | 1825 / 3674 → 1839 / 3715 | +0.72% | 3689 / 7498 → 3709 / 6779 | −0.06% |
| Reserve + read | Exchange | 197 / 466 → 182 / 453 | −2.17% | 444 / 1318 → 445 / 1166 | +0.75% |
| Reserve + read | Shutdown | 373 / 698 → 297 / 643 | −8.70% | 668 / 2180 → 614 / 2653 | −7.93% |

Waiting for readiness remained the largest part of a fresh call. The
shutdown median fell consistently. The reservation shutdown p95 rose
473 µs on the recheck. The first set had fallen 55 µs.

For each of two extra waves we launched the four fresh comparisons
concurrently with a barrier, one pair of executable paths per driver.
Their [wall-clock intervals](../../benchmarks/baselines/2026-12-20-macos-arm64/candidate-0.5.0/concurrency.json)
overlapped for 99.0% and 99.6% of the total span. Each row again has
1,024 ordinary pairs per wave. The four drivers share a machine, so the
rows describe these waves without a claim of independent samples.

| Task | Wave 1, 0.4.9 → 0.5.0 | Paired | Wave 2, 0.4.9 → 0.5.0 | Paired |
| --- | ---: | ---: | ---: | ---: |
| Read | 6728 / 11425 → 6598 / 11058 | −1.82% | 6459 / 11415 → 6328 / 11117 | −2.87% |
| Reserve + read | 6916 / 11888 → 6909 / 11114 | −1.07% | 6610 / 11689 → 6599 / 11252 | +0.08% |

All four end-to-end p95 values fell. Phase p95 still moved both ways.
For example, read shutdown rose from 1,894 to 2,587 µs in the first
wave and fell from 1,823 to 1,653 µs in the second.

### Binding and reuse controls

Six [inventory runs](../../benchmarks/inventory/README.md) used the
candidate worker. Each had 100 measured pairs per task after 20 warmups.
Rust reports a per-call average inside each 100-call batch. TypeScript
times individual invocations. This binding table pools 600 pairs per
task and host. Compare bindings within a host.

| Host and task | Manual p50 / p95 | Generated p50 / p95 | Paired |
| --- | ---: | ---: | ---: |
| Rust read | 0.474 / 1.047 | 0.475 / 1.049 | −0.13% |
| Rust reserve + read | 1.980 / 4.222 | 1.988 / 4.122 | +0.29% |
| TypeScript read | 6914 / 12467 | 6999 / 13562 | +0.40% |
| TypeScript reserve + read | 7315 / 12261 | 7121 / 12013 | −1.00% |

In-process generation took 431 / 1070 µs for Rust and 340 / 1530 µs
for TypeScript across 600 observations each. The generated path breaks
down as follows. The Rust compilation control covers both programs.
Node compilation comes from a separate worker replay. Setup includes
registration. Verification is part of invocation.

| Host and task | Setup | Discovery | Compilation | Verification |
| --- | ---: | ---: | ---: | ---: |
| Rust read | 13.7 / 33.4 | 0.006 / 0.012 | 7.0 / 16.7 | 0.025 / 0.036 |
| Rust reserve + read | 13.7 / 39.8 | 0.005 / 0.011 | 7.1 / 18.1 | 0.028 / 0.057 |
| TypeScript read | 233 / 320 | 1.125 / 1.500 | 70 / 83 | 10.625 / 13.125 |
| TypeScript reserve + read | 233 / 311 | 1.417 / 1.875 | 99 / 117 | 7.708 / 9.500 |

**The generated TypeScript read had a higher p95 in all six trials.**
The difference was 1,728 µs in the first 300 pairs and 1,325 µs in the
next 300. On the profiled replay dispatch p95 went from 52.2 to 50.8 µs.
To check the effect of order, a separate local diagnostic called the same
[paired loop](../../benchmarks/inventory/typescript.mjs) with manual
and generated methods in both argument positions and with identical
bindings in both slots. Each of eight runs had 128 pairs after 32 warmups.
In order, the arms were M/G, G/M, M/M, G/G, G/G, M/M, G/M and M/G.
Across the 512 mixed pairs read p95 moved from 15,201 to 14,919 µs.
Across the 256 pairs per identical control, second-slot p95 exceeded
first-slot p95 by 2,460 µs for manual and 2,553 µs for generated.
The extra runs leave the source of the tail difference unresolved. We
kept the six original trials and made no binding or permission change.

The first four rows below use 300 pairs per task. The last four use
4,096 pairs per task and retain worker rotations. Both modes compile
on the first call. Repeating one task gave v2 4,032 hits. Alternation
gave it zero. In those alternating trials v2 took slightly longer at the
paired median.

| Comparison | Task | First arm → second arm | Paired |
| --- | --- | ---: | ---: |
| Default → v1, first call | Read | 7323 / 12880 → 6445 / 12161 | −10.24% |
| Default → v1, first call | Reserve + read | 5687 / 11228 → 5055 / 8704 | −11.50% |
| Default → v1, sustained | Read | 5663 / 10501 → 442 / 1233 | −92.38% |
| Default → v1, sustained | Reserve + read | 5651 / 9630 → 531 / 914 | −90.55% |
| v1 → v2, repeated | Read | 263 / 418 → 252 / 381 | −4.10% |
| v1 → v2, repeated | Reserve + read | 363 / 533 → 336 / 506 | −6.99% |
| v1 → v2, alternating | Read | 267 / 573 → 268 / 513 | +0.38% |
| v1 → v2, alternating | Reserve + read | 393 / 760 → 394 / 782 | +0.18% |

### Replay the candidate measurements

The [49 archived trials](../../benchmarks/baselines/2026-12-20-macos-arm64/candidate-0.5.0/)
contain 14 initial binding, lifetime and compilation controls, three
more binding controls, 24 worker comparisons and eight concurrent
runs. The extra eight order diagnostics above were local checks outside
this set. From the registration checkout, the following commands verify
the two inventories, distinct raw samples, trial configuration, build
identities and summaries, then replay the sequential tail analysis.

```sh
node --test --test-name-pattern="0.5.0 inventories" scripts/qualification/portable-costs.test.mjs
base=benchmarks/baselines/2026-12-20-macos-arm64/candidate-0.5.0
node benchmarks/worker-reuse/tail.mjs --resamples 10000 "$base/workers"
node benchmarks/worker-reuse/tail.mjs --resamples 10000 "$base/recheck/workers"
```

## 2026-12-20 — Bounded local worker output

**Repeated reservations benefited most.** Sending a frame on a writable
local stream avoided a writer thread and its confirmation queue. The
[bounded writer](../operations-host-protocol.md#delivering-frames-under-pressure)
still handled pressure. With compiled program reuse the paired median
improved by about 7% in both sets. A new process per task remains the
default. Waiting for readiness still dominates that path.

We used the [0.4.9 baseline](#2026-12-20--inventory-baseline-for-050)
machine, generated bindings, SDK, fixtures and verifier. Both workers
were Release builds. The second was a local build on `a092a96` with
uncommitted changes. Its version string was still 0.4.9. The outputs of
`--version`, `--describe` and `--describe-operations` matched byte for byte.
The local binary grew by 21,264 bytes, from 2,135,184 to 2,156,448.

| Compared artifact | SHA-256 |
| --- | --- |
| [0.4.9 worker](0.4.9-macos-arm64.json) | `9f2dce46781d6d43b722d6a822d549feadf5aad26696ec72b193e78f54158150` |
| Local worker | `f6f20299530d53e67cdd26b3c89719a715599460db5968ae27148c0152ea41d8` |
| Compiled SDK JavaScript tree | `c3a69e294d3bb37ec05e1fc6da2398eea7a18c63ea2a690c8d1df38f824c2b55` |

Each of the two [sets](../../benchmarks/baselines/2026-12-20-macos-arm64/worker-output/)
has four [fresh](../../benchmarks/inventory/README.md#compare-two-fresh-workers),
four [sequential v1 and four sequential v2](../../benchmarks/worker-reuse/README.md#compare-two-worker-builds)
trials. We alternated executables within each trial and reversed the command
arguments on the second and fourth. Replay all 24 runs and the four
additional path controls with Node alone to verify the samples, recompute
the tables and see each trial's p95 change in nanoseconds.

```sh
node --test --test-name-pattern='local worker output' scripts/qualification/portable-costs.test.mjs
```

### Complete inventory calls with profiling off

Each cell gives **p50 / p95 in µs**, release → local. Change is the
median of paired percentage changes. Each task and set has 1,024 fresh
pairs or 4,096 sequential pairs per mode, including 64 process starts.
The fixture checks the verified result, remaining Fuel, accepted Effects
and the stock ledger. Only v2 reuses the compiled program.

| Task | Mode | First set | Change | Recheck | Change |
| --- | --- | ---: | ---: | ---: | ---: |
| Read | Fresh | 2285.3 / 2581.8 → 2253.7 / 2566.2 | -1.46% | 2331.9 / 2796.8 → 2318.6 / 2858.7 | -0.79% |
| Read | v1 | 113.2 / 172.8 → 109.3 / 161.3 | -3.16% | 110.7 / 185.8 → 108.3 / 183.5 | -2.05% |
| Read | v2 | 111.5 / 162.1 → 107.3 / 156.2 | -3.84% | 111.0 / 180.0 → 107.3 / 166.8 | -3.93% |
| Reserve + read | Fresh | 2354.9 / 2714.9 → 2341.7 / 2665.7 | -0.40% | 2421.9 / 2987.4 → 2405.5 / 2996.7 | -0.73% |
| Reserve + read | v1 | 159.5 / 232.6 → 149.3 / 234.6 | -6.92% | 157.1 / 236.5 → 148.1 / 230.6 | -4.79% |
| Reserve + read | v2 | 149.0 / 199.4 → 140.1 / 191.1 | -7.20% | 149.5 / 220.6 → 140.8 / 210.0 | -7.02% |

For v1 reservations the p95 moved in opposite directions. The 95%
intervals for the p95 difference were −10.0 to +9.5 µs and −13.3 to
+6.3 µs. The corresponding v2 intervals were −12.5 to −4.2 µs and
−21.8 to −1.3 µs. The [tail analysis](../../benchmarks/worker-reuse/tail.mjs)
resampled paired 64-call process lifetimes within each trial 10,000 times.

### Separate replay on fresh processes

Each profiled call used another process and ledger. The wait is measured
from the return of `spawn()` to the ready frame, including parent-side
handling. Total startup includes the spawn call. Per-row durations were
computed before taking percentiles. The same units and order apply.

| Task | Interval | First set | Change | Recheck | Change |
| --- | --- | ---: | ---: | ---: | ---: |
| Read | Spawn | 280.8 / 341.7 → 272.5 / 335.9 | -3.00% | 288.1 / 383.5 → 284.1 / 369.7 | -2.09% |
| Read | Wait after spawn | 1480.8 / 1694.3 → 1482.5 / 1702.8 | +0.17% | 1507.6 / 1807.8 → 1522.9 / 1836.4 | +0.69% |
| Read | Total startup | 1763.9 / 2018.4 → 1761.4 / 2029.5 | -0.32% | 1802.5 / 2174.6 → 1810.8 / 2181.2 | +0.25% |
| Read | Effect exchange | 79.4 / 104.5 → 75.4 / 96.0 | -5.94% | 82.9 / 116.8 → 81.3 / 109.0 | -2.10% |
| Read | Shutdown | 279.1 / 327.7 → 259.4 / 300.5 | -7.25% | 284.4 / 348.3 → 265.5 / 318.9 | -6.95% |
| Reserve + read | Spawn | 281.2 / 341.0 → 273.7 / 333.4 | -2.59% | 290.4 / 385.7 → 283.6 / 375.2 | -2.63% |
| Reserve + read | Wait after spawn | 1483.1 / 1683.6 → 1489.4 / 1731.7 | +0.62% | 1517.9 / 1807.4 → 1524.8 / 1884.4 | +0.31% |
| Reserve + read | Total startup | 1767.9 / 1989.0 → 1765.8 / 2055.5 | -0.12% | 1811.4 / 2164.2 → 1815.6 / 2237.5 | +0.06% |
| Reserve + read | Effect exchange | 143.2 / 175.5 → 134.7 / 176.2 | -4.31% | 150.1 / 212.3 → 144.2 / 194.4 | -2.77% |
| Reserve + read | Shutdown | 280.9 / 322.0 → 259.1 / 304.6 | -7.98% | 286.5 / 360.9 → 265.3 / 323.1 | -8.19% |

Shutdown p95 fell on both tasks in all eight fresh trials above. Readiness remained
variable. For reservations the wait p95 rose by 115 and 187 µs in the
second trial of each set. In the other six trials the change ranged
from −32 to +10 µs. The full fresh call's p95 changed direction on
recheck. These measurements support a shorter shutdown and faster
repeated calls. They leave cold-start latency open.

### Controlling the executable paths

For [four more fresh trials](../../benchmarks/baselines/2026-12-20-macos-arm64/worker-output/equal-path/)
we used `a/leselang-agent-worker` and `b/leselang-agent-worker` below
one directory. We reversed the arguments on the second and fourth
trials and exchanged the files before the third. Each task again has
1,024 pairs. Both builds were slower under higher system load, so this
set stays separate.

| Task | Ordinary call, µs | Change | Profiled startup, µs | Change |
| --- | ---: | ---: | ---: | ---: |
| Read | 4876.2 / 8312.1 → 4914.5 / 8182.1 | -0.20% | 3722.3 / 6097.8 → 3823.9 / 6026.8 | +1.94% |
| Reserve + read | 5071.2 / 8744.5 → 5014.4 / 9114.0 | -0.79% | 3725.8 / 6168.5 → 3813.4 / 6189.3 | +2.04% |

Startup p95 for reservations rose by 21 µs in this set, compared
with 66 and 73 µs above. The ordinary reservation p95 rose by 370 µs
here. The profiled worker receives the program only after readiness.
These trials cannot attribute the extra startup time to the operation,
path length or any one system cost. They show no reliable improvement
in the tail of a fresh call.

### Delivery and interruption checks on both builds

The working-tree Consumer passed 176 cases on each Release worker with
the same packed [0.4.9 bridge](0.4.9-macos-arm64.json). We then repeated
the comparison with the [original application](https://github.com/Team-silvortex/leselang/commit/a092a96d5fd98584084910be2a4ae3273cbe2aa4).

To repeat that matrix on macOS or Linux, keep this commit in local Git
history. Set the four paths to the 0.4.9 tarball and executable and the
two artifacts under test. The [driver](../../scripts/qualification/legacy-node.mjs)
extracts the pinned JavaScript application, fixtures and generator. It
uses the checkout's TypeScript compiler and the inventory endpoint,
lost-reply relay and native job authority built by `node-consumer`.
Copying the relay next to each application's worker ensures it tests
the selected worker even if the checkout has another local build.

```sh
sh scripts/check.sh node-consumer
node scripts/qualification/legacy-node.mjs --from 0.4.9 \
  "$OLD_BRIDGE" "$OLD_WORKER" "$NEW_BRIDGE" "$NEW_WORKER"
```

All four SDK and worker pairings passed 176 tests each with zero skips.
The rebuilt and released tarballs were byte-identical. Only the worker
varied in this run. All six operation evidence and four interruption
records matched the pinned expected values on every run. Exit or cancellation before
commit left zero writes. After commit each left one write, no successful
run report and no tail read. A fresh lookup found only the committed
receipt. The inventory cases checked revocation, cancellation, lost replies,
fresh grants and Effect order. A return visit and a changed login rejected
late evidence. The [0.4.0 caller](portable-tasks.md#run-040-callers)
also passed 84 cases in each pairing of the 0.4.0 and 0.4.9 SDKs with
the 0.4.0 and local workers.

The [output tests](../../hosts/registered/src/worker/output/tests.rs)
first observed two channels for small local frames. Under pressure
`MSG_DONTWAIT` alone waited for the socket timeout on macOS. An expired
direct write also returned success. After the fixes the focused tests
passed, including a forced short write, byte-for-byte suffix delivery,
restored descriptor flags and a late flush. The large frame exercises the
output layer below the protocol. Wire limits are unchanged.

```sh
cargo test --manifest-path hosts/registered/Cargo.toml --locked --offline --profile lean --target-dir target --lib worker::output
node --test benchmarks/inventory/*.test.mjs
```

This evidence covers macOS arm64. Linux and Windows need their own runs.
Qualification of a clean release candidate remains open.

## 2026-12-20 — Inventory baseline for 0.5.0

These measurements compare modes of **the same 0.4.9 build**. The driver
ran on clean [v0.4.9](https://github.com/Team-silvortex/leselang/commit/a092a96d5fd98584084910be2a4ae3273cbe2aa4).
The Release worker and the packed SDK used for the compilation trials
match the [macOS arm64 inventory](0.4.9-macos-arm64.json) for `8481f25`.
The binding and lifetime trials used the same compiled SDK tree. The host
was an Apple M2 on macOS 27.0.1 with Rust 1.98.0, Node 24.6.0 and TypeScript
5.9.3. All 14 runs kept their [samples and summaries](../../benchmarks/baselines/2026-12-20-macos-arm64/portable-tasks/).

Replay the archive and print pooled results without launching a worker
or timing the local machine. Durations in the test output are nanoseconds.

```sh
node --test --test-name-pattern='0[.]4[.]9 inventory baseline' scripts/qualification/portable-costs.test.mjs
```

To measure a new build, run [binding](../../benchmarks/inventory/README.md#reproduce) and
[lifetime](../../benchmarks/worker-reuse/README.md#reproduce) measurements
three times each, then [repeat and alternate tasks](../../benchmarks/worker-reuse/README.md#compare-compilation-on-repeated-tasks)
in both orders twice using the same packed SDK. Keep builds and timings
separate. In each table, pool the individual observations for the same
comparison. Each cell shows p50 / p95. The last column is the median of
`100 × (second − first) / first` computed within each pair.

### Binding and process lifetime

Each row has 300 pairs after 20 warmups per run. Rust observations are
means of 100 calls. Node observations are single calls. Both bindings in
the first table use the same execution mode within their host.

| Host, task and unit | Manual | Generated | Change |
| --- | ---: | ---: | ---: |
| Rust read, ns | 438.78 / 856.74 | 438.73 / 862.50 | +0.18% |
| Rust reserve and read, ns | 1756.04 / 3368.73 | 1750.21 / 3337.09 | −0.60% |
| Node read, ms | 2.952 / 9.955 | 3.012 / 10.040 | +1.31% |
| Node reserve and read, ms | 3.050 / 9.678 | 3.122 / 9.380 | +0.51% |

The first Node reservation trial was slow on both arms. The generated
median was 7.286 ms, then 2.898 and 2.898 ms in the two repeats. The
pooled tail includes this variation. We did not isolate its cause.

| Node task and series, ms | Fresh process | Sequential v1 | Change |
| --- | ---: | ---: | ---: |
| Read, first call | 2.836 / 3.739 | 2.488 / 3.049 | −12.10% |
| Reserve and read, first call | 2.987 / 4.429 | 2.642 / 4.025 | −11.77% |
| Read, sustained | 2.809 / 4.277 | 0.235 / 0.491 | −91.89% |
| Reserve and read, sustained | 3.281 / 6.743 | 0.373 / 0.876 | −89.42% |

Each first-call arm launched 300 processes per task. The sustained series
launched 300 versus six. [Timer boundaries](../../benchmarks/worker-reuse/README.md#what-the-timer-includes)
also differ at shutdown. Keep worker lifetime fixed when comparing builds.

In a [separate profiled replay](../../benchmarks/inventory/README.md#timer-boundaries)
of generated reservations, the median of `startup_ns / worker_ns` was
75.8%. The synchronous `spawn()` call took 0.378 ms at p50. The remaining
wait for readiness, `startup_ns − spawn_call_ns` per observation, took
1.839 / 4.688 ms. This interval includes process and transport work.
The ordinary call does not request that timing handshake.

### Program reuse

Each row has 4,096 pairs after 128 warmups per task per run. Both arms
launched 64 processes per task across four runs. With consecutive repeats,
v2 reused a compiled program on 4,032 calls per task. Alternating the two
tasks yielded zero program hits even when the same process served both.

| Workload, µs | Sequential v1 | Sequential v2 | Change |
| --- | ---: | ---: | ---: |
| Repeated read | 181.58 / 399.25 | 176.33 / 394.79 | −2.81% |
| Repeated reserve and read | 241.81 / 507.92 | 227.08 / 480.17 | −6.11% |
| Alternating read | 139.17 / 345.63 | 138.10 / 330.75 | +0.15% |
| Alternating reserve and read | 206.13 / 485.38 | 204.85 / 480.71 | +0.24% |

The [fixture](../../fixtures/application-operations/direct-task-outcomes.json)
requires a read to retain zero reservations and 9,998 Fuel, and a
reservation to retain one ticket and 9,988 Fuel. The drivers checked each
ledger and result. The [separate release checks](README.md#2026-12-20--leselang-049-source-release)
cover interruptions. These timings measure successful local tasks only.

## 2026-12-13 — Prepared tasks and alternating calls

The Node SDK now checks a generated task's fixed source, summary and
parameter names at setup. Each call still snapshots and validates its own
inputs. The caller, grants, VM session and verification evidence remain
specific to that invocation. A general provider still goes through full
proposal validation.

### What preparation saves

We compared the [0.4.6 release](0.4.6-macos-arm64.json) with a development
SDK built on [`b2fa5b7`](https://github.com/Team-silvortex/leselang/commit/b2fa5b7d220d628f7819e4ddcf5ae0f473f2a59e).
Both packages identify as 0.4.6. The development tarball had SHA-256
`b72ce1b4697c30efb32c6f860ec9f9a9e2093af8d28b5614136f3d716e12005f`.
All runs used Apple M2, macOS arm64, Rust 1.98.0 and Node 24.6.0.

The [invocation clocks](../../benchmarks/effect-exchange/README.md#trace-the-whole-invocation)
used a separate feature worker. Each [before](../../benchmarks/baselines/2026-12-13-macos-arm64/node-plan/before/)
and [after](../../benchmarks/baselines/2026-12-13-macos-arm64/node-plan/after/) result pools 2,016 warm calls from two orders.
The first timing column includes all work from entry to the first host
observation, including session setup. The full calls below use a different
experiment with the ordinary 0.4.6 Release worker and the clocks off.

| Task | To first observation, p50 µs | Full call p50 µs, first | Full call p50 µs, repeat | Paired change, first / repeat |
| --- | ---: | ---: | ---: | ---: |
| v1 read | 4.67 → 2.71 | 121.73 → 118.83 | 114.50 → 113.00 | −2.15% / −1.75% |
| v1 reserve and read | 5.63 → 3.25 | 166.96 → 164.06 | 159.79 → 157.90 | −1.73% / −1.65% |
| v2 read | 5.00 → 2.75 | 120.38 → 119.31 | 118.42 → 117.04 | −0.88% / −1.34% |
| v2 reserve and read | 5.58 → 3.17 | 159.90 → 158.04 | 154.83 → 153.23 | −0.96% / −1.16% |

The [first](../../benchmarks/baselines/2026-12-13-macos-arm64/node-plan/installed/) and [repeat](../../benchmarks/baselines/2026-12-13-macos-arm64/node-plan/repeat/)
sets each used four processes per mode with reversed package order. Each
process discarded 128 warmup pairs per task and retained 1,024. The table
includes 64 matched launches in 4,096 pairs per row and set. Percentages
are medians of individual paired changes. The full p95 was less consistent.
For example, the repeated v2 read rose from 175.04 to 182.25 µs. Seven
of eight 95% ranges for p95 differences included zero in 10,000 matched
process resamples. These trials support a median improvement only.

### Repetition versus switching

On the same development package, the [switching trials](../../benchmarks/baselines/2026-12-13-macos-arm64/node-plan/switching/)
compared v2 against v1 in each workload. Four runs per workload balanced
the starting order. Each row includes 4,096 pairs with 64 matched launches.
The v2 report on every invocation supplied the actual compilation status.
The counts exclude warmup. A process can execute 64 calls even when every
call needs a new compilation.

| Workload | Task | v2 program hits | v1 p50 / p95 µs | v2 p50 / p95 µs | Paired change |
| --- | --- | ---: | ---: | ---: | ---: |
| Repeat | Read | 4,032 | 111.17 / 191.29 | 109.25 / 205.92 | −2.25% |
| Repeat | Reserve and read | 4,032 | 156.42 / 249.96 | 147.42 / 216.42 | −5.90% |
| Alternate | Read | 0 | 109.63 / 147.46 | 110.83 / 149.21 | +0.86% |
| Alternate | Reserve and read | 0 | 167.08 / 219.67 | 168.13 / 219.54 | +0.64% |

The alternating caller kept one endpoint per mode and changed both the
program and the fixture grants every call. The worker retains only the
last matching program. Neither workload shared a ledger across calls.
Every read verified one Effect, 9,998 Fuel left and zero writes. Every
reservation verified two Effects, 9,988 Fuel left, one retained item and
the exact ticket. The [separate signal check](../../benchmarks/worker-reuse/run.test.mjs)
observed one composite signal for verification per call and zero per-Effect
timers through rotation. Signal setup is included in the invocation timings.

### Release controls

The [installed release comparison](../../benchmarks/baselines/2026-12-13-macos-arm64/node-plan/release/) used the registered
[0.4.5](0.4.5-macos-arm64.json) and [0.4.6](0.4.6-macos-arm64.json) SDKs,
one 0.4.6 worker and identical generated bindings. The older SDK used the
ordinary registry fallback. Across 4,096 pairs per row, median paired
durations fell by 14.83% and 13.29% on v1 reads and reservations and
15.24% and 14.21% on v2. These estimates isolate the SDK upgrade with
the worker fixed.

In three [binding comparisons](../../benchmarks/baselines/2026-12-13-macos-arm64/node-plan/fair/) the handwritten and
generated Node bindings both used the commit-only registry. Only the
benchmark driver had local changes. The SDK repacked byte for byte and
the worker matched the release inventory. Across the two tasks and both
languages, median paired changes ranged from −1.08% to +0.50%.
The [worker lifetime comparison](../../benchmarks/baselines/2026-12-13-macos-arm64/node-plan/lifetime/) used the clean
0.4.6 tag. In the three sustained series, median paired durations fell
by 89.71–92.26% with sequential v1 versus a fresh process. Each control
discarded 20 warmup pairs and retained 100 pairs per task per run.
Rust timings are means of 100 calls. Node timings are individual calls.

### Reproduce and verify

Follow the [binding comparison](../../benchmarks/inventory/README.md),
[installed SDK comparison](../../benchmarks/worker-reuse/README.md#compare-two-installed-sdk-builds)
and [alternating calls](../../benchmarks/worker-reuse/README.md#alternate-tasks-on-one-endpoint).
Replay the checked-in samples with the following commands.

```sh
base=benchmarks/baselines/2026-12-13-macos-arm64/node-plan
node benchmarks/worker-reuse/tail.mjs --resamples 10000 "$base/release" "$base/installed" "$base/repeat"
node --test --test-name-pattern='Node plan trials|alternating and repeated' scripts/qualification/portable-costs.test.mjs
```

The first focused checks counted two input record traversals and 156
static character reads on a second preparation. The new path counted one
and zero. The binding check first exposed different registries. The
alternating test first observed separate hosts for each task. The archive
checks initially rejected the new worker digest and alternating schedule.
All focused checks now pass. The `javascript`, `node-consumer`, `portable-tasks`,
`operation-evidence`, `tauri-portable`, `tauri-desktop` and `browser-wasm`
groups passed. The installed task suite passed 47 tests with no skips,
including interruption and lost reply cases. Chrome 158 verified one
draft save on both paths and withheld verification on a pending receipt
without repeating the write. Native Tauri WebViews remained opt-in.

## 2026-12-13 — Node cancellation costs

Creating the default cancellation reason took most of the time spent in
`abort()` on the inventory tasks. Generated methods only take application
arguments. Their adapters now select [`createCommitOnlyRegistry`](../application-operations.md)
when available. The SDK keeps one private controller per invocation and
retires it synchronously with an explicit null reason. It checks the caller,
deadline and live grants at each commit and result boundary. There is no
per-Effect timeout signal or composite signal on this path.

Ordinary handlers and custom dispatchers still receive timed signals and
a fresh default reason per execution. A dispatcher wrapping a generated
registry qualifies for the full signal path even when it reuses the
original schemas. The generated adapter falls back to the ordinary registry
on older SDKs. The descriptor, catalog and worker protocol stayed unchanged.

### Where cancellation time went

The [diagnostic](../../benchmarks/worker-reuse/README.md#measure-cancellation-on-the-same-inventory-calls)
used a custom dispatcher on three matched stock hosts. It compared native
`abort()`, explicit construction of an equivalent fresh DOMException followed
by `abort(reason)`, and the same split with one counting listener per Effect.
The [two orders](../../benchmarks/baselines/2026-12-13-macos-arm64/node-abort/diagnostic/)
gave 2,016 warm triples per row. Timings are medians in µs. The share is
the median of the per-call reason fraction in the split arm. Listener cost
is the paired change in propagation including dispatch and listener removal.

| Task | Native total | Create reason | Propagate | Reason share | Added listeners | Private retirement |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| v1 read | 11.29 | 10.00 | 2.13 | 82.3% | +0.54 | 1.42 |
| v1 reserve and read | 11.50 | 9.63 | 2.50 | 78.9% | +0.71 | 1.25 |
| v2 read | 11.75 | 9.38 | 1.58 | 85.3% | +0.21 | 1.46 |
| v2 reserve and read | 11.58 | 9.38 | 1.71 | 84.5% | +0.29 | 1.25 |

Explicit construction changes the stack and adds a clock read. The split
estimates the two costs. It need not sum to the native total. The final
column comes from [separate invocation trials](../../benchmarks/baselines/2026-12-13-macos-arm64/node-abort/gate/)
with the generated adapter, no custom dispatcher and the feature worker.
It covers the entire retirement callback. The full call comparison below
also accounts for the work saved during dispatch.

### Installed stock tasks

The [first set](../../benchmarks/baselines/2026-12-13-macos-arm64/node-abort/installed/)
and [repeat](../../benchmarks/baselines/2026-12-13-macos-arm64/node-abort/repeat/)
used the [ordinary Release worker](0.4.5-macos-arm64.json), identical
generated binding bytes and no internal clocks. Both 0.4.5 SDK packages
included local changes on `29bbb4b`. The baseline was the candidate from
the [report trial](#2026-12-13--node-report-processing), with SHA-256
`461cdd26ca25ea1324ecd7b0930e933dc7c234d7c5ec25197aa02b90b8a60dab`.
The new package had SHA-256
`45830b1268ed908de3e8b7beb0b24d6383bcbf35819ef18497a9b7d24359fa11`.

Each set reversed package order across four fresh processes per mode.
Each process discarded 128 warmup pairs per task and kept 1,024 with
alternating first caller. Each row includes 4,096 pairs per set and
64 matched launches. Durations in µs cover invocation through verified
delivery. The percentage is the median of the per-pair changes.

| Task | First p50 | Repeat p50 | Paired change, first / repeat | First p95 | Repeat p95 |
| --- | ---: | ---: | ---: | ---: | ---: |
| v1 read | 140.69 → 125.75 | 141.21 → 127.15 | −10.13% / −9.40% | 199.88 → 182.04 | 221.38 → 205.71 |
| v1 reserve and read | 191.08 → 171.44 | 191.54 → 172.50 | −9.64% / −9.61% | 249.42 → 227.58 | 262.21 → 243.58 |
| v2 read | 134.44 → 120.56 | 135.04 → 121.02 | −9.15% / −9.14% | 188.50 → 168.29 | 189.54 → 171.96 |
| v2 reserve and read | 176.50 → 158.96 | 177.08 → 159.50 | −9.71% / −9.67% | 249.21 → 226.25 | 228.42 → 205.04 |

All eight full p95 differences stayed below zero in the central 95%
ranges of 10,000 [matched process resamples](../../benchmarks/worker-reuse/README.md#check-whether-a-p95-change-repeats).
The closest upper endpoint was −4.87 µs for the repeated v1 read.
The machine was an Apple M2 on macOS arm64 with Node 24.6.0 and Rust
1.98.0. One-minute load averages at set boundaries ranged from 7.17 to
8.11 and 5.64 to 6.31. An earlier prototype used a second argument to
the registry factory. Its high-load run had wide p95 variation and is
excluded from both sets. These timings cover these local generated tasks.

### Cancellation and delivery checks

The first focused tests exposed `signal` and `interrupt` in the restricted
context and counted two per-Effect timers and composites across two runs.
The task wrapper also created a timer for a private registry. An initial
options parameter treated an `Array.map` index as configuration. Separate
factories preserve the original callback signature. Replay first lacked
the 63 warm triples in a 64-call block, then rejected the launch column.

```sh
npm run build --prefix packages/javascript
node --test packages/javascript/test/{operation-host,task-host,operations,generate-interface,worker-reuse}.test.mjs \
  consumer/javascript/tests/{worker-reuse,package}.test.mjs benchmarks/worker-reuse/abort.test.mjs
node --test --test-name-pattern='Node cancellation trials' scripts/qualification/portable-costs.test.mjs
```

All 96 focused tests and the archive check passed. Both modes and both
registry paths ran cancellation and revocation before and after a write
plus loss of its reply. A fresh read retained exactly the committed writes.
Settling the old callback during that read could neither write again nor
supply verification evidence. A separate clock test refused a write exactly
at the deadline. The custom dispatcher saw both signals aborted before
its first listener ran, one reason per invocation and a new one on reuse.

The `javascript`, `node-consumer`, `portable-tasks`, `operation-evidence`,
`tauri-portable` and `tauri-desktop` checks passed. The external install
ran 47 tests with zero skips on the measured candidate. Rust, Node and C#
agreed on all six shared operation cases. The real WebView test remained
opt-in.

## 2026-12-13 — Node report processing

Effect signal cleanup was the largest part of the interval between receipt
of a worker report and the application's second observation. It accounted
for 39.9–42.9% of that interval in the original middle bands, using the
same calls for both measurements. The candidate preserves synchronous
cancellation and the default abort reason. It avoids a second Unicode scan
of a strictly decoded report, skips exact byte counts when the UTF-8 upper
bound fits, and creates a diagnostic decoder only when stderr arrives.

### From the last chunk to verification

The [invocation probe](../../benchmarks/effect-exchange/README.md#trace-the-whole-invocation)
checked ten consecutive intervals on all 64 calls per worker. Each of
the [before](../../benchmarks/baselines/2026-12-13-macos-arm64/node-report/before/)
and [after](../../benchmarks/baselines/2026-12-13-macos-arm64/node-report/after/)
sets used two opposite starting orders, keeping 2,016 warm calls per row.
The columns show individual medians in µs. The first column of timings
includes all ten intervals. The others show selected parts.

| Task | Report interval | Outer decode | Envelope checks | Signal cleanup | Inner decode |
| --- | ---: | ---: | ---: | ---: | ---: |
| v1 read | 28.54 → 26.94 | 4.21 → 3.71 | 1.96 → 1.58 | 11.92 → 11.79 | 2.17 → 2.04 |
| v1 reserve and read | 26.92 → 26.29 | 4.08 → 3.75 | 1.88 → 1.50 | 11.54 → 11.58 | 2.21 → 2.17 |
| v2 read | 28.75 → 27.46 | 4.50 → 4.04 | 2.00 → 1.63 | 11.96 → 11.96 | 2.17 → 2.04 |
| v2 reserve and read | 27.71 → 26.92 | 4.46 → 4.13 | 1.96 → 1.54 | 11.67 → 11.67 | 2.25 → 2.17 |

Both builds used the same separate Release worker with `bench-exchange`.
Before these optimizations the probe already included the nine new Node
timestamps. Enabling the probe added 0.98–1.35% to the median paired
duration. The builds ran separately, with one-minute load averages of
2.92–3.07 and 4.16–4.41 at run boundaries. Use the interleaved test below
to estimate the overall change.

### Complete verified calls with the probe disabled

The [first set](../../benchmarks/baselines/2026-12-13-macos-arm64/node-report/installed/)
and [repeat](../../benchmarks/baselines/2026-12-13-macos-arm64/node-report/repeat/)
used the [ordinary 0.4.5 worker](0.4.5-macos-arm64.json) on Apple M2,
macOS arm64, Node 24.6.0 and Rust 1.98.0. Repacking `29bbb4b` reproduced
the previous trial's candidate archive byte for byte. The new candidate
and driver included local changes on that commit. Both SDKs carried
version 0.4.5. Their npm archive SHA-256 digests were
`7cf18d8dd5b455c541c46a1662ad14e0988a100cf812bf2538fa33559545b130`
and `461cdd26ca25ea1324ecd7b0930e933dc7c234d7c5ec25197aa02b90b8a60dab`.
One-minute load averages at run boundaries were 4.44–5.05 and 4.13–4.74.

Each set used four Node processes per mode, reversing package order and
alternating the first caller. Each process discarded 128 warmup pairs per
task and retained 1,024. Full results include 64 matched launches among
4,096 pairs. Warm results cover the remaining 4,032. The two arms matched
the fixture for results, Fuel, Effect counts and stock. A read left the
ledger untouched. A reservation wrote once and used its ticket to read back.

| Task | Median paired change, first / repeat | Full p95 in µs, first | Full p95 in µs, repeat | Warm p95 in µs, first | Warm p95 in µs, repeat |
| --- | ---: | ---: | ---: | ---: | ---: |
| v1 read | −0.68% / −1.02% | 195.33 → 193.58 | 426.79 → 454.54 | 184.33 → 184.17 | 343.79 → 374.42 |
| v1 reserve and read | −0.88% / −0.77% | 247.46 → 243.63 | 399.67 → 394.50 | 238.88 → 233.46 | 335.08 → 334.88 |
| v2 read | −0.32% / −0.78% | 189.83 → 195.50 | 279.25 → 285.58 | 181.29 → 185.08 | 239.25 → 234.46 |
| v2 reserve and read | −0.80% / −0.87% | 230.46 → 226.58 | 299.63 → 283.58 | 220.17 → 217.54 | 269.58 → 254.71 |

The paired medians show a small saving. In the first v2 read set the
separately pooled p50 rose from 136.17 to 136.46 µs. The read p95
remains inconclusive. All four full read p95 differences included zero
in their central 95% ranges over 10,000 [matched process resamples](../../benchmarks/worker-reuse/README.md#check-whether-a-p95-change-repeats).
In the v1 repeat the range was −16.17 to +68.46 µs, and excluding
launches still left a range of −9.00 to +55.75 µs.

### Report processing checks

The focused tests initially found zero of nine timestamps, missing
intervals on split frames and a rejected tenth sample field. Two quiet
calls allocated two diagnostic decoders. The short report and text checks
counted 2 and 18 exact byte measurements respectively. All three counts
are now zero. Tests cover a 128 KiB multilingual report, one extra byte,
lone surrogates, truncated diagnostic UTF-8 and a failed report followed
by a fresh call. A dropped reply left one write and no stale report marks.

```sh
npm run build --prefix packages/javascript
node --test packages/javascript/test/worker-reuse.test.mjs packages/javascript/test/node-transport.test.mjs \
  packages/javascript/test/worker-protocol.test.mjs packages/javascript/test/operation-host.test.mjs \
  benchmarks/effect-exchange/*.test.mjs
node --test --test-name-pattern='Node report|Node retirement trials' scripts/qualification/portable-costs.test.mjs
```

All 88 focused tests and both archive checks passed with the feature
worker built. The `javascript`, `node-consumer`, `portable-tasks`,
`tauri-portable`, `tauri-desktop` and `operation-evidence` groups passed.
The desktop suite leaves the real WebView test opt-in. All six operation
cases agreed across Rust, Node and C#.

## 2026-12-13 — Node Effect retirement

On the 0.4.5 Node SDK, the verified inventory calls spent more time in
Node after receiving the report than before sending the start frame.
Transport cleanup and the operation host's `finally` block both called
`abort()` on the same controller. On a failed write there could be a
third call. Only the first call retired the Effect. The candidate checks
the controller's state at every cleanup site and keeps the first abort,
its default reason and its timing.

### Where the call spent time

The [invocation probe](../../benchmarks/effect-exchange/README.md#trace-the-whole-invocation)
used a separate Release worker with `bench-exchange`. It split the Node
interval at the two application observations, the start write and the
final report chunk. All four Node intervals and the enclosed worker
exchange must add up to the measured call, including on launches.
Each of the [before](../../benchmarks/baselines/2026-12-13-macos-arm64/node-retirement/before/)
and [after](../../benchmarks/baselines/2026-12-13-macos-arm64/node-retirement/after/)
sets contains two runs with opposite starting orders. The table shows
medians over 2,016 warm probe calls per task, in µs.

| Task | Before write, original | After arrival, original | Arrival to second observation, original → candidate | After arrival, candidate |
| --- | ---: | ---: | ---: | ---: |
| v1 read | 12.46 | 38.38 | 32.21 → 27.06 | 33.38 |
| v1 reserve and read | 14.63 | 36.67 | 30.92 → 26.46 | 32.83 |
| v2 read | 12.13 | 38.33 | 32.46 → 27.52 | 33.38 |
| v2 reserve and read | 14.46 | 36.58 | 30.90 → 25.92 | 32.00 |

Arrival to second observation includes decoding, Effect retirement and
report validation. It is part of the after-arrival interval. The probe
added 0.54–1.54% to the median paired call across these runs. The two
builds ran separately. The one-minute load average ranged from 3.35 to
3.47 at the original run boundaries and 4.00 to 4.27 for the candidate.
Use the interleaved comparison below to estimate the overall change.

### Installed packages on one ordinary worker

The [first set](../../benchmarks/baselines/2026-12-13-macos-arm64/node-retirement/installed/)
and [repeat](../../benchmarks/baselines/2026-12-13-macos-arm64/node-retirement/repeat/)
used the [0.4.5 worker and baseline archive](0.4.5-macos-arm64.json).
The candidate package had SHA-256
`7cf18d8dd5b455c541c46a1662ad14e0988a100cf812bf2538fa33559545b130`.
Only `dist/node/operation-host.js` differed in the unpacked packages.
The digest of the 38 JavaScript files in each package matched the
corresponding probe run. Both packages carried version 0.4.5.
The candidate and driver included local
changes on `f6abab71af09c45bd40430fc06c0086df13b116a`. All runs used
Apple M2, macOS arm64, Node 24.6.0 and Rust 1.98.0. The one-minute load
averages at run boundaries were 4.15–4.67 and 3.28–3.74 respectively.

Each set used four fresh Node processes per mode with alternating package
order. Each process discarded 128 warmup pairs per task, then measured
1,024 pairs, alternating the first caller. Each task and mode therefore
had 4,096 pairs per set, including 64 matched launches. The warm subset retained 4,032
pairs. The read used one Effect. The reservation used two, retained one
write and passed its ticket to the read. The outcome, Fuel and ledger
matched the shared fixture on both arms.

| Task | Median paired change, first / repeat | Full p95 in µs, first | Full p95 in µs, repeat | Warm p95 in µs, first | Warm p95 in µs, repeat |
| --- | ---: | ---: | ---: | ---: | ---: |
| v1 read | −3.49% / −3.62% | 216.25 → 206.25 | 253.75 → 286.42 | 202.33 → 193.92 | 217.08 → 216.33 |
| v1 reserve and read | −2.47% / −2.74% | 266.00 → 259.75 | 276.88 → 269.67 | 255.13 → 249.29 | 262.00 → 253.96 |
| v2 read | −3.64% / −4.18% | 209.92 → 201.88 | 232.71 → 225.71 | 199.13 → 191.29 | 215.92 → 208.00 |
| v2 reserve and read | −2.72% / −2.82% | 248.79 → 240.42 | 353.92 → 351.58 | 239.75 → 230.50 | 297.29 → 287.92 |

The v1 read p95 fell in each run of the repeat when ranked separately.
The pooled p95 rose. At the original pooled p95 of 253.75 µs, 204
original and 218 candidate calls exceeded that threshold. The last run
alone contributed 118 and 123 of those calls. All 64 launches on each
side exceeded it. Removing launches changed the p95 difference from
+32.67 to −0.75 µs. With 10,000 [paired process resamples](../../benchmarks/worker-reuse/README.md#check-whether-a-p95-change-repeats)
the full p95 difference ranged from −14.50 to −2.25 µs in the first
set and −37.63 to +78.67 µs in the repeat (central 95%). This leaves
the v1 read tail unresolved.

### Effect retirement checks

Before the changes the collector lacked the four Node intervals, replay
rejected the ninth row field and the tail tool accepted only worker
comparisons. The focused retirement tests counted two abort calls on
success, three after EOF or handler failure and nine across four
sequential executions. They now count one per execution. Both failure
cases retained one write and refused a late commit. The sequential case
lost the reply after a write and restarted without replaying it.

```sh
npm run build --prefix packages/javascript
node --test --test-name-pattern='Effect retirement|sequential runs retire' \
  packages/javascript/test/operation-host.test.mjs packages/javascript/test/worker-reuse.test.mjs
node --test --test-name-pattern='Node retirement trials' scripts/qualification/portable-costs.test.mjs
```

The `javascript`, `node-consumer`, `portable-tasks`, `tauri-portable`
and `operation-evidence` groups passed. The installed checks used the
same candidate package digest. All six operation cases matched across
Rust, Node and C#.

## 2026-12-13 — Inventory tail latency

The v1 read p95 increase changed sign when the same two executables ran
again. Both comparisons had a lower median paired duration with the
handoff change. Neither established a consistent change at p95.
The original timings recorded complete calls only, so they cannot
identify the cause of an individual stall.

The [recheck](../../benchmarks/baselines/2026-12-13-macos-arm64/worker-tail/recheck/)
matched both ordinary worker hashes and the SDK JavaScript tree in the
[original trial](#2026-12-13--worker-write-confirmation). All trials used
Apple M2, macOS arm64, Rust 1.98.0 and Node 24.6.0 with local changes
based on `0819b12cb25e6a85d04601da86d8678435f894f6`. Each ordinary
comparison used four runs per mode, 128 warmup pairs per task per run,
then 4,096 pairs including 64 matched launches. Two runs reversed the
worker arguments. The ranges below use 10,000 [matched process block
resamples](../../benchmarks/worker-reuse/README.md#check-whether-a-p95-change-repeats).

| v1 read | Original worker p95 (µs) | Handoff worker p95 (µs) | Difference (µs) | 95% resampling range (µs) |
| --- | ---: | ---: | ---: | ---: |
| First trial, all | 343.25 | 359.54 | +16.29 | −8.42 to +45.50 |
| First trial, warm | 291.08 | 298.29 | +7.21 | −11.58 to +27.17 |
| Recheck, all | 194.17 | 188.38 | −5.79 | −10.96 to +0.67 |
| Recheck, warm | 182.04 | 178.79 | −3.25 | −7.63 to +0.17 |

The original warm calls also showed clustering across workers. After
a call of at least 300 µs, 81 of 188 adjacent calls on the other worker
also reached 300 µs. After a shorter call, only 121 of 3,844 did. The
same-worker counts were 81 of 187 and 101 of 3,781. These observations
are consistent with common sources of delay, including the shared Node
process and machine load. They cannot distinguish those causes.

### Where the slower calls spent time

The [separate diagnostic](../../benchmarks/baselines/2026-12-13-macos-arm64/worker-tail/diagnostic/)
added [invocation clocks](../../benchmarks/effect-exchange/README.md#trace-the-whole-invocation)
to the handoff implementation before the framing change. Its Release
worker with `bench-exchange` had SHA-256
`dcc2f03cd074c92c2b39089683eef2c009b4a75411c28d538cf2ac5aabac479e`.
Two runs retained 2,048 pairs per task and mode. The v1 read median
paired cost of enabling the clocks was +1.17%. Of 2,016 warm measured
calls, 41 were in the middle band and 40 near p95. Each column averages
the same calls for every phase.

| v1 warm read | Ranks 49–51% (µs) | Ranks 94–96% (µs) | Added time (µs) |
| --- | ---: | ---: | ---: |
| Worker thread handoffs | 9.78 | 13.74 | 3.97 |
| Start and report transfer | 13.92 | 17.68 | 3.76 |
| Effect transfer | 13.86 | 18.64 | 4.78 |
| Start decode | 3.90 | 6.41 | 2.51 |
| Local worker work outside Effects | 17.86 | 27.80 | 9.95 |
| Effect codecs, dispatch and other work | 22.23 | 30.97 | 8.74 |
| Node before start and after report | 50.80 | 62.77 | 11.97 |
| Complete call | 132.35 | 178.02 | 45.67 |

Combined transfers contributed 8.54 µs of the 45.67 µs difference.
They include buffering and scheduling on both sides. Worker handoffs
include queue operations and wakeups. These are elapsed time boundaries,
so the data cannot isolate pure kernel I/O or time on a CPU run queue.

### Reducing frame work

The [framing comparison](../../benchmarks/baselines/2026-12-13-macos-arm64/worker-tail/framing/)
kept the handoff build as its baseline. The candidate worker
`f90b9213ea248833cb76a2b57691efaf5168c02c455dceb5db775da11625304a`
parsed contiguous input in the existing buffer, checked each object
key with one map lookup and serialized sequential report fields directly.
The SDK, operation results, Fuel, tickets and retained stock matched.

| Task including launches | Before p50 / p95 (µs) | After p50 / p95 (µs) | Median paired change | 95% range for p95 difference (µs) |
| --- | ---: | ---: | ---: | ---: |
| v1 read | 137.75 / 207.79 | 137.00 / 206.08 | −0.67% | −14.96 to +15.75 |
| v1 reserve and read | 189.77 / 266.04 | 189.56 / 255.79 | −0.31% | −17.88 to −1.96 |
| v2 read | 130.67 / 196.50 | 129.21 / 195.25 | −0.55% | −9.04 to +9.54 |
| v2 reserve and read | 174.33 / 293.67 | 173.58 / 298.29 | −0.49% | −15.58 to +40.75 |

The last row's p95 changed from 261.21 to 257.38 µs when launches
were excluded. The run supports a small median saving. The v1 read
tail still warrants follow-up. In a later exploratory comparison of
0.4.4 against the combined changes, machine load rose sharply. Both
v1 read p95s exceeded 1.9 ms. The final v2 block also overlapped a
diagnostic run. Those local samples are outside the archived comparisons.

### Both changes against 0.4.4

After the other benchmarks and builds finished, a [fresh comparison](../../benchmarks/baselines/2026-12-13-macos-arm64/worker-tail/combined/)
ran the 0.4.4 executable and the candidate together. The one-minute
machine load average fell from 8.84 to 7.03 on eight logical CPUs.
Compare within rows only. Absolute timings moved between runs.

| Task | Before p50 / p95 (µs) | After p50 / p95 (µs) | Median paired change | Warm p95 before / after (µs) |
| --- | ---: | ---: | ---: | ---: |
| v1 read | 141.21 / 285.42 | 137.96 / 289.54 | −2.32% | 229.04 / 227.25 |
| v1 reserve and read | 190.75 / 284.00 | 187.02 / 272.13 | −2.58% | 265.71 / 250.42 |
| v2 read | 136.38 / 188.92 | 131.92 / 182.71 | −1.59% | 178.42 / 171.83 |
| v2 reserve and read | 177.29 / 235.75 | 174.13 / 222.54 | −1.95% | 225.08 / 215.54 |

The v1 read p95 difference was +4.13 µs including launches and −1.79 µs
without launches. The respective resampling ranges were −32.71 to
+44.33 µs and −17.04 to +15.83 µs. Both include zero.

### Verification

Before implementation the worker rejected the new probe, the driver
lacked the invocation collector, and the verifier rejected eight-field
rows. The buffered input test detected a copy. The replay test failed
until the samples were present. The following checks then passed,
including split frames, interrupted reads, escaped duplicate keys,
UTF-8 byte limits and byte-identical v1 and v2 report envelopes.

```sh
cargo test --locked --offline --profile lean --target-dir target --manifest-path hosts/registered/Cargo.toml --lib worker::json_lines::framing_tests
cargo test --locked --offline --release --target-dir target/benchmarks/exchange-build --manifest-path hosts/registered/Cargo.toml --features bench-exchange --test worker_reuse
node --test benchmarks/effect-exchange/*.test.mjs benchmarks/worker-reuse/tail.test.mjs
node --test --test-name-pattern='worker tail replay' scripts/qualification/portable-costs.test.mjs
```

An initial overlapping build put the feature worker in the ordinary
test directory during the flag rejection check. Running the two builds
separately passed both selections and strict Clippy. The `registered`,
`consumer`, `javascript`, `node-consumer`, `tauri-portable`, `tauri-desktop`,
`scalar-consumers`, `dotnet-consumer`, `operation-evidence` and
`portable-tasks` groups passed. Rust, Node and C# agreed on all six
operation cases. The installed portable tests passed 35 of 35.

## 2026-12-13 — Worker write confirmation

The [paired worker runs](../../benchmarks/baselines/2026-12-13-macos-arm64/worker-handoff/)
used Apple M2, macOS arm64, Rust 1.98.0 and Node 24.6.0. Both ordinary
Release workers ran against the same compiled JavaScript SDK, generated
inventory binding, verifier and fixture. The baseline matched the
[0.4.4 inventory](0.4.4-macos-arm64.json). The candidate and driver
included local changes on `0819b12cb25e6a85d04601da86d8678435f894f6`.

| Artifact | SHA-256 |
| --- | --- |
| Baseline worker | `33e91b538a39a1585062a1f1a1cdbe456765208344281c2584a4f6c4922b6712` |
| Candidate worker | `7168754a25866a240c9494b32bc0a7aec0b2e824e73dfd115b40e7b6e21cc370` |
| SDK JavaScript tree | `f209b8006953c3802a4bb3975267f4120e1ee13c827a6deae29950aea2a43570` |

Each row combines four [alternating runs](../../benchmarks/worker-reuse/README.md#compare-two-worker-builds),
two with the executable arguments reversed. After 128 warmup pairs per
run, each row retained 4,096 pairs including 64 matched process starts.
Both v2 workers reported 64 compilations and 4,032 reuses per task.
Every invocation checked the outcome, Fuel, Effects and independent
ledger. A read left stock unchanged. Each reservation wrote once and
read back using its own ticket.

| Mode and task | Before p50 / p95 (µs) | After p50 / p95 (µs) | Median paired change |
| --- | ---: | ---: | ---: |
| v1 read | 137.83 / 343.25 | 135.29 / 359.54 | −1.22% |
| v1 reserve and read | 192.79 / 543.96 | 187.77 / 499.21 | −2.48% |
| v2 read | 128.50 / 282.50 | 125.83 / 258.96 | −1.21% |
| v2 reserve and read | 180.04 / 571.25 | 175.40 / 551.67 | −1.86% |

The last column uses the original worker as the denominator in every
pair. Excluding launches gave −1.18%, −2.52%, −1.18% and −1.88% in row
order. The v1 read p95 rose by 16.29 µs. It rose in three of four runs
and the baseline p95 itself ranged from 196 to 418 µs. Excluding launches
still left a rise from 291.08 to 298.29 µs. For the 63 warm calls in
each matched process pair, 50 of 64 pairs improved at p50 and only 30
improved at p95. Keep this tail open for retesting. These measurements
cover local Node inventory calls and include scheduling variation.

A separate local diagnostic used the [Effect clocks](../../benchmarks/effect-exchange/README.md)
with 64-call blocks alternating between builds. In two runs of 1,024
measured calls per task, the v2 median time from encoding completion
to the writer starting fell from 2.50 to 2.38 µs for a read. The
complete v2 round trip fell from 35.21 to 32.71 µs. The residual
between processes includes scheduling and pipe work. These timings
cannot isolate the cost of a wakeup. Only the ordinary worker trials
above are included in the paired archive.

The writer retains a bounded confirmation channel for serial frames.
The VM can wait for a host reply while stdout flushes. Acceptance still
requires both signals within one request budget and a live connection.
A write failure wakes the VM even without a host reply. On write timeout,
the retiring worker uses an isolated confirmation for its best-effort
error frame. The original write may still have taken effect.

The focused tests first counted 64 new channels for 64 frames. A
controlled writer that started only on entry to the reply wait initially
timed out. With the waits reordered, a failed flush initially left the
reply queue empty. Two tests of the internal output module also exposed
acceptance of a queued result after expiry and a second request after
write timeout. All seven tests passed after the changes. The benchmark
tests first rejected the new switch and lacked a comparison entry point.
Both passed, and the offline check went from missing samples to verifying
all eight archives.

```sh
cargo test --profile lean --target-dir "$PWD/target" --locked --offline --manifest-path hosts/registered/Cargo.toml --lib worker::output::
node --test --test-name-pattern='worker comparisons' benchmarks/worker-reuse/run.test.mjs
node --test --test-name-pattern='worker handoff' scripts/qualification/portable-costs.test.mjs
```

The `registered`, `consumer`, `javascript`, `node-consumer`, `tauri-portable`,
`tauri-desktop`, `scalar-consumers`, `dotnet-consumer`, `operation-evidence`
and `portable-tasks` groups passed. Rust, Node and C# agreed on all six
operation cases. The installed portable check passed 35 tests. The
registered tests and Clippy also passed with `bench-exchange` enabled.

## 2026-12-13 — Strict Node JSON decoding

The [paired inventory trials](../../benchmarks/baselines/2026-12-13-macos-arm64/strict-json/)
used Apple M2, macOS arm64, Rust 1.98.0 and Node 24.6.0. The checkout
contained unpublished changes on top of
`e77475556cc9fd0c54bf5754615451613d75642f`. Both installed SDKs used
the same generated binding, fixture, verifier and ordinary Release worker.
Only `dist/node/worker-protocol.js` differed among the 79 package files.

| Artifact | SHA-256 |
| --- | --- |
| Worker | `32d2574c0a061ee6d6cada7776deef86c80692817aa7f09db39c19b3ba114f3f` |
| SDK archive before | `4dfa406eb79632707c11b74e616fdb68298557656fc2d08e4323a0a402fa9464` |
| SDK archive after | `1dd381c8f15335404dcf2c5ed422001a7df25bf796a0914e1bd93f19e1897c5d` |

In an initial separate-process comparison, even the baseline v2 read
exchange p50 moved from 38.6 to 94.5 µs between runs. To control for
that variation, the [paired driver](../../benchmarks/worker-reuse/README.md#compare-strict-node-decoding)
alternated the first SDK on each call in one Node process. The tables
use only these paired measurements. Each row covers four runs, two with
reversed package order. Each run discarded 128 warmup pairs per task,
then retained 1,024 pairs including 16 matched worker launches. Both
v2 arms confirmed 16 compilations and 1,008 reuses per task per run.
The driver checked the exact outcome, Fuel, Effect count, receipts and
retained ledger on both arms. Each reservation wrote once and read back
using its own ticket.

### Request decoding

The clock covers fatal UTF-8 decoding and strict JSON parsing in Node.
The reservation adds its two request intervals before taking percentiles.
The last column in both tables is the median of the relative changes
within pairs, always using the original SDK as the denominator.

| Mode and task | Before p50 / p95 (µs) | After p50 / p95 (µs) | Paired change |
| --- | ---: | ---: | ---: |
| v1 read | 6.21 / 9.04 | 4.21 / 6.25 | −31.42% |
| v1 reserve and read | 11.87 / 15.46 | 8.04 / 10.79 | −31.67% |
| v2 read | 6.17 / 8.79 | 4.25 / 8.08 | −30.56% |
| v2 reserve and read | 11.92 / 15.42 | 8.00 / 10.58 | −32.33% |

### Complete verified invocation with decode timing disabled

| Mode and task | Before p50 / p95 (µs) | After p50 / p95 (µs) | Paired change |
| --- | ---: | ---: | ---: |
| v1 read | 152.42 / 336.17 | 148.13 / 321.17 | −2.83% |
| v1 reserve and read | 204.67 / 275.75 | 197.65 / 267.29 | −3.30% |
| v2 read | 150.67 / 213.13 | 146.08 / 204.38 | −2.69% |
| v2 reserve and read | 191.33 / 258.46 | 185.60 / 249.88 | −2.64% |

Each of the four runs favored the new decoder on the paired median
for every task and clock. The parser also handles terminal envelopes
and embedded reports. Only request decoding appears in the first table.
Process scheduling and the host workload still affect the full call.

### Compatibility and verification

The decoder scans short strings up to the first escape or control character.
Compact unsigned integers of at most nine digits require a token boundary.
Other numbers use the same full grammar anchored at the current offset.
The existing duplicate key, byte, depth, node and version checks remain.
Before editing the parser, the expanded compatibility cases passed on
the original build. A local differential check compared 5,891 byte
sequences under four versions with profile handling on and off. Both
builds agreed on 10,197 accepted values and 36,931 rejections including
error class and message. These inputs covered number spellings, string
boundaries, control characters and byte decoding.

The allocation test first observed nine suffix slices instead of zero.
The v2 comparison initially rejected its option and launched v1. The
decode comparison initially returned no request durations. All focused
tests passed after implementation, including both SDKs' rotation and
compilation checks. The JavaScript, Node Consumer, portable task and
portable Tauri groups passed.

```sh
node --test packages/javascript/test/worker-protocol.test.mjs
node --test benchmarks/worker-reuse/run.test.mjs
node --test --test-name-pattern='strict JSON' scripts/qualification/portable-costs.test.mjs
```

## 2026-12-13 — Inventory Effect round trips

The [two trials](../../benchmarks/baselines/2026-12-13-macos-arm64/effect-exchange/)
used the same generated Node inventory tasks on Apple M2, macOS arm64,
Rust 1.98.0 and Node 24.6.0. The checkout was based on
`e77475556cc9fd0c54bf5754615451613d75642f` with unpublished changes.
The Release worker with the optional `bench-exchange` feature had SHA-256
`03f2d1ec918efd37d5208e604578aa8f4d6760ccfa6a6100b6158f93aa2f2cf7`.
The local SDK JavaScript tree digest was
`2d4d4cc92d0b700429bf358d1542d5aae41b97d25f868702df66f5d5b82b9408`.

Each row pools 2,048 pairs with timing off and on, including 32 worker
starts per arm. Each trial discarded 128 warmup pairs per row. The second
trial reversed the initial order. Both arms checked the same outcomes,
Fuel, receipt evidence and retained stock. All 12,288 measured Effects
matched their worker, invocation and request number. Each v2 arm saw
32 compilations and 2,016 hits per task.

| Mode and task | Full call p50, probes off (µs) | Paired probe change | Exchange p50 / p95 (µs) | Transport | JSON | Host handling | Other |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| v1 read | 137.6 | +0.95% | 43.75 / 62.33 | 51.40% | 19.52% | 18.35% | 10.72% |
| v1 reserve and read | 191.3 | +0.76% | 87.10 / 111.88 | 45.57% | 21.35% | 21.95% | 11.13% |
| v2 read | 131.8 | +0.98% | 43.54 / 61.50 | 46.81% | 21.25% | 20.45% | 11.50% |
| v2 reserve and read | 179.3 | +0.39% | 84.79 / 113.21 | 45.85% | 22.18% | 20.99% | 10.98% |

The [measurement guide](../../benchmarks/effect-exchange/README.md)
defines each interval. The last four columns divide accumulated phase time
by accumulated stdio exchange time with probes enabled. Both exchanges
in a reservation are summed before taking percentiles. The separate v2
medians were 41.63 µs for `stock.reserve` and 43.42 µs for `stock.remaining`.
Compilation and final verification occur outside these intervals.
The paired change compares complete invocations within one mode.

On v2 the pipe interval including buffering and scheduling accounted for
35.94% on reads and 34.65% on reservations. Worker thread handoffs added
10.86% and 11.20%. Transport was the largest category in all four rows.
As a sensitivity check, keeping the fastest 1,946 invocations in each row
gave transport shares of 44.68%, 43.10%, 43.67% and 42.53% respectively.
The table retains every sample.

Node request decoding alone took 11.92% and 13.59% on v2. The synchronous
stock methods inside host handling took 0.15% and 0.49% including wrapper
and clock costs. The rest of host handling includes live grant checks,
binding, promise continuations, receipts and reply validation. These tiny
in-memory methods do not predict the cost of a real GUI or storage call.

### Reproduce the exchange checks

The worker first rejected the new benchmark option. The Node transport
test then observed zero marks for one delivered request. The driver and
statistics checks initially lacked the measurement, aggregation and archive
modules. The archive test failed until the two sample sets were present.
The same assertions passed after implementation.

```sh
node --test --test-name-pattern='exchange benchmark' packages/javascript/test/worker-reuse.test.mjs
sh scripts/check.sh benchmark-effect-exchange
node benchmarks/effect-exchange/run.mjs --reverse
node --test --test-name-pattern='Effect exchange' scripts/qualification/portable-costs.test.mjs
```

The benchmark group passed three Rust and four Node checks. The
`registered`, `javascript`, `node-consumer`, `consumer`, `portable-tasks`,
`tauri-portable` and `tauri-desktop` groups passed. The default worker
rejected the benchmark option. The benchmark build preserved the stdout
protocol and discarded timing output on failed runs.

## 2026-12-13 — Compiled program reuse

The development [v2 sequential worker](../operations-host-protocol.md#reuse-the-last-compiled-program)
retained one admitted program and its matching host. Every call supplied
the full source and declarations. A new connection bound the callbacks
only while the new VM ran. The original `sequential-v1` mode compiled on
every start. Both modes used the same installed Node SDK, generated stock
binding, Release binary and application verifier.

The [four runs](../../benchmarks/baselines/2026-12-13-macos-arm64/compiled-worker/)
used Apple M2, macOS arm64, Rust 1.98.0 and Node 24.6.0. The local tree
was based on `e77475556cc9fd0c54bf5754615451613d75642f` with unpublished
changes. The development worker SHA-256 was
`fb3228f5c999d4fffe67efbfcf5d3f0b6858231655688b234c564b7bb656a7bb`
and the packed SDK SHA-256 was
`998537064e954e7d7a6ce2e4a1ad10fb3e811116c259906cd3736277ebaba38d`.

### Cost of a verified inventory call

Each run discarded 128 warmup pairs per task and timed 1,024 new pairs.
The first caller alternated, with reversed initial order in two runs.
For each task the two arms started a worker on the same 64 of 4,096
pairs. On the v2 arm, the outer reports recorded exactly 64 compilations
and 4,032 hits. The table includes the worker starts. The last column
is the median of the relative change within each pair.

| Task | v1 p50 / p95 (µs) | v2 p50 / p95 (µs) | Paired change |
| --- | ---: | ---: | ---: |
| Read stock, one Effect | 140.5 / 190.5 | 136.8 / 186.6 | −3.27% |
| Reserve and read, two Effects | 194.1 / 260.2 | 181.6 / 240.5 | −6.02% |

Excluding process starts gave −3.27% and −6.04%. All four runs favored
v2 on the paired median for both tasks. Startup still took about 2.3 ms.
These short programs still pay for the full wire exchange and application
verification. The hit rate reflects repeated tasks on one endpoint.
Alternating different programs replaces the single entry on each call.
See the [measurement commands](../../benchmarks/worker-reuse/README.md#compare-compilation-on-repeated-tasks).
Run `node --test scripts/qualification/portable-costs.test.mjs` to verify
the archives and recompute both sets of pooled numbers.

### Session isolation

Rust and the independent Node application ran the [same sequence](../../fixtures/application-operations/worker-reuse-v2.json).
Two reads left the ledger untouched. Consecutive reservations of “Spare
parts” and “Filters” issued distinct tickets ending in 993 and 994 while
the request IDs restarted at 1. Each read had 9,998 Fuel left. Each
reservation had 9,988. Removing write authority prevented a third write.
A separate Rust case revoked a capability used only in a cold branch.
Recompilation rejected the entire program before even its first read.
Other cases changed source, declaration order, names, types, grants and
entry arguments. A late reply with a matching request number could not
complete a fresh session.

After one successful reservation, the Node Consumer interrupted another
one before or after commit. Revocation and cancellation left exactly one
ticket before commit or two afterwards. Losing the reply after writing
also left two. A fresh read observed the ledger without inheriting the
old ticket or repeating the write. Logging and per-run profiling used
dedicated one-shot workers.

The original worker rejected the new command before its first frame.
The original SDK rejected the new option. Eight Consumer cases failed
with the old worker. The previous benchmark could not select or verify
the two compilation modes. After rebuilding, the same focused checks
passed, including rejection of mismatched ready versions and invalid
compilation metadata.

```sh
cargo test --locked --offline --profile lean --target-dir "$PWD/target" --manifest-path hosts/registered/Cargo.toml --test worker_reuse compiled_
node --test --test-name-pattern=sequential-v2 packages/javascript/test/worker-reuse.test.mjs consumer/javascript/tests/worker-reuse.test.mjs
node --test --test-name-pattern=compilation benchmarks/worker-reuse/run.test.mjs
```

The installed portable trial passed 35 checks. The registered worker
group passed all 13 sequential integration cases. The SDK, Tauri frontend
and Node application passed 551, 115 and 308 tests respectively. The
independent Rust Consumer, portable Tauri and desktop Tauri groups passed.
Five desktop tests needed permission to listen on loopback for their
local HTTP fixture. The desktop group's separate interactive WebView
case remained excluded. The 0.4.0 caller passed 84 checks in each of the
four old and new SDK and worker combinations.

The existing one-shot paths also passed the six Rust, Node and C#
operation-evidence cases and five Python, C and C++ scalar cases.
The v2 trial covers Rust worker protocol tests and the Node SDK on macOS.
It establishes no timing or program-reuse results for those other SDKs.

## 2026-12-13 — Node SDK validation costs

Two offline applications installed different builds of `@leselang/bridge`
0.4.3. The [baseline inventory](../../benchmarks/baselines/2026-12-13-macos-arm64/portable-tasks/inventory.json)
identifies the clean package and the shared Release worker. The candidate
came from local changes on `e77475556cc9fd0c54bf5754615451613d75642f`.
Its npm archive SHA-256 was
`b7c711cfbc1462b2236de74eb61bcd3c810505ecb3a67390a4cb0f6681095b0b`.
Both applications ran on Apple M2, macOS arm64, Node 24.6.0 and Rust 1.98.0.

The SDK counts UTF-8 bytes during validation. It recognizes plans it has
already detached and frozen, and shares a bounded catalog snapshot for
declarations created by its own operation registry. A custom registry can
still change nested fields between calls. The host checks each submission's
signal and report before verification. Both builds compile on each call
and obtain fresh grants, Fuel and receipts.

The [paired benchmark](../../benchmarks/worker-reuse/README.md#compare-two-installed-sdk-builds)
timed `invoke` through verified delivery with explicit `sequential-v1`.
Each host checked its generated catalog against the same fixture at setup.
Every call checked the typed outcome, Effect count, Fuel and independent
ledger. Reading left stock unchanged. Reserving wrote
once and read the balance with the returned ticket. Four runs produced
4,096 pairs per task, including 64 matched worker starts per task. The
[archive check](../../scripts/qualification/portable-costs.test.mjs) puts
the reversed run back in baseline-to-candidate order before pooling.

| Task | Baseline p50 / p95 (µs) | Candidate p50 / p95 (µs) | Median of per-pair changes |
| --- | ---: | ---: | ---: |
| Read, one Effect | 243.7 / 1,921.5 | 203.9 / 1,882.8 | −18.8% |
| Reserve, two Effects | 266.1 / 2,109.7 | 219.5 / 1,661.3 | −17.9% |

Across the 4,032 pairs per task without a launch, the corresponding
changes were −18.9% and −18.0%. Absolute times varied substantially.
In the [first run](../../benchmarks/baselines/2026-12-13-macos-arm64/bridge-cost/trial/summary.json)
the reservation p95 including starts rose from 7.05 to 7.67 ms.
The median change favored the candidate in all four runs. These local
measurements establish no tail-latency guarantee or browser speedup.

The focused tests ran against the previous build before each change,
then against the rebuilt SDK with the same assertions.

```sh
node --test packages/javascript/test/agent-data.test.mjs
node --test --test-name-pattern=detached packages/javascript/test/agent-data.test.mjs packages/javascript/test/operation-host.test.mjs
node --test --test-name-pattern='SDK registries' packages/javascript/test/operation-host.test.mjs
node --test --test-name-pattern='SDK comparisons' benchmarks/worker-reuse/run.test.mjs
```

The byte-budget fixture counted 22 encoder calls before the change and
zero afterwards. Equal plans and static catalogs initially arrived as
separate copies. The revised tests confirmed identity reuse, refused an
accessor without invoking it and allowed a single verification of the
current report. The old benchmark ignored the two supplied SDKs and only
understood worker-lifetime archives. The new checks cover both formats
and reject unmatched rotation counts. All focused checks passed.

The JavaScript group passed 549 SDK and 115 Tauri frontend tests.
The Node Consumer passed 300 tests and the installed portable trial
passed 27. The 0.4.0 caller passed 84 cases in each of the four SDK
and worker combinations. Both Chrome acceptance groups passed, including
47 Wasm checks and five relay tests. The browser job preserved the draft,
submitted once and displayed no previous result after reopening a failed job.

## 2026-12-13 — Generated review tasks across visits

The [fourth 0.5.0 goal](../roadmap-0.5.0.md#4-keep-a-gui-task-tied-to-the-original-visit)
ran from a working tree based on `d75e273ac0f348b5f205ca197b140d26cb192f3e`
on macOS 27.0.1 arm64, Node 24.6.0 and TypeScript 5.9.3.
The lean worker SHA-256 was
`bcd95d09f17009b3c3a6e64bc54c5d5614f974bf546ece7295672325a8ee3746`.
The test used an in-memory registered button, a backing record, the real Rust
VM and an offline caller. There was no installed GUI, browser or model service.

The [same caller](../../consumer/javascript/agent/direct-tasks.mjs) used
the [generated review catalog](../../consumer/javascript/agent/generated/review/catalog.json)
to select a read or a write. From pending, the three scalar Effects returned
`done` and committed once. A separate registered GUI program found and
observed the disabled button with one click. In the opposite direction,
a registered GUI click completed the record and the generated one-Effect
read verified it without another click. A simulated display that stayed
pending after a real write failed application verification.

The [controlled pauses](../../consumer/javascript/tests/context-bound-tasks.test.mjs)
held an actual dispatch, handler reply or successful verification. At each
pause the test left the inbox for Tools and returned to the same owner,
ID and record. Counts include the operation waiting to commit.

| Held at navigation | Operations attempted | Retained writes | Outcome of the original call |
| --- | ---: | ---: | --- |
| After discovery, before invocation | 0 | 0 | Admission failed |
| Initial inspection reply | 1 | 0 | No write dispatched |
| Before mutation | 2 | 0 | Commit refused |
| Write reply | 2 | 1 | No confirmation dispatched |
| Confirmation reply | 3 | 1 | No result delivered |
| Successful verification | 3 | 1 | `task_delivery_withheld` |

No old call returned a result or retried. A fresh binding without grants
could not read. A new read-only binding observed the single retained write
while the old reply was still blocked. The former binding remained unusable.
A same-ID replacement kept its own pending record and zero clicks.
A draft survived byte-for-byte. Editing and undoing also retired the old
revision, including a pending registered GUI click.

Before the visit check, the two pre-commit pauses each allowed one write
and an old verified result reached the caller. Checking only the visit
still allowed a write after edit and undo. Moving the last button read
ahead of the generated commit check also fixed a synchronous revoke or
cancel during that read. A separate preflight test detected one control
read after navigation or loss of read authority. Both now sample zero.

After the [build and generation checks](../operation-interface.md#bind-a-review-task-to-one-visit),
`node --test consumer/javascript/tests/context-bound-tasks.test.mjs` passed
28 cases. The `javascript`, `node-consumer` and `registered-gui` groups passed.
The Node Consumer ran 290 tests including the 28 above. The separate
15-case registered GUI comparison still matched Rust, Node and C#.
The generated review binding itself ran on Node only.

## 2026-12-13 — One offline caller on two inventory hosts

The [third 0.5.0 goal](../roadmap-0.5.0.md#3-switch-hosts-without-changing-the-caller)
ran on macOS 27.0.1 arm64, Rust 1.98.0 and Node 24.6.0. The working tree
contained local changes based on `8489bfa6e3878538889c2fc7ddb3d9fe58a3e07b`.
The Rust endpoint embedded the VM. TypeScript used the generated stock
bindings and the real v4 worker with SHA-256
`32b07464dec4faca848266088bb0767a82e22ded2b21c89eafbe7430d61c4e95`.
The two applications used separate in-memory ledgers. No model service,
installed GUI, durable restart or performance measurement was involved.

The [caller](../../consumer/javascript/agent/direct-tasks.mjs) selected
the unique task with the requested effect. The [test driver](../../consumer/javascript/tests/direct-task-parity.test.mjs)
changed only the launch command, compared the two records and checked the
[expected values](../../fixtures/application-operations/direct-task-outcomes.json).
It also sent an undeclared operation ID directly to test host rejection.
All 14 pairs matched, including the generated catalogs, named selections,
ordered attempts, live grants, caller results and retained reservations.

| Case | Caller outcome | Attempts before recovery | Writes |
| --- | --- | ---: | ---: |
| Read | Verified, 9,998 Fuel left | 1 | 0 |
| Reserve and read back | Verified, 9,988 Fuel left | 2 | 1 |
| Missing read or write grant | Failed before execution | 0 | 0 |
| Undeclared task or extra input | Rejected by host | 0 | 0 |
| Revoke or cancel before commit | Failed or cancelled | 1 | 0 |
| Revoke or cancel after commit | Failed or cancelled, late reply rejected | 1 | 1 |
| Lose the successful write reply | Failed, no balance delivered | 1 | 1 |
| Incorrect balance | Application verification failed | 2 | 1 |
| Revoke or cancel during verification | Delivery withheld or cancelled | 2 | 1 |

Rust dropped an actual dispatched receipt before acceptance. On Node, the
[relay](../../consumer/tests/support/lost_reply_relay.rs) correlated the
successful reply with the worker request and cut the connection before
forwarding it. Both paths stopped before `stock.remaining`. A late receipt
after revocation or cancellation failed at Rust acceptance or the generated
Node registry's final authority check. During verification the application
controlled delivery after VM completion.

For each of the eight injected interruptions or incorrect results, the
driver reauthorized only `stock.read` on the same ledger. One new read
returned `9007199254740999` for zero writes or `9007199254740998` for one.
Every retained row contained `Spare parts` under ticket `9007199254740993`.
The original failure remained unchanged. No reservation was replayed.

Focused checks after [building the endpoints](../operation-interface.md#compare-two-inventory-hosts)
were run from the repository root.

```sh
node --test --test-name-pattern='missing task grants' packages/javascript/test/task-host.test.mjs
cargo test --manifest-path consumer/Cargo.toml --locked --offline --profile lean --target-dir target --example inventory_endpoint
node --test consumer/javascript/tests/direct-task-parity.test.mjs
```

Initially the Rust endpoint lacked its command loop and the relay refused
the inventory workflow. The missing-grant test also exposed a conservative
`possiblePartialEffects: true` before any dispatch. Node now checks the
whole task before entering execution and retains live authority checks.
Adding grant observations exposed a difference in fault setup. Rust had
cleared both grants during verification. Both tests now revoke only
`stock.write`, so retaining read access cannot authorize delivery.
The focused SDK test, nine Rust endpoint tests and 17 paired-suite tests
passed. The latter include three checks of the caller, matrix and process
handling. With Node absent from PATH, `sh scripts/check.sh consumer` passed
1,091 tests across SDK and Consumer invocations, plus strict Clippy checks.
The `javascript`, `node-consumer` and `dotnet-consumer` groups
passed, including 262 Node application tests. The .NET group exercises the
existing relay clients separately.

## 2026-12-13 — Independent Rust source mapping

The [second 0.5.0 goal](../roadmap-0.5.0.md#2-generate-rust-bindings-from-an-independent-implementation)
ran from local changes on `8489bfa6e3878538889c2fc7ddb3d9fe58a3e07b`
on macOS 27.0.1 arm64, Rust 1.98.0. With Cargo dependencies already cached,
an empty temporary target directory and no `node`, `npm` or `npx` on PATH,
the [Rust Consumer](../../consumer/tests/interface_mapping.rs) built and ran
offline. The Rust SDK generated calls and JSON from an annotated `impl`.
It used no Node artifacts. The TypeScript comparison ran separately with
Node 24.6.0 and the same worker build as the shared TypeScript trial below.

| Shared case | Verified result | Independent state check |
| --- | --- | --- |
| Inventory | Read `9007199254740999` in one Effect. Reserve and read back `9007199254740998` in two. | Zero writes for the read. Exactly one `Spare parts` reservation under ticket `9007199254740993`. |
| Shelf label | `东区 / A1` in one Effect for either input order | The method received zone first and code second on both calls. |
| Review | Boolean `true` in three Effects | Only `doc_1` was marked, once. Confirmation used the exact integer receipt. |

Both Consumers checked the same three descriptors and catalogs against
[interface v1](../../fixtures/application-operations/interface-v1.json).
The Rust checks also rejected 20 invalid documents and four mismatched
registries, preserved raw duplicate keys for validation and exercised the
inclusive UTF-8 boundaries. Revoking after authorization prevented dispatch.
Cancelling after one write rejected the late receipt. A newly authorized
read confirmed the remaining balance and the ledger held one reservation.

The [inventory example](../../consumer/examples/mapped_inventory/main.rs)
printed the descriptor, catalog and default run in three separate invocations.
After JSON decoding, the first two matched the TypeScript generator's
`interface.json` and `catalog.json`. The complete default run matched
`node consumer/javascript/agent/stock-tasks.mjs`, including `verified`,
`possiblePartialEffects: false`, two Effects and 9,988 remaining Fuel.
These were separate in-memory applications. Switching endpoints under
one caller and comparing interruption outcomes remains the third goal.

Reproduce from the root after [fetching the dependencies](../testing.md).

```sh
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test interface_mapping
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --example mapped_inventory
```

The first test initially lacked the generated constants, then the execution
tests lacked `TaskHost`. The first running reservation retained 9,990 Fuel.
A focused dispatch test showed that a callback ran without the worker's
one-unit charge. An oversized receipt also escaped classification after a
write. With callback metering and result bounds in the Rust adapter, all
ten integration tests passed. The example test passed for both exports and
the verified run. The [SDK](../../packages/rust/README.md) also checks
invalid signatures at compile time.

The `consumer` group passed 1,082 tests across the SDK and Consumer
invocations with no Node on PATH. The `language` group passed 2,437 tests.
`smoke`, `javascript` and `node-consumer` also passed, including 245
independent Node application tests.

## 2026-12-13 — Shared interface cases and TypeScript binding

The first [0.5.0 goal](../roadmap-0.5.0.md#1-define-the-shared-interface-cases)
ran against local changes based on `8489bfa6e3878538889c2fc7ddb3d9fe58a3e07b`
on macOS 27.0.1 arm64. Node 24.6.0 and TypeScript 5.9.3 generated the
bindings. The independent Node Consumer used the real Rust 1.98.0 lean
worker v4 with SHA-256
`32b07464dec4faca848266088bb0767a82e22ded2b21c89eafbe7430d61c4e95`.
The caller was offline. Application state lived in memory.

The [shared cases](../../fixtures/application-operations/interface-v1.json)
matched all three independently specified task catalogs. The SDK rejected
20 invalid documents before registry access and four mismatched operation
sets before handler execution. It accepted the document, summary and
argument byte limits and rejected each limit plus one byte.

- The isolated npm install ran the generated inventory task without the
  mapper. Its discovered catalog, arguments, two Effects and result matched
  the shared case. The ledger showed one reservation for `Spare parts` and
  `9007199254740998` units left. A separate zero-input read left the count unchanged.
- Both declaration orders crossed with both caller argument orders produced
  `东区 / A1`. Each invocation entered the native method once in `zone, code` order.
- The middle step of the review task marked `doc_1` exactly once. The
  verifier matched receipt `9007199254740993`. Discovery listed
  `reviews.view` once before `reviews.edit` and classified the task as a write.

The focused tests first reported missing shared cases and missing direct
evidence from the installed application. A separate regression reproduced
an edited JSON artifact loading after an ordinary parser collapsed duplicate
keys. Checking the original file bytes rejected duplicate fields and a
changed version token. Regeneration followed by `--check` passed.

```sh
node --test packages/javascript/test/interface-v1.test.mjs packages/javascript/test/generate-interface.test.mjs
node --test consumer/javascript/tests/interface-v1.test.mjs consumer/javascript/tests/stock-tasks.test.mjs consumer/javascript/tests/package.test.mjs
```

The `javascript` group passed 538 SDK and 115 Tauri frontend tests.
The `node-consumer` group passed 245 Node Consumer tests and its supporting
checks. This qualifies the shared cases and the TypeScript adapter only.
Independent Rust generation, paired execution and GUI visit changes remain
separate goals.

## 2026-12-13 — Source mapping and direct inventory calls

The [interface v1 trial](../operation-interface.md) used a development
checkout based on `8489bfa6e3878538889c2fc7ddb3d9fe58a3e07b` with local
changes on macOS 27.0.1 arm64, Node 24.6.0, TypeScript 5.9.3 and Rust 1.98.0.
The independent Node Consumer used its existing in-memory ledger, an offline
caller and a real local worker v4 under `lese.operations`. The lean worker's
SHA-256 was `32b07464dec4faca848266088bb0767a82e22ded2b21c89eafbe7430d61c4e95`.
The trial covered one source language and no model service or installed GUI.

The mapper produced three operations and two tasks. The caller selected
`reserve_stock` from the generated catalog and passed one item. The worker
reported two Effects and 9,988 remaining Fuel. The verifier matched ticket
`9007199254740993` to the one new reservation, the requested item and the
balance `9007199254740998`. The subsequent zero-input `read_stock` returned
that balance in one Effect without another reservation. The caller could
change its input object after invocation without changing the recorded item.

With either capability missing there were zero writes. A deliberately
incorrect balance after the write produced `application_verification_failed`,
withheld the value and left exactly one reservation. The packed SDK also ran
the direct task in an isolated install. Simulated worker tests checked
out-of-order steps, changed arguments, cancellation and grant withdrawal
during verification separately from the real worker trial.

Focused checks first failed on missing mapping and invocation entry points.
Subsequent red tests caught an accepted mixed set of generated files, a
whitespace-only summary, a disclosed verifier exception and delivery after
revocation. The four SDK files below passed 26 tests and the stock Consumer
passed four. A separate two-copy install check failed on a missing `worker.mjs`
fixture and passed both cases once the test copied the helper.

```sh
node --test packages/javascript/test/operation-interface.test.mjs packages/javascript/test/typescript-source.test.mjs packages/javascript/test/generate-interface.test.mjs packages/javascript/test/task-host.test.mjs
node --test consumer/javascript/tests/stock-tasks.test.mjs
node --test consumer/javascript/tests/sdk-copies.test.mjs
```

The `javascript`, `node-consumer` and `tauri-portable` groups passed.
The JavaScript suites reported 532 SDK and 115 Tauri frontend tests.
The Node Consumer suite reported 243 tests. Both code examples and the
generation and drift checks in the interface guide ran from the repository root.
An independent offline check with Ajv 8.17.1 compiled the Draft 2020-12
schema, accepted the guide and generated descriptors and rejected twelve
malformed variants. The SDK checks cross-step compatibility and UTF-8 byte
limits separately.

## 2026-12-13 — Returning to a view and reading its report

Kyuubiki 3.9.5 reported that returning to the library did not revive
an earlier open request. This upstream trial used the independent Node
Consumer, in-memory controls and a real local Rust worker on macOS 27.0.1
arm64 with Node 24.6.0 and Rust 1.98.0. Navigation was test-driven.
The trial did not run the installed applications or repeat the downstream
handoff tests.

The working tree was based on `e307f8a83a744bb3f41386403502fcb99b0019a8`
with local Consumer changes. The local lean worker's SHA-256 was
`32b07464dec4faca848266088bb0767a82e22ded2b21c89eafbe7430d61c4e95`.
The `dist/bridge.js` entry SHA-256 was
`01ab6dd326e858919cad9843177aa9552ae6d75d6bfdef7563b6d6b96e3df941`.
Only the entry digest matched the downstream report. The 0.4.0 release
source pin remains separate from these development builds.

Before the change, releasing a verified `pending` check after leaving
and returning to the same item caused one click and one write. In the
[six pauses](../../consumer/javascript/tests/registered-task.test.mjs),
leaving during discovery or the initial check now produces zero clicks.
Leaving in the click handler before commit retains zero writes. Leaving
after commit preserves one write and its verified receipt while withholding
the old view's result. The host also refuses a Promise as authorization.

The [report handoff](../../consumer/javascript/tests/report-handoff.test.mjs)
initially accepted a replacement with identical bytes and a different ID.
After pinning the GUI observation, a mismatched manifest caused zero page
reads. Retiring an empty report or the final page withheld the body.
Cancellation during page zero stopped the batch with no restart.

| 65,536-byte JSON string | Pages | Sessions at 1 page | Sessions at 8 pages | Accepted scalar Effects in either run |
| --- | ---: | ---: | ---: | ---: |
| 65,534 ASCII x characters | 16 | 17 | 3 | 17 |
| 21,844 中 characters and two ASCII a characters | 17 | 18 | 4 | 18 |

All four bodies matched exactly. Counts include the scalar manifest and
exclude the two GUI Effects used to obtain each ID. The final in-memory
ID check starts no worker. This trial measured counts only.

After [building the Consumer](../node-agent-host.md#build-and-run), run

```sh
node --test --test-name-pattern='intent|late review check' consumer/javascript/tests/registered-task.test.mjs
node --test consumer/javascript/tests/report-handoff.test.mjs
```

## 2026-12-13 — Read-only review across worker versions

Viento Studio 0.3.8 reported a scalar v4 integration pinned to
`1122a926b1aa80973dc526dc17180d39ff1fa577` (LeseLang 0.2.3, worker and
bridge package versions 0.1.0). On macOS 27.0.1 arm64 with Rust 1.98.0
and Node 24.6.0, the local trial built that source and the released 0.4.0
implementation `ec683971b77043b3c7cce6278f6706634a27108d` in isolation.
The old Node and operations entry files matched both reported SHA-256
digests. Both workers were local lean builds. The old executable differed
from the application's recorded binary.

The trial replayed the six submitted programs with synthetic in-memory
handlers and no write port. Each row below used six fresh processes.

| Node bridge | Worker | Diagnostic selection | Outcome |
| --- | --- | --- | --- |
| Old | Old | Omitted | Matched the reported carrier messages and read counts. Scalar discovery exited 1. |
| Old | 0.4.0 | Omitted | Same outcomes. The callback failure prefix changed from `JavaScript uncertain` to `host uncertain`. |
| 0.4.0 | 0.4.0 | Omitted | The three compile failures retained display text. |
| 0.4.0 | 0.4.0 | `v1` | Both absent names yielded `unknown_operation`. The numeric `key` yielded `argument_type_mismatch` with expected `string`, actual `integer`, bytes `[44,45)`. |

Only the unchanged review produced a verified result. All three compile
errors stopped after the admission observation with zero handler calls.
Replacements changed only the owner evidence, leaving status `busy` and
revision `null`. A change at the second observation interrupted the sole
handler. A change at the third withheld the completed result. Both bridge
versions accepted separate synthetic registries of 32, 8, 2 and 4 operations
and refused 33 in one registry. The 0.4.0 worker advertised scalar
diagnostics v1. The GUI catalog query worked on both workers.

Six [independent review cases](../../consumer/javascript/tests/scalar-review.test.mjs)
and eight [directory cases](../../consumer/javascript/tests/report-directory.test.mjs)
passed with both the released 0.4.0 pair and the development pair. The
directory used a smaller synthetic JSON envelope than Studio's. Two
700-character CJK paths took 4,308 bytes together and 2,179 and 2,182
bytes on separate pages. A 1,400-character path and a 1,070-character
path with 256 indices each failed as a single row. The reference reader
kept every index intact and refused delivery after loss of the grant.

Run `node --test consumer/javascript/tests/report-directory.test.mjs consumer/javascript/tests/scalar-review.test.mjs`
with the built SDK and worker. The directory tests initially lacked a
reader, then exposed a missing oversize reason, refusal of an empty
directory and delivery after revocation during verification. All 14
checks now pass. The comparison used no Studio checkout, real storage
or model and did not rerun the application's own 59 tests.

## 2026-12-13 — Scalar source nesting and compile limits

On macOS 27.0.1 arm64 with Rust 1.98.0 and Node 24.6.0, the unmodified
0.4.0 checkout at `bd02ba88a5efbd19d40e7a6f89a7c1acc7349f1e` reproduced
all ten outcomes from the Suzaku Map 0.11.6 Linux meter report against
0.3.7. Both 15-read variants passed. At 16, only the direct ending ran.
Both 17-read nested programs failed. The one- and two-group programs ran
17 and 32 times. The three- and four-group programs failed before dispatch.
No rejected program received a v1 diagnostic.

The development worker built from local changes on that checkout reproduced
the same counts with v1 and v2. Only v2 identified the three parser depth
failures and the two expanded call-site failures. The [shared source cases](../../fixtures/application-operations/scalar-nesting-v2.json)
also compared typed and parameterless helpers. With 62 planned reads the
former hit the control node budget and the latter hit the call-site budget.
Every profiled compile rejection had zero exchanges, zero accepted Effects
and `vm_local_ns: null`. Successful runs kept the original result and Fuel in all three
modes. The Node Consumer returned a distinct integer at each request and
verified that the two successful 16-read variants returned 16 and 1.

Separately, the five-row source from the report ran against a synthetic
catalog. The host returned revision 23 and a six-item list. The list read
and all 15 field reads passed revision 23. After 17 Effects, the worker
returned the original list with 9,506 Fuel left. This trial used no live
input method, application draft or model.

The [focused commands](../scalar-source-shape.md) first failed on a
missing diagnostic for `bound-16`, then on the missing `call_limit` for
`group-47` after the parser case passed. Both paths now pass all ten shared
cases. A separate worker check used three functions with 11 nested choices
each to trigger `depth_limit` after expansion. The Node SDK rejected a
late compile diagnostic after dispatch and retained the single committed
write.

[Worker profile assertions](../../hosts/registered/tests/worker_operation_profile.rs)
· [Independent Node checks](../../consumer/javascript/tests/operations-conformance.test.mjs)
· [Diagnostic contract](../operations-host-protocol.md#identify-compile-limits-before-dispatch)

## 2026-12-12 — Cross-host operation evidence

On macOS arm64, three independent Consumers ran the
[same six cases](../../fixtures/application-operations/operation-evidence.json)
with Rust 1.98.0, Node 24.6.0 and .NET SDK 10.0.201. Rust used the embedded
VM. Node and C# each started a real v4 worker per execution. The application
was a deterministic document and job store. These cases model interruptions
inside the handler. The [lost-reply tests](../../fixtures/application-operations/lost-reply.json)
exercise transport cuts separately. Fixture SHA-256 for this run was
`71f28f6be2cafa4cdad888fb215979c9e0d32431fa7bf1df1dc4868b7f08aa6e`.

Every primary attempt was followed by a newly authorized read-only run.
A missing key always returned null. The original intent returned the exact
version `9007199254740993` when the write committed. The three sets of
observations matched each other and the expected records, including the
operation names, request positions, selected identifiers and interruption
codes. The table gives counts **per Consumer**.

| Case | Outcome | Saves | Submissions | Opens | Original key |
| --- | --- | ---: | ---: | ---: | --- |
| Current job | Verified | 1 | 1 | 1 | Current version |
| Previous job also displays `done` | Verification rejected | 1 | 1 | 1 | Current version |
| Switch before save | `context_changed` at request 1 | 0 | 0 | 0 | Absent |
| Lost save reply | `save_unconfirmed` at request 1 | 1 | 0 | 0 | Current version |
| Switch before submission | `context_changed` at request 2 | 1 | 0 | 0 | Current version |
| Ordinary error after save | Failed without a declared reason | 1 | 0 | 0 | Current version |

The initial Rust and C# checks could not obtain the selected identifiers
or an explicit interruption reason. A C# grant callback that caught the
interruption also let one write through. After rechecking the closed context,
the same test observed zero writes. The comparison check rejects missing
records, duplicate cases and mismatched observations. These checks can be
repeated from the repository root with the [local prerequisites](../../scripts/README.md).

```sh
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test operation_evidence
node --test scripts/operation-evidence.test.mjs
sh scripts/check.sh operation-evidence
cargo bench --locked --offline -p leselang-vm --bench effect-allocations -- --check-grants --check-polls
```

The optimized allocation check passed with receipt collection disabled.
Each poll yielding an Effect allocated once (192 bytes) for zero arguments
and twice (256 bytes) for one argument. Dispatch and acceptance allocated
nothing. This probe measures allocations only.

The regression groups in `sh scripts/check.sh all` passed across the main
run and two follow-up commands. Five local HTTP tests could not bind a
loopback listener on the first run. With loopback available,
`sh scripts/check.sh tauri-desktop` passed, followed by the remaining
`sh scripts/check.sh smoke` group. The existing 15 registered GUI cases
still matched. A final `sh scripts/check.sh node-consumer` run passed all
195 Node tests, including selecting only request 2 in a three-Effect run.
The development tensor validated 104 cells. No Windows run or live product
acceptance was part of this comparison.

## 2026-12-12 — Host interruptions and receipt verification

The [Node operation host](../application-operations.md#verify-identifiers-from-the-current-run)
now lets the application select identifier results for one verification and
declare a reason when a handler stops. These SDK features use the existing v4
worker. There is no automatic lookup, retry or grant restoration.

The first focused runs had no interruption reason, no direct-call reader and
no receipt list. A live policy callback that caught an interruption still
allowed one pending write. After rechecking the gate, the test retained zero
writes. The packed TypeScript Consumer also caught a regression in invoking a
legacy handler with its existing context. Both that call and the extended
registry handler now compile.

The independent Consumer exercised a stop before commit and a lost reply
after commit on the second Effect. Both retained the original uncertainty
error, no report and possible partial effects. The application retained zero
and one writes respectively. A previous handler's exception could not supply
a reason for the next dispatch. The verifier received two different version
and job pairs despite identical final report text. It rejected the second
run when the view still pointed to the first job. A fresh read-only run after
an interrupted submission returned an absent lookup then the original
version, with no receipt from the earlier write.

```sh
npm run build --prefix packages/javascript
node --test packages/javascript/test/operations.test.mjs packages/javascript/test/operation-host.test.mjs
node --test consumer/javascript/tests/operations.test.mjs consumer/javascript/tests/operation-receipts.test.mjs
sh scripts/check.sh javascript
sh scripts/check.sh node-consumer
sh scripts/check.sh tauri-portable
```

These groups passed on macOS arm64 with 485 JS SDK tests, 115 Tauri frontend
tests and 188 Node Consumer tests. The package test installed the packed SDK
in a separate directory.

### Workbench rerun with the local SDK

We repeated the [paired truss trial](#2026-12-12--workbench-truss-comparison)
on the same source revisions with the updated local JS SDK. The temporary
adapter registered the same five operations. It selected `truss.project`,
`truss.save` and `truss.run` for verification and called `context.interrupt`
based on the application's current project and pending save evidence.

| Lese path | Observation |
| --- | --- |
| Original recipe | Effects 1, 3 and 4 returned project `a7888d2dfb71dc00`, version `ba074d96eebc1b3e` and job `24e78db74f57ca9a`. The verifier checked the current selection and persisted job links. |
| Switch after save commit | `truss.save`, request 3, `context_changed`. The other project retained its draft. |
| Save response dropped | `truss.save`, request 3, `save_unconfirmed`. A separate read-only run confirmed version `68c9f448c829a14d` by the original key. |
| Explicit 210 GPa | The same starting project produced version `bc0f7d24a8772da6` and job `7ee0263c6b3860ac`. |

The two failures retained `host uncertain: operation_failed` on the worker
path. Neither invoked the verifier or submitted a job. Saved payload and full
result digests matched the previous trial for both automation paths. The
example still selected 70 GPa until the explicit modulus was set.
The temporary scripts and eight case records are under
`target/verification/operation-receipts.KcCe4v/`. The worker digest was
unchanged. The new Node operation host SHA-256 was
`fa9a107356648d553d0a281c0ce70b8f02f337ead2059f7e57267135d0f0672a`.
The rebuilt solver CLI SHA-256 was
`abca0cf7e1f19c267de83f08561d1f3824df2e03b7f797381057f7ddc4102ef4`.

## 2026-12-12 — Workbench truss comparison

PWDT and Lese agreed on the saved model, job input and complete result in
both successful pairs. Both also reproduced a **material mismatch** in the
Workbench example. Selecting `activeMaterial: "210"` alone left all 23 bars
at 70 GPa. The material label by itself cannot verify the solve.

### Setup and checks

We exported Kyuubiki daji 3.9.0 at
`ae9c9d6df4cf9808fc9e4c9c56dabc891d34d67a` and used its installed dependencies
on macOS arm64 with Node 24.6.0 and headless Chromium 148.0.7778.96.
The Lese 0.3.0 working tree was based on
`a55c5a1602eaab914e02fc74c443b896b0a2f346` with local JS changes.
Playwright forwarded same-origin API requests to local Workbench services.
Each path had a fresh browser context per case and its own SQLite copy of
the same seeded projects. The services used the same local Rust solver.

PWDT ran `recipe/truss2d/closed-loop`. A temporary Node host registered
Workbench GUI commands through the public operation registry. The Rust
worker ran five Effects (`project → build → save → run → results`, 9,956
Fuel remaining). The program passed the selected project, saved version
and returned job ID between operations. Both paths opened the results tab.
The Lese program returned the job ID.
An independent check selected the submitted job in the editor, read its
full JSON and opened the linked model version. This tests the browser
workflow with a trial binding. A shipped truss adapter, the installed
desktop shell and independent solver accuracy are outside this run.

| Case | Observed on each path |
| --- | --- |
| Normal, project `dd3f2a1afdb26552` | One Save As, version 1, one completed job and one result. The editor, job response, result endpoint and SQLite agreed. The result linked back to the submitted project and version. |
| Switch, project `758c42f44ee90267` | After the service committed, hold the reply, select `3d3110e204105cfd`, set the draft name to `Human draft`, then release the reply. One version remained in the old project. The new project retained the draft name with no selected model or version and zero saved models. No job followed. |
| Lost reply, project `8a020553dfc0250b` | Drop the successful Save As response. After reload, the pending entry retained the initial request ID. One checkpoint GET returned `committed` and the original project, model and version. Selection stayed unchanged. No retry or job followed. |

The two interruptions each stopped the original Lese run at `save`.
PWDT and the Lese host reported `WORKBENCH_CONTEXT_CHANGED` for the switch
and a failed fetch for the lost response. The Lese worker exposed
`host uncertain: operation_failed` in both cases. The host retained the
specific cause. Recovery used a new two-Effect Lese program with only
`pending` and `check` granted (9,992 Fuel remaining). A prior successful
result remained in the catalog during both interruptions. Neither draft
claimed it as its own result.

For the three cases together, each database held three models, three
versions, three checkpoint records, one job and one result. We matched each
request ID to its stored checkpoint key, checked the latest version and
compared the submitted nodes and bars after resolving their material IDs.
The result's input matched that submission. Each path generated its own
identifiers. The full model payloads, submission content apart from the
version reference, and parsed result objects matched exactly across paths.

### Material control

Both runs used six bays, span 18, height 3.5, `loadY: -1500`, 13 nodes and
23 bars. The example sets the material label. The generator consumes
`youngsModulusGpa` separately. Repeating on fresh copies of the same project
with `state/setParametric { youngsModulusGpa: 210 }` before either workflow
changed the stored material from Custom to Steel. The same change reached
the job and the result's input. Maximum displacement fell by a factor of three.
The explicit 210 GPa control covered the successful pair only.

| Initial setting | PWDT version → job | Lese version → job | Maximum displacement | Maximum stress | Total strain energy |
| --- | --- | --- | ---: | ---: | ---: |
| Label 210, effective 70 GPa | `8ffae10064289b62` → `f10d944dc653b034` | `74f3a5131b674943` → `350eada4741e73ea` | 7.071175390829393e-5 | 187500 | 0.05169235523629352 |
| Label 210, explicit 210 GPa | `644555499501a4a9` → `2e580bfe51e3c88a` | `36e32a6f23776072` → `eab6fafe86e479a6` | 2.3570584636098017e-5 | 187500.0000000009 | 0.01723078507876455 |

Local scripts and receipts are in `target/verification/truss-comparison.jcnLZH/`.
Payload and result digests use compact JSON with recursively sorted object
keys and unchanged array order.

| Item | SHA-256 |
| --- | --- |
| Lese worker | `97594c6f2b5aff2aa451735e9890f5dfb76582820aeab46ce10f822d9972fe8f` |
| JS Node operation host | `b991d7b26f177c9cb3a7fad4a08119de43b3158132d509c7a0f18544bb83c888` |
| Kyuubiki solver CLI | `5b123dc786bb26b67a9b25e0318e8c3d8e1eb7426c2ef5d660c8e4d13e7830fe` |
| 70 GPa version payload | `38968d8f0b152a8c2c39f2bcfffb2c5ca3febff6ae8449d690d8c1cbe412f39a` |
| 70 GPa result | `1b3dea58cb8e0396f49468d832eb283f3f538f9e7573daea492c79ca5b6fa224` |
| 210 GPa version payload | `9d7791bd3a09b94cdc205a00287ac838e6d44b36fad727152b6e5a21edb0f524` |
| 210 GPa result | `b9b6ed773f633826cb5e2a8c94f18abd715d5bc81c09e3250eb9a53525e5ad0c` |

## 2026-12-12 — Application identity during a write

On macOS arm64 with Node 24.6.0, a Save click first returned `ok` and wrote
to the second project when its same-looking project slot was replaced after
admission but before the handler ran. The Save button stayed mounted. The
same test now observes `rejected / stale_revision`, zero handler calls and
zero writes. A freshly observed click writes once to the second project.

For a custom host exposing `bindingRevision`, the original implementation
entered the handler after a switch and allowed one write when the binding
changed during an await or inside the commit-time control read. The five
timing cases now retain zero writes before commit and one after commit.
Each stops the affected run once and withholds a successful reply.

With the real worker and an EventTarget fixture, replacing the Publish
button just after the second text request initially delivered both input
events. After the fix, the title remained `Committed`, a new read-only task
returned the original body `Untouched`, and the body and Publish controls
received zero events. The interrupted task reported
`application_bindings_changed` and possible partial effects.

Run the focused checks from Lese with the Node Consumer dependencies installed.
The Consumer used the standalone worker with SHA-256
`97594c6f2b5aff2aa451735e9890f5dfb76582820aeab46ce10f822d9972fe8f`.

```sh
npm run build --prefix packages/javascript
cargo build --locked --offline --profile lean --target-dir target --manifest-path hosts/registered/Cargo.toml --bin leselang-agent-worker
node --test --test-name-pattern='project switch after click admission' packages/javascript/test/dynamic-application.test.mjs
node --test --test-name-pattern='binding changes fence a custom host' packages/javascript/test/registered-host.test.mjs
node --test --test-name-pattern='remount after text admission' consumer/javascript/tests/dynamic-dom.test.mjs
```

The regression groups passed with 482 SDK tests, 115 Tauri frontend tests,
184 Node Consumer tests and the portable Tauri checks. Rust, Node and C#
also agreed on all 15 existing registered GUI cases.

## 2026-12-12 — Workbench project and study readback

We ran Kyuubiki daji 3.9.0 in headless Chromium on macOS arm64. The three
Lese cases passed on the working checkout before and after the SDK change.
During development the downstream handoff code changed, so we repeated
those cases and three Workbench controls against an isolated export of
`ae9c9d6df4cf9808fc9e4c9c56dabc891d34d67a` with its installed frontend
dependencies. All six passed with zero skips. The editor, JS Bridge and
Rust VM ran locally. The project catalog, library, desktop handoff and
solver responses were fixtures.

| Path | Observed outcome |
| --- | --- |
| Lese project observation | With two projects named Cantilever, `read-active-project.lese` returned `second-beam`. Clicks, project mutations and library writes were all zero. |
| Lese draft conflict | With 12 N committed and 37 N in the editor, the old study grant returned `draft_conflict` with zero clicks. Navigation preserved the draft. After manual discard, re-entry and confirmation, a fresh grant applied 350 N in one click. The application independently read back 350 N. No job was posted. |
| Lese study submission and readback | Three clicks set the support, set the load and submitted one job. A new browser context read `durable-test` by ID and returned the original 350 N load and grids of 8, 27 and 125 nodes. When the fixture reported failure the UI showed zero result rows. Workbench also rejected a different project or job ID. Total submissions stayed at one. |
| Workbench project switch | PWDT saved a second model in the second project. The first model retained its original contents. |
| Workbench lost replies | Save and Save As each lost a committed response. After reload, the journal retained the same request ID. A GET recovered the exact version without another POST. Only an explicit open selected that version. |

The last two rows exercise Workbench's own save and recovery commands.
The three Lese cases use the low-level Bridge and application-owned grants.
The independent SDK tests above exercise the dynamic and custom connection
checks.

One additional temporary probe used the same source export. We duplicated
the initial project under ID `same-name-second`, granted 350 N on `x_max`
in the first project and started `set-solid-face.lese`. In the transport's
`onRequest`, just before forwarding the first `gui.click` to the browser
Bridge, we awaited Workbench's `project/select` and inspected the new face.
The initial trace assertion omitted the worker's inventory reads. After
including `gui.list` and two inventory find/observe pairs, the trace matched
those reads, the program's own find/observe pair and one click rejected
with `stale_revision`. The old control recorded zero clicks. The complete
face observation still matched its pre-click state, with no load. A new
grant and session applied 350 N in one click to `same-name-second`. The
application read back `[350, 0, 0]` and the library recorded zero writes.

The commands below reproduce the six checked-in cases. The additional
probe used a temporary test harness. A matched PWDT/Lese truss run,
installed desktop handoff and solver accuracy remain outside this receipt.

Lese and the bridge reported package version 0.3.0 at
`a55c5a1602eaab914e02fc74c443b896b0a2f346`, initially clean and then with
the local JS changes. The worker advertised `javascript.registered`,
catalog 1 and protocol 1.

| File | SHA-256 |
| --- | --- |
| `target/lean/examples/agent_worker` | `8222190d522424267f616ee6676336564a9fc6de8918a16791a0d5d016bec412` |
| `packages/javascript/dist/bridge.js` before | `26110c703c70280cc8d03116e652e20c2c51648e1dd9b68f9f1c030af10ab5d2` |
| `packages/javascript/dist/bridge.js` after | `73ac009452e6b09dd1ebf3c932e86c7f7371bc5d171d9e952965250f439c3666` |

Build in Lese, then run from the pinned Workbench checkout with the same
shell environment. Check both Lese identity records in the output. Without
`KYUUBIKI_LESELANG_ROOT` the downstream tests can omit VM execution.

```sh
npm run build --prefix packages/javascript
cargo build --locked --offline --profile lean --target-dir target --manifest-path hosts/tauri/Cargo.toml --no-default-features --example agent_worker
export KYUUBIKI_LESELANG_ROOT="$PWD"
```

```sh
unset KYUUBIKI_SOLID_WORKFLOW_HTTP_PORT
node --test --test-concurrency=1 \
  --test-name-pattern='^(desktop handoff reads|solid draft survives|durable three-grid study|Workbench Pwdt switching project|reloaded WebView reconciles a committed checkpoint using GET only)' \
  tests/integration/workbench-ui-project-handoff.test.mjs \
  tests/integration/workbench-ui-solid-model.test.mjs \
  tests/integration/workbench-ui-project-boundaries.test.mjs \
  tests/integration/workbench-ui-checkpoint-reopen.test.mjs
```

## 2026-12-07 — Bounded page reads in one scalar session

The focused test first read a two-page report through three real v4 workers.
The same test now observes one manifest session followed by one session with
two accepted page Effects. A 64-page report of full 4,096-byte pages with
JSON control characters completed in nine sessions and returned all 262,144
original bytes. Two concurrent reads kept their own manifest IDs, indexes
and verified bodies. Withdrawing the read grant before page 1 prevented its
owner callback. Cancellation, replacement inside or between batches, a
missing page, and equal-length content with a different digest all withheld
the body. Each failed read requested its manifest once.

On macOS arm64, 12 ordinary pairs per input used the same release worker.
The 64 KiB ASCII median fell from 41.89 to 9.64 ms (17 to 3 sessions).
The predominantly Chinese median fell from 44.21 to 12.15 ms (18 to 4).
Separate profiled passes counted the same 17 and 18 accepted Effects
respectively for both strategies.
[Focused tests and command](../guarded-jobs.md#read-a-completed-report-by-snapshot-and-page) ·
[Benchmark method and samples](../../benchmarks/README.md#compare-single-page-and-batched-reads)

## 2026-12-07 — Opt-in scalar execution profiling

On macOS arm64 we ran the same two-Effect meter through a real v4
worker with ordinary and profiled starts. Both returned the exact same
report bytes, including `9007199254740993`, two Effects and 9,994 Fuel
remaining. The meter recorded one write. A missing write grant left the
balance untouched. Returning the wrong type after committing left that
write in place and yielded a profile with one exchange and zero accepted
Effects. An interrupted live handler kept its first write and could no
longer commit after cancellation. The host delivered one bounded sample
with no worker terminal record.

The focused Node Consumer tests initially failed at the missing
`executeProfiled` entry. The wire test initially saw EOF before ready.
An additional controlled peer wrote an otherwise valid error followed by
extra stdout. The host now discards the worker measurements after that
closure, while retaining the failure. Run the focused real-worker cases
after building the SDK and lean worker.

```sh
node --test --test-name-pattern='per-run profiling|cancelling a real profiled' consumer/javascript/tests/operations-conformance.test.mjs
cargo test --locked --offline --profile lean --target-dir target --manifest-path hosts/registered/Cargo.toml --test worker_operation_profile
```

The paged reader also ran 12 alternating pairs per input on the Release
worker. For the 17-session ASCII read the median within-pair cost of
selecting profiling was +2.66%. The 18-session Chinese read measured
+4.65%. Each profiled session produced one exchange, one accepted Effect
and an independent verification. These runs used a local development
checkout based on `80cef26`. The benchmark records the executable digest.
[Protocol](../operations-host-protocol.md#optional-per-execution-performance-summary)
· [Benchmark and samples](../../benchmarks/README.md#reading-a-paged-report)

## 2026-12-07 — Kyuubiki Hub navigation and Workbench readback

We reran Kyuubiki daji 3.8.8's two integration tests on macOS arm64 with
the real registered worker, the JS bridge and the Hub and Workbench
frontends in headless Chromium. All three tests, including the project
lookup subtest, passed with zero skips. The project catalog and desktop
handoff receipt came from isolated fixtures.

| Situation | Evidence from the run |
| --- | --- |
| Hub opened the library | The Lese script observed `projects/library` after one click. The browser independently checked the active tab and visible panel. |
| Hub was already there | The same script returned `false` with zero clicks. |
| User switched tabs after the click | The script also returned `false`, this time after one click. Its final observation and the visible panel both showed bundles. |
| Library lookup | Matching by ID distinguished `found`, `not_found`, `loading`, `load_failed` and `not_in_library`. These are application states. |
| Workbench received a project | The test initiated the handoff. Lese read `second-beam` from the editor with zero clicks even though two projects had the same display name. The project and library stores recorded zero writes. |

The downstream checkout was `6b40d85f0c59` with local handoff changes.
LeseLang and the JS bridge both reported package version 0.3.0 at dirty
checkout `57135c308f1958162524cf4f58a06b5e5dde1462`. Both test entries
reported these SHA-256 digests for the files they used.

| Artifact | SHA-256 |
| --- | --- |
| `target/lean/examples/agent_worker` | `483782eebc32843b99a50e8b6078a6a1984c47315efeb4c7551534c7c98475c5` |
| `packages/javascript/dist/bridge.js` (entry file) | `26110c703c70280cc8d03116e652e20c2c51648e1dd9b68f9f1c030af10ab5d2` |

To repeat from the Kyuubiki checkout, set `KYUUBIKI_LESELANG_ROOT` to the
built LeseLang checkout and run the two test files together.

```sh
node --test --test-concurrency=1 tests/integration/hub-leselang-navigation.test.mjs tests/integration/workbench-ui-project-handoff.test.mjs
```

We also exercised Kyuubiki's own `meshReportParts` and compared the
reassembled UTF-8 bytes with each input. At 65,536 bytes, ASCII took 16
pages and the predominantly Chinese sample took 17. Its reader performs
one additional program execution for the manifest. At 4,096 bytes its
short path used a single read. At 4,097 bytes the Chinese input used three
reads. These counts describe the downstream reader. Installed Tauri app
handoff, solver accuracy and per-page latency were outside that test.

The upstream registered-board example checks the action receipt, fresh
read-only observation and committed write count independently. The report
reader exercises a separate scalar worker with an immutable snapshot and
bounded pages. Both examples run through the existing Consumer group.
[Action and readback cases](../node-agent-host.md#distinguish-an-action-receipt-from-the-current-state)
· [Paged report cases](../guarded-jobs.md#read-a-completed-report-by-snapshot-and-page)

## 2026-12-07 — Suzaku scalar worker refresh

Suzaku 0.11.0 build 59 reported 48/48 interoperability methods passing
against clean LeseLang revision `a7be15b66108fbfe9a6a914cec03f6fb213ae173`.
Its compatibility changes were local to its checkout. The previously tested
worker passed 47/47 execution checks, and the discovery check recorded the
command as unavailable on that binary. Each current Suzaku target declares
25 of the 32 permitted operations. The application keeps a local limit of
64 Effects against a worker ceiling of 256.

Suzaku traced three frame-boundary failures to LF accounting in its
adapter. The upstream corpus lets another host replay those boundaries
against its own decoder. A separate process fixture records the committed
meter balance after clean completion, trailing output and a nonzero exit.
[Portable vectors and replay instructions](../../fixtures/application-operations/consumer-admission-v1/README.md)

On macOS arm64 the real worker accepted a 131,072-byte start and refused
131,073 bytes. The Python host accepted the exact request and terminal
limits. A test copy that omitted LF from the count failed both one-byte-over
cases. The process checks observed the same balance, `9007199254740993`,
and exactly one write after each of the three exits. Run
`sh scripts/check.sh scalar-consumers` to repeat the upstream checks.

Suzaku also reported seven private IBus protocol groups passing separately.
End-to-end execution of a worker script against its native input context
still needs joint acceptance. That test would require the native owner to
check draft identity, revision and grants at dispatch, then reconcile a
late completion against its original receipt. The integration report did
not measure latency or exercise direct Rust dependency resolution.
[Owner-revision and receipt examples](../guarded-jobs.md)

## 2026-12-07 — Per-run registered host results

On macOS arm64, an independent Node application ran `read_title` twice on
the same registered article and reused the same plan and abort signal. Both
real workers returned identical report text with the title `Same title`.
Each result carried the scope seen by its transport, a different session
ID, and its own successful verification. The trace contained one
`gui.find` and one `gui.observe` per run. The application recorded four
independent observations and its model stayed unchanged.
[Node Consumer](../../consumer/javascript/tests/verification.test.mjs)

The first SDK and independent Consumer runs failed because the host lacked
`executeVerified`. After implementation, a callback queued during detach
could neither consume the new result nor change the state used to verify it.
A later edit produced `after_observation_mismatch` when it occurred before
readback. A typed failure preserved one committed edit and its diagnostic.
Invalid bounded text remained available, oversized or non-string payloads
returned a null report, and a teardown exception propagated to the caller.
[Host tests](../../packages/javascript/test/registered-host.test.mjs)

The installed tarball's TypeScript test first failed on missing exported
types. It then compiled both the new direct caller and a custom implementation
of the existing `RegisteredAgentHost` interface. A separate smoke check
ran the two reads with the Wasm VM under Node JSPI, obtaining `run_1` and
`run_2`, two Effects and 9,942 Fuel remaining each. The Chrome/Wasm
cross-tab suite also passed.
[Package Consumer](../../consumer/javascript/tests/package.test.mjs)

Run the focused checks after building the SDK and reference worker.

```sh
node --test --test-name-pattern=executeVerified packages/javascript/test/registered-host.test.mjs
node --test --test-name-pattern='identical read reports' consumer/javascript/tests/verification.test.mjs
node --test --test-name-pattern='an external installed Node SDK consumer' consumer/javascript/tests/package.test.mjs
```

## 2026-12-07 — Session ownership at admission and verification

On macOS arm64 a registered GUI application closed its own Bridge during
attachment. The old host still started its carrier. The corrected host
stopped before startup with zero writes. In a second test the application
edited a field, clicked Save and cancelled its Bridge after the final
successful reply. The old host verified the report. The corrected host
returned the report for inspection and verification gave
`verification_interrupted`. One edit and one click remained. Passing the
old session ID to the next run's Bridge left the new run active and its
own report verified. These are in-memory application tests.
[Registered host tests](../../packages/javascript/test/registered-host.test.mjs)

Two routed-host tests changed the participant's report configuration between
router construction and the first catalog discovery. Both failed before the
fix. The corrected router kept its selected contract in both directions.
A v1 router retained `execution_object_unavailable`; a default-mode router
preserved the original interpretation of extension fields. Each accepted
one verification attempt, and a subsequent normal run succeeded.
[Router tests](../../packages/javascript/test/routed-workflow-host.test.mjs)

In the Node scalar host, an initial observation that cancelled a run or
closed the host used to trigger one more call to the grant provider. Both
controls now record zero grant queries, handler calls and verifier calls.
A new execution after per-task cancellation verified normally.
[Node host tests](../../packages/javascript/test/operation-host.test.mjs)

In the independent C# Consumer, cancellation inside the grant callback
initially raised an exception carrying an internal linked token. The same
test now observes the caller's token and one grant query, with zero handler
calls and zero commits. A fresh read-only run on the same host used one
Effect and returned the original balance of `10`.
[C# Consumer](../../consumer/dotnet/Program.cs)

All 15 publication cases matched across Rust, Node and C#. In the Chrome/Wasm
cross-tab run, refreshing or closing before the save left zero old-page
saves. Closing after the save retained it. Each replacement page observed
zero input and click events, and the next authorized workflow completed.

Run the focused checks from the repository root.

```sh
npm run build --prefix packages/javascript
node --test --test-name-pattern='an application that closes its Bridge|a Bridge cancelled after the final reply' packages/javascript/test/registered-host.test.mjs
node --test --test-name-pattern='routed verification keeps its original' packages/javascript/test/routed-workflow-host.test.mjs
node --test --test-name-pattern='a before observation can' packages/javascript/test/operation-host.test.mjs
sh scripts/check.sh dotnet-consumer
```

## 2026-12-07 — Terminal reports and local GUI replies

On macOS arm64 the registered application test committed one edit and one
click, then supplied a report whose before and after snapshots matched the
controls. The old host verified the report in four cases: a rejected
request, an uncertain click, a pending handler, and a pending reply
delivery. After the fix, each case retained exactly two application writes
and failed verification. Finishing the pending work afterwards did not
change that result. A refused request also fenced later writes in its run.
A fresh run could use the controls, and a v3 failure report kept its
`execution_object_unavailable` diagnostic.
An overlapping request had also triggered an extra application read before
the carrier received the first reply. The corrected host kept the read
count at three and the click count at zero. A carrier could still issue a
new request synchronously while receiving a successful reply.
[Registered host tests](../../packages/javascript/test/registered-host.test.mjs)

The Node scalar receiver previously accepted an embedded report beginning
with U+FEFF and returned text that an application could not parse as JSON.
It now parses the original string directly. The same character inside the
quoted scalar result survives unchanged.
[Scalar protocol test](../../packages/javascript/test/worker-protocol.test.mjs)

The Node and C# GUI Consumers had both accepted 10,001 remaining Fuel in
a successful report from a task started with 10,000. The main execution
and read-only reports now both require an integer from 0 through 10,000.
Both bounds passed. A negative number, a fraction, exponent notation and
a quoted number failed admission in the in-memory checks.
The Node read-only Consumer also rejected a failed execution that carried
a leftover string result and Effect count. A failure marker missing its
status failed admission in the primary run. A well-formed primary failure
report remained available for diagnosis.
[Node Consumer tests](../../consumer/javascript/tests/registered-gui.test.mjs) ·
[C# Consumer tests](../../consumer/dotnet/GuiPublicationChecks.cs)

The Rust, Node and C# Consumers agreed on all 15 registered publication
cases, including the edit and click counts after a lost acknowledgement.
The Chrome/Wasm acceptance also exercised closing or refreshing the draft tab
before the write and closing it after the save. All three runs cancelled.
Only the last retained an old-page save. The replacement page received zero
input and click events in every case.

Run the focused checks after building the JS SDK. The independent GUI group
then compares the three Consumers against the same publication fixture.

```sh
npm run build --prefix packages/javascript
node --test --test-name-pattern='a refused GUI request|registered verification preserves the GUI receipt|overlapping GUI requests|carrier can issue the next GUI' packages/javascript/test/registered-host.test.mjs
node --test --test-name-pattern='an embedded report preserves' packages/javascript/test/worker-protocol.test.mjs
node --test --test-name-pattern='primary and readback GUI reports|a failed GUI execution cannot' consumer/javascript/tests/registered-gui.test.mjs
sh scripts/check.sh dotnet-consumer
sh scripts/check.sh registered-gui
sh scripts/check.sh browser-wasm
```

## 2026-12-07 — Worker reply lifetime and request admission

On macOS arm64 a Python meter handler applied one increment and cancelled
its own exchange with the real v4 worker. The caller received cancellation
in both runs. Before the fix, the SDK had already written a reply to the
worker. After the fix, only the start frame left the host. The cancelled
session dispatched one write and zero reads. A new worker with only the read
grant returned `11` in one Effect, and the application still recorded one
commit. A separate in-memory test covers a worker exit already observed
when the handler returns. For a live worker, losing the grant or deadline
after a write produces an uncertain reply.
[Meter checks](../../consumer/python/test_meter.py)

Node and C# receiver tests used in-memory requests to check two admission
rules before application code runs. Each session consumes a challenge once,
even if a different request intervenes. The first check admitted the repeated
challenge before the fix. A new reader can start independently. The scalar v4
size check admitted an oversized inner request before the fix. The corrected
receivers accept exactly 32,768 compact UTF-8 bytes and refuse 32,769.
The boundary inputs include multibyte characters and required JSON escapes.
[Node receiver checks](../../packages/javascript/test/worker-protocol.test.mjs) ·
[.NET receiver checks](../../consumer/dotnet/ProtocolChecks.cs)

The C wire codec accepted 32 nested containers and a 524,288-byte input
in both C11 and C++17 callers. Both refused the next depth and byte.
These checks passed against the existing implementation.
[Native caller](../../consumer/native/sdk_wire_test.c)

Across the 15 registered GUI cases, Rust, Node and C# returned identical
observations. Cancellation before the edit left zero edits and zero clicks.
Cancellation after the edit retained one edit and zero clicks. Losing the
click acknowledgement retained one edit and one click, with execution
failed and verification false. Python, C and C++ also matched the five
shared scalar cases, including zero commits on a missing grant and one
commit on a wrong result type after a write.

After building the reference worker, run the focused Python checks and
the public SDK and independent Consumer groups from the repository root.

```sh
PYTHONPATH=packages/python:consumer/python python3 -B -S -m unittest test_meter.TerminalChecks.test_cancelling_the_exchange_after_commit_drops_the_reply test_meter.TerminalChecks.test_observed_worker_exit_after_commit_retires_the_pending_reply
sh scripts/check.sh javascript
sh scripts/check.sh node-consumer
sh scripts/check.sh dotnet-consumer
sh scripts/check.sh scalar-consumers
sh scripts/check.sh registered-gui
```

## 2026-12-07 — Host SDK boundaries

On macOS arm64, the Rust, Node, C#, Python, C and C++ Consumers checked the
same two-Effect program. The result was `9007199254740993` with 9,994
Fuel remaining. The missing write grant produced zero writes. A wrong
result type after the write preserved one increment and stopped before the
read. The tests compare application observations with the
[success fixture](../../fixtures/application-operations/two-effects.json) and
[failure vectors](../../fixtures/application-operations/failure-vectors.json).

* The Python test first failed to import `leselang_operations` in a
  separate application directory. With the SDK available, a palette
  application supplied two new operation names and round-tripped all six
  scalar types through the real worker. An offline wheel built with
  Python 3.9.6 and installed for Python 3.14.3 ran the same probe.
  A controlled clock also caught an incorrect `ok` after a synchronous
  handler outlived its budget. The corrected reply was `uncertain` and
  the application still contained exactly one write.
  [Python application](../../consumer/python/sdk_probe.py) ·
  [Deadline and grant checks](../../consumer/python/test_meter.py)
* The C11 and C++17 probes linked the same C object with cJSON 1.7.18 in
  a separate build directory. The initial compile failed at the missing
  public header. Both compilers then built and ran the same caller, including
  bounded byte slices, duplicate field rejection and the maximum unsigned
  64-bit value. Both application peers also passed the five real-worker
  meter cases. [Public header test](../../consumer/native/sdk_wire_test.c)
* The C# Consumer initially compiled the framing code a second time. The
  assembly identity check failed and then passed with the public
  `WorkerWire` supplied by the SDK. A separate .NET 10 project restored
  the local NuGet package into an empty cache. The installed DLL matched
  the package contents and ran the scalar, interruption and 15 registered
  GUI cases. [Assembly and frame checks](../../consumer/dotnet/ProtocolChecks.cs)
* Rust's dependency test initially accepted a core Cargo target pointed at
  an existing host source file. The same test now rejects it. The original
  embedding entry and the packed Node SDK passed their independent
  Consumers. [Cargo target check](../../consumer/tests/repository_boundary.rs) ·
  [Installed Node application](../../consumer/javascript/tests/package.test.mjs)

Run the affected suites from the repository root.

```sh
sh scripts/check.sh consumer
sh scripts/check.sh node-consumer
sh scripts/check.sh dotnet-consumer
sh scripts/check.sh scalar-consumers
```

## 2026-12-03 — Offline discovery of scalar worker capabilities

Suzaku reported that its adapter had begun supplying named strings to worker
v4 at LeseLang revision `1122a926b1aa80973dc526dc17180d39ff1fa577`. Its
isolated and native targets each declare 21 operations, drawn from different
subsets. The upstream check on macOS arm64 used an independent Node Consumer
and a locally rebuilt Rust worker.

The CLI fixture and Consumer test first failed because the old worker exited
with a usage error for `--describe-operations`. Both passed after adding the
offline query. The Consumer used the advertised limit to declare 32 operations
and called the last one. One Effect returned its Unicode input, including
spaces and an equals sign. Omitting the profile selected `javascript.operations`.
With 33 declarations, or an extra `entry` field on the v4 start frame, the
worker emitted an error before any host request. The offline CLI test also
checked the separate registered-object catalog.
[Discovery fixture](../../fixtures/application-operations/worker-capabilities-v1.json) ·
[Consumer test](../../consumer/javascript/tests/worker-capabilities.test.mjs)

Run the two focused checks from the repository root. The Cargo test also
builds the worker used by the Node probe.

```sh
cargo test --locked --offline --profile lean --target-dir target --manifest-path hosts/registered/Cargo.toml --test worker_capabilities
node --test consumer/javascript/tests/worker-capabilities.test.mjs
```

## Independent Catalog Agent

Source guide: [agent-workflow.md](../agent-workflow.md).

On 2026-11-13, the complete agent command was exercised against the real AppKit
host on a logged-in macOS desktop:

| Task input | Observed outcome |
| --- | --- |
| `保存 ✓` | The program returned `true` after nine Effects, with 433 Fuel remaining. Native input and Save values matched the input, Save's callback count became one, and `other` retained its public scalar state. |
| Text containing quotes, a backslash and a newline | The program returned `true` after nine Effects, with 417 Fuel remaining. The same native postconditions passed. Its generated source was byte-for-byte identical to the first run's source. |
| 128 ASCII `x` characters | The host trace showed text replacement and the Save click pumped and accepted before the final `gui.observe` failed for insufficient Fuel. The agent exited with code 1 and recorded `status: "failed"` and `possible_partial_effects: true`. It produced no success report and did not retry. |

The first generated task also ran through the host's default text-output mode:
both that mode and JSON reporting returned `true` after nine Effects with the
same 433 Fuel remaining. The native AppKit conformance checks also passed.

The third run demonstrates a real partially completed task: accepted input can
fit the text-size bound while exhausting the original Fuel after native work.
The failure outcome retains that distinction instead of inferring that no
action occurred from the missing final result. These are macOS runtime results;
Linux coverage for this workflow remains configured CI checks, not a claim of
a local Linux or GUI run.

## Same Agent Across Tauri And Calculator

Source guide: [agent-workflow.md](../agent-workflow.md).

On 2026-11-13, the same built `target/lean/examples/catalog_agent` executable
completed these three invocations on the macOS desktop, using each host's
actual offline catalog and newly generated source:

| Application and initial state | Observed outcome |
| --- | --- |
| Tauri form, text `统一 Lese ✓` | `true`, nine Effects, 9,421 Fuel remaining. Input and saved value matched, Save ran exactly once, and `other` was unchanged. |
| Calculator displaying `8 + 7 = 15` | `initial display mismatch`, two read Effects, 1,940 Fuel remaining, no presses. Both native snapshots remained `15` / `8 + 7`; the host and agent exited with code 1. |
| Calculator after an explicitly authorized clear to `0` | `"3"`, ten Effects, 1,646 Fuel remaining. Both the native report and independent desktop inspection showed display `3` with last expression `1 + 2`. |

The operator restored Calculator's original `8 + 7 = 15` display from its
history and closed the sidebar after verification. The test's new `1 + 2`
history entry remains; the agent itself performs neither reset nor restoration.
The failed initial-state run records `possible_partial_effects: true` because
the generic subprocess boundary conservatively marks any failed execution;
its report and trace establish that this particular program made no presses.

Local evidence is retained under the ignored build directory in
`target/cross-gui-tauri-20261113`,
`target/cross-gui-calculator-initial-20261113` and
`target/cross-gui-calculator-20261113`. Each includes the actual catalog,
generated source, plan, execution report, trace and independent verification.
These runs demonstrate one discovery/execution/verification pipeline with two
different GUI adapters and known task semantics; they do not establish
automatic understanding of arbitrary applications.

## Catalog-Declared Tasks

Source guide: [agent-workflow.md](../agent-workflow.md).

On 2026-11-13, the generic semantic planner was exercised against the real
AppKit and Tauri hosts. Both plans recorded
`planning_contract: "catalog_semantics_v1"`; their generated LeseLang source
was byte-for-byte identical. The application-specific report kind, input
convention, Fuel ceiling and predicates came from each actual catalog.

| Desktop run | Outcome |
| --- | --- |
| AppKit, text `语义 ✓` | Nine Effects, 448 of the original 1,000 Fuel remaining, and all 36 declared report predicates passed. |
| Tauri, the same text | Nine Effects, 9,456 of the original 10,000 Fuel remaining, and all 36 declared report predicates passed. |
| AppKit, 128 ASCII `x` characters | The trace showed text replacement and Save submitted, pumped and accepted before the final observation exhausted Fuel. The agent exited 1, retained `possible_partial_effects: true` and did not retry. |

Evidence is retained locally in `target/semantic-appkit-20261113`,
`target/semantic-tauri-20261113` and `target/semantic-appkit-fuel-20261113`.
Calculator was closed during this acceptance run and was not reopened. Its
new semantic source ran through the actual VM and Calculator driver with a
fake backend: ten Effects and four presses on success, two read Effects and
zero presses for a nonzero initial state, plus wrong-expression, revocation
and uncertain-action failures that preserve already completed presses.

Portable tests also change the profile, task, operation names, control names
and input name to a synthetic notes application and drive the same subprocess
pipeline without a planner branch. A separate unfamiliar scalar host executes
a generated two-Effect task through the real VM and returns `42`. These tests
establish declaration-driven integration; the synthetic app fixtures are not
additional live GUI applications.

## Application Conversation Entry

Source guide: [agent-entry.md](../agent-entry.md).

See the two conversation-entry records below.

## Generic Task Entry

Source guide: [agent-entry.md](../agent-entry.md).

On 2026-11-13 the rebuilt macOS WebView displayed all four declarations from
the new task catalog. The same conversation entry then generated, executed and
verified these workflows in sequence:

| Submission | Observed outcome |
| --- | --- |
| `task inspect_controls` | Verified `integer: 3`; no Save or Other action |
| `task save_message:命名参数 "message" \\ 路径` plus a newline and `通用返回值 ✓` | Verified `string: "saved"`; literal input and saved content matched; Save count became one |
| `task check_controls` | Verified `none`; saved content and all counts stayed unchanged |
| `保存：兼容入口 ✓` | Verified `boolean: true`; Save count became two |
| `task inspect_controls:不应接受参数` | Rejected before execution: the task takes no input |
| `task save_message` | Rejected before execution: the required input was missing |

The final input and saved value were `兼容入口 ✓`, Save count was two and
Other remained zero. The Accessibility tree showed all four verified typed
results and both admission failures; the page was also inspected visually.
The worker trace recorded 24 VM Effects across the four executed tasks
(3 + 9 + 3 + 9). The two rejected submissions added no Effects. Each workflow
used the same shared provider and an independently described host contract.

The automated Rust tests additionally execute all six scalar result types,
including exact `u64::MAX`, through the real VM; test signature admission before
any transport request; and compare legacy/new Fuel and Effect counts for the
same program. Cancellation, late replies and partial mutations are covered by
the transport and frontend suites, not by manually timed desktop cancellation.

## Original Semantic Provider Entry

Source guide: [agent-entry.md](../agent-entry.md).

On 2026-11-13 the rebuilt macOS `--agent` WebView was exercised through its
conversation UI with the shared semantic provider:

1. The available task list displayed `fill_and_save` and its actual
   host-declared summary before a workflow was submitted.
2. `task fill_and_save:目录驱动的工作流 ✓` produced a verified result and one Save.
3. `保存：第二轮 "引号" \\ 路径` followed by a newline and `语义目录 ✓` produced
   another verified result through the application alias. The input and saved
   content matched exactly, the accumulated Save count became two, and Other
   remained at zero.
4. `task missing_task:不应执行` was rejected because the host had not declared
   that task. The conversation stated that application operations had not
   started; the saved value and counts remained unchanged.

These results were observed in the native Accessibility tree of
`tauri://localhost/agent.html`; the loaded page was also inspected visually.
Cancellation and late-completion coverage comes from SDK, frontend connection
and Rust registry tests. This desktop record does not claim a manually timed
cancellation or a connection to a live model service.

The same public provider also passed the independent Node Consumer's
`publish_article` workflow against the real Rust VM and five application-owned
objects. Its tests include a mutation followed by failure, and a successful VM
report rejected by a stronger declared application postcondition. This is
separate-process application evidence, not another desktop GUI acceptance.

## Model Protocol Transport

Source guide: [model-provider.md](../model-provider.md).

On 2026-11-13, the single-task version of the bundled Tauri agent page was driven
through the first six fixture submissions above, using
`protocol-fixture-not-a-model`. The native HTTP transport contacted the loopback service once
per submission. Save returned verified `string: "saved"`; inspection returned
verified `integer: 3`. Refusal, undeclared selection, cancellation during planning
and HTTP 429 all reported that application operations had not started. The
cancelled request's connection closed before its delayed response completed.

After those requests, an explicit switch to offline mode ran
`task check_controls` and returned verified `none`. The application retained
`模型接入回归 ✓` in both input and saved output, one Save, and zero Other-control
clicks. Native tracing contained exactly 15 authorized/accepted Effects: nine
for Save, three for model-selected inspection and three for the offline check.
There were six model HTTP requests, with no retry after rate limiting and no
model request for the offline command. This records real WebView/VM execution
against predetermined model-protocol replies, not live model inference.

## Sequential Workflows

Source guide: [agent-workflows.md](../agent-workflows.md).

On 2026-11-20, the actual bundled agent WebView used the explicitly labelled
workflow protocol fixture. One HTTP planning request produced the three-step
inspection/save/check sequence. The conversation showed three verified results
in order: `integer: 3`, `string: "saved"`, and `none`. Both the input and saved
value contained `多步骤工作流 ✓`, with one Save and zero Other-control clicks.

The invalid-second-step fixture was rejected before execution, retaining that
same application state. A delayed planning request was cancelled; the fixture
observed its connection close without completing the response. A subsequent
model-selected inspection succeeded, followed by an explicit switch to offline
mode and a successful `task check_controls` command.

The service recorded four model requests in total. Native tracing recorded
exactly 21 authorized and accepted Effects: 15 for the initial three steps,
three for the subsequent inspection, and three for the offline check. Invalid
planning and cancellation added no application Effects, and offline execution
made no model request. Mid-execution failure and cancellation between completed
steps are covered separately by SDK and application-host integration tests;
the recorded desktop run did not inject those faults. This is real GUI/VM
acceptance with predetermined planning replies, not a live-model inference test.

## Verified Result Bindings

Source guide: [agent-workflows.md](../agent-workflows.md).

On 2026-11-20, a fresh actual macOS agent WebView submitted
`先检查控件数量，把这个数量保存为文本，再核对控件。` to the explicitly
labelled workflow protocol fixture. The first step verified an `integer: 3`
result. The second step resolved that accepted result to the string argument
`"3"` and saved it; the third step verified the controls. The conversation
showed all three steps as verified and marked the save as using the first
step's verified result. Both the input and saved value were `3`, with one Save
and zero Other-control clicks.

The integer-to-string format mismatch and forward-reference submissions were
then both rejected before application execution. The saved value and counters
remained unchanged. After explicitly switching to offline mode,
`task check_controls` also verified successfully without another model request.

The fixture recorded exactly three HTTP planning requests: the successful
binding plan and the two rejected plans. Native tracing recorded exactly 18
authorized and accepted Effects: 15 for the successful three-step workflow and
three for the offline check. The rejected plans added no Effects. Automated
application-host integration separately asserts the concrete `message: "3"`
input passed to execution, while the aggregate plan retains its empty template
argument and explicit result binding.

This check exercised the actual GUI, native transport and Rust VM with
predetermined planning replies. It made no paid or external model call and does
not establish live-model interpretation quality. Lossless full-range integer
conversion, cancellation during source verification, failure with earlier
effects, and malformed binding graphs are covered by the SDK tests.

## Dynamic Observation Results

Source guide: [agent-workflows.md](../agent-workflows.md).

On 2026-11-20, a fresh actual macOS agent WebView explicitly selected the v2
catalog and the labelled loopback workflow protocol fixture. The same request,
`读取当前输入框的文本，原样保存，再核对控件。`, ran twice. Only the application
input was changed between submissions:

1. The first input contained `现场读取甲`, quotes, a check mark, a backslash and
   two lines. `read_message` returned that actual text, the result binding passed
   it to `save_message`, and `check_controls` verified the final state. All three
   steps verified; the saved text retained those characters and the line break.
2. The second input was `现场读取乙：{"fromStep":7,"format":"string"}`. The same
   three-step selection read and saved this new text verbatim. The JSON-looking
   content remained data and did not become a workflow reference.

The conversation displayed each actual read result and the save's reference to
that verified result. The final state contained the second text, two Saves and
zero Other-control clicks. The two runs used the same catalog and canonical
programs; matching SDK and host-integration tests also assert this invariant
and inspect the actual resolved `message` input.

`测试动态观察结果类型错误` was then rejected before execution, with no change
to the saved content or counters. After an explicit switch to offline mode,
`task read_message` independently verified the second text without saving again
or making a model request.

The service recorded three planning requests. Native tracing recorded exactly
30 authorized and accepted Effects: 14 for each read/save/check sequence and
two for the final offline read. The rejected plan added no Effects. The local
fixture was stopped after verification, with the application left in offline
mode. These are real WebView, transport and VM checks using predetermined
planning replies; no paid or external model inference was used. Forged or
ambiguous observation evidence, current-state mismatch and cancelled late reads
are covered separately by automated tests.

## Reorganized Module Smoke Check

On 2026-11-20, after the SDK and Tauri frontend modules were moved into their
responsibility-based directories and the generated assets were rebuilt from
clean output directories, a fresh actual macOS agent WebView loaded the five
declared tasks in explicit offline mode. No model service was configured.

With `结构整理回归 ✓` entered into the application, `task read_message` verified
that exact current text. A separate `task save_message:结构整理回归 ✓` submission
then verified `string: "saved"`. The visible saved value matched the input,
Save count was one, and Other-control clicks remained zero. Native tracing
recorded 11 authorized and accepted Effects: two for reading and nine for saving.
This checks the rebuilt conversation page's module loading, adapter connection,
observation, mutation and verification after the structural move. It does not
add a new language behavior or establish online model inference.

## Verified Result Requirements

Source guide: [sequential workflows](../agent-workflows.md#require-a-verified-result-before-continuing).

On 2026-11-20, a rebuilt actual macOS agent WebView used the explicitly named
`protocol-workflow-fixture-not-a-model` loopback service to select one three-step
workflow: `read_message`, `save_message` bound to the read result and requiring
that result to equal `条件执行回归 ✓`, then `check_controls`. The same instruction
and selected plan were exercised twice with different current application text:

| Current input / request | Observed outcome |
| --- | --- |
| `条件执行回归 ✓` | All three steps verified. The condition displayed the matching expected and actual text, Save ran once, saved text matched, and Other remained untouched. Native tracing recorded 14 dispatched and accepted Effects. |
| `当前文本不满足条件 ✓`, same request | The read verified with that actual text. The condition displayed a mismatch and the target Save was not dispatched; the final check remained unstarted. Saved text stayed `条件执行回归 ✓`, Save count stayed one and Other count stayed zero. Only the two read Effects were dispatched and accepted. |
| `测试条件结果类型错误` | A requirement with an incompatible declared result format rejected the complete plan before execution and added no Effects. |

The operator then explicitly selected offline mode and submitted
`task read_message`. It verified `当前文本不满足条件 ✓` without saving or making a
planning request. Across these checks, tracing recorded 18 authorized and
accepted Effects and exactly one `gui.click`; the local service recorded three
planning requests. The fixture was stopped, leaving the application in offline
mode with Save count one and Other count zero.

The failed workflow conservatively retains `possiblePartialEffects` after the
earlier read entered execution; its detailed trace establishes that no mutation
was dispatched in that submission. The comparison is against an earlier
verified observation, not an atomic read-and-write or a lock on current state.
These are real WebView, transport and VM checks using predetermined planning
replies, not evidence of external or paid model inference. Local logs are under
`target/verification/requirements/`; v1 compatibility, exact integers, forged
evidence, cancellation, late replies and catalog changes are covered by the
automated regression suite.

## Second TypeScript Application: Task Board

Source guide: [task board host](../taskboard-host.md).

On 2026-11-20, two rebuilt macOS Tauri applications used the same conversation
entry, agent providers, semantic source generation, VM execution and result
verification. The original form retained its five tasks and `tauri.typescript`
profile. The second application loaded five task-board declarations under
`tauri.taskboard`, with two actual DOM buttons backed by an independent
TypeScript model. Both demonstration tasks initially had status `pending`,
completion count zero and an enabled button.

The task board used the explicitly labelled loopback service
`protocol-workflow-fixture-not-a-model` for these checks:

| Submission | Actual result | Accepted VM Effects |
| --- | --- | --- |
| `读取报告任务状态，只有它还是 pending 才完成它，再读取状态并核对任务板。` | All four steps verified: read `pending`, conditionally complete review, read `done`, check the board. Review count became one and its button disabled; archive stayed pending with count zero. | 9 |
| Identical request again | Read `done` verified; the `pending` requirement stopped the completion and both following steps. Neither task changed. | 2 |
| `测试任务板引用表单任务` | The complete plan was rejected because its later `save_message` task was undeclared. Its earlier archive completion did not start. | 0 |
| `测试取消任务板规划`, then Cancel during planning | Cancellation completed before application execution. The fixture recorded the delayed connection closing without a completed reply; archive remained pending. | 0 |

After explicitly selecting offline mode, the same window exercised:

| Submission | Actual result | Accepted VM Effects |
| --- | --- | --- |
| `task read_archive_status` | Verified `string: "pending"`; neither task changed. | 2 |
| `task complete_archive` | Verified `string: "done"`; archive count became one and its button disabled, while review stayed done with count one. | 4 |
| `task complete_review` | The generated program's precondition guard returned its failure result before another click. Report verification failed, preserving both tasks. | 2 |
| `task check_board` | Verified `none`; both tasks remained done with count one and disabled buttons. | 1 |

Native tracing recorded exactly 20 authorized and accepted Effects, including
two `gui.click` operations. The service recorded four planning requests; offline
commands made none. Successful completion across each Promise retained the
control's own committed disabled state. The repeated direct completion was
rejected even without a workflow requirement. No retry or rollback occurred.

A fresh original form window, with no model endpoint configured, then ran
`task read_message` and verified the empty current input. Its separate
`task save_message:共用对话回归 ✓` submission verified `string: "saved"` and
displayed that exact saved text, Save count one and Other-control count zero.
The form trace recorded 11 authorized and accepted Effects, including one
`gui.click`. Both windows were left in offline mode and the local fixture was
stopped after verification.

All five relevant check groups passed: JavaScript SDK 139 and frontend 60 tests;
portable Tauri 36; desktop Tauri 68; independent Rust Consumer and catalog agent
837; independent Node Consumer 8 plus six Rust carrier checks. Required format
and strict Clippy checks passed. Fourteen existing catalog/source fixtures
retained their SHA-256 hashes; six new board fixtures cover its catalog and all
five generated programs. Automated tests additionally exercise authority
revocation, cancellation, deadlines, late completion, DOM replacement, stale
state and failures after a committed side effect. Local evidence is under
`target/verification/taskboard/`.

This establishes a second real WebView application using the common agent
contract. Planning replies were predetermined protocol fixtures, not external
model inference. The board changes in-memory demonstration status; it does not
perform the real-world work named by its labels or persist a task database.

## Public Registered Application Host

Source guide: [registered application host](../registered-agent-host.md).

On 2026-11-20, the common application admission, Bridge lifetime and independent
observation verifier moved from the Tauri example into the public
`createRegisteredAgentHost` SDK API. Both reference applications used that public
entry through a thin Tauri transport adapter. The original `AgentHost`, `Bridge`,
catalogs, compiler and explicit VM driver remained available.

The packed-package test installed the actual tarball into a separate temporary
Consumer, imported only `@leselang/bridge`, checked its TypeScript declarations
and drove two application-owned Promise actions. Its endpoint, profile, report
kind and `objects_before` / `objects_after` fields were independently configured.
Both actions disabled their own buttons and verified once with independent
before/current observations. This was a scripted in-memory transport using the
real Bridge; it did not run a language VM or use Tauri. The existing Node
Consumer retained its separate real VM carrier and passed its regression suite.

Fresh actual macOS WebViews then exercised the rebuilt assets and Rust VM:

| Application / submission | Actual result | Accepted VM Effects |
| --- | --- | --- |
| Task board: `读取报告任务状态，只有它还是 pending 才完成它，再读取状态并核对任务板。` | Four steps verified: read pending, complete review, read done, check board. Review count became one and its button disabled. Archive remained pending with count zero. | 9 |
| Task board: identical request again | Read done verified; the pending requirement stopped all remaining steps without a second click. | 2 |
| Task board: `测试取消任务板规划`, then Cancel during planning | Cancellation completed before execution. The delayed fixture connection closed without a completed reply; neither task changed. | 0 |
| Task board: explicit offline `task check_board` | Verified none and preserved review done/one and archive pending/zero. | 1 |
| Original form: offline `task read_message` | Verified the actual empty input. | 2 |
| Original form: offline `task save_message:公共宿主接口回归 ✓` | Verified saved, displayed the exact text, Save count one and Other count zero. | 9 |

Tracing recorded 12 authorized and accepted Effects for the board and 11 for
the form, with one `gui.click` in each application. The local service recorded
three planning requests, including the cancelled connection. Both windows were
left in offline mode and the fixture was stopped. Predetermined planning replies
establish transport integration here, not external model inference or
natural-language interpretation quality.

The complete checks passed: SDK 156 tests, frontend 60, portable Tauri 36,
desktop Tauri 68, independent Rust Consumer/catalog agent 837, independent Node
Consumer 8 and Rust carrier 6, plus required format and strict Clippy checks.
The 17 new public-host tests cover configuration admission, application callback
reentry, partial attachment, cancellation while transport remains unsettled,
late reply isolation, cleanup failures, exact report ownership and single-use
evidence. All 20 existing semantic catalog/source fixtures retained their
SHA-256 hashes.

Local evidence is under `target/verification/registered-host/`. The initial
direct `node --test` invocation reached the packed Consumer's TypeScript check
without npm's compiler PATH and failed to launch `tsc`; its log is retained.
The prescribed `javascript` check group supplied that environment and passed
the full suite. No new Rust carrier, background scheduler, retry or rollback
was introduced by this SDK extraction.

## Node-Owned Agent With Real VM Workers

Source guide: [Node-owned agent](../node-agent-host.md).

On 2026-11-20, an independent Node application used the public
`createRegisteredAgentHost` with a real Rust `agent_worker` child for every task.
JavaScript retained its five-object application model across workers; each child
used the original compiler, registered-object gateway, explicit VM driver and
10,000-Fuel budget. This acceptance was headless on macOS, with no Tauri runtime,
GUI interaction, external publication service or model inference.

The application's catalog was composed from the actual worker's offline base
description. Its four declared tasks were admitted through the public SDK and
compiled by the real worker: `read_draft`, `publish_article`, `read_publication`
and `check_publication`. The Node carrier preserved raw typed reports with fixed
`javascript.registered` / `javascript_task_run` identity and only returned them
after complete framing and successful child closure.

| Actual CLI run | Observed result |
| --- | --- |
| `npm run agent-demo --prefix consumer/javascript -- --text 'Node 独立宿主验收 ✓'` | Exit zero; all four steps verified. The actual read result satisfied the requirement and supplied the publication argument. Results were string, Boolean, string and none, with 2 / 9 / 2 / 1 Effects. Published text matched, publication count was one, Reset and Unrelated counts stayed zero. |
| Same entry with `--text '保留已发生的发布 ✓' --fault-after-commit` | Exit one; the read verified, publication failed after its actual commit, and subsequent steps did not start. The output retained the exact published text and count one with `possiblePartialEffects: true`. No retry or rollback occurred. |

Native tracing recorded 14 dispatched and accepted Effects with one click for
the successful run. The failure run dispatched ten Effects and accepted nine;
its one click reached the application mutation but could not produce an accepted
successful reply. The final application snapshot independently established that
publication survived the failure.

The real-worker integration suite also exercised a later publication and read
in the same Node model, observing the publication count increase from one to two
across fresh workers. A mismatched observed-result requirement stopped before
publication with only the two read Effects. Cancelling during a delayed
publication retained the earlier draft write, prevented the late publish commit
and allowed a separately requested read after worker settlement. A successful
VM report was refused when the independent current observation differed.
The actual worker refused invalid source and arguments before application
requests, preserved the exact `18446744073709551615` result bytes, and terminated
both missing-start and missing-reply cases within its own five-second deadlines.

Separate synthetic-worker fixtures checked strict JSON/UTF-8, duplicate keys,
oversized and truncated records, non-string challenges, foreign scope/serial,
reports followed by nonzero exit or extra output, terminal reports followed by
a hang, cancellation of a SIGTERM-resistant process and late old-scope delivery.
These fixture checks do not substitute for the real VM integration above.

The complete Node group passed 31 JavaScript tests: ten new real-worker
integration tests, thirteen process fixtures and eight retained original
Consumer tests. Its Rust checks passed five new worker tests and all six old
carrier tests. The other checks passed SDK 156, frontend 60, portable Tauri 36,
desktop Tauri 68 and independent Rust Consumer/catalog agent 837, including
required formatting and strict Clippy. A Rust compatibility assertion compared
the new registered task report with the old form report after changing only
identity and observation-field names; result, Effect and Fuel content matched.
All 20 existing semantic catalog/source fixtures retained their hashes.

Local evidence is under `target/verification/node-agent/`. The first integration
run exposed a test expectation that omitted the workflow's recorded target
refusal; the assertion was corrected to require an unexecuted target with no
report or partial effects, preserving the existing workflow contract. That log
and the later passing runs are retained. The publication example remains an
in-memory application, and the new process carrier remains a repository
reference, without restart recovery or a remote/durable protocol claim.

## Public Node Transport And Installed Consumer

Source guide: [Node-owned agent](../node-agent-host.md#compose-an-application-entry).

On 2026-11-20, the Node carrier moved from the reference application into the
optional public `@leselang/bridge/node` entry, with TypeScript declarations for
`createNodeAgentTransport` and `NodeAgentTransportOptions`. The reference
application now imports that entry. The root browser entry retained its existing
exports and has no transitive Node runtime or declaration imports. Tauri's
generated WebView assets contain the unchanged browser SDK module tree and
exclude the Node subtree.

An external Consumer packed the SDK, installed its tarball offline into a fresh
temporary directory with an empty npm cache, and copied only application-owned
model, semantic catalog and composition files. It selected the real Rust worker
by an explicit absolute path. Neither source imports, a linked SDK installation
nor a copied carrier supplied execution. The installed package had no runtime
npm dependencies; strict NodeNext TypeScript compilation succeeded without
installed Node typings.

That installed Consumer completed the four-step workflow through real Rust VMs:
read, conditional publication with a verified-result binding, read publication,
then check the inventory. The steps used 2 / 9 / 2 / 1 Effects, with 14 native
dispatches and accepts, one publication, preserved unrelated state and the
expected string / Boolean / string / none results. It separately exercised a
post-commit failure that retained one publication without retry, then verified
a fresh read. Cancellation during a delayed publication retained the earlier
draft write, refused the late publication commit and allowed a later verified
read after settlement. All runs were headless on macOS with Node 24.6.0; no GUI
or online model inference was performed for this packaging milestone.

The public carrier's 15 fixture tests retain malformed-frame, terminal/exit,
deadline, cancellation, old-scope and exact-integer coverage. Added configuration
checks reject invalid executable paths and arguments before spawn, and prove
that later mutation of a caller's argument array cannot change the captured
launch configuration. Full results passed SDK 172, Tauri frontend 61, Node
Consumer 19, both Rust carriers 11, and independent Rust Consumer/catalog agent
837, including the Consumer's formatting and strict Clippy checks. The Node
group also generated its offline Tauri plan successfully. All 20 existing
semantic catalog/source fixture hashes remained unchanged.

Local evidence is under `target/verification/node-sdk/`. This extraction adds no
scheduler, automatic retry, rollback or changed Fuel policy. The npm package is
still private, and the portable Rust worker remains an explicitly built and
configured reference executable rather than a binary distributed by the SDK.

## Standalone Registered Host And Installed Worker

Source guides: [registered-object core](../../hosts/registered/README.md) and
[Node worker build/install](../node-agent-host.md#build-and-run).

On 2026-11-20, `hosts/registered` became an independent Cargo workspace containing
the `leselang-registered-host` library and `leselang-agent-worker` binary. The
shared catalog, Gateway, Host, task admission and VM driver moved out of Tauri.
The new workspace's full `--all-features` resolved dependency graph and lockfile
contain no Tauri or WebView framework. Tauri depends on this core, re-exports
the same Rust types and retains its application identities, semantics and report
wrappers. The historical `agent_worker` example delegates to the same worker.

The new binary built independently and installed successfully with `cargo install
--path hosts/registered --bin leselang-agent-worker --locked --offline --profile
lean` into a dedicated local prefix. The Node application then selected that
installed executable by absolute path and ran the complete offline publication
workflow. A report and trace captured from the original worker before the
extraction were compared with the installed standalone worker afterwards:

| Step | VM Effects | Remaining Fuel, before and after |
| --- | --- | --- |
| Read draft | 2 | 9928 |
| Conditional publication from the verified read | 9 | 9208 |
| Read published value | 2 | 9926 |
| Check complete inventory | 1 | 9959 |

All four full reports, native traces and final application snapshots matched.
The literal text was `Standalone worker extraction ✓`; publication count was
one, and reset/unrelated counts were zero. The packed external JS Consumer also
ran through the new standalone binary, retaining its real-VM success,
post-commit failure, cancellation and late-commit checks. New and compatibility
executables emitted byte-identical base catalog descriptions.

A separate Rust Consumer workspace imported only the new library's public APIs
and executed two `gui.list` Effects with 9995 Fuel remaining. It distinguished
the initial inventory request from the two VM Effects and refused further
requests after transport authority closed. Compatibility tests passed prepared
tasks, scopes and transport implementations across old and new Rust paths and
required identical execution reports.

The shared checks passed seven standalone library/worker tests plus that
independent Rust program, SDK 172, frontend 61, Node Consumer 20, retained
Rust-launched carrier six, portable Tauri 36, desktop Tauri 68 and complete
independent Rust Consumer/catalog agent 837. Required formatting and strict
Clippy checks passed. All 20 existing semantic catalog/source fixtures retained
their hashes. Desktop tests exercised the existing local transport/model
fixtures without launching a GUI.

Local evidence is under `target/verification/standalone-worker/`, including the
before/after report and trace pairs and local installation log. These were
headless macOS runs with Node 24.6.0 and the pinned Rust 1.98.0 toolchain. No
desktop workflow or online model inference was performed. The worker remains a
locally built/installed binary; this milestone does not publish a crate or npm
package, bundle prebuilt runtimes or introduce automatic downloads.

## Typed Semantic Authoring And Exact Catalog Composition

Source guide: [JavaScript/TypeScript semantic authoring](../semantic-authoring.md).

On 2026-11-20, `@leselang/bridge` added `defineSemanticCatalog` and readonly
declaration types for the existing semantic v1/v2 vocabulary. The helper owns
the native base and application declaration, refuses replacement of an existing
semantic catalog, validates their complete relationship, then returns bounded
exact JSON. The ordinary catalog/report object readers retain their prior
contract; only authored declarations additionally accept exact unsigned bigint.

The Node reference now shares a typed publication declaration between its legacy
v1 entry and its directly declared four-task v2 catalog. Both complete raw
catalogs, all five generated programs, inputs, predicate lists and expected
Effect counts matched captures taken before the migration byte for byte.
The reference author modules passed strict TypeScript checkJs using public
types, including from the external installed SDK tarball without Node typings.

The installed Consumer completed the real-worker four-step, 14-Effect workflow
and retained the existing post-commit failure, cancellation, late-commit refusal
and fresh-read acceptance. A separate authored task used the bigint literal
`18446744073709551615`, generated a LeseLang program, executed one actual
`gui.list` Effect in the standalone Rust VM and verified the original exact u64
result bytes. Changing the reported integer by one failed verification.

The guide's complete TypeScript example was extracted, type-checked and executed
against the real worker. It read `Guide authoring ✓` with two Effects, verified
the independent observed result and preserved the complete application state.
Neither this guide run nor the Consumer used an online model or opened a GUI.

All checks passed: SDK 185 (including 13 authoring boundary tests), frontend 61,
Node Consumer 21, retained native carrier six, and complete independent Rust
Consumer/catalog agent 837. The Node group also generated the offline Tauri
plan. Authoring tests cover invalid references/types/versions, duplicate keys,
nonexecuted accessors/toJSON, owned data, exact integers and combined byte/node
bounds. Packed TypeScript checks refuse observed results in v1 and mutation of
readonly declarations. All 20 existing semantic catalog/source fixture hashes
remained unchanged; no protocol version, scheduler or execution policy changed.

Local evidence is under `target/verification/semantic-authoring/`. The first
capture comparison mixed live null-prototype argument records with plain
JSON-loaded records and reported prototype differences. Comparing both captures
in the same serialized form established exact parity; the initial explanation
and both captures are retained.

## Public Registered Application Connections

Source guide: [registered application host](../registered-agent-host.md).

On 2026-11-20, `@leselang/bridge` added `createRegisteredApplication` and public
control, action-context and observation types. A fixed declaration map now
supplies exclusive attachment, cleanup and fresh application observations.
The Node publication application and both Tauri form/task-board views use this
same helper. Models, real DOM handlers, instance/readback checks and explicit
mutation commits remain application-owned. The lower-level Bridge and custom
connection interfaces remain available.

Dependency notifications from agent handlers run inside the captured action's
synchronous commit. Manual application events notify the currently attached
connection separately. A cancelled or detached action cannot notify a replacement
session. Tests cover declaration/data ownership, partial attachment, reader
reentry, invisible dependency changes and ABA, self-disabling actions, revoked
authority, late commits, asynchronous/reentrant commit refusal and retained
partial effects without retries or rollback.

Review also reproduced and fixed Bridge callback-boundary defects: a reader
could revoke authority before a mutation without a second check, a reentrant
replacement could overwrite an inner replacement using its generation, and an
observation could return the obsolete instance after its reader replaced or
unregistered it. Authority and object identity are now checked after application
readers return. Regression cases require zero mutation after pre-commit
revocation and reject obsolete targets/snapshots. Form saves additionally
recheck the input and both buttons after their asynchronous preparation.

The real Rust-worker four-task workflow still completed 14 Effects with Fuel
remaining `[9927, 9203, 9925, 9959]` for `Registered application parity ✓`.
Its complete CLI result, including final model and per-task results, was byte
identical before and after the migration. Installed-package Consumers exercised
the helper through public exports, including real worker success, partial
failure, cancellation and subsequent fresh reads. The application adapter now
also passes strict TypeScript `checkJs` locally and from the installed tarball.

Checks passed SDK 209 (including 24 new boundary tests), frontend 68, Node
Consumer 21, retained native carrier six and the complete independent Rust
Consumer/catalog agent 837 with formatting and strict Clippy. The Tauri desktop
build, its 68 native tests and strict Clippy also passed with the updated frontend
assets. All 20 existing
semantic catalog/source fixture hashes remained unchanged. The guide's two
complete TypeScript blocks compiled; its control example ran through the real
Bridge, disabled its completed button and verified a manual reset. These were
offline, headless checks; no GUI was launched and no model service was called.

Local evidence is under `target/verification/registered-application/`. The first
frontend run exposed a variable-shadowing error in a newly added test fixture;
after correction all 68 frontend tests passed in `frontend.log`. The initial
combined log is retained alongside the final results and parity captures.

## Registered GUI Task Construction

Source guide: [registered GUI tasks](../registered-tasks.md).

On 2026-11-20, the public SDK added `defineRegisteredTask` and readonly definition
and step types. `read_control`, `set_control_text` and `click_control` expand to
ordinary find/observe/action calls and guards. Tasks can mix these steps with
existing raw calls and guards. The application explicitly supplies the result,
guard failure value and independent verification predicates; the constructor
does not infer business success from an acknowledgement or button title.

Owned declarations are deeply frozen. Internal bindings avoid all supplied
names and references, including undeclared and forward references, so expansion
cannot accidentally make an invalid reference valid. Expanded tasks retain the
21-step and 16-call bounds and must pass `defineSemanticCatalog` against the
actual host description. No semantic, transport or VM version changed. Actions
still use the observed revision, and a successful action may disable its button
or make its text field read-only.

The independent Node application's four v2 tasks now use the constructor while
its original v1 publication declaration remains unchanged. The real worker
completed the same read/publish/read/check workflow with Effects `[2, 9, 2, 1]`
and identical business results and final application state. For input
`Registered task construction ✓`, Fuel remaining changed from
`[9928, 9208, 9926, 9959]` to `[9928, 9198, 9926, 9959]`: the expanded publication
program retains a separate editable-draft guard and consumes ten more Fuel.
The existing 10,000 Fuel budget was not raised. Existing cancellation, late
commit refusal and post-commit failure tests passed after migration, including
from an offline-installed external SDK tarball.

A different review/note application model used the same public constructor,
provider and real Rust worker. Its read/complete/read workflow performed eight
Effects, completed once, disabled the button and preserved the note. Missing,
wrong-role, disabled and stale controls caused zero application writes. Wrong
business values or counts failed independent verification after one mutation,
without retry or rollback. A false acknowledgement was rejected by the actual
Rust gateway; its already-completed action remained visible. A text task also
verified successfully after making its field read-only and disabled.

All checks passed: SDK 223, frontend 68, Node Consumer 31, retained native carrier
six, and complete independent Rust Consumer/catalog agent 838 with formatting
and strict Clippy. The 13 new constructor tests cover expansion, mixed steps,
data ownership, malicious data shapes, variable capture, bounds, exact u64 and
actual-catalog incompatibility. The new publication catalog and four source
fixtures match both Rust and JavaScript planners; Rust independently type-checks
all four generated programs. All 20 pre-existing fixture hashes are unchanged.

The guide's complete TypeScript example compiled and ran through the actual
worker with eight Effects and independently verified pending/done/done results.
The package Consumer also constructed tasks through installed public exports.
Local evidence is under `target/verification/registered-tasks/`. All these runs
were offline and headless; no new native GUI session or model-service call was
used to establish this acceptance.

## Named String Tasks And Versioned Execution

Source guide: [named task inputs](../named-task-inputs.md).

On 2026-11-20, explicit semantic v3 declarations added up to eight named string
inputs. Every value remains data bound to its declared entry parameter, with
4096-byte per-value and 16 KiB aggregate limits. V1/v2 declarations, the original
Rust execution-style enum, `prepare_task`, the original Tauri task command and
worker protocol v1 retain their zero-or-one-input contracts. All 25 earlier
catalog/source fixture hashes remained unchanged.

The SDK exposes readonly v3 types and `defineRegisteredTaskV3`; offline and model
providers select exactly the declared input names. All v3 plans carry an explicit
`inputMode`, including zero-input tasks. The registered host rebuilds the declared
plan before attaching the application. Node pins worker protocol v2 for the
complete marked execution; Tauri routes to `agent_start_named_task`. Inner Bridge
and execution-report schemas stay at version 1. Unknown, downgraded or mixed
versions cannot fall back into a different execution convention.

A separate article application model receives title and content, then publishes
both. The actual Rust worker completed twelve Effects and independently checked
each input, each saved field, the publication count and the unrelated control.
A four-task workflow read both current fields, bound the two verified results
into publication and checked the complete inventory. It performed Effects
`[2, 2, 12, 1]`, with Fuel remaining `[9927, 9909, 9109, 9968]` for the recorded
Unicode/quote/newline inputs. The trace contains seventeen explicit dispatches
and seventeen accepts. The original 10,000 Fuel budget was not raised.

The independent Rust catalog agent also invoked the declared-task Node CLI
directly, without a shell. Discovery, Rust source generation, separate repeated
`--arg` values, real VM execution and independent Rust report verification all
passed. Publication used twelve Effects and 9175 remaining Fuel for its distinct
recorded inputs. Zero-input `read_title` and `check_article` passed through the
same CLI with two and one Effects, respectively, without an entry/input override.
Rust and JavaScript generated identical publication source.

End-to-end failure tests reject invalid input maps before application attachment,
keep the first edit when the second field fails, retain both edits while fencing
a late publication after cancellation or revocation, and retain a completed
publication when its handler subsequently fails. No path retries or rolls back.
The installed SDK tarball Consumer ran the same two-result binding workflow
through public exports and the real worker. Local model-provider fixtures select
two values without supplying source or making a model-service request.

Real execution exposed a source-generation limit that isolated declaration tests
did not catch: fixed nine-step chunks introduced enough helper parameter wrappers
to exceed the host's sixteen bindings. V3 now deterministically minimizes helper
captures within the existing chunk/function limits; the article source needs
fifteen bindings. A real registered-host compilation regression locks this in.
V1/v2 source partitioning and all parser, VM and host bounds remain unchanged.

Checks passed: language workspace 2408, complete independent Rust Consumer/catalog
agent 847, SDK 242, frontend 71, Node Consumer 42, standalone registered host 12,
retained native Node carrier six and portable Tauri 36. The Tauri desktop build,
69 native tests and strict Clippy also passed, including the named-task entry.
Formatting and strict Clippy checks passed for these Rust workspaces. Local evidence is under
`target/verification/named-inputs/`, including final logs, raw reports, generated
source and the unchanged-fixture hash check. Earlier failed logs are retained;
the final Consumer example and Clippy logs cover the iterator-only lint cleanup
after its complete 847-test run.

These checks use application models, actual Rust VMs and local transports. The
existing form and taskboard GUI catalogs remain v2; this milestone does not claim
a new multi-input native GUI session or live-model inference.

## Real Multi-Input Article GUI

Source guide: [article application](../article-host.md).

On 2026-11-20, the macOS Tauri article application ran its native v3 catalog
through the same conversation, semantic/model providers, workflow session,
registered-object bridge and Rust VM used by the form and task board. Native
startup pins `agent-article.html` and `tauri.article`. Its four declarations are
`read_title`, `read_content`, `publish_article(title, content)` and `check_article`.
Publication is local in-memory preview state; no article is sent to a website.

The native integration review found that `agent_start_named_task` had been added
to the invoke handler but omitted from the Tauri build manifest and page
capability. These declarations and the generated permission are now complete,
with a regression checking command/handler/permission agreement. The Article app
also rejects the legacy task route before compilation and session admission,
including zero-input requests. Existing form and board routes remain supported.

A dedicated `LeseLang Article.app` window discovered the native catalog and
displayed generated named-argument commands. Through its actual conversation UI,
the offline planner read the initial title, published distinct title/content
values supplied in reversed JSON key order, read the content again and checked
the inventory. These tasks performed `[2, 12, 2, 1]` Effects. The title was
`Native Article 标题 ✓`; the content contained a newline and `"quote"`. The
displayed publication report used twelve Effects and 9207 remaining Fuel, while
the real fields and preview matched both values. Publication count was one and
the unrelated control remained zero.

Missing content, an extra argument, numeric content and a duplicate title key
were then submitted through that same UI. All four were rejected before
application execution. The VM trace remained at seventeen dispatches and
seventeen accepts, and the displayed publication state was preserved.

The window then selected the explicitly named
`protocol-workflow-fixture-not-a-model` loopback provider. One request read both
live fields, separately bound the two verified results into publication and
checked the inventory. The UI showed all four steps verified and both source
references on the publication step. Its `[2, 2, 12, 1]` Effects advanced the
publication count to two without changing the values or unrelated control.
A second request supplied distinct literal values, `文章协议回归 ✓` and
`两个独立输入分别传入。`, then read both fields and checked the inventory. All four
steps passed with `[12, 2, 2, 1]` Effects. The publication report showed 9108
remaining Fuel; the final visible fields and preview matched those inputs,
publication count was three and the unrelated count remained zero.

The combined native trace contains exactly 51 dispatches and 51 accepts:
six text edits, three publication clicks, fifteen finds, twenty-four observations
and three inventory reads. The loopback log records two completed requests.
Actual UI/Accessibility observations and a final screenshot verified the visible
results; source display showed separate `content` and `title` entry parameters.
The UI tool truncates long report text, so the retained observation record
contains observed report snippets and state, rather than claiming full raw-report
exports. Fixed provider replies test protocol/execution behavior, not model
inference; no external model service or credits were used.

Checks passed: complete independent Rust Consumer/catalog agent 848, frontend
and provider-protocol tests 98, portable Tauri 41 and desktop Tauri 76, with
formatting, desktop build and strict Clippy. Rust and JavaScript compare all
four generated article programs; the actual registered host compiles them with
the unchanged sixteen-binding limit. Application tests cover both draft revisions
and ABA, real DOM identity/readback, cancellation, revocation, detached sessions,
late commits, invalid later fields and retained post-commit failures. All 27
pre-existing catalog/source fixture hashes stayed unchanged.

Local evidence is under `target/verification/article-gui.8WVHUp/`: native traces,
provider log, test logs, catalog, UI observations, hash check and summary. The
dedicated test window/process and temporary loopback service were closed. Its
retained local application bundle now launches in ordinary offline mode. The
existing form and task-board windows were not used for this acceptance.

## Structured Verification Diagnostics

Source guide: [verification diagnostics](../verification-diagnostics.md).

On 2026-11-20, the JavaScript semantic verifier, registered host, single-task
session and sequential workflow gained additive structured verification failures.
`PreparedSemanticTask.verifyDetailed` uses the same decision engine as Boolean
`verify`. An optional detailed host hook supplies bounded, frozen diagnostics;
Boolean-only hosts retain their existing outcomes and error strings. Failed
steps and workflows expose `verificationFailure` without upgrading a returned
value to success or enabling retries.

The independent Node Consumer exercised a real Rust worker with a host-declared
`requires_review` predicate. Publication completed twelve Effects, returned true
and retained one publication, but the predicate rejected its report. The failed
step and workflow named that condition, preserved the report and partial effects,
and never started the subsequent read. A later explicit read succeeded without
repeating publication. The installed npm tarball Consumer exercised the same
failure through public exports in a fresh external directory.

Two additional real-worker cases changed application state before execution or
after the worker report. Their semantic reports remained valid, while the
registered host distinguished `before_observation_mismatch` from
`after_observation_mismatch` using its independent snapshots. A post-commit
execution fault retained publication without inventing a verification diagnostic.

Regression coverage includes ordered semantic failures, malformed and duplicate
JSON, exact u64 evidence, missing/ambiguous predicate evidence, immutable owned
results, mismatched plans/reports, single-use completion evidence, callback
reentry, cancellation and late results. Review found that directly awaiting a
synchronous malformed thenable could run its getter before admission. The
detailed path now admits synchronous records first and accepts asynchronous
settlement only from a current-realm Promise. Both session and workflow tests
confirm rejected thenables cannot invoke that getter or grant success.

Tauri presentation maps the seventeen codes to specific Chinese explanations,
including the declared predicate ID when applicable. It preserves raw report
sections and stopped-step/partial-effect information; malformed diagnostics never
grant success, and successful or cancelled outcomes ignore stray failure detail.

Checks passed: SDK 262, frontend/provider 104, independent Node Consumer 46,
retained native Node carrier six, complete independent Rust Consumer/catalog
agent 848, portable Tauri 41 and desktop Tauri 76. Desktop build, Rust formatting
and strict Clippy passed. All 32 pre-existing catalog/source fixture hashes were
unchanged. Local logs and the final summary are under
`target/verification/diagnostics.xAA6Wl/`.

This milestone validates real VM execution, installed-package behavior and GUI
presentation tests. It does not claim a new native GUI interaction session or a
live model-service call. Language/transport versions, generated programs and the
explicit poll → authorize → dispatch → accept protocol remain unchanged.

## Shared DOM Control Bindings

Source guide: [application DOM controls](../dom-controls.md).

On 2026-11-20, the optional `@leselang/bridge/dom` entry added
`createDomTextControl` and `createDomButtonControl`. The form, task board and
article views now use these helpers for their shared manual/agent handlers.
Application readers, semantic catalogs and domain checks remain application
declarations. The helpers replace repeated event-context, Promise and error
slots with exact event identity and per-invocation completion. Text assignment
and input handling share one synchronous commit; asynchronous button work still
reenters an explicit commit gate. Views dispose their bindings on page exit.

Eighteen focused SDK tests cover duplicate bindings, synchronous nested and
cross-control events, callbacks after completion/disposal, manual interaction
during an agent await, earlier-listener cancellation, reader replacement,
validation-hook reentry and asynchronous misuse, missing handlers, ABA and
retained partial effects. Import/packed-declaration checks confirm that DOM
support remains an optional public entry without Node or third-party runtime
dependencies; importing it without browser globals is supported.

An independent Node Consumer uses an explicitly labelled EventTarget fixture
with the public helpers and a real Rust worker. It reads both fields, binds their
verified results into publication and checks the inventory in seventeen Effects.
It also covers cancellation, revocation, late callbacks, post-commit exceptions
and replacement of the pending button. The same application module runs from an
installed npm tarball in a fresh external directory. These fixture tests establish
event routing and VM behavior, without claiming to emulate browser rendering.

A dedicated native `LeseLang Article.app` then exercised the rebuilt WebView.
Manual title and multiline content input followed by a manual publication
produced one publication. Through the actual conversation UI, four separate
offline commands then read the title, published distinct named inputs, read the
new content and checked the inventory. All four commands verified successfully,
with `[2, 12, 2, 1]` Effects. The publication report showed 9016 remaining Fuel.
The final title was `Agent DOM 标题 ✓`; the content was `Agent 正文` followed by
a newline and `通过通用 DOM 绑定发布。`. Both draft controls and the published
preview matched, publication count was two and the unrelated count remained zero.

Pasting 1366 copies of `文` into the real content control tested a manual input
that fits the HTML character limit but exceeds the application's 4096-byte bound.
The application rejected it, restored the previous draft and retained the
published content/count. A subsequent agent inventory check still verified.
The native trace contains exactly seventeen dispatches and seventeen accepts:
five finds, eight observations, two text updates, one publication click and one
inventory read. Manual actions are not counted as VM Effects.

Checks passed: SDK 280, frontend/provider 104, independent Node Consumer 51,
retained native Node carrier six, complete independent Rust Consumer/catalog
agent 848, portable Tauri 41 and desktop Tauri 76. Desktop build, Rust formatting
and strict Clippy passed. The first desktop run exposed a race in the existing
local HTTP test server: a request read could return `WouldBlock`. Accepted test
connections now explicitly use blocking reads with their existing deadline;
the final desktop run passed. Production model transport was unchanged.

All 32 pre-existing catalog/source fixtures are byte-for-byte unchanged. Local
evidence is under `target/verification/dom-adapter.xwvemq/`, including both the
initial failed and final passing desktop logs, native trace, bundle hash,
UI observation summary, fixture comparison and final summary. Accessibility
truncates long report text, so UI evidence records observed snippets rather than
claiming full raw-report exports. A final screenshot also showed matching draft
and published values. The dedicated app was quit and its process was confirmed
absent; no model service or credits were used. Existing user windows were not
used for these interactions.

## Dynamic Registered Controls And Remounted Article Editor

Source guide: [dynamic application controls](../dynamic-controls.md).

On 2026-11-20, `createDynamicRegisteredApplication` added fixed logical control
slots with explicit `mount`, `replace`, `unmount` and `bindingRevision`. Empty
slots are absent from discovery and observation; successful structural changes
advance a local application revision, including same-value replacement and ABA.
The static factory retains its original four-method object shape. Both factories
share one lifecycle engine and the existing Bridge registration/generation path.

The registered host optionally captures that identity before execution and
checks it at request/reply boundaries and around independent verification.
Same-value replacement after a complete report now yields
`application_bindings_changed` verification detail, retaining the original report
and already committed effects while stopping subsequent workflow steps. Changes
detected during execution stop that attempt without inventing a report. These
boundary checks do not atomically retract an already dispatched Effect; partial
effects remain possible and no retry or scheduler was added.

Fifteen SDK lifecycle tests cover fixed slots and capacity, same-value replacement,
empty-slot dependencies, stale contexts, reader reentry, failure retirement and
fresh attachment. Host tests exercise invalid revisions, preflight and request
changes, teardown and verification-reader changes, precise report/plan correlation,
cancellation priority and old-scope isolation. Five Article view tests cover
remount, old targets, manual and agent continuations, failed binding creation
recovery and disposal while in preview.

Six independent real-worker Consumer cases exercise the dynamic DOM EventTarget
fixture, including the seventeen-Effect bound workflow, unchanged canonical
programs, same-value and ABA changes after a valid report, mid-handler replacement,
and a change before the first request. One case starts a fresh worker task while
the old handler remains suspended, then releases that old handler: it cannot
publish or invalidate the new task, which subsequently publishes exactly once.
The installed npm tarball Consumer independently verifies dynamic success,
same-value replacement during verification and a subsequent read. The fixture
does not claim browser rendering; native GUI acceptance is separate below.

The rebuilt dedicated native `LeseLang Article.app` added “预览草稿 / 继续编辑”.
Manual input set title `重挂载草稿 ✓` and multiline content. Preview removed all
four editor controls from the accessibility tree while displaying the preserved
draft. An offline `task read_title` while absent failed with the original report
error `unknown registered object`, made no publication and stopped. Its current
generic failure report omits normal budget fields, so the existing detailed
verifier displayed `report_budget_mismatch`; this is a known diagnostic-precision
limit, not successful lookup or a new missing-control diagnostic.

Returning to editing created fresh controls with the original draft. Through the
same conversation entry, four successful offline submissions read the title,
published new named inputs, read the content and checked the inventory. Between
publication and the final two tasks, preview/continue recreated the editor again
and retained the published values and count. The publication report visibly
contained twelve Effects and 9070 remaining Fuel. The final draft and published
title were `动态控件发布 ✓`, with content `新实例上的正文` followed by a newline
and `保持统一 Lese 流程。`; publication count was one and unrelated count zero.
A screenshot showed matching values and the final verified status.

One accidentally concatenated command during UI input was refused by the offline
planner before application execution; after clearing the field, the valid command
above succeeded. This refusal is retained in the observation summary. Across the
session the native trace records eighteen dispatches and seventeen accepts: the
absent-control lookup was dispatched but not accepted, and the four successful
tasks account for `[2, 12, 2, 1]` accepted Effects. There were three explicit action
pumps (two text writes and one publication); preview navigation used manual
application handlers.

Checks passed: SDK 302, frontend/provider 110, independent Node Consumer 57,
retained native Node carrier six, complete independent Rust Consumer/catalog
agent 848, portable Tauri 41 and desktop Tauri 76. Rust formatting, strict Clippy
and the native build passed. All 32 pre-existing catalog/source fixtures are
byte-for-byte unchanged. Logs, bundle hash, trace counts, UI observations and
summary are under `target/verification/dynamic-controls.MSRpcR/`.
Long AX report text was truncated, so the GUI evidence contains observed report
snippets and state summaries, not full raw-report exports. The dedicated app was
quit and its process confirmed absent. No model service or credits were used.

## Explicit Execution Failure Reports

Source guide: [execution failure reports](../execution-reports.md).

On 2026-11-20, the registered Rust host added an optional detailed task entry
that retains `ExecutionFailure` before errors become strings. The existing
string-error API delegates to the same driver, keeps its original text and
produces identical successful reports and Fuel. The public `Error` enum remains
unchanged. Tests distinguish a native missing-object error from a transport
message containing the exact same text; only the former gets the native category.
An independent Cargo Consumer exercises the new public entry and continues to
exhaustively match the old enum. Node worker error frames were not extended.

The JS SDK added the explicit `executionReports: "v1"` configuration on semantic
report preparation and registered hosts. Workflow sessions capture this trusted
host choice for their own referenced-source checks. Without it, existing generic
reports retain their own `status` business-field meaning. With it, a bounded
failed/cancelled report is refused after identity checks and before successful
budget/result checks, even if all successful fields are present. Six fixed codes
cover general failure, unavailable objects, identified host Fuel errors,
execution deadline, closed scope and remote cancellation. Raw error text does
not select a category or become display instructions. A remote cancelled report
does not replace the local cancellation signal.

Tauri explicitly enables this contract and emits `execution_failure: {code}`
from typed native errors and existing lifecycle flags. Empty error text receives
a fixed explanation; overlong text is truncated on a UTF-8 boundary with an
explicit suffix, keeping the report field within 4096 bytes. This report bound
does not change the legacy Rust error string. Native tests cover error bounds,
exact failure identity, cancellation/deadline/retirement priority and subsequent
session admission.

Thirteen new SDK tests and frontend integration/display tests cover strict
configuration, all semantic versions, malformed and unknown markers, contradictory
cancellation, complete-success-field disguise, correlation and structural identity,
old generic reports, and failed sources used by both bindings and requirements.
Installed npm tarball acceptance uses the public option and refuses a terminal
failure before propagating a source value. Independent JS tests explicitly
decorate real worker reports with injected failure markers to verify admission
and retained publications; these are not claimed as native cause-classification
tests. A separate uninjected real-worker test removes the publication slot,
retains two earlier text edits, fails lookup through the unchanged Node error
channel, then succeeds once after an explicit remount and new submission.

The dedicated native Article app reproduced the previous milestone's missing
control case. Manual draft title was `失败诊断回归 ✓`, with multiline content.
After preview removed the editor controls, `task read_title` failed and the UI
displayed “目标控件当前不存在或尚未挂载”. The complete short failure report was
visible in AX, including `execution_failure.code: execution_object_unavailable`;
the separate verification diagnostic carried the same code. The old budget
mismatch explanation no longer appeared. Publication and unrelated counts
remained zero.

After returning to edit, four explicit offline submissions read the preserved
title, published new title/content, read the resulting content and checked the
inventory. All four verified. The final draft and published title were
`失败后新任务 ✓`; content was `原因已明确` followed by a newline and
`本次只发布一次。`. Publication count was one and unrelated count zero. The
publication report showed twelve Effects and 9094 remaining Fuel. The native
trace recorded eighteen dispatches and seventeen accepts: one failed lookup
followed by `[2, 12, 2, 1]` successful Effects. No action was retried automatically.

Checks passed: SDK 315, frontend/provider 115, independent Node Consumer 60,
retained native Node carrier six, complete independent Rust Consumer/catalog
agent 848, registered host 16 plus its external Cargo Consumer, portable Tauri 42
and desktop Tauri 79. Format checks, strict Clippy and desktop build passed;
all 32 existing catalog/source fixtures remained byte-for-byte unchanged.
The initial full Consumer run encountered an existing process-capture deadline
test failure: its expected stdout prefix was empty. That unchanged test passed
in isolation, and the complete Consumer group subsequently passed. Both logs
are retained rather than treating the first run as successful.

Evidence is under `target/verification/execution-failures.h4llr1az/`, including
test logs, native trace, observed failure JSON, UI observations, bundle hash and
final summary. The short failed report was fully visible; long successful reports
remain AX snippets rather than full raw exports. Screenshots showed the precise
failure and final matching draft/publication. The dedicated app was quit and its
process confirmed absent. No model service or credits were used.

## Node Execution Failure Reports

Source guides: [Node embedding](../node-agent-host.md) and
[execution failure reports](../execution-reports.md).

On 2026-11-20, the optional Node transport added `executionReports: "v1"`.
Together with the same explicit registered-host setting, it carries typed
execution failures from the standalone Rust worker into the shared agent
verification path. Worker protocol v3 requires a separate `input_mode` field;
single-string and named-string plans retain their respective input bounds.
Default protocol v1/v2 frames, argument rules and exception behavior remain
unchanged. The option is captured once and no downgrade or retry is attempted.

Only an admitted execution with a live stdio connection can produce a failed
report. Startup rejection, broken outer framing or correlation, deadlines and
process failure retain their exception paths. A correlated reply with invalid
inner application data may instead yield a generic execution failure. Successful
reports stay unchanged, and failed reports do not invent a result, Effect count,
Fuel balance or final observation. The carrier requires clean child closure
before delivering either kind of report; report/plan correlation, one-use
completion and host verification remain required.

Real-worker tests remove an Article publication control before execution. The
first read verifies; the publication task commits both draft edits, fails lookup
with `execution_object_unavailable`, and prevents the final read from starting.
The original failed report is retained. After an explicit remount and separate
submission, publication verifies once with twelve Effects. A separate test
commits publication before the callback fails: the publication remains, the
workflow stops, and a new read observes it without publishing again.

Misleading valid Bridge error codes and malformed error prose both remain
`execution_failed`; neither can impersonate the typed missing-object cause.
Further real-worker checks cover raw-report correlation, one-use verification,
single/no-input composition, cancellation, revocation, late commits and admission
failure followed by a fresh process. The installed npm tarball Consumer exercises
the same missing-control fault through both default and opted-in transports,
preserving the old exception and checking the new report respectively.

The offline reference CLI now opts in explicitly and records each raw report
and diagnostic. Its successful four-step workflow completed `[2, 9, 2, 1]`
Effects and published once. With `--fault-after-commit`, its first read verified,
publication failed with `execution_failed`, the committed publication remained
at one, and the two later steps did not run. The command exited with status one,
while the worker had cleanly delivered its failed execution report.

Checks passed: SDK 320, frontend/provider 115, independent Node Consumer 68,
retained native Node carrier six, complete independent Rust Consumer/catalog
agent 848, registered host 22 plus its external Cargo Consumer, and portable
Tauri 42. Formatting, strict Clippy and worker/portable builds passed. Worker
tests compare an identical two-Effect successful report and Fuel across all
three protocol versions. All 32 existing catalog/source fixtures are unchanged.

The first Node check exposed an incorrect expectation in a new test: prose
containing spaces was already rejected by the existing inner error-code grammar,
so its report correctly said `invalid wire outcome`. The test was corrected to
cover both valid misleading codes and invalid prose separately; no production
validation was weakened. The complete Node group then passed.

Evidence is under `target/verification/node-execution-reports.khkl9s8x/`, including
initial and final check logs, original CLI JSON reports, CLI trace and summary,
fixture hashes and a final check summary. This acceptance used real worker
processes and independent JavaScript applications; its DOM fixture is an
EventTarget test fixture, not a native GUI run. All planning and execution were
offline, without a model service or credits.

## 2026-11-27 — application-declared JS/TS operations

On macOS arm64 with Node 24.6.0, the independent
[stock Consumer](../../consumer/javascript/agent/operations.mjs) submitted
`stock.reserve |> stock.remaining` with the item `Spare parts`. Its offline
provider read both named signatures from the application catalog and generated
a Lese `bind`. The first handler committed one reservation and returned ticket
`9007199254740993`. The second accepted that exact ticket and returned
`9007199254740998` remaining. The real v4 worker reported two Effects and 9,988
Fuel remaining. The application's count, balance and item checks passed.

The same provider ran a translation lookup followed by an archive write.
Its optional-string result carried both a translated word and a missing entry
through the VM. When a faulty archive silently deduplicated a repeated request,
both VM reports were identical, but only the first run increased the record
count and passed verification. Other real-worker tests denied a required grant
before any callback, revoked authority or cancelled while a handler was waiting,
and retained the committed archive entry after the handler returned a value of
the wrong type. Subsequent explicitly submitted tasks ran in fresh workers.

The SDK tests passed (333), along with the Tauri frontend (115), independent
Node Consumer (76), independent Rust Consumer and catalog agent (848), and
registered Rust host and worker (27 plus its external Rust Consumer). The Node
group installed the packed SDK into a temporary project, type-checked the new
public entries and ran the stock example there. Portable and macOS desktop
Tauri check groups passed. The desktop group's existing model transport tests
used a local loopback fixture. This run exercised deterministic planning and
application-owned state in Node.

## 2026-11-27 — Rust, Node and .NET operation conformance

On macOS arm64 with .NET SDK 10.0.201, the independent C# application read
its operation catalog, generated the shared meter program and executed it in
the Rust worker. Its balance increased from `9007199254740992` to
`9007199254740993`. The application observed one add and one read. The
in-process Rust Consumer and the Node Consumer matched the same fixture,
including the exact final integer, two Effects and 9,994 Fuel remaining.
Node and C# used the explicit `lese.operations` profile. Existing Node
applications continued to use `javascript.operations` by default.

The C# suite exercised all six scalar types, including `ulong.MaxValue`, an
absent optional string and a list containing Unicode text. Missing grants
prevented both handlers. Cancellation and revocation while a handler was
awaiting work prevented its commit. A handler returning an invalid result
after a write left the balance incremented once and prevented the read. An
old context remained fenced when another submission ran. Two deliberately
misbehaving worker processes exercised output arriving before a reply and
nonzero exit after a valid report. Neither delivered success evidence.
The .NET build completed with zero warnings and errors. See the
[C# Consumer and reproducible check](../dotnet-host.md).

## 2026-11-27 — native Windows worker and C# Consumer

The Windows Server 2022 Datacenter x64 job built the Rust 1.98.0 MSVC worker
and ran the independent C# Consumer on .NET 10.0.15 (OS build 20348). All
19 selected worker tests passed, including generation of fresh 64-character
hexadecimal challenges and rejection of mismatched replies. The .NET build
reported zero warnings and zero errors.
[Windows job and log](https://github.com/Team-silvortex/leselang/actions/runs/45986249213/job/140462507890)
· [Tested source](https://github.com/Team-silvortex/leselang/commit/34502cb3a9b621f55f760426b28af1673487f9e4)

The native executables ran the shared meter program in two Effects. The C#
application observed one increment, one read, the exact balance
`9007199254740993`, and 9,994 Fuel remaining. The same job confirmed the
following application and transport outcomes.

- Missing authority reached zero callbacks. A write followed by an invalid
  result committed exactly once and prevented the subsequent read.
- Revocation and cancellation while awaiting a write fenced the pending
  mutation and its saved context. A fresh submission could still complete.
  Catching a denied commit and restoring the grant kept the old context retired.
- Six scalar types crossed the VM boundary, including an absent optional
  string and the largest unsigned 64-bit integer.
- An out-of-order request produced no second callback or late commit. The same
  well-formed report was accepted after exit code zero and rejected after
  nonzero exit.

The Ubuntu and macOS jobs ran the same Consumer at this revision.
[Ubuntu job](https://github.com/Team-silvortex/leselang/actions/runs/45986249213/job/140462507900)
· [macOS job](https://github.com/Team-silvortex/leselang/actions/runs/45986249213/job/140462508054)

## 2026-11-27 — using a host list to decide whether to write

On macOS arm64, independent Rust, Node and C# Consumers ran the same
[Lese program and five input cases](../../fixtures/application-operations/list-membership.json).
Each application supplied its own `filters.available` and `filters.select`
handlers and checked the returned boolean, number of reads and selected values.
Rust used its embedded VM. Node and C# used the native worker.

| Available options and request | Observable result on each host |
| --- | --- |
| `["草稿", "已发布", "已发布"]`, request `"已发布"` | `true`, one read and one selection of `"已发布"`. |
| `["草稿", "已发布"]`, request `"发布"` | `false`, one read and zero selections. |
| Empty list, request `""` | `false`, one read and zero selections. |
| `["", "草稿"]`, request `""` | `true`, one read and one selection of the empty string. |
| `["é"]`, request `"e\u0301"` | `false`, one read and zero selections. |

The CLI also rejected an invalid operand type in an unchosen branch at
compile time. With insufficient Fuel, a program that tested membership before
calling `std.print` exited with a Fuel error and empty stdout.

## 2026-11-27 — shared operation failure vectors

The Rust, Node and C# Consumers executed the same `main` from the
[failure fixture](../../fixtures/application-operations/failure-vectors.json)
on macOS 27.0.1 arm64. Rust 1.98.0 embedded the VM directly. Node 24.6.0
and .NET 10.0.5 (SDK 10.0.201) used the native v4 `lese.operations` worker.
The fixture SHA-256 was `4c52d3fa08075c329e9466e55f2ff5b928e6d98b5e224f2b97f732f33e7278d4`.

Each case started with a fresh meter at `9007199254740992`. Each application
recorded its outcome, write and read callbacks, committed writes and final
balance. All three observations matched each other and the fixture field for field.

| Case | Outcome | Write callbacks | Read callbacks | Committed writes | Final balance |
| --- | --- | ---: | ---: | ---: | ---: |
| `missing-grant` | Failed | 0 | 0 | 0 | `9007199254740992` |
| `post-write-invalid-result` | Failed | 1 | 0 | 1 | `9007199254740993` |

With only `meter.read` granted, Rust observed a compile-time capability
denial. With both grants, the write handler incremented the meter and returned
a string for its declared integer result. Rust observed a typed receipt
rejection, polled the still-pending session and cancelled it explicitly. Node
returned a failed submission without a report. The C# call raised
`InvalidDataException`. After recording each failure, C# restored full grants
and a valid reply, then verified a fresh two-Effect run on the same host.

The complete `consumer`, `node-consumer` and `dotnet-consumer` check groups
passed. The independent Rust group ran 851 tests, the Node suite ran 81 tests,
and the .NET group passed 19 Rust worker tests and the C# Consumer.

## 2026-11-27 — losing a write request or its successful reply

On macOS 27.0.1 arm64, Rust 1.98.0, Node 24.6.0 and .NET 10.0.5
ran the [same two programs and loss cases](../../fixtures/application-operations/lost-reply.json).
The fixture SHA-256 was `528bb63246c6bd713a02da42ed31bab87319905b0d4950c5e94be7861eb83bf8`.
Each application started a fresh in-memory ledger at `9007199254740992`.
Its write handler recorded the new balance under a caller-supplied operation key.

| Cut | Write callbacks | Committed writes | Tail reads | Receipt under the submitted key | Final balance |
| --- | ---: | ---: | ---: | --- | ---: |
| Request withheld before the handler | 0 | 0 | 0 | `null` | 9007199254740992 |
| Successful reply withheld after commit | 1 | 1 | 0 | `"9007199254740993"` | 9007199254740993 |

Rust dropped the authorization or the typed receipt. Both embedded sessions
remained pending until explicitly cancelled. For Node and C#, a test relay
started the native v4 worker. On the first cut it withheld the worker's write
request. On the second it read the application's successful reply, checked
its scope, serial, challenge and decimal value, then terminated the worker
before forwarding it. Each harness verified an independent cut marker. Node
reported `failed` with `possiblePartialEffects`, and C# observed EOF. Neither
cut produced a run report.

Each Consumer opened fresh sessions with only `ledger.lookup` granted. The
original key produced the receipts above. An unrelated key returned `null`
in both cases. After recording those observations, all three resubmitted the
same write program with the already-committed key as a control. Each recorded
two total writes and a balance of `9007199254740994`.

The application stayed alive throughout, and the interrupted writer had
stopped before each lookup. The experiment covers that ordering. Receipt
durability across application restarts and lookups racing a pending write
need separate evidence. Reproduce with the `consumer`, `node-consumer` and
`dotnet-consumer` groups of `sh scripts/check.sh`.

## 2026-11-27 — same-key retry after an interrupted write

The independent Rust, Node and C# Consumers ran the expanded
[lost-reply fixture](../../fixtures/application-operations/lost-reply.json)
on macOS 27.0.1 arm64 with Rust 1.98.0, Node 24.6.0 and .NET 10.0.5
(SDK 10.0.201). The fixture SHA-256 was
`113349da6422d9937e309db06976a3f37f6bd35ceaf26807a28d7eb9c2ecb2e3`.
Each host implemented `ledger.add_once` with an application-owned receipt
per business key. The program called it, read the balance, then returned
the write receipt.

After each cut a fresh lookup-only session checked the original key, and
another checked an unrelated key. The interrupted program produced no result
or tail read. Once it had stopped, a fresh write-authorized session submitted
the same program and key. Rust drove the embedded VM explicitly. Node and C#
used the native v4 worker with the same two cuts described above.

| Cut | Receipt before retry | Total write callbacks after retry | Total commits | Tail reads | Accepted Effects in retry | Returned receipt |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| Request withheld | `null` | 1 | 1 | 1 | 2 | `9007199254740993` |
| Successful reply withheld | `9007199254740993` | 2 | 1 | 1 | 2 | `9007199254740993` |

In both cases a second key advanced the balance to `9007199254740994`.
Calling the original key again returned `9007199254740993`, with two commits
total across both keys. The ordinary `ledger.add` control committed twice
when resubmitted with one key after reply loss. All three Consumers' retry
and second-key observations matched the fixture field for field.

The application and its receipt store stayed alive between submissions.
These sequential runs exercise a settled first attempt. Reproduce with
`sh scripts/check.sh consumer`, `sh scripts/check.sh node-consumer` and
`sh scripts/check.sh dotnet-consumer`.

## 2026-11-27 — scalar host with an externally supplied evaluator

On macOS 27.0.1 arm64, Node 24.6.0 ran the
[wire probe](../../consumer/javascript/tests/operations-wire.test.mjs) in a
temporary directory containing the probe, a copy of the
[meter fixture](../../fixtures/application-operations/two-effects.json) and
the v4 reference worker renamed to `evaluator`. Node was invoked by absolute
path. The child environment set `PATH` to that directory and supplied the two
file paths. Both checks ran using the Node standard library.

The application observed its meter increment to `9007199254740993` and
accepted the report after two Effects, with 9,994 Fuel remaining and a clean
process exit. With only the read grant, the worker returned an error and
exited unsuccessfully with zero callbacks and the original meter balance.
This run exercises the stdio binding between an independent host and the
reference evaluator. The planned Nuis host has a separate acceptance target.

## 2026-11-27 — registered GUI host and gateway

The [publication tests](../../hosts/registered/tests/registered_gui_workflow.rs)
ran the existing article program against a stateful in-memory application through
the public registered gateway and the VM. Nine Effects found the draft, observed
and edited it, found the publish button, clicked it and observed the result. The
host then read both controls again. The application verified the published text
and counted one edit and one click. An acknowledged edit that left the text
unchanged stopped the program before the click. A concurrent edit after the
program returned true caused the final publication check to fail.

The failure cases checked the last request and the application's actual writes.
A rejected click left the draft edited. A click that committed and then lost
its acknowledgement published exactly once. A write on the last permitted wire
request survived the inability to verify it. The
[local session tests](../../hosts/registered/tests/local_gui_session.rs)
also exercised revocation, object replacement, stale observations, disabled and
read-only controls, cancellation and late replies across dispatch and pump.
Two tests reproduced a defect in explicit replacement. The host now validates
the replacement snapshot against the slot's original identifier and metadata
rules. A failed replacement retires only the affected slot.

The table reports covered production lines divided by instrumented production
lines on macOS arm64 with Rust 1.98. Each column pair uses the same test
selection on both source snapshots. The first pair includes the registered
crate, the independent Rust Consumer, the Node wire probe and the C# Consumer.
The second pair also includes the existing 23 portable Tauri gateway tests.
Counts are deduplicated by source path and line within each snapshot and
exclude test code. Sharing the snapshot check reduced the host denominator by
two lines.

| Production source | Registered before | Registered after | With Tauri before | With Tauri after |
| --- | ---: | ---: | ---: | ---: |
| `host.rs` | 296/685 (43.21%) | 585/683 (85.65%) | 543/685 (79.27%) | 591/683 (86.53%) |
| `gateway.rs` | 163/320 (50.94%) | 291/320 (90.94%) | 304/320 (95.00%) | 307/320 (95.94%) |
| All of `hosts/registered/src` | 1300/1972 (65.92%) | 1724/1970 (87.51%) | 1734/1972 (87.93%) | 1788/1970 (90.76%) |

Run `sh scripts/check.sh registered` for both new suites and the independent
Rust Consumer. The `tauri-portable`, `node-consumer` and `dotnet-consumer`
groups also passed. All checks in this record run without a desktop window.

## 2026-11-27 — registered GUI publication across Rust, Node and C#

On macOS 27.0.1 arm64, the three independent Consumers executed the same
15 cases with Rust 1.98.0, Node 24.6.0 and .NET SDK 10.0.201.
Rust used the embedded registered host. Node and C# each owned an in-memory
article and served GUI requests from a separate v3 worker. For every case
each Consumer ran the publication once and read both controls using two new
read-only Lese sessions. All 45 primary observations and 90 readback sessions
matched the fixture. The three per-language records matched field for field
including the ordered primary request trace.
[Fixture and fault definitions](../../fixtures/registered-gui/README.md)

| Primary run | Result | Program commits (edits, clicks) | Subsequent readback |
| --- | --- | ---: | --- |
| Successful publication | True, verified, 9 Effects | 1, 1 | Draft and publication contain the supplied text |
| Edit acknowledged without changing the value | False, 5 Effects | 0, 0 | Both empty |
| Draft disabled or read-only | False, 3 Effects | 0, 0 | Both empty |
| Wrong publish target, old revision on an edited draft, or click rejected | Execution failed | 1, 0 | Draft contains the supplied text, publication empty |
| Committed click with false acknowledgement, or invalid final observation | Execution failed | 1, 1 | Both contain the supplied text |
| Publication superseded after the program inspected it | True, verification failed, 9 Effects | 1, 1 | Draft contains the supplied text, publication contains the outside edit |
| Cancel before or after committing the edit | Cancelled at the same write request | 0, 0 or 1, 0 | Publication empty in both cases, draft retains only the committed edit |
| Draft replaced or write permission withdrawn at the edit | Execution failed | 0, 0 | Both empty |
| Outside edit during the pending write | Execution failed | 0, 0 | Draft contains the outside edit, publication empty |

All 15 cases matched again with different Unicode input and replacement text.
As a negative control, setting the successful case's expected click count to
two made each Consumer fail that case before emitting its observation record.

Run `sh scripts/check.sh registered-gui` to regenerate the three observation
files. The `registered`, `node-consumer` and `dotnet-consumer` groups also
exercise the fixture through their existing independent entry points.

## 2026-11-27 — scalar hosts in Python, C and C++

On macOS 27.0.1 arm64, `sh scripts/check.sh scalar-consumers` ran three
cases in each of three applications against the reference worker v4.
Python 3.14.3 used its standard library. The C11 and C++17 applications used
Apple Clang 21.0.0, cJSON 1.7.18 and the same native stdio peer. Each
executable linked its own meter handlers and held its own balance. The
runner compared nine observations with the shared fixtures.
[Two Effects](../../fixtures/application-operations/two-effects.json) ·
[Failure vectors](../../fixtures/application-operations/failure-vectors.json)

| Case | Worker outcome | Add / read callbacks | Committed writes | Balance observed by the application |
| --- | --- | ---: | ---: | ---: |
| Two Effects with both grants | Integer `9007199254740993`, 2 Effects, 9994 Fuel remaining | 1 / 1 | 1 | 9007199254740993 |
| Missing write grant | Failed | 0 / 0 | 0 | 9007199254740992 |
| Invalid result after commit | Failed | 1 / 0 | 1 | 9007199254740993 |

All three applications also reached the maximum unsigned 64-bit value
(`18446744073709551615`) with a temporary fixture starting one below it.
Changing the post-write fixture to expect zero commits made each Consumer
fail the case.

The local observations are in `target/verification/scalar-consumers.ia3ukd72/`
as `python.json`, `c.json` and `cpp.json`. A rerun creates a new directory
with the same three files. [Conformance runner](../../scripts/check-scalar-consumers.py)

## 2026-12-03 — Agent-selected continuations on Node and Wasm

On macOS arm64 the independent JavaScript Consumer used one draft catalog,
one external agent and eight shared cases against the native Node worker
and the Rust Wasm module running under Node JSPI. The view comprised
registered in-memory controls. The host independently checked the draft
model and view. The agent received the verified observation and selected
a declared terminal task by index.

With “周报” already saved, the agent selected confirmation. Inspection and
confirmation used two Effects each, with no edits or saves. With a different
title or a pending receipt, inspection used two Effects and the selected save
used ten. Each of those runs made one edit and one save. Given the same
already-saved state, an explicit agent choice to save again was also honored
and verified. The logged step indices corresponded to the executed path.

An explicit refusal, contradictory view and model, a same-value control
replacement, and an external edit while the choice was pending each produced
zero new agent writes. The independent Node and Wasm tests import the same
[fixture and agent](../../consumer/javascript/agent/draft-decision-checks.mjs).

The same agent and declarations ran inside an offline Chrome 158.0.8127.107
page containing the Rust Wasm module. DOM listeners counted one input and
one save click on the first submission. A second submission verified the
saved title without another event. Changing the displayed saved title alone
left the model untouched and stopped the conflicting readback. Replacing the
save button with an identical-looking instance while the agent was deciding
stopped the workflow after the two inspection Effects. DOM listeners saw
zero input events and zero save clicks on that run. The page made zero
network or sibling-file requests. [DOM and model assertions](../../consumer/javascript/browser/draft-decision-acceptance.mjs)

## 2026-12-03 — Worker exit and late completion during a ledger write

The Rust, Node and C# Consumers compared a pending write on both sides of
the application's commit. The initial balance was `9007199254740992`.
Each attempt entered the write handler exactly once. The interrupted program
produced no report and never ran its trailing read. A fresh lookup for an
unrelated key returned no receipt in all four cases.

| Interruption | Outcome | Committed writes | Receipt from a fresh lookup | Application balance |
| --- | --- | ---: | --- | --- |
| Exit before commit | Failed | 0 | null | 9007199254740992 |
| Exit after commit | Failed | 1 | 9007199254740993 | 9007199254740993 |
| Cancel before commit | Cancelled | 0 | null | 9007199254740992 |
| Cancel after commit | Cancelled | 1 | 9007199254740993 | 9007199254740993 |

Node and C# used the real v4 worker. For exit cases a relay waited for the
handler to signal the commit boundary, killed and reaped the worker, and
recorded the cut. Both hosts released the abandoned callback while a new
worker awaited its first lookup and checked the ledger again. Rust
exercised the equivalent lifetime boundary by
dropping or cancelling the embedded session. The live session rejected the old
receipt at the same request number and retained its Fuel. Separate process
tests kept inherited pipes open after worker exit. Node refused a late
scalar write and GUI click. C# detected an abnormal exit before the first
frame or after a successful write reply, and fenced a pending handler even
on a clean exit.
[Shared fixture](../../fixtures/application-operations/lost-reply.json) ·
[Rust Consumer](../../consumer/tests/lost_reply.rs) ·
[Node Consumer](../../consumer/javascript/tests/lost-reply.test.mjs) ·
[C# Consumer](../../consumer/dotnet/InterruptionChecks.cs)

## 2026-12-03 — Windows x64 worker interruption and session logs

On Windows Server 2022 Datacenter x64 (build 20348), the independent C#
Consumer ran the four ledger cuts against the Rust MSVC worker. Every
attempt entered the write handler once, produced no run report and made zero
trailing reads. In a fresh session, an unrelated key returned no receipt.
Releasing the abandoned callback while a new worker awaited its own first
lookup preserved each observed result.

| Interruption | Outcome | Commits | Receipt for the submitted key | Application balance |
| --- | --- | ---: | --- | --- |
| Worker exit before commit | Failed | 0 | null | 9007199254740992 |
| Worker exit after commit | Failed | 1 | 9007199254740993 | 9007199254740993 |
| Caller cancellation before commit | Cancelled | 0 | null | 9007199254740992 |
| Caller cancellation after commit | Cancelled | 1 | 9007199254740993 | 9007199254740993 |

A separate C# process control generated a challenge after its direct child
exited. Its descendant answered through the original stdin and stdout. With
inherited pipes, worker exit and caller cancellation each fenced the pending
callback with zero writes. Exiting after a successful write reply preserved
exactly one commit. The registered GUI Consumer also matched all 15 fixture
rows.

The session log delivered 10 debug, 2 info and 0 error records. A subscriber
threw on its first invocation. The ordinary run and the throwing-subscriber
run both finished with two Effects, one commit, balance `9007199254740993`
and 9,994 Fuel remaining.

The first job installed SDK 10.0.201 and selected the runner's preinstalled
11.0.100 for the build. The net10.0 application ran on .NET 10.0.15.
[Initial Windows job](https://github.com/Team-silvortex/leselang/actions/runs/47115548363/job/144285440890) ·
[Initial tested revision](https://github.com/Team-silvortex/leselang/commit/46e86f978a3f9364d8fd25cc09dcc9a04e284006)

A second job pinned SDK 10.0.201, verified the selection, and built the
same worker and Consumer sources with Rust 1.98.0 MSVC. The application
again ran on .NET 10.0.15. Its four interruption records matched the
shared fixture and the macOS Rust, Node and C# observations field for
field. The worker test selection had 24 passing tests and one ignored
test. The C# build reported zero warnings and errors.
[Pinned-SDK Windows job and binary hashes](https://github.com/Team-silvortex/leselang/actions/runs/47116303974/job/144288123599) ·
[Tested revision](https://github.com/Team-silvortex/leselang/commit/8a70d110c88c0c802affc880caba1f6b5095ecdf)

| Input or binary on the pinned run | SHA-256 |
| --- | --- |
| `lost-reply.json`, Git blob contents | `4449ded3aaed2250907b7036e5d2b9323fa568f1bea200fe33c315b39be2f3dc` |
| `lost-reply.json`, Windows checkout bytes | `8526ba6a14f61768337e4a6f34fa39a85b3089d688e645fedc46a3e4ea8df2e3` |
| `leselang-agent-worker.exe` | `1f48927da2a09b1f6e76a83de0368815a426d1c7f63881a188e425974f4b2e69` |
| `LeseLang.Consumer.dll` | `bfccb63cbfbb06405e9c30d5589907c022f76877158bf0cfb3966baed201f6f2` |

## 2026-12-03 — Interruptions during a host operation

This local run used the working tree based on `c235f943a17c3203ae8cdf46db956ab19d25aacf`
on macOS 27.0.1 arm64, with Rust 1.98.0, Node 24.6.0 and .NET SDK 10.0.201.

| Boundary exercised | Observed result |
| --- | --- |
| Registered Wasm host, real VM in Node JSPI | The title edit committed. Closing the transport before the suspended save handler committed left the old saved title and zero saves. Closing it after commit left the new saved title and one save. Both executions raised `AbortError` and supplied no verification evidence. |
| Node operation host, controlled child process | The child accepted a write reply, closed stdout before its report and stayed alive. The host returned `node_worker_incomplete_result`. A new execution with only the read grant observed the value 1. |
| Independent C# GUI Consumer | A token cancelled before launch produced zero dispatches and zero reports for two programs. Cancelling while a control peer waited for a request completed with the caller's token and zero writes. |
| Native worker framing, deterministic interrupted read | The reader received half a JSON frame, one `ErrorKind::Interrupted`, then the remaining bytes and a second frame. It returned both complete frames in order. |

All 15 shared registered-GUI cases matched across Rust, Node and C#. Chrome
158.0.8127.107 also ran the native and offline Wasm draft cases with identical
Effect counts, Fuel and final state. In the three tab-interruption cases,
each replacement page received zero input events and zero clicks.

## 2026-12-03 — Original execution lifetime during readback

On macOS 27.0.1 arm64, the working tree based on
`c235f943a17c3203ae8cdf46db956ab19d25aacf` exercised the four host
interfaces and the two draft transports below.

| Path | Observed outcome |
| --- | --- |
| Independent Python meter, controlled child | The meter started at 10. When asyncio had observed child exit before dispatching a buffered add, there were zero writes and the balance stayed at 10. After an acknowledged add, a buffered read at exit was skipped and the balance stayed at 11. A complete success report buffered at clean exit was accepted. |
| Public JS host with a real Rust worker | A synchronous source-preview error left the publication count at zero. A later submission published once. Its asynchronous preview failed during the next read-only submission, which still verified the published text and observed one publication. |
| Routed SDK host, separate execution and verification signals | Both verifier variants observed cancellation of the original execution during readback. The router remained busy through verifier cleanup and returned `verification_interrupted`. A subsequent read verified and the write count stayed at one. |
| Page proxy over a real MessageChannel | Cancelling after a completed write and before verification produced `verification_interrupted` with zero verification reads. Cancelling during a read signalled the page. An overlapping call received `page_link_busy` until that read settled. A new execution verified after cancellation of an older, unverified run. |
| Browser relay over loopback HTTP and the offline Wasm transport | Both ran the same draft fixture. Closing before the save committed left the edited title and zero saves. Closing after commit left one save. Both calls raised `AbortError` and exposed no completed report for verification. |

The 15 registered-GUI cases matched across Rust, Node and C#. The five
scalar cases matched across Python, C11 and C++17 with the real Rust worker.
