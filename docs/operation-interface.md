# Lese interface v1 and direct task invocation

An application can publish a task such as `reserve_stock` before an agent
connects. The agent reads the catalog and supplies a task ID and arguments.
The host already knows which operations to run, which grants they require
and how to verify the result.

Source mapping is optional in LeseLang 0.4.9. The interface
format is language independent. The [Rust mapper](../packages/rust/README.md)
generates in-process bindings during compilation. The TypeScript mapper
generates Node bindings for the existing [scalar host contract](operations-host-protocol.md)
and worker v4. Both derive a task catalog from the application source.

## Interface contract

The [JSON Schema](schemas/lese-interface-v1.schema.json) defines the document
shape. The rules below also govern byte limits, uniqueness, references and
composition. An implementation must check these before publishing tasks.

```json
{
  "schema_version": 1,
  "profile": "lese.interface",
  "operations": [
    { "name": "stock.reserve", "parameters": { "item": "string" },
      "result": "integer", "capability": "stock.write", "effect": "write" },
    { "name": "stock.remaining", "parameters": { "ticket": "integer" },
      "result": "integer", "capability": "stock.read", "effect": "read" }
  ],
  "tasks": [
    { "id": "reserve_stock", "summary": "Reserve one item and return remaining units.",
      "steps": ["stock.reserve", "stock.remaining"] }
  ]
}
```

- Use a UTF-8 JSON object up to 256 KiB. Require exactly the fields shown
  at each level. Reject duplicate keys, invalid Unicode, unsupported versions
  and unknown profiles. Decode raw JSON before any conversion that drops
  duplicate keys. For serialized input the version must be the JSON integer
  token `1`. Reject `1.0` and `1e0` before a generic number conversion.
  Input supplied as an already decoded object has lost these lexical details.
- Identifiers match `[A-Za-z_][A-Za-z0-9_]{0,63}`. Reserve `fn`, `true`,
  `false`, `none`, `body` and the prefix `_lese_`. Qualified names have two
  or more dot-separated identifiers, at most 128 characters in total.
  Names and IDs are case sensitive.
- Declare 1–32 operations with unique qualified names. Each has one qualified
  capability, a map of 0–8 identifier keys to scalar types, one scalar
  result type and an effect of `read` or `write`. The six scalar types and
  their wire encodings follow the [scalar protocol](operations-host-protocol.md).
  Parameter order has no meaning in the document. A binding must know the
  native calling convention independently.
- Declare 1–32 tasks with unique identifier IDs. Each summary is nonblank,
  contains no NUL and fits in 1,024 UTF-8 bytes. Each task lists 1–8 distinct
  declared operation names in execution order. An operation can serve many
  tasks or remain internal.
- The first step takes zero or more named `string` inputs. The caller supplies
  exactly those keys, with `{}` for no inputs. Each value fits in 4,096 UTF-8
  bytes, with no NUL and a total limit of 16 KiB. Every later step takes
  exactly one argument of the preceding result type. Pass that result unchanged
  to this argument. The final step determines the task result.

### Agent catalog

Derive a separate document with `schema_version: 1`, `profile: "lese.tasks"`
and a `tasks` array in declaration order. Each entry copies `id`, `summary`
and `steps`, takes `parameters` from its first step and `result` from its last,
and lists `capabilities` once each in first-use order. Set `effect` to `write`
if any step writes and `read` otherwise. The
[complete inventory catalog](../consumer/javascript/agent/generated/catalog.json)
also contains a zero-input read.

A capability in this catalog describes a requirement. Discovery grants no
access. Only task IDs can be invoked through this surface. A host owns its
handlers, current permissions, object identity, intent lifetime and business
verification. Keep those decisions out of the portable description.

## Check a new binding

Use the [shared cases](../fixtures/application-operations/interface-v1.json)
and [expected catalogs](../fixtures/host-semantics/README.md) as independent
references for each mapper. The outer fixture version
identifies this test data format. The descriptor and catalog each carry their
own profile and version.

1. For each `valid` case, compare the mapped declaration with `descriptor`
   and the published tasks with the file named by `catalog` under
   `fixtures/host-semantics/`. Compare objects by key, arrays in order and
   integer results as exact decimal strings. Run `call.task` with
   `call.arguments` and require the expected typed `result` and `effects`.
2. Reject each `invalid` case before consulting the registry or live grants.
   When `raw` is present, pass its decoded string directly to the interface
   reader without parsing its contents first. Otherwise use `descriptor`.
