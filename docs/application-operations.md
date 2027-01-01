# Declare JS/TS host operations

A Node application can expose its own commands to an `AgentSession`. The
application declares each operation's Lese name, named parameters, result type,
required capability and JavaScript handler. The agent sees the signatures. The
application chooses the grants, executes the handlers and verifies the outcome.
The [scalar application host contract](operations-host-protocol.md) describes
the same roles and data for other host languages.

For a fixed task, see [generate bindings and invoke a task by ID](operation-interface.md).
The task example and the pipeline below share the same
[ledger](../consumer/javascript/agent/stock.mts) and generated registry.

## Run the independent example

With the repository's [pinned dependencies](../scripts/README.md) installed, run
from the checkout root.

```sh
npm run build --prefix packages/javascript
cargo build --manifest-path hosts/registered/Cargo.toml --locked --offline --profile lean --bin leselang-agent-worker
node consumer/javascript/agent/operations.mjs
```

The [stock Consumer](../consumer/javascript/agent/operations.mjs) submits
`stock.reserve |> stock.remaining` and an item name on the next line. Its offline
provider looks up both operations, checks that the first result fits the second
parameter, and generates this program from the catalog.

```lese
fn main(input: string) =
  bind(previous: stock.reserve(item: input),
       body: stock.remaining(ticket: previous))
```

