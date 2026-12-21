# Session logging cost

From the repository root, build the JavaScript SDK and run the benchmark.
The driver builds the Rust benchmark with Cargo's optimized bench profile.

```sh
npm --prefix packages/javascript run build
node benchmarks/session-log.mjs
```

For a quick correctness check, append `--warmup 0 --samples 1 --batch 20`.
The driver writes the run configuration, host and runtime versions, result
distributions and raw batch times under `target/benchmarks/session-log.*`.

## Workloads

* **Rust embedding** compiles once and creates a fresh session for every run.
  It uses the public `poll → authorize → dispatch → accept` loop with two
  calls to an in-memory counter. Every task checks the returned value, actual
  counter total and remaining Fuel against the unobserved task. Each batch
  checks that exactly two host calls occurred per task. Full delivery includes
  eight Effect records and the start and completion records.
* **JavaScript agent** submits one task at a time to the public `AgentSession`.
  A deterministic local provider returns a fixed plan, an in-process host
  returns the integer 3, and the agent verifies that report. The batch checks
  that the host executed once per task. Full delivery includes the five agent
  phases. This workload measures agent orchestration without any VM, worker,
  network or model latency.

Both workloads use the same four subscriber modes.

| Mode | Subscriber | Expected delivery on success |
| --- | --- | --- |
| Off | Default API | 0 |
| Filtered | Minimum `error`, counting sink | 0 |
| On | Minimum `debug`, counting sink | Rust 10, JS 5 |
| JSONL | Minimum `debug`, format each record as a JSON line in memory | Rust 10, JS 5 |

Subscriber configuration and program/provider setup happen before timing.
The timed batch includes per-session subscription attachment, normal execution,
the sink and result checks. Output to disk happens after the timers stop.
Sink delivery counts are checked in every mode, including warm-ups. The
JSONL mode constructs and discards each line. Disk writes, remote storage
latency and long-running retention policies are application costs.

Each process warms up for eight rounds then measures 32 rounds. All four
modes run once per round, in a rotating order. Each mode runs 4,000 tasks per
batch. Elapsed monotonic time divided by the batch size gives the mean ns per
task in that batch. The summary reports the median and nearest-rank p95 of
those batch means, and the median within-round difference and percentage
against off. The percentiles describe the distribution of batch means.

## Paired measurements, 2026-12-02

Two consecutive runs on an Apple M2 used macOS 27.0.1 arm64, Rust 1.98.0 and
Node 24.6.0. Both measured the local logging implementation on top of
`6de947f`. The summaries record the measured artifact hashes. The table uses
the second run. Percent changes use the paired calculation above.

| Workload | Off, µs/task | Filtered, µs/task | Count debug, µs/task | Encode debug as JSONL, µs/task |
| --- | ---: | ---: | ---: | ---: |
| Rust, two Effects | 1.886 | 1.881 (+0.2%) | 1.932 (+2.4%) | 4.342 (+130.8%) |
| JS, five agent phases | 4.312 | 4.429 (+2.6%) | 4.993 (+16.3%) | 6.660 (+54.9%) |

Counting added 44 ns per two-Effect Rust task and 697 ns per JS task in the
paired medians. Encoding added 2.45 µs and 2.36 µs respectively. First-run
counting deltas were +2.6% and +15.9%, and filtered deltas were +1.2%
and +2.9%. The filtered Rust delta was small relative to the run-to-run
variation. The measured tasks contain no process launch or external I/O.
[Second run](baselines/2026-12-02-macos-arm64/session-log/summary.json) ·
[Second-run samples](baselines/2026-12-02-macos-arm64/session-log/samples.ndjson.gz) ·
[First run](baselines/2026-12-02-macos-arm64/session-log/first.summary.json) ·
[First-run samples](baselines/2026-12-02-macos-arm64/session-log/first.samples.ndjson.gz)

## Frozen operation lookup, 2026-12-03

The Rust embedding resolved a compiled call by name during preflight and again
during preparation. It also rebound the argument names during preflight.
The optimized build keeps the operation's index in its originating host.
Preflight still checks the live grants for every branch. Preparation checks the
selected call's evaluated arguments against the registered signature.

