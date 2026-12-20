# Recover a delegated job after the caller exits

A asks B to validate a document. B queues the job, then A exits before the
receipt reaches it. How can D find the result without submitting the document
again?

**Reserve the address before the write.** B assigns one object to this
intent and accepts a record naming A as the caller and D as a possible
reader. D keeps the record. Later, even after A has gone, B can grant D
read access to just that object. D can ask B what happened. Only B knows
whether a job exists and how it ended.

The independent JavaScript Consumer runs A and D in separate Node
processes. By default B is a Node application using the real Rust worker.
The 0.5.0 Consumer also has a [native Rust B](#compare-rust-and-node-executors)
that embeds the VM. Both use the
[live directory](host-directory.md) and the existing
[receipt-based job service](guarded-jobs.md#keep-the-intent-and-the-receipt-distinct).
The VM, Effect protocol and released SDK are unchanged.

If **B also exits**, skip to [recover after an executor restart](#recover-after-an-executor-restart).
That variant stores the job and its local business change in the same
transaction. It still requires D and the pairing owner to stay alive.
If **all participants can exit**, [reserve a successor before submission](#recover-after-all-participants-exit).
The 0.5.0 Consumer includes this opt-in experiment.
If **someone else can reach the same goal**, [choose what the read
must prove](recovery-proof.md) before submitting. The v2 declaration
keeps the current state separate from the outcome of A's request.
If **D can switch accounts**, [bind the read to the current login](account-pairing.md).
Changing accounts retires the read even when D stays open and B has
already verified the receipt.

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
4. The new directory entry offers only `recover`. The v1 example uses
   `jobs.lookup` and `jobs.observe`. B checks the bound intent,
   receipt and actual document in one read after lookup and again before
   returning the observation. Inconsistent evidence yields
   `evidence_mismatch` with no result. An intact reservation with no
   record of a job or document yields `unknown`. Neither path retries.

The [restart fixture](../fixtures/discovery/delegation-restart-v1.json)
describes outcomes independently of the database implementation. The
[restart acceptance record](acceptance/javascript.md#2026-12-20--recovery-after-executor-restart)
covers other interruption points and mismatched evidence.

## Recover after all participants exit

The [cold restart demo](../consumer/javascript/agent/delegation-cold-demo.mjs)
starts two independent [launchers](../consumer/javascript/agent/delegation/restart-launcher.mjs)
in sequence. The first loses B before its response, closes A and D, and
exits. The second gets only the path to the owner's private directory. It
starts a new reader and a read-only executor. A stays closed.

```sh
node consumer/javascript/agent/delegation-cold-demo.mjs
node consumer/javascript/agent/delegation-cold-demo.mjs rejected
node consumer/javascript/agent/delegation-cold-demo.mjs unconfirmed
```

All three runs interrupt the submitting call. Look at `status` for the
job outcome. The default run finds the original receipt and one document.
`rejected` finds a failed job with no document. `unconfirmed` finds only
the reservation and returns `unknown`. The demo repeats the query, checks
the database and private record byte for byte, then removes its temporary
directory. Each run should report `recoverySubmissions: 0`.

### Reserve eligibility before the write

The fixed-identity demo supplies `recoverySubject` when pairing D. For a
switchable account use [`accountPairing`](account-pairing.md#bind-eligibility-login-and-permission-separately).
The v3 restart record scopes an opaque subject to its issuer and retains
the original v1 or v2 declaration. Both modes require an independent
identity source. Never take that identity from the saved file or a caller's request.
Start with a live caller `a`. Supply fresh paths `path` and `note` under
the owner's private directory.

```js
import { writeFile } from "node:fs/promises";
const d = await startApplication(directory, "editor", { recoverySubject: pairedSubject });
const b = await startApplication(directory, "jobs", { jobStore: { mode: "create", path } });
const authority = a.agent.resolve({ instance: b.instance });
const record = await b.bindForRestart({
  profile: "lese.delegation", schema_version: 1, caller: a.instance,
  authority, submit_task: "submit",
  recovery: { reader: d.instance, mode: "query_only", task: "recover" },
}, d.agent);
await writeFile(note, JSON.stringify(record), { flag: "wx", mode: 0o600, flush: true });
const write = b.grant(authority, "submit", a.agent);
const delivery = await a.delegate(record.origin, "document-7", write.permit);
```

The [restart schema](schemas/lese-restart-v1.schema.json) references
the [original declaration](schemas/lese-delegation-v1.schema.json) by its
schema ID. The restart record contains that declaration and the reader
subject. It carries no input, result, receipt, path or permission. B saves
the same record under the reserved intent. If saving the separate note
fails, stop before granting the write. An ordinary `bindDelegation`
reservation cannot acquire a successor after the fact.

### Pair and approve a fresh reader

On restart the owner authenticates the new reader independently. The
launcher's `readNote` checks the exact local encoding and limits the file
to 4 KiB. These storage choices are specific to this demo.

```js
const record = await readNote();
const d = await startApplication(directory, "editor", { recoverySubject: pairedSubject });
const b = await startApplication(directory, "jobs", { jobStore: { mode: "recover", path } });
const ref = d.agent.resolve({ instance: b.instance, object: record.origin.authority.object });
const handle = await b.assignRecovery(record, ref, d.agent);
// Request fresh approval for this one task and reader.
const read = b.grant(ref, record.origin.recovery.task, d.agent);
const query = await d.recover(handle, read.permit);
```

* B compares the full reservation with its original evidence. D must have
  space for the new handle. One live route on this B instance can name
  only one reader. Another copy of the same account cannot take it over.
* A new handle alone gives `permission_denied`. Revoking the read even
  after verification withholds a reply still in transit. Another grant
  allows a new query. It cannot release that earlier reply.
* The first opt-in reservation takes an exclusive SQLite lock on the
  **whole private database** until the writer closes or dies. A second
  launcher that sees `job_store_busy` stops. Multiple independent
  read-only launchers can subsequently inspect the same evidence with
  their own pairings and grants.
* Missing or malformed records, an unavailable store and conflicting
  evidence all stop recovery. Only an intact reservation with no job or
  document supports the verified `unknown` observation. Keep the outcome
  unresolved in all these cases. Never submit again on this basis.

See the [shared cases](../fixtures/discovery/delegation-cold-v1.json)
and the [process checks](acceptance/javascript.md#2026-12-20--recovery-after-all-participants-exit).

## Compare Rust and Node executors

Keep D in JavaScript and change only B. In 0.5.0, run these commands
from the repository root with Node 24.6+,
the pinned Rust toolchain and a C compiler for bundled SQLite. The
Rust-only executor path uses one binary with the VM embedded.

```sh
npm ci --prefix packages/javascript --ignore-scripts
npm ci --prefix consumer/javascript --ignore-scripts
npm run build --prefix packages/javascript
cargo fetch --locked --manifest-path consumer/rust-jobs/Cargo.toml
cargo build --locked --offline --profile lean --target-dir target --manifest-path consumer/rust-jobs/Cargo.toml
node consumer/javascript/agent/delegation-cold-demo.mjs committed rust
node consumer/javascript/agent/delegation-cold-demo.mjs rejected rust
node consumer/javascript/agent/delegation-cold-demo.mjs unconfirmed rust
node --test consumer/javascript/tests/installed-jobs.test.mjs
```

The last command checks an offline installation of the packed SDK in a
temporary directory. It copies the native B and the JS clients, leaving
out the standalone worker, GUI adapter and Node jobs implementation.
For the Node executor or full GUI participants, also
[build the standalone worker](node-agent-host.md#build-and-run).

The first executor argument chooses the writer. The optional second
one chooses the read-only B after restart. It defaults to the writer's
implementation. For example, `committed rust node` writes in Rust and
reopens in Node. `committed node rust` runs the reverse direction. In
all cases the owner calls `b.assignRecovery` and D calls `d.recover`
through the same paired route. The test harness opens a separate
connection to compare the results with the actual rows.

| Case | D reads twice | Jobs | Documents | Submissions during recovery |
| --- | --- | ---: | ---: | ---: |
| `committed` | `succeeded`, original receipt and `validated-document-7` | 1 | 1 | 0 |
| `rejected` | `failed`, own receipt and no result | 1 | 0 | 0 |
| `unconfirmed` | `unknown`, no receipt or result | 0 | 0 | 0 |

Check `evidenceAgrees` for the intent, job, receipt, result and document
comparison. Check `evidenceUnchanged` for byte-identical evidence before
and after both queries. A verified query can still report `unknown`.
Without a fresh read grant D gets `permission_denied`. The reopened B
has no `submit` task, even for a caller holding a valid read grant.

The cold restart launcher uses `outboundOnly: true` for both JS clients.
They keep independent lifetimes and publish no GUI objects. A and D
still need separate approvals. Omit this option when they also expose
their own GUI tasks.

```js
const a = await startApplication(directory, "catalog", { outboundOnly: true });
const d = await startApplication(directory, "editor", {
  outboundOnly: true, recoverySubject: pairedSubject,
});
const b = await startApplication(directory, "jobs", {
  executor: "rust", jobStore: { mode: "create", path },
});
```

Set `jobStore` to `{ mode: "memory" }` for the queued example
or `{ mode: "create", path }` and later `{ mode: "recover", path }`
for the durable cases. Paths stay with the owner. The
[native application](../consumer/rust-jobs/src/authority.rs) checks the
original reservation and the live route. It compiles the same
[Lese sources](../fixtures/application-operations/receipt-jobs.json)
as the Node executor and starts a fresh VM session per operation. After
VM authorization, each dispatch also requires a matching live reply from
the owner on its private pipe. An invalid exchange closes that pipe.
Revocation after that check can still race a commit. Reconcile the job
through D before drawing conclusions about the write.

The native executor can exit before Node reads its startup error.
During startup the launcher [retains that diagnostic](acceptance/javascript.md#2026-12-20--native-exit-before-startup-delivery)
up to EOF or the startup deadline. A late `ready` cannot publish an exited
executor. After the executor joins, exit retires its permissions immediately.
If creation reports `job_store_exists`, leave the store alone. Its existence
cannot establish the outcome of a particular job.

On restart the [VM catalog](../consumer/rust-jobs/src/programs.rs)
contains `jobs.lookup` and `jobs.observe`. Stores with a current
publication table also support a read-only `jobs.goal`. Only a
[declaration with a goal](recovery-proof.md#declare-the-proof-before-submission)
can use it. The
[store](../consumer/rust-jobs/src/store.rs) opens read-only. The private
pipe and shared SQLite layout are implementation choices for this trial.
Other hosts can retain their own transports and authoritative storage.
See the [cross-language checks](acceptance/javascript.md#2026-12-20--cross-language-job-recovery).

## Scope of the guarantee

The launcher trusts the paired adapters. The local stop signal takes effect
when the destination observes it. B owns the synchronous commit and checks
the intent against its job service. A single process pipe admits
one call at a time. This example bounds the entire serialized result
snapshot to 4,096 UTF-8 bytes. Use [snapshot pages](guarded-jobs.md#read-a-completed-report-by-snapshot-and-page) for
larger application data.

The [in-memory trial](acceptance/javascript.md#2026-12-20--delegated-job-recovery)
requires B to stay alive. Both restart variants trust the private store and
paired adapters on one machine. The first keeps the original D. The second
relies on the owner to re-establish identity and grant a fresh read. The
tests exercise process loss and a login change driven by a local test
supervisor. They do not establish power-loss durability,
provide authentication or detect a consistent replacement or rollback of
the entire store.

The local transaction covers only effects inside this database. An external
installer or service needs its own authoritative record or deduplication
mechanism. If it cannot establish the outcome, keep it unknown. All three
variants leave scheduling, retries and compensation to the application.
Expired privileges stay retired.
