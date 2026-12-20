# Shared Rust conformance tests

The language crates and the independent Rust Consumer compile the same public
API scenarios in separate Cargo workspaces. Each keeps its own test targets,
dependency graph and feature selection. A target uses `include!` at its root
so existing test names, including exact subprocess filters, stay valid.
Keep this directory with the checkout when copying the tests or the
`protocol_hosts` example. The published host APIs have no fixture dependency.

The three [VM examples](../../crates/leselang-vm/examples/) follow the same
ownership rule. The [Consumer manifest](../../consumer/Cargo.toml) points to
those sources directly. [The boundary check](../../consumer/tests/repository_boundary.rs)
verifies both workspaces still build the same files. The [embedding
guide](../../docs/embedding.md) runs the counter both ways. The full
[smoke group](../../scripts/README.md) also needs the AppKit and macOS AX host builds.

| Folder | What belongs here |
| --- | --- |
| `runtime-core/` | Dispatch, continuation, ownership and group invariants |
| `hir/` | Source preparation, evaluation and saved groups |
| `vm/` | Native pipelines and the reference protocol host used by tests and examples |

Edit a shared assertion once here. Keep application-specific adapters and
independent acceptance cases beside the corresponding workspace tests.
For example, [the mixed pipeline](vm/native_host_pipeline/mixed.rs) loads
`tests/support/native_group_checkpoint.rs` from the compiling manifest.
The Consumer owns its separate process and revocation scenarios, and its
[nested saved groups](../../consumer/tests/saved_group/nested.rs) remain local.

Run both sides from the repository root. The language check also runs
`rustfmt` on these roots and their child modules because Cargo formatting
does not follow `include!`.

```sh
sh scripts/check.sh language
sh scripts/check.sh consumer
```