On an Apple M2 running macOS 27.0.1 and Rust 1.98.0, the existing Rust
two-Effect workload compared `0269dd8` with the working tree. Each of 32
pairs launched both binaries in alternating before/after order. Each process
warmed up for two rounds, then timed one batch of 4,000 sessions per mode.
The table gives medians of batch means and the median within-pair percentage
change. The host registered a single counter operation. These samples measure
the combined execution-path changes at that catalog size. Compilation,
process startup and external I/O were outside the timer.

| Subscriber | Before (µs/session) | After (µs/session) | Paired change |
| --- | ---: | ---: | ---: |
| Off | 1.874 | 1.510 | −19.6% |
| Filtered | 1.891 | 1.533 | −19.5% |
| Count debug records | 1.942 | 1.589 | −18.3% |
| Encode debug records as JSONL | 4.386 | 3.918 | −10.6% |

Each mode improved in all 32 pairs. The benchmark asserts a final counter
value of three and two handler calls per session. Worker and GUI timings have
their own [end-to-end suite](worker-phases.md).
[Build digests and distributions](baselines/2026-12-03-macos-arm64/embedding/summary.json) ·
[Paired samples](baselines/2026-12-03-macos-arm64/embedding/samples.ndjson.gz)

To repeat the comparison, build the same workload in each checkout using a
target directory local to that checkout. Save the executable path printed by
Cargo. A shared target directory can retain dependency paths to another
source tree and mark an older runtime as fresh.

```sh
cargo bench --locked --offline --target-dir target/benchmark-build -p leselang-vm --bench session-log --no-run
node benchmarks/compare-embedding.mjs BEFORE_BINARY AFTER_BINARY
```

## Named argument validation, 2026-12-07

The runtime checks the declaration for duplicate names. A complete argument
list in declaration order then needs one comparison per submitted name.
Raw callers can supply keys in any order. Source lowering emits supplied
operands in declaration order, so even a fully reversed source call takes
the same execution path after compilation. Omitting a middle optional
parameter exercises the general validator at execution time.

The `effect-arguments` benchmark compiles a program with two calls to the same
host operation before starting the timer. Each session explicitly authorizes,
dispatches and accepts both requests. The host checks every supplied name
and value, then records its mutation. Each session checks the returned value,
the actual host total and the absolute remaining Fuel. Each batch checks that
the callback ran twice per session.

Build and save the benchmark executable from each checkout with the same
workload, then pass both executable paths to the paired driver.

```sh
cargo bench --locked --offline -p leselang-vm --bench effect-arguments --no-run
node benchmarks/compare-effect-arguments.mjs BEFORE_BINARY AFTER_BINARY
```

On an Apple M2 with Rust 1.98.0, each of 32 pairs ran both optimized binaries
in alternating order. Each mode warmed up twice and timed 4,000 fresh sessions
per process. The table shows median batch means and the median within-pair
change. It covers execution starting at session creation. The application did
no external I/O.

| Arguments in source | Before (µs/session) | After (µs/session) | Paired change | Faster pairs |
| --- | ---: | ---: | ---: | ---: |
| None | 0.830 | 0.834 | +0.46% | 10/32 |
| One | 1.277 | 1.241 | −1.72% | 24/32 |
| Eight in declaration order | 3.314 | 3.061 | −7.54% | 32/32 |
| Eight in reverse order | 3.308 | 3.074 | −7.30% | 31/32 |
| Seven of eight, optional `scale` omitted | 2.984 | 2.954 | −0.95% | 24/32 |

Both complete eight-argument programs returned 74, left 74 in the host and
used 19 Fuel. Omitting `scale` returned and retained 64 and used 17 Fuel.
The separate two-Effect counter used seven Fuel in both builds. Its median
paired changes were +0.02% with logging off, +0.40% with filtered logs,
−0.26% with a counting subscriber and −2.76% while encoding JSONL.
[Argument measurements](baselines/2026-12-07-macos-arm64/effect-arguments/summary.json) ·
[Argument samples](baselines/2026-12-07-macos-arm64/effect-arguments/samples.ndjson.gz) ·
[Counter measurements](baselines/2026-12-07-macos-arm64/effect-arguments-logging/summary.json) ·
[Counter samples](baselines/2026-12-07-macos-arm64/effect-arguments-logging/samples.ndjson.gz)

