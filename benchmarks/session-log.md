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

To repeat the comparison, build the same workload in each checkout and save
the executable path printed by Cargo. If the checkouts share a target
directory, copy the first executable before building the second.

```sh
cargo bench --locked --offline -p leselang-vm --bench session-log --no-run
node benchmarks/compare-embedding.mjs BEFORE_BINARY AFTER_BINARY
```
