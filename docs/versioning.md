# Release lines and downstream upgrades

**`0.3.x` is the current integration line.** Its registered source
baseline is [recorded in JSON](../project/version.json). An application can
keep a previous pin until its own workflow passes against an upgrade.
The scope of each compatibility claim is the interface and the Consumer
tested. Platform qualification and feature maturity have their own
[evidence](../STATUS.md).

## Development snapshots

| Source to use | Full Git revision | What to expect |
| --- | --- | --- |
| Registered 0.3.0 source baseline | `fb5e28cb3f29b3f9d8b5a685ce8966dcffe835f9` | The pin in `project/version.json`. Rust callers can compile a named entry with `Host::compile_entry`. |
| Development snapshot labelled 0.3.5 | `952d66a58d2746824a0902c2362b9d65db96cf0e` | Includes `Host::with_compiler` for repeated compilation, session-local live grants and the two-Effect benchmarks. |

The 0.3.5 label is the Git commit subject. Both revisions declare `0.3.0`
for the Rust VM and the JavaScript bridge. To reproduce the newer behavior,
use the snapshot's full SHA in the source dependency or record the digest of
the worker or Wasm artifact you actually run. The 0.4.0 integration goals are
tracked separately. [Rust dependency setup](embedding.md#dependency-setup) ·
[Build inventory](#identify-the-actual-build) · [Project status](../STATUS.md)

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

For a local Node integration, build and pack the SDK using the pinned
development dependencies. Run from the Lese repository root.

```sh
mkdir -p target
bundle_dir=$(mktemp -d target/distribution.XXXXXX)
npm run build --prefix packages/javascript
npm pack ./packages/javascript --ignore-scripts --pack-destination "$bundle_dir"
cargo build --locked --offline --profile lean --target-dir target \
  --manifest-path hosts/registered/Cargo.toml --bin leselang-agent-worker
node scripts/build-manifest.mjs create \
  --worker target/lean/leselang-agent-worker \
  --bridge "$bundle_dir/leselang-bridge-0.3.6.tgz" \
  --output "$bundle_dir/inventory.json"
```

Pass the **worker actually launched**, including the compatibility example
when that is what the application runs. A scalar native application can
supply just `--worker`. A browser supplies `--wasm` and `--bridge`. A bundle
containing both runtimes can record all three. Keep an inventory per target
and delivery set. The output option creates a new file.

In the receiving application, use the standalone verifier, the trusted
inventory and the exact files being installed. Node and system `tar` are
sufficient for a packed SDK. Worker-only verification uses Node alone.

```sh
node build-manifest.mjs verify --manifest inventory.json \
  --worker ./leselang-agent-worker --bridge ./leselang-bridge-0.3.6.tgz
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
node --test consumer/javascript/agent/package.test.mjs
```

For the 0.2.5 and 0.3.0 source baselines, the 0.3.0 example catalog imports
`createSemanticCatalogBuilder`, which the older SDK does not export.
Use the Consumer from `0269dd8` to exercise the shared API in both directions.
From the 0.3.0 repository root, set `OLD_BRIDGE` and `NEW_BRIDGE` to the
two packed SDK paths and `OLD_WORKER` and `NEW_WORKER` to their respective
executables. Use absolute paths. The Consumer uses the pinned TypeScript
compiler already installed under `packages/javascript`.

```sh
mkdir -p target
compat_dir=$(mktemp -d "$PWD/target/compat-consumer.XXXXXX")
git archive 0269dd8cfe6684ad14d538182376c19cab5be989 consumer/javascript | tar -xf - -C "$compat_dir"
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
[Installed Consumer](../consumer/javascript/agent/package.test.mjs)