## Zero and one argument Effects, 2026-12-07

The five-scenario comparison above supplies the uninstrumented control. A
separate run of the same program measures session creation, the first request,
its authorization, dispatch and acceptance, the corresponding four steps for
the second request, the final poll, and verification plus session drop.
Adjacent clock reads give the timing floor. At this scale, per-stage timestamps
perturb the run. Use the uninstrumented batches for total session latency.

Each zero-argument session returns 2 and leaves 2 in the host with 997 Fuel
remaining. With one integer argument it returns and leaves 4 with 995 Fuel
remaining. Both cases start with 1,000 Fuel and invoke the host twice. All
programs are compiled before timing.

```sh
cargo bench --locked --offline -p leselang-vm --bench effect-arguments --no-run
node benchmarks/compare-effect-arguments.mjs BEFORE_BINARY AFTER_BINARY
node benchmarks/compare-effect-phases.mjs BEFORE_PROFILE_BINARY AFTER_PROFILE_BINARY
```

The phase driver requires the same `--phases` instrumentation in both builds.
The two HIR structure checks now keep the first two pending nodes in the
traversal stack itself. Leaves, including literal call operands, and a single
binary fork need no heap storage for that stack. Larger frontiers use a vector.
Node accounting and depth-first visitation still precede host authorization.

### Phase measurements

On Apple M2 with Rust 1.98.0, each of 32 pairs alternated build order. Each
mode ran two warm-up batches and timed 4,000 fresh sessions. Before the change,
the first two polls together accounted for a median 61.9% of the measured
zero-argument session and 69.6% of the one-argument session across batches.
The following medians include about 17 ns per interval for reading the clock.

| Stage (ns) | Zero, before | Zero, after | One, before | One, after |
| --- | ---: | ---: | ---: | ---: |
| Start session | 66.1 | 64.5 | 65.8 | 65.3 |
| Poll first request | 312.4 | 237.5 | 527.4 | 395.6 |
| Authorize first request | 23.8 | 23.6 | 23.8 | 24.0 |
| Dispatch first request | 48.2 | 48.3 | 77.2 | 70.0 |
| Accept first receipt | 48.8 | 50.0 | 52.0 | 49.7 |
| Poll second request | 338.3 | 312.9 | 529.3 | 460.9 |
| Final poll | 46.7 | 46.4 | 46.7 | 46.7 |

The second request adds continuation restoration and binding of the first
reply. In both builds it remained the most expensive individual stage for
the zero-argument case. The phase archive also includes the second request's
authorization, dispatch and acceptance, the clock control and session drop.
[Phase distributions](baselines/2026-12-07-macos-arm64/short-effect-phases/summary.json) ·
[Raw phase samples](baselines/2026-12-07-macos-arm64/short-effect-phases/samples.ndjson.gz)

A separate counting allocator recorded allocations in each request-producing
poll. The zero-argument first and second polls went from 3 and 3 to 2 and 2.
The one-argument polls went from 10 and 9 to 6 and 6. Reallocations are
counted separately. Across a complete zero-argument session, allocations and
reallocations fell from 9 and 1 to 7 and 0. For one argument they fell from
22 and 3 to 15 and 2. Authorization, dispatch and acceptance issued no new
allocations in either build for these handlers. These allocator counts depend
on the build and platform.
[Per-stage allocation counts and build digests](baselines/2026-12-07-macos-arm64/short-effect-allocations.json)

```sh
cargo bench --locked --offline -p leselang-vm --bench effect-allocations -- --check-polls
```

### Uninstrumented two-Effect sessions

The baseline execution and logging binaries were rebuilt from the previous
working tree. Both matched the SHA-256 of the preceding comparison's candidate.
The comparison below used the same uninstrumented harness on both sides.

