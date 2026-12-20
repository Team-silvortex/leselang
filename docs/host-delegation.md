# Recover a delegated job after the caller exits

A asks B to validate a document. B queues the job, then A exits before the
receipt reaches it. How can D find the result without submitting the document
again?

**Reserve the address before the write.** B assigns one object to this
intent and accepts a record naming A as the caller and D as a possible
reader. D keeps the record. Later, even after A has gone, B can grant D
read access to just that object. D can ask B what happened. Only B knows
whether a job exists and how it ended.

This experimental prototype runs in the independent JavaScript Consumer
with three Node application processes and the real Rust worker. It uses the
[live directory](host-directory.md) and the existing
[receipt-based job service](guarded-jobs.md#keep-the-intent-and-the-receipt-distinct).
The VM, Effect protocol and released SDK are unchanged.

If **B also exits**, skip to [recover after an executor restart](#recover-after-an-executor-restart).
That variant stores the job and its local business change in the same
transaction. It still requires D and the pairing owner to stay alive.

## Run the experiment

Build the [Node SDK and worker](node-agent-host.md#build-and-run) once.
Run the [demo](../consumer/javascript/agent/delegation-demo.mjs) from the
repository root. Each run creates private test processes with fresh state.

```sh
node consumer/javascript/agent/delegation-demo.mjs
node consumer/javascript/agent/delegation-demo.mjs failure
node consumer/javascript/agent/delegation-demo.mjs unknown
node consumer/javascript/agent/delegation-demo.mjs --trace
```

| Mode | When A leaves | What D reads from B | Calls to the submit handler | Jobs retained |
| --- | --- | --- | ---: | ---: |
| Default | After submission, before delivery | `queued`, then `succeeded` with the same receipt | 1 | 1 |
| `failure` | After submission, before delivery | `queued`, then `failed` with no result | 1 | 1 |
| `unknown` | Before B submits | `unknown` with no receipt or result | 0 | 0 |

The original action remains `unconfirmed` in all three runs. The query can
be `verified` in all three too. Verification means the report agrees with
B's current evidence. Inspect `observation.status` separately to decide
whether a result is available. The demo also checks a read without a grant
and a submission using D's read grant. Both return `permission_denied`.

## Declare the recovery route

The [JSON Schema](schemas/lese-delegation-v1.schema.json) and
[shared cases](../fixtures/discovery/delegation-v1.json) describe this
experimental profile. The following identifiers stand in for live
registrations. A real pairing obtains them through the trusted transport.

```json
{
  "profile": "lese.delegation",
  "schema_version": 1,
  "caller": "instance-A",
  "authority": {
    "host": "jobs", "instance": "instance-B", "object": "intent-7",
    "visit": "visit-1", "revision": "0"
  },
  "submit_task": "submit",
  "recovery": { "reader": "instance-D", "mode": "query_only", "task": "recover" }
}
```

1. Pick three distinct live instances. B combines execution and result
   authority in this profile. Its [object reference](cross-host-handoff.md#data-contract)
   identifies exactly one intent. Compare all five fields. B issues a
   separate receipt only when it accepts the job.
2. Check the task names against B's live declaration. Submission must be a
   write. Recovery must be a distinct read. This application accepts one
   string on submit and **no arguments** on recovery. D cannot select a
   different key, receipt or operation through query arguments.
3. B records the binding once. The launcher checks each application's copy
   against B's acknowledgement on the current directory object. B also
   checks the actual caller on the paired pipe. Keep permissions, input,
   job state and receipts out of the record.
4. Give D a copy before submitting. Keep approval separate. The directory
   checks the caller, exact object, task and live grant on every invocation.
   D can obtain its first read grant after A exits.

The [record reader](../consumer/javascript/agent/delegation/contract.mjs)
accepts decoded plain data over owner-paired IPC. It rejects extra fields
and accessors and takes an immutable copy. Adapters starting with JSON text
must reject duplicate names and bound the input before decoding. The schema
covers structure. It cannot establish identity, live permissions or a
task's effect.

## Issue independent approvals

The sample launcher owns the registrations `a`, `b` and `d`. The following
calls show the order of operations. The demo adds explicit pause points to
control when A exits.

```js
const authority = directory.agent.resolve({ instance: b.instance });
const contract = await b.bindDelegation({
  profile: "lese.delegation", schema_version: 1, caller: a.instance,
  authority, submit_task: "submit",
  recovery: { reader: d.instance, mode: "query_only", task: "recover" },
});
const handle = await d.keepRecovery(contract);
const write = b.grant(authority, contract.submit_task, a.agent);
const action = await a.delegate(contract, "document-7", write.permit);

// A may have exited. D needs no part of the original action reply.
const read = b.grant(authority, contract.recovery.task, d.agent);
const query = await d.recover(handle, read.permit);
```

The [paired adapter](../consumer/javascript/agent/delegation/process.mjs)
keeps the permits local. D stores a data copy in its own process. Keeping
the same record twice returns the same local handle. D can keep up to
64 records and explicitly release one with `await d.forgetRecovery(handle)`.
Forgetting that address leaves both B's job and its grant alone. Use
`read.revoke()` to withdraw approval.

The [job authority](../consumer/javascript/agent/delegation/jobs.mjs) runs
`jobs.submit` under its write capability. A verified submission acknowledges
the queue entry. The example owner controls completion through `b.finish`,
which is private to the test harness. No client task exposes that control.
D gets only `jobs.read`. B runs `jobs.lookup` for the bound intent. If a
receipt exists B runs `jobs.observe` for that receipt and verifies the
snapshot. These are separate Lese programs. The demo counts each verified
read Effect, each entry into the submit handler and each stored job separately.

## Handle interruptions

| Observation | Meaning |
| --- | --- |
| A closes or loses approval after dispatch | Stop delivery to A. A job already accepted by B can continue. The original caller may have no evidence of that commit. |
| B has no receipt for the intent | A verified lookup returns `unknown`. Missing evidence cannot justify another submission. |
| A submits an accepted intent again | B returns `already_submitted` before entering the submit handler. This holds even for a fresh grant or a changed value. |
| D loses its grant | Stop between reads or withhold the result at the remaining delivery boundaries. A later approval requires a new query. |
| Another call is still using the pipe | Return `busy`. A retired call occupies the pipe until its physical callback settles. |
| B changes the object visit or restarts | The old address is stale. Never redirect the query by application name. |
| D restarts | Its local handles and grants expire. The new instance cannot inherit the original role. |

`--trace` writes [call and VM metadata](host-directory.md#trace-calls-and-grants)
to stderr. Correlate the calls by B's context label. Each has its own caller,
grant and call identity. A directory `call_verified` can precede revocation
on the final pipe hop. Logs cannot authorize recovery or establish job success.

## Recover after an executor restart

What if B saves the document and dies before the VM even receives the first
Effect reply? The [restart demo](../consumer/javascript/agent/delegation-restart-demo.mjs)
pauses B at this boundary, kills that child with `SIGKILL`, waits for its
exit and closes A. Run with the repository's Node 24.6.0 and built worker.
Node may print an experimental `node:sqlite` warning on stderr. Each run
uses a private temporary database and removes it on completion.

```sh
node consumer/javascript/agent/delegation-restart-demo.mjs
node consumer/javascript/agent/delegation-restart-demo.mjs failure
node consumer/javascript/agent/delegation-restart-demo.mjs unknown
```

| Mode | When B exits | D's verified observation | Jobs | Stored documents | New submissions |
| --- | --- | --- | ---: | ---: | ---: |
| Default | After commit, before the Effect reply | `succeeded` with `validated-document-7` | 1 | 1 | 0 |
| `failure` | After recording rejection of an empty document | `failed` with a receipt and no result | 1 | 0 | 0 |
| `unknown` | Before submission, after reserving the intent | `unknown` with no receipt or result | 0 | 0 | 0 |

A sees `cancelled` with `host_left` and `possiblePartialEffects: true`
in every row. This describes the interrupted call. The job may already
have succeeded. D queries twice and checks the receipt against a separate
connection to B's database.

### Bind a new read route

The owner supplies `jobStore: { mode: "create", path }` when starting
the original `jobs` application. Choose a new absolute path in an
application-owned private directory. Reserve the intent and have D keep
the declaration before A submits to B, as in the first demo.
The [store](../consumer/javascript/agent/delegation/store.mjs) saves
that declaration without a permit. This variant finishes validation
inside the submit handler. A successful commit records the intent, issued
receipt, result and document together. A failed insert rolls them back
while retaining the original reservation.

```js
await b.exited;
const next = await startApplication(directory, "jobs", {
  jobStore: { mode: "recover", path },
});
const ref = d.agent.resolve({ instance: next.instance, object: contract.authority.object });
const rebound = await d.rebindRecovery(handle, ref);
const fresh = next.grant(ref, contract.recovery.task, d.agent);
const query = await d.recover(rebound, fresh.permit);
```

1. The owner pairs a new instance with the **existing** store in
   read-only mode. The directory gives it a fresh visit. A missing or
   incompatible store stops startup. Creating a writer over an existing
   path is refused.
2. D presents the original declaration over the private pipe. The launcher
   waits for physical exit of the previous process. Removing it from the
   directory alone yields `authority_live`. The new process checks the
   exact stored declaration, including the original caller, object,
   visit, revision and reader. Only the route changes. Keep the new local
   handle for subsequent queries.
3. The new handle conveys no permission. The owner must grant the new
   object's `recover` task to D. The old address gives `stale_reference`
   and an old grant on the new route gives `permission_denied`. Even
   a verified reply in transit stays tied to its original grant.
4. The new directory entry offers only `recover`. Its operation catalog
   contains `jobs.lookup` and `jobs.observe`. B checks the bound intent,
   receipt and actual document in one read after lookup and again before
   returning the observation. Inconsistent evidence yields
   `evidence_mismatch` with no result. An intact reservation with no
   record of a job or document yields `unknown`. Neither path retries.

The [restart fixture](../fixtures/discovery/delegation-restart-v1.json)
describes outcomes independently of the database implementation. The
[restart acceptance record](acceptance/javascript.md#2026-12-20--recovery-after-executor-restart)
covers other interruption points and mismatched evidence.

## Scope of the guarantee

The launcher trusts the paired adapters. The local stop signal takes effect
when the destination observes it. B owns the synchronous commit and checks
the intent against its job service. A single process pipe admits
one call at a time. This example bounds the entire serialized result
snapshot to 4,096 UTF-8 bytes. Use [snapshot pages](guarded-jobs.md#read-a-completed-report-by-snapshot-and-page) for
larger application data.

The [in-memory trial](acceptance/javascript.md#2026-12-20--delegated-job-recovery)
requires B to stay alive. The restart variant trusts B's private SQLite
file, the paired processes and the original D. It exercises process loss
on a single machine. It cannot detect a consistent replacement or rollback
of the entire store. Restoring D or the launcher would require a separate
identity and approval procedure.

The local transaction covers only effects inside this database. An external
installer or service needs its own authoritative record or deduplication
mechanism. If it cannot establish the outcome, keep it unknown. Neither
variant schedules work, retries writes, compensates a commit or restores
expired privileges.