3. For `mismatched_bindings`, pair the valid descriptor identified by `base`
   with the replacement set of native `operations`. Refuse publication before
   entering a handler, even if only the required capability differs.
4. Exercise the inclusive `utf8_limits` and one additional ASCII byte. Pad the
   label document with trailing spaces. Fill the summary and one argument with
   complete `中` characters and ASCII `a` for the remainder.

| Case | Application check |
| --- | --- |
| `stock` | Start with `9007199254740999` units. A read takes no input. A reservation records the requested item once under ticket `9007199254740993` and reads the new balance using that ticket. |
| `label` | Declare the native method in `zone, code` order. Both argument orders must produce `东区 / A1`. |
| `review` | Resolve `First report` to `doc_1`, mark it once and verify receipt `9007199254740993`. The middle write makes the task a write. The final read reuses the first capability. |

The [SDK checks](../packages/javascript/test/interface-v1.test.mjs) cover
declarations and admission. The [label and review tests](../consumer/javascript/tests/interface-v1.test.mjs)
and [installed inventory Consumer](../consumer/javascript/tests/package.test.mjs)
exercise generated Node bindings on a real worker. The independent
[Rust Consumer](../consumer/tests/interface_mapping.rs) runs the same cases
through the embedded VM.

## Generate from Rust source

Use the [Rust SDK](../packages/rust/README.md) on an inherent `impl`.
The [inventory declaration](../consumer/examples/mapped_inventory/stock.rs)
uses `#[lese_host(stock)]`, one `#[lese_task(...)]` for each public task and
`#[lese(read, "stock.read")]` or `#[lese(write, "stock.write")]` on each
exported method. The macro generates type-checked calls, `INTERFACE_JSON`
and `CATALOG_JSON` without executing the application.

```sh
cargo run -q --manifest-path consumer/Cargo.toml --locked --offline --profile lean --target-dir target --example mapped_inventory -- --catalog
cargo run -q --manifest-path consumer/Cargo.toml --locked --offline --profile lean --target-dir target --example mapped_inventory
```

Use `--interface` to export the portable descriptor. At runtime,
`TaskHost::bind` registers the methods and compiles the tasks. The
[application](../consumer/examples/mapped_inventory/main.rs) calls
`discover()`, supplies grants and named data to `start()`, drives the
original session and checks its ledger before returning a verified result.
No JavaScript toolchain or generated Node files participate in this path.

## Generate from an existing application

The TypeScript path uses a source tool and a separate worker.

