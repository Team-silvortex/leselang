# Run a Lese example

Start with [two Effects](two_effects.lese) to see what a grant changes.
For a working application, [choose a host](#choose-a-host) below.

## Run the CLI

From the repository root with [rustup](https://rustup.rs/) installed, run

```sh
cargo fetch --locked
cargo build -p leselang-vm --bin leselang --locked --offline --profile lean --target-dir target
target/lean/leselang run examples/two_effects.lese --allow stdio
```

The CLI prints `first` and `second` on separate lines. Run the last command
again without `--allow stdio`. It exits with status 1 and reports `LSC0001`
on stderr before either print. To inspect the authorized calls, add
[`--trace-effects`](../docs/language.md#trace-host-effects) to the original command.

Use `target/lean/leselang run examples/<file>` with the options below.

| Program | Options | Expected output |
| --- | --- | --- |
| [arithmetic.lese](arithmetic.lese) · call a helper | | `42` |
| [choice_recovery.lese](choice_recovery.lese) · recover from division by zero | | `42` |
| [bounded_loop.lese](bounded_loop.lese) · double four times | | `16` |
| [fold_strings.lese](fold_strings.lese) · sum two string lengths | | `8` |
| [two_effects.lese](two_effects.lese) · issue two ordered calls | `--allow stdio` | `first` then `second` |
| [entry_points.lese](entry_points.lese) · select a function | `--entry preview --allow stdio` or `--entry report --allow stdio` | `42` for preview, `answer: 42` then `report complete` for report |

The compiler checks the entire file, so even `preview` needs the grant
used by `report`. Replace `run` with `check` to compile without executing.

## Choose a host

Each guide includes setup and commands. Start with the smallest example
that answers your question.

| Question | Run | What to check |
| --- | --- | --- |
| How do I embed the VM? | [Rust counter](../docs/embedding.md) | Two host calls return `42`. Both Cargo workspaces compile the [same source](../crates/leselang-vm/examples/embedded_counter.rs). |
| What if an action succeeds but its reply is lost? | [Node review button](../docs/node-agent-host.md#first-gui-workflow) | The in-memory host records one write. The caller reports an uncertain action and withholds verification. |
| Can one caller use two applications? | [Generated Rust and TypeScript inventory bindings](../docs/operation-interface.md#compare-two-inventory-hosts) | Compare the readback and retained writes under the same grants and interruptions. |
| Can I use a page offline? | [Draft and ticket queue](../consumer/javascript/browser/README.md) | Check the DOM and application state after a Wasm session. |
| Can a browser save a native application's selection? | [Shared directory check](../consumer/javascript/browser/README.md#pair-a-native-catalog-with-a-browser-editor) | Interrupt the save, restart either application and check both the original draft and its replacement. |

For other languages, see [SDK support](../packages/README.md).
For native hosts, cross-application experiments and compatibility checks,
see the [independent Consumers](../consumer/README.md). The CLI itself
exposes only the operations listed by `target/lean/leselang describe`.
