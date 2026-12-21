# Session logging

A host can attach a synchronous, metadata-only subscriber to one execution. Give each
independent workflow a fresh opaque label such as a UUID. The same `session_id`
follows the agent, each workflow step and its VM through the registered Node and
in-page Wasm transports. A label accepts 1–64 ASCII letters, digits, underscores,
hyphens or dots. Execution authority continues to come from the original scope,
grants and receipt. The host chooses storage, retention, timestamps and fan-out.

For the experimental Consumer that associates these records with live callers,
grants, object contexts and parent calls, see
[trace calls and grants](host-directory.md#trace-calls-and-grants).

## Subscribe

A TypeScript application can collect just one agent submission. Both
`AgentSession` and `AgentWorkflowSession` accept the subscription. Omitting
the second argument disables the structured stream.

```ts
import { createSessionLog, type SessionLogRecord } from "@leselang/bridge";

const records: SessionLogRecord[] = [];
const log = createSessionLog({
  sessionId: crypto.randomUUID(),
  minLevel: "debug",
  sink(record) { records.push(record); },
});
const outcome = await agent.submit(message, log);
```

A custom `AgentHost.execute(plan, signal, log?)` can pass the same bound
subscription to its driver. For a compatible child process, pass
`--log-session ID --log-level LEVEL` before `--serve` and feed complete
UTF-8 stderr lines into `log.acceptRuntimeLine(line)`. The standard Node
transport does this and correlates records with the active task and step.
The registered worker supports GUI protocols 1–3 and scalar protocol 4.
Scalar worker v4 also has an independently selectable per-execution timing
summary. The application can associate that summary with the same opaque
label in its callback. [Scalar performance measurements](operations-host-protocol.md#optional-per-execution-performance-summary)
The bundled Wasm module has an optional logged entry point. Its SDK delivers
the instance's bounded records at settlement. An older Wasm module still
runs through its original entry and supplies agent-phase observations only.

A Rust embedding can process borrowed records directly or serialize one with
`Display`. The driver still calls `poll`, `authorize`, `dispatch` and `accept`.

```rust
use leselang_vm::logging::{LogLevel, LogRecord, SessionLog};

let rows = std::cell::RefCell::new(Vec::new());
let sink = |record: LogRecord<'_>| rows.borrow_mut().push(record.to_string());
let log = SessionLog::new("run-42", LogLevel::Debug, &sink)?;
let mut session = host.start_logged(&program, &grants, fuel, log)?;
```

Named inputs use `start_with_arguments_logged`. In this development checkout
the [mapped Rust host](../packages/rust/README.md#observe-a-single-mapped-task)
also accepts the same subscription through `TaskHost::start_logged`.
The [mixed directory](host-directory.md#read-a-trace-after-the-caller-leaves)
uses the call ID for the VM session so that the caller can track delivery
separately from VM completion.

A C# scalar application can
keep independent JSON objects after the worker exits.

```csharp
var rows = new List<JsonElement>();
var log = new SessionLog(Guid.NewGuid().ToString("N"), LogLevel.Debug, rows.Add);
var report = await host.ExecuteLoggedAsync(source, arguments, log, cancellationToken);
```

The C# subscriber runs synchronously. Passing an `async void` delegate to
`SessionLog`, including as part of a multicast delegate, raises
`ArgumentException` for `sink` at construction. To store records asynchronously,
use a synchronous subscriber to enqueue them and let the application drain its queue.

For other languages, the CLI also writes the same runtime records to stderr.
Its stdout remains available for program output. A host reading mixed stderr
selects JSON objects with `kind == "lese_log"`, schema version 1 and its own
`session_id`. Existing CLI source-location tracing and human diagnostics
have separate formats.

```sh
leselang run examples/two_effects.lese --allow stdio --log-session demo --log-level debug
```

## Record contract

Every record contains `schema_version: 1`, `kind: "lese_log"`, `session_id`,
`level` and `event`. Subscribe to the minimum severity required. Runtime events
carry `fuel_remaining`. The agent supplies its `task_id`, zero-based
`step_index` when applicable, and `possible_partial_effects` on phase changes.
A known Effect carries its one-based `effect_index` and registered `operation`.
A refusal or terminal failure can also carry its `stage`.
In the Rust embedding, `session_cancelled` identifies the pending Effect from
request until receipt acceptance. Cancelling before the first request or
after accepting its receipt leaves both fields absent. The fields identify
which request was outstanding. Read back application state to determine
whether a pending write committed.

| Minimum severity | Events at this severity |
| --- | --- |
| `debug` | `effect_requested`, `effect_authorized`, `effect_dispatched`, `effect_accepted` |
| `info` | `session_started`, `session_completed` and normal agent phases such as `agent_executing`, `agent_verifying`, `agent_verified` |
| `warn` | `effect_rejected` for a recoverable refusal, `session_cancelled`, `agent_cancelling`, `agent_cancelled`, `log_truncated` |
| `error` | `session_failed`, `agent_failed` |

```json
{"schema_version":1,"kind":"lese_log","session_id":"demo","level":"debug","event":"effect_accepted","fuel_remaining":9989,"effect_index":1,"operation":"std.print"}
```

The field set excludes arguments, return values, program text, paths, prompts,
plan summaries, exception messages, grants, challenges and object snapshots.
Use an opaque correlation label because it goes to the sink verbatim. The
existing JS `onEvent` and `onStderr` callbacks have their own data contracts.

`effect_dispatched` records a successful handoff back from the host.
A write can commit before dispatch reports a failure. If a Rust host callback
unwinds, the embedding emits `session_failed` at the `dispatch` stage with
the remaining Fuel, then resumes the panic. `session_completed`
describes VM completion. Consult the agent's verification outcome or the
application's readback to establish the business result. Source admission
occurs before VM events. A killed worker may leave a prefix of the stream.

In Rust SDK 0.3.7, if a subscriber panics, the session
detaches it before dropping the panic payload. If that destructor also
panics, the caller still receives the committed receipt or the host's
original panic. Cleanup releases a second `String` or `&'static str` payload.
It deliberately leaves an arbitrary second payload allocated because its
destructor could keep panicking recursively. Use simple error values for
subscribers. A process abort cannot be caught.
[Cleanup tests](acceptance/README.md#2026-12-12--unpublished-effects-and-log-sink-cleanup)

Delivery is best effort. Keep callbacks short and choose a bounded queue if
storage is slow. Lese does not open a log file or await a JavaScript sink.
The registered worker and Wasm module cap ordinary records at 96 KiB per run,
emit one `log_truncated` notice on overflow and reserve room for a terminal
event. The Rust embedding exposes the sink directly and the application
sets its own budget. Benchmarks cover the counting and JSON encoding costs.
[Method and measurements](../benchmarks/session-log.md)
