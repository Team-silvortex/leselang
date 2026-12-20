# Inventory binding costs

The application offers two tasks. `read_stock` reads the available balance
in one Effect. `reserve_stock` reserves “Spare parts” and passes the ticket
to a balance lookup in the second Effect. The comparison changes the code
that connects those operations to the stock methods. The application,
descriptor, task layer, permissions, VM and verifier stay the same within
each host.

## Reproduce

Install the [pinned dependencies](../../docs/testing.md) for the Rust SDK,
independent Consumer, registered worker, JavaScript SDK and Node Consumer.
Run from the repository root with other builds and benchmarks idle.

```sh
sh scripts/check.sh benchmark-inventory
node benchmarks/inventory/run.mjs
```

The first command builds the optimized Rust example and worker and builds
the SDK. The second starts a new measurement process with the same artifacts.
Both call the test-only Rust expansion probe via Cargo. Each run creates
a new directory under `target/benchmarks` containing `summary.json` and
`samples.json.br`. The latter holds the complete JSON sample set compressed
with Brotli. The summary includes the checkout, local-change flag, toolchains,
artifact hashes, configuration, p50, p95 and paired deltas.

Verify the saved samples with Node alone. This checks both digests, sample
counts, execution order, timing bounds and all recalculated statistics.

```sh
base=benchmarks/baselines/2026-12-13-macos-arm64/inventory-bindings
node benchmarks/inventory/run.mjs --verify "$base/trial"
node benchmarks/inventory/run.mjs --verify "$base/repeat"
```

## Compare two fresh workers

Set `BEFORE` and `AFTER` to different Release builds. Use the same SDK and
generated bindings for both. In each run the harness alternates which
executable goes first for each task. Swap the arguments to balance the
starting order, then repeat both runs.

```sh
npm run build --prefix packages/javascript
for round in 1 2; do
  node benchmarks/inventory/run.mjs --compare-workers "$BEFORE" "$AFTER"
  node benchmarks/inventory/run.mjs --compare-workers "$AFTER" "$BEFORE"
done
```

