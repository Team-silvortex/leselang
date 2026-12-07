# Registered GUI worker phase timings

This benchmark follows a complete Node or C# Consumer run through its child
workers. Each of the 15 publication cases starts a primary worker and two
read-only workers on the same in-memory application. A sample must pass the
fixture's checks for the terminal outcome, request trace, committed edits and
clicks, and both readback values. [Shared workload](../fixtures/registered-gui/README.md)

## Run the suite

```sh
sh scripts/check.sh benchmark-registered-gui --worker-phases
```

The command builds the Release artifacts before sampling. Use
`--warmup 0 --samples 2` for a smoke run. The defaults are three discarded
warm-up rounds and 30 measured rounds. The runner rotates both the Consumer
order and the starting case each round. Each host gets a fresh Consumer
process per round, and each task gets a fresh worker.

After building, run the following commands on the same machine to compare
suite wall times with profiling disabled and enabled. Use matching sample
counts, binaries, inputs and background load. The ordinary run includes the
embedded Rust Consumer as well. Compare the Node and C# rows for their
respective paths. The difference between the two runs includes run-to-run
variation along with the ready handshake, clock reads and telemetry output.

```sh
node benchmarks/registered-gui.mjs
node benchmarks/registered-gui.mjs --worker-phases
```

## How the time is attributed

In profiling mode the Consumer launches `--profile-gui --serve` and waits for
the worker's `profile_ready` frame before sending the v3 start record. A
completed worker places its elapsed durations in the outer report envelope.
The Consumer's monotonic clock measures the worker lifetime and the local
handler calls. Each subtraction uses either timestamps from the same clock or
elapsed durations for intervals known to nest. [Worker timers](../hosts/registered/src/worker_profile.rs)
· [Attribution code](worker-phases.mjs)

| Component | Measured interval or calculation |
| --- | --- |
| `spawn_call_ns` | Host time spent in the synchronous process launch call. |
| `ready_wait_ns` | From that call returning to the host accepting the ready frame. Together these first two components give `startup_ns`. |
| `compile_ns` | Worker preparation of the Lese program, including source and argument validation, compilation and entry binding. |
| `vm_local_ns` | Worker VM drive time, less the synchronous exchanges nested inside that drive. Includes local Effect processing and VM diagnostics. |
| `handler_ns` | Accumulated host time in the GUI request handlers. The Node measurement includes awaiting the handler result. |
| `protocol_ns` | Summed worker round-trip time (`exchange_ns`) less `handler_ns`. Includes request correlation, framing, host validation outside the timed handler, pipe I/O and scheduling around replies. Covers bootstrap and final verification as well as program Effects. |
| `session_other_ns` | Time between ready and terminal receipt remaining after subtracting compile, VM-local and full exchange durations. Includes start/report framing and worker-side GUI setup and verification outside the measured drive and exchanges. |
| `shutdown_ns` | From the host recognizing the terminal frame or beginning cancellation to observed process closure. Includes host work within those endpoints. |
| `consumer_other_ns` | Suite wall time outside the 45 worker lifetimes, including Consumer startup, fixture handling, verification and emitting results. |

C# parses the inner business report before waiting for EOF and process exit,
so that parsing falls inside its shutdown interval. Node parses it after the
transport observes closure, which puts that work in its Consumer remainder.

For the two cancelled primaries, the host knows when it started, received
ready, cancelled and closed the worker. Killing the child leaves no terminal
worker telemetry. These rows have `worker_profile: null`. The time from ready
to cancellation appears once as `interrupted_active_ns`. The two subsequent
read-only sessions provide complete observations and timings. Tasks that
return a typed execution failure can still deliver a terminal worker profile.
The cancellation path uses `Process.Kill(entireProcessTree: true)` in C# and
signals the child via `child.kill` in Node.

## Read the output

The runner prints a fresh `target/benchmarks/worker-phases.*` directory.
`samples.ndjson` contains the launch-to-close lifetime, host counters and
worker profile for each case and session (`primary`, `read_draft` and
`read_publication`). The driver pairs the worker exchange count with the host
request count. It checks the expected trace length for the primary and nine
requests in each readback, including discovery and final observations.

In `summary.json`, `results.<consumer>.attribution` partitions the measured
suite wall time. Each percentage divides the component's accumulated duration
by accumulated suite time over all measured rounds. Those shares total 100%.
The per-component p50 and p95 describe separate distributions. The per-case
session summaries also include `startup_ns` and, when available,
`exchange_ns` as inclusive intervals. Each
`completed_session_exchanges` mean weights every exchange equally across all
sessions with terminal telemetry, including typed failures. Its RTT includes
host handlers. Its protocol-only mean removes their measured duration. Use
the per-case and per-session distributions to distinguish publication from
the two fresh reads. [Base benchmark and percentile convention](README.md)

