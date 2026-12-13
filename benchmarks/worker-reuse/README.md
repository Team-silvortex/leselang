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

## What the timer includes

Each pair runs the same task twice, once per mode, alternating which
goes first. Each invocation starts with a new in-memory ledger. Timing
starts at `invoke` and ends with the verified outcome, including compilation,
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

For each task, discard 20 warmup pairs before measuring two series.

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