| Arguments in source | Before (µs/session) | After (µs/session) | Median paired change | Faster pairs |
| --- | ---: | ---: | ---: | ---: |
| None | 0.833 | 0.730 | −12.48% | 32/32 |
| One | 1.249 | 1.039 | −17.43% | 31/32 |
| Eight in declaration order | 3.043 | 2.121 | −30.21% | 31/32 |
| Eight in reverse order | 3.017 | 2.125 | −29.90% | 32/32 |
| Seven of eight, optional `scale` omitted | 2.940 | 2.150 | −27.19% | 31/32 |

For the separate counter workload the paired changes were −23.46% with
logging off, −23.74% with filtered logs, −22.05% with a counting subscriber
and −6.73% with JSONL encoding.
[Execution distributions](baselines/2026-12-07-macos-arm64/short-effects/summary.json) ·
[Execution samples](baselines/2026-12-07-macos-arm64/short-effects/samples.ndjson.gz) ·
[Counter distributions](baselines/2026-12-07-macos-arm64/short-effects-logging/summary.json) ·
[Counter samples](baselines/2026-12-07-macos-arm64/short-effects-logging/samples.ndjson.gz)

The follow-up run split the second poll at the boundaries of continuation
preflight, scope restoration, reply binding and request preparation. With
zero arguments, restoration and binding were the largest interval. With
one integer, preparing the request took the largest share.
[Second-poll breakdown and whole-session comparison](second-poll/README.md)

## Three-application directory

After the [Node build](../docs/node-agent-host.md#build-and-run), run the
[standalone benchmark](directory-log.mjs) from the repository root.
It prints raw millisecond samples and a summary to stdout.

```sh
node benchmarks/directory-log.mjs
node benchmarks/directory-log.mjs --warmup 0 --samples 6
```

Each mode owns three long-lived Node applications, with a fresh registered
Rust worker for each task. The driver rotates through all six orders of
`off`, `info` and `debug`. Timing starts before preparing the route and
ends when the caller has its verified result. Every route reads a selection,
checks a service and saves the title. Every sample must use 2, 2 and 10
Effects and deliver exactly the expected event counts. The driver checks
the editors' independent edit and save totals after the run. Only the
reporting subscribers count records. Disk storage, UI rendering, initial
application startup, pairing and granting are outside the measurement.

On 2026-12-20, three invocations with default settings each discarded six
warmups per mode and measured 30 workflows per mode. This development tree
was based on `dd6eeb0` on macOS arm64 with Node 24.6.0, Rust 1.98.0 and
the `lean` registered worker. The table pools the 90 raw samples per mode.
The median averages the middle pair and p95 uses nearest rank.

| Subscription | Events per route | Of which VM records | Median (ms) | p95 (ms) |
| --- | ---: | ---: | ---: | ---: |
| Off | 0 | 0 | 29.075 | 33.997 |
| Info | 14 | 6 | 29.589 | 33.896 |
| Debug | 76 | 62 | 29.628 | 34.636 |

Each mode retained 108 edits and 108 saves including warmups. The debug
median was 1.9% above the disabled median. Individual debug run medians were
28.771, 29.802 and 30.654 ms. Scheduling and process startup contribute
to the observed variation. These values describe one local setup and do
not measure an isolated logging cost or establish a performance budget.

On 2026-12-21, a development checkout based on `a2d47d8` repeated
`node benchmarks/directory-log.mjs --warmup 6 --samples 60` three times
on macOS 27.0.1 arm64 with Node 24.6.0 and Rust 1.98.0. Pooling the
180 measured routes per mode gave the following times. Each editor
retained 66 edits and 66 saves per run including warmups.

| Subscription | Events per route | VM records | Median (ms) | p95 (ms) |
| --- | ---: | ---: | ---: | ---: |
| Off | 0 | 0 | 22.625 | 29.225 |
| Info | 14 | 6 | 22.776 | 28.832 |
| Debug | 76 | 62 | 23.517 | 29.488 |

The debug median was 0.892 ms higher than the disabled median (3.9%).
All three debug runs had higher medians. Per-run p95 moved in both
directions. The [Chrome and native process matrix](../docs/acceptance/javascript.md#2026-12-21--tracing-across-owner-restart)
checked delivery and retained edits separately. The timings here cover
only the three Node applications. Local samples are under
`target/verification/cross-host-log.tmPoy6/directory-log-{1,2,3}.json`.