## Apple M2 baseline, 2026-11-27

The same Release builds ran three times on macOS 27.0.1 arm64 with Node
24.6.0 and .NET 10.0.5. Each run discarded three warm-ups and measured 30
rounds. In each profiled run, each Consumer started 1,350 workers. Of these,
1,290 delivered a terminal profile covering 12,690 protocol exchanges, and
60 were cancelled as specified by the fixture. The build used the working
tree at `a05960e` with the profiling changes applied.
[Environment, artifact digests and per-case results](baselines/2026-11-27-macos-arm64/worker-phases/summary.json)

| 15-case suite, p50 (ms) | Node | C# |
| --- | ---: | ---: |
| [First profile](baselines/2026-11-27-macos-arm64/worker-phases/samples.ndjson.gz) | 209.00 | 938.47 |
| [Ordinary control](baselines/2026-11-27-macos-arm64/worker-phases/control.samples.ndjson.gz) | 206.69 | 924.90 |
| [Repeat profile](baselines/2026-11-27-macos-arm64/worker-phases/repeat.samples.ndjson.gz) | 205.33 | 802.26 |

| Share of total suite time in the first profile | Node | C# |
| --- | ---: | ---: |
| Synchronous `spawn()` / `Process.Start()` call | 7.7% | 64.8% |
| Launch call returned to ready frame accepted | 33.2% | 9.7% |
| Terminal or cancellation to observed exit | 6.8% | 6.2% |
| Protocol round trips, excluding measured host handlers | 16.8% | 7.1% |
| Host handlers in completed sessions | 3.5% | 0.2% |
| Lese preparation and compilation | 2.1% | 0.6% |
| VM drive, excluding round trips | 1.4% | 0.4% |
| Other work within completed worker sessions | 2.8% | 2.8% |
| Active interval of cancelled workers | 1.4% | 0.6% |
| Consumer time outside all worker lifetimes | 24.2% | 7.7% |

The synchronous process launch averaged 0.37 ms per worker in Node and
12.93 ms in C#. With 45 launches per round, this interval accounted for
about 83% of the difference in mean suite time. On repeat, the same call
accounted for 7.7% of Node time and 63.5% of C# time. The C# suite median
fell 14.5% between profiles. The ordinary control lay between those runs
for both hosts, so these measurements do not isolate a fixed profiling cost.

In the successful `publish` primary, 9 program Effects required 16 protocol
round trips including discovery and verification. The median cumulative
RTT was 1.56 ms for Node and 2.50 ms for C#. Across all exchanges with
terminal telemetry, a single round trip averaged 104 µs and 154 µs
respectively, including the host handler. Median compilation on `publish`
took 0.247 ms and 0.265 ms. Local VM drive took 0.194 ms and 0.232 ms.
Successful publication closed in a median 0.30 ms and 0.23 ms after the
terminal frame. For the two explicit cancellations, the corresponding
shutdown medians were 0.34–0.38 ms in Node and 16.26–17.24 ms in C#.

## Paired protocol measurements, 2026-12-02

On the same Apple M2, we compared Release builds of `1122a92` and the working
tree with the transport changes. Each task still launched a fresh worker.
For each host we ran the two builds back-to-back with the same fixture order,
reversing their order on alternate rounds. After three warm-up pairs, each
build ran 30 measured rounds. A separate pass used ordinary workers and a
third pass repeated that ordinary comparison.
[Environment, binary fingerprints and results](baselines/2026-12-02-macos-arm64/summary.json)

| Before → after | Node | C# |
| --- | ---: | ---: |
| Mean round trip including handler (µs) | 96.69 → 77.42 | 131.16 → 79.50 |
| Mean round trip excluding handler (µs) | 80.05 → 61.61 | 127.51 → 75.75 |
| Ordinary 15-case suite p50 (ms) | 208.77 → 200.84 | 998.03 → 963.87 |
| Repeat ordinary suite p50 (ms) | 204.72 → 194.47 | 885.18 → 890.27 |

Each host and build contributed 12,690 completed exchanges. The candidate
had a lower mean RTT in all 30 paired rounds for both hosts. The worker
reused the open random device on macOS, read fresh challenge bytes for every
request, and moved the validated reply out of its envelope. Node scanned
for LF in each incoming chunk and passed complete frames directly to the
decoder. The C# GUI peer switched from per-byte asynchronous reads to the
scalar host's block reader and sent each reply and its LF in one write.
[Profile samples](baselines/2026-12-02-macos-arm64/profile.ndjson.gz)