The item travels separately in `plan.arguments.input`. The VM passes the
reservation ticket to the second operation. The Consumer verifies that the
reservation count grew by one, its item matches the request, and the observed
balance fell by one to the reported `9007199254740998`. A
[translation archive](../consumer/javascript/tests/operations.test.mjs) uses
the same provider with different names and a nullable intermediate result.
Worker v4 starts at `main`. The same source may define typed helper functions
and call them from `main`. Use `bind` to pass a previous Effect's value to a
later call. [Helper and binding syntax](language.md#expressions-names-and-helpers)

## Register operations and connect an agent

`defineOperation` infers TypeScript handler types from the declaration.
`createOperationRegistry` copies the declarations and exposes their immutable
schemas through `describe()`. Handlers stay in the application.

```ts
import { AgentSession, type AgentProvider } from "@leselang/bridge";
import { createNodeOperationHost } from "@leselang/bridge/node";
import { createOperationRegistry, defineOperation } from "@leselang/bridge/operations";

function createCounter(executable: string, provider: AgentProvider, canWrite: () => boolean) {
  let total = 0n;
  const registry = createOperationRegistry([defineOperation({
    name: "counter.increment", parameters: {}, result: "integer", capability: "counter.write",
    handle(_, context) {
      return context.commit(() => ++total);
    },
  })]);
  const host = createNodeOperationHost({
    executable, registry,
    grants: () => canWrite() ? ["counter.write"] : [],
    observe: () => total.toString(),
    verify: ({ before, after, report }) => typeof before === "string" && typeof after === "string"
      && BigInt(after) === BigInt(before) + 1n && report.effects === 1
      && report.result.type === "integer" && report.result.value === after,
  });
  return { session: new AgentSession({ provider, host }), close: () => host.close() };
}
```

Pass the absolute path of the standalone worker as `executable`. During
`session.submit(message)`, the provider receives
`{schema_version: 1, profile: "javascript.operations", operations: [...]}`.
Each entry contains exactly `name`, `parameters`, `result` and `capability`.
Set `profile: "lese.operations"` on `createNodeOperationHost` to use the same
catalog and report identity as the [C# host](dotnet-host.md). The host pins this
choice across discovery, execution and report admission. Omit the option for
the original `javascript.operations` identity.

The 0.3.0 scalar worker returns compile errors as text. The 0.3.6
SDK supports `compileDiagnostics: "v1"` on the Node host.
An editor can request error codes, parameter types and source byte ranges
when the installed worker's `--describe-operations` output lists `"v1"`
in `compile_diagnostics`. [Scalar compile diagnostics](operations-host-protocol.md#locate-scalar-call-errors-in-an-editor)

With SDK 0.4.1 through 0.5.2 and a worker advertising `"v2"`,
`compileDiagnostics: "v2"` also identifies selected parser and control
limits before the first request. [Diagnostic fields and error types](operations-host-protocol.md#identify-compile-limits-before-dispatch)
· [Generate bounded scalar tasks](scalar-source-shape.md)

A counter provider can return `{summary: "Increment the counter", source:
"fn main() = counter.increment()", arguments: {}}`. For several string inputs,
set `plan.inputMode` to `"named_strings"` and pass them by name. Operation
parameters inside the program can use any of the six Lese types below.

| Lese type | JS handler value | Report or wire value |
| --- | --- | --- |
| `integer` | `bigint` from 0 through 2⁶⁴ − 1 | Canonical unsigned decimal string |
| `string` | UTF-8 representable string | JSON string |
| `boolean` | `boolean` | JSON boolean |
| `none` | `null` | JSON null |
| `optional_string` | `string \| null` | JSON string or null |
| `string_list` | `readonly string[]` | JSON string array |

### Plan a catalog and check value sizes

Run the installed worker with `--describe-operations` to read its profiles,
entry contract and limits before opening a session. The v4 registry accepts
1–32 unique operations with up to eight required named parameters each. Count
the operations attached to the selected registry. A document registry with
27 operations has five slots left, even when a separate job registry exposes
three more operations. Select each run's declarations and grants together.
An application that edits versioned documents can check the selected document
and its revision again when committing the change.
[Worker discovery and older builds](operations-host-protocol.md#query-the-installed-worker)

Operation and capability names are dotted ASCII identifiers of up to 128
characters. Each segment and parameter name is a Lese identifier of up to 64
characters. A scalar string admits 4,096 UTF-8 bytes. A string list admits up
to 64 entries totaling 4,096 UTF-8 bytes. The worker entry accepts up to
eight named strings totaling 16 KiB. Encoded requests and replies also have
a 32 KiB inner wire limit, including JSON escaping and envelope fields.

When an operation accepts or returns JSON as a string, serialize the complete
value before measuring it. Here `report` is the application's JSON document.

```ts
import { readOperationValue } from "@leselang/bridge/operations";

const text = JSON.stringify(report);
const bytes = new TextEncoder().encode(text).byteLength; // Show this count in the editor.
const value = readOperationValue("string", text);        // Throws if the scalar exceeds its limit.
```

This count includes the escaping of any JSON text nested inside the document.
If a read can exceed the limit, the host can expose a summary and bounded
pages tied to one revision. The host declares the page size and the outcome
when that revision expires. [Revision-checked reads](guarded-jobs.md#read-related-fields-from-one-owner-revision)
· [Whole JSON rows and oversized entries](guarded-jobs.md#read-a-directory-without-splitting-rows)

For an integer result, check the report's result type and use
`readOperationValue("integer", report.result.value)` to recover an exact `bigint`.

## Authority, completion and verification

The Node host pins current grants at admission. If the application's initial
observation cancels the task or closes the host, admission ends before the
SDK calls the grant provider. The worker compiles the program
against the declared signatures and grants before the first callback. It starts
with 10,000 Fuel and drives each Effect through
`poll → authorize → dispatch → accept`. Each exchange has a scope, a serial,
a challenge and a deadline. Handlers may await work. Use `context.signal` for
cancellable work and `context.commit(() => ...)` for each synchronous state
change after an await. The registry checks live grants at handler entry, each
commit and result delivery. Fuel meters VM work. A handler owns the cost and
cancellation behavior of the application code it invokes.

For a handler that only needs the commit gate, the 0.5.2 SDK also
exports `createCommitOnlyRegistry` from `@leselang/bridge/operations`.
It accepts the same operation schemas. Each handler gets a frozen context
with only `commit`. Use `createOperationRegistry` for work that listens for
cancellation or calls `interrupt`. The TypeScript mapper selects the smaller
context automatically for its generated method adapters.

On Node the smaller context uses a private controller per execution. The
host checks the caller, the live grant and the absolute deadline before
each write and checks again before accepting a result. A suspended handler
can still finish after cancellation, but a late commit will fail. A custom
dispatcher can observe its authority's signal, so it always receives a
separate timed signal per Effect, even if it forwards to a generated binding.

If switching projects or identities invalidates outstanding work, cancel the
session at that transition. A grant callback reports the current policy each
time it is queried. Two projects can legitimately grant the same capability.

The optional synchronous `observe()` returns a bounded JSON snapshot. The host
copies it immediately before execution and samples it again when verifying the
same submission. `verify({plan, report, before, after, signal})` may return a
boolean or a promise. Check the submitted arguments and the transition in
application-owned state. Without `observe`, both snapshot fields are
`undefined` and the verifier can use its own evidence source. A successful VM
report includes the typed result, accepted Effect count and remaining Fuel.
`AgentSession` requires both a completed execution and successful application
verification to publish `verified`. By default the execution requires clean
worker exit.

In a `createNodeTaskHost` verifier, read `evidence.signal` if you need to
interrupt your own work. It is a read-only, enumerable property and may
be a getter. Repeated reads return the same native `AbortSignal` for that
verification. A later task gets its own signal. You can omit the property
when checking synchronous evidence. The host still checks cancellation
after the second observation and after the verifier settles. It also
rechecks the task's grants before handing back the result. With
`createNodeOperationHost`, the caller controls its own signal. The host
joins it to the host lifetime before the second observation so the first
abort reason survives a later close or caller cancellation.

A missing required grant prevents the first callback. A handler exception,
invalid reply, cancellation or timeout stops the run. Already committed effects
remain visible and the host does not replay them. An application-verification
failure retains the completed report. Check `outcome.possiblePartialEffects`
and reconcile against application state before submitting a new command.
Call `session.cancel()` to cancel a submission and `host.close()` when disposing
the host.

### Reuse a worker for sequential tasks

For bursts of scalar calls on one application endpoint, the 0.5.2
SDK and worker offer an opt-in mode. Keep the task host open across calls.

```js
const tasks = createNodeTaskHost({ ...options, workerReuse: "sequential-v1" })
try {
  const first = await tasks.invoke("read_stock", {})
  if (first.status === "verified") {
    const next = await tasks.invoke("read_stock", {})
    console.log(next.status)
  }
} finally {
  tasks.close()
}
```

Here `options` supplies the generated descriptor, bound registry, executable,
grants and verifier from the [inventory example](../consumer/javascript/agent/stock-tasks.mjs).
The example also accepts `createStockTasks({ grants, workerReuse: "sequential-v1" })`.
Keep the returned `agent` for the next call on that inventory and call
`agent.close()` when finished. Omitting `workerReuse` still starts a fresh
process for each execution.

`createNodeOperationHost` accepts the same option with
`profile: "lese.operations"`. Both entries allow one active task at a time.
In `sequential-v1` the worker compiles the program on every call.

With the 0.5.2 SDK and worker, use `workerReuse: "sequential-v2"`
in the same example to keep the last compiled program on that endpoint.
Two consecutive reads then compile once. Each read still calls the
application and observes the current balance. Consecutive reservations can
pass different `item` values to the same program. Each submission can
commit a new write, so reconcile a missing receipt before submitting again.
Changing source, declarations or the set of grants triggers compilation.
For a [reservation followed by a read](acceptance/javascript.md#same-endpoint-fresh-authority),
keep the same host and have `grants()`
return only `["stock.read"]` for the second call. The read sees the reservation
even though a second write is now denied.

Alternating `read_stock` and `reserve_stock` on one host
keeps the worker alive but replaces the program on every call. In the
[inventory comparison](acceptance/agents.md#2026-12-13--prepared-tasks-and-alternating-calls),
v2 saved time on repeated tasks and had no consistent advantage when switching.
Each call starts a fresh VM with current permissions, Fuel and its own
receipts. See the [matching rules](operations-host-protocol.md#reuse-the-last-compiled-program)
and [paired measurements](../benchmarks/worker-reuse/README.md#compare-compilation-on-repeated-tasks).

The [sequential protocol](operations-host-protocol.md#sequential-workers)
uses a scoped report as its completion boundary. Choose the default if each
task needs process isolation or a clean exit before verification. The SDK
releases a reusable process after 64 successful executions, one second of
inactivity or `close()`. A logged execution or `executeProfiled` retires
any idle worker and runs in a dedicated process. A failed handshake,
interrupted exchange or invalid report ends reuse of that process. The
SDK never retries a task or silently changes modes on a failed handshake.
The earlier 0.4.3 pair supports `sequential-v1`. The 0.4.2 worker supports
the default path only. Require a worker advertising `--serve-operations=v2`
before opting into program reuse.

### Review a record under one identity

The [read-only review tests](../consumer/javascript/tests/scalar-review.test.mjs)
use a busy record with no revision. A replacement can have exactly the
same status, revision and generation. The owner supplies a separate
identity for the pending action. Compare it at admission, again in the
handler and once more in the verifier. When a handler detects a change,
`context.interrupt("owner_changed")` keeps the reason on the host side.
If the change happens after the callback, withhold the completed value
when `host.verify` returns false. Keep the raw result private until then.

Choose the catalog for the active scope first. An operation declared only
in another catalog and a misspelling both give `unknown_operation` with
v1 compile diagnostics. Only the application knows whether a different
scope exists and whether the user may discover it. Avoid automatically
merging catalogs or retrying under new grants.

For an older integration, update the worker and the complete Node bridge
together before requesting diagnostics. Confirm the installed executable
advertises the selected version with `--describe-operations`. The separate
`--describe` command lists registered GUI operations. Avoid matching display
strings across builds. [Cross-version trial](acceptance/agents.md#2026-12-13--read-only-review-across-worker-versions)

### Verify identifiers from the current run

The Node SDK can keep selected intermediate results for the application's
verifier. The following program passes a version to a job and the job ID to
the result view. Two runs may both return `"done"`, even if the view opened an
older job.

```lese
fn main(key: string) =
  bind(version: documents.save(key: key), body:
    bind(job: jobs.submit(version: version), body: jobs.open(job: job)))
```

Select the operations that issue IDs when constructing the host. Here
`readSelection()` returns the application's own current selection and its
persisted job record. The verifier checks the IDs and the displayed result.

```ts
const host = createNodeOperationHost({
  executable, registry, grants,
  receiptOperations: ["documents.save", "jobs.submit"],
  verify({ report, receipts }) {
    if (receipts?.length !== 2 || report.effects !== 3) return false;
    const [saved, submitted] = receipts;
    const view = readSelection();
    return saved?.operation === "documents.save" && saved.requestId === 1
      && submitted?.operation === "jobs.submit" && submitted.requestId === 2
      && saved.value !== null && submitted.value !== null
      && saved.value === view.versionId && submitted.value === view.jobId
      && view.job.versionId === saved.value && view.job.id === submitted.value
      && report.result.value === view.result;
  },
});
```

Omitting `receiptOperations` disables collection. Use distinct declared
operation names returning `string`, `optional_string` or `integer`. Each
matching call contributes one frozen `{ operation, requestId, value }` record
in execution order, including repeated calls. The one-based request ID
counts all Effects. An absent optional string stays `null` and unsigned
integers retain their full decimal representation.

Only the matching verifier gets this frozen list after successful execution.
The SDK adds no receipt list to the worker protocol, report, session state
or log. The program still controls its own final return value. Select only
identifiers the verifier needs. An interrupted execution leaves no list
for recovery. The application owns its durable intent keys and receipts.

`AgentSession` supplies a fresh signal for each submission. With direct
`execute` or `executeProfiled`, create a new `AbortSignal` for each attempt
and pass that same signal to its `verify` call. When collecting receipts,
the host rejects a reused execution signal with
`operation_receipt_signal_reused` before entering a handler. This keeps
identical report strings from sharing a verification identity.
[Independent Consumer checks](../consumer/javascript/tests/operation-receipts.test.mjs)
· [Shared Rust, Node and C# evidence contract](operations-host-protocol.md#host-interruptions-and-verification-receipts)

### Identify a host interruption

A handler may call `context.interrupt("context_changed")` or
`context.interrupt("save_unconfirmed")` to stop an Effect. Use a public
application-defined Lese identifier of up to 64 ASCII characters. Keep user
input, exception messages and private IDs out of the code. The call throws
and closes that handler's commit gate. Let the exception propagate.

The failed `AgentOutcome` and terminal `AgentState` carry an optional frozen
`interruption`, for example
`{ operation: "documents.save", requestId: 1, code: "save_unconfirmed" }`.
For direct calls, import `getOperationInterruption` from
`@leselang/bridge/node` and pass it the original rejected error. Ordinary
exceptions and cancellation carry no declared reason. The SDK keeps the
worker's existing uncertainty response and omits the code from session logs.
An interruption tells the caller which operation stopped. A write may
already have committed, including when the project changed.

### Reconcile a write under fresh authority

For a workflow that must resolve a lost reply, supply a business operation
key before the write. The application can record a receipt with the mutation
and expose a read-only lookup for that key. After a failed submission, a
fresh session can use the lookup grant to see whether that specific write
committed. An empty lookup while a writer is still in flight leaves the
outcome open. Reusing the key on an ordinary write can apply it again, as
shown by the [three-Consumer loss experiment](acceptance/agents.md#2026-11-27--losing-a-write-request-or-its-successful-reply).

If a host offers an idempotent write, keep the business key across sessions.
For example, `ledger.add_once(key: key)` increments the balance and records the
resulting receipt on first use. On subsequent calls with that key it returns
the stored receipt, even if other writes have since changed the balance. Keep
the receipt and the business mutation in the same application commit. The
session still needs the write grant to call the operation again. Any other
Effects in the resubmitted program run according to their own contracts.
The [same-key retry experiment](acceptance/agents.md#2026-11-27--same-key-retry-after-an-interrupted-write)
shows the callback counts, commits and original receipt on all three hosts.

The JS registry is framework-independent. The Node adapter selects worker v4.
For registered GUI objects and their semantic task catalogs, use the
[registered agent host](registered-agent-host.md). Run
`sh scripts/check.sh node-consumer` to exercise both paths, including a temporary
application installed from the packed SDK.
