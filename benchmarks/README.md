# LeseLang benchmarks

The [0.5.0 candidate results](../docs/acceptance/agents.md#2026-12-20--050-candidate-inventory)
include 49 archived trials. Run
`node --test --test-name-pattern="0.5.0 inventories" scripts/qualification/portable-costs.test.mjs`
to check the raw observations against both inventories without rebuilding.

The [0.4.9 baseline](../docs/acceptance/agents.md#2026-12-20--inventory-baseline-for-050)
compares binding, worker lifetime and program reuse on the same two inventory
tasks. The [worker comparison](inventory/README.md#compare-two-fresh-workers)
varies only the executable and times ordinary calls separately from readiness.
Replay the archived trials with Node before measuring a new build.

## Generated and manual inventory bindings

Run `sh scripts/check.sh benchmark-inventory` to compare a one-Effect
stock read and a two-Effect reservation within Rust and within TypeScript.
The [method and paired results](inventory/README.md) separate generation,
binding, discovery, invocation, verification and the Node worker lifecycle.
The command saves raw measurements and a verifiable summary under
`target/benchmarks/`.

## Sequential scalar workers

Run `sh scripts/check.sh benchmark-worker-reuse` to compare the same generated
Node tasks with and without process reuse. The [paired measurements](worker-reuse/README.md)
separate the first call, an uninterrupted series including process rotation
and the subset of calls that reused an existing worker.

Run `sh scripts/check.sh benchmark-effect-exchange` to split the same stock
tasks into JSON frame processing, transport, host handling and remaining checks.
The [Effect benchmark](effect-exchange/README.md) compares measurements on
and off for both sequential modes and isolates the application methods.
Use [invocation timing](effect-exchange/README.md#per-call-host-costs)
to separate the two observations, grants and verification boundaries
from worker handoffs and pipe delays on calls 3–63.
For [Node time between frames](effect-exchange/README.md#where-node-waits-between-frames),
add `--loop` after `--invocations`. This records event-loop idle time
and main-thread CPU for each request and reply window.

## Reading a paged report

From the repository root, build the Release worker and use the independent
Node Consumer to read three immutable snapshots.

```sh
cargo build --release --locked --offline --target-dir target --manifest-path hosts/registered/Cargo.toml --bin leselang-agent-worker
node benchmarks/report-pages.mjs target/release/leselang-agent-worker
```

The timer starts at the summary request and ends when the reader has
verified and assembled all pages. This command fixes `pagesPerSession` at 1
so each summary and each numbered page uses one fresh scalar worker session,
including setup of its operation host. Publication, splitting, creation of
the report reader and the
benchmark's independent comparison with the original text are
outside the timer. The 4 KiB case also uses the paged reader. One warmup
round precedes five measured rounds with rotating case order. The JSON
output includes every elapsed time in milliseconds and the worker digest.
[Read-only report pattern](../docs/guarded-jobs.md#read-a-completed-report-by-snapshot-and-page)

On 2026-12-07, the macOS arm64 run used Node 24.6.0 and Release worker
`eae494adae2c94b4836e305d77412edc5de3955331723229e0e5b578473edd77`.

| UTF-8 input | Pages | Sessions including summary | Five measured reads (ms) | Median (ms) |
| --- | ---: | ---: | --- | ---: |
| 4,096 bytes, ASCII | 1 | 2 | 5.45, 4.65, 4.66, 4.61, 5.31 | 4.66 |
| 65,536 bytes, ASCII | 16 | 17 | 42.53, 41.58, 40.88, 41.05, 40.19 | 41.05 |
| 65,536 bytes, predominantly Chinese | 17 | 18 | 42.61, 44.98, 45.22, 42.81, 43.05 | 43.05 |

These timings cover the local scalar path. The Kyuubiki reader serves
registered GUI controls in a browser and uses a direct short-report path.
[Downstream workload and scope](../docs/acceptance/agents.md#2026-12-07--kyuubiki-hub-navigation-and-workbench-readback)

### Compare ordinary and profiled scalar reads

Run the comparison from the repository root using the matching JS SDK and
Release worker.

```sh
node benchmarks/report-pages.mjs target/release/leselang-agent-worker --worker-phases
```

Each pair reads the same immutable snapshot twice with fresh readers and
`pagesPerSession` fixed at 1.
Two warmup pairs precede 12 measured pairs for each input. Ordinary and
profiled execution alternate first position, and the input order rotates.
The benchmark compares both completed strings with the original and checks
one exchange and one accepted Effect per measured session. The paired
change includes the opt-in ready handshake, timers, sample delivery and
the consumer's separate timing of each `host.verify`. The ordinary path
only measures the end-to-end read.

Each `pairs[].phases` object sums durations in nanoseconds across the
sessions of one profiled read. `wall_ns` covers worker lifetimes and
`verify_ns` covers the subsequent host verification calls.
`startup_ns` includes `spawn_call_ns`. The worker reports compilation,
VM-local execution and exchange time. `exchange_ns` already includes
the measured host handler. Per-read wall time also covers host creation,
source preparation in the reader, page assembly and final delivery.

On 2026-12-07 with Node 24.6.0 on macOS arm64, both halves of every
pair used Release worker `cc3a440f38454cfe02a59a02c4de785f5c11a2479d5c53621f4b473ea298533e`.
The change column is the median of the 12 within-pair percentage changes.

| Input | Sessions | Ordinary p50 (ms) | Profiled p50 (ms) | Paired change | Pairs slower with profiling |
| --- | ---: | ---: | ---: | ---: | ---: |
| 4 KiB ASCII | 2 | 6.70 | 6.94 | +3.42% | 8/12 |
| 64 KiB ASCII | 17 | 58.90 | 60.91 | +2.66% | 7/12 |
| 64 KiB predominantly Chinese | 18 | 61.41 | 64.38 | +4.65% | 9/12 |

For the 64 KiB inputs, launch through readiness was the largest measured
interval. Each column below gives the median of the per-read phase totals,
in milliseconds. The handler column is part of the exchange column.

| Input | Launch to ready | Compilation | VM local | Exchange | Host handler | Shutdown | Host verification |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| ASCII | 44.60 | 0.84 | 0.30 | 2.75 | 0.75 | 6.65 | 0.45 |
| Predominantly Chinese | 47.89 | 0.87 | 0.30 | 3.01 | 0.84 | 7.01 | 0.47 |

Individual 64 KiB pairs varied in both directions. The comparison measures
this implementation opening a process per page on one machine.
[Raw paired durations, phase totals and artifact digest](baselines/2026-12-07-macos-arm64/scalar-profile-pages-v1.json.gz)

### Compare single-page and batched reads

```sh
node benchmarks/report-pages.mjs target/release/leselang-agent-worker --compare-reads
```

This comparison times ordinary reads for 4 KiB and 64 KiB snapshots with ASCII
and predominantly Chinese text. Both halves use the same snapshot, SDK and
Release worker. Each starts with a fresh reader and a manifest session. One
reads a single page per subsequent session, the other up to eight. Each
numbered page still requires its own host request and accepted Effect.

Two warmup pairs precede 12 measured pairs per input. First position alternates
between strategies, and the case order rotates each round. Each result must
match the published text. After all timed pairs, independent profiled reads
check the exact number of sessions, requests, exchanges and accepted Effects
for both strategies. The paired change is the median of the 12 within-pair
percentage changes.

On 2026-12-07, Node 24.6.0 on macOS arm64 used Release worker
`cc3a440f38454cfe02a59a02c4de785f5c11a2479d5c53621f4b473ea298533e`.
Session counts include the manifest.

| Input | Sessions, single → batched | Single p50 (ms) | Batched p50 (ms) | Paired change | Pairs faster batched |
| --- | ---: | ---: | ---: | ---: | ---: |
| 4 KiB ASCII | 2 → 2 | 4.92 | 4.85 | −1.26% | 7/12 |
| 4 KiB predominantly Chinese | 2 → 2 | 4.88 | 4.84 | −1.00% | 7/12 |
| 64 KiB ASCII | 17 → 3 | 41.89 | 9.64 | −77.32% | 12/12 |
| 64 KiB predominantly Chinese | 18 → 4 | 44.21 | 12.15 | −72.37% | 12/12 |

Both 4 KiB controls fit on one page and take the same execution path. At
64 KiB, batching saved 14 worker launches for each input. The separate
profiled reads counted 17 requests, exchanges and accepted Effects for ASCII
and 18 for predominantly Chinese text under both strategies.
[Raw ordinary pairs, separate profiles and worker digest](baselines/2026-12-07-macos-arm64/report-page-batches.json.gz)

## Rust host registration

`host-registration` times a fresh `HostBuilder`, registration in declaration
order and `build()` for catalogs of 1, 25, 32 and 64 operations. Each operation
has one required string parameter, a string result and a shared read capability.
Names and owned parameter lists are prepared before the timer. After the
timer stops, the benchmark checks every operation's position, name, parameter
declaration, result and capability in every built catalog. No handler is invoked.

Build the same benchmark source in both checkouts using a separate Cargo
target directory for each checkout. Save both executable paths and run the paired driver from
the repository root using the executable paths printed by Cargo.

```sh
cargo bench --locked --offline -p leselang-vm --bench host-registration --no-run
node benchmarks/compare-host-registration.mjs BEFORE_BINARY AFTER_BINARY
```

Each process warms up for two rounds, then measures a batch of fresh registries
at each size. Each batch registers about 4,096 operations in total. The driver
rotates the size order and alternates which build goes first across 24 pairs.
The unit reported is time per complete registry.

On 2026-12-07 an Apple M2 on macOS arm64 compared revision `6968b69` with
incremental validation of each appended operation, using Rust 1.98.0. The two
timing columns show medians of batch means. The change column is the median
percentage change within pairs.

| Operations per registry | Before (µs) | After (µs) | Paired change | Faster pairs |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 0.186 | 0.113 | −39.67% | 24/24 |
| 25 | 19.145 | 2.973 | −84.75% | 24/24 |
| 32 | 33.104 | 3.870 | −88.29% | 24/24 |
| 64 | 171.224 | 9.814 | −94.28% | 24/24 |

Compilation, worker startup and execution are outside this timer.
[Distributions and binary digests](baselines/2026-12-07-macos-arm64/host-registration/summary.json) ·
[Paired samples](baselines/2026-12-07-macos-arm64/host-registration/samples.ndjson.gz)

### Registration in a real scalar worker

The same Node Consumer SDK ran the shared two-Effect meter against both Release
workers. Additional read operations brought the catalog to 25 or 32 entries.
Every run verified one write and one read, the returned balance of
9,007,199,254,740,993, and 9,994 remaining Fuel.

```sh
node benchmarks/host-registration-worker.mjs BEFORE_WORKER AFTER_WORKER --pairs 60 --warmup 8
```

On macOS arm64 with Node 24.6.0, the benchmark timed worker preparation
and ordinary end-to-end latency in separate pairs. The worker's
`compile_ns` includes catalog registration, source validation, compilation
and entry binding. The ordinary timer starts before the SDK constructs the
host and ends when it verifies the result.

| Catalog | Worker preparation p50, µs | Median paired change | Faster pairs | End-to-end p50, ms | Median paired change | Faster pairs |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 25 | 72.54 → 52.02 | −30.75% | 59/60 | 2.549 → 2.543 | −0.85% | 34/60 |
| 32 | 91.10 → 54.71 | −40.60% | 60/60 | 2.610 → 2.560 | −2.53% | 36/60 |

The ordinary pairs varied in both directions at both catalog sizes. The
consistent improvement appeared inside worker preparation.
[Raw pairs, fixture and worker digests](baselines/2026-12-07-macos-arm64/host-registration-worker.json.gz)

## Repeated compilation on one Rust host

Build the Release benchmark and pass the executable path printed by Cargo to
the driver. The two paths run on the same frozen host in the same process.

```sh
cargo bench --locked --offline -p leselang-vm --bench host-compile --no-run
node benchmarks/compare-host-compile.mjs HOST_COMPILE_BENCH
```

Each pair compiles 96 distinct programs using the ordinary `Host` methods
and the scoped methods from `with_compiler`. The repeated workloads include
construction and teardown of one compiler scope for all 96 sources. The
three-program workload shares one scope across three sources, and the
single-program control builds one scope per source. Hosts have 1, 25, 32
or 64 operations, each with one parameter. Pure programs compile a literal.
The other programs call the final registered operation twice under its grant.

Timing covers compilation up to delivery of the owned programs. Outside
the timer every program runs to completion on its original host, and a
different host must refuse it. The harness checks the returned integer,
the exact number of calls and the remaining Fuel. Each process runs two
warmup rounds and a measured round. The driver alternates which strategy
goes first and rotates the 16 workload positions across 24 pairs.

On 2026-12-07 on Apple M2, macOS arm64, the table gives ordinary → scoped
median µs per program. Each column uses its own ordinary control.

| Operations | Pure, 96 per scope | Two Effects, 96 per scope | Two Effects, 3 per scope | Two Effects, 1 per scope |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 0.859 → 0.785 | 3.657 → 3.651 | 3.779 → 3.712 | 3.638 → 3.763 |
| 25 | 1.977 → 0.799 | 5.081 → 3.811 | 4.966 → 4.135 | 5.031 → 5.008 |
| 32 | 2.523 → 0.796 | 5.497 → 3.766 | 5.504 → 4.313 | 5.496 → 5.584 |
| 64 | 6.064 → 0.834 | 9.443 → 3.982 | 9.250 → 5.654 | 9.128 → 9.520 |

With three two-Effect programs per scope, the 25- and 32-operation
catalogs improved in all 24 pairs. Their median within-pair reductions
were 17.49% and 20.78%. With 96 programs per scope those catalogs improved
in 23 of 24 pairs, by 24.03% and 32.32%. For one two-Effect program per
scope, the median paired change ranged from +0.81% to +2.02% across catalog
sizes. All executed two-Effect programs used five Fuel and pure programs
used one.
[384 raw pairs, distributions and executable digest](baselines/2026-12-07-macos-arm64/host-compile.json.gz)

Each scalar worker compiles one program on a fresh host. The cold-path
control compared the pre-change worker with the candidate using the
two-Effect meter and 60 pairs per size and metric. A second pass swapped
the binary arguments. The table gives median within-pair changes relative
to the original worker, identified by its SHA-256 in both files.

| Catalog | Worker preparation, first / reverse pass | Ordinary end-to-end, first / reverse pass |
| ---: | ---: | ---: |
| 25 | +12.28% / −0.59% | +0.49% / +0.30% |
| 32 | −0.03% / +0.92% | −2.36% / −1.50% |

The 25-operation preparation increase in the first pass did not recur in
the reverse pass. End-to-end time includes a fresh child, both Effects and
verification. All runs returned the expected balance with 9,994 Fuel left.
[Cold-path workload](host-registration-worker.mjs) ·
[First pass](baselines/2026-12-07-macos-arm64/host-compile-worker.json.gz) ·
[Reverse pass](baselines/2026-12-07-macos-arm64/host-compile-worker-reverse.json.gz)

## Session logging

The session logging benchmark times a precompiled two-Effect program in Rust
and an in-process JavaScript agent task. Both run with logging off, with all
success events filtered, with a counting subscriber, and with a subscriber
that encodes each event as JSON Lines in memory.
[Method and measurements](session-log.md)

The [three-application comparison](session-log.md#three-application-directory)
also measures tracing across independent Node processes and real workers.

## Two-Effect VM sessions

These Rust benchmarks compile before timing and start a fresh session for
each execution. The live-grant comparison measures the whole session, its
public API calls and the first start on a fresh host. The tail analysis
explains how to read the p95 of individual second polls and the p95 of batch
means, including the historical 395 → 1,570 ns result for operand storage.
[Live grants and startup costs](second-poll/grants.md) ·
[Individual calls and batch means](second-poll/tails.md)

Earlier comparisons isolate changes to operation lookup, preflight and
argument storage.
[Before/after comparison of compiled operation lookup](session-log.md#frozen-operation-lookup-2026-12-03) ·
[Named argument validation during two Effects](session-log.md#named-argument-validation-2026-12-07) ·
[Zero and one argument Effect timings](session-log.md#zero-and-one-argument-effects-2026-12-07) ·
[Continuation restoration and next Effect preparation](second-poll/README.md) ·
[Signature construction, operand evaluation and request ownership](second-poll/README.md#inside-request-preparation) ·
[Evaluating and storing a single operand](second-poll/operand.md)

## Registered GUI publication

This suite measures the time an application spends running and checking a
registered GUI task. Rust embeds the reference VM. Node and C# serve the GUI
protocol from their own processes and start a fresh reference worker for each
task. All three applications use in-memory controls and run the same Lese source.
[Workload and fault definitions](../fixtures/registered-gui/README.md)

To measure worker launch, protocol round trips, GUI handlers, Lese
compilation and VM execution for Node and C#, run this benchmark with
`--worker-phases`. [Worker phase timings](worker-phases.md) ·
[Paired transport measurements](worker-phases.md#paired-protocol-measurements-2026-12-02)

The [registered gateway benchmark](worker-phases.md#registered-gateway-size-checks-2026-12-03)
compares individual in-process exchanges with ordinary Node and C# suite times.
The [worker request encoder comparison](worker-phases.md#outgoing-request-frames-2026-12-03)
measures encoding one frame and running both Consumers with each worker build.
The [C# startup comparison](dotnet-startup.md) measures synchronous process
creation and the subsequent wait for readiness under two pinned .NET runtimes.

The [Node decoder comparison](node-worker-decoding.md) measures frame decoding,
the same 15 cases against one fixed worker, and the combined SDK and gateway changes.

The [article worker benchmark](worker-phases.md#fresh-control-observations-and-article-publication-2026-12-07)
runs the independent Node Consumer's 12-Effect publication through the Release
worker. It measures a first submission and repeat submissions on the same host,
with a fresh discovery process and a fresh execution process each time.

To isolate the cost of authoring the article's catalog, run both input forms
against the same worker. The first record includes catalog module loading time.
All records check the emitted bytes against the independent Rust fixture.

```sh
node benchmarks/article-catalog.mjs packages/javascript/dist/index.js target/release/leselang-agent-worker 6 wire
node benchmarks/article-catalog.mjs packages/javascript/dist/index.js target/release/leselang-agent-worker 6 object
```

Both article benchmarks accept `--consumer-dir DIR` to load
`multi-input-catalog.mjs` and `multi-input-application.mjs` from the source
revision paired with the supplied SDK.
[First and repeat publication measurements](../docs/acceptance/javascript.md#2026-12-07--repeated-article-catalog-discovery)

### JavaScript registered-host report verification

Build the JavaScript SDK and run the in-process benchmark from the repository root.
To compare two builds, pass the paths to both compiled SDK entry points. Keep each
entry beside its own compiled module tree.

```sh
npm --prefix packages/javascript run build
node benchmarks/registered-host-report.mjs
node benchmarks/registered-host-report.mjs BASELINE/dist/index.js CURRENT/dist/index.js
```

Each timed run calls `execute` and `verifyDetailed` for the article publication
task with 4 or 48 controls. An in-memory transport switches the application to
the published state and returns a prebuilt JSON report. The harness checks the
exact report, successful verification, one submission and two application reads.
A separate check changes the application after execution and expects verification
to reject the stale report. Catalog discovery, report construction, VM execution,
worker startup and IPC are outside the timed interval.

After 64 warm-up runs per build and size, the harness alternates inventory order
and build order across 16 rounds of 24 runs. Each output line includes the raw
batch means in nanoseconds per run and their median. Compare the same inventory
size across builds on an idle machine.
[December 7 measurements and readback checks](../docs/acceptance/javascript.md#2026-12-07--single-pass-registered-report-verification)

For the cost of one application snapshot, run the same comparison with
`--snapshots`. This mode calls the SDK's internal snapshot function on the
4- and 48-control published inventories. It checks canonical key and row order,
that the input retains its original contents and order, and that a later edit
produces new evidence. These checks run outside the timed loop. Rows include
`snapshot_bytes` and nanoseconds per snapshot.

```sh
node benchmarks/registered-host-report.mjs --snapshots BASELINE/dist/index.js CURRENT/dist/index.js
```

[Snapshot and host timings](../docs/acceptance/javascript.md#2026-12-07--registered-control-snapshots)

Use `--read-report` to time the SDK's bounded report decoder on the same 4- and
48-control reports. The `accepted` case uses the original publication report.
The `rejected` case adds a 4,097-byte metadata field before both inventories.
The harness checks every decoded field and integer type, or the expected
rejection, after each timed batch. Output includes the outcome, report size and
per-round mean nanoseconds per read.

```sh
node benchmarks/registered-host-report.mjs --read-report BASELINE/dist/index.js CURRENT/dist/index.js
```

[Report decoding timings and independent readback](../docs/acceptance/javascript.md#2026-12-07--bounded-report-decoding)

Use `--verify-report` to time the article task's semantic checks on freshly
decoded reports. The `accepted` case checks all six predicates. In the
`ambiguous` case the first two rows of the reported after-state both identify
the title control. The harness checks the exact failing predicate and verifies
that the application published once. JSON decoding, setup and result assertions
are outside the timed interval. Run each build in a separate Node process and
alternate their order across pairs to reproduce the recorded comparison.

```sh
node benchmarks/registered-host-report.mjs --verify-report BASELINE/dist/index.js
node benchmarks/registered-host-report.mjs --verify-report CURRENT/dist/index.js
```

[Selector and full host measurements](../docs/acceptance/javascript.md#2026-12-07--unique-control-selection-in-report-verification)

Use `--report-observations` to measure the cost of turning a decoded report's
before and after control lists into a pair of canonical snapshots. Each run
gets a freshly decoded report. The harness compares both snapshots against
the expected application state and checks that the decoded report still has
its original row order and integer values. Decoding and assertions run outside
the timer. For paired measurements, pass one build per process and alternate
which build goes first.

```sh
node benchmarks/registered-host-report.mjs --report-observations BASELINE/dist/index.js
node benchmarks/registered-host-report.mjs --report-observations CURRENT/dist/index.js
```

[Report snapshot and full host measurements](../docs/acceptance/javascript.md#2026-12-07--control-snapshots-from-decoded-reports)

Use `--application-observe` to time the public
`createRegisteredApplication().observe()` call with the same 4 or 48
controls. Each call reads every declared control and returns new records
in declaration order. After each batch the harness checks the reader counts
and published values, edits the returned rows and checks the application state.
The existing `--snapshots` mode times canonical serialization of rows already
provided by an application.

```sh
node benchmarks/registered-host-report.mjs --application-observe BASELINE/dist/index.js
node benchmarks/registered-host-report.mjs --application-observe CURRENT/dist/index.js
```

Use `--application-direct` to pass the registered application to the host
as returned by the SDK. Use `--application-host` for the existing comparison
with a custom `observe()` wrapper that counts independent reads.
The in-memory transport publishes the prepared state and returns the report.
Both modes check one submission and three reads of every control per run,
including the read during Bridge registration. Both check that a later
application edit invalidates the report. The wrapper also checks its own
two calls per run.

```sh
node benchmarks/registered-host-report.mjs --application-direct BASELINE/dist/index.js
node benchmarks/registered-host-report.mjs --application-direct CURRENT/dist/index.js
node benchmarks/registered-host-report.mjs --application-host BASELINE/dist/index.js
node benchmarks/registered-host-report.mjs --application-host CURRENT/dist/index.js
```

[Direct, wrapped and public readback timings](../docs/acceptance/javascript.md#registered-application-readback-costs)
· [Original readback measurements](../docs/acceptance/javascript.md#2026-12-07--independent-application-readback)

### JavaScript semantic task preparation

Compare two compiled SDKs on the v3 article publication task. The `first`
case prepares the task once on each freshly admitted catalog. The `repeat`
case reuses a catalog where that task was already prepared. Catalog admission,
creating arguments and checking results are outside the timer. Each call gets
different input text. After the batch, the harness edits the caller's objects
and checks each plan's owned inputs, exact source against the Rust-checked
golden, 12 expected Effects and six predicate identifiers.

```sh
node benchmarks/semantic-prepare.mjs BASELINE/dist/index.js CURRENT/dist/index.js
```

Each build and mode gets two warm-up batches and 16 measured batches of 32
preparations. Mode and build order alternate. Output gives raw batch means and
their median in nanoseconds per preparation.
[Preparation and host timings](../docs/acceptance/javascript.md#2026-12-07--preparing-a-semantic-task-for-repeated-execution)

### End-to-end Consumer suite

Attribute a speedup to the layer measured. For a compiler or VM change, time
the same Lese program with the same catalog, grants and Fuel budget, then
check the Effect sequence and application readback. Worker launch, pipe
round trips and shutdown measure the chosen binding. Report a faster .NET
worker launch under that binding and use the compile and VM intervals to
track changes to the shared evaluator.

Run the suite from the repository root with the pinned Cargo and npm
dependencies and the .NET 10 SDK installed.

```sh
sh scripts/check.sh benchmark-registered-gui
```

The command builds optimized Rust binaries, the JavaScript SDK and the Release
C# Consumer before starting the clocks. To try the workflow quickly, append
`--warmup 0 --samples 2`. Once the artifacts are built, running
`node benchmarks/registered-gui.mjs` directly repeats the measurements.
[Dependency setup](../docs/testing.md)

### What each duration covers

| Metric | Start and end |
| --- | --- |
| `suite_process_ns` | The driver starts one Consumer process and waits for it to exit. Includes runtime startup, fixture loading, all 15 cases, verification and output. |
| `primary_ns` | The Consumer starts the primary publication task and waits for a terminal result, failure or cancellation. Includes compilation and execution. Node and C# also start, communicate with and close a worker. |
| `request_span_ns` | From entry to the first primary GUI request callback to entry to the last, on the Consumer clock. Includes intervening VM work, request processing and any IPC. The final callback's work falls after the endpoint. |
| `readback_ns` | Two successive read-only tasks, including setup, execution and checking the individual reads. Each gets a fresh session on the same application. Node and C# start two new workers. |

Each round runs the three Consumers sequentially. Each Consumer starts a new
process for the suite and creates a fresh article for each case. The driver
rotates both the host order and the first case by one place each round. The
three warm-up rounds are checked and discarded. Over the 30 measured rounds
each case occupies each of the 15 positions twice, and each host starts ten
rounds. Consequently the results include runtime initialization and normal
diagnostic output in the proportions present in this workflow. File caches
can stay warm across processes. The first invocation in each process can
still incur startup and JIT costs.

A timing counts only after the primary report, request sequence, actual
commits and two independent reads agree with the shared fixture. A rejection
or cancellation is a valid sample when it matches the case. A missing record
or an unexpected outcome fails the run. The suite uses one monotonic clock
per measured interval. The request span is nested inside the primary
duration. Failure cases can reach different numbers of requests, so compare
the same case and metric between runs.

### Results and comparisons

The command prints a new `target/benchmarks/registered-gui.*` directory.
`samples.ndjson` holds one row per measured round and Consumer, in execution
order, with integer nanoseconds for all 15 cases. `summary.json` contains
the median, nearest-rank p95, run configuration, machine and runtime versions,
Git revision and dirty flag, and SHA-256 fingerprints for the inputs, measured
artifacts and raw samples. For C#, the recorded files include the apphost,
Consumer and Operations assemblies, dependency manifest and runtime configuration.
For an even sample count, the median is the mean
of the middle pair. Runs with fewer than 20 samples leave p95 null.

Use the comparison command with two summaries produced with the same
workload, configuration and environment.

```sh
node benchmarks/compare-registered-gui.mjs BASELINE.json CURRENT.json
```

The comparison prints the p50 values in nanoseconds, their signed difference
and the ratio of current to baseline. Values above 1 mean the new run took
longer. Keep raw samples when investigating a change, and repeat the suite on
the same machine to estimate local variation.

### First baseline, 2026-11-27

Two consecutive runs on an 8-core Apple M2 with 16 GiB of memory used macOS
27.0.1 arm64, Rust 1.98.0, Node 24.6.0 and .NET 10.0.5 (SDK 10.0.201).
Each run measured 30 rounds after three warm-ups. The builds used the local
working tree at `1880bb0` with uncommitted changes. The saved summary includes
the artifact fingerprints for this build.

| Consumer | Publish primary p50 / p95 (ms) | Publish request span p50 (ms) | Two readbacks p50 (ms) | 15-case suite p50 (ms) | Repeat suite p50 (ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Embedded Rust | 0.312 / 0.482 | 0.172 | 0.137 | 8.62 | 8.75 |
| Node with worker | 4.21 / 9.66 | 1.68 | 6.29 | 203.68 | 205.48 |
| C# with worker | 20.49 / 44.68 | 2.70 | 34.73 | 908.05 | 899.01 |

The whole-suite medians moved by at most 1.5% on the repeat. Individual
cases varied more. For example, the C# publish median was 18.21 ms on the
second run. The publish case verifies one edit and one click after nine
Effects; the two subsequent reads use separate sessions.
[Baseline summary](baselines/2026-11-27-macos-arm64/summary.json)
· [Raw samples](baselines/2026-11-27-macos-arm64/samples.ndjson)
