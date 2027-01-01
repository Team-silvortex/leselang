# Architecture

## Host Direction

LeseLang is an agent control language whose first host target is GUI control;
CLI adapters share the same observation, action and verification contracts.
The language foundation owns typed execution and generic local protocol
primitives. A host owns the objects, live permissions, event processing and the
meaning of submission or completion. See the
[local host protocol draft](host-protocol.md) for the current contract and its
acceptance gates.

The user can set or revise the goal. An agent decides which offered action
to request within its mandate and when to stop. Lese exposes capabilities,
delivers verified observations, checks the
agent's selection and drives the selected program. The host authorizes each
Effect and supplies the evidence used to verify the outcome. Two agents may
choose different actions from the same observation. Application-specific
selection rules live in the agent provider. [Workflow decision interface](agent-workflows.md#let-the-agent-choose-the-final-step)

Nuis is LeseLang's only planned native host. Rust supplies today's reference
compiler and VM. Rust embedding, JS/TS, C#, Python, C and C++ bindings let
independent applications implement and test Lese's contracts. Acceptance of
the future Nuis integration requires a Nuis application to own the handlers,
exercise the shared cases and read back its own state.

A native Nuis adapter would declare operations and result types, check live
grants at dispatch and return observations through the same public contracts
as other hosts. Nuis types, scheduling and storage belong in that adapter.
An integration that needs a new language primitive should specify its behavior
using Lese values and exercise it with an independent host.

When an adapter exposes a gap in shared behavior, describe what an agent or
host can observe in the Lese contract and capture it in a language-independent
fixture. Put checks that depend only on Lese state in the shared compiler or
evaluator. The adapter supplies facts that only the application can establish,
such as its current grant or the value read back from a control.
For example, a write can commit before its reply is lost. The session
must stop and preserve the earlier write. An independent application can
check this by reading its state and counting handler calls. Its exception
type, event loop and choice of process transport belong to the binding.
[Scalar host contract](operations-host-protocol.md) · [Lost-reply fixture](../fixtures/application-operations/lost-reply.json)

## Programs written by agents

A person may ask for an outcome without ever reading a program. The
agent needs exact names, typed arguments, effect declarations and
diagnostics it can act on. The person needs to know which object changed,
what remains uncertain and where they can take over. An application can
expose the underlying program and evidence on demand.

Three assumptions deserve particular scrutiny.

| Assumption | Consequence for Lese |
| --- | --- |
| The author knows the whole API before writing. | Discover the current host's declarations. Check a bounded proposal before the first Effect. A valid program still needs live authority. |
| A program owns the work until it returns. | The user or another application may intervene. Invalidate dependent observations, preserve committed work and let the agent propose just the remainder under a fresh grant. |
| The return value settles the question. | Keep the status of this attempt separate from the current application state. A matching draft can justify stopping while a lost receipt leaves the original attempt unresolved. |

The [draft editor](host-directory.md#hand-back-only-the-remaining-work)
uses existing tasks and permissions to exercise these choices. A local
edit can end a remote job without making the user perform every remaining
step. The host decides when a saved copy suffices. An operation requiring
[proof of a particular request](recovery-proof.md) needs stronger evidence.
Keep the language precise enough to inspect and small enough for another
host to implement. A chat interface, a particular model and automatic
replay are all independent of the language contract.

## Dependency Direction

Arrows mean consumer to dependency:

```text
leselang-vm -> leselang-hir -> leselang-hir-core
                                     |-> leselang-syntax
                                     |-> leselang-runtime-core
```

The facades also re-export shared syntax and runtime-core types. They do not
implement alternative evaluators or serialize values merely to cross crate
boundaries. The consumer workspace sits outside the package workspace and tests
the same public types with distinct host representations.

Applications depend on a public language binding. The Rust embedding API
calls the evaluator in process. Worker bindings exchange protocol frames
with a host-selected executable. Both paths use the same Lese program and
conformance fixtures. Cargo checks the resolved core dependency graph and
the source location of each language crate's declared targets. This keeps
SDK and application code outside the core build.
[Host SDKs](../packages/README.md) · [Dependency checks](../consumer/tests/repository_boundary.rs)

## Repository Organization

The [repository map](../README.md#repository-map) and
[documentation index](README.md) provide the entry points. Source ownership
follows the dependency boundaries:

| Location | Boundary |
| --- | --- |
| `crates/` | Language libraries and their Rust CLI; no GUI framework or product dependency |
| `packages/javascript/` | Reusable bridge, task session and semantic planning; no Tauri dependency |
| `packages/dotnet/` | C# operation registry, cooperative commit authority and worker transport |
| `packages/python/` | Python scalar conversion, dispatch and worker session |
| `packages/native/` | Bounded worker metadata and decimal integer codec shared by C11 and C++17 |
| `hosts/` | Independent reference adapters, application contracts and native transports |
| [`consumer/`](../consumer/README.md) | Independent applications and public API acceptance suites. Node applications and tests live in `javascript/agent/` and `javascript/tests/` respectively. |
| `fixtures/host-semantics/` | Shared, versioned catalog bytes and generated source; test data rather than runtime dependencies |
| [`fixtures/rust/`](../fixtures/rust/README.md) | Common public API tests and example host support compiled separately in each Rust workspace |
| [`examples/`](../examples/README.md) | CLI inputs, expected output and routes to application examples. Both Rust workspaces build the [VM examples](../crates/leselang-vm/examples/) from the same sources. |
| `scripts/` | Shared local and CI check groups; no dependency installation or GUI launch |
| `docs/acceptance/` | Dated verification evidence, separate from current guides |
| `target/` and package-local `dist/` | Ignored build outputs; never source ownership boundaries |

`hosts/shared/semantics.rs` holds source-only reference application declarations.
Each host includes it privately; it is not an additional language crate or a
shared runtime service. The cross-language golden fixtures live outside any
one Consumer or host so their shared compatibility role is explicit.

The JavaScript package's `src/index.ts` is the portable public export boundary.
Optional entries expose Node transport, DOM bindings and a framework-independent
operation registry through `/node`, `/dom` and `/operations` respectively.
Its private implementation is grouped by responsibility:

| SDK path under `packages/javascript/src/` | Responsibility |
| --- | --- |
| `bridge.ts` | Registered-object protocol and mutation gates |
| `dom/controls.ts` | Shared manual/agent text and button handlers, event completion and DOM binding lifetime |
| `node/transport.ts` | Node child lifecycle and bounded delivery to the standalone worker |
| `node/worker-protocol.ts` | Bounded UTF-8 and JSON decoding and field checks shared by the Node GUI and scalar worker paths |
| `operations/index.ts`, `node/operation-host.ts` | Application-declared scalar operations, live capability checks and verified execution through worker v4 |
| `agent/registered-application.ts` | Static declarations or dynamic fixed logical slots, structural identity and connection lifetime |
| `agent/session.ts`, `agent/data.ts` | Single-task lifetime and bounded owned plan/report data |
| `agent/registered-host.ts`, `agent/registered-evidence.ts` | Reusable registered-application host, transport lifecycle and independent observation evidence |
| `agent/workflow.ts`, `agent/workflow-bindings.ts` | Plan admission, catalog pinning, verified-result inputs, requirements and explicit provider selections |
| `providers/semantic.ts`, `providers/model.ts` | Offline commands and application-owned model transport |
| `semantics/index.ts`, `semantics/{json,catalog,source,report}.ts` | Semantic API assembly, lossless JSON, declarations, canonical source and report verification |
| `semantics/{declarations,authoring}.ts` | Public readonly host declarations and validated exact JSON composition |

Consumers import the package entry, not internal module paths. The compiled
module tree ships together because private relative imports are part of the
package artifact. Fixed-path clean scripts remove each package's own generated
`dist/` before builds; source moves must not leave obsolete distributable files.

Within Tauri, `src/desktop/` contains the optional framework-specific shell:
`agent.rs` handles conversation IPC, `model.rs` owns native model transport,
`form.rs` handles the original one-shot page, and `wire.rs` shares delivery and
correlation. The executable reaches them through one conditional `desktop`
module. The library re-exports its portable gateway, host and prepared-task types
from the independent `hosts/registered` workspace. That workspace owns the single
catalog metadata builder, compiler adapter and explicit VM driver. Tauri keeps
its application catalogs and maps shared execution evidence to its fixed report
profile and field names.

The registered host's optional detailed Rust entry retains `ExecutionFailure`
before errors become legacy strings. Both entries share the same driver; native
Tauri lifecycle flags add cancellation, deadline and closed-scope categories.
The JavaScript `executionReports: "v1"` opt-in is host configuration rather than
catalog metadata or model output. It recognizes bounded terminal failure reports
before success evidence, including workflow sources used by later steps. Default
generic report behavior and legacy Node worker error frames remain unchanged.
The optional Node transport independently selects worker v3 with that option,
retaining explicit single/named input modes. Only admitted execution failures on
a live connection become worker-authored reports; admission, broken delivery and
process failures remain exceptions. Report delivery still requires clean child
closure, then the host's one-use correlation and verification checks.
Native startup's `AgentApplication` pins the form, task board or article page, described
catalog and report profile; page requests cannot switch that choice. The legacy
form runner remains exclusive to the form application. All three identities use the
same prepared-task compiler and explicit VM driver.
In `frontend/src/`, `form/{model,view}.ts`, `board/{model,view}.ts` and
`article/{model,view}.ts` hold the applications' state and rendering. Their views
share public DOM helpers while retaining independent model/DOM readers.
`agent/chat.ts` owns their common conversation
flow; `agent/host.ts` only maps the public SDK's registered host to Tauri channels
and commands. `agent/` also holds provider adapters and result/workflow displays.
The `app.ts`, `agent-app.ts`, `agent-board-app.ts` and `agent-article-app.ts` entry points compose those
modules. Static pages and tests
remain under `frontend/public/` and `frontend/tests/`; `frontend/dist/` is generated.

Dynamic application slots reuse Bridge registration and generations. The
Bridge captures their structural revision at write admission. The registered
host also pins the application's optional `bindingRevision` across the run.
Both checks apply before handler invocation and at each commit. A same-value
remount also invalidates verification of an old report. The Article preview
removes and recreates its editor controls through this path without changing
its catalog. [Dynamic control lifecycle](dynamic-controls.md)

The runtime's public `discovery::semantics` module retains its v1 DTOs and API.
Private `semantics/validation.rs` shares borrowed validation helpers;
`semantics/encode.rs` bounds JSON output. `semantics/v2.rs` holds the additive v2
declarations, serde and conversion API; `semantics/v3.rs` adds named string inputs.
Fixed v1/v2 catalog bytes remain unchanged.

The independent Rust catalog agent keeps orchestration in
`consumer/examples/catalog_agent.rs`. Its private `plan.rs` exposes the internal
plan facade, with `plan/{json,catalog,legacy,tests}.rs` separating decoding,
metadata admission, legacy strategies and tests. `semantic/{mod,source,report}.rs`
separates semantic admission, source generation and report verification; its
`tests.rs` and `v2_tests.rs` retain versioned coverage. These file boundaries do
not add public APIs or change CLI behavior.

## Language Integration

The `leselang` executable lives in `leselang-vm` and consumes its public
`embedding` API as a reference host. It supplies `std.print`, file/stdin ingress,
CLI permissions and diagnostics. `std.print` is a host registration, not a new
language primitive; the library remains usable without this executable.

`leselang-runtime-core::discovery` contains owned catalog-description DTOs and
a bounded schema-version 1 JSON encoder. The scalar embedding adapter projects
its immutable registrations; the CLI's `describe`, `check` and `run` share the
same host registration function. Native GUI profiles project shared operation
and field/type declarations offline, without constructing backends or sessions.
This presentation layer is separate from the original `OperationCatalog` and
local object/request/receipt types, which keep their existing ownership and
serialization boundaries. Description schema, operation catalog and local
protocol versions are distinct. The [discovery contract](host-discovery.md)
does not introduce transport, authentication or live resource availability.

The scalar embedding layer forwards an explicit entry name through
`Host::compile_entry` to the existing catalog program compiler; `compile`
continues to select `main`. The complete declaration forest is checked for
either path. The resulting `Program` retains its selected name and the scalar
result type already inferred by compilation. These read-only facts neither
grant authority nor create an additional evaluator or entry wrapper. CLI
`check/run --entry NAME` uses this same API; session startup and Effect driving
stay unchanged.

The separate `Host::compile_task` path admits required scalar entry inputs and
retains their owned declaration-ordered signature. `start_with_arguments` uses
the shared `bind_entry_arguments` ingress gate to validate the complete names,
types, scalar bounds and execution binding capacity before creating a scope.
Values move into initial VM locals; the session borrows their names from its
immutable `Program`. Startup adds no Fuel charge or wrapper computation, and
later reads use the original evaluator's accounting. CLI `--text NAME VALUE`
supplies bounded string data through this path; `check` performs the same input
binding without starting a session. Legacy compilation and startup APIs retain
their parameterless contract.

`embedding::diagnostics` extracts host-neutral categories, bounded messages
and available source spans from the original typed errors. It leaves source
storage, rendering and serialization with the caller and never drives a
session. The CLI consumes this shared view for its default text output and
optional version 1 JSON Lines diagnostic records, adding only its own path,
phase, help and known remaining Fuel. The scalar compiler attaches the syntax
span to each lowered host call. A polled request exposes that span, and the CLI
resolves it against the original input for Effect trace records. The generic
runtime error view carries no call site. The JSON schema is a diagnostic
presentation contract, separate from an Effect or checkpoint wire format.

The syntax crate's `format_source` operates on parsed original tokens, retaining
comments and non-whitespace token spelling and order. It is separate from the
legacy AST formatter, whose comment-erasing behavior remains compatible. The
CLI's `fmt` path uses this source formatter before host registration or semantic
compilation, applies its own smaller input/output budget, and either writes
source to stdout or checks exact formatting with `--check`. Neither mode writes
the input file or invokes an Effect. Syntax validity, formatting conformance and
host-specific semantic admission remain separate checks.

`serde` is the only registry dependency of the core language libraries.
`serde_json` supports tests, executable host reports and host-owned checkpoint fixtures. Neither implies
a built-in journal, authentic storage or replay protection.

## Execution

1. Parse source with bounded source input and diagnostics.
2. Resolve the host catalog and compile typed, bounded HIR.
3. Enter a native session with explicit limits and original fuel.
4. Yield a typed effect request; the host checks current authority and dispatches.
5. Accept a corresponding reply, then explicitly poll to resume the session.

The language does not install a global scheduler, timer, worker or global VM lock.
`Vm` is the shared stacked session; `LocalVm` adds local scope ownership around
that same implementation. GUI-local handles remain on their owning thread.
Sharing immutable IR does not authorize concurrent mutation of one session.

Native hosts can opt into typed native operands through
`CallFlowEnvironment::call_native_argument_type`. The default refuses them.
The compiler keeps these operands in ordinary `Call` argument trees and retains
their `PureType::Result` metadata, so the existing structural checks, lexical
scope and helper hygiene remain in force. Runtime `PreparedValueCall` preparation
reuses the pure evaluator and original Fuel while requiring native adapter
validation. Scalar `PreparedCall` and the high-level scalar embedding API remain
available with their existing contracts.

`compile_catalog_typed_program` also permits helper parameter annotations
resolved by `CatalogSourceEnvironment::source_type_name`. The default is refusal;
the six scalar names retain their fixed meanings. Host-declared native metadata
is resolved after physical/header admission and retained as exact
`PureType::Result` parameter types. Helper operands still pass pure-IR checks,
named binding, hygiene and existing compilation budgets. The AppKit and AX
controls adapters explicitly map `object` and `snapshot`; scalar task entry
inputs remain separate from those execution-local values. Neither this type
mapping nor helper passing authorizes native work or serializes an object.

### Recovering prepared groups

For a native `Seq`, save the accepted prefix, the one outstanding member
if present, and the remaining prepared requests. Restore the whole group
under current host policy. Only the next unpublished request may pass
fresh admission. An idle poll skips admission but drops the unused Rust
closure. In 0.3.7, if that cleanup closes the
supplied scope the collector returns `Cancelled`. If it unwinds, the
collector stays `HostUncertain` and rejects the outstanding receipt.

An `All` checkpoint records which of the already published requests have
accepted replies. A restored collector waits for the others. It releases
one complete result in declaration order on an explicit poll. Closing the
scope before that poll also suppresses a fully collected result.

The host must authenticate the saved data and preserve the original Fuel.
Use the same owner for scoped calls, check its lease before each external
write and reconcile committed work before deciding how to proceed.
Cancellation cannot undo a write or stop an external queue on its own.
[Recovery and interruption checks](acceptance/README.md#2026-12-12--restored-seq-and-all-interruptions)

### Delivering a completed child group

The flat collectors require atomic members. If a host operation runs its
own `Seq` or `All`, keep the parent waiting on that operation while the
host drives the child. Carry the original Fuel through both groups.
Record whether the child result was already assembled. Use
`assemble_group_reply` for completed rows and `restore_group_reply` only
for a previously assembled result whose provenance and charge the host
has verified. Neither operation delivers the result to the parent.

Check the original execution's cancellation record when admitting a saved
parent, even if the caller supplies a new scope. On delivery, check both
the pending identity and the child identities inside the result. Matching
the outer key alone cannot establish which execution produced the data.
The [independent Consumer checks](acceptance/README.md#2026-12-12--child-results-waiting-for-parent-delivery)
exercise both directions of host composition.

### Restarting after a child write

A saved parent describes what the VM was waiting for. The application
may already have committed more work. Before resuming, obtain fresh
authority and reconcile the original execution and pending member with
the application's current records. Keep the execution identity distinct
from the member number. Two runs of the same program can have identical
numbers, arguments and results.

| Host observation | Recovery action |
| --- | --- |
| Matching committed receipt | Revalidate the input, result and application state. Feed the original result to the waiting collector without repeating the write. |
| Dispatch may have started, settlement unknown | Stop and let the application reconcile. Missing acknowledgement alone cannot justify another write. |
| Wrong execution, inconsistent history, unreadable record or denied authority | Refuse restoration before invoking any successor. |
| Valid terminal record | Recheck authority and the supporting commits before returning the saved outcome. |

Two processes can read the same checkpoint and both pass a ledger check
before either writes. The host must serialize recovery for that execution
from the first check of current records through dispatch and publication
of the outcome, including cancellation. A caller that cannot acquire
ownership has no confirmation that a cancellation or a write succeeded.

The [independent Consumer](acceptance/README.md#2026-12-12--concurrent-checkpoint-recovery)
uses a nonblocking OS file lock on `recovery.lock` in each execution
directory. The lock file stays in place while the ledger is replaced.
Both the two-Effect and group adapters refuse a competing recovery.
The host can explicitly reopen later and recheck authority and receipts.
Other executions can proceed independently.

Process exit releases the lock. It says nothing about a write already
in flight. The [group adapter](acceptance/README.md#2026-12-12--process-exit-between-a-child-write-and-parent-delivery)
reserves a pending file before calling the application and replaces the
ledger after syncing the new state and receipt. An unresolved reservation
still blocks recovery. Real hosts supply their own coordination, committed
evidence and settlement rules. Lese provides no automatic retry or
cross-store transaction.

### Reconciling an independently committed operation

A caller and an application can stop on either side of the application's
commit. A dispatch trace says the request left the caller. Only the
application can say which change and receipt it committed together.

The [Rust Consumer](../consumer/tests/support/native_external.rs) separates
three decisions in its local process test.

1. **Inspect.** With fresh authority, read the application record and compare
   its execution, revision, member, operation and arguments against the
   outstanding call. Check the previous state, returned value and current
   state together. A snapshot showing zero writes leaves the operation
   pending. A missing or unreadable record gives no answer.
2. **Record the selected receipt.** Under recovery ownership, recheck the
   live grant, committed prefix and application record. Only an exact match
   with the selected receipt permits publishing the missing local row.
   The original checkpoint stays unchanged. This step executes no successor.
3. **Continue or cancel.** The host explicitly reopens the execution.
   Continuing consumes the recorded reply once. Cancelling retains the
   application change and suppresses the remaining calls.

The [first trial](acceptance/README.md#2026-12-12--external-receipts-after-both-processes-exit)
started with an empty local reservation. The VM has no background retry loop.

### Interruption while recording a receipt

An application write can be committed while its local receipt is still
unpublished. The [Consumer](../consumer/tests/support/native_external_publication.rs)
reports the application's write count separately from local publication.
The host obtains recovery ownership and fresh authority for each inspection.

| Local observation | What the host may do |
| --- | --- |
| `reserved` — empty reservation and matching previous ledger | Inspect the application. Explicitly record a selected, confirmed receipt. |
| `interrupted` — nonempty reservation and matching previous ledger | Inspect without changing either file. Explicitly rebuild from the published prefix and the freshly verified application receipt. |
| `recorded` — published row matching the request and application-issued receipt ID | Confirm the row by reading it. A second record or rebuild is refused. Explicitly continue or cancel. |

A synced temporary file can contain complete JSON. The host ignores its
contents and keeps the reservation in place until the replacement is
published. A missing reservation alone establishes nothing. If the outbound
request remains but its published row is missing, the host stops.

The receipt ID is published together with the member's input and reply.
On ordinary resume, cancellation and terminal readback, the Consumer checks
the application's record against that row and the state immediately before
that member. Later members may already have changed the final state. The
[interruption checks](acceptance/README.md#2026-12-12--interrupted-local-receipt-publication)
exercise one delegated member on trusted local storage.
The application owns replication, power-loss durability and settlement policy.

### Two application receipts in one group

The [independent Consumer](../consumer/tests/support/native_external_pair.rs)
keeps a separate request and application record for each delegated member
within one execution. In this fixture the host dispatches in member order,
with at most one outstanding external write. This applies to both `Seq` and
`All` in the trial. Other hosts can choose their own `All` dispatch order.

Under one fresh grant, the host checks every delegated member in the
bounded group against its original request, receipt ID, reply and state
transition. The checkpoint member order, indices, serials and names must
match the saved group declaration, including on terminal replay.
Only the next unrecorded member can use an open reservation.
If that member has zero writes, inspection reports the earlier commit and
the zero-write snapshot together. The earlier receipt cannot settle the
outstanding request. The application in this trial issues a distinct ID
for each commit.

Recording or rebuilding the second row rechecks the first. If either
record is unavailable or the receipts have been exchanged, the host
withholds the entire readback and refuses continuation, cancellation and
terminal replay. After a [lost second confirmation](acceptance/README.md#2026-12-12--two-application-receipts-in-one-group),
the host can inspect both published rows without the transient selection.
Continuing runs only the successor. Cancelling retains both writes.
The host relies on trusted local storage retaining evidence of dispatch.
If an unrecorded request and its reservation are both lost, this trial
cannot establish whether the application ran it.

### Overlapping independent All requests

In the [parallel trial](../consumer/tests/support/native_external_overlap.rs)
the host assigns two `All` members to separate panel instances. Both start
at the same saved state. The host reserves one local ledger replacement
and sends both typed requests before either writer runs. Each request
identifies the common prefix and the grant generation at dispatch.
The writer checks that generation on delivery and again at commit.
New authority can inspect a past write but cannot start an old request.
The `Seq` control and the dependent counter updates stay ordered.

When member 12 finishes first, an authorized inspection reports zero
writes for 11 and one for 12. The first writer can still finish. The
host keeps the parent pending and refuses to confirm cancellation,
record a partial choice or dispatch a successor. A missing member
record also blocks recovery. This fixture has no automatic retries.

Once both writers finish, the host may select their receipts in either
order. It verifies both against their original requests and common
starting state, then publishes both rows in declaration order. The
ledger's text follows that order. Each application's own record remains
the evidence of its actual write. After a [recording interruption](acceptance/README.md#2026-12-12--overlapping-all-requests)
the same selection and publication checks apply. Explicit continuation
consumes the recorded replies and runs the successor. Cancellation
leaves both panel changes in place.

### Interrupted success receipt

In the [overlapping panel fixture](../consumer/tests/support/native_external_panel.rs),
each application persists the panel text and write count before publishing
its reply. The panel record is bound to the writer, original request and
starting state. Fresh inspection compares it with the operation record
under the commit guard. The dispatch trace alone cannot count panel changes.

| Panel | Published operation | What the host can do |
| --- | --- | --- |
| Original text, zero writes | Waiting | Inspect. The application can still commit or confirm cancellation. |
| Requested text, one write | Still waiting | Inspect both members as `write_interrupted`. Keep the parent pending. |
| Requested text, one write | Matching success receipt | Select the published receipt. Recording the pair requires both outcomes. |

The [interruption checks](acceptance/README.md#2026-12-12--interrupted-success-receipt)
leave the other panel's receipt intact. While the reply is missing, the
host cannot record success, confirm cancellation or repeat the request.
Even a fully synced temporary file supplies no reply. Removing it cannot
erase a panel change. A missing panel record or conflicting evidence
blocks recovery, including terminal replay. These states belong to the
independent Rust Consumer. The VM has no new scheduling or storage API.

### Reconciling a missing panel receipt

The [reference application](../consumer/tests/support/native_external_panel.rs)
can explicitly confirm one interrupted write when the other member has a
published success receipt. Seeing the requested text on a panel does not
establish what the application would have returned.

1. Under current authority, the application confirms the exact panel
   record, the sibling's full receipt and the reply it can attest to. The
   panel record identifies the original writer and request, including the
   dispatch generation, previous text, current text and write count.
2. The recovery owner rechecks its grant under the commit guard. It
   compares both published observations with the confirmation and verifies
   that the supplied reply acknowledges the visible text. The confirmation
   generation must match the current grant. Regranting cannot revive a
   paused owner or an old confirmation.
3. The application publishes a fresh receipt for the original request.
   It leaves the panels, sibling receipt, parent ledger and checkpoint
   untouched. The host must still select both receipts and separately
   choose whether to continue or cancel.

If [reconciliation is interrupted](acceptance/README.md#2026-12-12--panel-receipt-reconciliation)
before replacement, the observation remains `write_interrupted`. Another
explicit attempt revalidates the evidence before overwriting temporary
bytes. After replacement, inspection returns the published ID even if the
acknowledgement was lost. A second publication is refused. If both receipts
are missing or the other member is still waiting, this single-member
operation cannot proceed.

### Reconciling two missing panel receipts

The [two-panel trial](../consumer/tests/support/native_external_write_pair.rs)
starts with two independent writes and no published reply. The application
chooses which member to reconcile first. Each request to reconcile can
publish at most one receipt.

| Published receipts | Evidence required for the next step | Parent state after that step |
| --- | --- | --- |
| None | Under the current grant, the application supplies both panel records and both visible replies in declaration order, plus the serial to publish. | `write_interrupted`. Only the selected member has a receipt. |
| One | A new single-member confirmation must include the complete published receipt, including its ID, and confirm the remaining panel and reply. | `reserved`. Both receipts are available for selection. |
| Both | The host explicitly selects the two published receipts. The parent records them together in declaration order. | `recorded`. Continuing or cancelling still needs a separate decision. |

Before the first publication the recovery owner checks both members against
the original requests and the independently stored panels under the commit
guard. Each panel must show exactly one write. A waiting sibling, a panel
from another execution or a mismatch in either observation blocks the
entire step. After publication the two-missing confirmation no longer
applies, even if the process exited before acknowledging the change.
Inspection recovers the published ID. Neither step calls the panel again.

### Continuing or cancelling after parent recording

In the [independent Consumer](../consumer/tests/support/native_external_parent_decision.rs),
an interrupted parent ledger replacement blocks both decisions. Before
replacement, the host must explicitly rebuild the pair from verified
application receipts. After replacement it can inspect the recorded rows
even if the acknowledgement was lost.

Recovery ownership serializes the two requests. A busy owner means the
contender has no decision to report. After publication, either request
can read the same terminal outcome under current authority.

The [group adapter](../consumer/tests/support/native_group_checkpoint.rs)
checks whether the committed history extends beyond the last serial in
the saved group. This matters when a process exits before publishing
the terminal outcome.

| Last verified commit | What the saved checkpoint permits |
| --- | --- |
| Final group member, no successor | Cancellation preserves the checkpoint Fuel and both panel changes. Continuation may dispatch the successor once. |
| Successor, no terminal record | Refuse cancellation from the older group checkpoint. Explicit resumption consumes the saved reply and accounts for the remaining computation without dispatching again. |
| Successor together with an old group cancellation intent or terminal | Refuse both requests. Leave the inconsistent history for application reconciliation. |

These [interruption and competition tests](acceptance/README.md#2026-12-12--parent-decision-after-receipt-recovery)
exercise a local host policy. A committed successor alone cannot establish
the final value or remaining Fuel.

### Verifying terminal Fuel against receipts

Two runs can commit exactly the same effects and still finish differently.
In the [panel trial](acceptance/README.md#2026-12-12--terminal-fuel-after-the-last-write),
the final expression can run out of Fuel after the last write. Checking
that the reported balance fits within the checkpoint would accept the
successful result from a run with one more unit.

The [independent group adapter](../consumer/tests/support/native_group_checkpoint.rs)
uses the original trusted checkpoint and current authority. After checking
the execution, ordered history and application records, it verifies a
saved success or failure by compiling the program and restoring the VM
with the checkpoint Fuel. Each request must match a recorded input and
reply. Missing evidence stops verification before dispatch. The reader
rechecks the grant and compares the outcome, value and exact remaining
Fuel before replying. It leaves the ledger untouched. A late request to
cancel a finished run goes through the same checks.

This adds computation on terminal reads. The two reference programs reach
their tested Fuel limit after the successor, so they require every row.
Other programs can fail earlier. A confirmed cancellation keeps its own
path, with the original checkpoint balance and no successor.

### Delivering a verified result under the original grant

Recovery can finish before the caller sees a result. Keep the grant
generation that authorized the read until the host publishes the reply.
Taking a fresh grant at that point would let an earlier reader borrow
permission after a revocation and regrant.

In the [local Consumer trial](acceptance/README.md#2026-12-12--revocation-before-report-delivery),
the worker releases recovery ownership before handing off a terminal or
application readback. It then acquires the grant lock and checks the
execution, active grant and original generation. Only delivery can wait
for a competing grant check. Recovery admission and grant updates remain
nonblocking. A failed check returns a refusal without the result, Fuel,
panel observations or recording status. Any committed write or receipt
stays in place.

The [worker](../consumer/tests/support/native_group_checkpoint.rs)
holds the lock while writing and renaming the report. The rename makes
the result available to the caller. While publication holds the lock,
the controller cannot confirm revocation. A later successful revocation
applies to future reads. A worker that exits before rename can leave a
complete staging file. The caller ignores it and a fresh reader verifies
the original records under its own grant. This assumes a host-private
directory and cooperating processes.

### Matching a published report to its request

The [independent Consumer](../consumer/tests/support/native_group_checkpoint.rs)
can lose a reader after its report becomes visible but before the caller
collects it. The application receipts still describe the writes. A new
request to inspect those writes needs its own report, even when the OS
assigns the same PID and the application expects the same answer.

The caller records the execution, request number and phase before
launch. The [local store](../consumer/tests/support/native_request_storage.rs)
reserves a directory for that request with exclusive creation. Each
request has its own report, staging file and output log. A reopened
store consults the highest retired request number and skips directories
that still exist.

The caller waits for the child it launched to exit successfully. It
checks the selected execution and phase against the original request
before reading, then matches the report's execution, request number,
phase and both PIDs. A mismatched report cannot settle the request.
To inspect the same terminal again, the host explicitly opens a fresh
reader under the current grant. The [lost acknowledgement trial](acceptance/README.md#2026-12-12--lost-acknowledgement-after-report-publication)
used process exit and collection as its observation boundary. The host
can now separately acknowledge receipt for storage cleanup.

### Reclaiming acknowledged reports

The host decides when to release a report. Collection alone leaves
the files intact. After a successful child exit and an identity match,
the [caller](../consumer/tests/support/native_group_checkpoint.rs) can
explicitly acknowledge the collected bytes. The host rechecks the
execution and compares those bytes to the published file. A changed
report, a staged replacement or a missing file stops acknowledgement.

The [request store](../consumer/tests/support/native_request_storage.rs)
serializes allocation and cleanup under a separate file lock. It
publishes two facts together in `requests.json` before deleting anything
for the new request.

- The highest retired number sets a lower bound on future allocations.
  Acknowledging request 4 after request 5 cannot make 5 available again.
- Only the named request may lose its report, log and empty directory.
  Other readers keep their files even if their numbers are lower.

An explicit `resume_retirement` or the next acknowledgement can finish
the last committed cleanup after interruption. Missing files from that
cleanup are harmless. A staged index supplies no authority to delete
files. Finishing cleanup does not read a new application result, restore
a grant or dispatch an Effect.

The [local trial](acceptance/README.md#2026-12-12--reclaiming-acknowledged-reports)
keeps one index per execution and no individual records for older
retirements. Unacknowledged requests still consume storage. This assumes
cooperating processes and a trusted local directory. The crash tests
cover process exit, with no guarantee for power loss or storage rollback.

### Cancelling one outstanding All member

The [Rust Consumer](../consumer/tests/support/native_external_cancellation.rs)
tests a second choice when one write has committed and its sibling still
has zero writes. A zero count describes the observation time. The waiting
writer can still commit, so the host needs a final decision from the
application before it can confirm cancellation.

1. The host selects the exact outstanding request. Under the same lock
   used for commit, the application checks the live grant, blocks the
   selected writer, records its intent to cancel and replaces the waiting
   record with a cancellation ID bound to that request. Immediately
   before writing, the writer checks its hold marker, the parent ledger,
   the cancellation intent and its original record under that lock.
   If the write wins, its success receipt stands and cancellation fails.
2. The host explicitly selects the cancellation and the other member's
   success receipt. It publishes them together with cancellation intent
   in one ledger replacement. The consecutive successful replies still end
   at member 10. The separate evidence accounts for the surviving write
   without adding a reply for the cancelled member.
3. Ordinary continuation stops at the intent. An explicit cancellation
   retry can finish the parent with its checkpoint Fuel. Fresh inspection
   and terminal replay verify both original application records each time.
   Missing or changed evidence blocks the readback.

The [interruption and race tests](acceptance/README.md#2026-12-12--cancelling-one-outstanding-all-member)
use cooperating local processes. Delivery leaves a marker beside the
outbound request, so a temporarily unavailable application directory
cannot trigger a second delivery. The marker alone establishes no
application outcome. These checks assume trusted storage retains the
request and the independent records.

### Interrupted cancellation intent

The [independent Consumer](../consumer/tests/support/native_external_cancel_intent.rs)
uses a separate empty file beside the selected request to block its
delayed writer. Under the commit lock, the application creates this
file in one step before writing any intent bytes. The file stays in
place for the execution. Its presence alone proves neither that the
application cancelled the request nor that the other write succeeded.

| Published evidence | Inspection | Next explicit action |
| --- | --- | --- |
| Hold, original waiting record and sibling receipt | `intent_interrupted` | Confirm the intent under the current grant |
| Matching intent, still no cancellation ID | `member_interrupted` | Reconcile the outstanding request |
| Cancellation ID and sibling receipt | `reserved` while the parent still has an empty reservation | The host may select both outcomes for parent recording |

During [intent recovery](acceptance/README.md#2026-12-12--interrupted-cancellation-intent),
the application confirms the waiting snapshot and the other member's
receipt together with the current grant generation. The recovery owner
checks its own grant again under the commit lock. It matches the selected
request and both independently published records before rebuilding the
intent. The temporary file may be absent, empty, incomplete or fully
synced. Its contents supply no evidence. Conflicting publications or
an invalid hold stop recovery. Confirming the intent leaves the panels,
the parent ledger and the checkpoint untouched.

### Interrupted application cancellation

The [Consumer application](../consumer/tests/support/native_external_cancel_intent.rs)
keeps one cancellation intent for its overlapping pair. It binds the
waiting writer's original snapshot to the other member's success
receipt. The application publishes this intent before staging the
cancellation. The waiting writer stays blocked even if the temporary
record disappears. A separate path for ordinary writes keeps a write
with an unknown outcome out of cancellation recovery.

If the application exits [after publishing its intent but before replacing the waiting record](acceptance/README.md#2026-12-12--interrupted-application-cancellation),
inspection returns `member_interrupted`, the zero-write observation and
the committed sibling. The temporary file has no authority, even after
sync. An explicit application reconciliation takes recovery ownership,
rechecks the grant generation and compares the selected request and
both published records with the intent. Only then can it issue a fresh
cancellation ID. After replacement, a lost acknowledgement calls for
reading the published ID. The parent still needs its own explicit
selection and cancellation. These steps belong to the fixture host
and add no VM scheduling or persistence policy.

### Revocation during recovery

Recovery ownership answers which process may advance a checkpoint.
The application also has to decide whether that process still has
permission to act. Keep the live grant outside the saved checkpoint.
Order the last permission check and the write together with changes
to that grant, so that a confirmed revocation before the call stops it.

In the [local Consumer](acceptance/README.md#2026-12-12--revocation-during-checkpoint-recovery),
each opener binds the current grant generation for its execution. A
second, short file lock protects grant changes and each check through
the application call. The controller can revoke permission while a
worker owns recovery. If the call already holds the grant lock, the
controller reports a failed update. Only a successful update confirms
revocation. Regranting advances the generation again. The application
must explicitly reopen to use that new authority.

Before dispatch, the owner may discard its own unused reservation when
permission is denied. After dispatch, preserve the receipt even if the
grant changes before publication. The next action, cancellation, result
publication and terminal read each require current authority. A refusal
does not confirm cancellation or undo a write. Hosts with a separate
service must enforce the ordering at the service's write boundary.

## Ownership

| Language foundation | Host or product |
| --- | --- |
| Syntax, typing and bounded computation | Operation names and native implementations |
| Fuel accounting and continuation mechanics | Aggregate ingress, callback work limits and scheduling |
| Reply shape/correlation protocols | Live grants, authentic identity and transport |
| Cooperative local lifetime fencing | Cancellation delivery and effect reconciliation |
| Opaque local references, generations and revision comparison | Native object storage, stable snapshots and recording external state changes |
| Generic checkpoint and dispatch primitives | Persistence format, atomic settlement and crash recovery |

Leserpent remains a reference host, not a runtime dependency. Its product evaluator,
compatibility facades, SQLite recovery, UI, authentication and orchestration remain
in the product repository. Do not import them to make a native acceptance test pass.

### First formal product trial

Kyuubiki Workbench is the first product trial of the Lese protocol.
The dependency runs from the Workbench adapter to a pinned public
Lese release or revision. The language, SDK and independent Consumer tests
build and run from the Lese checkout alone.

The [JS/TS operation registry](application-operations.md) lets an application
declare business operations with bounded arguments, a result and a required
capability. An independent inventory Consumer passes a receipt between Effects
and checks the resulting balance. A translation archive exercises the same
provider with different signatures and verification conditions.
The Workbench adapter belongs in Kyuubiki alongside the command handlers and
state readers it calls. Kyuubiki owns its action catalog, project and model
identities, operator confirmations, audit trail, save receipts and PWDT recipes.

The [project and study trial](acceptance/agents.md#2026-12-12--workbench-project-and-study-readback)
used fixture responses. The [paired truss trial](acceptance/agents.md#2026-12-12--workbench-truss-comparison)
used a temporary JS host, a real Workbench service and the Rust solver.
Both paths preserved the project, version, job and result links. A project
switch stopped the old run after its committed save. A lost reply required
a fresh read-only lookup by request ID. Both paths also reproduced a mismatch
between the example's material label and the numerical solver input.
Product acceptance must check those inputs independently of agreement between
the two automation paths. The production truss binding remains downstream work.

## Host Adapter Boundaries

The language, independent consumer, registered-object core and the AppKit,
macOS Accessibility, Tauri and Wasm adapters have separate Cargo workspaces.
They share the repository build cache while keeping their manifests,
lockfiles and acceptance suites independent. The [contributor guide](../CONTRIBUTING.md#build-output-and-cleanup)
describes the cache layout and cleanup procedure.

The [browser Wasm adapter](../hosts/wasm/src/lib.rs) uses the registered
runtime's v3 admission, compiler, VM, scoped GUI gateway and report encoder.
JavaScript imports supply one bounded request/reply exchange and a run-liveness
check. JSPI suspends the Rust call while the application handles a request.
The next Effect is polled after the current reply returns to the same VM.
The [public Wasm transport](javascript-sdk.md#embed-the-registered-runtime-in-a-web-page)
attaches the application's semantics to the module's base catalog. Each run
names a task in that catalog and must match its generated source and input
mode. The [draft and ticket queue Consumers](../consumer/javascript/browser/README.md)
package the same module and agent implementation in two independent HTML files.

The [TypeScript/Tauri host](typescript-host.md) keeps its application wrappers,
Tauri transport and frontend assets in `hosts/tauri`. Its gateway and VM driver
come from the framework-free [`hosts/registered`](../hosts/registered/README.md)
library. The framework-independent
[`@leselang/bridge`](javascript-sdk.md) package lives in `packages/javascript`;
both the Tauri frontend and the separate Node consumer import its public package
entry. The portable Rust `run_registered` entry accepts a bounded application
inventory and returns execution evidence without a form-specific postcondition.
The original form wrapper retains its names and verification policy. A dedicated Rust worker owns the
local VM, while the Tauri event loop routes bounded requests and replies to the
registered TypeScript adapters. The bridge has its own transport version and
page/session/object lifetime checks; it does not serialize local `ObjectRef`,
leases or receipts. The TypeScript application owns DOM handlers and Promise
completion, and gates every deferred mutation with the current bridge context.
Its Node/TypeScript build tools and Tauri dependencies remain outside the five
language crates and the separate Consumer. The catalog agent validates the
host's semantic declarations and independently checks its public DOM/model
evidence; older catalogs retain their known-form compatibility strategy.

The [in-app agent entry](agent-entry.md) adds an application-owned planning
boundary above that host. `AgentSession` reads the host catalog, admits a
provider's bounded source and arguments, invokes the host and requires an
independent application verifier. It serializes user submissions without
polling the VM or installing a language scheduler. `AgentWorkflowSession` admits
one bounded multi-step plan, pins the complete catalog and waits for each step's
verification before continuing. Each step creates an ordinary bridge/VM session
with its own Fuel and authority. The interactive Tauri mode keeps application
state and its page alive across submissions; cancellation must settle outstanding
work before another submission starts. Verified-result bindings use accepted
source reports after both semantic and host verification. They add no rollback,
automatic retry or implicit scheduler.

The offline reference planner has a fixed, documented command grammar. Model
selection and credentials belong to the application provider/transport. The
reference model integration sends one planning request per submission and does
not supply conversation history.

The [Node-owned agent](node-agent-host.md) exercises the same public registered
host outside a WebView. `consumer/javascript/agent/` owns the live application
model and semantic task declarations. The optional public
`@leselang/bridge/node` entry in `packages/javascript/src/node/` supplies its
process transport; the browser root entry does not import it. Each execution
starts the standalone `leselang-agent-worker` binary from `hosts/registered`;
the worker owns one admitted task and the original VM driver. Its complete
resolved dependency graph and lockfile contain no Tauri or WebView framework.
`run_prepared_registered_task` shares execution with the Tauri prepared runner,
but fixes the independent application's report identity and observation fields.
The parent accepts raw report bytes only after a unique complete terminal frame
and clean child closure. The older `node_host.rs` still starts a separate JS
application and privately includes the canonical strict JSON/framing helper
from `hosts/registered/src/worker/`. The old `agent_worker` example delegates
to the new worker entry. The Node entry uses only built-in modules,
adds no runtime npm dependency and is excluded from the WebView assets. It
adds no process scheduler to the language runtime.

The registered host uses `libc` for [local writes](../hosts/registered/src/worker/output/socket.rs)
and [sequential reads](../hosts/registered/src/worker/input/local.rs) on
macOS and Linux. This dependency stays outside the language crates, the
JavaScript SDK and the Wasm target. With connected local streams, a sequential
worker can receive replies on the VM thread. Under [output pressure](operations-host-protocol.md#delivering-frames-under-pressure)
one writer takes over the unsent suffix and a reader takes over the input
buffer at the next receive. Both paths share frame limits, reply matching,
request deadlines and VM acceptance checks.

Within `hosts/macos-ax`, new profiles fit these existing responsibilities:

| Layer | Responsibility |
| --- | --- |
| Portable profile models and backend traits | Describe snapshots, fields, supported actions and profile-specific validation without invoking AX. |
| `host.rs` and its private modules | Keep the public protocol types, stable object owners and profile contracts together; `host/catalog.rs` defines operation schemas and bounded source compilation, while `host/session.rs` implements authorization, dispatch, explicit pumping and reply acceptance. `host/tests.rs` exercises those shared contracts. |
| Native access modules | Own thread-affine connections and convert native results into validated profile values. `scope_access.rs` prepares exact window selectors once through `PreparedWindowSelector`; controls and widgets consume the same preparation rules. |
| Private `transport.rs` | Share the actual wire layouts (`RawControl`, `RawScope`) and bounded UTF-8 decoding (`PackedStrings`). Callers retain their own status meanings, row validation and all-or-nothing snapshot publication. |
| Objective-C bridge and profile includes | Perform AX traversal, identity and dependency checks, immediate native preflight and scoped mutations. Process grants and window ownership stay here and in the native access boundary. |

The module split preserves public `host` paths and the original profile entry
points. Sharing code does not merge profile catalogs, remove native validation
or introduce a scheduler. The driver still follows explicit
`poll → authorize → dispatch → accept`, with a host-controlled pump for queued
delivery and a separate observation to verify a submitted action's result.
An optional [observation wait](macos-ax-observation-wait.md) occupies the host-side
interval before accepting a chosen `gui.observe` reply. Its explicit steps use
the original VM Fuel and fixed target identity, while the embedding host owns
the clock and scheduling. Existing catalogs and source syntax remain unchanged.
The separate [source wait catalog](macos-ax-source-waits.md) adds
`gui.wait_value` only through explicit widget opt-in. Source declares its value
condition and budgets using existing argument types; the same host-side wait
engine performs the steps. This keeps application-specific expectations out of
the generic driver while preserving the original 13-operation widget catalog.
An independent [state-wait catalog](macos-ax-state-waits.md) adds typed checked,
selected and position conditions through the same engine. State availability
is part of those conditions; missing state cannot satisfy a boolean or numeric
fallback. The 13- and 14-operation entry points keep their original schemas.

## Acceptance Limits

The existing matrices cover native compilation, bounded control, typed host
effects, suspension/re-entry, cancellation, reply ownership and host-written
checkpoint fixtures. Local protocol conformance uses CLI and headless GUI
models with explicit queues and event pumping, distinguishing an action's
submission from its observed postcondition. The source discovers one of multiple
native objects, binds its typed result and passes it to observation/action calls.
This tests actual dynamic identity rather than a fixed object hidden behind an
operation key. Typed task inputs reuse ordinary initial locals, and native
helper parameters retain exact host type metadata through the same lowering
and hygiene pipeline. Native-valued field projections remain outside the
profile; scalar embedding remains a separate convenience API.

The separate [`hosts/appkit`](appkit-host.md) workspace adds a concrete macOS
adapter for application-owned `NSButton` and `NSTextField` controls, with bounded
identifier discovery, native text replacement, target/action dispatch and an
explicit main-thread desktop self-test. Its form tracks Save's dependency on the
input state so stale queued submissions refuse before native mutation. Its
Objective-C bridge and framework link flags stay outside the language dependency
graph.

The independent [`hosts/macos-ax`](macos-ax-host.md) workspace scopes cross-process
Accessibility access to a TextEdit document or a Calculator window.
The profiles share a typed host/session driver while supplying distinct native
snapshots, fields and mutation policies. Existing TextEdit backend and snapshot
types remain available. TextEdit checks the process instance, document URL and
retained element identity before queuing text replacement. Calculator checks
its window, display and allowed button identities before queuing a named press;
the display, optional last expression and all allowed button states are part of
its observed dependency.
An additive [controls profile](macos-ax-controls.md) discovers individual
buttons and text controls under the same explicit window scope. Connection-local
keys are metadata; fresh resolution issues native references with separate
owners. A bounded registry retains retired identities instead of rebinding
references to replacement controls. Each observation also retains the entire
observed scope epoch, so changes to another control or dependency invalidate a
queued operation. The same driver handles exact selectors, per-target reply
domains and explicit press/text delivery through a portable `ControlsBackend`.
The [application/window selector](macos-ax-applications.md) adds host-side
admission for an exact application bundle and optional PID, followed by bounded
window metadata discovery and exact unique selection. It pins the process's
start identity/executable and retains the chosen native window, so title
changes do not redirect it and same-title replacements do not inherit its
authority. Connection-local window keys and retired entries stay separate
from the execution-bound control references. This scope setup supplies another
`ControlsAccess` to the existing catalog; it adds no application selection
operation to language execution.
The optional [widgets profile](macos-ax-widgets.md) adds scoped popup menus,
desired checkbox state, native item selection and normalized scrollbar
positioning through that shared session engine. It retains the old controls
types and catalog. Widget observations include the relevant checked, selected,
membership and range dependencies; menu and list items are native references,
not serialized positions. Transient menu choices remain correlated with their
stable owner while item identity is checked before delivery.
Widget-only exact role/value discovery returns the same scoped native reference
as other selectors, without treating a displayed file name as action authority.
The Finder reference follows observed parent relationships from a name field
to its actual row, then separately verifies row selection and scroll position.
Explicit [auxiliary-process grants](macos-ax-auxiliary-processes.md) keep helper
PID/start-time/executable checks in the native widget transport. A selected
window remains the sole traversal root, and revocable process approval does
not add a helper's other windows or new source-language operations.
The profiles verify results through new observations. Their external state checks
are snapshot based: they cannot detect an unseen A→B→A change or close the race
between a final read and a native write. This limitation belongs to the adapter
and does not weaken the own-process AppKit host's mutation tracking or the
language's local lifetime, reply and Fuel contracts. A real desktop run requires
the supported application state and permission for the executing host; model tests alone
do not establish it.

Broader application or cross-platform GUI automation, a remote/durable host protocol,
full language/host parity and stable FFI ABI each require their own evidence and
release decisions. The current tests do not establish those milestones or a
security sandbox for native callbacks.
