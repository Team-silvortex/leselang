# Sequential worker costs

How much time does a Node application save by keeping its Rust evaluator
alive between calls? This comparison holds the generated [inventory binding](../../consumer/javascript/agent/generated/bindings.mjs)
and stock methods fixed. The [earlier comparison](../inventory/README.md)
varied the binding while keeping the worker lifetime fixed.

## Reproduce

Use the [pinned dependencies](../../docs/testing.md) for the registered
worker, JavaScript SDK and Node Consumer. From the repository root, run
these commands with other builds and measurements idle.

```sh
sh scripts/check.sh benchmark-worker-reuse
node benchmarks/worker-reuse/run.mjs
```

The first command builds a Release worker and the SDK and measures both
modes. The second repeats the measurement with those artifacts in a new
Node process. Each run saves its own directory under `target/benchmarks/`.
Each `summary.json` records the toolchain, local changes, artifact and
fixture digests, process counts and timings. Verify the two archived runs
with Node alone.

```sh
base=benchmarks/baselines/2026-12-13-macos-arm64/worker-reuse
node benchmarks/worker-reuse/run.mjs --verify "$base/trial"
node benchmarks/worker-reuse/run.mjs --verify "$base/repeat"
```

The verifier checks the compressed and decompressed sample digests,
pair count, order, spawn counts, positive integer nanoseconds and the
summary recalculated from `samples.json.br`.

## Compare two worker builds

Use two local Release executables built with the same toolchain and
features. Set `BEFORE` and `AFTER` to their paths. Build the JavaScript SDK
once and keep it unchanged. Repeat the four Node commands once to obtain
four trials per mode.

```sh
npm run build --prefix packages/javascript
node benchmarks/worker-reuse/run.mjs --compare-workers "$BEFORE" "$AFTER"
node benchmarks/worker-reuse/run.mjs --compare-workers "$BEFORE" "$AFTER" --sequential-v2
node benchmarks/worker-reuse/run.mjs --compare-workers "$AFTER" "$BEFORE"
node benchmarks/worker-reuse/run.mjs --compare-workers "$AFTER" "$BEFORE" --sequential-v2
```

Each pair uses the same generated binding and local SDK with a separate
host per executable. After 128 warmup pairs per task, the driver retains
1,024 pairs, alternating the first worker within each lifetime. Both workers launch on
the same 16 pairs. In v2, the driver also checks the compilation status in
every report from both processes. The summary identifies both binaries
and the compiled SDK by SHA-256.

