# LeseLang

**Project version 0.3.8** · [Source revision `7a2cc85`](https://github.com/Team-silvortex/leselang/commit/7a2cc85c1d9a315cb70fedaaaa4895e37aed6179)

The independent Rust Consumer shows how a host can [recover after a lost reply](docs/architecture.md#reconciling-an-independently-committed-operation)
and [cancel one outstanding write](docs/architecture.md#interrupted-cancellation-intent)
while preserving a committed sibling. The host chooses how to persist
and reconcile results. This patch also shares Rust conformance tests
across workspaces and keeps the VM APIs and worker protocols unchanged.
[Registered source pin](project/version.json) · [Upgrade from 0.3.7](docs/versioning.md#upgrade-from-037-to-038)

An embeddable agent control language with GUI control as its first host target
and support for CLI hosts. An application declares its operations and task
semantics; an agent can discover that contract, generate a typed LeseLang
program, execute authorized Effects and verify the observed result.

**[How to use Lese](docs/using-lese.md) · [Lese 的正确打开方式](docs/using-lese.zh-CN.md)**
Start with one GUI action and learn what to report when the application
changes but the reply goes missing.

The language owns compilation, the VM and Fuel. Hosts own application objects,
live permissions and event processing. Execution keeps the explicit
`poll → authorize → dispatch → accept` boundary. There is no implicit scheduler,
automatic action retry or rollback of committed effects. Hosts can subscribe to
[session logs](docs/session-logging.md) to follow agent verification and each
Effect boundary under one session ID.

Nuis is LeseLang's only planned native host. Lese defines the execution and
host contracts that other languages implement. Rust supplies the current
reference compiler and VM. Rust, JS/TS, C#, Python, C and C++ applications
exercise the shared contracts through their own bindings.
[Host direction](docs/architecture.md#host-direction) · [Scalar host contract](docs/operations-host-protocol.md)

## Choose A Starting Point

| I want to… | Start here |
| --- | --- |
| Find the current capability status or next development task | [Project status](STATUS.md) and the [development mainline](docs/development-mainline.md) |
| Write and run a LeseLang program | [Language and CLI](docs/language.md), or the quickstart below |
| Embed Lese in an application or implement a host in a new language | [Run a first host and check its writes](packages/README.md#run-a-first-host-from-source), [choose a binding](packages/README.md), or read the [scalar host contract](docs/operations-host-protocol.md) |
| Embed the compiler and VM in Rust | [Rust embedding](docs/embedding.md) |
| Compare two-Effect session time, individual polls or allocations | [VM benchmarks](benchmarks/README.md#two-effect-vm-sessions) |
| Expose JavaScript or TypeScript application controls | [Run a first GUI workflow](docs/node-agent-host.md#first-gui-workflow) or explore the [JavaScript SDK](docs/javascript-sdk.md) |
| Give an agent typed JS/TS application commands | [Application operations](docs/application-operations.md) |
| Give an agent C# application commands | [.NET host and three-host conformance example](docs/dotnet-host.md) |
| Give an application an agent conversation entry | [Agent entry](docs/agent-entry.md), then [sequential workflows](docs/agent-workflows.md) |
| Build or use a GUI adapter | [Reference hosts](hosts/README.md) and [local host protocol](docs/host-protocol.md) |
| Contribute to the repository | [Architecture](docs/architecture.md) and [contributor checks](CONTRIBUTING.md) |

The [documentation index](docs/README.md) separates guides, protocol references,
contributor requirements and dated acceptance evidence.

## Repository Map

| Location | Responsibility |
| --- | --- |
| [`crates/`](crates) | The five language crates: syntax, runtime contracts, HIR and VM |
| [`packages/javascript/`](packages/javascript/README.md) | Framework-independent JavaScript bridge, agent sessions and semantic planning |
| [`packages/dotnet/`](packages/dotnet/) | .NET operation declarations, live grants and process transport to the same Rust VM |
| [`packages/python/`](packages/python/) | Python scalar worker binding for application-owned handlers |
| [`packages/native/`](packages/native/) | C11 wire codec with a C++17-compatible public header |
| [`hosts/`](hosts/README.md) | Standalone registered-object worker plus AppKit, macOS Accessibility and Tauri adapters |
| [`consumer/`](consumer/README.md) | Independent Rust, Node, C#, Python, C and C++ applications exercising public APIs |
| [`fixtures/host-semantics/`](fixtures/host-semantics/README.md) | Shared catalog and generated-program compatibility fixtures |
| [`fixtures/rust/`](fixtures/rust/README.md) | Shared Rust conformance tests compiled by the language crates and the independent Consumer |
| [`examples/`](examples) | Small LeseLang programs for the CLI |
| [`scripts/`](scripts/README.md) | Shared local and CI check groups |
| [`project/status/`](project/status/catalog.json) and [`tools/leselang-dev/`](tools/leselang-dev/) | Capability inventory, evidence and independent Rust query tool |
| [`docs/`](docs/README.md) | Guides, contracts, contributor reference and acceptance records |

Cargo workspaces remain separate and share only the ignored `target/` build cache.
The language workspace does not require a GUI toolkit, Node.js or a product
checkout. Individual reference hosts have their own documented prerequisites.

## Try It

Install Rust through rustup. `rust-toolchain.toml` pins Rust 1.98.0 and its
formatting and lint tools. From the repository root:

```sh
cargo fetch --locked
cargo run -p leselang-vm --bin leselang --locked --offline --profile lean -- check examples/arithmetic.lese
cargo run -p leselang-vm --bin leselang --locked --offline --profile lean -- run examples/arithmetic.lese
cargo run -p leselang-vm --bin leselang --locked --offline --profile lean -- run examples/two_effects.lese --allow stdio
```

The arithmetic example returns `42`. The Effect example prints two lines through
its explicitly granted `std.print` host operation. `check` compiles without
invoking host callbacks. The [language guide](docs/language.md) covers named
entries, typed inputs, control flow, Fuel, formatting and structured diagnostics.
Add `--trace-effects` to the Effect example to see each call's authorization,
dispatch and reply acceptance on stderr. [Trace host Effects](docs/language.md#trace-host-effects)

Use `leselang describe` to inspect the CLI's versioned operation catalog. Hosts
can additionally declare [task semantics and verification](docs/host-semantics.md).
The independent [Rust catalog agent](docs/agent-workflow.md) demonstrates
catalog discovery, program generation, one explicit execution and verification
without a model call.

## Embed From Rust

```sh
cargo run --example embedded_counter --locked --offline --profile lean
```

The [minimal embedded host](crates/leselang-vm/examples/embedded_counter.rs)
registers a callback through `leselang_vm::embedding`, explicitly drives two host
Effects and returns `42`. The [embedding guide](docs/embedding.md) covers host
registration, compilation, named task inputs, sessions, cancellation and failure
semantics. Existing low-level `OperationCatalog`, `Vm` and `LocalVm` interfaces
remain available.

For custom native objects and catalog adapters, use `leselang_vm::native` and the
[local host protocol](docs/host-protocol.md). Native object identity, authority
and revision checks remain host responsibilities.

## Run A Real GUI Host

The separate [AppKit host](docs/appkit-host.md) controls application-owned macOS
buttons and text fields. Its guide covers the native build, explicit event pump,
source-file execution and desktop self-test. It requires macOS 14+, Xcode
Command Line Tools and a logged-in desktop session.

## Control TypeScript In A Real WebView

The [browser examples](consumer/javascript/browser/README.md) use the same offline
agent and the public `@leselang/bridge/wasm` transport. Each page declares its
own controls, tasks and verification conditions. The draft saves a supplied
title. The ticket queue advances once or reads the displayed number. Each
builds to a standalone HTML file containing the Rust compiler and VM.
The [two-page workflow](consumer/javascript/browser/README.md#call-a-ticket-and-save-it-in-the-other-page)
uses one submission to call a ticket, verify the displayed number and save it
in the draft editor. A stale display stops execution before the editor receives
a command.
In the independent-tab example, the same agent runs the workflow in two
separately authorized tabs. Refreshing or
closing the draft tab retires its grant. A new draft needs its own approval
and a new submission. [Try the independent tabs](consumer/javascript/browser/README.md#run-the-workflow-in-independent-tabs)

The [JavaScript SDK](docs/javascript-sdk.md) registers application-owned objects
behind the same operation boundary. The application owns its input and Promise
handlers; Rust retains compilation, VM execution and Fuel. The independent
[Node consumer](consumer/README.md) exercises this integration without a GUI.

The [Tauri reference host](hosts/tauri/README.md) adds a real macOS WebView and an
[in-app agent entry](docs/agent-entry.md). Its offline command provider needs no
model credits. An optional [model provider](docs/model-provider.md) selects
host-declared tasks from natural language. [Sequential workflows](docs/agent-workflows.md)
admit the complete plan, verify each step and can bind an earlier verified
result into a later task's input. Optional result requirements stop a later step
unless an earlier verified result equals the requested value.

The original `--describe-agent` exposes four tasks with fixed v1 results.
`--describe-agent-observed` exposes the opt-in five-task v2 catalog used by the
conversation page. Its read task verifies current text against actual observation
evidence, so the same declaration can return different current values.

The separate [task board](docs/taskboard-host.md) uses that same conversation,
provider and execution path for a different TypeScript GUI. It declares task
status reads and one-time completion, with conditional workflows that stop when
a task is already done. Launch it with `--agent-board`; inspect its independent
catalog with `--describe-agent-board`.

## Run A Scoped External GUI Host

The [macOS Accessibility host](docs/macos-ax-host.md) controls an explicitly
selected external application/window. Start with its TextEdit or Calculator
profile, then use [application selection](docs/macos-ax-applications.md),
[control discovery](docs/macos-ax-controls.md) or [widget operations](docs/macos-ax-widgets.md)
for supported layouts. [Auxiliary-process grants](docs/macos-ax-auxiliary-processes.md)
and [bounded waits](docs/macos-ax-observation-wait.md) are explicit opt-ins.

External state checks are snapshot based. They cannot make a read/action pair
atomic with another application or detect every intervening A→B→A change.
Application compatibility requires its own evidence; the
[acceptance archive](docs/acceptance/README.md) records tested layouts and results.

## Packages

| Crate | Responsibility |
| --- | --- |
| `leselang-syntax` | Lexer, parser, source spans and diagnostics |
| `leselang-runtime-core` | Host-neutral values, Fuel, lifetime and protocol primitives |
| `leselang-hir-core` | Typed IR, compilation, evaluation and reply-gated sessions |
| `leselang-hir` | Public native HIR facade |
| `leselang-vm` | Scalar CLI, high-level embedding API, native `Vm` and scoped `LocalVm` facade |

The `embedding` and `native` modules are available without feature flags. Default
and all-features builds use the native implementation; product-only
`leserpent-profile` and `sqlite-journal` features are not available here.

## Development

With pinned dependencies already installed:

```sh
sh scripts/check.sh --list all
sh scripts/check.sh language
sh scripts/check.sh consumer
```

[CONTRIBUTING.md](CONTRIBUTING.md) maps changed layers to checks.
[Testing requirements](docs/testing.md) retain the complete regression and
explicit desktop procedures. Local checks and CI share the
[check groups](scripts/README.md); running them does not install dependencies or
launch GUI applications. Dated desktop evidence is maintained separately from
current setup instructions.

## Scope And Status

The [development tensor](STATUS.md) is the authority for current capability
status, evidence and mainline selection. Architecture guides describe design
boundaries and dated acceptance records preserve observations from individual runs.

LeseLang is an independent native language foundation, initially extracted from
Gewyvern. Its language crates have no Gewyvern, Leserpent, SQLite or GUI product
dependency. A durable runtime, full declared-language parity, broader application
and platform support, and a stable FFI ABI remain separate milestones.
Kyuubiki Workbench owns its adapter and [product acceptance](docs/architecture.md#first-formal-product-trial).
The [paired truss trial](docs/acceptance/agents.md#2026-12-12--workbench-truss-comparison)
compares PWDT and Lese through a real solver and checks what survives an interrupted save.
Native callbacks are trusted code: Fuel does not sandbox them, and cancellation
does not roll back committed external effects. See [security boundaries](SECURITY.md).

The Rust crates, JavaScript bridge, Python and .NET SDKs, and Tauri reference
application in this checkout use version `0.3.8`. The Rust crates use `publish = false`.
Rust consumers can use a local checkout or pin the project's source revision. [Dependency examples](docs/embedding.md#dependency-setup) ·
[Version history and provenance](docs/migration.md#origin)

## License

[MIT](LICENSE). The original copyright notice is preserved.
