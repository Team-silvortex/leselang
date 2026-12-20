# Portable application task qualification

On 2026-12-13 we tested clean commit
[`e77475556cc9fd0c54bf5754615451613d75642f`](https://github.com/Team-silvortex/leselang/commit/e77475556cc9fd0c54bf5754615451613d75642f)
against the [fifth roadmap goal](../roadmap-0.5.0.md#5-qualify-the-release-candidate).
The packages still identify themselves as 0.4.3. The [build inventory](../../benchmarks/baselines/2026-12-13-macos-arm64/portable-tasks/inventory.json)
records both that checkout and the registered implementation `2d3a610`.
Its Release worker and packed bridge match the [0.4.3 acceptance digests](0.4.3-macos-arm64.json).
Repeat qualification on any new release build before distributing it.

The machine was an Apple M2 running macOS 27.0.1 arm64, Rust 1.98.0,
Node 24.6.0 and TypeScript 5.9.3. The test used two application processes,
in-memory ledgers and a deterministic offline caller. It did not launch
a desktop application, contact a model or test other operating systems.

## Install and change one signature

With the [pinned dependencies](../testing.md) available, run the qualification
driver from the repository root. It builds the Release worker and SDK. It also
checks the historical benchmark archive without timing the current machine.

```sh
sh scripts/check.sh portable-tasks
```

The [installation check](../../scripts/qualification/installed-tasks.mjs)
creates a temporary application outside the checkout. It resolves the
[Rust SDK](../../packages/rust/README.md#mark-the-application-methods) by
source path with the Consumer's existing Cargo lock. The [TypeScript mapper](../operation-interface.md#generate-from-an-existing-application)
reads the annotated stock class at build time. The application installs
only the packed bridge from an empty npm cache, offline. It compares the
three generated files byte for byte with the checked-in copies, and compares
the two languages' descriptors, catalogs and independently verified reservation.
The [Node callback](../../consumer/javascript/agent/stock-tasks.mjs) and
[Rust application](../../consumer/examples/mapped_inventory/main.rs) check
the ticket, item and ledger before claiming success.

All 27 tests passed with zero skips. Three checks cover the caller and harness,
14 exercise [both endpoints](../../fixtures/application-operations/direct-task-outcomes.json)
and ten cover [sequential calls](../../consumer/javascript/tests/worker-reuse.test.mjs).
The Rust endpoint and lost-reply relay used the lean profile.

| Local artifact | SHA-256 |
| --- | --- |
| Rust inventory endpoint | `950a89d1ed79c1eb8760b07472e00c8a0dec58bc4042732ab7ca0c0ddfc26aa5` |
| Paired trial relay | `3d88d57fefc71f66886b724b9c9beff8f33461690fcc526350430a090e36fe2b` |
| Release worker | `b3af004cf3c43374fc621f1ef7671e971d575a5d7bcd51ec9bf8cabb0bbdf656` |
| Packed bridge | `ae55b0dc5dbbea90c9267618e731b1072764d0c543ab6d827be31f9916d1d95f` |

| Observation on both endpoints | Retained reservations | Balance |
| --- | ---: | ---: |
| Verified read, one Effect, 9,998 Fuel left | 0 | 9007199254740999 |
| Verified reservation, two Effects, 9,988 Fuel left | 1 | 9007199254740998 |
| Missing grant, unknown task or extra argument | 0 | 9007199254740999 |
| Cancel or revoke before commit | 0 | 9007199254740999 |
| Cancel or revoke after commit or during verification, lose a reply or return an incorrect balance | 1 | 9007199254740998 |

The caller received no verified value in the last three rows. Each injected
interruption was followed by a newly authorized read. It agreed with the
independent ledger inspection. No recovery submitted another reservation.

The driver then renamed the `reserve` parameter from `item` to `part`
in both temporary sources and changed its use in the method body. TypeScript
`--check` exited 1 with `stale generated file`. All three artifact hashes
were unchanged. Rust recompiled a valid method, but its descriptor now
declared `part`. The [shared descriptor assertion](../../consumer/tests/interface_mapping.rs)
failed before constructing an application. This drift check depends on
retaining an independently reviewed contract.

## Run 0.4.0 callers

Old application code and fixtures came from
[`ec683971b77043b3c7cce6278f6706634a27108d`](https://github.com/Team-silvortex/leselang/commit/ec683971b77043b3c7cce6278f6706634a27108d).
Use a macOS or Linux checkout with that history and the [packed SDKs and workers](../versioning.md#check-a-mixed-version-deployment).
Set the four paths to the two tarballs and the two executables.
The [matrix driver](../../scripts/qualification/legacy-node.mjs) uses
the TypeScript compiler already installed under `packages/javascript`.
The old tarball matched the [0.4.0 inventory](0.4.0-macos-arm64.json).
The old worker was a local lean build with SHA-256
`dd2ae1c6ece51127f02c90187244a99fb8a57decc800a8f318be07382d90bcae`.

```sh
node scripts/qualification/legacy-node.mjs "$OLD_BRIDGE" "$OLD_WORKER" "$NEW_BRIDGE" "$NEW_WORKER"
```

Each of the four SDK and worker combinations passed 84 unchanged Node
application and wire tests, with zero skips. The cases cover manual registration,
program composition, scalar worker v4, registered GUI worker v3, refusal,
revocation, Fuel exhaustion, cancellation, late replies and partial writes.
The default SDK path worked on the old worker without requesting reuse.

In the first comparison two old **worker capability** assertions failed on
the candidate. They expected only compiler diagnostics v1 and rejection of
an explicit v2 request. The candidate also supports [opt-in v2](../operations-host-protocol.md#optional-stdio-binding-worker-v4).
The two GUI descriptions matched byte for byte. The scalar descriptions
differed only in the diagnostics list. The driver runs each worker's own
capability suite separately (3/3 old, 4/4 candidate).
Each pairing passed the two-Effect meter with 9,994 Fuel left, refused a
missing grant with zero writes and retained one write on an invalid result.
GUI Fuel exhaustion after publication left one publication. A fresh read
verified it without another click.

To exercise the old Rust Consumer, unpack the old tree and then replace
only its language workspace. Run from the repository root.

```sh
old=ec683971b77043b3c7cce6278f6706634a27108d
candidate=e77475556cc9fd0c54bf5754615451613d75642f
mkdir -p target/verification
d=$(mktemp -d "$PWD/target/verification/old-rust.XXXXXX")
git archive "$old" consumer fixtures hosts Cargo.toml Cargo.lock crates | tar -xf - -C "$d"
legacy_test() {
  cargo test --manifest-path "$d/consumer/Cargo.toml" --target-dir "$PWD/target" --locked --offline --profile lean "$@"
}
legacy_test --test repository_boundary
git archive "$candidate" Cargo.toml Cargo.lock crates | tar -xf - -C "$d"
cargo metadata --manifest-path "$d/consumer/Cargo.toml" --offline --format-version 1 > /dev/null
legacy_test -- --skip language_consumer_and_gui_hosts_remain_separate_mit_and_repository_local
legacy_test --example catalog_agent
legacy_test --example native_counter
```

Only the five path dependency versions changed in the temporary lock.
The original repository checks passed 12/12. The mixed tree filtered one
check that requires matching package versions throughout a single repository.
It passed 995 Consumer, 59 catalog agent and 12 counter tests. Ten example
invocations produced byte-identical output on both trees. The embedded
counter returned 42 after two calls with 977 Fuel left. Cancelling a queued
write before dispatch left 0. Cancelling or revoking after dispatch kept
19, discarded one late event and let the other session finish at 42.

The 0.4.0 C# application and library on .NET SDK 10.0.201 passed 15 GUI
and six operation cases plus the scalar and relay checks. A lost request
left zero writes. A lost reply left one, and an explicit same-key retry
still left one. The blind replay control left two. CPython 3.14.3 passed
21 tests. Python, C11 and C++17 agreed on all five meter rows using
Apple Clang 21.0.0 and cJSON 1.7.18. The isolated Python suite initially
lacked its expected worker path. Linking that path to the candidate Release
worker allowed the unchanged suite to run.

To repeat those additional checks, keep `old` from above. Use the
[scalar and .NET prerequisites](../../scripts/README.md) and run from
the root after building the worker and relay with `portable-tasks`.

```sh
worker="$PWD/target/release/leselang-agent-worker"
relay="$PWD/target/lean/examples/lost_reply_relay"
legacy=$(mktemp -d "$PWD/target/verification/old-hosts.XXXXXX")
git archive "$old" consumer/dotnet consumer/python consumer/native packages/dotnet packages/python packages/native \
  fixtures scripts/check-scalar-consumers.py | tar -xf - -C "$legacy"
(
  set -e
  cd "$legacy"
  mkdir -p target/lean/examples
  ln -s "$worker" target/lean/leselang-agent-worker
  cp "$relay" target/lean/examples/
  PYTHONPATH="$PWD/packages/python" python3 -B -S -m unittest discover -s consumer/python
  python3 scripts/check-scalar-consumers.py "$worker"
  out="$PWD/target/dotnet"
  export DOTNET_CLI_HOME="$out/home" DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_GENERATE_ASPNET_CERTIFICATE=false
  proj=consumer/dotnet/LeseLang.Consumer.csproj
  dotnet restore "$proj" --artifacts-path "$out" --source "$PWD/packages/dotnet" --disable-build-servers -p:NuGetAudit=false
  dotnet build "$proj" -c Debug --artifacts-path "$out" --no-restore --disable-build-servers
  app="$out/bin/LeseLang.Consumer/debug/LeseLang.Consumer"
  "$app" --registered-gui "$worker" "$PWD/fixtures/registered-gui/publication.json"
  "$app" --operation-evidence "$worker"
  "$app" "$worker" "$PWD/fixtures/application-operations/two-effects.json" "$PWD/target/lean/examples/lost_reply_relay"
)
```

## Paired invocation costs

Each run used 20 warmup pairs and 100 measured pairs per task and host.
The [inventory harness](../../benchmarks/inventory/README.md#timer-boundaries)
alternates the first binding. The Rust samples are means of 100 invocations.
Node samples are individual calls with a fresh process. Each cell gives
p50 / p95. The change is the median percentage difference within pairs.

| Host and task | Run | Manual | Generated | Change |
| --- | --- | ---: | ---: | ---: |
| Rust read, ns | Trial | 370.86 / 448.71 | 374.61 / 454.53 | +1.12% |
| Rust read, ns | Repeat | 366.67 / 458.73 | 366.47 / 442.09 | −0.40% |
| Rust read, ns | Confirm | 351.15 / 445.86 | 351.23 / 447.84 | +0.30% |
| Rust reserve, ns | Trial | 1496.48 / 1748.26 | 1482.50 / 1674.14 | −0.71% |
| Rust reserve, ns | Repeat | 1485.66 / 1662.92 | 1488.54 / 1738.33 | +0.16% |
| Rust reserve, ns | Confirm | 1441.29 / 1631.26 | 1454.98 / 1681.23 | +0.81% |
| Node read, ms | Trial | 2.578 / 7.161 | 2.576 / 8.845 | +0.58% |
| Node read, ms | Repeat | 2.390 / 2.707 | 2.391 / 2.701 | −0.46% |
| Node read, ms | Confirm | 2.233 / 2.437 | 2.242 / 2.439 | +0.54% |
| Node reserve, ms | Trial | 2.705 / 7.992 | 2.684 / 9.294 | −0.45% |
| Node reserve, ms | Repeat | 2.510 / 2.853 | 2.506 / 2.825 | −1.20% |
| Node reserve, ms | Confirm | 2.362 / 2.587 | 2.343 / 2.556 | −0.24% |

We ran the confirmation because the first trial had a slow interval.
Both Node arms exceeded 5 ms in the **same** 16 read pairs and 17
reservation pairs, all between pair indices 68 and 92. Neither follow-up
reproduced this cluster. The measurements cannot identify its system-level
cause. We kept every sample. The paired median changes ranged from
−1.20% to +1.12% across the three runs.

The confirmation run broke down generated reservations as follows.
The Rust setup includes compiling both tasks. The separate Rust compile
control repeats that work. Worker phases come from a separate profiled
invocation. Verification is nested in the ordinary invocation.

| Phase, µs p50 / p95 | Rust | Node |
| --- | ---: | ---: |
| Build-time mapper, both tasks | 345.812 / 373.250 | 239.000 / 491.792 |
| Setup | 10.767 / 11.627 | 67.396 / 84.583 |
| Discovery | 0.0033 / 0.0038 | 0.417 / 0.625 |
| Worker startup | In process | 1702.855 / 1818.833 |
| Compile | 5.499 / 5.959 | 41.125 / 46.292 |
| Worker VM local | Included in invocation | 18.916 / 23.000 |
| Worker exchange | In process | 147.917 / 171.125 |
| Worker shutdown | In process | 268.355 / 307.416 |
| Application verification | 0.0208 / 0.0242 | 2.333 / 3.000 |

For the [worker comparison](../../benchmarks/worker-reuse/README.md#what-the-timer-includes)
we kept the generated Node binding fixed. Each sustained series used 100
default launches and two sequential launches, including rotation at call 65.
Both arms slowed during the first reservation run. The later sequential
medians were 304 and 305 µs. The archives also retain the separate
first-call series and the 98 calls per series that reused a process.

| Sustained task | Run | Default ms p50 / p95 | Sequential ms p50 / p95 | Change |
| --- | --- | ---: | ---: | ---: |
| Read | Trial | 2.468 / 2.850 | 0.268 / 0.455 | −89.19% |
| Read | Repeat | 2.419 / 3.150 | 0.251 / 0.517 | −89.63% |
| Read | Confirm | 2.230 / 2.422 | 0.238 / 0.408 | −89.51% |
| Reserve | Trial | 6.458 / 10.493 | 1.085 / 3.787 | −83.20% |
| Reserve | Repeat | 2.430 / 2.803 | 0.304 / 0.409 | −87.58% |
| Reserve | Confirm | 2.311 / 2.505 | 0.305 / 0.425 | −86.99% |

The [inventory samples](../../benchmarks/baselines/2026-12-13-macos-arm64/portable-tasks/inventory-bindings/)
and [worker samples](../../benchmarks/baselines/2026-12-13-macos-arm64/portable-tasks/worker-reuse/)
contain all three runs with compressed raw observations and phase summaries.
Recheck them with `node --test scripts/qualification/portable-costs.test.mjs`.
Collect new observations on an idle machine, keeping the outputs separate.

```sh
sh scripts/check.sh benchmark-inventory
node benchmarks/inventory/run.mjs
sh scripts/check.sh benchmark-worker-reuse
node benchmarks/worker-reuse/run.mjs
node benchmarks/inventory/run.mjs
node benchmarks/worker-reuse/run.mjs
```

## Verification controls

Before the new group was registered, `sh scripts/check.sh --list portable-tasks`
returned `Unknown check group`. It now lists the archive check, worker and
SDK builds and installed trial. The archive test rejected a substituted
development sample with local changes. It passed on the six distinct
clean runs. The legacy driver rejected a mismatched installed package
version and a shortened 75-test selection. The complete matrix passed.
The `node-consumer` group passed all 300 Node tests. The `docs`, `versions`
and `tensor` groups passed as well.
