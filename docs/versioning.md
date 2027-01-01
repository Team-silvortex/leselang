# Release lines and downstream upgrades

**`0.5.3` is the candidate for the `0.5.x` line.** Its source pin is [recorded in JSON](../project/version.json). An application can
keep a previous pin until its own workflow passes against an upgrade.
The scope of each compatibility claim is the interface and the Consumer
tested. Platform qualification and feature maturity have their own
[evidence](../STATUS.md).

## Development snapshots

| Source to use | Full Git revision | What to expect |
| --- | --- | --- |
| 0.5.3 candidate | `4bf946f7304e55247e1cd7b174502834cfd5a697` | [Qualification](acceptance/README.md#2027-01-01--leselang-053-release-candidate). Sequential worker input, Node task verification and catalog deadline checks. |
| Previous 0.5.2 source baseline | `18e6d83c0eacebb96969839f1cd5e781ce6d22a5` | [Qualification](acceptance/README.md#2026-12-30--leselang-052-release-candidate). Source diagnostics, interrupted calls and handing back an edited draft. |
| Previous 0.5.1 source baseline | `8452f423459db66140f47a055ff5073d23055693` | [Qualification](acceptance/README.md#2026-12-21--leselang-051-release-candidate). Corrected directory task descriptions, host session recovery and opt-in tracing. |
| Previous 0.5.0 source baseline | `dea5b4e52addb7aa17a43eb6b439f91d85c13aae` | [Qualification](acceptance/README.md#2026-12-20--leselang-050-release-candidate). Bounded worker output and native recovery diagnostics. |
| Previous 0.4.9 source baseline | `8481f25ebea45b68ec261421afc49f4488c681f3` | [Source release](acceptance/README.md#2026-12-20--leselang-049-source-release). Rust and Node recovery after a cold restart, login changes and batch evidence. |
| Previous 0.4.8 source baseline | `ba9a4a4f7caf61782ab362aa76f440c1dcb399fd` | [Source release](acceptance/README.md#2026-12-20--leselang-048-source-release). Native Rust handoff, live discovery and query-only job recovery examples. |
| Previous 0.4.7 source baseline | `352ec9c2c515decc25edb15f519ab1a99555c01e` | [Source release](acceptance/README.md#2026-12-13--leselang-047-source-release). Cross-host object handoffs and faster preparation of named tasks. |
| Previous 0.4.6 source baseline | `f2eaeea0e777c517de8215689e172a9e25bd8a23` | [Source release](acceptance/README.md#2026-12-13--leselang-046-source-release). Faster report handling and commit-only TypeScript bindings for Node. |
| Previous 0.4.5 source baseline | `d75e82ece77d4b94a8488b8a32f8ee9b32f3f14a` | [Source release](acceptance/README.md#2026-12-13--leselang-045-source-release). Lower worker handoff and JSON framing costs, with per-call timing tools. |
| Previous 0.4.4 source baseline | `d4cb8208bd2d32e6059a5331a549fbc64d6c5960` | [Source release](acceptance/README.md#2026-12-13--leselang-044-source-release). Optional compiled program reuse and faster strict Node JSON decoding. |
| Previous 0.4.3 source baseline | `2d3a610c45fe3f8e29eb3d06607cefaa7cec0843` | [Source release](acceptance/README.md#2026-12-13--leselang-043-source-release). Optional sequential scalar workers for Node and paired inventory benchmarks. |
| Previous 0.4.2 source baseline | `acb3a4faf6e9119248ab9237d622b46a845bf8f4` | [Source release](acceptance/README.md#2026-12-13--leselang-042-source-release). Generated GUI tasks bound to one visit, a shared JavaScript board and opt-in build cache cleanup. |
| Previous 0.4.1 source baseline | `719e7c02dfdadea95ed5f6897b96d00fba62bed1` | [Source release](acceptance/README.md#2026-12-13--leselang-041-source-release). Optional Rust and TypeScript task bindings, compiler diagnostics v2 and GUI examples for late replies. |
| Previous 0.4.0 source baseline | `ec683971b77043b3c7cce6278f6706634a27108d` | [Developer Preview](acceptance/README.md#2026-12-13--leselang-040-developer-preview). Includes the host integration walkthrough, first-run checks and application recovery tests. |
| Previous 0.3.8 source baseline | `7a2cc85c1d9a315cb70fedaaaa4895e37aed6179` | Includes shared Rust conformance tests and independent Consumer checks for lost receipts and interrupted cancellation. |
| Previous 0.3.7 source baseline | `14b6ff25f3d7e17f66d82c6cc6b9c324f09cc94d` | Covers cancellation, recovery, logging and JavaScript GUI lifecycle fixes. |
| Previous 0.3.6 source baseline | `b4633c6fbf974dee2449b9e711198c2b0306f020` | Includes scoped compilation, live grants, dynamic binding checks and host verification receipts. |
| Development snapshot labelled 0.3.5 | `952d66a58d2746824a0902c2362b9d65db96cf0e` | Includes `Host::with_compiler` for repeated compilation, session-local live grants and the two-Effect benchmarks. |
| Previous 0.3.0 source baseline | `fb5e28cb3f29b3f9d8b5a685ce8966dcffe835f9` | Earlier release with `Host::compile_entry`. Used for the 0.3.6 compatibility checks. |

The 0.3.5 label is the Git commit subject. That snapshot and the 0.3.0
release both declare package version `0.3.0`. Each release since 0.3.6 carries
matching first-party package versions. Pin a full revision for source
dependencies and keep the digests of the artifacts you run.
[Rust dependency setup](embedding.md#dependency-setup) ·
[Build inventory](#identify-the-actual-build) · [Project status](../STATUS.md)

## Upgrade from 0.5.2 to 0.5.3

Keep existing programs, grants and worker settings. Update the
[Cargo pin](embedding.md#dependency-setup) and refresh your application's
lockfile. The local SDK packages are `@leselang/bridge@0.5.3`,
`leselang-operations==0.5.3` and NuGet `LeseLang.Operations` at `[0.5.3]`.
The [compatibility record](acceptance/README.md#2027-01-01--leselang-053-release-candidate)
covers both upgrade orders with the previous SDKs and workers.

- The worker still defaults to one call per process. Existing
  [sequential modes](application-operations.md) keep their frame formats,
  deadlines and retirement rules. On supported local streams the worker
  can read replies directly. Other inputs keep the queued path.
- Node task hosts avoid copying some observation fields and creating a
  combined cancellation signal when verification never reads it.
  Keep taking a fresh observation for verification. A callback that needs
  the signal can read `evidence.signal` as before. An interrupted write
  still requires reconciliation before any retry.
- The [Rust catalog example](acceptance/agents.md#2026-12-30--rust-catalog-child-deadlines)
  checks silent timeouts separately from partial output. A deadline can
  expire before a child produces its first byte.

## Upgrade from 0.5.1 to 0.5.2

Pin the [new revision](embedding.md#dependency-setup) and refresh the
application lockfile. The Rust manifests now allow `serde_json = "1.0.157"`.
A downstream application can keep a compatible newer patch in its own lock.
Local package identifiers are `@leselang/bridge@0.5.2`,
`leselang-operations==0.5.2` and NuGet `LeseLang.Operations` at `[0.5.2]`.
The [compatibility checks](acceptance/README.md#2026-12-30--leselang-052-release-candidate)
use locally built packages. Check the bytes installed by your application.

- Existing GUI v3 and scalar v4 frames still work. An in-process Rust caller
  can opt into [`run_registered_v3_detailed`](../hosts/registered/README.md)
  for the first syntax diagnostic. Use its code and range for source hints.
  An error message alone cannot establish whether a write happened.
- If you copied the [report reader](../consumer/javascript/agent/report-pages.mjs),
  carry the snapshot and the caller's cancellation signal through final
  delivery. Withhold the result if the owner replaced the snapshot or
  withdrew the grant, including when the report has no pages.
- In the [editor trial](acceptance/javascript.md#2026-12-29--handing-back-an-edited-draft),
  taking over retires the pending work. Read the edited draft and obtain
  fresh authority before resuming. Reconcile a missing receipt before
  considering another save.

## Upgrade from 0.5.0 to 0.5.1

Keep the current bindings, grants and worker settings. The [GUI v3](host-protocol.md)
and [scalar v4](operations-host-protocol.md) protocols are unchanged. The
[0.5.1 checks](acceptance/README.md#2026-12-21--leselang-051-release-candidate) use 0.5.0 callers
with both upgrade orders. Pin the [new source](embedding.md#dependency-setup)
and update the lockfile. For local package installs use
`@leselang/bridge@0.5.1`, `leselang-operations==0.5.1` or the exact NuGet
version `[0.5.1]`. Verify the worker and Wasm binaries you actually install.

- If you copied the [directory example](host-directory.md#what-can-be-discovered),
  update its task projection. Keep declared input names and derive a GUI
  task's effect from all possible calls. A label grants no authority.
- The [session recovery](account-pairing.md) and [cross-host traces](host-directory.md#trace-calls-and-grants)
  live in the Consumer. Applications own their login lifecycle and decide
  when to grant a new read. A trace cannot stand in for a receipt.
- Rust hosts can call [`TaskHost::start_logged`](../packages/rust/README.md#observe-a-single-mapped-task)
  for one mapped task. Existing `start` calls keep logging off.

## Upgrade from 0.4.9 to 0.5.0

Keep existing bindings, permissions and worker lifetime settings.
The [GUI v3](host-protocol.md) and [scalar v4](operations-host-protocol.md)
worker protocols are unchanged. Both macOS builds returned identical
bytes for `--describe` and `--describe-operations`. The
[0.5.0 results](acceptance/README.md#2026-12-20--leselang-050-release-candidate)
cover both SDK upgrade orders with callers from 0.4.0 and 0.4.9.

- Rebuild the worker for [bounded local output](operations-host-protocol.md#delivering-frames-under-pressure).
  A writable local stream can send a complete frame without a writer thread.
  Pipes and backpressure retain the bounded path. A fresh worker is still the
  default. Keep the same grants, Fuel and receipt checks when opting into reuse.
- Applications using the [experimental launcher](host-delegation.md#compare-rust-and-node-executors)
  should update the Consumer source. If the Rust executor reports `job_store_exists`
  and exits, the launcher preserves that diagnostic. Reopen with new read
  authority. A startup error gives no evidence that a job completed.
- Update the [Rust dependency](embedding.md#dependency-setup) and application
  lockfiles. Use `Version="[0.5.0]"` with a local NuGet feed. For Node,
  install the packed Bridge and verify the actual worker and Wasm files you ship.
  Source-based test commands now use `consumer/javascript/tests/`.
  Cargo example names stay the same.

## Upgrade from 0.4.8 to 0.4.9

Keep existing bindings and worker settings. Both versions advertise
the same GUI v3 and scalar v4 operations. Refresh the
[Rust source pin](embedding.md#dependency-setup) and your application
lockfile. Use `Version="[0.4.9]"` for a local NuGet feed. The following
examples are opt-in and ship in the source tree.

- For [recovery after all participants exit](host-delegation.md#recover-after-all-participants-exit),
  reserve the successor before submission. Reopen the store with fresh
  read authority. Use Node 24.6+ for the reference launcher. The separate
  [Rust executor](host-delegation.md#compare-rust-and-node-executors)
  needs the locked `consumer/rust-jobs` dependencies and a C compiler for
  bundled SQLite. Existing hosts can keep their original v1 records.
- [Declare what the read must prove](recovery-proof.md). Another writer
  can satisfy the goal while the first request remains unresolved.
  The [account example](account-pairing.md) retires a delayed reply on
  logout or account switch. The application supplies the login identity.
- [Check batch evidence](batch-evidence.md) before using a completed
  count to make a decision. The Node directory reader now preserves
  the caller's abort reason when cancellation occurs during verification.
  An ordinary failed verification still yields `unverified_directory`.
  The SDK's `verified` result retains its existing meaning.

[Compatibility checks and artifact inventories](acceptance/README.md#2026-12-20--leselang-049-source-release)

## Upgrade from 0.4.7 to 0.4.8

Keep existing calls and generated bindings. The 0.4.7 and 0.4.8 workers
advertise the same GUI v3 and scalar v4 operations. The protocols and
worker lifetime defaults are unchanged. Refresh the [Rust source pin](embedding.md#dependency-setup)
and application locks when upgrading. For a local NuGet feed use
`Version="[0.4.8]"`.

- Rust applications can use [typed handoff values](cross-host-handoff.md#native-rust-source)
  with a TypeScript editor. The queue and editor still check their
  own live permissions. Rebuild the offline examples and queue executable
  together.
- The [host directory](host-directory.md) and [delegation](host-delegation.md)
  are opt-in examples in the independent Consumer. Pair each participant
  explicitly. Applications supply grants, the decision to act and the
  evidence that a task completed.
- The [restart demo](host-delegation.md#recover-after-an-executor-restart)
  uses Node 24.6.0 with `node:sqlite`. It writes to its own private file.
  Reopening it requires a new read grant and exposes no submit task.
  Ordinary in-memory jobs keep their existing lifetime.

[Compatibility checks and artifact inventories](acceptance/README.md#2026-12-20--leselang-048-source-release)

## Upgrade from 0.4.6 to 0.4.7

Install the 0.4.7 bridge to reuse validated task definitions on Node. Each
call still validates the current inputs and authorization. Existing bindings
work without regeneration. See the [inventory comparison](acceptance/agents.md#2026-12-13--prepared-tasks-and-alternating-calls)
for repeated and alternating calls.

- To opt in to [handoff v1](cross-host-handoff.md), pair the participating
  hosts explicitly. Reserve the destination before the source acts. Check
  independent source evidence and the receiving host's live grant at the
  relevant boundaries. Ordinary workflow plans keep their existing shape.
- Rebuild the [offline launcher and both applications](../consumer/javascript/browser/README.md#run-the-workflow-in-independent-tabs)
  together. The draft grant in this example now requires a transfer envelope.
  Editing and undoing a title invalidates a pending transfer. A cancellation
  received before its delayed request prevents dispatch.
- The 0.4.6 worker remains compatible. GUI v3, scalar v4, both catalog
  queries and worker defaults are unchanged. To upgrade together, refresh
  the [Rust pin](embedding.md#dependency-setup) and application locks.
  Use `Version="[0.4.7]"` in a local NuGet feed.

[Compatibility checks and artifact inventories](acceptance/README.md#2026-12-13--leselang-047-source-release)

## Upgrade from 0.4.5 to 0.4.6

For Node, install the new bridge and regenerate the [TypeScript bindings](operation-interface.md)
to use the smaller handler context. The mapper keeps the JSON descriptor
and catalog unchanged. Existing bindings continue to work. New bindings
fall back to the ordinary registry when loaded with the 0.4.5 bridge.

- Use `createCommitOnlyRegistry` for methods that only need the synchronous
  commit gate. Keep `createOperationRegistry` for handlers that subscribe to
  cancellation or report interruption reasons. Live grants, deadlines and
  verification still apply to both paths.
- The SDK reduces duplicate report validation and avoids allocating a
  decoder for an empty diagnostic stream. The report size limit stays
  at 128 KiB. See the [paired measurements](acceptance/agents.md#2026-12-13--node-cancellation-costs)
  for the tested tasks and the cost of creating cancellation reasons.
- The 0.4.5 worker remains compatible. GUI v3, scalar v4, both catalog
  queries and worker lifetime defaults are unchanged. To upgrade all
  components together, refresh the [Rust source pin](embedding.md#dependency-setup)
  and application locks. Use `Version="[0.4.6]"` in a local NuGet feed.

[Compatibility checks and artifact inventories](acceptance/README.md#2026-12-13--leselang-046-source-release)

## Upgrade from 0.4.4 to 0.4.5

Rebuild the worker to pick up the changes to output handling and JSON frames.
The existing 0.4.4 SDK can use this worker. To update all components together,
use the [Rust source pin](embedding.md#dependency-setup), rebuild the SDKs
and refresh application locks. Use `Version="[0.4.5]"` in a local NuGet feed.

- GUI v3, scalar v4 and both catalog queries are unchanged. A fresh worker
  per task is still the default. Both sequential modes remain opt-in.
- The worker can wait for a host reply while the writer flushes the request.
  Success requires both a confirmed write and a valid reply within the
  existing deadline. Reconcile an uncertain write before deciding to retry.
- The [paired inventory trials](acceptance/agents.md#both-changes-against-044)
  measured lower median call times in both sequential modes. The v1 read
  p95 varied across runs. The [per-call clocks](../benchmarks/effect-exchange/README.md#trace-the-whole-invocation)
  require a separate benchmark build.

[Compatibility checks and artifact inventories](acceptance/README.md#2026-12-13--leselang-045-source-release)

## Upgrade from 0.4.3 to 0.4.4

Update the [Rust source pin](embedding.md#dependency-setup) or rebuild the
SDK and worker from the registered source. Refresh application locks and use
`Version="[0.4.4]"` in a local NuGet feed. GUI v3, scalar v4, the VM APIs
and existing worker defaults are unchanged.

- Keep the default for a fresh process per task. Existing
  `workerReuse: "sequential-v1"` callers still compile on each invocation.
- For repeated scalar tasks on one endpoint, install the 0.4.4 SDK and
  worker together and select [`workerReuse: "sequential-v2"`](application-operations.md#reuse-a-worker-for-sequential-tasks).
  The worker retains one compiled program. Each invocation still checks
  current permissions and receives fresh arguments, Fuel and receipts.
  Reconcile missing replies before submitting any further writes.
- Check for `--serve-operations=v2` in the installed worker's help.
  The two catalog commands have unchanged output. The SDK requires a
  matching ready frame and never retries with an older mode.
- The [strict JSON decoder](acceptance/agents.md#2026-12-13--strict-node-json-decoding)
  improvement requires no settings. The recorded timings describe the
  paired development builds on macOS arm64.

[Compatibility checks and artifact inventories](acceptance/README.md#2026-12-13--leselang-044-source-release)

## Upgrade from 0.4.2 to 0.4.3

Use the [0.4.3 Rust pin](embedding.md#dependency-setup) or rebuild the
SDK and worker from the registered revision. Refresh the application's
lockfile. Use `Version="[0.4.3]"` for a local NuGet feed. Manual bindings,
VM APIs, GUI v3 and scalar v4 keep their defaults.

- For bursts of scalar tasks on one Node host, install **both** the 0.4.3
  SDK and worker, then opt in with [`workerReuse: "sequential-v1"`](application-operations.md#reuse-a-worker-for-sequential-tasks).
  A scoped report completes each exchange before application verification.
  Keep the default when the application requires process exit on every call.
- The new [worker command](operations-host-protocol.md#sequential-workers)
  requires a ready handshake. Older workers support the default path.
  The SDK does not retry a failed handshake or an interrupted write.
  Reconcile any uncertain outcome against application state before
  deciding whether to submit another task.
- Use the [inventory comparison](../benchmarks/worker-reuse/README.md)
  to measure first-call and sustained latency separately on your platform.

[Compatibility checks and artifact inventories](acceptance/README.md#2026-12-13--leselang-043-source-release)

## Upgrade from 0.4.1 to 0.4.2

Use the new [Rust source pin](embedding.md#dependency-setup) or rebuild the
SDK and worker from that revision. Refresh the application lockfile. For a
local NuGet feed, use `Version="[0.4.2]"`. Manual registration, VM APIs,
registered GUI v3 and scalar worker v4 retain their existing contracts.

- For [generated GUI tasks](operation-interface.md#bind-a-review-task-to-one-visit),
  bind each invocation to the host's current visit and record revision.
  Returning to the same item starts another visit. Discard any late result
  and read the record again with fresh permission before deciding what to do.
  Applications supply these checks. Updating the worker alone cannot infer
  when a user navigated away.
- The [first GUI workflow](node-agent-host.md#first-gui-workflow) runs as
  plain JavaScript. The generated review task uses the annotated TypeScript
  commands. Preserve the generated files' LF line endings when copying them
  into a project that checks out text as CRLF.
- The [build cleanup guide](../CONTRIBUTING.md) describes an optional
  `--include-example-cache` flag. The default keeps all example executables.

[Compatibility checks and artifact inventories](acceptance/README.md#2026-12-13--leselang-042-source-release)

## Upgrade from 0.4.0 to 0.4.1

Update the [Rust pin](embedding.md#dependency-setup) or rebuild the SDK
and worker from the registered source. Refresh your application lockfile.
For a local NuGet feed use `Version="[0.4.1]"`. Existing manual registration,
VM APIs, registered GUI v3 and scalar worker v4 keep their defaults.

- To publish predefined tasks, use the optional [Rust or TypeScript source
  mapper](operation-interface.md) from the checkout. Both generate a task
  catalog. The direct task host checks all required grants before starting
  work and checks live permissions again during execution and delivery.
  If a reply goes missing, reconcile with a new authorized read before
  deciding whether to resubmit.
- For [compiler limit diagnostics](operations-host-protocol.md#identify-compile-limits-before-dispatch),
  select `compileDiagnostics: "v2"` only if the worker advertises it.
  The 0.4.0 worker supports v1.
- For a user who leaves a page and returns, see the [GUI intent and snapshot
  trial](acceptance/agents.md#2026-12-13--returning-to-a-view-and-reading-its-report).
  The application owns the lifetime of an intent.

[Compatibility checks and artifact inventories](acceptance/README.md#2026-12-13--leselang-041-source-release)

## Upgrade from 0.3.8 to 0.4.0

The [Developer Preview](preview-0.4.0.md) ships as source. Update the
[Rust source pin](embedding.md#dependency-setup) or the local SDK and
worker together and refresh your application's dependency lock. For a
local NuGet feed use `Version="[0.4.0]"`. The assembly identity stays at
`1.0.0.0`. The VM interfaces, registered GUI protocol v3 and scalar
worker v4 need no migration.

Inspect the installed worker and run one granted workflow, one refusal
and a failure after a write. Verify the retained changes through the
application. The independent Consumer demonstrates how to reconcile
missing replies. The host still owns permissions, persistence and retry
decisions. [Upgrade evidence](acceptance/README.md#2026-12-13--leselang-040-source-candidate)

## Upgrade from 0.3.7 to 0.3.8

Update the [Rust source pin](embedding.md#dependency-setup) or the
packages you consume and refresh the application's lockfiles. For a
local NuGet feed use `Version="[0.3.8]"`. The assembly identity stays at
`1.0.0.0`. Existing VM APIs, scalar protocol v4 and registered GUI v3
require no migration. Verify the worker and SDK artifacts you ship
against their own [inventory](#identify-the-actual-build).

The independent Rust Consumer now tests lost acknowledgements, overlapping
panel writes and [interrupted cancellation](architecture.md#interrupted-cancellation-intent).
The application supplies its own durable records and fresh permission
checks. Upgrading the VM alone cannot recover an application's missing
receipt. When an outcome is uncertain, read the application state and
confirm the original request before deciding how to proceed.

If you copy the repository's test workspaces into a build context, include
[the shared Rust fixtures](../fixtures/rust/README.md). Normal library
dependencies need no extra test files.
[Compatibility checks and artifact inventory](acceptance/README.md#2026-12-12--leselang-038-downstream-upgrade)

## Upgrade from 0.3.6 to 0.3.7

Update the [Rust revision](embedding.md#dependency-setup) or the packages
you consume, refresh the application's locks and rerun its workflows.
For a local NuGet feed use `Version="[0.3.7]"`. The assembly identity
remains `1.0.0.0`. The scalar worker still uses v4 and the registered GUI
still uses v3. No protocol migration is required.

- Recheck interruption paths. Cancellation during cleanup can now prevent
  delivery of a prepared Effect. Preserve prior commits and inspect the
  current state before choosing another action.
- A JavaScript GUI shell and application may load separate copies of
  [bridge 0.3.7](javascript-sdk.md#when-the-application-and-host-install-the-sdk-separately)
  in one realm. If either side is still on 0.3.6, keep using one shared
  SDK instance. Dispose the current DOM binding before binding a control again.
- Use detailed [execution reports](execution-reports.md) to distinguish
  `execution_fuel_exhausted` from a loop limit. The legacy error string
  alone can be identical in both cases.
- For host-owned persistence, see [revocation during recovery](architecture.md#revocation-during-recovery).
  The independent Consumer coordinates local writers. Each application
  still supplies its own persistence and live authorization.

[Compatibility checks and artifact inventory](acceptance/README.md#2026-12-12--leselang-037-downstream-upgrade)

## Upgrade from 0.3.0 to 0.3.6

Update the source dependency or local package to 0.3.6, refresh its lockfile
and run the application's own workflow. For a local NuGet feed, set
`Version="[0.3.6]"`. The .NET assembly identity remains `1.0.0.0`.
The scalar worker continues to use v4. Check `--describe-operations` on each
installed worker for optional diagnostics and execution measurements.

Rust, Node and C# applications can opt in to [selected receipts and explicit
interruptions](operations-host-protocol.md#host-interruptions-and-verification-receipts)
in the host SDK. Collection defaults to off. Existing callbacks and the
worker wire format are unchanged. For dynamic GUIs, switching application
bindings after a write is admitted now stops stale invocation or commit.
Observe the current target again before deciding whether to attempt another
action. [Binding checks](dynamic-controls.md) ·
[Upgrade evidence](acceptance/README.md#2026-12-12--leselang-036-downstream-upgrade)

## Upgrade from 0.2.x to 0.3.0

Update the source pin or the packages your application consumes, regenerate
its dependency locks and run its workflow against the chosen worker or Wasm
module. The 0.3.0 worker advertises scalar protocol v4 and the registered GUI
binding uses v3. Check `--describe-operations` for scalars or `--describe`
for the GUI catalog before using an operation. [SDK entry points](../packages/README.md)

For .NET, an SDK built from the older project without an explicit version
produced a local `LeseLang.Operations` NuGet package numbered `1.0.0`.
Pin its `PackageReference` (or central `PackageVersion`) with
`Version="[0.3.0]"`, then restore from the feed containing it.
The new library retains `AssemblyVersion` `1.0.0.0` for applications
compiled against the previous assembly. Its file version is `0.3.0.0`.
See the [local feed instructions](../packages/dotnet/README.md).

## Which identity to pin

| What the application consumes | Identity to keep with its dependency lock |
| --- | --- |
| Rust source | Project version and full source commit. Pin `rev` in Cargo and retain `Cargo.lock`. Rust package versions have their own line. |
| Native worker | The exact executable delivered for each target and its SHA-256. Include the host's SDK tarball when it ships one. |
| Browser runtime | The installed `@leselang/bridge` tarball and the Wasm module, with both digests. Keep the application lockfile and browser integrity checks. |
| Operation or report contract | The profile, catalog schema, selected wire/report versions, and signatures required by the host. Discover capabilities and have the application grant them explicitly. |

The project version names a source release. The bridge version comes from
the tarball's own `package.json`. The inventory hashes the whole tarball,
including its private modules. A downstream that also hashes a loose entry
such as `dist/bridge.js` can retain that digest under its own filename.
Use the [discovery contract](host-discovery.md) and the
[worker contract](node-agent-host.md) to check runtime capabilities.

## What belongs on the line

| Change | Treatment for the current line |
| --- | --- |
| Fix, implementation refactor, performance or diagnostic improvement | Eligible for a patch when supported callers retain their documented results, authority, cancellation, Fuel and committed-side-effect behavior. Document any observable correction, including which previously invalid input is now refused. |
| New host operation, SDK entry or optional protocol mode | Eligible for a patch when existing calls retain their defaults and the consumer explicitly selects the addition. Test the existing path and the new mode separately. |
| Incompatible change to a public signature, wire format, default behavior or execution semantics | Give the change a distinct API or explicitly selected protocol mode if both contracts can coexist. A change that removes or redefines an existing supported contract belongs on the next project compatibility line, with a migration example. |

`main` carries development after the recorded baseline. Identify a trial by
its exact checkout, dirty flag and artifact digests. For a release candidate,
freeze one source commit and record the artifact set being tested. Promote
those same tested bytes for binary distribution. A rebuild can produce
different bytes and needs a new inventory and verification.

Open a maintenance branch for an older line when a downstream needs a
specific backport and there is an owner and a regression to run. List the
line, patch scope and evidence when that happens. Historical pins can still
be reproduced from Git.

## Check a coordinated candidate

For a release that advances all first-party packages together, run
`node scripts/check-version.mjs --candidate 0.5.3` with the intended
version. It checks Rust and npm manifests and lockfiles, the Tauri app
configuration, both .NET project versions and Python package metadata.
It leaves the published source pin in place. Independent SDK builds can
still use `sh scripts/check.sh versions` without the coordinated check.

## Register a source release

1. Freeze the implementation commit. Classify the changes using the table
   above. Run the affected [check groups](../scripts/README.md), including
   old-consumer checks for a compatibility-sensitive change.
2. Once the implementation commit exists, record its full SHA and the project
   version in `project/version.json` in a subsequent metadata change. Update
   the current source pins in README, STATUS and the installation guides.
   Git retains the previous records. An existing release keeps its original
   implementation SHA. Component versions advance with their own releases.
3. Run `sh scripts/check.sh versions`. In the publishing checkout with
   full history, also run `node scripts/check-version.mjs --history` to confirm
   the recorded object is a reachable commit. This checks previous registrations
   on the branch and rejects assigning another SHA to an already registered
   version. The normal metadata check also works in a source archive.
4. For binary delivery, build from the exact clean implementation checkout
   with locked dependencies. Use the inventory tool from the metadata
   checkout and pass the implementation checkout as `--source-root`. Add
   `--require-baseline` to enforce `checkout.revision == baseline.source_revision`
   and `checkout.dirty == false` before labeling the artifacts as that release.
   Distribute the inventory through the same trusted release channel as the
   consumer's pin. Keep the acceptance evidence with the release.

The subsequent registration commit avoids a self-referential source SHA.
During preparation the existing published baseline continues to describe
the last release. A tag or branch label can help people find a commit. Use
the full commit in a downstream lock.

## Identify the actual build

Creating an inventory requires a Git checkout so the tool can read the
commit and detect local changes. A source archive works for the quick
start and for verifying an existing inventory.

For a local Node integration, build and pack the SDK using the pinned
development dependencies. Run from the Lese repository root.

```sh
npm ci --prefix packages/javascript --ignore-scripts
cargo fetch --locked --manifest-path hosts/registered/Cargo.toml
npm run build --prefix packages/javascript
cargo build --locked --offline --profile lean --target-dir target \
  --manifest-path hosts/registered/Cargo.toml --bin leselang-agent-worker
bundle_dir=$(mktemp -d target/distribution.XXXXXX)
npm pack ./packages/javascript --ignore-scripts --pack-destination "$bundle_dir"
node scripts/build-manifest.mjs create \
  --worker target/lean/leselang-agent-worker \
  --bridge "$bundle_dir"/leselang-bridge-*.tgz \
  --output "$bundle_dir/inventory.json"
```

Pass the **worker actually launched**, including the compatibility example
when that is what the application runs. A scalar native application can
supply just `--worker`. A browser supplies `--wasm` and `--bridge`. A bundle
containing both runtimes can record all three. Keep an inventory per target
and delivery set. The output option creates a new file.

In the receiving application, use the standalone verifier, the trusted
inventory and the exact files being installed. The example uses the
0.5.3 tarball. Node and system `tar` are sufficient for a packed SDK. Worker-only verification uses Node alone.

```sh
node build-manifest.mjs verify --manifest inventory.json \
  --worker ./leselang-agent-worker --bridge ./leselang-bridge-0.5.3.tgz
```

Verification checks the supplied roles, package identity, byte counts and
digests. For a published delivery, compare `baseline.source_revision` to the
application's own pin and pass `--require-baseline` to verify the inventory's
clean-release declaration. The checkout fields describe the repository observed by the
generator. The trusted build and distribution process establishes which
source produced those bytes. For development, `dirty: true` records
local changes. Preserve the patch or the actual artifacts if reproducing
that exact development build matters.

## Check a mixed-version deployment

The independent installed-package Consumer accepts a packed SDK and worker.
Use application code and catalog declarations that both SDKs support. When
the current Consumer uses only shared APIs, run it from the checkout with
the SDK development dependencies installed.

```sh
LESE_COMPAT_BRIDGE=/path/to/released-bridge.tgz \
LESE_COMPAT_WORKER=/path/to/candidate-worker \
node --test consumer/javascript/tests/package.test.mjs
```

For 0.5.3, build the [Node Consumer](node-agent-host.md#build-and-run)
and the [Rust executor](host-delegation.md#compare-rust-and-node-executors)
using `sh scripts/check.sh node-consumer`. With full Git history, set
`OLD_BRIDGE` and `OLD_WORKER` to the earlier pair and `NEW_BRIDGE` and
`NEW_WORKER` to the 0.5.3 pair.

For the full [0.5.2 caller check](acceptance/README.md#2027-01-01--leselang-053-release-candidate),
keep `consumer/javascript`, `fixtures`, `docs/schemas` and the interface
generator from `18e6d83` together. Install each packed SDK in a separate
test directory. The Rust `node_host` example locates `adapter.mjs` relative
to the directory it was built from, even if the binary is copied elsewhere.
Check that both the test suite and that adapter resolve `@leselang/bridge`
to the same installed file. Compare resolved files to allow for URL
escaping in package names. Establish a passing original SDK and worker
pair before swapping either component.

The helper below accepts the earlier 0.4.9 and 0.4.0 callers with their
own artifacts.

```sh
node scripts/qualification/legacy-node.mjs --from 0.4.9 "$OLD_BRIDGE" "$OLD_WORKER" "$NEW_BRIDGE" "$NEW_WORKER"
```

For the [0.4.0 matrix](acceptance/portable-tasks.md#run-040-callers),
select `--from 0.4.0`. These commands test all four pairings. The manual
two-way example below uses the 0.4.8 application with 0.4.9.

For 0.4.7 and 0.4.8, set
`consumer_rev=352ec9c2c515decc25edb15f519ab1a99555c01e` and use that pair.
For 0.4.6 and 0.4.7, set
`consumer_rev=f2eaeea0e777c517de8215689e172a9e25bd8a23` and use that pair.
For 0.4.5 and 0.4.6, set
`consumer_rev=d75e82ece77d4b94a8488b8a32f8ee9b32f3f14a` and use that pair.
For 0.4.4 and 0.4.5, set
`consumer_rev=d4cb8208bd2d32e6059a5331a549fbc64d6c5960` and use that pair.
For 0.4.3 and 0.4.4, set
`consumer_rev=2d3a610c45fe3f8e29eb3d06607cefaa7cec0843` and use that pair.
For 0.4.2 and 0.4.3, set
`consumer_rev=acb3a4faf6e9119248ab9237d622b46a845bf8f4` and use that pair.
For 0.4.1 and 0.4.2, set
`consumer_rev=719e7c02dfdadea95ed5f6897b96d00fba62bed1` and use that pair.
For 0.4.0 and 0.4.1, set
`consumer_rev=ec683971b77043b3c7cce6278f6706634a27108d` and use that pair.
For 0.3.8 and 0.4.0, set
`consumer_rev=7a2cc85c1d9a315cb70fedaaaa4895e37aed6179` and use that pair.
For 0.3.7 and 0.3.8, set
`consumer_rev=14b6ff25f3d7e17f66d82c6cc6b9c324f09cc94d` and use that pair.
For 0.3.6 and 0.3.7, set
`consumer_rev=b4633c6fbf974dee2449b9e711198c2b0306f020` and use that pair.
To repeat the 0.3.0 and 0.3.6 comparison, set
`consumer_rev=fb5e28cb3f29b3f9d8b5a685ce8966dcffe835f9` and use those artifacts.

For the earlier 0.2.5 and 0.3.0 source baselines, the 0.3.0 example catalog imports
`createSemanticCatalogBuilder`, which the older SDK does not export.
For that pairing set `consumer_rev=0269dd8cfe6684ad14d538182376c19cab5be989`
in place of the first line below and use the corresponding artifacts.
Use absolute paths for all four artifacts. The Consumer uses the pinned TypeScript
compiler already installed under `packages/javascript`.

```sh
consumer_rev=ba9a4a4f7caf61782ab362aa76f440c1dcb399fd
mkdir -p target
compat_dir=$(mktemp -d "$PWD/target/compat-consumer.XXXXXX")
git archive "$consumer_rev" consumer/javascript | tar -xf - -C "$compat_dir"
mkdir -p "$compat_dir/packages/javascript"
ln -s "$PWD/packages/javascript/node_modules" "$compat_dir/packages/javascript/node_modules"
test_file="$compat_dir/consumer/javascript/agent/package.test.mjs"
LESE_COMPAT_BRIDGE="$OLD_BRIDGE" LESE_COMPAT_WORKER="$NEW_WORKER" node --test "$test_file"
LESE_COMPAT_BRIDGE="$NEW_BRIDGE" LESE_COMPAT_WORKER="$OLD_WORKER" node --test "$test_file"
```

Each run installs the selected tarball into a fresh application and drives
the specified executable. The checks cover public imports and declarations,
scalar Effects, GUI readback, errors after a write, cancellation and late
replies. Run the downstream's own workflow before adopting the new pin.
[Installed Consumer](../consumer/javascript/tests/package.test.mjs)
