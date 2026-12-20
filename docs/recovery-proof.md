# Choose what a recovery query can prove

Two people can publish the same edition of a manual. Seeing edition 2 in
staging answers “Is the requested edition live?” The publisher may still
have no evidence that *my request* ran. Choose the question before granting
the write.

| Question | Declare | Evidence that settles it |
| --- | --- | --- |
| Is this target in the desired state now? | `goal_state` | The paired application observes the reserved target, environment and postcondition together at one revision. Any actor could have produced that state. |
| Did this particular request succeed or fail? | `per_request` | The authority links the original intent to its own outcome and checks the actual business effect. A matching current state alone leaves this unresolved. |

Use `goal_state` to ensure a version is active. Use `per_request` when
the individual action matters, such as recording a particular payment.
An application making an exactly-once claim must also establish how it
deduplicates that action. Neither rule authorizes replay or compensation.

When several requests contribute to one report, the application can
[check each row against its original request](batch-evidence.md#attribute-each-row-to-a-request).
That read-only comparison uses independent owner records and leaves
both recovery rules unchanged.

This is an opt-in [delegation](host-delegation.md) experiment in the
development checkout after `v0.4.8`. It reuses the existing VM, worker and
SDK. The v1 delegation and restart formats still work without a proof rule.

## Try a lost reply and a second writer

Follow the [Rust executor setup](host-delegation.md#compare-rust-and-node-executors).
With the native executable built, run these commands from the repository
root. JavaScript runs the caller A and the reader D in separate processes.
Rust runs the writer B and its read-only replacement.

```sh
node consumer/javascript/agent/delegation-cold-demo.mjs other_completed rust rust goal_state
node consumer/javascript/agent/delegation-cold-demo.mjs other_completed rust rust per_request
node consumer/javascript/agent/delegation-cold-demo.mjs lost_reply rust rust per_request
```

Each command starts a fresh trial. In `other_completed`, A leaves before
B enters its write handler. X publishes edition 2 with a different pairing,
intent and grant. In `lost_reply`, B commits A's publication and dies
before delivering the first Effect reply. The supervisor waits for all
original applications and the launcher to exit. A new owner pairs a new
D, opens B read-only and tries a query without a grant. D then gets a
fresh read grant and queries twice.

| Case | A's request (`status` in the demo) | Current goal | `goal_state` conclusion | `per_request` conclusion |
| --- | --- | --- | --- | --- |
| `lost_reply` | `succeeded` | `met` | `goal_met` | `request_succeeded` |
| `other_completed` | `unknown` | `met` | `goal_met` | `unresolved` |
| `other_after_failure` | `failed` | `met` | `goal_met` | `request_failed` |
| `same_goal_twice` | `succeeded` | `met` | `goal_met` | `request_succeeded` |
| `superseded` | `succeeded` | `not_met` | `goal_not_met` | `request_succeeded` |
| `other_environment` or `other_target` | `unknown` | `unknown` | `unresolved` | `unresolved` |
| `reservation_only` | `unknown` | `unknown` | `unresolved` | `unresolved` |

Check `delivery`, `query` and `status` separately. A's first delivery stays
`unconfirmed`. A `verified` query can report `unknown`, with a null
receipt and result. In `other_completed` the counters show 0 calls to
A's submit handler, 1 for X and 0 during recovery. In `same_goal_twice`,
two distinct writes produced identical results. D still gets only A's
receipt. The harness checks actual rows (`evidenceAgrees`) and compares
the note and database bytes across both reads (`evidenceUnchanged`).

The two executor arguments select the original writer and the reopened
reader service. Either can be `node` after you
[build the standalone worker](node-agent-host.md#build-and-run).
The [shared cases](../fixtures/discovery/delegation-v2.json) drive all
four combinations.

## Declare the proof before submission

The [delegation v2 schema](schemas/lese-delegation-v2.schema.json)
requires `recovery.proof`. The [restart v2 record](schemas/lese-restart-v2.schema.json)
retains the exact declaration and an eligible reader subject. A and D
cannot change the rule, target or environment at query time. The [proof
schema](schemas/lese-recovery-v1.schema.json) defines both the declaration
and the report under `$defs.report`. Load the [v1 delegation schema](schemas/lese-delegation-v1.schema.json)
as well to resolve the shared identifier and object reference definitions.

```json
{
  "basis": "goal_state",
  "goal": {
    "target": "manual",
    "environment": "staging",
    "postcondition": "edition-2"
  }
}
```

The host defines what these opaque identifiers mean. The postcondition
names an application check. In this example the submitted value is the
edition ID. Keep private document contents out of the declaration. For
`per_request` you can include the same goal as context or omit it to skip
the state read entirely. A reservation lets a successor find the intent
even when the first receipt never arrives. It conveys neither a grant nor
a result.

1. B accepts and records the declaration. The pairing owner saves the
   [restart record](host-delegation.md#recover-after-all-participants-exit)
   before granting submission. In this example a successful submission
   records an immutable document, a job receipt and the current edition
   in one SQLite transaction. A rejected empty document leaves a failed
   job and no publication.
2. D obtains a fresh, scoped `recover` grant. Its query takes no arguments.
   B runs `jobs.lookup` for the reserved intent, `jobs.goal` only for a
   declared goal and `jobs.observe` only when lookup found A's own receipt.
   Each is a separate [read-only Lese program](../fixtures/application-operations/receipt-jobs.json)
   under `jobs.read`. The reopened endpoint has no submit task.
3. B compares the reservation, job, application write and any goal revision
   against one final snapshot. An absent target yields `unknown`. A change
   away and back at a later revision, contradictory evidence or an
   unavailable store withholds the report. A fresh grant cannot release a
   response already revoked in transit.
4. D checks the returned proof against the declaration. Inspect
   `observation.status` for the request and `proof.conclusion` for the
   chosen question. `goal_not_met` describes one observation in time. The
   application or agent decides whether to stop, ask a person or request
   another observation. No branch schedules a write.

The [Rust authority](../consumer/rust-jobs/src/authority.rs) and
[Node authority](../consumer/javascript/agent/delegation/jobs.mjs)
establish business facts in their own stores. The
[JavaScript reader](../consumer/javascript/agent/delegation/contract.mjs)
checks the rule and conclusion. The [application adapter](../consumer/javascript/agent/delegation/process.mjs)
also checks that a successful document result matches the original
edition, even after a later replacement. It relies on the paired
authority for the underlying business facts.
The basic example uses a fixed identity and local SQLite. The
[account switch trial](account-pairing.md) repeats both proof rules with
an independent local identity source. The reader must still be eligible
when the reply arrives, even when B has validated the proof. These
experiments cannot establish
external installation, payment or power-loss guarantees. See the
[acceptance record](acceptance/javascript.md#2026-12-20--goal-and-per-request-recovery)
for the exact interruption points and retained effects.
