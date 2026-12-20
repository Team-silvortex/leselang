<div align="center">

<img src="docs/brand/pulse.svg" width="38%" alt=""><img src="docs/brand/lese-pulsar.png" width="24%" alt="Lese Pulsar"><img src="docs/brand/pulse.svg" width="38%" alt="">

# LeseLang

**Let agents use a GUI like a CLI.**

[Quick start](#try-it) · [Guide](docs/using-lese.md) · [SDKs](packages/README.md) · [Docs](docs/README.md) · [中文](README.zh-CN.md)

</div>

LeseLang is a typed language you can embed in a GUI or CLI application.
Your app declares the operations it supports. An agent reads that catalog,
chooses a task and supplies its inputs. The host authorizes each call in
the Lese program and checks what actually changed.

## One button, three outcomes

> Mark this report as reviewed. Tell me what changed.

The [review button example](docs/node-agent-host.md#first-gui-workflow) starts
with a pending report. The [first program](fixtures/host-semantics/tauri-board-complete-review.lese)
requests a click on the button at the revision it observed. A fresh session
then runs this [read-only program](fixtures/host-semantics/tauri-board-read-review.lese) to check the result.

```lese
fn main() = bind(
  task_object: gui.find(
    name: "review"),
  body: bind(
    task_state: gui.observe(
      target: task_object),
    body: field(value: task_state,
      name: "value")))
```

Try the same request with read-only access, then grant the click. In the
third run, let the handler write the change and then throw an error.

| Click reply | Writes | State | Pass |
| --- | ---: | --- | --- |
| `rejected` | 0 | `pending` | No |
| `ok` | 1 | `done` | Yes |
| `uncertain` | 1 | `done` | No |

**Both writes left the report marked as reviewed.** Only the second run
passed verification. In the last run, the agent can report the current
state but cannot confirm its own attempt. Retrying could write twice.

<details>
<summary><strong>Run all three cases with Node.js and the Rust VM</strong></summary>

Follow the [one-time setup](docs/node-agent-host.md#build-and-run) for Node.js 24,
the JavaScript SDK and the worker. Each command starts with a fresh in-memory
button. No model account or desktop access is required.

```sh
node consumer/javascript/first-gui.mjs
node consumer/javascript/first-gui.mjs --allow-review
node consumer/javascript/first-gui.mjs --allow-review --fail-after-commit
```

Run the commands separately. The first and third exit with status 1 as
expected. Compare `click.status`, `readback.value`, `application.completions`
and `verified` in each JSON record. The [full walkthrough](docs/using-lese.md)
also covers a user reopening the report between the click and the read.

</details>

## Try it

For a first run with just Rust, clone the repository and install
[rustup](https://rustup.rs/). The checkout pins Rust 1.98.0.
From the repository root, build the CLI and run two examples.

```sh
cargo fetch --locked
cargo build -p leselang-vm --bin leselang --locked --offline --profile lean --target-dir target
target/lean/leselang run examples/arithmetic.lese
target/lean/leselang run examples/two_effects.lese --allow stdio
```

[Arithmetic](examples/arithmetic.lese) returns `42`. The [second program](examples/two_effects.lese)
prints `first` and `second` on separate lines. Remove `--allow stdio` and
the CLI refuses the program before either print. Add `--trace-effects` to
the authorized run to [follow each call](docs/language.md#trace-host-effects).

Use `target/lean/leselang describe` to inspect the CLI's catalog. The
`gui.*` operations above come from the review app's host. Each host defines
its own [catalog](docs/host-discovery.md) and can describe
[tasks and verification conditions](docs/host-semantics.md).

## Choose a starting point

| Build | Start here |
| --- | --- |
| A Lese program | [Language and CLI](docs/language.md) · [Examples and expected output](examples/README.md) |
| An embedded Rust host | [Embedding guide](docs/embedding.md) · [Two-Effect counter](crates/leselang-vm/examples/embedded_counter.rs) |
| A JavaScript or TypeScript app | [JS SDK](docs/javascript-sdk.md) · [GUI controls](docs/registered-tasks.md) · [Typed commands](docs/application-operations.md) |
| An agent calling a predefined task | [Generate bindings and a task catalog from Rust or TypeScript](docs/operation-interface.md) |
| A C#, Python, C or C++ host | [.NET](docs/dotnet-host.md) · [Python](packages/python/README.md) · [C11 and C++17](packages/native/README.md) |
| An agent workflow | [Offline catalog agent](docs/agent-workflow.md) · [In-app entry](docs/agent-entry.md) · [Verified steps](docs/agent-workflows.md) |
| A new language binding | [Host SDKs](packages/README.md) · [Scalar operations](docs/operations-host-protocol.md) · [GUI objects](docs/host-protocol.md) |

### How a host stays in control

A request to call a host operation is an **Effect**. The VM pauses at each
Effect. The host drives the session explicitly.

**`poll` → `authorize` → `dispatch` → `accept`**

The host checks live permissions, performs the operation and returns a reply.
Only a matching, validated reply lets evaluation continue on a later poll.
The host owns scheduling and recovery. Lese never retries a write automatically.
Cancellation leaves committed changes in place. Fuel bounds VM work, while
native callbacks remain trusted code. [Security boundaries](SECURITY.md) ·
[Session logs](docs/session-logging.md) · [Long-running jobs](docs/guarded-jobs.md)

### Embed from Rust

```sh
cargo run --example embedded_counter --locked --offline --profile lean
```

After the fetch above, this example registers a callback, drives two Effects
and returns `42`. The lower-level `OperationCatalog`, `Vm` and `LocalVm` APIs
remain available. [Rust embedding](docs/embedding.md) · [VM benchmarks](benchmarks/README.md#two-effect-vm-sessions)

### Run a real GUI host

The [AppKit host](docs/appkit-host.md) controls native buttons and text fields
on macOS 14+. The [browser examples](consumer/javascript/browser/README.md)
run the compiler and VM offline in Wasm. [Call a ticket and save its number](consumer/javascript/browser/README.md#call-a-ticket-and-save-it-in-the-other-page)
in a second page. A stale display stops the workflow before the draft changes.
Try [two separately authorized tabs](consumer/javascript/browser/README.md#run-the-workflow-in-independent-tabs).

### Control TypeScript in a real WebView

The [Tauri host](hosts/tauri/README.md) lets you try an offline agent in a
macOS WebView. The [task board](docs/taskboard-host.md) uses the same
conversation entry with a different set of controls. You can also connect
a [model provider](docs/model-provider.md).

### Run a scoped external GUI host

The [macOS Accessibility host](docs/macos-ax-host.md) scopes access to a
selected app and window. Observations are snapshots. Another process can change
the target between observation and action. [Tested layouts](docs/acceptance/README.md) ·
[Adapter guides](docs/README.md#reference-hosts)

## Scope and status

[Upgrade to 0.5.0](docs/versioning.md#upgrade-from-049-to-050) · [Registered releases](docs/versioning.md) · [0.5.0 roadmap](docs/roadmap-0.5.0.md)

The [0.5.0 candidate](docs/acceptance/README.md#2026-12-20--leselang-050-release-candidate)
reduces the work needed to deliver an Effect on a local stream. Node still
starts a fresh worker by default. For repeated scalar tasks on one endpoint,
[sequential workers](docs/operations-host-protocol.md#sequential-workers)
can reuse a process and, with v2, the last compiled program.

In the [recovery example](docs/host-delegation.md#recover-after-all-participants-exit),
the Rust executor can exit before the caller reads its first reply. The launcher
now preserves a pending startup error. A late readiness message cannot register
a dead executor. A new reader needs its own grant to check what happened.

[One offline caller](docs/operation-interface.md#compare-two-inventory-hosts)
ran inventory tasks on Rust and TypeScript hosts with matching outcomes and
retained writes in 14 paired cases. The [generated review task](docs/operation-interface.md#bind-a-review-task-to-one-visit)
also shows how to keep a late result from reaching a new visit to the same item.

**Project version 0.5.0** · [Source revision `dea5b4e`](https://github.com/Team-silvortex/leselang/commit/dea5b4e52addb7aa17a43eb6b439f91d85c13aae)

For reproducible builds, use the [registered source pin](project/version.json).
The Rust crates use `publish = false`. See [dependency setup](docs/embedding.md#dependency-setup)
and the [upgrade checklist](docs/versioning.md#upgrade-from-049-to-050).
The independent Rust Consumer exercises [lost replies](docs/architecture.md#reconciling-an-independently-committed-operation)
and [interrupted cancellation](docs/architecture.md#interrupted-cancellation-intent).

Rust provides the reference compiler and VM. Nuis is the only planned native host.
The language core is independent of application frameworks and products.
[Host direction](docs/architecture.md#host-direction) · [Project status](STATUS.md) ·
[Development mainline](docs/development-mainline.md) · [Workbench truss trial](docs/acceptance/agents.md#2026-12-12--workbench-truss-comparison)

## Repository Map

| Location | Contents |
| --- | --- |
| [`crates/`](crates) · [`examples/`](examples) | Syntax, runtime contracts, HIR, VM, CLI and sample programs |
| [`packages/`](packages/README.md) · [`hosts/`](hosts/README.md) | Language bindings, standalone worker and GUI adapters |
| [`consumer/`](consumer/README.md) · [`fixtures/`](fixtures) | Independent applications and shared conformance cases |
| [`docs/`](docs/README.md) · [`benchmarks/`](benchmarks/README.md) | Guides, protocols, acceptance records and measurements |
| [`scripts/`](scripts/README.md) · [`project/status/`](project/status/catalog.json) | Local and CI checks, capability inventory and evidence |

### Packages

The five [language crates](crates) build independently of GUI frameworks.
The SDKs use the public host contracts. See the [package guide](packages/README.md)
for each language's entry point and the [independent applications](consumer/README.md)
for the cases each binding exercises.

## Feedback

Share questions and bug reports in [GitHub Issues](https://github.com/Team-silvortex/leselang/issues).
Include the source revision, platform and a minimal example. For security
concerns, follow [SECURITY.md](SECURITY.md) and keep sensitive details private.

## Development

With [prerequisites](CONTRIBUTING.md#verification) installed, list the
available checks and run the language and independent Rust Consumer suites.

```sh
sh scripts/check.sh --list all
sh scripts/check.sh language
sh scripts/check.sh consumer
```

[Contributing](CONTRIBUTING.md) · [Architecture](docs/architecture.md) ·
[Testing](docs/testing.md) · [CI](https://github.com/Team-silvortex/leselang/actions/workflows/ci.yml) ·
[Project history](docs/migration.md#origin)

## License

[MIT](LICENSE). The original copyright notice is preserved.
