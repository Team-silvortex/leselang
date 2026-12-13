# Generate a scalar task that fits

Two programs can issue the same sequence of reads and require different
parser depths. Decide which result must survive before simplifying the
last read. The [shared examples](../fixtures/application-operations/scalar-nesting-v2.json)
use a synthetic meter and one read grant. The Node Consumer returns the
one-based request number on each call so a change of result is visible.

## Sixteen reads, three outcomes

Each `bind` adds one call level. The host call in its initializer adds
another. The current parser allows 16 nested calls in each function body.
After 15 enclosing bindings, these two possible endings differ by one level.

| Fixture | Ending inside the 15th binding | Deepest call | Outcome |
| --- | --- | ---: | --- |
| `bound-16` | `bind(x15: meter.read(), body: x0)` | 17 | Parser rejects the program before the first read |
| `direct-16` | `meter.read()` | 16 | All 16 reads run and the result is 16 |

The direct ending returns the **last** read. To keep the **first** read,
give the remaining 15 reads their own helper bodies. This is `keep-first-16`.

```lese
fn row() =
    bind(x0: meter.read(), body:
        bind(x1: meter.read(), body: meter.read()))

fn five() =
    bind(x0: row(), body:
        bind(x1: row(), body:
            bind(x2: row(), body:
                bind(x3: row(), body: row()))))

fn main() =
    bind(first: meter.read(), body:
        bind(rest: five(), body: first))
```

The result is 1 after all 16 reads. The host still observes each read.
Helpers change the source shape without adding a new host operation or grant.

## Pass one revision through a group

In `typed-17`, the first read supplies a revision and the second supplies the
value to return. Each of five rows takes three more reads. The fixture uses
the same synthetic field for all three. Every field request carries the
first revision and a zero-based row index.

```lese
fn row(pos: integer, rev: integer) =
    bind(x0: meter.field(index: pos, revision: rev), body:
        bind(x1: meter.field(index: pos, revision: rev), body:
            meter.field(index: pos, revision: rev)))

fn five(rev: integer) =
    bind(r0: row(pos: 0, rev: rev), body:
        bind(r1: row(pos: 1, rev: rev), body:
            bind(r2: row(pos: 2, rev: rev), body:
                bind(r3: row(pos: 3, rev: rev), body:
                    row(pos: 4, rev: rev)))))

fn main() =
    bind(start: meter.read(), body:
        bind(listed: meter.read(), body:
            bind(b0: five(rev: start), body: listed)))
```

The result is 2. In a real application, check row availability first and
have the owner validate the revision on each dependent read, including
the list. Discard stale observations after a revision change.
[Read related fields from one owner revision](guarded-jobs.md#read-related-fields-from-one-owner-revision)

## Which budget rejected the task?

The reference compiler checks all declarations and both branches of a
choice, including work that would never run. It also checks the expression
after helper expansion. Repeating `five` in the fixture revisits the same
five rows. Parameters and argument expressions add nodes to that expansion.

| Planned reads | Groups after the first two reads | Parameterless helpers | Typed helpers |
| ---: | ---: | --- | --- |
| 32 | 2 | 32 reads | 32 reads |
| 47 | 3 | `call_limit` | `call_limit` |
| 62 | 4 | `call_limit` | `node_limit` |

All four failures occur before the first exchange. The worker reports the
first bound encountered. Satisfying that bound can expose a different one.

| Check | What it counts | Where to get the value |
| --- | --- | --- |
| Source parsing | Nested calls within one function, before expansion | Current [parser](../crates/leselang-syntax/src/lib.rs) constant `MAX_CALL_DEPTH` is 16 |
| Compilation | Host call sites across source declarations and separately in an expanded expression, including cold branches | Current [embedding defaults](../crates/leselang-vm/src/embedding.rs) allow 32 sites, 256 lowered nodes and lowered depth 32 |
| Worker catalog | Declarations selected for this target | `catalog.max_operations` from discovery, currently 32 |
| Execution | VM work and charges made by callbacks across the entire session | `limits.initial_fuel`, currently 10,000 |
| Transport | Actual requests sent during a run | `limits.max_requests`, currently 256. A host can enforce a smaller budget such as 64 |

The first two rows describe this implementation. Worker v4 makes no promise
about their numeric values or the order in which a compiler checks them.
For the last three rows, query the installed worker and apply the
[discovery policy](operations-host-protocol.md#discovery-compatibility-policy).
The [v2 diagnostic codes](operations-host-protocol.md#identify-compile-limits-before-dispatch)
are stable for that option. A generator can surface the cause without
parsing display text. The host decides whether a smaller task still serves
the original purpose.

Run the cases from the repository root with the worker test. The independent
Node check also verifies which read was returned and the arguments delivered
to the field handler. It requires the [built SDK and Consumer dependencies](../scripts/README.md).

```sh
cargo test --locked --offline --profile lean --manifest-path hosts/registered/Cargo.toml --test worker_operation_profile scalar_nesting
node --test --test-name-pattern='scalar nesting' consumer/javascript/agent/operations-conformance.test.mjs
```
