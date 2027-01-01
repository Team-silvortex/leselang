# Scalar application host contract

## The application and the evaluator

A Lese application host publishes operations, grants access to them, runs
their handlers and verifies the result against application state. An evaluator
compiles the submitted Lese source against those declarations and drives each
Effect through `poll → authorize → dispatch → accept`. The host and evaluator
can share a process or exchange messages.

The optional [interface v1 description](operation-interface.md) defines
operations and callable tasks at build time. A binding translates these
declarations into existing operation signatures and Lese programs. No new
worker messages are required.

Nuis is LeseLang's only planned native host. A new language binding can
implement this contract using its own types, state and event loop. Start with
the shared meter program and compare the returned value, remaining Fuel and
actual writes against the fixtures. The Rust, Node, C#, Python, C and C++
Consumers provide working examples. Live GUI references, generations and
leases have their own [local object protocol](host-protocol.md).

For a task that continues after a window closes, see the
[guarded job reference](guarded-jobs.md). Its Rust and Node hosts compile
the same submit, lookup and observe programs.

### Discover and run a scalar operation

The application publishes a catalog with `schema_version: 1`, profile
`lese.operations` and an `operations` array. Each declaration contains exactly
`name`, `parameters` (a map of names to scalar types), `result` (a scalar type)
and `capability` (the required grant). Handler code and live grants stay with
the application. Discovery alone grants no authority.

The [shared meter fixture](../fixtures/application-operations/two-effects.json)
declares `meter.add(amount: integer) -> integer` with capability `meter.write`
and `meter.read() -> integer` with capability `meter.read`. The agent can use
that catalog to generate this program.

```lese
fn main() = bind(added: meter.add(amount: 1), body: meter.read())
```

The evaluator checks the program and grants before issuing the first request.
The host dispatches only a declared operation with the declared arguments.
It rechecks live authority and cancellation at handler entry, before committing
a mutation and before delivering the result. Result acceptance lets the
evaluator resume the program. The meter host starts at `9007199254740992`,
observes one increment, then checks the read result against its own balance.
A successful evaluator report and a verified application outcome are separate
observations.

Cancellation, a late or missing reply, revocation or a wrong result can end a
run after an application mutation. The host owns reconciliation. If it offers
same-key retry, it can record a business key and its receipt with the mutation,
then return that receipt on a later authorized call. The [retry fixture](../fixtures/application-operations/lost-reply.json)
covers a still-running application and a settled previous attempt. A business
key can span sessions. A worker request ID and challenge belong to one
exchange.

## Host interruptions and verification receipts

An application can expose an explicit stop reason during execution and
select intermediate identifier results for its verifier. Both are local to
the host. The worker still sees the same declarations and scalar replies.
The application or agent decides whether to stop, ask a human or request a
fresh observation. This contract adds no scheduling, retries or grants.

### Verify a completed run

Before execution, the host selects distinct declared operations returning
`integer`, `string` or `optional_string`. Omission disables collection.
An unknown name, duplicate selection or unsupported result type fails
before dispatch. After successful execution, the verifier can inspect one
record for each selected call, in accepted Effect order.

| Field in the shared fixture | Meaning |
| --- | --- |
| `operation` | Declared name of the operation that returned the identifier |
| `request_id` | One-based position among **all** requests in this run, including unselected calls |
| `value` | String, exact unsigned decimal text for integers, or `null` for an absent optional string |

The list belongs to one execution. A verifier can reject a completed
program if its evidence disagrees with application state. A failed or
cancelled execution provides no list, even when earlier writes committed.
The SDK adds no receipt list to a report or log. An identifier deliberately
returned by the program itself is still a normal result.

### Identify an interruption

An explicit interruption identifies the failed Effect by `operation` and
`request_id` and supplies a public `code`. Use a Lese identifier of 1–64
ASCII letters, digits or underscores, starting with a letter or underscore.
The names `fn`, `true`, `false`, `none`, `body` and the prefix `_lese_` are
reserved. Ordinary errors, invalid codes and cancellation supply no declared
reason. Keep exception text and application data out of codes.

