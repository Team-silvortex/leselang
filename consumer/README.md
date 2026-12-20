# Independent Consumers

These applications exercise public LeseLang interfaces from outside the main
language workspace. Their independence checks dependency and API compatibility;
all workspaces still share the repository's ignored `target/` cache.

## Choose An Example

For a first run, [choose a task and check its output](../examples/README.md).
Use the table below to find the implementation or inspect its tests.

| Application | Entry and checks |
| --- | --- |
| Rust in process | [Embedding](../docs/embedding.md) and [native host protocol](../docs/host-protocol.md). [Cargo.toml](Cargo.toml) builds the [counter](../crates/leselang-vm/examples/embedded_counter.rs), native counter and protocol hosts from the VM's own example sources. |
| Rust agent | [Catalog agent](examples/catalog_agent.rs) and [run instructions](../docs/agent-workflow.md). It launches a selected host as a subprocess without a model call. |
| Generated inventory bindings | [Rust](examples/mapped_inventory/main.rs) · [TypeScript](javascript/agent/stock-tasks.mjs) · [one caller](javascript/agent/direct-tasks.mjs) · [paired tests](javascript/tests/direct-task-parity.test.mjs) |
| JavaScript | [Rust-launched application](../docs/javascript-sdk.md#run-the-independent-javascript-consumer) · [Node-owned agent](../docs/node-agent-host.md) · [application operations](../docs/application-operations.md) · [browser and Wasm](javascript/browser/README.md) |
| Other worker bindings | [C# comparison with Rust and Node](../docs/dotnet-host.md#compare-the-three-hosts) · [Python, C and C++](../docs/operations-host-protocol.md#python-c-and-c-consumers) |

## Source Map

- The Rust [test targets](tests/) and the VM compile [shared conformance cases](../fixtures/rust/README.md) independently. The [Consumer examples](examples/) own the catalog agent and application endpoints.
- [Node application code](javascript/agent/) is separate from [Node tests](javascript/tests/). The [browser Consumer](javascript/browser/) has its own setup. Shared catalog and generated-program samples live in [host semantics](../fixtures/host-semantics/README.md).
- Experimental [host discovery](../docs/host-directory.md) and [delegated jobs](../docs/host-delegation.md) live in [directory/](javascript/agent/directory/) and [delegation/](javascript/agent/delegation/). The independent [Rust executor](rust-jobs/) keeps SQLite local to the application. See [recovery evidence](../docs/recovery-proof.md) and [account changes](../docs/account-pairing.md) for the shared failure cases.
- [Batch observations](../docs/batch-evidence.md) check [missing decisions](javascript/agent/batch-observation.mjs) and [per-request results](javascript/agent/result-sources.mjs).

## Check Compatibility

From the repository root, with pinned dependencies installed:

```sh
sh scripts/check.sh consumer
sh scripts/check.sh javascript
sh scripts/check.sh registered
sh scripts/check.sh node-consumer
```

The Rust group includes the catalog-agent example's unit tests explicitly;
ordinary `cargo test --manifest-path consumer/Cargo.toml` does not execute those
example tests. The JavaScript group builds/verifies the SDK and Tauri frontend;
the Node group then executes the independent application through the real VM.
The [check guide](../scripts/README.md) gives exact prerequisites and commands.
None of these groups launches a GUI or contacts an external model service.