Node's ordinary suite median improved in both passes. C#'s median moved in
opposite directions, and synchronous process creation still took 67.2% of
its profiled suite time. Ordinary suite p95 rose for both hosts in the first
pass and fell for both on repeat. These samples establish a repeatable
per-exchange improvement. Whole-suite tail latency varied across runs.
[Ordinary samples](baselines/2026-12-02-macos-arm64/control.ndjson.gz) ·
[Repeat samples](baselines/2026-12-02-macos-arm64/control-repeat.ndjson.gz)

Build each checkout with `sh scripts/check.sh benchmark-registered-gui --warmup 0 --samples 1`.
The paired driver takes the two built checkout paths and uses the candidate's
fixture for both. Run it once with the default modes and once with `control`
to repeat the ordinary comparison.

```sh
node benchmarks/baselines/2026-12-02-macos-arm64/measure.mjs BEFORE_CHECKOUT AFTER_CHECKOUT
node benchmarks/baselines/2026-12-02-macos-arm64/measure.mjs BEFORE_CHECKOUT AFTER_CHECKOUT control
```

## Registered gateway size checks, 2026-12-03

The registered gateway checks each request and reply against a 32 KiB
budget. The original check serialized a complete compact JSON buffer and read
its length. The candidate sends the same serializer's output to a byte counter.
Both builds used the same working tree based on `0269dd8`, including the
preceding scalar embedding optimization. The machine was an Apple M2 running
macOS 27.0.1 with Rust 1.98.0.

The in-process benchmark uses the public GUI backend to set and observe an
editor's text. Each mode warms up for two sessions, then times 32 sessions
of 64 edits and 64 observations each. Text alternates between the supplied
value and that value with a trailing ASCII character so every edit changes
state. Each session checks the final observed text and revision, host state and
exact exchange count. The timer includes both ends of each in-memory exchange
and the gateway's snapshot updates. Setup and final assertions run outside it.

| Payload (base text) | Before, µs/exchange | After, µs/exchange | Paired change |
| --- | ---: | ---: | ---: |
| 5 UTF-8 bytes of ASCII | 2.886 | 2.459 | −15.0% |
| 4,080 UTF-8 bytes with multibyte text, quotes, backslashes and control characters | 6.920 | 5.370 | −22.1% |

The columns show medians of batch means and the median within-pair change.
Both workloads improved in all 32 pairs, alternating the build and payload
order. To reproduce, build the same benchmark source in each checkout, then
pass the two saved executable paths to the driver.
[Build hashes and distributions](baselines/2026-12-03-macos-arm64/registered-wire/summary.json) ·
[In-process samples](baselines/2026-12-03-macos-arm64/registered-wire/samples.ndjson.gz)

```sh
cargo bench --locked --offline --manifest-path hosts/registered/Cargo.toml --bench registered-wire --no-run
node benchmarks/compare-registered-wire.mjs BEFORE_BINARY AFTER_BINARY
```

The Node and C# Consumers also ran the 15-case publication suite with each
Release worker, including two independent reads per case. The paired worker
driver above ran three warm-up and 30 measured pairs for each mode. Every
case matched the fixture. Each host and build supplied 12,690 completed
exchanges in the profiled run. Two further ordinary runs used the same 30
pairs. The last run swapped the executable paths to reverse their order at
each fixture position. The table identifies builds by their actual binaries.

| Ordinary 15-case suite | Before p50, ms | After p50, ms | Before p95, ms | After p95, ms | Faster pairs |
| --- | ---: | ---: | ---: | ---: | ---: |
| Node | 195.43 | 195.89 | 199.50 | 207.60 | 8/30 |
| C# | 889.02 | 882.01 | 1,097.04 | 1,169.41 | 18/30 |
| Node, repeat | 190.82 | 191.93 | 206.69 | 213.51 | 5/30 |
| C#, repeat | 847.69 | 740.50 | 1,057.52 | 1,222.82 | 15/30 |
| Node, reversed | 201.62 | 204.22 | 219.64 | 257.54 | 8/30 |
| C#, reversed | 905.61 | 782.19 | 1,280.88 | 1,186.59 | 18/30 |

