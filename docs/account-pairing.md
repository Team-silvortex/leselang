# Keep a delayed read with the right account

A submits one job to B. D has permission to read the result. B has
already verified the receipt when a different user signs in to D.
**Who may receive it?** The read belonged to the previous login. D
discards the reply, even if the original user returns before delivery.

This opt-in [Consumer experiment](host-delegation.md) uses the 0.5.0
protocols. The [directory](host-directory.md) and application adapters
enforce it. The host session example below is in the development checkout.
The VM, worker protocol and released SDK have no login dependency.

## Follow the host session

Build the [Rust executor](host-delegation.md#compare-rust-and-node-executors).
The default runs with the JavaScript reader and an embedded Rust VM. The
second command also needs the [Node worker](node-agent-host.md#build-and-run).

```sh
node consumer/javascript/agent/delegation-cold-demo.mjs --host-sessions
node consumer/javascript/agent/delegation-cold-demo.mjs --host-sessions same_goal_twice rust node per_request
```

The [local application](../consumer/javascript/agent/delegation/local-sessions.mjs)
creates two profiles before submitting anything. Only their opaque issuer
and subjects survive in its private profile store. Each launcher establishes
its own live session. No test supervisor supplies identities. In the first
run one account loses a reply after commit. The other has a reservation
for the same goal and no write grant. Its own request remains `unknown`.
In the second run both submit once, with identical content and distinct
receipts. Check the intent and receipt even when the results match.

For each run the demo reopens the same store six times. The reader
switches from the first user to the second and back. It receives old
login and logout notifications and a deferred result in all six orders.
It tries the first login's update both while the other user is present
and after the first user has returned. It also tries the second user's
update after the return. Expect 18 blocked updates, six cancelled reads,
12 refusals to assign the wrong user and zero recovery submissions.
The [acceptance record](acceptance/javascript.md#2026-12-21--host-session-recovery)
explains which processes and data were checked.

### Connect an existing session manager

Use the host's trusted local session snapshot. Each login gets a fresh
`AbortSignal`, including another login by the same subject. The host must
abort it synchronously when authority ends, even if notifications arrive
later. The signal identifies one login in memory. Never serialize it.

```js
import { createAccountPairing } from "./directory/directory.mjs";

const accounts = createAccountPairing({ sessions: {
  current() {
    const login = app.currentLogin();
    if (!login) return null;
    const { issuer, subject, signal } = login;
    return { principal: { issuer, subject }, signal };
  },
  subscribe(refresh) {
    app.on("sessionChanged", refresh);
    return () => app.off("sessionChanged", refresh);
  },
} });
// Pass accounts.pairing to D as accountPairing. On shutdown call accounts.close().
```

The adapter subscribes and reads the current snapshot. Notifications only
trigger another read. Their payloads cannot install or end a login.
Repeated snapshots of the same live login leave its grant alone. A missing
or inconsistent identity, an ended lifetime or an unavailable source
retires the pairing's existing authority. A retired signal cannot return.
Closing the pairing detaches the subscription and ignores queued callbacks.
The directory checks the host signal on both ends before invoking a
handler. This also covers an application logout listener that runs before
the pairing receives its own abort notification.

On every change clear visible account data. Reassign the job and request
fresh read approval under the new login. If the UI queues a verified
result, capture the login and grant signals **before** the read. Check
both again in the synchronous update that publishes the result.
See `prepareDisplay` in the [local application](../consumer/javascript/agent/delegation/local-sessions.mjs).

## Try the switch

Follow the [Rust executor setup](host-delegation.md#compare-rust-and-node-executors).
Run from the repository root. The default uses a Rust writer and read-only
Rust replacement with the VM embedded. D is a JavaScript process.

```sh
node consumer/javascript/agent/delegation-cold-demo.mjs --account-switch
```

The test supervisor creates two opaque accounts before launching any
applications. It supplies the selected identity over a private local pipe
to each launcher. The first launcher reserves an intent, submits one write
and loses the reply. All original participants exit. The second launcher
starts with the wrong account, then pairs the original user and approves a
read. It pauses D after verification, changes accounts in that same process
and signs the original user back in before releasing the old reply.

| Field in the report | Expected observation |
| --- | --- |
| `accountSwitch.initialMismatch` and `wrongAccount` | `restart_not_eligible`, even with the saved record |
| `sameReader` and `verifiedBeforeSwitch` inside `accountSwitch` | Both true. The process was alive and had already received the observation. |
| `accountSwitch.oldGrantRevoked` | True, with no manual revoke call |
| `accountSwitch.lateReply` | `cancelled` with `account_changed` and `possiblePartialEffects: false`. No receipt, observation, result or proof. |
| `accountSwitch.oldHandle` and `oldApproval` | `not_found` with a fresh grant, `permission_denied` on a fresh handle |
| `sameReceipt` and `evidenceUnchanged` | Both true after new assignment and approval. The job and saved reservation did not change. |
| `originalSubmissions` and `recoverySubmissions` | One and zero. Cancelling D's read left A's earlier write intact. |

To see another writer reach the goal, also build the
[Node worker](node-agent-host.md#build-and-run). These calls keep the
account checks identical and change the [proof required](recovery-proof.md).
The first reports `goal_met`. The second reports `unresolved`. Both keep
the original request `unknown`.

```sh
node consumer/javascript/agent/delegation-cold-demo.mjs --account-switch other_completed rust node goal_state
node consumer/javascript/agent/delegation-cold-demo.mjs --account-switch other_completed rust node per_request
```

## Bind eligibility, login and permission separately

1. **Eligibility survives restart.** The private
   [v3 restart record](schemas/lese-restart-v3.schema.json) wraps a v1 or
   v2 delegation. Its `reader_subject` contains only `issuer` and `subject`.
   Each is a case-sensitive opaque identifier of 1–64 ASCII letters, digits,
   underscores or hyphens. Both must match the independently established
   reader. A matching name, subject under another issuer, application ID or
   copy of the note cannot establish a login.
2. **A login lasts until the owner replaces or ends it.** In manual mode every `signIn`,
   including one with identical values, creates a new lifetime. `signOut`
   ends it. The owner should report actual login transitions, keep them
   ordered and sign out when it loses confidence in the session. No live
   lifetime goes into the restart record.
3. **A grant belongs to a particular live call route.** Assigning a reader
   gives it a handle. The owner must separately approve `recover`. A change
   at either paired endpoint retires grants for that login. It leaves
   unrelated grants alone. A fresh grant cannot release an older reply.

The following snippets use the [example owner](../consumer/javascript/agent/directory/process.mjs).
Keep the sign-in controls private. Supply `authenticatedIdentity` from the
host's own trusted session. Publish only the opaque pairing to the adapter.

```js
import { createAccountPairing, createHostDirectory } from "./directory/directory.mjs";
import { startApplication } from "./directory/process.mjs";

const directory = createHostDirectory();
const accounts = createAccountPairing();
accounts.signIn(authenticatedIdentity);
const d = await startApplication(directory, "editor", {
  accountPairing: accounts.pairing, outboundOnly: true,
});
```

At submission, use this D in the [reservation step](host-delegation.md#reserve-eligibility-before-the-write).
`b.bindForRestart(declaration, d.agent)` takes the identity from the
pairing. Persist the returned record privately before granting the write.
On restart, create a new pairing from a fresh host login and start B with
the same store in `recover` mode. Load the private reservation as `record`.

```js
const ref = d.agent.resolve({ instance: b.instance, object: record.origin.authority.object });
const handle = await b.assignRecovery(record, ref, d.agent);
// After the owner independently approves this read
const approval = b.grant(ref, "recover", d.agent);
const pending = d.recover(handle, approval.permit);

// The host reports a user change while the read is pending.
accounts.signIn(nextAuthenticatedIdentity);
const delivery = await pending;
```

D retires the pending read immediately. Its private pipe discards buffered
data and drains the old request ID. A still-running B retains its physical
slot, so a separate read can report `busy` until the original work settles.
When the eligible user returns, repeat assignment and approval on the
read-only B. The application chooses whether to query again. The adapter
never retries or compensates a write.

The read-only cancellation flag describes D's query only. A's original
submission can still have partial effects. The generic directory also
remains conservative about interrupted calls. A grant or a verified
dispatch in a log cannot prove that D accepted a result.

## Host responsibilities

The [supervisor](../consumer/javascript/agent/delegation/account-trial.mjs)
and local profiles simulate trusted logins. Production authentication, independent validation of
the issuer, tenant scoping and timely notifications belong to the host.
Use opaque identifiers that the issuer will never reassign. Protect the
private note and store. Keep credentials out of the directory, logs and
job data. The fixed `recoverySubject` mode remains available for the v1
and v2 fixtures. It cannot stand in for a v3 account pairing.

The adapter can withhold a pending reply only after it learns about a
transition. Clear already displayed results, pending UI updates and
account-specific application data when switching users. Check the current
session again at any later UI commit. A process-local grant cannot retract
data already delivered to an application.

See the [shared cases](../fixtures/discovery/delegation-account-v1.json),
[interruption tests](../consumer/javascript/tests/delegation-account.test.mjs)
and [local acceptance record](acceptance/javascript.md#2026-12-20--account-pairing-and-late-delivery).
