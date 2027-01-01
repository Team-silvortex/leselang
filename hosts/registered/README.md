# Standalone Registered-Object Host

`leselang-registered-host` owns the portable Rust execution behind registered
JavaScript application objects. It is a separate Cargo workspace with a library
and the `leselang-agent-worker` binary. It depends on the LeseLang VM,
`serde` and `serde_json`. The macOS and Linux builds also use `libc` for
[local stream output](../../docs/operations-host-protocol.md#delivering-frames-under-pressure)
and [sequential input](src/worker/input/local.rs).
The worker builds and runs without Tauri, a WebView, Node or a GUI framework.

The application supplies live objects and verifies their actual state. The
library owns typed compilation, bounded task admission, native identities,
permissions, Fuel and explicit `poll → authorize → dispatch → accept`. It does
not evaluate JavaScript, select application tasks, retry effects or roll back
committed actions.

## Build And Use

From the repository root, fetch the worker's own locked dependencies
before building offline.

```sh
cargo fetch --locked --manifest-path hosts/registered/Cargo.toml
cargo build --locked --offline --manifest-path hosts/registered/Cargo.toml --profile lean --target-dir target --bin leselang-agent-worker
target/lean/leselang-agent-worker --help
target/lean/leselang-agent-worker --version
target/lean/leselang-agent-worker --describe
target/lean/leselang-agent-worker --describe-operations
```

To check the host and its independent Rust Consumer as well, run the following.

```sh
cargo fetch --locked --manifest-path hosts/registered/tests/consumer/Cargo.toml
sh scripts/check.sh registered
```

The 0.3.8 and 0.4.0 through 0.5.3 workers accept `--help` (`-h`)
and `--version` (`-V`). Pass either as the only argument. The version
identifies the worker's Cargo package. For integration, query the contract
you intend to use. Both discovery commands also work on the pinned 0.3.0 source.

The `--describe` command emits the `javascript.registered` base catalog,
including its `protocol_version` and `catalog_version`.
`--describe-operations` emits the installed scalar worker's versioned
[profiles, encodings and limits](../../docs/operations-host-protocol.md#query-the-installed-worker)
and identifies its stdio binding with `agent_worker_version`.
Both commands exit after writing their descriptions. `--serve` admits exactly
one task over bounded stdio and returns its original typed report. Use the public `@leselang/bridge/node`
transport to drive that protocol from JavaScript. See the
[Node host guide](../../docs/node-agent-host.md) for composition, installation,
wire limits, cancellation and partial-effect semantics.

The 0.4.3 through 0.5.3 binaries support [sequential scalar tasks](../../docs/operations-host-protocol.md#sequential-workers)
via `--serve-operations=v1`. Each start creates a new VM execution for the same
application endpoint. This mode accepts only the explicit `lese.operations` profile.
The 0.4.4 through 0.5.3 binaries support [program reuse](../../docs/operations-host-protocol.md#reuse-the-last-compiled-program)
via `--serve-operations=v2`. Only the last matching compiled program and
registry survive alongside the endpoint. Every execution still binds a fresh
connection and checks the current grants.

The [Effect benchmark](../../benchmarks/effect-exchange/README.md) builds
a separate worker with the `bench-exchange` feature. It requires an explicit
benchmark flag and writes durations to stderr on successful retirement.
Ordinary builds omit this instrumentation and reject the flag.

Rust applications may depend on this library directly and implement `Transport`.
`prepare_task` compiles and validates zero or one named string input before any
transport request. The opt-in `prepare_named_task` accepts zero to eight named
strings, each at most 4096 UTF-8 bytes and at most 16 KiB in total. Both entry
points compile the same language and bind every declared parameter before any
application request. `run_prepared_registered_task` consumes either prepared task
and emits `javascript_task_run` evidence. Its report has no business-success
claim; the application must verify its own declared conditions and fresh state.
The independent [Rust Consumer](tests/consumer/src/main.rs) runs two Effects
using only these public APIs.

The [syntax diagnostic check](../../docs/acceptance/README.md#2026-12-29--registered-v3-syntax-diagnostics)
covers a Rust API added after the 0.5.1 source pin. For an in-process v3 start record, use
`run_registered_v3_detailed(&mut transport, &start_json, None)` to get the
first syntax diagnostic without parsing the source again. Pass `Some(&log)`
to subscribe to the same VM events as `run_registered_v3_logged`.

- On `Err(error)`, `error.first_syntax()` returns `Some((code, range))` only
  for a located parser rejection before any transport request. Parser order
  determines which error comes first. The end is exclusive, lines and Unicode
  scalar columns start at one, and CRLF advances one line. The range can be
  empty at the end of the source. Share just this pair when a caller needs
  a correction hint. The original error text may contain application details.
- `None` leaves the cause and any effects to be checked separately. An error
  after dispatch can have the same text as a syntax error. Never infer that
  a write can be retried from the message or a missing location.
- On `Ok(report)`, check the [v3 report](../../docs/execution-reports.md)
  for failure, cancellation and possible partial effects. Verify the actual
  outcome against application state. The original `run_registered_v3` and
  `run_registered_v3_logged` interfaces and stdio frames are unchanged.

The additive `run_prepared_registered_task_detailed` entry returns
`ExecutionFailure`, with a closed `ExecutionFailureCode` and the original error
text. The old string-error entry projects the same implementation; there is still
one VM driver. Classification uses typed host errors and never interprets an
arbitrary transport message as a native cause. The public `Error` enum and
legacy Node worker error frames are unchanged. Tauri and explicitly opted-in
Node workers carry these details in the
[execution failure report contract](../../docs/execution-reports.md).

Semantic v3 plans explicitly carry `inputMode: "named_strings"`, including
zero-input tasks. The Node transport maps this marker to worker protocol v2;
startup, requests, replies and terminal records all carry
`agent_worker_version: 2`. The source and named-argument map retain their existing
shape, while the inner Bridge protocol and execution-report schema remain v1.
The marker's absence retains worker v1 and its zero-or-one-string contract.
Unsupported versions fail without fallback, and the worker pins each reply to
its selected version, scope, serial and challenge. See the
[named string input guide](../../docs/named-task-inputs.md) for declarations,
binding rules, bounds and failures.

Transport `executionReports: "v1"` explicitly selects worker protocol v3. Its
start record requires `input_mode: "single_string"` or `"named_strings"`, retaining
the chosen input limit; v1/v2 reject this field. An admitted task that fails while
the transport remains live can produce a bounded failed report from the detailed
entry. Successful reports remain unchanged. Admission, broken transport and
output errors retain the original error channel; cancellation does not fabricate
a report. Node still requires clean process closure before delivering either a
successful or failed report to the host's verifier.

For application-declared scalar operations, `createNodeOperationHost` selects
worker v4. Its start frame carries operation signatures and the host's grant
snapshot. The worker registers them with the Rust embedding API, compiles the
entry, and sends each authorized Effect to the application. The success report
echoes the selected profile. New host languages can select `lese.operations`;
Node also supports its historical `javascript.operations` identity. The
application owns discovery and verification. See the
[scalar application host contract](../../docs/operations-host-protocol.md).

## Ownership And Compatibility

| Source | Responsibility |
| --- | --- |
| `src/lib.rs` | Public types, offline catalog projection and explicit VM driver |
| `src/failure.rs` | Optional syntax locations, typed execution failures and original error text |
| `src/catalog.rs` | Shared operation/type metadata used by compilation and discovery |
| `src/gateway.rs` | Bounded registered-object transport, observations and lifecycle checks |
| `src/host.rs` | Local object authority, metering, dispatch and reply acceptance |
| `src/task.rs` | Prepared scalar task admission and fixed registered report identity |
| `src/worker.rs`, `src/worker/json_lines.rs` | Stdio worker, reply correlation and bounded JSON Lines framing |
| `src/worker/input.rs`, `src/worker/output.rs` | [Direct local streams and bounded background I/O](../../docs/operations-host-protocol.md#delivering-frames-under-pressure) |
| `src/worker/operations.rs` | Worker v4 declaration admission, scalar encoding and explicit VM driving |
| `src/bin/leselang-agent-worker.rs` | Standalone CLI entry |
| `tests/boundary.rs`, `tests/consumer/` | Resolved dependency isolation and independent Rust usage |

The Tauri library re-exports these same Rust types so existing `Scope`,
`Transport`, `Error`, `PreparedTask`, host and gateway values remain compatible.
Tauri keeps its application catalogs, form constants, desktop IPC and fixed
report naming in its own workspace. Its old `agent_worker` example delegates to
this worker; the old Rust-launched `node_host` retains its behavior and privately
includes the canonical framing helper. Both use the registered-object VM driver and task compiler.
The Tauri frontend selects `agent_start_named_task` only for the explicit named
input marker; its original command and v2 form and board catalogs keep their
existing behavior. Worker `--describe` still emits the unchanged base catalog.

The historical three-control gateway constructor remains available for old Rust
callers. New application inventories use `RemoteGui::registered`. These host
APIs do not alter the lower-level language `OperationCatalog` or `LocalVm` APIs.

This package is not published to crates.io, and no prebuilt binary is bundled
in the npm SDK. Local installation uses repository-local language dependencies.
Worker termination does not undo an already completed JavaScript effect; see
the Node guide for the difference between process closure and immediate Bridge
revocation on explicit session cancellation.
