# Development Checks

Use `python3 scripts/clean-desktop-cache.py` to preview Tauri-only dependencies.
For whole compiler caches, `python3 -B scripts/clean-build-cache.py` previews
the local lean, release and Wasm profiles while preserving named outputs
(macOS or Linux, Python 3.11+). Add `--include-example-cache` to include
hashed copies of example executables with matching dep-info. Review the
preview before repeating the same command with `--apply`.
For acceptance runs, [verification storage](../CONTRIBUTING.md#verification-storage)
separates temporary build copies from retained records.
`python3 -B scripts/verification_storage.py sweep` previews expired scratch only.
Test the cleanup tools on temporary directories
with `python3 -B -m unittest discover -s scripts/tests -p 'test_clean_*.py'`.
[Build output and cleanup](../CONTRIBUTING.md#build-output-and-cleanup)

`check.sh` is the shared local and CI entry point. It runs from the repository
root even when invoked from another directory. Select a group rather than
copying a second list of Cargo commands:

```sh
sh scripts/check.sh --list consumer
sh scripts/check.sh consumer
sh scripts/check.sh javascript
```

Use `--help` for every group or `--list all` to inspect the checks applicable to
the current platform. Listing performs no builds and creates no directories.
`all` runs the groups sequentially and stops at the first failure. Individual
commands and their full output remain visible; failures retain their exit code.

Install the pinned Rust and npm dependencies as described in
[the testing guide](../docs/testing.md) first. The runner expects those
dependencies to be available offline. Package tests install local artifacts
in temporary applications. Cargo checks use the repository's pinned toolchain,
`--locked --offline --profile lean` and an explicit shared `target/` directory.
This prevents environment target overrides from creating a second cache or
causing offline plan checks to run a different executable.
The optional benchmarks and portable task worker use `--release`.

| Group | Coverage / prerequisite |
| --- | --- |
| `docs` | Check local Markdown links, heading fragments and images across project guides, including the [acceptance archive](../docs/acceptance/README.md). Every CLI program needs a link from the [example guide](../examples/README.md). Excludes generated output, installed dependencies and the two imported provenance snapshots. Includes checker tests. Requires Python 3.8+ and its standard library. |
| `versions` | Check the published source pin, component manifests and locks, and exercise the build inventory CLI. See [release lines and upgrade checks](../docs/versioning.md). |
| `tensor` | Standalone Rust development tool, checked catalog and evidence identities, hierarchy and task selection |
| `language` | Main workspace and shared Rust fixture formatting, all-feature tests and strict Clippy |
| `consumer` | Check formatting, tests and strict Clippy for the Rust interface SDK, independent Rust Consumer and [native jobs executor](../consumer/rust-jobs/). Includes catalog-agent example tests. Fetch all three locked workspaces first. Bundled SQLite needs a C compiler. This group runs without Node. |
| `scalar-consumers` | Check the Python scalar SDK from a separate application and compile the public wire codec for C11 and C++17. Run all three meter hosts against the real worker, including grant refusal, failure after a write and the `u64` balance boundary. Requires Python 3.8+, C and C++ compilers, pkg-config and cJSON development files. [Setup and scope](../docs/operations-host-protocol.md#python-c-and-c-consumers) |
| `dotnet-consumer` | Worker challenge and reply checks, native .NET 10 Consumer, shared two-Effect fixture and failure paths. Windows uses Git Bash, MSVC and native `.exe` files. Restore uses the installed .NET reference packs and a local source. |
| `registered` | Standalone Rust host/worker, dependency boundary, strict Clippy and a separate Rust Consumer |
| `registered-gui` | Exercise the [first GUI workflow](../docs/node-agent-host.md#first-gui-workflow), then compare Rust, Node and C# on the [shared registered GUI fixture](../fixtures/registered-gui/README.md). Requires the SDK and Node Consumer npm dependencies, pinned Cargo dependencies and .NET 10. Writes each Consumer's observations under `target/verification/gui-consumers.*`. |
| `operation-evidence` | Compare selected receipts, host interruptions, retained writes and fresh read-only lookups across Rust, Node and C# using the [shared fixture](../fixtures/application-operations/operation-evidence.json). Requires the same dependencies as `registered-gui`. Writes each Consumer's observations under `target/verification/operation-evidence.*`. |
| `portable-tasks` | Opt-in [qualification](../docs/acceptance/portable-tasks.md) outside `all`. Verify the archived comparisons, build the Release worker, install the packed Node SDK and resolve the Rust SDK by path in a temporary application. Check both endpoints, worker reuse and changed signatures. Requires Node 24.6+, npm, the JS SDK build dependencies and the registered worker and Consumer Cargo dependencies. Run the [0.4.0](../docs/acceptance/portable-tasks.md#run-040-callers) and [0.4.9](../docs/acceptance/agents.md#delivery-and-interruption-checks-on-both-builds) caller matrices separately with the corresponding artifact pairs. |
| `benchmark-inventory` | Opt-in Release comparison of generated and manual Rust and TypeScript inventory bindings. Requires the Rust interface SDK, Consumer, registered worker and JavaScript SDK and Consumer dependencies. [Method and raw samples](../benchmarks/inventory/README.md). |
| `benchmark-worker-reuse` | Compare fresh and sequential Release workers on the same generated Node inventory tasks. Requires registered worker, JavaScript SDK and Node Consumer dependencies. [Method and raw samples](../benchmarks/worker-reuse/README.md). |
| `benchmark-effect-exchange` | Build a separate Release worker, test the timing hooks and measure inventory Effect exchanges in both sequential modes. Same prerequisites as `benchmark-worker-reuse`. [Timing boundaries and replay](../benchmarks/effect-exchange/README.md). |
| `benchmark-registered-gui` | Opt-in Release timing of the same three Consumers, including successful, failed and cancelled tasks. Accepts `--warmup N --samples N`. Add `--worker-phases` for the Node and C# worker breakdown. Run separately from `all`. [Method and baselines](../benchmarks/README.md) · [Worker phase timings](../benchmarks/worker-phases.md) |
| `javascript` | SDK, Node transport failure fixtures, packed JS/TS Consumer, browser isolation and Tauri frontend; install SDK and host npm dependencies |
| `browser-consumer` | Opt-in headless Chrome/Chromium test of the independent web application and loopback relay with a real worker. Requires the SDK and Node Consumer npm dependencies. [Run the browser Consumer](../consumer/javascript/browser/README.md) |
| `browser-wasm-build` | Build the offline pages, the paired editor templates and the native Rust queue and catalog. Requires the Wasm target, Rust Consumer dependencies and optional bundler. [Build prerequisites](../consumer/javascript/browser/README.md#open-the-standalone-file-offline) |
| `site` | Stage the [developer site](../site/README.md) under `target/lese-site/`, test real Wasm runs and check both languages in headless Chrome. Run separately from `all`. This command never publishes. |
| `browser-wasm` | Check Wasm transport and grants, compare native and offline drafts, and exercise the [live directory](../consumer/javascript/browser/README.md#discover-live-applications), embedded and independent-tab launchers in offline Chrome. Run the [mixed directory](../consumer/javascript/browser/README.md#pair-a-native-catalog-with-a-browser-editor) and [Rust-to-editor handoff](../consumer/javascript/browser/README.md#pair-a-native-rust-queue-with-the-editor) over loopback. Requires Node and Chrome with JSPI. |
| `node-consumer` | Benchmark archive integrity, portable Rust carriers, checked application declarations, [paired inventory hosts](../docs/operation-interface.md#compare-two-inventory-hosts), [dynamic host discovery](../docs/host-directory.md), [delegated recovery with Node and Rust executors](../docs/host-delegation.md#compare-rust-and-node-executors), native queue pipe, real Node application, packed external Consumer with real VM, and an offline Tauri agent plan. Requires SDK build/development tools, the locked `consumer/rust-jobs` dependencies, a C compiler and Node Consumer npm dependencies. |
| `appkit` | Formatting, non-interactive package tests, Clippy and host executable |
| `macos-ax` | Formatting, fake-backend tests, Clippy and host executable; native bridge boundaries also run on macOS |
| `tauri-portable` | Formatting, tests and Clippy without desktop features |
| `tauri-desktop` | macOS transport build, tests and Clippy; requires generated frontend assets and loopback sockets |
| `smoke` | CLI/embedding/cancellation examples and AppKit/Calculator offline plans; run `appkit` and `macos-ax` first |

With [verification storage](../CONTRIBUTING.md#verification-storage), the
`registered-gui` and `operation-evidence` comparisons keep their raw JSON in
unique subdirectories of the run's `evidence/` directory. The paths in the
table are the defaults for direct runs.

The `node-consumer` and `smoke` groups write plans into new subdirectories under
`target/verification/plans.*`, printing the parent path. Existing evidence is
never overwritten. Offline plans do not execute GUI actions. Logs from local
checks can be redirected under `target/verification/` as well.

`browser-consumer` also runs the [guarded job workflow](../docs/guarded-jobs.md)
in two successive Chrome windows, with the application service and native worker.

`scalar-consumers` prints its evidence directory at startup and retains
`python.json`, `c.json` and `cpp.json` after success. If compilation,
execution or comparison fails, the same directory keeps its `build/`
subdirectory with the native artifacts produced up to that point.

Interactive GUI acceptance, Accessibility permission changes and external model
calls are not part of these groups. The desktop integration test that explicitly
opens real windows stays ignored unless invoked separately. Read
[the testing guide](../docs/testing.md) and [acceptance archive](../docs/acceptance/README.md)
for the distinction between automated checks and observed desktop behavior.