Each run warms up 32 pairs per task and records 256. One pair uses four
processes with separate stock ledgers. Time both ordinary invocations
first, then replay both programs with profiling enabled. The ordinary
`invoke_ns` includes verification. Only the replay requests a readiness
frame. Compute `ready_wait_ns` as `startup_ns - spawn_call_ns` on each
replay before taking percentiles. It includes scheduling and handling the
response in Node. Its value cannot be subtracted from the ordinary call.
For the same two builds with process reuse, follow the [sequential comparison](../worker-reuse/README.md#compare-two-worker-builds).

Use `--verify DIRECTORY` on any single result. To check [both archived sets](../../docs/acceptance/agents.md#2026-12-20--bounded-local-worker-output)
and the [path controls](../../docs/acceptance/agents.md#controlling-the-executable-paths)
offline, including reversed order, worker hashes, shared inputs and
process rotations, run this from the root.

```sh
node --test --test-name-pattern='local worker output' scripts/qualification/portable-costs.test.mjs
```

## What a pair checks

The [Rust harness](../../consumer/examples/inventory_bindings/main.rs) compares
a handwritten `MappedHost::dispatch` with the implementation emitted by
`#[lese_host]`. Both use the same `Stock` and `TaskHost`. The
[Node harness](typescript.mjs) compares handwritten registry handlers with
the [generated ones](../../consumer/javascript/agent/generated/bindings.mjs).
Both use `createNodeTaskHost`, the same TypeScript class and a real worker.
Both use `createCommitOnlyRegistry` and reserve stock through `context.commit`.
This keeps cancellation handling identical during ordinary invocation.
The generated binder captures
the three methods at registration. The manual closures look them up at
invocation. The application methods stay unchanged throughout the experiment.

Each invocation gets a fresh ledger and the grants, arguments and expected
outcome from the [direct task fixture](../../fixtures/application-operations/direct-task-outcomes.json).
A read leaves 9,007,199,254,740,999 units, no reservations and 9,998 Fuel.
A reservation must leave 9,007,199,254,740,998 units, exactly one row for
ticket 9,007,199,254,740,993 and the requested item, and 9,988 Fuel.
A mismatch fails the run. There is no retry.

Each run discards 20 warmup pairs and retains 100 pairs per task and host.
The first binding alternates on every pair and starts in opposite order for
the two tasks. A Rust observation is the mean of 100 repetitions. A Node
invocation is one call with a fresh worker. The p95 is the nearest rank
over 100 observations, so the Rust tail describes batch means. The paired
change is the median of `100 × (generated − manual) / manual` across pairs.
The two columns of independent medians can move in a different direction.

## Timer boundaries

- **Generation** is a separate, in-process sample per mapper. The
  [Rust probe](../../packages/rust/macros/src/tests.rs) starts with tokens,
  parses the annotated implementation and expands the macro. The
  [TypeScript probe](build.mjs) starts with source text and emits the
  interface, catalog and hashed binding. It checks all three against the
  shipped bytes. Rust checks the emitted documents against the stock contract.
  Both exclude process launch, I/O, compiler backend, imports and artifact
  checks. The generated JS module's import-time file and digest checks are
  outside setup. A handwritten binding needs no mapper.
- **Setup** on Rust includes registration and compiling both task programs.
  A separate `compile_ns` probe compiles those two prepared sources with
  matching signatures and grants. Both binding arms use this same control.
  On Node, setup includes the registry, descriptor preparation and task host.
  Each request starts a worker that compiles only the requested program.
- **Discovery** retrieves the local catalog and selects a task by ID.
  **Invocation** starts after selection and ends after verifying the outcome.
  Rust reuses the bound host, resets its ledger outside the clock and drives
  `poll → authorize → dispatch → accept` explicitly. Node times the ordinary
  `invoke` call. `verify_ns` is nested inside invocation and times Rust's
  evidence check or Node's application callback. Final fixture comparisons
  in Node and host disposal are outside the clock.
- **Worker diagnostics** replay each prepared program separately on a fresh
  ledger through `executeProfiled` and `verify`. This isolates the optional
  ready handshake from ordinary task invocation and bypasses the high-level
  task wrapper. Wrapping `dispatch` to time the registry makes the host
  supply timed cancellation signals to the wrapper on both sides. Ordinary
  invocations pass each registry directly and skip those per-Effect signals.
  The probe checks accepted Effects, operation order, result,
  Fuel and ledger again. Startup includes spawn. Exchange includes the handler,
  which contains registry dispatch. The worker wall clock includes transport
  and unassigned time. `probe_verify_ns` covers the subsequent host check.
  Never add these samples to the ordinary invocation.
- **Registration control** runs last, using the same balanced order. Each
  `registry_batch_ns` sample times 250 consecutive registry constructions on
  an untouched stock instance, divided by 250. This separates repeated
  registration from the single registration made between worker calls.

## Observations on 2026-12-13

Apple M2, macOS 27.0.1 arm64, rustc 1.98.0, Node 24.6.0, TypeScript 5.9.3.
See the [acceptance record](../../docs/acceptance/README.md#2026-12-13--inventory-binding-costs),
[trial](../baselines/2026-12-13-macos-arm64/inventory-bindings/trial/summary.json)
and [repeat](../baselines/2026-12-13-macos-arm64/inventory-bindings/repeat/summary.json).
These archived runs predate the 0.4.6 registry change. Both Node bindings
used the full handler context then. Compare bindings within each run.

| Host and task | Run | Manual p50 / p95 | Generated p50 / p95 | Paired change | Generated faster |
| --- | --- | ---: | ---: | ---: | ---: |
| Rust read, ns | Trial | 365.65 / 429.15 | 365.82 / 398.77 | +0.02% | 49/100 |
| Rust read, ns | Repeat | 382.07 / 402.94 | 382.52 / 397.55 | +0.27% | 46/100 |
| Rust reserve, ns | Trial | 1468.14 / 1660.81 | 1506.42 / 1622.54 | −0.17% | 55/100 |
| Rust reserve, ns | Repeat | 1528.93 / 1599.99 | 1541.23 / 1652.11 | +0.54% | 35/100 |
| Node read, ms | Trial | 2.336 / 2.663 | 2.329 / 2.619 | −0.50% | 54/100 |
| Node read, ms | Repeat | 2.342 / 2.548 | 2.318 / 2.494 | +0.03% | 50/100 |
| Node reserve, ms | Trial | 2.483 / 2.804 | 2.455 / 2.719 | −0.61% | 54/100 |
| Node reserve, ms | Repeat | 2.440 / 2.658 | 2.441 / 2.748 | +0.41% | 45/100 |

All eight median paired changes were within 0.61% of zero. Order mattered.
In the repeat, Node reads showed −1.60% for manual-first pairs and +1.35%
for generated-first pairs. These samples give little reason to change either
dispatcher. They do not establish a general bound on any application.

| Mapper or generated-host phase | Trial p50 | Repeat p50 |
| --- | ---: | ---: |
| Rust generation, both tasks | 355.3 µs | 330.0 µs |
| TypeScript generation, both tasks | 235.3 µs | 221.3 µs |
| Rust setup, reserve cohort | 10.82 µs | 11.24 µs |
| Rust compile control, both programs | 5.58 µs | 5.80 µs |
| Node setup, reserve cohort | 71.9 µs | 70.4 µs |
| Node worker startup, reserve | 1.776 ms | 1.782 ms |
| Worker compile, reserve | 41.5 µs | 41.6 µs |
| Worker VM local, reserve | 17.9 µs | 18.1 µs |
| Worker exchange, reserve | 157.7 µs | 154.7 µs |
| Registry dispatch inside exchange, reserve | 16.8 µs | 16.2 µs |
| Worker shutdown, reserve | 277.5 µs | 279.8 µs |
| Application verification inside ordinary Node reserve | 2.52 µs | 2.46 µs |

**Where the cost went.** Reusing a Rust host avoids binding and compiling
again. With generated Node bindings, the per-sample median of
`(startup_ns + shutdown_ns) / worker_ns` was 91.2–91.3% for reads and
87.7–87.8% for reservations. The [sequential worker trial](../worker-reuse/README.md)
measures how much of this cost can be removed while retaining fresh authority,
receipts and VM state for each call.

The clearest binding-specific difference was Node registry construction.
The generated registry took 0.71–1.08 µs more per single registration across
the four cohorts (median paired differences). In the 250-registration control
the gap dropped to 15–57 ns per registry. That sensitivity to surrounding
work makes it unsafe to attribute the entire difference to method capture.
Hoisting registration out of repeated calls is the practical first step.