After [building the SDK and worker](node-agent-host.md#build-and-run), use
Node 24.6 or later from the repository root. The development tool lives in
the source checkout. Use a dedicated output directory. Generation replaces
`interface.json`, `catalog.json` and `bindings.mjs` there.

```sh
npm run check:catalogs --prefix consumer/javascript
node packages/javascript/tools/generate-interface.mjs consumer/javascript/agent/stock.mts consumer/javascript/agent/generated
node packages/javascript/tools/generate-interface.mjs --check consumer/javascript/agent/stock.mts consumer/javascript/agent/generated
node consumer/javascript/agent/stock-tasks.mjs
node --test consumer/javascript/tests/stock-tasks.test.mjs
```

The [existing stock ledger](../consumer/javascript/agent/stock.mts) has
one named exported class. Attach `@leseHost stock` to it and use one
`@leseTask` per public task. For example,
`@leseTask reserve_stock reserve|remaining Reserve one item and return remaining units.`
declares a chain of two methods. Each exposed method has an explicit marker
such as `/** @lese write stock.write */` on `reserve(item: string): bigint`.
The tool derives the qualified name, argument names and types and result type
from the declaration. The ledger's unmarked `observe` and `snapshot` methods
stay private to the application.

The [extractor](../packages/javascript/tools/typescript-source.mjs) parses
a trusted UTF-8 `.mts` file up to 256 KiB without executing imports, initializers
or handlers. Type-check the program separately. Use public synchronous instance
methods with explicit result and parameter types. Overloads, generics,
decorated methods, rest, destructuring, optional and default arguments are
outside this mapper's scope.

| TypeScript declaration | Interface type |
| --- | --- |
| `string` | `string` |
| `bigint` in the unsigned 64-bit range | `integer` |
| `boolean` | `boolean` |
| `null` | `none` |
| `string \| null` | `optional_string` |
| `string[]` or `readonly string[]` | `string_list` |

[Generated bindings](../consumer/javascript/agent/generated/bindings.mjs)
retain native argument order and call `context.commit` immediately before
each declared write. A read must be side-effect free. The application is
responsible for that promise and for checking the intended object at commit.

The current mapper selects `createCommitOnlyRegistry` when available and
falls back to `createOperationRegistry` with older bridges. Generated
methods only receive their declared parameters. The binding uses the commit
gate for writes. This choice is local to the JavaScript binding and leaves
the descriptor, catalog and worker protocol unchanged. Regenerate existing
bindings to use the optimization. Older bindings continue to use the full
context. Handwritten handlers that need to stop work on cancellation should
keep the ordinary registry and subscribe to `context.signal`.

`--check` compares all three artifacts with fresh generation without writing.
Loading the binding compares the SHA-256 of each JSON file's original bytes
with the value embedded at generation. Preserve UTF-8 and LF line endings,
including the final newline. Copy all three files together and use `--check`
in CI. This byte check catches edits hidden by a normal JSON parse. It cannot
prove provenance or detect a change to an application method body.

## Invoke and verify

The [application entry point](../consumer/javascript/agent/stock-tasks.mjs)
passes the generated descriptor and `bindOperations(stock)` to
`createNodeTaskHost` from `@leselang/bridge/node`. The host supplies its own
`grants` and required `verify` callbacks. Here it also supplies `observe` and
selects `stock.reserve` as an internal receipt. The agent can use this code
from the repository root with Node's `--input-type=module`.

```js
import { createStockTasks } from "./consumer/javascript/agent/stock-tasks.mjs";

const { agent } = createStockTasks({ grants: () => ["stock.read", "stock.write"] });
try {
  const task = agent.discover().tasks.find(t => t.id === "reserve_stock");
  const outcome = await agent.invoke(task.id, { item: "Spare parts" });
  console.log(outcome);
} finally {
  agent.close();
}
```

`prepareOperationInterface` from `@leselang/bridge/operations` validates the
[descriptor](../consumer/javascript/agent/generated/interface.json) and
prepares fixed Lese source for each task at host setup. Keep the host alive
to reuse this work. The Node host checks the registered signatures. Every
invocation checks the exact input names and byte limits, then freezes a
fresh plan with its own copy of the arguments.
The host checks all required capabilities before observing application state
or starting the worker. A missing grant at this point returns `failed` with
`possiblePartialEffects: false`. By default each admitted invocation starts
a fresh worker. With [sequential reuse](application-operations.md#reuse-a-worker-for-sequential-tasks),
v1 compiles every call and v2 can reuse the last matching compiled program.
Both start a new VM session on every call. The
`poll → authorize → dispatch → accept` cycle still runs for each Effect.

The direct host checks the step sequence, arguments, Effect count and final
wire value. The application independently compares the ticket, item, number
of reservations and balance against the ledger. The host checks permissions
again before delivering the result. A verified reservation reports two
Effects and the exact decimal string `"9007199254740998"`. The first ticket
stays inside the host. A later `read_stock` takes `{}` and leaves the ledger
unchanged.

- Unknown tasks, invalid arguments and busy or closed hosts reject the call.
  One host handles one active invocation. `cancel()` requests cancellation
  and `close()` ends the host's lifetime.
- Only `verified` carries a result. A `failed` or `cancelled` outcome indicates
  whether partial effects are possible. After an uncertain write, reconcile
  with fresh authorized evidence before considering another attempt. There is
  no automatic replay or rollback.
- This trial uses a deterministic offline caller and an in-memory ledger.
  Agent selection, user interaction, scheduling and persistence belong to
  the application. For an agent that composes its own program, the existing
  [operation registry and session](application-operations.md) remain available.

## Compare two inventory hosts

The [offline caller](../consumer/javascript/agent/direct-tasks.mjs) has two
methods available on either endpoint, `discover()` and `invoke(id, args)`.
This inventory declares exactly one read task and one write task. The caller
selects the unique match for the requested effect and stops on ambiguity.
That selection rule belongs to this caller. Other agents can use their own
policy without changing the catalog.

```js
const { outcome } = await invokeByEffect(endpoint, "write", { item: "Spare parts" });
```

The [comparison](../consumer/javascript/tests/direct-task-parity.test.mjs)
changes only the launch command between the [embedded Rust application](../consumer/examples/inventory_endpoint/main.rs)
and the [TypeScript application](../consumer/javascript/agent/stock-endpoint.mjs)
using worker v4. The test process controls grants and interruptions and
inspects the ledger separately. Those commands are private to the test.
The invalid-ID case deliberately submits a stale selection directly to
each host. A missing endpoint fails the comparison.

After [building the SDK and worker](node-agent-host.md#build-and-run), run
the focused test from the repository root.

```sh
cargo fetch --manifest-path consumer/Cargo.toml --locked
cargo build --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --example inventory_endpoint --example lost_reply_relay
node --test consumer/javascript/tests/direct-task-parity.test.mjs
```

Read the original outcome and the independent observation together.
For example, revoking write permission immediately before commit and losing
a successful reply both produce `task_execution_failed` with
`possiblePartialEffects: true`. In the first case the ledger contains zero
reservations. In the second it contains one. The harness issues a fresh
read-only grant and requests `read_stock` once. The returned balance describes
the current state. Confirming a specific write requires evidence tied to
that attempt. The caller never repeats the reservation.

[Expected outcomes](../fixtures/application-operations/direct-task-outcomes.json)
· [Observed results](acceptance/agents.md#2026-12-13--one-offline-caller-on-two-inventory-hosts)

## Bind a review task to one visit

The 0.4.9 Consumer uses the same [offline caller](../consumer/javascript/agent/direct-tasks.mjs)
on an in-memory [review board](../consumer/javascript/agent/review-board.mjs).
The [first GUI workflow](node-agent-host.md#first-gui-workflow) uses the
JavaScript board directly. For generated tasks, the TypeScript mapper reads
the [annotated commands](../consumer/javascript/agent/review.mts) and
generates `read_review` and `complete_review`.
The [catalog](../consumer/javascript/agent/generated/review/catalog.json)
contains the required capability names. The host supplies the selected
record, the current visit and actual grants.

After [building the SDK and worker](node-agent-host.md#build-and-run),
check the generated artifacts and run the trial from the repository root.

```sh
node packages/javascript/tools/generate-interface.mjs --check consumer/javascript/agent/review.mts consumer/javascript/agent/generated/review
node --test consumer/javascript/tests/context-bound-tasks.test.mjs
```

In a module alongside the Consumer, bind the host before discovery.

```js
import { createNodeTaskHost } from "@leselang/bridge/node";
import { ReviewBoard } from "./review-board.mjs";
import { ReviewPage } from "./review-tasks.mjs";

const board = new ReviewBoard("item-7");
const page = new ReviewPage(board);
let grants = ["review.read", "review.click"]; // supplied by the application
const agent = createNodeTaskHost(page.bind(() => grants));
try {
  const task = agent.discover().tasks.find(t => t.id === "complete_review");
  const pending = agent.invoke(task.id, {});
  page.visit("tools");
  page.visit("inbox", board);
  const stale = await pending;
  // The old binding cannot deliver a result, even if grants still match.
  console.log(stale.status, board.record());
} finally {
  agent.close();
}
```

Call `visit` on navigation and explicit owner replacement, including a
replacement with the same ID. A repaint leaves the visit alone. The
[page binding](../consumer/javascript/agent/review-tasks.mjs) captures the
visit object as a generation token and the selected board's ID and revision.
An edit followed by undo still advances the revision. Only the binding that
committed the review advances its expected revision with that write.

- With `review.read`, invoke `read_review` to inspect the registered button.
  An existing `done` needs no click. A live draft returns `draft_conflict`
  without exposing the draft text. The caller chooses what to do next.
- With both grants, `complete_review` inspects the button, marks the pending
  record and reads the button again. The generated write uses the same
  synchronous mutation as the GUI. Verification checks the returned item
  ID, the button and the backing record. The ID alone cannot prove a write.
- If the visit changes, an in-flight Effect can fail with
  `task_execution_failed`. Even after successful verification, the host can
  still return `task_delivery_withheld`. Neither outcome carries the result.
  A possible partial effect requires checking application state.

For a new visit, create a new binding with explicit current grants. A fresh
read can establish the present status. It cannot acknowledge an old attempt.
Check the recipient again before rendering a delivered result. The example
uses scalar worker v4 for the generated steps. Its independent GUI probe
runs `gui.find` and `gui.observe` through the registered protocol.
[Observed results](acceptance/agents.md#2026-12-13--generated-review-tasks-across-visits)
