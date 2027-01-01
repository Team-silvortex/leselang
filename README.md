<div align="center">

<a href="https://team-silvortex.github.io/leselang/"><img src="docs/brand/cover.webp" width="100%" alt="Let agents use a GUI like a CLI."></a>

# LeseLang

**Project version 0.5.3** · [Source revision `4bf946f`](https://github.com/Team-silvortex/leselang/commit/4bf946f7304e55247e1cd7b174502834cfd5a697) [![CI](https://github.com/Team-silvortex/leselang/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Team-silvortex/leselang/actions/workflows/ci.yml)

[**Playground ↗**](https://team-silvortex.github.io/leselang/#playground) · [CLI](#try-it) · [Guide](docs/using-lese.md) · [SDKs](packages/README.md) · [Docs](docs/README.md) · [中文](README.zh-CN.md)

</div>

LeseLang is a typed language you can embed in a GUI or CLI app. Your app
publishes a catalog of operations. An agent picks a task and supplies its
inputs. The app authorizes each call and reads back what changed.

## One button, three outcomes

> Mark this report as reviewed. Tell me what changed.

[Try the review button](https://team-silvortex.github.io/leselang/#playground)
with a fresh report each time. In browsers with WebAssembly JSPI, the
[host](site/demo.mjs) runs the Rust VM locally. Other browsers show the
reference results.

| Click | Readback | Pass |
| --- | --- | --- |
| Allow once<br>`ok` | 1 write<br>`done` | Yes |
| Read only<br>`rejected` | 0 writes<br>`pending` | No |
| Lost reply<br>`uncertain` | 1 write<br>`done` | No |

**What if the click worked but the reply never arrived?** The agent can tell
you the report is marked as reviewed. It can't confirm that its own request
succeeded. Clicking again could write twice.

The [first program](fixtures/host-semantics/tauri-board-complete-review.lese)
asks to click the button at the revision it observed. A fresh session runs
this [read-only program](fixtures/host-semantics/tauri-board-read-review.lese)
to check the result.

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

<details>
<summary><strong>Run all three cases with Node.js and the Rust VM</strong></summary>

For the [Node example](docs/node-agent-host.md#first-gui-workflow), follow
the [one-time setup](docs/node-agent-host.md#build-and-run) for Node.js 24,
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

[Upgrade to 0.5.3](docs/versioning.md#upgrade-from-052-to-053) · [Registered releases](docs/versioning.md) · [Protocol map](docs/protocol-map.md) · [0.6.0 roadmap](docs/roadmap-0.6.0.md)

The [0.5.3 candidate](docs/acceptance/README.md#2027-01-01--leselang-053-release-candidate)
reduces allocations during Node task verification and lets sequential workers
read directly from supported local streams. The worker protocols stay the same.
In the [browser editor](docs/acceptance/javascript.md#2026-12-29--handing-back-an-edited-draft),
a person can interrupt a save, edit the draft and hand back the remaining work.
The agent needs a fresh grant and must use the edited text.

In the [recovery example](docs/account-pairing.md), switching accounts
and switching back retires a pending read. A new session needs fresh
read authority to check the result. [Optional traces](docs/host-directory.md#trace-calls-and-grants)
distinguish a missing reply from a late reply discarded by the caller.
Recovery does not repeat the write.

[One offline caller](docs/operation-interface.md#compare-two-inventory-hosts)
ran inventory tasks on Rust and TypeScript hosts with matching outcomes and
retained writes in 14 paired cases. The [generated review task](docs/operation-interface.md#bind-a-review-task-to-one-visit)
also shows how to keep a late result from reaching a new visit to the same item.

For reproducible builds, use the [registered source pin](project/version.json).
The Rust crates use `publish = false`. See [dependency setup](docs/embedding.md#dependency-setup)
and the [upgrade checklist](docs/versioning.md#upgrade-from-052-to-053).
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
