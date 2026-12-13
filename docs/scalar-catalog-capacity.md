# Will a new scalar operation fit?

Check each target's **ordered list of declarations** as it will appear in
the worker v4 start frame. A single operation can appear in several targets.
Each occurrence takes one slot in its target, however many times a program
calls it.

Query the executable each target will run. This command opens no session.

```sh
target/lean/leselang-agent-worker --describe-operations
```

Apply the [discovery compatibility policy](operations-host-protocol.md#discovery-compatibility-policy).
The [schema 1 example](../fixtures/application-operations/worker-capabilities-v1.json)
advertises an inclusive range of 1–32 declarations. Keep any tighter local
ceiling.

## Add a read to two targets

Suppose the native and local targets can read a row's weight. Settings
has no row view. Propose this declaration for native and local only.

```json
{"name":"review.weight_at","parameters":{"index":"integer","revision":"integer"},"result":"integer","capability":"review.weight_read"}
```

| Target | Current declarations | Add | Proposed declarations | Slots left at 32 |
| --- | ---: | ---: | ---: | ---: |
| Native | 29 | 1 | 30 | 2 |
| Local | 27 | 1 | 28 | 4 |
| Settings | 5 | 0 | 5 | 27 |

Four additions to the original native catalog would require 33 slots.
Reject that proposal for native even though local could fit all four.
Keep the existing declarations intact. The host can narrow the proposal
or offer a separately selected catalog.

## Check the change before shipping

For each target, compare the proposed start fields with a known-good
snapshot for the same authorization choice. This example uses an
append-only policy. `additions` is the reviewed list for that target,
empty for settings.

```text
require proposed.operations == previous.operations ++ additions
require all operation names in proposed.operations are distinct
require proposed.grants == previous.grants
require catalog.min_operations <= length(proposed.operations)
require length(proposed.operations) <= min(catalog.max_operations, local_ceiling)
```

Here `++` concatenates arrays. Compare every declaration in order, including
its name, parameter map, result type and required capability. Validate the
[start frame](operations-host-protocol.md#start) including names, types,
parameter counts and encoded size.

The example uses a fresh capability. Reusing an already granted capability
would authorize another operation even with an unchanged grants array.
Test that the new read is denied with the previous grants, then explicitly
grant `review.weight_read` in a separate test and verify the typed result.
Recheck live grants at dispatch. Catalog capacity alone says nothing about
source compilation, Fuel or the number of requests a run can make.
