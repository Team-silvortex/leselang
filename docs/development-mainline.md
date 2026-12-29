# Selecting development work

The [0.6.0 roadmap](roadmap-0.6.0.md) uses the [existing protocols](protocol-map.md)
to test cross-application control. The five [portability goals](#portable-task-qualification)
and the [0.5.0 candidate](#performance-and-reliability) supply the baseline.
The [0.4.0 integration goals](../STATUS.md#integration-experience-for-040)
remain completed contracts in the inventory.

The ordered goals and objective are maintained in
[the mainline manifest](../project/status/milestones.json). The
[owner restart check](acceptance/development-tensor.md#2026-12-21--tracing-across-owner-restart)
closed the ninth goal in the original list. The
[December 29 review](acceptance/development-tensor.md#2026-12-29--manual-intervention-and-candidate-scope)
added a local handback and a separate [candidate qualification](roadmap-0.6.0.md#4-qualify-the-same-candidate).
A `complete` result applies only to the ordered list at the queried revision.
Inspect the inventory from the repository root after building the
[status tool](../STATUS.md).

```sh
target/lean/leselang-dev tensor next
target/lean/leselang-dev tensor next --json
target/lean/leselang-dev tensor summary --priority active
target/lean/leselang-dev tensor blocked --priority active
target/lean/leselang-dev tensor inspect project/verification/release-hardening
target/lean/leselang-dev tensor inspect hosts/consumers/host-directory
target/lean/leselang-dev tensor inspect hosts/consumers/delegated-recovery
target/lean/leselang-dev tensor inspect hosts/consumers/cross-host-logging
target/lean/leselang-dev tensor inspect hosts/consumers/draft-handback
target/lean/leselang-dev tensor inspect project/verification/cross-application-release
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

The [article and inventory checks](acceptance/javascript.md#2026-12-21--directory-task-projection)
confirm that discovery preserves task names, inputs and read/write
declarations. The [mixed directory](acceptance/javascript.md#2026-12-21--mixed-directory)
then passed all nine interruption cases with a native Rust application
and a browser editor. The [host session check](acceptance/javascript.md#2026-12-21--host-session-recovery)
kept each receipt with the right account after a return visit. The
[owner restart trial](acceptance/javascript.md#2026-12-21--tracing-across-owner-restart)
kept outcomes and writes identical across four logging modes.
[Candidate qualification](roadmap-0.6.0.md#4-qualify-the-same-candidate)
still requires installed applications, compatible callers and cost measurements.

1. **Discover and retire peers.** Rerun the [membership and interruption cases](../fixtures/discovery/v1.json)
   in [one directory](host-directory.md#one-directory-across-runtimes) when the
   pairing or delivery path changes. Check both editors and the native
   read count. Old calls must leave the replacement untouched.
2. **Recover under the current login.** Rerun the [host session example](account-pairing.md#follow-the-host-session)
   when the owner or delivery path changes. Check both users' receipts,
   old handles, current grants and zero recovery submissions across all six
   orders of delayed notifications and delivery.
3. **Trace the same workflow.** Compare [call and grant records](host-directory.md#trace-calls-and-grants)
   with logging off and on. Distinguish a missing reply from one discarded
   after cancellation. Verify the same retained writes after the grant
   owner restarts. A recorded label cannot authorize a call.
4. **Hand back an edited draft.** After a user interrupts a save, keep
   the old route retired. Check the [new local task](host-directory.md#hand-back-only-the-remaining-work)
   against the current title, count and receipt. Include a second edit
   while saving or awaiting verification. Check the retained copy again.

The recovery and tracing trials both depend on the directory. They have no dependency
on each other. The manifest orders the work without requiring logging for
recovery. The [December 20 review](acceptance/development-tensor.md#2026-12-20--cross-application-evidence-review)
records the evidence for that order. The [0.5.0 roadmap](roadmap-0.5.0.md)
retains the earlier qualification criteria.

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

For new capabilities, start with [host feedback](../.github/ISSUE_TEMPLATE/host-feedback.md).
Identify the user task, the observed obstacle and what the application
retained. One blocked workflow can justify a fix. Keep domain rules in
the host and look for the smallest change to documentation, a binding
or the shared contract that addresses the gap.

Use the existing cell when possible. For a new goal, record the gap,
priority and prerequisites and add it to the manifest. A focused regression
can reproduce the report with synthetic data. Record a downstream retest
separately so a passing local check cannot imply the application has
confirmed the fix.
