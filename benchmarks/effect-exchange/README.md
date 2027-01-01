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

## Read the tail of one Effect

Both live runs and `--verify` print the same per-operation table, including
for earlier exchange-only archives. The table uses existing timestamps.
It checks every pair before selecting calls **3–63** of each worker.
That leaves 976 samples per operation and mode in a 1,024-pair trial.
The first two calls and retirement still contribute to the task summary.

Rank `stock.available`, `stock.reserve` and `stock.remaining` separately
by their own `exchange_ns`. A slow reservation and a slow readback can
occur in different calls. The `p95` on the `exchange_ns` row is the
nearest-rank round trip. To see where the extra time went, read `delta`
down the table. It compares mean durations on the same samples in the
94–96% and 49–51% rank bands. The contributions add up before rounding.

| Part | Interpretation |
| --- | --- |
| `handoff_ns` | Sum of `outbound_ns` and `inbound_ns`. Direct writes include preparation. Direct reads include returning the checked reply to the VM. Neither requires waking another worker thread. |
| `pipe_ns` | Elapsed transport interval after subtracting Node's work between decoding and reply write. Includes framing, stream I/O and scheduling. |
| `json_ns`, `handler_ns`, `other_ns` | Remaining parts of the same exchange, defined [below](#pairing-and-timing). |
| `application_ns` | Time inside the synchronous stock method, including its clock wrapper. |
| `dispatch_ns` | The rest of `handler_ns`, including live checks, binding and reply validation. |
| `before_callback_ns` | Dispatch to stock method entry. Includes the task step, argument checks, handler admission and the write's commit check. |
| `after_callback_ns` | Stock method return to reply encoding entry. Includes result checks, promise continuations, permission checks and receipt handling. |

New runs keep the time to callback entry using the existing timestamps.
The other side is the remainder of `dispatch_ns`. These two intervals
include time off CPU. Read their deltas on the same exchanges as the
parent row. For example, a shorter time to callback entry can coincide
with a slower full round trip if delivery takes longer. See the
[Node dispatch comparison](../../docs/acceptance/javascript.md#2026-12-30--node-stock-dispatch)
for the installed SDK comparison and separate, more intrusive measurements.

Older archives still yield `application_ns` and `dispatch_ns`. They do
not record which side of the method took the time. Replay them separately
from archives with `dispatchPhases`. The verifier checks every interval,
including starts excluded from the ranked table.

Count the two handoff details only once. Adding individual phase p95s
would combine unrelated observations. The clocks cannot identify pure
kernel time or absolute one-way delays. See the [stock measurements](../../docs/acceptance/javascript.md#2026-12-30--stock-effect-handoffs-and-pipe-time)
for two series with different system loads and a separate comparison
of verified tasks without phase clocks.

## Follow a stock method back to the worker

After the build above, run these separately to split `after_callback_ns`.
Use `--verify` with just the two printed directories to replay the pair.

```sh
node benchmarks/effect-exchange/run.mjs --returns
node benchmarks/effect-exchange/run.mjs --returns --reverse
```

The stock fixture checks permission after it has a result and again
before the host sends a reply. The driver timestamps entry to both
existing grant callbacks and observes the same stdout chunk just
after the SDK's request listener. It never requests extra grants.

| Interval | Start and end |
| --- | --- |
| `to_result_grant_ns` | Synchronous method return to the first check, including wrapper and scalar result work |
| `grant_to_stream_ns` | First check through return from the SDK's request listener |
| `stream_to_grant_ns` | Driver's stream mark through task and host resumption to the final check |
| `grant_to_encode_ns` | Final check through receipt and reply validation to encoding entry |

These four intervals sum to the recorded return time on each Effect,
including slot 64. The stream interval includes Node stream work, queued
callbacks, promise continuations and possible time off CPU. The clocks
cannot separate those costs. Rank by the same complete exchanges as
[above](#read-the-tail-of-one-effect). Extra marks can change the ranks.
Use the regular exchange run and a separate uninstrumented task comparison
to assess an optimization, as in the [return measurements](../../docs/acceptance/javascript.md#2026-12-30--node-stock-return-path).

Only `--returns` captures `return_ns`. These archives require dispatch
timing and replay separately from older archives and invocation clocks.
The SDK and the worker need no new timing interfaces.

### Locate the first promise job

For the synchronous inventory binding, add `--resume` to `--returns`.
Replay these archives together, separately from the four-interval runs.

```sh
node benchmarks/effect-exchange/run.mjs --returns --resume
node benchmarks/effect-exchange/run.mjs --returns --resume --reverse
node benchmarks/effect-exchange/run.mjs --verify DIR_A DIR_B
```

The [probe](resume.mjs) watches existing events with Node async hooks.
It queues no work between the stream callback and the first promise
job. Run it in an isolated benchmark process. Only this mode enables
the hooks, which cover the whole process, including its paired control.
They add overhead and can change the ranks.

| Interval inside `stream_to_grant_ns` | Boundaries |
| --- | --- |
| `record_ns` | Mark after the SDK listener to the driver's chunk capture |
| `stream_exit_ns` | Capture to the `after` hook of the owning callback |
| `tick_ns` | Sum of the `before` to `after` intervals for intervening Node ticks |
| `between_ns` | Remaining time between callback exit and entry to the first promise job |
| `job_to_grant_ns` | First promise `before` hook to the host's final grant callback |

The five intervals must sum exactly on every Effect. The derived
`exit_to_job_ns` is `tick_ns + between_ns`. Count that interval once.
The first promise is the first observed after this callback in the
controlled fixture. The probe rejects unexpected intervening callback
types. A general application can have unrelated jobs in flight.

Both the ticks and the gaps can contain time off CPU. To distinguish
them, intersect the same timestamped intervals with main-thread states.
The [macOS measurements](../../docs/acceptance/javascript.md#2026-12-30--node-stream-exit-and-first-promise)
report active time, preemption and interrupts separately. Use a run
without async hooks for a performance comparison.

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
| `handoff_ns` | Delivery of starts and replies to the VM and delivery of requests and reports to the writer. Includes queue operations and wakeups when present, plus any remaining wait for request flush. |
| `pipe_ns` | `envelope_pipe_ns` for start and report plus `effect_pipe_ns` for all Effects. Includes I/O, frame assembly, scheduling across processes and Node event-loop delay. |
| `start_decode_ns` | From a complete start record until the reader has decoded it and is ready to deliver it to the VM. |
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

### Node report costs

`--invocations` and `--verify` print a separate report table for calls
**3–63** whenever the archive has `reportPhases`. The table reuses the
ten intervals above, including in older archives. It adds no SDK clocks.
Each call contributes four non-overlapping parts of `report_ns`.

| Part | Included work |
| --- | --- |
| `strict_decode_ns` | `envelope_decode_ns` + `report_decode_ns`. The outer parse unescapes the report. The inner parse includes the host-open check. |
| `report_checks_ns` | `envelope_check_ns` + `report_check_ns`, including identity, size, type, Effect and Fuel checks |
| `verification_setup_ns` | Return to the session, validate raw text, check the plan and completion evidence and combine cancellation signals before readback |
| `report_other_ns` | Frame assembly after the last chunk, detach, retire, park and resume |

The two decode columns also appear separately. Count them only once.
The table sums intervals **within each call** before computing percentiles.
`total_ns` ranks the whole invocation for the middle and tail bands.
The second observation and the application verifier belong to `verify_ns`.
See the [installed SDK comparison](../../docs/acceptance/javascript.md#2026-12-30--node-report-decoding-and-verification)
for the separate trials with clocks off.

### Per-call host costs

`--invocations` also prints a `steady` table for calls **3–63** of each
64-call worker. This keeps launch, first reuse and retirement out of the
ordinary-call comparison. All three remain in the raw samples. The earlier
`warm` table still covers calls 2–64. Replay archives with different
`hostPhases` settings separately.

Each `steady` row partitions the full elapsed time into six intervals.

| Column | Scope |
| --- | --- |
| `node_ns` | Once per invocation outside the wire, including planning, both snapshots, start preparation, report handling, verification and delivery |
| `start_decode_ns` | Worker decoding the start frame |
| `local_work_ns` | Remaining local worker work, including VM execution and conversions that can vary by task |
| `effect_work_ns` | Processing inside all Effect exchanges, including the host callbacks |
| `handoff_ns` | Worker start and report handoffs plus both directions of each Effect handoff |
| `pipe_ns` | Outer envelope and Effect transit residuals, including buffering, I/O, scheduling and Node event delivery |

The driver subdivides `node_ns` by wrapping existing callbacks on the
measured arm. It makes no additional grant checks or observations.

| Interval | Clock boundaries |
| --- | --- |
| `plan_ns` | Invocation to first observation |
| `observe_before_ns`, `observe_after_ns` | The two synchronous stock reads |
| `capture_before_ns` | Return from the first read to entry to the admission grants callback, including snapshot validation and the open check |
| `prepare_ns` | Admission grants callback to the first stdin write |
| `report_ns` | Final report chunk to second observation, detailed above |
| `capture_after_ns` | Return from the second read to entry to the application verifier, including validation and task result checks |
| `verifier_ns` | Synchronous stock verifier |
| `deliver_ns` | Verifier return to final outcome, including the delivery grant check |

`loop_idle_ns` uses the change in Node's event loop idle counter between
the first stdin write and the final stdout chunk. It can overlap both
worker computation and transport. Never add it to elapsed time or treat it
as a measurement of OS scheduling alone. Compare the middle and tail
columns within the same ranked calls. Independent percentiles do not add.

### Separate callback work from delivery

With `--invocations`, the probe keeps the timestamp of the last stdout
chunk of each request. A later chunk of a split frame replaces the
earlier timestamp. The matching reply's stdin write gives the other end
of the window (`request_ns`). These timestamps already exist in the
invocation clock. The default mode adds no thread CPU reads. With
`--loop`, replay derives the same interval from the odd-indexed windows.

Read the two rows **under each Effect**, ranked by its own round trip.

| Part of `pipe_ns` | Includes |
| --- | --- |
| `node_gap_ns` | Last chunk to decode entry, plus the end of the SDK interval to entry to the reply write. Includes framing and the observation cost inside the callback. |
| `delivery_ns` | Worker transit minus the whole callback window. Includes delivery to Node before the callback and the return trip until the worker has assembled the reply. |

For each request the SDK interval must fit the callback window, which
must fit worker transit. The two rows sum to `pipe_ns` on that request.
Use their `delta` columns to explain the tail. The arrival of a callback
cannot tell when the bytes became available or how long a runnable thread
waited. See the [macOS thread and I/O measurements](../../docs/acceptance/javascript.md#2026-12-30--where-stock-effects-wait)
for a separate breakdown and its limits.

Pool forward and reverse trials from the same mode with
`node benchmarks/effect-exchange/run.mjs --verify <forward-dir> <reverse-dir>`.
Earlier archives without either clock still show the combined
`pipe_ns` only. Replay rejects mixed modes and checks all 64 calls
before filtering for ordinary slots.

### Where Node waits between frames

For a closer look at the Node side, use a build of Node with
`process.threadCpuUsage()` and the feature worker above.

```sh
node benchmarks/effect-exchange/run.mjs --invocations --loop
node benchmarks/effect-exchange/run.mjs --invocations --loop --reverse
```

Each arrow spans entry to a write through arrival of the last chunk
of the next frame. For example, `stock.reserve → stock.remaining` starts
when Node writes the reservation reply and ends when the readback
request arrives. It includes work in both processes. A single name
spans that request's last chunk through entry to its reply write,
including framing, authorization and host work. Ready precedes the
first window. Every call has three windows for a read or five for a
reservation and readback.

On calls 3–63 the driver ranks each window by its own `wall_ns`.
`idle_ns` measures time the event loop spent waiting for events.
`cpu_ns` measures user and system CPU on the Node thread, sampled in
whole microseconds. `residual_ns` is wall time minus both counters.
It includes clock skew, granularity and time off CPU and can be negative.
These counters cannot isolate kernel IPC, a specific callback or
one-way latency. They overlap the worker's view of each Effect.

Only the probe arm samples the counters. Replay with `--verify` checks
the wall and idle sums against `wire_ns` and `loop_idle_ns` on all 64
calls. Pool only trials with the same clock settings. For a speed
comparison use the [ordinary worker builds](../worker-reuse/README.md#compare-two-worker-builds)
without the counter reads.

### Worker retirement on call 64

With `--invocations`, the driver times the probe's synchronous
`child.stdin.end()` on the last call of each worker. Each `rotation` row
partitions `park_ns` exactly once.

| Interval | Included work |
| --- | --- |
| `before_end_ns` | Release task callbacks, retire the process and clear its challenge history. |
| `stdin_end_ns` | Enter and return from the Node stream call that initiates EOF. |
| `after_end_ns` | Arm the bounded cleanup timer and return from parking. |

The intervals include probe overhead and exclude waiting for child exit
and starting the next worker. The verifier checks their sum on every
rotation. Percentiles are computed separately and need not add up.
`extra_park_ns` is the signed difference between calls 64 and 62 on the
same child, with the same arm running first. It can be negative.

One trial gives 16 rotations per task and version, so p95 is `null`.
Pass the two directories printed by the forward and reverse runs to
`node benchmarks/effect-exchange/run.mjs --verify` to pool 32 rotations.
Replay older archives separately. Use ordinary workers with the clocks
off to compare end-to-end latency.

The diagnostic worker writes its timing record to stderr after the last
task report. Even a clean exit can leave the observer without that record
if Node was unable to read it before cleanup. Treat the batch as incomplete
unless the expected record and every sample arrived. A missing timing
record says nothing about whether a reservation was made. Keep the result
and ledger checks independent and never replay a write to fill a timing gap.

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
| JSON | Rust request encoding with line terminator and limit check, Node strict UTF-8 and JSON request decoding, Node reply serialization, Rust strict reply parsing |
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
ends at the output timestamp. The inbound interval starts when the reader
has checked the reply envelope and correlation. It ends after the VM has
received the reply and checked any pending write completion. Direct input
returns on the VM thread. Background input also includes queueing and
waking the VM. The clocks have independent origins. Only durations are
subtracted.

Older SDKs encoded the reply into a buffer before calling `write`.
The current SDK checks the size of the serialized line including its
newline and passes UTF-8 text to the stream. This moves byte encoding
from `node_encode_ns` into `pipe_ns`. Compare whole exchanges across
this change. To isolate the affected work, sum `node_encode_ns`,
`node_other_ns` (including the reply size check) and `pipe_ns` on
each sample before taking percentiles.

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
