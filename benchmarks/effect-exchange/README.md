# Timing a stock Effect across the worker boundary

Use the same generated Node inventory binding, stock ledger and verifier as
the [worker reuse comparison](../worker-reuse/README.md). The read calls
`stock.available` once. The reservation calls `stock.reserve` once and passes
the receipt to `stock.remaining`. Every invocation gets a new ledger. The
driver checks discovery, the exact outcome including Fuel and Effect counts,
and the final stock and reservations outside the invocation timer.

## Run or replay

Use the [repository prerequisites](../../scripts/README.md). From the root,
let each command finish before starting the next.

```sh
sh scripts/check.sh benchmark-effect-exchange
node benchmarks/effect-exchange/run.mjs --reverse
```

The first command builds the SDK and a Release worker in
`target/benchmarks/exchange-build/` with the Cargo feature `bench-exchange`,
runs the focused tests and measures a forward trial. The second starts a
fresh Node process and reverses the initial ordering. Each prints its own
`target/benchmarks/effect-exchange.*` directory. To replay the
[archived trials](../baselines/2026-12-13-macos-arm64/effect-exchange/)
using Node alone, run

```sh
base=benchmarks/baselines/2026-12-13-macos-arm64/effect-exchange
node benchmarks/effect-exchange/run.mjs --verify "$base/trial" "$base/reverse"
node --test --test-name-pattern='Effect exchange' scripts/qualification/portable-costs.test.mjs
```

The verifier checks the compressed and uncompressed SHA-256 digests and
recomputes every summary from the ordered samples. Pooling checks machine
and artifact identity and refuses repeated samples. See the
[measurements](../../docs/acceptance/agents.md#2026-12-13--inventory-effect-round-trips)
for the observed costs and limits of this comparison.

## Pairing and timing

Each task uses sequential v1 (compile every time) and v2 (reuse the last
compiled program). Alternate versions by blocks of 64 invocations. Within
each version, alternate which of two independent workers runs first on
each pair. Both workers run the same binary with the same wire protocol.
Only the measured worker receives `--bench-exchange`. Its Node peer also
enables private clock marks and wraps the synchronous stock methods.
Each trial discards 128 warmup pairs and keeps 1,024 per version and task,
including the first invocation of every worker. Both workers retire after
64 calls. The driver checks the launch schedule and actual compilation
status on both arms, then waits for both exits.

`plain_ns` and `probe_ns` time the full verified invocation. The change
column gives the median of `100 × (probe_ns − plain_ns) / plain_ns` across
pairs. This estimates the incremental cost of enabling the clocks in this
build. Both arms capture the same stdout frames. The driver parses the
terminal frame after each timed invocation.

`exchange_ns` runs from entry to the Rust stdio exchange through the final
liveness check after receiving a correlated reply. Worker startup,
compilation, VM execution outside this call, gateway conversions and budget
serialization outside the transport, the final report and the application
verifier are outside this interval.

| Part of one exchange | Boundary |
| --- | --- |
| JSON | Rust request encoding with line terminator and limit check, Node strict UTF-8 and JSON request decoding, Node reply encoding into a byte buffer, Rust strict reply parsing |
| Transport | Rust outbound handoff, the round trip through the pipes, then Rust inbound handoff |
| Host handling | Node dispatch through reply validation, up to the start of reply encoding. Includes authorization, generated binding, callback, promise continuations and receipt handling |
| Other | Remaining worker and Node intervals, including challenge creation, request checks, correlation and liveness |

The worker times the interval from the writer starting its write to the
reader having the complete reply bytes. Subtract the Node interval from
the start of request decoding to immediately before the reply write.
The remainder (`pipe_ns`) includes pipe I/O in both directions, buffering,
line assembly, event loop delay and scheduling. It cannot isolate kernel
time or one-way latency. The outbound interval starts after encoding and
ends at the writer. The inbound interval starts when the reader hands off
the validated reply and ends when the VM thread receives it. These
intervals include queueing and wakeups. The clocks have independent origins.
Only durations are subtracted.

`application_ns` is the synchronous stock method inside host handling. Its
short interval includes the wrapper call and clock cost. The remaining
`dispatch_ns` includes all other work in that category. Detailed columns
are subdivisions of the four rows above. Adding them again would count
the same time twice.

The worker emits only ordered start and request numbers and durations
to stderr at successful retirement. Node joins by process, start and
request, checking method order and nested intervals. The archive retains
durations, ordinals, pairing and compilation information. It omits frames,
arguments, results, challenges and raw clock readings.

For each task, sum the exchange durations within each invocation before
computing p50 and nearest-rank p95. For a phase share, divide accumulated
phase time by accumulated exchange time across all measured invocations.
`by_operation` gives each Effect separately in `summary.json`. No timing
threshold determines test success.