An interruption gives no assurance about the commit boundary. For example,
`context_changed` can occur before a save or while a successful reply is in
flight. When the caller requests reconciliation, use the original business
key under fresh read authority. An absent lookup can still leave the
outcome uncertain. The application owns its durable records.

| Binding | Select and verify | Signal and inspect an interruption |
| --- | --- | --- |
| [Rust embedding](embedding.md#select-verification-receipts) | `enable_receipts` before polling, `take_receipts` once after completion | `OperationFailure::interrupt` and `session.interruption()` |
| [Node host](application-operations.md#verify-identifiers-from-the-current-run) | `receiptOperations` and `verify({ receipts })` | `context.interrupt` and `outcome.interruption` or `getOperationInterruption(error)` |
| [C# host](dotnet-host.md#verify-selected-identifiers) | `ExecuteVerifiedAsync` with a selection and a verifier | `context.Interrupt` and `OperationInterruptedException.Interruption` |

### Compare the independent Consumers

Run `sh scripts/check.sh operation-evidence` from the checkout root with
the [Consumer dependencies](../scripts/README.md) installed. The
[shared fixture](../fixtures/application-operations/operation-evidence.json)
uses the same source and named argument in all three hosts. Each case starts
with an earlier completed job. Both jobs return `done`. The verifier checks
the selected job and version, including the exact integer `9007199254740993`.
After each attempt the test explicitly runs two read-only lookups in a new
session. It queries a missing key and then the original intent key.

The fixture's `expected` objects describe observations by the test harness.
They include actual application writes, jobs and opens, the selected job,
the original execution result and the read-only lookup evidence. These
objects use synthetic data and live outside the worker protocol.

## Optional stdio binding, worker v4

The current standalone evaluator runs one task per `--serve` process. The
application writes UTF-8 JSON objects terminated by LF to the worker's stdin
and reads the same framing on stdout. Flush each frame, reject duplicate
fields throughout, keep stdin open until the worker exits and drain stderr
separately. The application supplies its scalar catalog. The reference
worker's separate `--describe` command describes its registered-object host.
For repeated calls on one endpoint, workers 0.4.3 through 0.5.3 also offer
[sequential workers](#sequential-workers). Select that protocol explicitly.

### Delivering frames under pressure

Give the worker exclusive use of its stdin and stdout endpoints. Write and
read from the other ends. Keep application messages and logs off the protocol
streams.

The [worker output code](../hosts/registered/src/worker/output.rs) can send
one frame directly on a connected local Unix stream on macOS and Linux.
On macOS it temporarily enables nonblocking I/O on a blocking endpoint and
restores the mode before handing off. Duplicates of that endpoint share its
flags. A full buffer, interrupted send or partial write moves the unsent
bytes and all later frames to one bounded writer. Pipes, files and other
platforms start with that writer.

For [sequential workers](#sequential-workers) with two connected local
streams on macOS or Linux, the [input reader](../hosts/registered/src/worker/input.rs)
can read the next frame on the VM thread. Each fragment uses the time left
on the same deadline. While a task is active, a disconnect or unsolicited
input at a liveness check retires the connection. Closing stdin between
completed tasks still ends the worker cleanly.

If output switches to the bounded writer, the next receive hands the input
buffer to a background reader. A failed write can then wake the VM even
when the host sends nothing. One-shot workers, ordinary pipes and other
platforms use the background reader from the start.

The request deadline includes delivery and the reply. A response that
arrives early still needs the complete frame to have been written. A late
flush cannot confirm a later error frame. A transport failure leaves any
committed host writes in place. Check the host's evidence before deciding
what to do next.

### Query the installed worker

Run the executable that will evaluate the program. This offline mode writes
one LF-terminated JSON object to stdout and exits before opening a session.

```sh
target/lean/leselang-agent-worker --describe-operations
```

Check `kind: "scalar_worker_capabilities"`, the discovery `schema_version`
and `agent_worker_version` before using the record. Schema 1 describes the
scalar stdio binding for worker v4. `profiles` lists accepted names and
`default_profile` applies when the start frame omits `profile`. `entry`
describes the fixed entry name and its named string inputs. `scalar_encodings`
describes the JSON representations of operation parameters and results.
`catalog` and `limits` give inclusive bounds. Wire frame byte limits include
LF. The inner-message limit counts compact UTF-8 JSON, and the report-text
limit counts UTF-8 bytes before enclosing the text in the terminal frame.
[Complete schema-1 example](../fixtures/application-operations/worker-capabilities-v1.json)

Workers 0.3.0 and 0.3.6 both speak worker v4. Version 0.3.6 advertises `"compile_diagnostics":["v1"]`
and `"execution_profile":["v1"]` in discovery.
Version 0.3.0 omits both fields. Check for the specific feature before
requesting [editor diagnostics](#locate-scalar-call-errors-in-an-editor) or
[performance measurements](#optional-per-execution-performance-summary).

For example, a target that declares 21 operations has 11 slots left at the
advertised limit of 32. Count only declarations the target actually serves.
The application still supplies and authorizes its own catalog on each run.
See [how to check an addition across three targets](scalar-catalog-capacity.md)
and [how nesting affects a scalar task](scalar-source-shape.md).

#### Discovery compatibility policy

Evaluate schema 1 against the requirements the application shipped for this
target. A compatible record describes the executable. The target still
selects its declarations, grants, dispatch budget and source revision when
opening a session.

| Discovery fields | How a consumer uses them |
| --- | --- |
| `kind`, `schema_version`, `agent_worker_version` | Require a recognized record kind, discovery schema and wire version. Stop on an unknown version or a missing or mistyped requirement. |
| `profiles`, `default_profile`, `entry`, `scalar_encodings` | Select an explicitly supported profile and check its entry rules and the exact encodings the target uses. Additional profiles or encodings can be ignored. The v4 implicit default remains `javascript.operations`; changing its meaning requires a separately selected contract. |
| `catalog.min_operations`, `catalog.max_operations`, and other `max_*` fields under `catalog`, `entry`, and `limits` | Check the target's actual declaration count against the inclusive range and its required capacities against the advertised maxima. Keep local ceilings when a worker advertises more. A reduced maximum is usable only while the target still fits and can enforce the reduced limit. Keep the local refusal path for oversize output. |
| `limits.initial_fuel`, `limits.exchange_timeout_ms` | These describe worker-selected execution behavior. A consumer that relies on exact values checks equality. A changed default needs explicit compatibility evaluation. Taking the smaller of two numbers would conceal a behavior change. |
| Additional fields and optional features such as `compile_diagnostics` | Ignore unrecognized metadata within a supported discovery schema. Enable an optional feature only when both sides support it and the host explicitly selects it. Session frames continue to use their version-specific exact field sets. |

The [Python meter checker](../consumer/python/check_discovery.py) runs
only the offline discovery command with empty stdin. It requires room for
two declarations and two requests, pins the worker's Fuel and exchange
timeout, and checks the scalar SDK's field and framing budgets. On a
compatible worker it prints its local two-request ceiling and exits zero.
The [meter dispatcher](../consumer/python/meter.py) enforces the two expected
operations, in order, before invoking either application handler.

```sh
python3 consumer/python/check_discovery.py target/lean/leselang-agent-worker
```

A missing executable, unsupported command, timeout or unsuccessful exit
yields `unavailable`. An unusable record from a successful query yields
`incompatible`. Both stop the checker. An application that supports an
older worker with unavailable discovery can offer a separately selected
path for the exact artifact digest and contract it previously tested.
Keep the non-discovery result visible in that build's receipt and perform
ordinary session admission on any later run.

The [Rust embedding API](embedding.md) has configurable limits, selectable
entries and typed entry arguments. Its default of 64 catalog operations
applies to embedding. Extending stdio with entry selection or typed entry
inputs requires an explicit versioned contract. For application-owned
multi-call reads, see the [revision-fenced example](guarded-jobs.md#read-related-fields-from-one-owner-revision).

### Start

Send one start object. This is the full first frame for the shared meter,
with example scope labels.

```json
{"agent_worker_version":4,"kind":"start","profile":"lese.operations","scope":{"window":"meter","epoch":"boot1","session":"run1"},"source":"fn main() = bind(added: meter.add(amount: 1), body: meter.read())","arguments":{},"operations":[{"name":"meter.add","parameters":{"amount":"integer"},"result":"integer","capability":"meter.write"},{"name":"meter.read","parameters":{},"result":"integer","capability":"meter.read"}],"grants":["meter.write","meter.read"]}
```

Each scope label has 1–64 ASCII letters, digits, hyphens or underscores.
Choose a fresh execution scope to fence earlier runs. The worker compiles
entry `main` before starting the VM with 10,000 Fuel. Source admits up to
16 KiB. Entry arguments are
zero to eight named **strings**, up to 4,096 UTF-8 bytes each and 16 KiB total.
Source and entry arguments exclude NUL. Operation parameters and results use
the declared scalar types below.

The catalog has 1–32 operations with unique names and up to eight parameters
each. Operation and capability names contain at least two dot-separated
identifiers and at most 128 ASCII characters in total. Identifiers match
`[A-Za-z_][A-Za-z0-9_]{0,63}`, excluding `fn`, `true`, `false`, `none`,
`body` and the prefix `_lese_`. Grants form a duplicate-free subset of the
declared capabilities. The worker also accepts the existing
`javascript.operations` profile and selects it when the start frame omits
`profile`. The report echoes the selected profile.

| Scalar type | v4 JSON representation |
| --- | --- |
| `integer` | Canonical unsigned decimal **string** from `"0"` through `"18446744073709551615"`, with no sign or redundant leading zeros |
| `string` | JSON string of at most 4,096 UTF-8 bytes |
| `boolean` | `true` or `false` |
| `none` | `null` |
| `optional_string` | A bounded string or `null` |
| `string_list` | Array of up to 64 strings totaling at most 4,096 UTF-8 bytes |

Envelope metadata such as versions, request IDs, budgets, Effect counts and
remaining Fuel uses nonnegative JSON numbers in plain decimal integer syntax.

### Request and reply

Every request or reply envelope contains exactly `agent_worker_version` (4),
`kind`, `challenge` and a nested object named for its kind. For each request
the worker generates a fresh 32-byte challenge encoded as 64 lowercase hex
characters. The receiver remembers each challenge for the lifetime of the
session and rejects reuse before dispatch. Only one request may be pending.

| Nested object | Exact fields and handling |
| --- | --- |
| `request` | `transport_version` (1), `window`, `epoch`, `session`, `request_id`, `budget_ms`, `operation`, `arguments`. Check the scope and the next consecutive numeric ID starting at 1. Admit a budget of 1–5,000 ms. Dispatch with the declared parameter names and scalar encodings. |
| `reply` | `transport_version`, `window`, `epoch`, `session`, `request_id`, `status`, `value`, `error`. Echo the correlation fields and the outer challenge. For `ok`, supply the declared scalar value and `error: null`. For `rejected` or `uncertain`, supply `value: null` and a 1–64 character ASCII error code containing letters, digits or underscores. Both stop the run. |

The meter's first request has `operation: "meter.add"` and
`arguments: {"amount":"1"}`. After accepting its successful reply the worker
sends `meter.read` with ID 2, empty arguments and a new challenge. Both reply
values are `"9007199254740993"`. Unsolicited, duplicate, stale and
foreign-scope replies retire the connection.

### Terminal result and bounds

An ordinary success frame has exactly `agent_worker_version`, `kind: "report"` and
`report_json`. Parse the last field as a **string containing JSON**. Its
first character must be valid in a JSON document. A leading byte-order mark
is invalid here. U+FEFF inside a quoted result remains part of that value.
The meter's decoded report is shown below.

```json
{"schema_version":1,"kind":"operation_task_run","profile":"lese.operations","result":{"type":"integer","value":"9007199254740993"},"effects":2,"fuel_remaining":9994}
```

Check the result's tag and value, selected profile, accepted Effect count
against successful replies, and remaining Fuel in the range 0–10,000. Accept
the report only after stdout ends without trailing data and the worker exits
successfully. By default an error frame has exactly `agent_worker_version`,
`kind: "error"` and a diagnostic `error` string of at most 1,024 UTF-8 bytes.
Failure can also surface as EOF, timeout or nonzero exit. Stop dispatching
and retain evidence of any application commits.

### Sequential workers

The 0.4.3 through 0.5.3 workers support a separate command, `--serve-operations=v1`.
It carries up to 64 sequential v4 starts for one endpoint. It supports only
the explicit `lese.operations` profile. Use `--serve` for a fresh process per
task, for runtime logs or for a per-execution performance summary. Existing
v4 discovery and the one-shot completion rules above stay unchanged. Check
the selected binary's help during installation and require the handshake at
runtime. A package number or a v4 catalog alone cannot establish support.

1. Wait for exactly `agent_worker_version: 4`, `kind: "operations_ready"`,
   `reuse_version: 1` and `challenge` before sending any task. The worker
   generates a fresh 32-byte random value as 64 lowercase hex characters.
2. Send an ordinary v4 start with the extra field `start_challenge` set to
   that value. Include it in the 128 KiB start limit. Pin `window` and
   `epoch` to this endpoint and choose a new `session` for every start.
   Supply the full declarations, arguments, source and current grants each
   time. The worker compiles again with 10,000 Fuel. Effect request numbers
   restart at 1 and the request and reply rules above apply independently.
3. Require a complete LF-terminated success frame with exactly
   `agent_worker_version: 4`, `kind: "report"`, `scope`, `report_json` and
   `next_challenge`. Require the exact current scope, a fresh challenge in
   the same encoding, no pending request and a valid inner report. This frame
   ends the execution. Perform application verification separately. Only a
   new call can use `next_challenge` to start another task. Never pipeline
   starts. Ignore the final challenge at the 64-task limit.
4. Close stdin between tasks to release the worker. The worker allows five
   seconds for each start. The [Node SDK](application-operations.md#reuse-a-worker-for-sequential-tasks)
   retires idle workers after one second. Output while idle invalidates the
   process for further use. A later exit cannot retract a completed task.

On an error frame, malformed output, cancellation, timeout or unexpected
disconnect, retire the active exchange and its commit authority. Leave
any committed changes in place and reconcile them before deciding what to
do next. Never send the failed task again automatically. The
[shared inventory sequence](../fixtures/application-operations/worker-reuse-v1.json)
checks successive reads and writes, grant changes and retained state.

#### Reuse the last compiled program

The 0.4.4 through 0.5.3 workers support `--serve-operations=v2` for repeated tasks.
All v1 endpoint, deadline, start, scope, challenge, reply and retirement
rules still apply. Select this command explicitly and require
`reuse_version: 2` in the ready frame. Reject a different version before
sending the first start. The worker protocol remains v4.

Send the full start on every call. A successful outer report has exactly
the five v1 fields plus `compilation`. Its value is `"compiled"` after a
fresh compilation or `"reused"` after a match. Require `"compiled"` on the
first report. This field describes compilation only. The inner report and
application verification rules stay the same.

The worker keeps at most one program with its original frozen host.
The entry is always `main` with the worker's fixed limits. Reuse requires
exact source text, profile, the full ordered sequence of operation names,
parameter maps, result types and capabilities, and the same set of compile
grants. Grant order and parameter map order are immaterial. Duplicate
grants are invalid. A mismatch recompiles the entire source, including
unused helpers and cold branches, before the first request. Changing
tasks from A to B and back to A therefore incurs three compilations.

Each start checks its arguments, creates a fresh VM with 10,000 Fuel and
current grants, and binds a new scoped connection starting at request 1.
Arguments, results, handler authority and receipts never enter the retained
program. Ending the worker releases the program and its source. Keep
per-call data in named arguments to avoid retaining it as source text.
The [v2 inventory sequence](../fixtures/application-operations/worker-reuse-v2.json)
extends the [shared outcomes and ledgers](../fixtures/application-operations/direct-task-outcomes.json)
with a second distinct reservation. The final step loses write permission.
The direct worker rejects it before any request. A task host may reject
it locally before sending a start.

### Locate scalar call errors in an editor

Set `"compile_diagnostics":"v1"` in the start frame to request a structured
diagnostic from the compiler. Both scalar profiles accept the option. For
the following failures the worker emits one error frame before sending any
host request. The existing `error` text is preserved and the additional
`diagnostic` object contains these fields.

| Code | Diagnostic fields in addition to `phase: "compile"` and `code` | What the span selects |
| --- | --- | --- |
| `unknown_operation` | `operation`, `span` | The unknown qualified name in the submitted program, including any spaces or comments between name segments |
| `argument_type_mismatch` | `operation`, `parameter`, `expected`, `actual`, `span` | The scalar literal supplied for a named parameter with a single expected type |

The two type fields use the v4 scalar names. The diagnostic carries the
identifier and offsets. The editor can obtain the source text from its own
buffer. `span.start` and `span.end` delimit a half-open range of **UTF-8
bytes** in the exact source submitted. A JavaScript editor should map those
bytes to UTF-16 positions before highlighting. For example, the shared
fixture starts with a Chinese comment and the unknown name occupies bytes
`[22, 34)`. [Wire cases and exact ranges](../fixtures/application-operations/compile-diagnostics-v1.json)

In Node, select `compileDiagnostics: "v1"` when constructing
`createNodeOperationHost`. Calling `await host.execute(plan, signal)`
rejects with `NodeOperationCompileError` for these cases. Import that class
from `@leselang/bridge/node` and forward its `diagnostic` field to the
editor alongside the source revision used for the call. `AgentSession.submit`
continues to expose a display message. Other compile errors and runtime
failures use the ordinary error path. An unrecognized start option fails
admission. The SDK executes the submitted plan once.

The v1 editor diagnostic can include operation and parameter names. The
ordinary terminal `error` string can also include input-dependent text.
Hosts that need content-free telemetry can record that the worker failed
and retain application receipts separately. Worker v4 defines no general
redacted terminal reason or phase. The `rejected` and `uncertain` statuses
belong to the host's reply to a specific Effect.

### Identify compile limits before dispatch

The 0.4.1 through 0.5.3 workers advertise `"compile_diagnostics":["v1","v2"]`.
Check for `"v2"` in the installed worker's discovery list before sending
`"compile_diagnostics":"v2"` in either scalar profile. The released 0.4.0
worker advertises only `"v1"`. Omission keeps the ordinary v4 error envelope.
Selecting v1 preserves its exact two [editor cases](#locate-scalar-call-errors-in-an-editor).
Selecting v2 includes those cases unchanged and adds these exact diagnostic
objects for selected compiler limits.

| `diagnostic` | Meaning |
| --- | --- |
| `{"phase":"compile","code":"syntax_call_depth_exceeded"}` | The primary parser diagnostic is `LSE1110`. Inspect the deepest nested call in a function body. |
| `{"phase":"compile","code":"control_source_rejected","reason":"call_limit"}` | The compiler counted too many host call sites across declarations or in an expanded expression. |
| `{"phase":"compile","code":"control_source_rejected","reason":"node_limit"}` | The lowered control expression exceeded its node budget. |
| `{"phase":"compile","code":"control_source_rejected","reason":"depth_limit"}` | The lowered control expression exceeded its depth budget. |

These codes and reasons are part of the v2 contract. The new objects contain
only the listed constants. For content-free telemetry, retain just these
objects. The v1 editor cases still include identifiers and the outer
`error` field remains display text. Other failures may have no diagnostic.
Accept a compile diagnostic only on a terminal error before any request.
Never infer zero effects from a missing reply, a timeout or a late diagnostic.

The 0.5.3 Node SDK accepts `compileDiagnostics: "v2"` and exposes
the additional cases as `NodeOperationCompileReasonError.diagnostic` from
`@leselang/bridge/node`. The two editor cases still use `NodeOperationCompileError`.
The SDK does not retry with another option. See the [sixteen-read examples
and grouped tasks](scalar-source-shape.md) for results and budget boundaries.

### Optional per-execution performance summary

A worker that advertises `"execution_profile":["v1"]` in
`--describe-operations` supports the following opt-in for either scalar
profile. Select it for a single process by launching
`--profile-operations=v1 --serve`. Before sending any source, arguments
or grants, the host waits for the following exact LF-terminated record.

```json
{"agent_worker_version":4,"kind":"profile_ready","profile_version":1}
```

Then send the ordinary v4 start and drive each request and reply as usual.
If the handshake fails, stop the selected run. Never replay it to obtain
measurements. An ordinary `--serve` run proceeds directly to start and
uses its existing frame shapes. The separate GUI v3 profiling handshake
remains specific to registered GUI sessions.

A profiled worker adds one bounded `worker_profile` object to its
terminal report or error envelope. The inner business report, error text
and optional editor diagnostic follow the usual contracts. A host can
consume the summary independently of the business result.

| Worker field | Measurement |
| --- | --- |
| `compile_ns` | After start decoding and profile/scope admission: validate source, inputs and grants, register declarations, compile, and bind the entry arguments. A failure during this interval still has a duration. `null` means preparation never began. |
| `vm_local_ns` | Elapsed VM drive time with nested exchange time removed. `null` means the drive never began. |
| `exchange_ns` | Cumulative time inside the worker's transport exchanges, including the wait for the application. |
| `exchange_count` | Number of measured transport exchanges. A refused exchange can still count. |
| `effects_accepted` | Number of receipts accepted by the VM. A host write can commit and subsequently fail to return an acceptable receipt. |

Durations are nonnegative integer nanoseconds. Counts refer to this
execution. Read Fuel from the ordinary report and committed writes from
the application's state or receipts. A worker killed during a handler may
never send a terminal summary. Retain independently measured host times
and use `null` for the missing worker record. Validate the business frame
and process closure as usual. Unusable timing values can be discarded.

#### Measuring a scalar run in Node

Select `executeProfiled` only for runs the application wants to sample.
Its callback is bound to that execution. An application collecting several
page reads can attach the same workflow label and its own page ordinal in
the callback's closure. The summary contains timings and counts only.

```js
const signal = new AbortController().signal;
let execution;
const raw = await host.executeProfiled(plan, signal, sample => { execution = sample; });
const start = performance.now();
const verified = await host.verify(raw, plan, signal);
const verificationMs = performance.now() - start;
```

The host measures `wall_ns` through child close, `spawn_call_ns` around
the process launch, `startup_ns` through receipt of ready, and
`shutdown_ns` from terminal receipt or stopping the run through close.
`request_count` counts admitted requests. `handler_ns` covers local
request handling through return of a reply to the transport, including
live permission checks. A missing boundary yields `null` for its interval.
The independent application's `verify` call happens after execution and
can be measured separately as above.

A failure in local plan or grant admission before process launch has no
worker sample. An initiated process can report host timings even if it
exits before the ready frame. The Node binding publishes worker timings
from a terminal frame only after clean stream closure and the expected
exit status (zero for a report, positive for an error). Exceptions from
the observer and rejected observer promises do not replace the result.

Startup includes spawn. Exchange time includes handler time. Adding all
fields together would count these intervals twice. Collect the summary
with a short callback and let the application choose storage and sampling.
[Two-Effect and partial-write cases](../consumer/javascript/tests/operations-conformance.test.mjs)
· [Paged read measurements](../benchmarks/README.md#reading-a-paged-report)

### Worker lifetime and frame limits

While an Effect is pending, observe the lifetime of the direct worker process
as well as its stdout. A descendant can inherit the pipe and keep it open
after the worker exits. Retire the pending operation's commit authority on
worker exit or cancellation. A handler can finish later, even while a fresh
session is waiting on the same request number. Discard that completion in
its original scope. Reconcile possible writes by querying the application's
receipt from a freshly authorized read-only session.

The reference binding allows up to 256 requests. It bounds the start frame
at 128 KiB, request and reply frames at 64 KiB and their inner encoded
objects at 32 KiB. The report text is bounded at 128 KiB and its outer frame
at 512 KiB. Allow space for LF in each frame. The reference worker waits up
to five seconds for the start and sets a five-second deadline per exchange.

The gateway counts the compact UTF-8 JSON representation of each inner
object, including field names and string escapes. Exactly 32,768 bytes fit.
Receivers apply the same bound before invoking the application, including
when the enclosing request frame fits within 64 KiB.
An oversized request fails before the transport receives it. If the host
has already written and its reply exceeds the limit, the gateway retires the
connection and the host retains that write. A newly authorized session can
read back the application state.

Run the wire conformance checks from the repository root against an
independently supplied worker executable.

```sh
LESE_WORKER=/absolute/path/to/worker node --test consumer/javascript/tests/operations-wire.test.mjs
```

The probe uses Node's standard library. To run from a separate directory,
copy `operations-wire.test.mjs` and `two-effects.json` there, point
`LESE_OPERATIONS_FIXTURE` at that JSON file and supply the evaluator in
`LESE_WORKER`. It checks the granted two-Effect exchange and verifies that
a read-only grant stops the program before either meter callback.

To test a receiving host, feed the published byte vectors to its decoder
and compare its dispatches and committed writes with the expected counts.
The process vectors also exercise completion after a valid report. Record
the selected worker's identity and the checks your application actually ran
when upgrading. [Consumer admission corpus](../fixtures/application-operations/consumer-admission-v1/README.md)
· [Worker-only upgrade receipt](../packages/README.md#keep-a-worker-only-upgrade-receipt)

### Python, C and C++ Consumers

Run all three against the reference worker from the repository root.
The check requires Python 3.8+, a C11 compiler, a C++17 compiler and
`pkg-config --cflags --libs libcjson`. On macOS the Homebrew packages are
`cjson` and `pkgconf`. On Debian or Ubuntu use `libcjson-dev` and `pkg-config`.

```sh
sh scripts/check.sh scalar-consumers
```

The [Python application](../consumer/python/meter.py) uses the
[Python SDK](../packages/python/README.md) for dispatch and worker lifetime.
It owns the balance and checks its state against the returned report. From
the checkout it takes a worker executable and a fixture directory.

```sh
python3 consumer/python/meter.py /absolute/path/to/leselang-agent-worker fixtures/application-operations
```

The [C application](../consumer/native/meter_c.c) and
[C++ application](../consumer/native/meter_cpp.cpp) each own their integer
balance, handlers and commit counter. They share a [C implementation of the
meter protocol](../consumer/native/meter_wire.c). The runner connects each
native executable's standard streams directly to a fresh worker. Python
supervises those processes and collects observations on a separate channel.
The [C11 source SDK](../packages/native/README.md) provides the bounded JSON
object and decimal integer codec. The native programs link cJSON and talk to
Lese through worker v4.

The [comparison](../scripts/check-scalar-consumers.py) checks all three hosts
against the fixture. The successful run verifies the typed integer, two
accepted Effects and remaining Fuel against the host's own balance. Missing
write authority must leave both handlers untouched. When a write commits and
its handler returns a string, each host must retain the increment and record
zero subsequent reads. Two additional cases start the same program one below
the maximum `u64` balance and at the maximum. The first must read back
`18446744073709551615` after one committed write. The second must refuse
the add, keep the balance and stop before the read. Each run saves the observed
rows under a fresh `target/verification/scalar-consumers.*` directory.
