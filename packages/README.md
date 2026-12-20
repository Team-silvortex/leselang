# Host SDKs

Choose the binding that fits the application process. Each row names the
public entry point and the scope an independent Consumer exercises.

| Language | Public entry | Supported integration |
| --- | --- | --- |
| Rust | [`leselang_vm::embedding`](../docs/embedding.md) · [Optional source mapper](rust/README.md) | Register handlers with `HostBuilder` or generate bindings and tasks from an annotated `impl` in 0.4.8. Both use the in-process VM and explicit `poll → authorize → dispatch → accept`. |
| JavaScript / TypeScript | [`@leselang/bridge`](javascript/README.md) | The root exports the portable bridge and agent interfaces. The `/operations`, `/node`, `/dom` and `/wasm` entries cover scalar commands, Node workers, DOM controls and browser execution. The Node Consumer tests the packed SDK with [optional sequential workers](../docs/application-operations.md#reuse-a-worker-for-sequential-tasks). |
| C# | [`LeseLang.Operations`](../docs/dotnet-host.md) | Reference the .NET project or its built assembly. The scalar host uses worker v4. The independent GUI v3 peer uses the assembly's public framing interface. |
| Python | [`leselang_operations`](python/README.md) | The scalar host calls synchronous application handlers and exchanges worker v4 frames. Applications provide declarations, grants and their own readback checks. |
| C11 / C++17 | [`<leselang/operations_wire.h>`](native/README.md) | Compile the C source and link it with cJSON. Both languages can decode bounded worker metadata and convert exact decimal `u64` values. The reference application drives the worker session. |

Pin the source revision or artifact used by the application. The worker,
SDK package and wire protocol have separate version identities. Ask the actual
worker for its scalar capabilities with `--describe-operations`. For GUI
operations use `--describe`. [Release lines](../docs/versioning.md) ·
[Worker capability fixture](../fixtures/application-operations/worker-capabilities-v1.json)

## Run a first host from source

From the repository root, use the pinned Rust toolchain and Python 3.8+
to try the scalar binding. The independent Python application uses the SDK
in this checkout and keeps its own meter balance in memory.

```sh
cargo fetch --locked --manifest-path hosts/registered/Cargo.toml
cargo build --locked --offline --manifest-path hosts/registered/Cargo.toml --profile lean --target-dir target --bin leselang-agent-worker
worker=target/lean/leselang-agent-worker
"$worker" --describe-operations
PYTHONPATH=packages/python python3 -B consumer/python/meter.py "$worker" fixtures/application-operations
```

`--describe-operations` lists the installed worker's scalar binding and
limits. The application declares `meter.add` and `meter.read` and supplies
the grants for each run. Look for these `LESE_METER` records on stdout.
Each compares the VM outcome with the actual balance in the application.

| Case | VM outcome | Committed writes | Final balance |
| --- | --- | ---: | ---: |
| `two-effects` | 2 Effects, result `9007199254740993` | 1 | 9007199254740993 |
| `missing-grant` | Refused before a callback | 0 | 9007199254740992 |
| `post-write-invalid-result` | Failed after the write callback returned the wrong type | 1 | 9007199254740993 |

Workers 0.3.0, 0.3.6, 0.3.7, 0.3.8, 0.4.0, 0.4.1, 0.4.2, 0.4.3, 0.4.4, 0.4.5, 0.4.6, 0.4.7 and 0.4.8 support both `--describe-operations` and the GUI
catalog query `--describe`. Workers 0.3.6 through 0.4.8 also support `--help` and `--version`.
The one-button Node Consumer exercises an explicit grant, denial and
failure after a write. [First GUI workflow](../docs/node-agent-host.md#first-gui-workflow) ·
[Development snapshots](../docs/versioning.md#development-snapshots)

## Keep a worker-only upgrade receipt

For a development trial, run this script from the checkout used to build
the worker above. Keep the receipt with the application's dependency pin.
The inventory tool uses Node's standard library.

```sh
set -e
worker="$PWD/target/lean/leselang-agent-worker"
receipt=$(mktemp -d "$PWD/target/worker-receipt.XXXXXX")
node scripts/build-manifest.mjs create --worker "$worker" --output "$receipt/inventory.json"
node scripts/build-manifest.mjs verify --worker "$worker" --manifest "$receipt/inventory.json"
uname -sm > "$receipt/platform.txt"
cp hosts/registered/Cargo.toml "$receipt/worker-package-manifest.toml"
if worker_version=$("$worker" --version </dev/null 2>/dev/null); then
  printf '%s\n' "$worker_version" > "$receipt/worker-package.txt"
fi
"$worker" --describe-operations > "$receipt/discovery.json"
PYTHONPATH=packages/python python3 -B consumer/python/meter.py "$worker" fixtures/application-operations > "$receipt/meter.log"
printf '%s\n' 'PASS: Python meter, including its refusal and partial-write cases' > "$receipt/result.txt"
```

`inventory.json` records the registered project baseline, actual checkout
revision and dirty flag, plus the executable's byte count and SHA-256.
`discovery.json` identifies the discovery schema and scalar worker protocol.
The copied Cargo manifest identifies the worker package in the build checkout.
For workers supporting `--version`, `worker-package.txt` also records the
version reported by the executable. Save the downstream application's
revision, selected profile, tested workflows, results and skips
alongside the meter result.

For a registered release, run the inventory tool from the checkout containing
the release registration. Set `implementation` to the clean implementation
checkout named in `project/version.json`, `worker` to its built executable,
and `receipt` to a fresh receipt directory.

```sh
node scripts/build-manifest.mjs create --require-baseline --source-root "$implementation" \
  --worker "$worker" --output "$receipt/inventory.json"
node scripts/build-manifest.mjs verify --require-baseline \
  --worker "$worker" --manifest "$receipt/inventory.json"
```

On receipt, compare the inventory's baseline SHA to the application's pin,
verify the delivered worker against the trusted inventory, then run discovery
and the application checks on those bytes. The digest proves a byte match.
Source provenance depends on the trusted build and distribution channel.
[Release and inventory policy](../docs/versioning.md#identify-the-actual-build)

## Add a language binding

1. Start with the language-independent contract for the chosen capability.
   The evaluator owns compilation, Fuel, Effect order and result admission.
   The scalar host contract defines the operation declarations and an optional
   stdio binding. [Scalar protocol](../docs/operations-host-protocol.md) ·
   [GUI object protocol](../docs/host-protocol.md)
2. Put language types, callbacks, cancellation integration, encoding and
   transport in the SDK. Keep application operations, live permissions,
   business decisions and independent observations in the application. A
   successful reply to a write still needs application readback to verify
   the business outcome. [Registered host guide](../docs/registered-agent-host.md)
3. Exercise the public entry from an independent Consumer. The shared meter
   program checks the exact integer result, two Effects and remaining Fuel.
   The failure cases check both handler counts and the balance after a missing
   grant or a bad return value following a write. Use the same fixtures across
   bindings. [Successful exchange](../fixtures/application-operations/two-effects.json) ·
   [Failure cases](../fixtures/application-operations/failure-vectors.json)

New observable execution rules belong in the shared contract and evaluator.
A language SDK can adopt an individual capability as its host needs it.
Nuis is the planned native host and will use the same conformance criteria.
