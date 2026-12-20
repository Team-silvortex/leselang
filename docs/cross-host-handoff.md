# Cross-host object handoff v1

A queue calls a ticket. A draft editor saves the number that the queue actually
displayed. If someone edits the draft and restores the old title before delivery,
the transfer must stop. Comparing the text alone would miss that edit.

This optional host contract carries one verified string between two explicitly
paired tasks. It is independent of the language, GUI toolkit, VM and transport.
LeseLang 0.4.7 provides a JavaScript implementation and an
[offline two-application workflow](../consumer/javascript/browser/README.md#run-the-workflow-in-independent-tabs).
The development tree also pairs a [native Rust queue with a TypeScript editor](#native-rust-source).
The VM, Effect protocol and ordinary workflow plan remain unchanged.

The separate [live directory prototype](host-directory.md) explores how to
find and retire those object references when applications join or restart.
Discovery alone supplies no transfer evidence.

## Data contract

Use the [v1 JSON Schema](schemas/lese-handoff-v1.schema.json) together with
the following rules. The [shared fixture](../fixtures/handoff/v1.json) contains
this complete envelope and the expected outcomes.

```json
{
  "schema_version": 1,
  "profile": "lese.handoff",
  "id": "transfer-1",
  "source": {
    "host": "queue", "instance": "queue-instance", "object": "display",
    "visit": "queue-visit", "revision": "1"
  },
  "target": {
    "host": "draft", "instance": "draft-instance", "object": "title",
    "visit": "draft-visit", "revision": "0"
  },
  "source_task": "call_ticket",
  "target_task": "save_draft",
  "input": "title",
  "value": "A001"
}
```

| Field | Owner and meaning |
| --- | --- |
| `host` | Application namespace bound to a trusted endpoint during pairing. |
| `instance` | A particular running host. Restart or replace it with a fresh identity. |
| `object` | Host-local object name. Only its owner resolves it to a live control. |
| `visit` | The host's current interaction with the object. Rotate on departure and return, rebinding or reauthorization. |
| `revision` | Opaque version of the relevant read or edit context. Advance on conflicting changes even when values repeat. |
| `id` | Fresh, single-use attempt ID issued by the destination before source execution. |
| `source_task`, `target_task`, `input` | A route admitted independently by both hosts. The destination task takes exactly this one named argument. |
| `value` | The independently verified source string, copied exactly. |

Require UTF-8 JSON up to 32,768 bytes, unique keys at every level, exactly
the fields shown and the integer token `1` for the version. Each identifier,
including the revision, contains 1–64 ASCII letters, digits, underscores or
hyphens. Compare all five reference fields and all other fields exactly after
decoding, regardless of field order. Never normalize strings or coerce types.
The value may be empty and must contain Unicode scalar values without NUL,
up to 4,096 UTF-8 bytes. Apply byte and token checks in addition to the schema.

## Transfer and authority

1. **Pair.** The user authorizes each endpoint separately. Each host binds its
   own task, object, peer and active visit to the trusted connection. Possession
   of an object reference, attempt ID or complete envelope grants no rights.
   Keep credentials, local handles and session permissions off the wire.
2. **Reserve.** The destination checks its policy and captures a local
   `{id, target}` offer before the source acts. Keep the offer bound to this
   route and visit. A dirty editor may refuse the offer, leaving the queue idle.
3. **Verify the source.** The source performs its own authorized task and
   independently reads the result. Only successful verification can produce
   an envelope. The coordinator checks the current pairing and resolves the
   [verified result binding](agent-workflows.md) into the destination plan.
4. **Claim once.** Consume the offer on the first delivery attempt, including
   failure. Obtain matching evidence from the paired source through a trusted
   path independent of the submitted envelope. The source rechecks its grant,
   visit, object and observation before releasing evidence once. The destination
   checks its own offer, both routes, the entire envelope, the prepared task and
   the exact argument map. Reject missing evidence, unexpected fields, stale
   references and replay. An untrusted sender cannot attest to its own result.
5. **Commit and verify.** Recheck the destination's live grant and context
   at each synchronous mutation and when accepting the independent readback.
   Acknowledge success only after both steps verify. Keep any already committed
   changes visible when verification fails. Ignore late completions.
6. **Retire.** Release unclaimed offers when the workflow ends. Cancellation,
   revocation, replacement and disconnect retire the affected work. Reopening
   requires new authorization. A lost reply requires reconciliation against
   the owning application before a caller decides what to do. Never replay a
   write automatically.

Each host controls its own commit boundary. A remote revocation takes effect
at the peer when observed. A change after the source releases evidence can race
a destination commit. This contract provides neither a distributed transaction
nor durable exactly-once delivery. The application chooses whether a new
submission is appropriate. No background scheduler or model is required.

## Reference implementation

The [launcher](../consumer/javascript/browser/tabs/transfer.mjs) is trusted to
pair the two user-approved documents. It transfers opposite ends of a fresh
private channel over their existing grant ports. The workflow carries a copy
of the envelope alongside the plan. The draft requests independent confirmation
directly from the queue on that channel. Both message paths depend on the
integrity of the launcher and local bundles. A different transport must provide
its own peer authentication, bounded lifetime and cancellation delivery.

The [application bindings](../consumer/javascript/browser/workflow/ticket-handoff.mjs)
use the host instance and document grant as instance and visit. The source revision
tracks the call counter. The draft revision tracks external edits, including
manual saves. A registered title assignment belongs to the current operation
and can proceed to its own save. The editor retains manual input and refuses
new offers until the user saves it. The visible report includes the ticket and
object identities for inspection. Treat that data as application content.

The [JavaScript SDK](../packages/javascript/src/agent/handoff.ts) exports
`readObjectReference`, `readHandoff` and `createHandoffReceiver`. The readers
own and freeze validated data. The receiver needs a fresh local ID and two
synchronous host callbacks. Bind the permitted route to trusted peers before
using this pattern.

```ts
const receiver = createHandoffReceiver({
  id: nextAttemptId(),
  currentTarget: readDraftContext,
  authorized: maySaveFromQueue,
});
try {
  const delivery = await requestTransfer(receiver.offer);
  const evidence = await pairedQueue.claim(receiver.offer.id);
  const check = receiver.accept(delivery.envelope, evidence, delivery.plan);
  await runDraftTask(delivery.plan, check); // Call check() inside every commit.
  const observed = await readSavedDraft();
  check();
  return verifySavedDraft(observed, evidence);
} finally {
  receiver.close();
}
```

The embedding supplies these calls and propagates cancellation. Keep one
receiver per offer and use the same immutable prepared plan throughout.
Reject invalid input (`invalid_handoff`), changed evidence or arguments
(`handoff_mismatch`), changed local context (`handoff_stale`), denied grants
(`handoff_denied`) and retired or reused attempts (`handoff_spent`). These
diagnostics belong to the JavaScript implementation. Hosts choose their own
workflow outcomes and user-facing messages.
For another implementation, recursively merge each fixture `change` into
the baseline envelope and compare against the unchanged trusted copy. Check
the separate interruption cases against actual call and save deltas, including
the manual call in `new-ticket`. See the [acceptance record](acceptance/javascript.md#2026-12-13--cross-host-object-handoff).

## Native Rust source

The [Rust schema](../packages/rust/schema/src/handoff.rs) implements the same
wire rules. Use `ObjectReference::from_json` and `Handoff::from_json` on the
original JSON to enforce the byte limit and catch duplicate fields. Use
`Handoff::to_json` for a locally constructed value. Structural equality can
compare a delivery with independently obtained evidence. The receiving
application still checks the active grant, route and live object.

In the [local walkthrough](../consumer/javascript/browser/README.md#pair-a-native-rust-queue-with-the-editor),
the operator starts a [Rust process](../consumer/examples/ticket_endpoint/main.rs).
The [TypeScript editor](../consumer/javascript/browser/native/draft.mts) waits for
a separate user click, reserves the title and discovers the generated
`call_ticket` task. The queue runs the task in its native VM and verifies the
display against the call counter. The editor prepares `save_draft` from its
own catalog and asks the queue to confirm the attempt ID before any mutation.
The same receiver and commit guards protect both the tab and process examples.

The trusted [local relay](../consumer/javascript/browser/native/server.mjs)
serves one document and forwards one call on a private child process pipe.
Confirmation travels over the same trusted relay in a separate request.
The relay never accepts a caller-supplied envelope as confirmation. It keeps
inspection, manual advance and grant changes off the browser route. A completed
claim consumes the evidence. If the caller disconnects while the call is still
outstanding, the relay discards the late result without undoing the call.
This [trial](acceptance/javascript.md#2026-12-13--native-rust-queue-and-typescript-editor)
covers a local, in-memory source and a browser destination. Remote peer
authentication, durable recovery and reverse transfers remain outside its scope.