Node's ordinary suite took 0.21%, 0.42% and 0.78% longer in the within-pair
medians, and p95 rose on all three passes. C#'s paired changes were −3.54%,
+0.01% and −3.72%, with higher p95 on two passes. The consistent speedup
observed here applies to the in-process gateway.
[Worker and Consumer hashes and results](baselines/2026-12-03-macos-arm64/registered-wire/workers.json) ·
[Profiled samples](baselines/2026-12-03-macos-arm64/registered-wire/profile.ndjson.gz) ·
[Ordinary samples](baselines/2026-12-03-macos-arm64/registered-wire/control.ndjson.gz) ·
[Repeat ordinary samples](baselines/2026-12-03-macos-arm64/registered-wire/control-repeat.ndjson.gz) ·
[Reversed ordinary samples](baselines/2026-12-03-macos-arm64/registered-wire/control-reversed.ndjson.gz)

## Outgoing request frames, 2026-12-03

The standalone worker wraps each request with a protocol version and a fresh
challenge. Both encoders start with the same request value. The original
encoder builds a second JSON tree. The new encoder borrows the request while
serializing the envelope. Both produce a compact JSON record with a trailing
LF and check its byte length before sending it to the writer.

The Release microbenchmark includes envelope construction, encoding and the
size check. It verifies byte equality before timing, warms up with two pairs,
then alternates encoder order over 32 measured pairs per workload. Run the
benchmark from the repository root.

```sh
cargo test --release --locked --offline --target-dir target --manifest-path hosts/registered/Cargo.toml --lib outgoing_request_frame_cost -- --ignored --nocapture
```

Each worker pair used the same Node and C# Consumer artifacts and the same
publication fixture. Each suite included 15 workflows and two independent
readbacks per workflow. The driver checked the Effect trace, outcome, readback
and committed edits and clicks on every run. Each pass recorded 30 pairs
after three warm-up pairs. These commands use prepared before/after layouts
with the respective Release worker in each.

```sh
node benchmarks/baselines/2026-12-02-macos-arm64/measure.mjs BEFORE AFTER both
node benchmarks/baselines/2026-12-02-macos-arm64/measure.mjs AFTER BEFORE control
node benchmarks/baselines/2026-12-02-macos-arm64/measure.mjs AFTER BEFORE profile
```

| Release encoding workload | Bytes including LF | Before p50, ns/frame | After p50, ns/frame | Median paired change | Faster pairs |
| --- | ---: | ---: | ---: | ---: | ---: |
| Observe one control | 327 | 1,194 | 364 | −69.37% | 32/32 |
| Set text, 4,080 input bytes including Unicode and escapes | 7,160 | 4,956 | 3,953 | −20.40% | 32/32 |

| Ordinary suite | Before p50, ms | After p50, ms | Before p95, ms | After p95, ms | Median paired change |
| --- | ---: | ---: | ---: | ---: | ---: |
| Node | 199.72 | 198.26 | 218.65 | 256.95 | −0.15% |
| Node, reversed | 217.74 | 207.64 | 323.74 | 311.06 | −2.37% |
| C# | 889.57 | 980.52 | 1,196.41 | 1,194.09 | +8.93% |
| C#, reversed | 1,036.28 | 1,074.48 | 1,864.07 | 1,900.96 | +0.38% |

The profiled runs recorded 12,690 completed exchanges per Consumer and build
in each order. After subtracting time inside host handlers, the median paired
change in time per exchange was −1.99% and −1.48% for Node, and −1.29% and
+0.33% for C#. Worker startup through the ready handshake accounted for
77–79% of C# suite wall time (median of per-suite shares across the four
profiled build/order groups). Encoding improved in every measured pair.
The ordinary C# suites took longer in both orders, and Node's p95 moved in
opposite directions across the two passes.
[Measurements, build identities and sample hashes](baselines/2026-12-03-macos-arm64/request-frame/summary.json)

## Fresh control observations and article publication, 2026-12-07

Each registered gateway observation makes a request to the host and validates
the target and its generation. The Rust gateway now compares the returned
snapshot directly with its stored fields. It retains the stored strings if
the revision and every field match. A newer revision replaces the snapshot.
A regressed revision or a changed field at the same revision closes the
connection and preserves the last accepted observation.
[Gateway regression tests](../hosts/registered/src/gateway/wire_tests.rs)

Both builds started from `59e6cba` and used the same compiled Node SDK. On
macOS 27.0.1 arm64 with Rust 1.98.0 and Node 24.6.0, 24 pairs alternated
build and payload order. Each in-process read-only batch made 2,048 complete
gateway exchanges in 32 sessions. The existing edit-and-read workload made
4,096 exchanges. The times are medians of batch means in µs per exchange.

