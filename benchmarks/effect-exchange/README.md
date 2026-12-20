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

## Trace the whole invocation

After building the feature worker above, run each command separately.
Keep the feature build in its own target directory so the ordinary
worker remains available for uninstrumented comparisons.

```sh
node benchmarks/effect-exchange/run.mjs --invocations
node benchmarks/effect-exchange/run.mjs --invocations --reverse
base=benchmarks/baselines/2026-12-13-macos-arm64/node-report
for build in before after; do
  node benchmarks/effect-exchange/run.mjs --verify "$base/$build/trial" "$base/$build/reverse"
done
```

Only the instrumented arm uses the private `--bench-invocation` flag.
The worker emits durations and ordinals on stderr after successful
retirement. The Node driver observes the first stdin write of each
invocation and the last stdout chunk that completes its report. It
checks one start write and one reply per Effect. Both versions still
run ordinary SDK verification and the independent inventory checks.

The driver checks every sample, then excludes launches for the tail
breakdown. It ranks calls by total verified duration. The middle and
tail columns are means over ranks 49–51% and 94–96%, respectively,
using the same calls for every phase. The phase means add to the mean
for that band. The individual phase p95s need not add to the call p95.

| Aggregate | What the clock includes |
| --- | --- |
| `handoff_ns` | Reader to VM on start, VM to writer for each request, reader to VM for each reply, and VM to writer for the report. Includes queue operations, wakeups and any remaining wait for request flush. |
| `pipe_ns` | `envelope_pipe_ns` for start and report plus `effect_pipe_ns` for all Effects. Includes I/O, frame assembly, scheduling across processes and Node event-loop delay. |
| `start_decode_ns` | From a complete start record to its delivery to the VM queue. |
| `local_work_ns` | From VM receipt of start through report encoding, excluding all Effect exchanges. Includes admission, compilation or reuse and VM work. |
| `effect_work_ns` | Exchange time after subtracting handoffs and transport. Includes codec, validation and host work. |
| `pre_start_ns` | From entry to the task call until the start write. Includes process startup and the ready handshake on launches. |
| `post_report_ns` | From the final report chunk to the verified outcome, including retirement of the task's Effect signals. |

The probe records entry to each application observation on the same Node
clock as the call boundaries. These give four parts of the two aggregates.

| Part | Interval |
| --- | --- |
| `plan_ns` | Invocation to entry to the first observation |
| `start_ns` | First observation through preparation of the start frame, ending at entry to the write |
| `report_ns` | Final report chunk to entry to the second observation, including decoding, retirement and report checks |
| `verify_ns` | Second observation through application verification and final delivery |

Each row must satisfy `plan_ns + start_ns + wire_ns + report_ns + verify_ns == probe_ns`.
The ledger reset and assertions remain outside the timer. The private probe
adds nine timestamps inside `report_ns`. Each interval starts where the
previous one ends. The archive stores their durations and checks their sum
against `report_ns` for every call, including launches.

| Interval | Work through the end of the interval |
| --- | --- |
| `frame_ns` | From receipt of the last stdout chunk to entry to the frame decoder. Earlier chunks fall in `wire_ns`. |
| `envelope_decode_ns` | Decode UTF-8 and parse the outer JSON frame. |
| `envelope_check_ns` | Check the report envelope, correlation and size. |
| `detach_ns` | Finish the batch, flush any diagnostic decoder, clear timers and remove the cancellation listener. |
| `retire_ns` | Retire the Effect controller, including synchronous abort delivery. |
| `park_ns` | Return the worker to idle or retire it at rotation. |
| `resume_ns` | Resolve the transport promise and resume the operation host. |
| `report_decode_ns` | Check the host is open and parse the inner JSON report. |
| `report_check_ns` | Validate the typed result, Effect count and Fuel and freeze the report. |
| `verification_setup_ns` | Finish the execution and enter the second application observation. |

See the [report measurements](../../docs/acceptance/agents.md#2026-12-13--node-report-processing)
for the separate comparison with these clocks off. Replay each older format
on its own. The [retirement trials](../baselines/2026-12-13-macos-arm64/node-retirement/)
retain the four Node intervals without report detail. The
[earlier invocation samples](../baselines/2026-12-13-macos-arm64/worker-tail/diagnostic/)
use one combined `outside_wire_ns` column.

The outer transport estimate subtracts the worker interval from start
decode through the beginning of report output from Node's start-to-report
duration. Each Effect uses the inner subtraction described below. These
estimates use durations from each process. They cannot determine time
spent exclusively in the OS scheduler or kernel pipe implementation.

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

The worker times the interval from the start of the output write to the
reader having the complete reply bytes. For a [local stream](../../docs/operations-host-protocol.md#delivering-frames-under-pressure)
the VM thread can send directly. If it queues an unsent suffix, the
writer's timestamp replaces the first timestamp, so the first attempt
and handoff count toward outbound time. Subtract the Node interval from
the start of request decoding to immediately before the reply write.
The remainder (`pipe_ns`) includes stream I/O in both directions, buffering,
line assembly, event loop delay and scheduling. It cannot isolate kernel
time or one-way latency. The outbound interval starts after encoding and
ends at the output timestamp. The inbound interval starts when the reader hands off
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
