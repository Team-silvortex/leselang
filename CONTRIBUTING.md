# Contributing

Keep the language foundation independent of host products. New operations belong
in a host adapter unless they are genuine language or generic protocol primitives.
Do not add a GUI toolkit, account service, product DTO or persistence policy to
the language crates. Existing native APIs and tests are the executable contract;
historical extraction notes do not override current code.

## Source Organization

Use the [repository map](README.md#repository-map) and
[architecture](docs/architecture.md#repository-organization) to choose the
owning layer. Shared catalog/source goldens belong in
[`fixtures/host-semantics/`](fixtures/host-semantics/README.md); application
declarations remain in `hosts/`, and single-application test data remains beside
its tests. Preserve golden bytes during a structural move. Update all Rust
`include_str!` paths, JavaScript fixture URLs and documentation links together.

For Rust conformance tests shared by the language crates and the independent
Consumer, keep one [test body](fixtures/rust/README.md) and compile it through
both workspaces. Keep workspace-specific adapters beside the local test entry.

### Examples

Start with the [example guide](examples/README.md). Extend a working example
when only the input, grant or interruption changes. Put additional failure
cases in tests, shared expectations in `fixtures/` and timing workloads in
`benchmarks/`. Keep exploratory output under `target/`.

Prefer a focused regression for a reported problem. Add a runnable
example only when an actual integration needs guidance that the existing
examples cannot provide. Link its setup, expected result and verification
from the guide. Keep CLI programs in `examples/`
with [CLI output checks](crates/leselang-vm/tests/cli.rs). Keep host examples
beside their application, with Node tests in `consumer/javascript/tests/`.
When two examples start answering the same question, keep one source and
preserve documented commands. Leave dated results in the acceptance archive.

### Package boundaries

Keep public package and module entry points stable when moving private code.
For the JavaScript SDK, verify the actual packed artifact and an external
Consumer, including declarations and private relative imports. The Tauri build
must copy the compiled SDK module tree recursively. Edit TypeScript under
`frontend/src/` and pages under `frontend/public/`; tests live in
`frontend/tests/`, and `frontend/dist/` is generated. Desktop-only Rust code
belongs in `hosts/tauri/src/desktop/`; portable host APIs must continue to build
with `--no-default-features`.

## Strict test-driven development

Develop each bug fix or new behavior in a red, green, refactor cycle.

1. **Red.** Before editing the implementation, write or select a focused test
   for one observable outcome. Run it against the current implementation and
   confirm the expected failure. If it passes, check whether the contract is
   already met or the test missed the triggering condition. Resolve unrelated
   build or environment failures and rerun before proceeding.
2. **Green.** Make the smallest implementation change that satisfies the
   contract. Run the same test with the same assertions and fixture.
3. **Refactor.** Once green, simplify where helpful. Rerun the focused test
   after any refactor, then run the affected groups listed under Verification.
   Start the next behavior with its own red test.

For a shared protocol change, express the expected behavior in the
language-independent fixture and exercise it through the affected Consumers.
For interruption bugs, control the order of events and assert the caller's
result **and** the state the host actually retained. For example, start a
meter at 10 and interrupt a write of 1 on either side of its commit. Check
the final balance and the exact number of writes in each case.

In the change summary or PR, give the focused test command, the observed red
failure, the green result and the affected regression group results.
For a behavior-preserving refactor, establish a green baseline first, adding
a test for the existing behavior if coverage is missing. For documentation
edits, run the applicable documentation checks.

## Verification

Record a capability change in its [development tensor](docs/development-tensor.md)
cell alongside its scoped contract, evidence and next acceptance gate. Register new
coordinates in the coverage inventory. Review changes to ordered mainline goals
in `project/status/milestones.json`. Keep dated receipts in the acceptance archive.

Select the smallest complete set of checks for the layers changed. From the
repository root, inspect the shared local/CI entry point before running it:

```sh
sh scripts/check.sh --list all
sh scripts/check.sh --list language
sh scripts/check.sh language
```

| Changed layer | Check groups |
| --- | --- |
| Documentation navigation, acceptance records or local link checker | `docs` |
| Development catalog, evidence identity, mainline goals or planning CLI | `tensor` and the cell's validation command when its capability changes |
| Language, runtime contracts or Rust public APIs | `language`, `consumer`; also `smoke` after its AppKit/AX build prerequisites, and affected hosts when contracts change |
| Independent Rust catalog agent | `consumer`; include its affected host groups |
| Shared operation signatures, scalar encoding or worker operation profile | `consumer`, `registered`, `javascript`, `node-consumer`, `dotnet-consumer`, `scalar-consumers` |
| Host interruptions, receipt selection or verification across Rust, Node and C# | `operation-evidence` and the affected SDK and Consumer groups |
| Python, C or C++ meter Consumers | `scalar-consumers` on macOS or Linux |
| C# operation library or Consumer | `dotnet-consumer` on Windows (Git Bash/MSVC), macOS or Linux using the .NET 10 SDK |
| Registered-object Rust core or standalone worker | `registered`, `consumer`, `node-consumer`, `tauri-portable`; include `tauri-desktop` on macOS for shared execution changes |
| JavaScript SDK or Tauri frontend | `javascript`, `node-consumer`; include `tauri-portable` when the transport or task contract changes |
| Browser Wasm adapter or standalone web Consumers | `browser-wasm` with the Wasm target, bundler and a JSPI-capable Chromium browser |
| AppKit adapter | `appkit`, plus `language` and `consumer` for shared behavior |
| macOS Accessibility adapter | `macos-ax`, plus `language` and `consumer` for shared behavior |
| Tauri Rust host | `tauri-portable`; also `tauri-desktop` on macOS for desktop changes |
| Full portable/build regression | `all`; platform-specific checks follow the script's documented conditions |

The [script guide](scripts/README.md) lists prerequisites and exact group scope.
Checks use the pinned toolchain, offline dependencies and the shared `lean`
profile. They do not install packages or launch GUI applications. Fetch/install
pinned dependencies deliberately before the first run. Real desktop procedures
remain explicit in the relevant host guide, including permission and application
state requirements.

[Testing and compatibility requirements](docs/testing.md) retain the complete
language, Consumer, agent and adapter regression requirements, check-group
entry points, and separate desktop checks. Follow the requirements for each changed
boundary; a successful build alone is not verification of application behavior.
Record dated acceptance in [the archive](docs/acceptance/README.md), preserving
platform, source, failure and partial-effect scope. Do not infer online model
acceptance from local protocol fixtures.

## Build Output And Cleanup

Run repository commands with the pinned toolchain and `--profile lean`. Each
workspace defines this development profile with debug information and incremental
compilation disabled. Cargo's target directory is the parent of its profile
directories: the repository target root is `target/`, and the `lean` profile's
output is `target/lean/`. If an explicit path is needed, use
`--target-dir target --profile lean` from the repository root. Setting
`--target-dir target/lean` creates another target root: a default development
build then lands in `target/lean/debug/`, and a lean build in
`target/lean/lean/`. See Cargo's [build cache layout](https://doc.rust-lang.org/stable/cargo/reference/build-cache.html).

`CARGO_TARGET_DIR`, `CARGO_BUILD_TARGET_DIR` or a command-line override can change
the effective root. Before diagnosing duplicate outputs, inspect
`target_directory` from `cargo metadata --no-deps --format-version 1 --locked --offline`
in the relevant workspaces. Each should resolve to this repository's
`target/`. Keep one cache root for normal checks instead of assigning directories
per command. The AppKit bundle script explicitly passes the repository target
root to Cargo, so its build and subsequent binary copy use the same location
even when the environment overrides the usual configuration. Cargo documents
these overrides in its [configuration reference](https://doc.rust-lang.org/stable/cargo/reference/config.html).

When no builds are running, inspect unwanted development outputs before removing
them. From the repository root, after confirming the effective target directory:

```sh
cargo clean --profile dev --dry-run
cargo clean --profile dev
```

This removes the development/test `debug/` output while retaining `lean/`.
Review the dry-run output before the destructive command. Several fingerprints
for the same crate can be valid results of tests, checks, features and separate
workspace dependency graphs; do not prune individual files in `deps/`,
`.fingerprint/` or `build/` by name or timestamp. If a historical command created
a different target root, first establish its exact path and contents before
cleaning it. Do not remove the whole repository `target/` as routine maintenance:
it also holds demo bundles and desktop fixture documents, which may still be
open in another application. Repository cleanup does not require deleting the
user's global Cargo registry or other projects' caches.

Downstream applications can run an existing worker directly from
`target/lean/leselang-agent-worker` or `target/lean/examples/agent_worker`.
For a checkout serving these applications, measure `du -sk target target/lean`
before and after cleanup. The following helper (Python 3.11+) computes which
dependencies the native Tauri desktop build adds to the portable build. It
protects every package name in the other workspaces' tracked lockfiles,
since Cargo may clean multiple versions of the same package. Its preview
checks the paths Cargo would remove under the shared lean dependency cache.

```sh
python3 scripts/clean-desktop-cache.py
python3 scripts/clean-desktop-cache.py --apply
```

The second command runs Cargo clean after checking its preview. The next
desktop build recompiles those dependencies. Keep named workers, `.app`
bundles, offline Wasm pages and unique evidence. A quick downstream check
is to run `node scripts/compare-registered-gui.mjs` against the existing
binaries before issuing another Cargo build.

For a larger cleanup on macOS or Linux with Python 3.11+, preview the complete
compiler caches under this checkout's `target/`. Run only while builds and
other cache maintenance are idle. By default the preview covers `lean`,
`release` and `wasm32-unknown-unknown/release`. Use `--profile lean`,
`--profile release` or `--profile wasm` on both commands to narrow it.

```sh
python3 -B scripts/clean-build-cache.py
python3 -B scripts/clean-build-cache.py --apply
```

The tool checks Cargo tags, locks every selected profile and inspects the
trees before removing whole `deps/`, `build/`, `.fingerprint/` and
`incremental/` directories. Named outputs, bundles, offline pages and
`target/verification/` stay in place. The estimate counts file
blocks and may include hard links. The next build recompiles dependencies.
If the tool refuses a layout or lock, inspect the preview error first.

The default also keeps all of `examples/`. To include cached copies of
example executables in the same cleanup, preview the extra files first.

```sh
python3 -B scripts/clean-build-cache.py --profile lean --include-example-cache
python3 -B scripts/clean-build-cache.py --profile lean --include-example-cache --apply
```

The option requires a named executable and its Cargo dep-info in the
same profile. For a binary ending in a 16-digit hexadecimal hash, the
corresponding `.d` must refer to both the dep-info file and the binary
at their current paths. Only that pair is added to the cleanup. The
named executable, its dep-info, hard-linked binaries and unmatched files
remain available. The option also clears the regular compiler caches
for the selected profiles. Recheck the worker paths used by downstream
applications before running another build.

### Verification storage

Use the optional runner for acceptance work that needs a separate place for
temporary builds and retained evidence. It runs from the checkout root on
macOS or Linux with Python 3.11+. For example, with the three independent
Consumers already built, run

```sh
python3 -B scripts/verification_storage.py run --capture registered-gui -- node scripts/compare-registered-gui.mjs
python3 -B scripts/verification_storage.py sweep
```

Each invocation creates a unique directory under
`target/verification/managed/`. Write reports, receipts and required inputs to
`$DEV_EVIDENCE_DIR`. The registered GUI and operation evidence comparisons
write each Consumer's JSON there when run through this tool. Use
`$DEV_SCRATCH_DIR` only for disposable copies and temporary builds.
Other commands keep their normal output paths unless they explicitly use
these variables. The runner records the starting Git
revision, worktree status, timestamps and command exit code. The host's own
evidence still determines whether an operation succeeded.

By default the command inherits the terminal and the receipt omits arguments
and output. Only use `--capture` for output suitable for local storage. It
merges stdout and stderr and saves a compressed copy in `evidence/output.log.gz`.
Use `run --pin` for release candidates or add a `KEEP` file beside
`receipt.json` to retain the whole run.

The preview lists eligible scratch by suite, run ID and logical bytes.
After reviewing it, use `python3 -B scripts/verification_storage.py sweep --apply`
while independent jobs are idle. The sweep requires an exclusive lock and
removes only unchanged scratch from successful unpinned runs older than seven
days. It always keeps the two most recent eligible successes per suite.
Failures, incomplete runs, links, changed scratch and unrecognized layouts
stay in place. Receipts, evidence and all older unmanaged directories remain
untouched. Keep durable release records in the
[acceptance archive](docs/acceptance/README.md) before removing a checkout
or running an unrestricted Cargo clean.

### Benchmark samples

After a paired benchmark, verify the committed sample archive against the
uncompressed samples by SHA-256 before discarding duplicate NDJSON. Keep
unique raw measurements, build identities and acceptance logs. Once the
runtime archive digest and results are recorded, the isolated runtime used
for the comparison and its downloaded installer can be removed together.

## Changes And Releases

Keep changes in the owning crate, add a focused regression, and validate the
separate consumer whenever public types, features or ownership change. Test
partial effects, stale replies and cancellation as well as the success path.
Never present a source budget as preemption of arbitrary native callbacks.

The [published baseline](project/version.json) identifies the project version
and the implementation commit. Follow the [release-line procedure](docs/versioning.md)
to register a baseline, verify mixed-version Consumers and inventory artifacts.
When documenting a new project version, update the [README](README.md#leselang), documentation
index, status overview and pinned dependency example to match that revision.
When changing Rust package versions, update all five crate manifests, the
separate Consumer and reference hosts together. The repository-boundary test
checks their package identity. Operation, protocol and checkpoint schemas
carry their own compatibility versions.
Workspace lockfiles are tracked. Update them intentionally when packages or dependencies change.
Keep MIT metadata and the LICENSE notice. Crates are not yet registry-publishable.
Before enabling publication, choose the package versioning policy, specify
versioned inter-crate dependencies, review the package contents and record
the repository URL in the crate metadata.

The product repository retains a compatibility baseline during handoff. Do not
develop separate native implementations in both repositories; record deliberate
backports until the product consumes an immutable Leselang revision. See
[the migration checklist](docs/migration.md).
