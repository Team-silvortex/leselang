# Lese protocols in 0.5.1

Two calls can carry the same `save_draft({ title: "document-7" })` and
have different outcomes. The user may have left the original selection
and returned. The caller has to identify the selection it observed, the
editor must still allow the write, and the receiver must know which
pending call can consume the reply.

This map follows the [0.5.1 implementation](../project/version.json).
It distinguishes data sent on a connection, state kept by its owner and
evidence checked afterwards. The [0.6.0 plan](roadmap-0.6.0.md) describes
proposed work. It adds no required fields to these formats.

## From declaration to delivery

| Boundary | What travels or is published | What the owner checks or retains |
| --- | --- | --- |
| [Interface v1](operation-interface.md) | `lese.interface` declares operations and chains. Generated `lese.tasks` v1 exposes named parameters, result, steps, capabilities and read/write effect. | Bindings preserve native parameter positions. The caller supplies a task ID and values. Only the host grants actual access. |
| [Host catalog](host-discovery.md#version-1-json-contract) | Schema 1 projects operation signatures and native types. Local `protocol_version` 1, the host's `catalog_version` and optional [semantics v1–v3](host-semantics.md) have separate meanings. | The host admits declarations, current objects and verification predicates. An offline catalog can describe a closed application. |
| [Live directory](host-directory.md) · Consumer trial | Participants declare [objects and tasks](../fixtures/discovery/v1.json). Discovery pairs a live reference with `id`, `inputs` and `effect` per task. | The owner binds the caller, assigns instances and keeps grants private. A change cursor only refreshes membership. Expired history requires a new listing. |
| [Agent workflow](agent-workflows.md) | A plan selects tasks, named arguments and optional dependencies on verified results. | The SDK admits the plan, checks fresh catalogs and resolves bindings only after verification. The agent chooses any permitted next step. |
| [VM and local host](host-protocol.md) | The VM yields an Effect. Local object references bind an owner, generation and execution lease. Observations carry revisions. | Drive `poll → authorize → dispatch → accept`. Check identity, revision and live authority again at mutation. Fuel meters VM work. Keep native handles local. |
| [Registered GUI](node-agent-host.md#worker-protocol-and-bounds) and [scalar operations](operations-host-protocol.md#request-and-reply) | The worker carries a scoped request, typed arguments and a correlated reply. | A live connection matches the pending exchange. The application owns callback lifetime, current permission, readback and any retained writes. |
| [Handoff v1](cross-host-handoff.md#transfer-and-authority) | `lese.handoff` binds source and destination references, tasks, one named input and one verified string to an offer ID. | The destination consumes the offer on first delivery attempt, checks independent source evidence, then rechecks its own grant and target at commit and readback. |
| [Delegation](host-delegation.md) · Consumer trial | `lese.delegation` v1 reserves an intent with distinct submitter, authority and query-only reader. v2 fixes the [proof rule](recovery-proof.md) in advance. | The authority keeps the job, business effect and evidence. A reservation can exist without a submission. The reader needs its own approval. |
| [Restart](account-pairing.md) · Consumer trial | Private `lese.restart` v1/v2 wrap delegation v1/v2 respectively with a reader subject. v3 accepts either origin and pairs `issuer` with `subject`. | A new owner establishes the current login independently. Rebind the exact intent to a live read endpoint. Never restore the old grant or release a previous login's reply. |

## Inside one Effect

The [registered gateway](../hosts/registered/src/gateway.rs) already shares
the inner exchange across GUI and scalar tasks. The following groups describe
the existing fields. They introduce no extra nesting.

| Where | Existing fields and checks |
| --- | --- |
| Worker request and reply | Match `agent_worker_version`, the expected `kind` and the fresh per-exchange `challenge`. The challenge correlates delivery. Peer trust comes from the host. |
| Inner request and reply | Match `transport_version` 1, `window`, `epoch`, `session` and the one pending `request_id`. The same number can occur again in another session. |
| Request only | `budget_ms` bounds the wait. `operation` selects the declaration that interprets `arguments`. A GUI target can carry a name and generation, with `expected_revision` on a mutation. |
| Reply only | `status` selects `ok`, `rejected` or `uncertain`. Validate the corresponding `value` and `error` shape before accepting the declared result. |
| Execution terminal | A one-shot Node call waits for a complete terminal frame and the expected clean close. A successful sequential call checks its scoped report and next challenge at the frame boundary. Both require independent business verification. |

GUI worker v1 accepts zero or one string. v2 accepts named strings. The
opt-in [failure report](execution-reports.md) selects GUI v3 with explicit
`input_mode`. Semantic v3 uses named mode even for zero inputs.

Scalar worker v4 accepts [`lese.operations`](operations-host-protocol.md#discover-and-run-a-scalar-operation)
and defaults to `javascript.operations` when the profile is omitted.
The start carries declarations and compile grants. The application
still checks live authority. Scalar `u64` values use decimal strings.
The receiver checks numeric metadata separately.

Optional [sequential v1 and v2](operations-host-protocol.md#sequential-workers)
require explicit `lese.operations` and reuse one process. Only v2 can
also reuse the last compiled program.
Each start still receives a fresh session, Fuel and current grants.
An embedded VM or [Wasm host](javascript-sdk.md) need not create a worker.

## What can be shared

**Share task metadata after validation.** For each object the host
chooses which tasks to expose. Derive only the following common fields.

| Directory task | [Scalar tasks](../packages/javascript/src/operations/interface.ts) | [GUI semantics](../packages/javascript/src/semantics/index.ts) |
| --- | --- | --- |
| `id` | Declared task ID | Declared task ID |
| `inputs` | Keys of the entry parameter map | All declared `inputs[].name` in order. The SDK summary uses `inputName` in v1/v2 and `inputNames` in v3. |
| `effect` | Use the derived task effect | Check the admitted [operation declarations](../packages/javascript/src/semantics/declarations.ts) for all call steps. Any possible write makes the task a write. |

Keep each catalog's limits, input modes, result checks and verification rules.
The public GUI task summary omits operation effects. Retain the validated
declarations when deriving a row. A read/write label cannot grant access.
Compare the [0.5.0 sample mismatch](acceptance/javascript.md#2026-12-21--directory-projection-and-context)
with the [corrected article and inventory rows](acceptance/javascript.md#2026-12-21--directory-task-projection).

**Share object identity and invalidation rules.** The v1
[handoff](schemas/lese-handoff-v1.schema.json) and
[delegation](schemas/lese-delegation-v1.schema.json) schemas define the
same identifier and object reference. Compare all five opaque fields
exactly. [Rust](../packages/rust/schema/src/handoff.rs) and
[JavaScript](../packages/javascript/src/agent/handoff.ts) already read
that shape. The directory and delegation reader reuse the JS reader.

| Change observed by the owner | Existing response |
| --- | --- |
| A dependency changes within the visit, even if the value changes back | Advance the affected object's `revision`. Preserve unrelated objects and grants. |
| Leave and re-enter or rebind the object | Rotate `visit`. The same `host`, `instance`, `object` and revision can reappear. |
| Replace the application | Retire its `instance`. Require explicit selection and fresh authority for the replacement. |
| Replace the login while keeping the instance | Retire the paired login's grants and pending deliveries. [Reread the current host session](account-pairing.md#follow-the-host-session) on notifications. Keep identity out of the public reference. |

For example, the [save plan](../consumer/javascript/agent/directory/transfer.mjs)
pins both the source selection and the destination. If only the selection
changes, the application can advance that dependency without invalidating
every editor. A directory cannot detect a change the owner never reports.
A remote stop can race a commit until observed at the destination.
In the [Rust and Chrome trial](acceptance/javascript.md#2026-12-21--mixed-directory)
the same five reference fields distinguished an identical title after a
selection change, a new process and a replacement editor. The caller discarded
late success even when the original editor had already saved.

## What must stay separate

- **Correlation and authorization.** A VM request serial, worker challenge,
  directory reference and handoff ID all have different lifetimes. The
  caller's live permit stays with the pairing owner. Recheck permission
  even when two requests have identical bytes.
- **Delivery and business evidence.** [Selected Effect results](operations-host-protocol.md#verify-a-completed-run)
  belong to one successful execution. A [job key and receipt](guarded-jobs.md)
  can survive it. A lost reply can leave a write. A verified observation
  can still report an unknown request, or an [incomplete decision](batch-evidence.md).
- **Progress and recovery.** A [report snapshot and page](guarded-jobs.md#read-a-completed-report-by-snapshot-and-page)
  bind a bounded read to one immutable version. A directory cursor tracks
  membership. A [host checkpoint](architecture.md#restarting-after-a-child-write)
  records work to reconcile. Each has its own owner and expiry rules.
- **Observation and control.** The optional [session log](session-logging.md)
  uses `lese_log`. The [directory trial](host-directory.md#trace-calls-and-grants)
  uses `lese_call` for call, parent, context and grant labels. An optional
  [worker profile](operations-host-protocol.md#optional-per-execution-performance-summary)
  counts transport exchanges and accepted Effects separately. None of
  these records proves submission, grants access or cancels a child.
- **Compatibility and implementation sharing.** Preserve each format's
  exact fields and byte limits. [Worker capability discovery](operations-host-protocol.md#discovery-compatibility-policy)
  can ignore extra metadata within a supported version. Session frames
  still require the selected version's exact fields.
  [Package versions and build identity](versioning.md#which-identity-to-pin)
  cannot select a wire mode.