| Workload | Text | Before | After | Median paired change | Faster pairs |
| --- | ---: | ---: | ---: | ---: | ---: |
| Read at the same revision | 5 B | 3.166 | 2.930 | −7.49% | 24/24 |
| Read at the same revision | 4,080 B | 6.382 | 5.884 | −7.68% | 22/24 |
| Edit and read at the new revision | 5 B | 2.442 | 2.391 | −1.82% | 22/24 |
| Edit and read at the new revision | 4,080 B | 5.398 | 5.223 | −3.13% | 22/24 |

The article benchmark uses the independent Consumer's application and catalog
with the public Node SDK. Every submission discovers the catalog, prepares
the plan, runs it in the Rust worker and verifies the report against two
independent application reads. The harness checks 12 Effects, one publication,
the saved title and body, and zero unrelated clicks. Profiling checks 25 wire
exchanges, including nine during initial discovery and four final observations.
[Benchmark source](article-worker.mjs)

In each of 16 alternating build pairs, a new Node process ran a first
submission followed by five more on the same host. Both executables were
exercised before measurement. “First” denotes the first submission in that
process. Every submission starts separate `--describe` and `--serve` children.
Repeat rows use each process's median across its five repeat submissions.

| Ordinary submission | Before, ms | After, ms | Median paired change | Faster pairs |
| --- | ---: | ---: | ---: | ---: |
| First on the host | 23.77 | 23.74 | +0.09% | 8/16 |
| Repeat on the host | 9.61 | 9.68 | +0.45% | 7/16 |

The ordinary runs show no consistent end-to-end speedup. A separate profiled
pass on the candidate measured 2.30 ms for the base description call and
2.00 ms for the application's catalog construction on repeat submissions.
The execution worker took 2.00 ms to reach ready, 0.263 ms to prepare and
compile the program, and 1.82 ms across its 25 exchanges, including handler
time. These are medians of individual phases.
[Raw samples and artifact digests](baselines/2026-12-07-macos-arm64/fresh-observation.ndjson.gz)

Run from the repository root. Pass the same compiled SDK to compare workers,
and run each build in a separate Node process.

```sh
npm run build --prefix packages/javascript
cargo build --release --locked --offline --target-dir target --manifest-path hosts/registered/Cargo.toml --bin leselang-agent-worker
cargo bench --locked --offline --target-dir target --manifest-path hosts/registered/Cargo.toml --bench registered-wire -- --observe-only
node benchmarks/article-worker.mjs packages/javascript/dist/index.js target/release/leselang-agent-worker 6
node benchmarks/article-worker.mjs packages/javascript/dist/index.js target/release/leselang-agent-worker 6 --worker-phases
```

## Moving request arguments into the frame, 2026-12-07

The Rust gateway receives an owned JSON value for each request. Building the
envelope with `json!` previously serialized that value into a second tree.
The candidate moves the existing tree into the envelope, then checks the
encoded size of the complete request. The regression test follows a nested
string buffer into the transport. The surrounding tests check the exact
32 KiB boundary, revocation and the write retained after an oversized reply.
[Gateway tests](../hosts/registered/src/gateway/wire_tests.rs)

On an Apple M2, Release builds from `57135c3` and the candidate ran the
existing edit-and-observe workload. Each batch includes 4,096 in-process
exchanges. The paired driver alternates builds for 32 pairs. We repeated
the run with the executable arguments reversed. Times are the medians of
batch means, in µs per exchange. Percentages are the median paired change.

| Payload | Baseline → candidate, first run | Change | Baseline → candidate, reversed run | Change |
| --- | ---: | ---: | ---: | ---: |
| 5 UTF-8 bytes | 2.691 → 2.422 | −9.53% | 2.410 → 2.213 | −8.89% |
| 4,080 UTF-8 bytes with Unicode and escapes | 5.928 → 5.555 | −6.02% | 5.379 → 5.030 | −6.66% |

The real-worker article benchmark ran two warm-up and 20 measured pairs in
ordinary and profiled modes, alternating build order. Each process made one
first submission and five repeat submissions. Every submission verified 12
Effects, two application reads and one publication. Ordinary first-submission
latency moved from 21.19 to 20.79 ms (−1.38% paired, faster in 14/20 pairs).
Repeat latency moved from 7.67 to 7.60 ms (−0.30% paired, faster in 11/20).
Repeat rows use the median of the five submissions per process. End-to-end
repeat latency showed no consistent improvement.

On repeat submissions with profiling enabled, the candidate spent 1.96 ms
starting the execution worker through ready, 1.70 ms across 25 exchanges
including handler time, 0.264 ms compiling, and 0.219 ms in the local VM.
These figures are medians of separate phases. The archive contains both
workloads' raw samples, build hashes and measurement settings.
[Raw measurements](baselines/2026-12-07-macos-arm64/request-ownership.ndjson.gz)
