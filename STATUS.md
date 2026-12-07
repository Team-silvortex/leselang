# LeseLang development status

## Integration experience for 0.4.0

The goal for 0.4.0 is to help an application developer inspect a worker,
run a first GUI workflow and see what the application actually changed.
The [mainline](project/status/milestones.json) tracks two acceptance gates.

- **Inspect the worker.** A shell or application can query the executable's
  package version and discover the commands for GUI and scalar capabilities
  before opening a session.
- **Run a first GUI workflow.** From one documented entry point, a new
  host integrator can discover a control, grant an action, execute it once
  and verify it by reading application state. The same example shows what
  remains after a denied grant and after a failure following a committed write.
  [Run the review button example](docs/node-agent-host.md#first-gui-workflow)

The 0.3.x benchmarks and authority, Fuel and cancellation checks below remain
regression gates for these changes.

## Performance and security on the 0.3.x line

The [registered GUI benchmarks](benchmarks/README.md#registered-gui-publication)
measure worker startup, protocol exchanges, VM execution and host verification.
The [security boundaries](SECURITY.md) and [independent Consumer tests](docs/testing.md)
cover authority, cancellation, input limits and the effects a host retains after
a failure. The [acceptance archive](docs/acceptance/README.md) records which
paths and platforms have been exercised.

## Cross-tab workflows and session logging

The [0.3.0 project revision](README.md#leselang) runs a catalog-driven
workflow across two explicitly authorized browser tabs. Its session logs
correlate agent verification with VM Effect boundaries across hosts.
The host selects the severity and storage. [Browser acceptance](docs/acceptance/javascript.md#2026-12-02--explicit-grants-across-independent-tabs) ·
[Session logging](docs/session-logging.md) · [Logging benchmarks](benchmarks/session-log.md)

## Development tensor

The versioned [development tensor](project/status/catalog.json) is the
authoritative inventory of current capability status. Each coordinate has
an owner, a scoped contract, prerequisites, evidence and an acceptance gate.
Use `summary` for closure counts across the registered contracts and modules.
`next` selects the next ready task and reports how many ordered goals have
closed. The [December 3 calibration](docs/acceptance/development-tensor.md#2026-12-03--worker-interruption-evidence)
identified the Windows worker acceptance gate. The subsequent
[Windows x64 run](docs/acceptance/agents.md#2026-12-03--windows-x64-worker-interruption-and-session-logs)
verified all four interruption cases, inherited pipes and C# session logging.
Historical runs retain their dates and platform boundaries in the
[acceptance archive](docs/acceptance/README.md).

Build the independent tool from the repository root. After the initial fetch,
validation and queries work offline.

```sh
cargo fetch --locked --manifest-path tools/leselang-dev/Cargo.toml
sh scripts/check.sh tensor
target/lean/leselang-dev tensor summary
target/lean/leselang-dev tensor tree --architecture runtime
target/lean/leselang-dev tensor list --module leselang-syntax --status stable
target/lean/leselang-dev tensor weakest --priority active
target/lean/leselang-dev tensor blocked
target/lean/leselang-dev tensor inspect runtime/leselang-vm/durable-runtime
target/lean/leselang-dev tensor next --json
```

All commands support `--json` and exact `--architecture`, `--module`,
`--function`, `--status` and `--priority` filters. Use `--root PATH` when
running outside the repository. JSON responses carry schema version 1.
Exit codes are 0 for a valid query, 1 for invalid data or a missing coordinate
and 2 for invalid usage.

Read the [tensor protocol](docs/development-tensor.md) for field and evidence
semantics and the [mainline guide](docs/development-mainline.md) for task selection.
