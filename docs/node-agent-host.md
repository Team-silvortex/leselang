# Run An Application-Owned Node Agent With A Rust Worker

The Node application owns its GUI controls, live permissions and business state.
A fresh Rust worker compiles each LeseLang program and drives the VM. Start
with one review button, then try the four-step publication workflow.

## Build And Run

From the repository root, use Node.js 24 with npm and the pinned Rust
toolchain. On a fresh checkout, install the dependencies and build both
the JavaScript SDK and the standalone worker.

```sh
npm ci --prefix packages/javascript --ignore-scripts
npm ci --prefix consumer/javascript --ignore-scripts
npm run build --prefix packages/javascript
cargo fetch --locked --manifest-path hosts/registered/Cargo.toml
cargo build --locked --offline --manifest-path hosts/registered/Cargo.toml --profile lean --target-dir target --bin leselang-agent-worker
```

Inspect the worker before opening a session. The first command prints its
package version. The next two describe the registered GUI catalog and the
scalar operation protocol respectively. Discovery grants no permissions.

```sh
target/lean/leselang-agent-worker --version
target/lean/leselang-agent-worker --describe
target/lean/leselang-agent-worker --describe-operations
```

## First GUI workflow

This walkthrough uses the one-button Consumer included in 0.3.6 and later.
If you built from the earlier 0.3.0 source pin, run the four-step
publication agent with the same build instead.
[Publication agent](#run-the-publication-agent) · [Development snapshots](versioning.md#development-snapshots)

The independent Consumer starts each invocation with one in-memory `review`
button in state `pending`. The program finds the button by name, observes
its revision and requests a click against that revision. By default the host
exposes its reader. Passing `--allow-review` also registers its click handler.
After the attempt, a fresh worker with read-only access obtains the state
again, and the Consumer checks it against the Node application's model.
[Click program](../fixtures/host-semantics/tauri-board-complete-review.lese) ·
[Readback program](../fixtures/host-semantics/tauri-board-read-review.lese)

After the [one-time setup](#build-and-run), run each command separately.
Each prints one JSON record.

```sh
node consumer/javascript/first-gui.mjs
node consumer/javascript/first-gui.mjs --allow-review
node consumer/javascript/first-gui.mjs --allow-review --fail-after-commit
```

| Arguments | `click.status` | `verified` | `readback.value` | `application.completions` | Exit |
| --- | --- | --- | --- | ---: | ---: |
| No arguments | `rejected` | false | `pending` | 0 | 1 |
| `--allow-review` | `ok` | true | `done` | 1 | 0 |
| `--allow-review --fail-after-commit` | `uncertain` | false | `done` | 1 | 1 |

The `grant` field is `null` or `"review.click"`. In the last run the handler
commits the change and then throws. The fresh read agrees with the application
(`readbackMatchesApplication: true`), while the workflow stays unverified.
Compare `readback.clicks` with the model's `application.completions`.

For a completed review, the click program uses four Effects and the read-only
program uses two. Each report must include its remaining Fuel and both control
snapshots. The Consumer compares the click snapshots with the application
before and after the action. Verification also requires the second worker's
own `gui.observe` reply, unchanged read-only snapshots and agreement with the
current application state. A cached report alone leaves `readback` at `null`.

`click` records the local handler's reply. If delivery fails, the primary
worker report can be unavailable even after a successful local reply. The
Consumer then attempts the read-only program once. An unavailable readback
appears as `null`; the application still reports its own state, and
`verified` stays false. The `errors` object identifies transport errors by
stage. Run `node consumer/javascript/first-gui.mjs --help` before setup to
see the options. Invalid arguments exit with status 2.
[Consumer implementation](../consumer/javascript/agent/first-review.mjs)

### Distinguish an action receipt from the current state

The registered board's `reviewWithReadback` runs its declared `read_review`
task on a connection with only read handlers. A verified `pending` value
allows the application to request `complete_review` once on its writable
connection. After that attempt it runs a fresh read-only session, including
when delivery of the click reply failed. Run the example against the local
worker after the setup above. It prints the observed handler invocations,
committed writes, and verification evidence for each case.

```sh
node --test --test-name-pattern='review outcome separates' consumer/javascript/tests/registered-task.test.mjs
```

| Application event | Writes | Action receipt | Independently observed value | At target |
| --- | ---: | --- | --- | --- |
| Review was already complete | 0 | `not_requested` | `done` | true |
| This click completed the review | 1 | `verified` | `done` | true |
| Operator reopened the review before readback | 1 | `verified` | `reopened` | false |
| Reply was lost after the write | 1 | `unconfirmed` | `done` | true |
| Operator edited during readback | 1 | `verified` | unavailable | unknown |

`executeVerified` returns the SDK's verification for that execution and
consumes its completion evidence. A caller using the two-call API can use
`execute` followed by `verifyDetailed` once. The application compares the
verified string with its own target. In the last case the SDK returns
`after_observation_mismatch`, so the application leaves the value and
`atTarget` null. The lost-reply case retains its uncertain receipt even
when the fresh read confirms the desired state.
[Application policy](../consumer/javascript/agent/first-review.mjs) ·
[Registered-board cases](../consumer/javascript/tests/registered-task.test.mjs)

A verified read of `12/12` can still lack a decision. The
[batch example](batch-evidence.md#read-a-completed-batch-again) reads
again after the application publishes the missing field. It keeps the
original job and withholds replies from a previous visit.

### When the user leaves and comes back

The 0.5.3 Consumer includes this example and also
[binds a generated task to the same review board](operation-interface.md#bind-a-review-task-to-one-visit).
The application owns the generation and the `stale_intent` reason.

The board checks whether item 7 is pending. While the reply is in flight,
the user visits Tools and returns to item 7. The page, item ID and button
value all match again. The user has started a new visit.

Give each visit or explicit replacement request a fresh generation in the
host. Capture it **before** starting the read. Keep it across the read-only
and writable sessions. An ordinary repaint can keep the existing generation.

```js
let generation = 0, current;
function visit(page, objectId) {
  current = Object.freeze({ page, objectId, generation: ++generation });
}

visit("inbox", "item-7");
const intent = current;
const isCurrent = () => current.page === intent.page && current.objectId === intent.objectId
  && current.generation === intent.generation;
```

Pass this synchronous predicate as the fourth argument to
`reviewWithReadback(actionHost, readHost, signal, isCurrent)`. Bind the
**same captured intent** to the action handler. After any asynchronous
preparation, check it inside the synchronous write boundary. Only a
literal `true` permits the write.

```js
context.commit(() => {
  if (isCurrent() !== true) throw new Error("stale_intent");
  completeReview(intent.objectId);
});
```

The Bridge still checks the control revision. The host's generation also
covers the gap between sessions. A verified reply can describe a past
operation accurately and still be ineligible to update the current view.

| When the user leaves | Click requests | Writes retained | Action receipt |
| --- | ---: | ---: | --- |
| Initial check or catalog reply pending | 0 | 0 | `not_requested` |
| Handler waiting before commit | 1 | 0 | `unconfirmed` |
| After commit, with a verified click reply | 1 | 1 | `verified` |

In each case the board returns its own `reason: "stale_intent"` and leaves
`observed`, `atTarget` and `readback` null. It never retries. Recheck the
intent at the point where your application renders a result. For a large
report, also [carry the observed snapshot ID](guarded-jobs.md#pass-a-gui-snapshot-to-the-reader).

Run the [six controlled pauses](../consumer/javascript/tests/registered-task.test.mjs)
with the local worker. The example holds a real reply while the test drives
navigation in memory.

```sh
node --test --test-name-pattern='late review check' consumer/javascript/tests/registered-task.test.mjs
```

## Run the publication agent

The publication application registers `draft`, `publish`, `status`, `reset`
and `unrelated` with `createRegisteredApplication`. Its `createRegisteredAgentHost`
uses the public `createNodeAgentTransport` from `@leselang/bridge/node`.
Publication copies the current draft into the published value, increments a
counter and updates status. The in-memory model survives each worker process.
[Declare controls](registered-agent-host.md#declare-the-application-controls) ·
[Registered host API](registered-agent-host.md)

```sh
npm run agent-demo --prefix consumer/javascript
npm run agent-demo --prefix consumer/javascript -- --text 'Article "文本" ✓'
```

Run `sh scripts/check.sh registered` for the worker library, protocol and independent
Rust Consumer checks; `sh scripts/check.sh node-consumer` additionally tests
the Node applications and old Tauri compatibility entry. [Test environment](testing.md)

The demo follows one explicit offline plan:

1. Read the current draft and verify its actual string result.
2. Require that result to match the supplied text, then bind it as the input to
   the publication task.
3. Read the published value and verify it against fresh application state.
4. Check the complete publication inventory without changing it.

The successful plan has 14 VM Effects: `2 + 9 + 2 + 1`. Its stdout record shows
the outcome, per-step results and retained application model. This provider
constructs a declared workflow directly; it does not interpret natural language,
contact a model or consume model credits.

To exercise a failure after the actual publication mutation:

```sh
npm run agent-demo --prefix consumer/javascript -- --text 'Retained publication' --fault-after-commit
```

This command intentionally exits unsuccessfully. Publication remains in the
application, the workflow reports possible partial effects, and later steps do
not run. There is no automatic retry or rollback.

The worker is the `leselang-agent-worker` binary in the independent
[`hosts/registered`](../hosts/registered/README.md) workspace. Its library owns
the registered-object gateway, task admission and explicit VM driver. Its
dependency graph contains no Tauri or WebView framework, including optional
dependencies. Tauri consumes that same library and retains its old public API
and `agent_worker` example as compatibility wrappers. Node Consumer checks
run on Linux and macOS. The same Rust worker also runs with the independent
[Windows C# Consumer](dotnet-host.md).

Applications can build this binary or install it to an application-owned prefix:

```sh
cargo install --path hosts/registered --bin leselang-agent-worker --locked --offline --profile lean --target-dir target --root /absolute/application-prefix
```

Configure the Node transport with the resulting absolute
`/absolute/application-prefix/bin/leselang-agent-worker` path. The SDK does not
download or install a runtime implicitly. Source dependencies are repository
local; this is a local build/install flow, not a published binary distribution.

Keep the selected worker at its installed path across calls. Copying the
same executable into a new temporary file for each task can incur a large
[first-launch delay on macOS](acceptance/javascript.md#2026-12-30--worker-launch-to-the-first-effect).
Using the installed file still lets each task start a fresh process.
Measure the first launch after installing or updating separately from
later starts of that file.

## Compose An Application Entry

An independent application imports both entries from the installed package:

```ts
import { randomUUID } from "node:crypto";
import { AgentSession, createRegisteredAgentHost, createSemanticProvider } from "@leselang/bridge";
import { createNodeAgentTransport } from "@leselang/bridge/node";

// application and addApplicationSemantics belong to your application.
const transport = createNodeAgentTransport({
  executable: "/absolute/path/to/leselang-agent-worker",
  catalog: addApplicationSemantics,
  executionReports: "v1",
});
const host = createRegisteredAgentHost({
  window: "my-application", epoch: randomUUID(), application, transport,
  observations: { before: "objects_before", after: "objects_after" },
  executionReports: "v1",
});
const session = new AgentSession({ host, provider: createSemanticProvider() });
try {
  const outcome = await session.submit("task my_declared_task");
  console.log(outcome.status);
} finally {
  session.cancel();
  host.close();
}
```

`NodeAgentTransportOptions` is exported from the same Node subpath. Its
`catalog(baseJson: string): string` callback synchronously enriches the real
worker's base catalog; `args?: readonly string[]`, `timeoutMs?: number` and
`onStderr?: (text: string) => void` configure delivery. The returned value is a
`RegisteredAgentTransport`. No Node-specific types leak into that public
declaration. Node 24 is the tested runtime, and the carrier uses only built-in
modules. The root browser entry does not import or re-export it.

The transport delivers `onStderr` diagnostics without awaiting storage or
display. A callback that throws or returns a promise that later rejects leaves
the worker outcome and subsequent executions intact.

The example explicitly enables `executionReports: "v1"` on both the transport
and host. The transport requests worker protocol v3; the host admits its bounded
execution-failure reports. These are separate choices: a report verifier does
not configure a worker, and a worker does not choose the host's verification
contract. The setting is captured at construction. Omitting it retains the
original protocol and exception behavior. Unsupported workers fail without
downgrade or retry. See [execution failure reports](execution-reports.md).

With `executionReports: "v1"`, the optional `onWorkerProfile(sample)` transport
callback selects the reference worker's profiling handshake. It receives host
lifecycle durations and worker phase totals on normal report delivery. A
cancelled run that reached readiness supplies host timings and a null
`worker_profile`. An exception or rejected promise from the profile observer
leaves the original report or cancellation available to the caller. The
transport validates the worker's timing data before calling the observer.
[Measurement boundaries and example](../benchmarks/worker-phases.md)

The package remains private and is installed from a local build or packed
tarball. The tarball contains both public entries and declarations, with no
runtime npm dependencies or worker binary. No copying of the carrier source
into each application is required.

The small reference composition can be used directly from a repository-root
Node ESM program:

```js
import { createPublicationAgent } from "./consumer/javascript/agent/assistant.mjs";

const assistant = createPublicationAgent({ executionReports: "v1" });
try {
  const published = await assistant.session.submit("task publish_article:Hello from Node");
  const read = await assistant.session.submit("task read_publication");
  console.log(published.status, read.status, assistant.application.snapshot());
} finally {
  assistant.close();
}
```

Each description launches `leselang-agent-worker --describe` and reads its actual base
operation catalog. The application adds its own semantic declarations and
validates them through the public SDK. The worker does not choose an application
task or provide a business-verification claim.

Use [`defineSemanticCatalog`](semantic-authoring.md) to compose that base with
typed v1/v2 declarations. The reference application now declares its four tasks
directly and shares the publication definition with the legacy v1 Consumer;
it does not parse and modify a completed catalog to upgrade its semantics.
Its two semantic author modules and application adapter also pass strict
TypeScript `checkJs` using public types.

The v2 entry uses [`defineRegisteredTask`](registered-tasks.md) for common
registered-control sequences. It retains explicit inventory, editable-draft,
published-value and publication-count checks. The legacy v1 declaration stays
unchanged. The constructor emits the same semantic vocabulary, so the existing
provider, worker and independent verifier need no application-specific branch.

| Declared task | Input | Verified result | VM Effects on success |
| --- | --- | --- | --- |
| `read_draft` | None | Observed current draft string | 2 |
| `publish_article` | Named string `text` | Boolean `true`, plus publication and preservation predicates | 9 |
| `read_publication` | None | Observed actual published string | 2 |
| `check_publication` | None | `none`, with all five observations unchanged | 1 |

Read and check contracts compare complete before/after records for all five
objects. Publication checks the submitted text, publication count and status,
while preserving unrelated controls. The public host additionally compares the
report with independent application observations captured before execution and
at verification time. A worker success alone does not satisfy those checks.

The registered host exposes both Boolean `verify` and `verifyDetailed` through
the public SDK. Sessions select the detailed hook once and retain bounded
`verificationFailure` reasons on failure, including report correlation and fresh
application-state mismatches. Both host entry points consume the same one-use
completion evidence; do not call them in succession for one execution. See
[verification diagnostics](verification-diagnostics.md) for the cause groups and
unchanged stop, partial-effect and no-automatic-retry behavior.

For another application, declare its controls with `createRegisteredApplication`
and provide its own semantic catalog builder. The reference
[`application.mjs`](../consumer/javascript/agent/application.mjs) uses this helper
for attachment, cleanup and fresh observations. Its handlers still update the
retained model through `context.commit` and explicitly notify dependent controls
with `context.changed`. A custom `attach`, `detach` and `observe` connection
remains supported. The Node carrier accepts a trusted
absolute executable path, optional fixed argument prefix and catalog callback.
These belong to application configuration. Model output must not choose an
executable, shell command or process arguments. Source and typed task arguments
are sent as separate fields over stdin; `spawn` runs with `shell: false`.

## Worker Protocol And Bounds

The private line-oriented carrier defaults to `agent_worker_version: 1`. Plans
with explicit `inputMode: "named_strings"` use version 2; every record in that
execution must retain its selected version, without fallback. See
[v3 named task inputs](named-task-inputs.md). With transport
`executionReports: "v1"`, both kinds of plan use worker version 3, and the start
record additionally requires `input_mode: "single_string"` or `"named_strings"`.
`single_string` still allows zero or one input; `named_strings` allows zero to
eight. A semantic v3 plan with no inputs still selects `named_strings`.
Versions 1 and 2 reject the additional field; version 3 rejects its absence,
`null`, unknown values and extra fields. Inner Bridge messages remain version 1.
Worker version, semantic catalog version and report dialect are distinct.
`--serve`
accepts one initial `start` record containing `scope`, `source` and `arguments`.
Complete syntax, type and argument admission occurs before the first request
for a registered object. Subsequent `request` and `reply` records carry a fresh
64-character hexadecimal challenge plus the existing Bridge message. Both sides
check the pending request and complete window/epoch/session/request identity;
unsolicited, duplicate and foreign delivery fails the execution.

One terminal `report` record contains the original report JSON in the
`report_json` string. An `error` record instead reports bounded failure text.
In worker v3, a live connection can deliver a failed execution as a report after
successful task admission. It contains the fixed identity below, `status`,
bounded `error`, `possible_partial_effects: true` and a typed
`execution_failure.code`. It does not invent a result, Effect count, Fuel balance
or final observation. Successful report bytes keep their existing shape.
The worker fixes the report profile to `javascript.registered`, kind to
`javascript_task_run`, and observation fields to `objects_before` /
`objects_after`. Neither a provider nor the startup record selects these values.
Reports preserve typed scalar results and exact `u64` bytes; the carrier does
not parse result integers through JavaScript Number.

| Boundary | Limit |
| --- | --- |
| Startup JSON line | 128 KiB |
| Source | 16 KiB, with no NUL |
| Task inputs | v1 / v3 `single_string`: zero or one string; v2 / v3 `named_strings`: up to eight. Each is at most 4096 UTF-8 bytes, with no NUL; named values total at most 16 KiB |
| Request/reply envelope | 64 KiB; the inner gateway message still has its existing 32 KiB limit |
| Original report JSON | 128 KiB |
| v3 failed report error text | Nonempty, at most 4096 UTF-8 bytes; truncation preserves character boundaries |
| Error-frame text, all worker versions | At most 1024 UTF-8 bytes |
| Terminal envelope / accumulated incomplete frame | 512 KiB |
| Base catalog | 256 KiB |
| Worker stderr | 128 KiB |
| Execution stdout total | 256 request envelopes plus one terminal-frame budget |
| Worker startup or request interval | 5 seconds, including bounded request write/read waits |
| Parent whole-process deadline | 15 seconds by default; trusted configuration may select 20–60,000 ms |

Decoders reject duplicate JSON fields, invalid UTF-8, malformed shapes and
incomplete frames. Envelope numbers must fit the carrier's integer domains.
The Node parent only resolves execution after exactly one complete terminal
report, no trailing data, child `close`, and exit code zero. A report followed
by a hang, nonzero exit or another frame is not accepted. Raw report bytes then
pass the SDK's semantic and independent application checks.

The Rust worker retains explicit `poll → authorize → dispatch → accept`, its
10,000-Fuel budget and the original registered-object gateway. Bootstrap and
final host observations are additional transport reads outside VM Effect/Fuel
accounting. A separate reader and [bounded output](operations-host-protocol.md#delivering-frames-under-pressure)
handle delivery. A writable local Unix stream can avoid the writer thread.
This stdio reference supplies no scheduler, restart recovery or persisted authority.

## Cancellation And Failure

An opted-in worker may report `execution_object_unavailable` for a missing
registered control, or `execution_failed` for an application callback failure.
Classification uses the Rust error type, not matching exception text. A handler
throwing the words `unknown registered object` cannot claim the native category.
The session retains the raw failed report and stops with
`application_verification_failed` plus a `verificationFailure` code. Failure
reports still consume one-use completion evidence and cannot supply a value to
later workflow bindings. They never imply rollback or authorize a retry.

Admission failures, malformed or closed pipes, deadlines and process errors
remain carrier exceptions without fabricated reports. Even in v3, a failure
report is accepted only after clean process closure, with no pending request or
trailing output. An incomplete delivery cannot become a valid failed report.

When using the transport directly, send each host response with `reply`.
If `onRequest` throws or rejects while its request is still waiting, the
transport ends that worker and rejects the execution. Once `reply` hands
the response to the pipe, the worker can proceed even if the callback
subsequently throws or rejects. A pipe write failure still ends the run.

A correlated carrier reply whose inner application result or snapshot is invalid
can instead produce a generic `execution_failed` report: the carrier is still
live, while the registered gateway refuses that result. This is execution failure
evidence, not successful acceptance of the invalid application data.

Cancel through `AgentSession.cancel()` or `AgentWorkflowSession.cancel()` so the
public host closes the Bridge mutation gate immediately. The transport then
terminates only the matching worker and waits for actual child closure before
settling the execution. Adapters must reenter `context.commit` after awaits.
Late completion cannot mutate through that retired Bridge, and old replies or
cancel requests cannot terminate a later execution's worker.

When the Node carrier detects a worker failure, it immediately notifies the
registered host through the run's optional `onInterrupted` callback. The host
closes the Bridge before the carrier finishes draining output and reaping the
worker. This also applies to an unexpected exit or output EOF with an Effect
pending. An adapter resuming after that notification finds its commit gate
closed. If the adapter had already committed, its mutation remains visible
to a fresh read-only session. On failure the carrier closes its remaining
output pipes after the 100 ms termination grace period, even if another
process inherited the write ends.

`--fault-after-commit` demonstrates the complementary case: the application
mutation has already happened before the handler throws. Its state survives the
failed execution, and a later separately requested read can inspect it. The
offline CLI explicitly enables v3 and prints each retained raw report and its
verification diagnostic. The composition helper defaults to the legacy behavior
unless given `executionReports: "v1"`. Neither
carrier nor workflow silently retries publication.

## Sources And Verification

| Source | Responsibility |
| --- | --- |
| [`agent.mjs`](../consumer/javascript/agent.mjs) | Explicit offline four-step CLI demo |
| [`assistant.mjs`](../consumer/javascript/agent/assistant.mjs) | Public SDK and application composition |
| [`application.mjs`](../consumer/javascript/agent/application.mjs) | Parent-owned model, registrations and independent observations |
| [`catalog.mjs`](../consumer/javascript/agent/catalog.mjs) | Application-authored task semantics |
| [`node/index.ts`](../packages/javascript/src/node/index.ts) | Public optional Node entry and configuration types |
| [`node/transport.ts`](../packages/javascript/src/node/transport.ts) | Node child lifecycle and bounded stdio delivery |
| [`worker.rs`](../hosts/registered/src/worker.rs) | One admitted Rust task with fixed registered report identity |
| [`task.rs`](../hosts/registered/src/task.rs) | Shared typed task admission and VM execution |
| [`agent_worker.rs`](../hosts/tauri/examples/agent_worker.rs) | Retained compatibility executable delegating to the standalone implementation |

The `node-consumer` group includes real VM integration and an external Consumer
that installs the packed SDK into a fresh directory before executing success,
post-commit failure and cancellation through the real worker. The `javascript`
group exercises separate malformed-worker fixtures, declaration consumers and
browser import isolation. The original [`node_host`](../hosts/tauri/examples/node_host.rs)
still starts the older independent JavaScript adapter and retains its existing
Boolean publication contract. These two directions coexist; no existing
Consumer is replaced. SDK tests and the Tauri applications continue to exercise
the same public registered host independently. Dated results belong in the
[Node-owned agent acceptance record](acceptance/agents.md#node-owned-agent-with-real-vm-workers)
and [installed public Node Consumer record](acceptance/agents.md#public-node-transport-and-installed-consumer),
followed by the [standalone installed worker record](acceptance/agents.md#standalone-registered-host-and-installed-worker),
separately from these setup and contract instructions.