When comparing distinct worker paths, the first read warmup pair closes
both children before the remaining 127 pairs. On macOS, the
[first launch of a copied executable](../../docs/acceptance/javascript.md#2026-12-30--worker-launch-to-the-first-effect)
can take longer than the other worker's one-second idle lease. Timed
samples still require a launch on exactly the same 16 pairs. Track first
use after installation separately from a restart of an installed file.

With simple alternation, 64 calls always put the same worker first at
launch. New SDK and worker comparisons use `order: "lifetime-abba"`.
For reads, the first worker at launch follows A, B, B, A across four
lifetimes. Reservations start with B, A, A, B. Each worker goes first
eight times in every slot of the 16 lifetimes. Compare both launch
positions with identical builds too. The first launch can overlap the
previous child's close event. A fresh process per call with exit awaited
measures a different workload.

Each directory labels the first path `before`. To pool the
[archived handoff trials](../../docs/acceptance/agents.md#2026-12-13--worker-write-confirmation),
put the original binary back in the denominator for the reversed runs.
The offline check does this for all calls and for calls that reused a process.

```sh
node --test --test-name-pattern='worker handoff' scripts/qualification/portable-costs.test.mjs
```

### Check whether a p95 change repeats

The [tail analysis](../../docs/acceptance/agents.md#2026-12-13--inventory-tail-latency)
keeps each comparison separate. Replay the original handoff trial, the
same binaries measured again, the frame optimization and both changes together.

```sh
base=benchmarks/baselines/2026-12-13-macos-arm64
node benchmarks/worker-reuse/tail.mjs --resamples 10000 \
  "$base/worker-handoff" "$base/worker-tail/recheck" \
  "$base/worker-tail/framing" "$base/worker-tail/combined"
```

For a new run, collect the eight directories from the commands above
under one root. Name each directory `v1-` or `v2-` followed by `trial`,
`reverse`, `repeat` or `reverse-repeat`. Both reversed runs take the
candidate executable first. The tool checks the ordered calls, worker
digests, SDK, fixtures, machine and driver identity before pooling.
Older runs without `order` still replay on their own. The tool refuses
to mix orders. With balanced lifetimes, each task's `lifecycle` shows
launch (call 1), first reuse (2), steady calls (3–63) and retirement
(64) separately. Each group includes p95 by first caller. The main
`reused` group continues to cover calls 2–64.

For a balanced run, `lifetime_sums` ranks the 64 invocation sums per
arm (16 workers in each of four trials). Its `p95_phases_ns` shows how
the **same worker** spent those 64 calls at that arm's p95. In a tie it
uses the first matching worker in trial order. The two arms can reach
p95 in different pairs. Adding separate phase percentiles would mix
workers. The sum includes starting the process and the work done before
call 64 returns. It excludes gaps between calls and the subsequent
wait for child exit and pipe closure.

For an installed SDK comparison, keep one Release worker and use
[`--compare-sdk`](#compare-two-installed-sdk-builds) with the same directory
layout and package order. Add `--sequential-v2` for each v2 run. Leave
request timing off. The analysis detects the comparison type and rejects
a mix of SDK and worker trials. The [Effect retirement](../../docs/acceptance/agents.md#2026-12-13--node-effect-retirement)
and [report processing](../../docs/acceptance/agents.md#2026-12-13--node-report-processing)
comparisons each have two independent sets. Replay them separately.

```sh
for trial in node-retirement node-report; do
  base=benchmarks/baselines/2026-12-13-macos-arm64/$trial
  node benchmarks/worker-reuse/tail.mjs --resamples 10000 "$base/installed" "$base/repeat"
done
```

Each bootstrap draw takes 16 matched process lifetimes with replacement
from each run. Keep both workers and their 64 calls together. For the
warm view drop the first call of every lifetime. Compute each arm's
nearest-rank p95 and subtract the baseline from the candidate. The
reported range spans the 2.5th to 97.5th percentiles of these differences
with a fixed seed. It describes sensitivity to the observed lifetimes.
Shared machine conditions can persist across multiple lifetimes.

### Trace a shift in the pooled p95

Use `--split-order` to combine **matching** roots into one diagnostic.
It checks the same identities and rejects duplicated trials across roots.

```sh
base=benchmarks/baselines/2026-12-13-macos-arm64/node-retirement
node benchmarks/worker-reuse/tail.mjs --split-order "$base/installed" "$base/repeat"
```

For each task and mode, `pooled` covers calls 3–63. `forward` and
`reverse` split by the order of paths on the command line. Both put the
baseline in `before`. The first caller within each pair is a separate
variable, reported in the regular balanced analysis under `lifecycle`.
Each group recomputes its own p95. Averaging group p95s can give a
different answer from pooling the calls.

All counts use **one** threshold per task and mode, the pooled baseline
p95. `before_only`, `after_only` and `both` count pairs strictly above
it on the named sides. In input directory order, `sets` gives two rows
per directory, first `trial` with `reverse`, then `repeat` with
`reverse-repeat`. Compare `after_only - before_only` across rows to see
whether the excess is concentrated in one period. These counts alone
cannot identify a scheduling delay.

### Check worker rotation

In each task's `reused` result, `first_reuse` compares call 2 with call 4
and `rotation` compares call 64 with call 62. Each comparison stays within
one process and keeps the same arm first. For each build, `paired_delta_p50_ns`
is the median of the 64 individual differences (call minus reference).
`slower` counts positive differences. `at_or_above_p95` counts calls at or
above that build's pooled p95 for all 4,032 reused calls. Neither comparison
excludes calls from the original distributions or identifies the cause of
a delay. Call 64 retires the current worker. The next worker's launch
belongs to call 1 of the next lifetime and only enters the sustained view.

The v1 warm read analysis also reports p95 by first worker. For adjacent
calls, the tool reconstructs execution order, stops at rotation and counts
how often a call took at least 300 µs given the previous call's duration.
This threshold describes the original samples and has no effect on tests.
For time spent in each part of a call, use the
[invocation clocks](../effect-exchange/README.md#trace-the-whole-invocation).

### Measure cancellation on the same inventory calls

Build the ordinary Release worker and the Node SDK as above. Run the
following commands separately. The last three commands replay the
[archived trials](../../docs/acceptance/agents.md#2026-12-13--node-cancellation-costs).

```sh
node benchmarks/worker-reuse/abort.mjs
node benchmarks/worker-reuse/abort.mjs --reverse
base=benchmarks/baselines/2026-12-13-macos-arm64/node-abort
for run in trial reverse; do
  node benchmarks/worker-reuse/abort.mjs --verify "$base/diagnostic/$run"
done
node benchmarks/effect-exchange/run.mjs --verify "$base/gate/trial" "$base/gate/reverse"
node benchmarks/worker-reuse/tail.mjs --resamples 10000 "$base/installed" "$base/repeat"
```

The diagnostic runs in its own Node process. Its three hosts use a custom
dispatcher to collect the real per-Effect signals. They rotate the first
caller and reverse the order in the second run. Each discards 128 calls,
then keeps 1,024 per task and mode. The driver checks matched launches,
the exact stock ledger and verified result, a single retirement and the
identity of the reason delivered to every signal. It excludes the first
call of each 64-call lifetime from the timing summary.

The SDK prepares a fresh AbortError for each ordinary execution before
dispatch. The diagnostic temporarily wraps `AbortController.prototype.abort`
in its own process and restores it after measurement. To keep the historical
comparison, it replaces the prepared reason only for the measured retirement.
One arm times the native default call. Two arms construct a fresh DOMException
with the same name and message, then time `abort(reason)` separately.
One of those arms adds a one-shot counting listener to each Effect.
`listener_delta_ns` compares the two propagation intervals within each
triple and includes event delivery and listener removal. The split is an
estimate with a different stack and an extra clock read. It excludes the
SDK's earlier reason preparation. Use uninstrumented installed packages
to compare whole tasks. No exception, signal, stack, argument or result
is archived.

To check signal lifetime separately, build the SDK and the normal lean
worker for the Node Consumer, then run this opt-in diagnostic from the root.

```sh
node --expose-gc --test --test-name-pattern='closed review attempts release' consumer/javascript/tests/context-bound-tasks.test.mjs
```

The test runs 63 review reads and one completion, checks the board, closes
the host and waits out the worker's five-second request budget. Only then
does it request collections and inspect weak references to the 66 Effect
signals. This check depends on V8's garbage collector. Ordinary Consumer
tests and timed calls do not request collections.

The `gate` runs use the [invocation clocks](../effect-exchange/README.md#trace-the-whole-invocation)
on generated bindings without a custom dispatcher. The installed SDK
comparison uses neither diagnostic. Both packages load the same generated
binding. Its compatibility fallback uses the ordinary registry with older
SDKs.

## Compare compilation on repeated tasks

Build the current Release worker and SDK as above. Supply one trusted local
npm archive of that SDK. Both modes use the same offline installation, the
same inventory binding and separate hosts. The worker must support both
`--serve-operations=v1` and `--serve-operations=v2`.

```sh
pack_dir=$(mktemp -d)
archive=$(npm pack ./packages/javascript --offline --ignore-scripts --silent --pack-destination "$pack_dir")
node benchmarks/worker-reuse/run.mjs --compare-compilation "$pack_dir/$archive"
node benchmarks/worker-reuse/run.mjs --compare-compilation "$pack_dir/$archive" --reverse
```

For each task, the driver discards 128 warmup pairs and starts two new
hosts. Across 1,024 measured pairs, each mode starts a process on the
same 16 pairs. `sequential-v1` compiles on every call. The benchmark
requires `sequential-v2` to report `compiled` on every start and `reused`
on the 1,008 subsequent calls. The driver collects stdout chunks on both
arms and checks the terminal frames after timing. Only the compilation
status is archived alongside the timing and launch data.

Each pair alternates the first caller. The `--reverse` flag swaps the
initial order, including which mode launches first on each rotation.
Results always use v1 as the denominator for the median per-pair change,
`100 * (v2_ns - v1_ns) / v1_ns`. Compare the `sustained` p50 and p95
across all pairs with `reused` for pairs without a launch. Run
`node benchmarks/worker-reuse/run.mjs --verify DIRECTORY` on either
archive to recheck compilation status, rotation, order and statistics.
The [compiled program trial](../../docs/acceptance/agents.md#2026-12-13--compiled-program-reuse)
records four runs. Verify their raw pairs and print pooled results with
`node --test scripts/qualification/portable-costs.test.mjs`.

### Alternate tasks on one endpoint

Use the same local package and worker as above. Run once more in each
order for four trials per comparison. The [task switching trial](../../docs/acceptance/agents.md#2026-12-13--prepared-tasks-and-alternating-calls)
used both commands alongside `--compare-compilation`.

```sh
node benchmarks/worker-reuse/run.mjs --compare-alternating "$pack_dir/$archive"
node benchmarks/worker-reuse/run.mjs --compare-alternating "$pack_dir/$archive" --reverse
node --test --test-name-pattern='alternating and repeated' scripts/qualification/portable-costs.test.mjs
```

Each mode keeps one task host across 2,048 measured calls after a separate
warmup of 128 pairs per task. Every call selects the task's fixture grants,
starts with a fresh ledger and checks the verified result, Fuel and retained
reservations. The caller order alternates within each task. The reverse run
starts with a reservation, so each task pays for rotation in half the runs.

The archive stores the shared call position in `pair`. Both workers rotate
every 64 calls. The `reused` group excludes launches and can still have
zero program hits. Check `compilation` for the worker's actual decision.
An alternating v2 call must report `compiled` even when its worker is warm.

### Repeat a task before switching

Use `--burst N` to compare runs of 1–32 identical tasks on the same
endpoint. The two modes still receive independent calls. No requests
are batched on the wire. Both orders keep 1,024 calls per task, with
an equally short final run for each task when N does not divide 1,024.

```sh
for n in 1 2 3 4 5 8 16 32; do
  node benchmarks/worker-reuse/run.mjs --compare-alternating "$pack_dir/$archive" --burst "$n"
  node benchmarks/worker-reuse/run.mjs --compare-alternating "$pack_dir/$archive" --burst "$n" --reverse
done
```

Explicit bursts balance v1 and v2 first calls across 64-call lifetimes
in ABBA order. `--reverse` changes which task starts. For the switching
control, use `--burst 1` to keep this order. Omitting the option preserves
the earlier within-task alternation.

In `summary.json`, each task's `by_compilation` splits all pairs into
`launch`, `warm_compile` and `warm_hit` using the observed v2 report.
An empty group is `null`. A switch requires compilation. A restart in
the middle of a run also requires compilation, even for an unchanged
task. Try three calls to expose this boundary. Every invocation still
checks the selected grants, outcome, Fuel and independent stock ledger.

## Compare two installed SDK builds

Use two trusted local npm archives with `sequential-v1` support and the same
Release worker. Keep the SDK and Consumer dependencies from the setup above.
Each archive is installed offline in a separate temporary application.
The generated binding and the task host resolve the same package in that
application. The benchmark executes application code from both packages.

```sh
node benchmarks/worker-reuse/run.mjs --compare-sdk "$BEFORE_TGZ" "$AFTER_TGZ"
node benchmarks/worker-reuse/run.mjs --compare-sdk "$AFTER_TGZ" "$BEFORE_TGZ"
```

For each task the driver discards 128 warmup pairs, creates two fresh hosts
and [balances call order](#compare-two-worker-builds) for 1,024 pairs.
Both arms start a worker on
the same 16 pairs. The `sustained` numbers include these starts. The `reused`
numbers cover the other 1,008 pairs. The reported change is the median of
`100 * (after_ns - before_ns) / before_ns` across pairs. The command line
determines which package is `before` in each archive.

The [host validation trial](../../docs/acceptance/agents.md#2026-12-13--node-sdk-validation-costs)
keeps three runs and one reversed run. Recheck the individual archives or
recalculate the pooled results in the original package order without building
the worker.

```sh
base=benchmarks/baselines/2026-12-13-macos-arm64/bridge-cost
for run in trial repeat confirm reverse; do
  node benchmarks/worker-reuse/run.mjs --verify "$base/$run"
done
node --test scripts/qualification/portable-costs.test.mjs
```

## Compare strict Node decoding

Use two trusted SDK archives built with the private exchange timing hook.
Run the installed comparison twice for each package order. Leave timing
off for the full invocation and enable `--time-decode` for the individual
request frames. Both arms use the same ordinary Release worker. Add
`--sequential-v2` after the two paths to reuse compiled programs on both
arms. Each v2 terminal report must confirm the expected compilation
status, including after rotation.

```sh
node benchmarks/worker-reuse/run.mjs --compare-sdk "$BEFORE_TGZ" "$AFTER_TGZ"
node benchmarks/worker-reuse/run.mjs --compare-sdk "$BEFORE_TGZ" "$AFTER_TGZ" --time-decode
node benchmarks/worker-reuse/run.mjs --compare-sdk "$BEFORE_TGZ" "$AFTER_TGZ" --sequential-v2
node benchmarks/worker-reuse/run.mjs --compare-sdk "$BEFORE_TGZ" "$AFTER_TGZ" --sequential-v2 --time-decode
```

The `decode` summary uses the Node timestamps immediately before and after
`decodeWorkerJson` for each request. This includes fatal UTF-8 decoding
and strict JSON parsing. Frame assembly, request admission, dispatch and
the terminal report fall outside this interval. The raw rows preserve
one duration for a read and two ordered durations for a reservation.
The driver adds those two durations before computing the per-pair change.
It saves no request data. The flag requires the private hook in each
installed package and leaves the public SDK entry points unchanged.

See the [recorded comparison](../../docs/acceptance/agents.md#2026-12-13--strict-node-json-decoding).
Recompute the two clocks separately, normalizing the reversed pairs to
use the original SDK as the denominator, with
`node --test --test-name-pattern='strict JSON' scripts/qualification/portable-costs.test.mjs`.

## What the timer includes

Each pair runs the same task twice, once per mode, alternating which
goes first. Each invocation starts with a new in-memory ledger. Timing
starts at `invoke` and ends with the verified outcome, including any compilation,
all Effects, live grants, observation and application verification.
Registration, discovery, ledger reset, independent assertions and explicit
host disposal are outside the clock. The default call includes clean child
exit. The [sequential call](../../docs/operations-host-protocol.md#sequential-workers)
can return at the scoped report after verification. Closing its host after
the first call is outside that timing. The first-call difference therefore
includes a change in when the caller can continue.

The harness checks the discovered catalog, exact result, Fuel, Effect
count and retained ledger against the [direct task fixture](../../fixtures/application-operations/direct-task-outcomes.json).
`read_stock` leaves the ledger unchanged. `reserve_stock` writes one
reservation for “Spare parts” and reads the remaining balance using the
returned ticket. Node's child process diagnostics check every launch and
the actual worker command.

The default worker lifetime comparison discards 20 warmup pairs for
each task before measuring two series.

- **First call** uses a new host and a new worker on both sides for each of
  100 pairs. Node and the OS may already have warm caches.
- **Sustained** keeps a host per mode for 100 pairs. The default launches
  100 children. The sequential host launches two, on calls 1 and 65.
  The arithmetic mean includes those starts even when both fall above p95.
- **Reused** selects the 98 sustained pairs where the sequential call made
  no new process. These pairs are a subset of the sustained measurements.

## Observations on 2026-12-13

Apple M2, macOS 27.0.1 arm64, Rust 1.98.0 and Node 24.6.0. Each row gives
individual invocation latencies in milliseconds. The last column is the
median of the per-pair percentage changes relative to the default. See
[trial](../baselines/2026-12-13-macos-arm64/worker-reuse/trial/summary.json),
[repeat](../baselines/2026-12-13-macos-arm64/worker-reuse/repeat/summary.json)
and the [acceptance record](../../docs/acceptance/README.md#2026-12-13--sequential-scalar-workers).

| Task | Series | Run | Default p50 / p95 | Sequential p50 / p95 | Paired change |
| --- | --- | --- | ---: | ---: | ---: |
| Read | First call | Trial | 2.340 / 2.607 | 2.130 / 2.311 | −9.63% |
| Read | First call | Repeat | 2.361 / 2.716 | 2.100 / 2.342 | −10.60% |
| Read | Sustained | Trial | 2.348 / 2.684 | 0.264 / 0.323 | −88.79% |
| Read | Sustained | Repeat | 2.280 / 2.640 | 0.237 / 0.309 | −89.60% |
| Read | Reused | Trial | 2.348 / 2.684 | 0.263 / 0.318 | −88.80% |
| Read | Reused | Repeat | 2.280 / 2.682 | 0.237 / 0.306 | −89.64% |
| Reserve | First call | Trial | 2.436 / 2.780 | 2.199 / 2.474 | −9.96% |
| Reserve | First call | Repeat | 2.397 / 2.832 | 2.161 / 2.509 | −9.46% |
| Reserve | Sustained | Trial | 2.395 / 2.625 | 0.313 / 0.394 | −86.81% |
| Reserve | Sustained | Repeat | 2.312 / 2.525 | 0.304 / 0.364 | −87.08% |
| Reserve | Reused | Trial | 2.389 / 2.674 | 0.313 / 0.388 | −86.84% |
| Reserve | Reused | Repeat | 2.310 / 2.542 | 0.302 / 0.362 | −87.09% |

Including rotation, sequential calls averaged 0.307 and 0.292 ms for a
read, and 0.363 and 0.343 ms for a reservation. Most of the saving appears
on calls that skip process startup. Both modes compile the same source on
every call. These figures measure one Node host with local, inexpensive
operations. They give no latency estimate for GUI rendering, remote work,
other SDKs or the in-process Rust VM.
