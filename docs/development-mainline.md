# Selecting development work

The [0.5.0 roadmap](roadmap-0.5.0.md) prioritizes performance and reliability
on existing applications. After the five [portability goals](#portable-task-qualification)
and the [local candidate check](#performance-and-reliability), the next
three goals are cross-application experiments.
The [0.4.0 integration goals](../STATUS.md#integration-experience-for-040)
remain completed contracts in the inventory.

The ordered goals and objective are maintained in
[the mainline manifest](../project/status/milestones.json). View the current
task from the repository root after building the [status tool](../STATUS.md).

```sh
target/lean/leselang-dev tensor next
target/lean/leselang-dev tensor next --json
target/lean/leselang-dev tensor summary --priority active
target/lean/leselang-dev tensor blocked --priority active
target/lean/leselang-dev tensor inspect project/verification/release-hardening
target/lean/leselang-dev tensor inspect hosts/consumers/host-directory
target/lean/leselang-dev tensor inspect hosts/consumers/delegated-recovery
target/lean/leselang-dev tensor inspect hosts/consumers/cross-host-logging
```

## Performance and reliability

The [0.4.9 workload](acceptance/agents.md#2026-12-20--inventory-baseline-for-050)
and [worker comparison](acceptance/agents.md#2026-12-20--bounded-local-worker-output)
cover the baseline, one improvement and the replay of interrupted calls.
The [0.5.0 check](acceptance/README.md#2026-12-20--leselang-050-release-candidate)
records a clean revision, its artifact hashes, installed Consumer checks
and the older caller matrix on macOS arm64. The [measurements](acceptance/agents.md#2026-12-20--050-candidate-inventory)
retain the same grants, verifier and independent ledger checks. Keep the
0.4.3 qualification and the newer candidate results separate.

## Cross-application trials

These experiments extend the current examples. None is a prerequisite
for qualifying the existing behavior for 0.5.0.

1. **Discover and retire peers.** Put an independent native catalog and
   a browser editor in [one directory](host-directory.md). Reuse the
   [membership and interruption cases](../fixtures/discovery/v1.json).
   Check the original editor's edit and save counts, then replace it.
   Old calls must leave the replacement untouched. Select it explicitly
   and obtain fresh approval before saving once.
2. **Recover under the current login.** [Pair the reader](account-pairing.md)
   through a host-managed session provider. Deliver a delayed notification
   from the former session after switching accounts. Check both users'
   receipts and confirm that recovery submitted no new job.
3. **Trace the same workflow.** Compare [call and grant records](host-directory.md#trace-calls-and-grants)
   with logging off and on. Distinguish a missing reply from one discarded
   after cancellation. Verify the same retained writes after the grant
   owner restarts. A recorded label cannot authorize a call.

The last two trials both depend on the directory. They have no dependency
on each other. The manifest orders the work without requiring logging for
recovery. The [December 20 review](acceptance/development-tensor.md#2026-12-20--cross-application-evidence-review)
records the evidence for that order.

## Portable task qualification

```sh
target/lean/leselang-dev tensor inspect embedding/compatibility/interface-v1
target/lean/leselang-dev tensor inspect embedding/rust/interface-mapping
target/lean/leselang-dev tensor inspect hosts/conformance/direct-task-parity
target/lean/leselang-dev tensor inspect hosts/consumers/context-bound-tasks
target/lean/leselang-dev tensor inspect project/verification/portable-task-release
```

Both [TypeScript](acceptance/agents.md#2026-12-13--shared-interface-cases-and-typescript-binding)
and [Rust](acceptance/agents.md#2026-12-13--independent-rust-source-mapping)
passed the [same cases](operation-interface.md#check-a-new-binding).
The [paired run](acceptance/agents.md#2026-12-13--one-offline-caller-on-two-inventory-hosts)
used one offline caller for both endpoints. The [review board trial](acceptance/agents.md#2026-12-13--generated-review-tasks-across-visits)
kept a generated GUI task tied to one visit. The [qualification run](acceptance/portable-tasks.md)
closed the fifth goal on `e774755`. The subsequent cross-application
trials leave those qualification results intact.

## How a task is selected

For a planned goal, the
listed validation command runs the existing baseline. Add the new cases to
that group and record their results before promoting the goal to stable.

For each open goal in order, the planner considers that goal and its transitive
prerequisites. Candidates need an eligible priority and lifecycle, no explicit
blockers, all prerequisites stable at 100, valid evidence, a validation command,
a concrete artifact and acceptance criteria. Within one goal the planner ranks
ready candidates by priority, then weakest maturity, lowest progress and
coordinate. If an earlier goal has no eligible work, it can select work on a
later goal. Filtering narrows candidate selection and still checks dependencies
in the whole catalog.

A ready card includes its goal, selection reason, implementation owner and
scope, current evidence, blocking dependencies, next action, expected artifact
and acceptance criteria. A blocked valid mainline returns `no-ready-task`
with its unfinished goals. A fully closed mainline returns `complete`.
The `scope` field shows the closed and total goal counts alongside the closed
and total contract counts for the entire catalog. These counts keep their
original denominators when a filter narrows the set of candidate tasks.
Metadata drift invalidates the query and produces a nonzero exit code before
a card is published.

To admit a new goal, define the exact gap in its cell, choose a delivery
priority, connect hard prerequisites and add the coordinate in the intended
goal order. Record the actual acceptance result before closing the cell.
Closing a goal advances selection from the same manifest.
