# Discover live application objects

An editor can find the application that owns a selection, ask to read it and
keep the exact address for the next request. If that application restarts,
the same name and an identical selection do not make the old address valid.

This experimental prototype lives in the independent JavaScript Consumer.
A trusted launcher admits applications on private connections and gives
each participant its own view of a local directory. The directory has no
built-in application list or workflow. The [sample caller](../consumer/javascript/agent/directory/transfer.mjs)
chooses three roles and decides what to do with their results. The language,
VM, worker protocol and released SDK remain unchanged.

## Try it

Build the [Node SDK and worker](node-agent-host.md#build-and-run) once.
Run these commands from the repository root.

```sh
node consumer/javascript/agent/directory-demo.mjs
node consumer/javascript/agent/directory-demo.mjs --editors 10
node consumer/javascript/agent/directory-demo.mjs --trace
```

The [demo](../consumer/javascript/agent/directory-demo.mjs) launches its own
in-memory application processes and authorizes only those test instances.
It starts the catalog and editor, admits the service later, prepares a route
and restarts the selected editor. The original plan stops with zero steps.
The old address yields `stale_reference`. Trying the old grant on the new
address yields `permission_denied`. Only a new plan with fresh approval saves
`document-7`. With ten editors, nine save counts stay at zero. The demo limits
itself to 1–32 editor processes to bound the cost of launching test applications.

For a hands-on run, [open the offline directory](../consumer/javascript/browser/README.md#discover-live-applications).
Each embedded application owns a separate document, registered controls and
Wasm VM. The launcher has no direct DOM access to those controls. The Node
and browser Consumers share the directory, task declarations and caller
policy. The [recorded checks](acceptance/javascript.md#2026-12-20--dynamic-host-discovery)
distinguish OS processes, browser documents and synthetic registrations.

## What can be discovered

A [catalog](host-discovery.md) answers which operations a host implements.
The directory answers which registered objects currently advertise a task.
The [shared fixture](../fixtures/discovery/v1.json) labels these cases
`lese.discovery` version 1. Each participant supplies a declaration like this
one through its paired adapter.

```json
{
  "host": "catalog",
  "objects": [
    {
      "object": "selection",
      "tasks": [{ "id": "inspect", "inputs": [], "effect": "read" }]
    }
  ]
}
```

The adapter derives tasks from the application's admitted semantic catalog.
Object names are unique within an instance and task names within an object.
Each list admits up to 64 entries. Objects and tasks must be nonempty.
Inputs are distinct names for string arguments. Identifiers contain 1–64
ASCII letters, digits, underscores or hyphens. The `read` or `write` label
describes the task. Every call still needs an explicit grant. The prototype
expects exactly the declared inputs, each at most 4,096 UTF-8 bytes with no
NUL or unpaired surrogates. Keep application state and authority out of the
declaration.

Each discovery row contains a task list and an immutable
[object reference](cross-host-handoff.md#data-contract). Match all five fields.

| Field | Lifetime |
| --- | --- |
| `host` | Application label shared by any number of instances |
| `instance` | Fresh per admitted connection, including after a restart |
| `object` | Local name assigned by the application |
| `visit` | Fresh on entry, rebinding or re-entry |
| `revision` | Opaque string advanced on conflicting changes during a visit |

## Discover and follow changes

The [directory](../consumer/javascript/agent/directory/directory.mjs) indexes
objects by host, instance, object and task. A query matches every supplied
field. `resolve` needs exactly one match. It fails with `not_found` or
`ambiguous` instead of guessing. If selection matters, display the matches,
then include the chosen instance explicitly. Do not silently substitute a
different instance when that selection disappears.

```js
let page = agent.discover({ task: "inspect" }, 16);
const entries = [...page.entries];
while (page.next) {
  page = page.next();
  entries.push(...page.entries);
}
const since = page.checkpoint;
// At a later refresh, read only the identities that may have changed.
const delta = agent.changes(since, 16);
```

- Both operations return at most 32 items by default and accept limits of
  1–64. A page continuation is local and single-use. On `discovery_changed`,
  discard the incomplete listing and start fresh. Keep the checkpoint from
  the **last** page.
- Changes contain only `kind`, `host` and `instance`. For `joined` and `changed`,
  refresh that instance with the original filter. Replace its rows even when
  the new set is empty. Remove the instance on `left`. Read again with the
  returned checkpoint while `more` is true. No task or permission is issued.
- The directory retains 256 transitions in memory. A stale, future or foreign
  checkpoint requires a fresh listing (`resync_required`). These checkpoints
  are for refreshing discovery. They carry no workflow progress.

## Authority and retirement

Only the trusted owner retains `join`, `connect` and the registration handles.
Each `join(manifest, dispatch)` creates a live instance and its own caller
handle. The launcher also has a distinct caller. In the following example,
`source` and `editor` are already paired. Approval must come from the source
owner for that editor and that task.

```js
const ref = editor.agent.resolve({ host: "catalog", object: "selection", task: "inspect" });
const approval = source.grant(ref, "inspect", editor.agent);
const result = await editor.agent.invoke(ref, "inspect", {}, approval.permit);
approval.revoke();
```

In the development checkout, `connect()` pairs a caller that offers no
inbound tasks. It returns an instance, an agent and a `leave` function.
Only the owner can check this pairing. It adds no discoverable objects
or change events. The [delegated recovery example](host-delegation.md#compare-rust-and-node-executors)
uses this option to run JavaScript clients without starting a GUI worker.
Leaving still retires every grant issued to that caller.

Grants are local, opaque and scoped to caller, instance, object, visit,
revision and task. A serialized copy has no authority. A grant can cover
multiple calls until revoked or retired. The example route can run once.
The [process adapter](../consumer/javascript/agent/directory/process.mjs)
also lets the editor process request a preview over its own pipe. It remembers
the exact source address. The owner supplies the caller identity and retains
the permit locally. A failed lookup clears the editor's prior selection.

The Node owner can also [pair an account](account-pairing.md) with a
participant. Pass the private `accountPairing` option to `connect` or
`join`. New grants require a current login at each paired endpoint.
Discovery continues to expose only the same public task and address data.
The account identifiers and login stay out of discovery and the call log.

| Event | Consequence |
| --- | --- |
| Another application joins | Existing routes stay pinned. New ambiguous lookups require a choice. |
| A conflicting edit or a return to the same object | The owner calls `changed(object)` or `revisit(object)`. Prior addresses and grants on that object expire. |
| Owner revokes one grant | Calls depending on that grant stop. Unrelated objects and grants remain available. |
| A paired user changes or ends a login | Grants issued or received under that login retire. The example editor clears its selection and recovery handles and withholds pending reads. |
| An instance leaves | Remove every object of that instance before notifying listeners. Its caller can no longer discover or invoke. A late close cannot remove a replacement. |
| An application restarts | Discover the new instance and obtain a fresh grant. Never forward the old call. |

The [example route](../consumer/javascript/agent/directory/transfer.mjs)
pins the selection, service and editor before starting. During preparation,
`agent.approvalSignal(ref, task, permit)` checks the recipient, target,
context and task and returns the live signal from the owner. A copied
wrapper cannot replace that lifetime. A mismatch stops the route before
the first read. Each invocation checks the grant again. It requires verified
reads, checks for `ready` and saves the observed title. The application
checks the result against its own controls. The caller stops on a retired
dependency. A pre-dispatch rejection has no effect. Once dispatched, a
cancelled or unconfirmed call may have changed the application. Ignore late
success, keep that object busy until its adapter settles and check the
owner's state before deciding what to do next. The adapter must account for
callbacks that outlive a cancelled VM request. No step retries automatically.

## Trace calls and grants

The [directory logger](../consumer/javascript/agent/directory/call-log.mjs)
is off by default. The Node demo's `--trace` switch writes JSON Lines to
stderr. Its application report on stdout still contains the saved title.
Keep those streams separate. The [offline page](../consumer/javascript/browser/README.md#discover-live-applications)
also has a local trace view.

```js
const directory = createHostDirectory({
  log: { minLevel: "debug", sink: row => console.error(JSON.stringify(row)) },
});
```

The subscriber observes immutable `lese_call` records. This is a Consumer
experiment with a [shared fixture](../fixtures/discovery/call-log-v1.json).
It leaves [session logging v1](session-logging.md) intact. The default
minimum level for a subscriber is `info`. Choose `debug` for individual
Effect phases, `warn` for refusals and interruptions or `error` for
unconfirmed delivery and diagnostic loss. Each level includes higher levels.

| Field | Meaning |
| --- | --- |
| `sequence` | Local order of delivered records after filtering. Independent directories have separate counters. |
| `trace_id` | One root invocation or a group started through `agent.traceCalls` |
| `call_id`, `parent_call_id` | An attempt and its optional parent. Sibling steps in one route share their parent. |
| `caller_instance`, `callee_instance` | Directory-assigned identities for the calling connection and a resolved destination |
| `host`, `task` | Declared application and task names, where resolved. Use public labels here. |
| `context_id` | An opaque label for the exact object, visit and revision. It changes on a conflicting edit or return visit. |
| `grant_id` | A diagnostic label linking issuance, authorization and retirement of one grant |
| `runtime` | A projected `lese_log` record. Its `session_id` matches `call_id`. |

The adapter receives `(request, signal, log, invoke)`. Supply `log` to
the registered host's execution. For a call from that application to a
peer, the fourth argument links the child to the current call and uses the
application's **own** caller identity. It needs a separate permission from
the destination. A parent cancelling delivery does not automatically stop
an independently authorized child. The application can pass a cancellation
signal explicitly. The directory schedules no application work.

Read the [event sequence](../consumer/javascript/agent/directory-log.test.mjs)
in terms of who observed each transition.

* `grant_issued` and `grant_retired` identify the local grant lifetime.
  `approval_denied` can occur during preparation without a call.
* `workflow_started` and `workflow_finished` describe the caller's route.
  A cancelled route can have zero steps. A completed child can coexist
  with a cancelled parent.
* `call_requested` can end in `call_rejected` with no dispatch. A live
  match produces `call_authorized` and `call_dispatched` at adapter entry.
  `call_verified` records the trusted adapter's verified outcome.
  `call_unconfirmed` leaves the application state for the owner to check.
* `delivery_cancelled` ends the caller's wait. An eventual reply yields
  `late_reply_discarded`. If the adapter exits that call without a reply,
  the directory records `ended_without_reply`. Either way a prior write
  may remain. An interrupted trace alone cannot establish a commit.
* `runtime` rows describe VM activity inside one call. The registered
  worker and Wasm hosts report them at the execution boundary. Interpret
  `effect_accepted` and `session_completed` in their VM scope.

The directory creates these labels locally. No label, record or copied
history can authorize a call or replace a receipt. Rows omit arguments,
returned values, raw object references, grants, source and exception text.
The subscriber owns retention. It receives batches through microtasks
outside the immediate authority check. Exceptions and rejected subscriber
promises do not change the call result. Keep subscribers short.

The [relay](../consumer/javascript/agent/remote-log.mjs) buffers at most
64 native records per execution. On overflow the last row becomes
`log_truncated`. A killed participant may never deliver its buffer. The
directory queues at most 256 records before delivery. Further arrivals
replace the last queued record with `trace_truncated` and the total omitted
count. A subscriber may retain fewer records. See the
[interruption checks](acceptance/javascript.md#2026-12-20--cross-host-call-logging)
and [local timing method](../benchmarks/session-log.md#three-application-directory).

## Trust boundary

The launcher pairs known child processes or sandboxed documents. It trusts
those adapters to bind identity, validate local grants, report context
changes, check each synchronous commit and verify results. A remote stop can
race a commit and takes effect at the destination when observed. A process
exit or closed page port retires the connection when the launcher observes it.
The directory covers live interactive calls. It provides no OS enumeration,
peer authentication service, job store or atomic transaction across applications.

When a caller may exit before receiving a receipt, [reserve a job object
and name an independent reader](host-delegation.md). The Node prototype
passes the matched caller's instance separately from the task arguments,
even with tracing disabled. The executor checks the binding and keeps
the job after the original caller leaves. If the executor also exits,
[rebind the reader](host-delegation.md#recover-after-an-executor-restart)
to a newly paired process using the original declaration and a fresh grant.

The sample passes a verified value through the trusted caller. For an
independently claimed, single-use transfer with destination reservation and
source evidence, use [cross-host handoff v1](cross-host-handoff.md). A
discovery row or a caller-provided string alone cannot supply that evidence.
