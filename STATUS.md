# LeseLang development status

The [0.5.2 project revision](README.md#leselang) adds source ranges to
[registered Rust diagnostics](hosts/registered/README.md) and rechecks
the reader's access before delivering a report in the JavaScript Consumer.
The [editor trial](docs/acceptance/javascript.md#2026-12-29--handing-back-an-edited-draft)
resumes from a manual edit under fresh authority. The worker protocols are unchanged. See the
[upgrade guide](docs/versioning.md#upgrade-from-051-to-052) and
[candidate checks](docs/acceptance/README.md#2026-12-30--leselang-052-release-candidate).

## Planning 0.6.0

The [0.6.0 roadmap](docs/roadmap-0.6.0.md) follows a save across a native
application and a browser editor. The independent JavaScript Consumer
now preserves [article and inventory task declarations](docs/acceptance/javascript.md#2026-12-21--directory-task-projection)
using the [existing protocols](docs/protocol-map.md). The [mixed directory](docs/acceptance/javascript.md#2026-12-21--mixed-directory)
paired a Rust process, a Node service and a Chrome editor. Old calls
left replacement editors untouched. A save completed before cancellation
stayed in the original draft and its late success was discarded.
The [host session trial](docs/acceptance/javascript.md#2026-12-21--host-session-recovery)
withheld pending receipts across account switches and return visits.
The [tracing trial](docs/acceptance/javascript.md#2026-12-21--tracing-across-owner-restart)
distinguished two cancelled calls that each left one save. One adapter
ended without a reply and the other discarded a late reply. The results
and writes matched with logging off and on across a grant-owner restart.

The [local handback](docs/acceptance/javascript.md#2026-12-29--handing-back-an-edited-draft)
lets the user edit the title and grant just the remaining save and check.
The original caller stays disconnected. The [December 29 calibration](docs/acceptance/development-tensor.md#2026-12-29--manual-intervention-and-candidate-scope)
separates this Consumer evidence from the open
[0.6.0 qualification](docs/roadmap-0.6.0.md#4-qualify-the-same-candidate).

## 0.5.0 roadmap

The [0.5.0 checks](docs/roadmap-0.5.0.md) cover repeat invocations,
interruption and the data that remains in the host. Read the
[0.4.9 baseline](docs/acceptance/agents.md#2026-12-20--inventory-baseline-for-050),
[development comparison](docs/acceptance/agents.md#2026-12-20--bounded-local-worker-output)
and [candidate timings](docs/acceptance/agents.md#2026-12-20--050-candidate-inventory).
The [cross-application trials](docs/development-mainline.md#cross-application-trials)
remain separate experiments.

[Interface v1](docs/operation-interface.md) now has independent
[TypeScript](docs/acceptance/agents.md#2026-12-13--shared-interface-cases-and-typescript-binding)
and [Rust](docs/acceptance/agents.md#2026-12-13--independent-rust-source-mapping)
source mappers. Both passed the shared cases. The Rust inventory ran
without Node. Its descriptor, catalog and verified outcome matched the
Node run. A [single offline caller](docs/acceptance/agents.md#2026-12-13--one-offline-caller-on-two-inventory-hosts)
then matched results, grants and retained writes in 14 paired cases.
The [generated review task](docs/acceptance/agents.md#2026-12-13--generated-review-tasks-across-visits)
on the in-memory board refused stale writes after a return visit. After
commit, the board retained one change and the caller received no stale result.

All five original portability goals passed on the 0.4.3 codebase. The [qualification record](docs/acceptance/portable-tasks.md)
covers both installed bindings, deliberate signature changes, 0.4.0 callers
and three comparisons of binding and worker costs. Run
`sh scripts/check.sh portable-tasks` to repeat the installation checks.
The [0.5.0 candidate](docs/acceptance/README.md#2026-12-20--leselang-050-release-candidate) repeated them on the exact Release worker and packed SDK, including both 0.4.0 and 0.4.9 callers.

The 0.5.0 worker and Node SDK offer [compiled program reuse](docs/operations-host-protocol.md#reuse-the-last-compiled-program)
for consecutive scalar tasks on one endpoint. The [paired inventory trial](docs/acceptance/agents.md#2026-12-13--compiled-program-reuse)
compares this opt-in mode with recompiling every task on an existing worker.

## Integration experience for 0.4.0

The 0.4.0 integration goal is to help an application developer inspect a
worker, run a first GUI workflow and see what the application changed.
Both goals were complete at the 0.3.8 source release (`7a2cc85`), when
91 of 104 registered contracts had met their criteria. The
[0.4.0 Developer Preview](docs/acceptance/README.md#2026-12-13--leselang-040-developer-preview)
adds an installed wheel trial on CPython 3.8.20. Together with the
[Linux scalar evidence](docs/acceptance/README.md#2026-12-13--linux-scalar-consumers-on-the-preceding-revision)
this closes the two remaining Python and C/C++ checks. The inventory
at that release recorded 93 closed contracts and 11 future targets. Those counts
describe the scope of testing. They do not measure release readiness.

- **Inspect the worker.** A shell or application can query the executable's
  package version and discover the commands for GUI and scalar capabilities
  before opening a session. [Worker inspection acceptance](docs/acceptance/README.md#2026-12-07--inspecting-a-worker-before-the-first-session)
- **Run a first GUI workflow.** From one documented entry point, a new
  host integrator can discover a control, grant an action, execute it once
  and verify it by reading application state. The same example shows what
  remains after a denied grant and after a failure following a committed write.
  [Run the review button example](docs/node-agent-host.md#first-gui-workflow)

The 0.3.x benchmarks and authority, Fuel and cancellation checks below remain
regression gates for these changes.

## Performance and security on the 0.3.x line

The 0.3.5 scalar embedding snapshot reduced startup with a single short grant
from three allocations to one on macOS arm64. In two paired runs, complete
two-Effect sessions took 8.0–8.3% less time with zero arguments and
6.2–7.5% less with one. The zero-argument second poll took about 17 ns
longer on the phase timer. Its individual-call p95 stayed at 292 ns in both
runs. The independent Consumer exercised revocation between authorization,
dispatch and acceptance, and two sessions sharing one host.
[Measurements and reproduction](benchmarks/second-poll/grants.md) ·
[Grant lookup acceptance](docs/acceptance/README.md#2026-12-07--session-local-grant-lookup)

The [registered GUI benchmarks](benchmarks/README.md#registered-gui-publication)
measure worker startup, protocol exchanges, VM execution and host verification.
The [security boundaries](SECURITY.md) and [independent Consumer tests](docs/testing.md)
cover authority, cancellation, input limits and the effects a host retains after
a failure. The [acceptance archive](docs/acceptance/README.md) records which
paths and platforms have been exercised.

## Host evidence, cross-tab workflows and session logging

The [live directory](docs/host-directory.md)
binds grants to individual callers and objects. The [delegated recovery
trial](docs/acceptance/javascript.md#2026-12-20--delegated-job-recovery)
used three Node application processes. After the caller exited without
its receipt, a separately authorized reader found the original job.
The executor retained one submission. In a [second trial](docs/acceptance/javascript.md#2026-12-20--recovery-after-executor-restart)
the executor died after a local SQLite commit, before the first Effect
reply. A [read-only restart](docs/host-delegation.md#recover-after-an-executor-restart)
required a fresh grant and returned the same receipt twice with zero new
submissions. D and the pairing owner stayed alive.

In 0.4.9, an optional
[restart record](docs/host-delegation.md#recover-after-all-participants-exit)
lets the owner reserve a future reader before the write. The
[cold restart trial](docs/acceptance/javascript.md#2026-12-20--recovery-after-all-participants-exit)
starts a new directory after all original processes exit. It requires
independent pairing and a fresh read grant. The [cross-language trial](docs/acceptance/javascript.md#2026-12-20--cross-language-job-recovery)
keeps the reader in JavaScript and switches the writer and read-only
executor independently between Rust and Node. All four combinations
agreed on the job and document counts after success, rejection and loss
before submission. The trial uses a fixture identity and private local SQLite storage.

The experimental [recovery rule](docs/recovery-proof.md) lets a host
declare whether observation of a goal or evidence for one specific
request can settle the operation. In the [two-writer checks](docs/acceptance/javascript.md#2026-12-20--goal-and-per-request-recovery),
another application could reach the goal while the first request stayed
unknown or had a confirmed failure. Recovery performed zero submissions.

The [account pairing trial](docs/account-pairing.md) binds a
reader to an issuer, subject and live login. Switching accounts in the
same process withheld an already verified receipt. A new approval alone
could not recover the previous user's job. The [local checks](docs/acceptance/javascript.md#2026-12-20--account-pairing-and-late-delivery)
used a test identity source. The [host-managed variant](docs/account-pairing.md#follow-the-host-session)
checks a local application session on each notification. Delayed logins
and logouts could neither restore retired grants nor cancel current ones.
Authentication stays with the application.

The [0.4.0 preview](docs/preview-0.4.0.md) passed
[upgrade checks](docs/acceptance/README.md#2026-12-13--leselang-040-source-candidate)
with Rust, Node, C# and Python Consumers from 0.3.8. The independent Rust
Consumer also tests [concurrent recovery and grant revocation](docs/acceptance/README.md#2026-12-12--revocation-during-checkpoint-recovery).
The [independent receipt trial](docs/acceptance/README.md#2026-12-12--external-receipts-after-both-processes-exit)
exercised read-only inspection, explicit receipt selection and a separate
choice to continue or cancel after both local processes exited. The
[interrupted publication checks](docs/acceptance/README.md#2026-12-12--interrupted-local-receipt-publication)
also distinguish an incomplete local record from a published receipt
whose confirmation was lost. The [two-member trial](docs/acceptance/README.md#2026-12-12--two-application-receipts-in-one-group)
then verified both original receipts after the second confirmation was
lost. The host dispatched the successor only on explicit continuation.

The [overlapping All trial](docs/acceptance/README.md#2026-12-12--overlapping-all-requests)
kept two independent panel writes in flight. The second completed first.
The host reported both write counts, waited for the first receipt and
published both in declaration order. A [partial cancellation trial](docs/acceptance/README.md#2026-12-12--cancelling-one-outstanding-all-member)
also checked the case where the application cancels the outstanding
write. Recovery verifies the cancellation and the surviving receipt
together. If the application exits [while publishing its intent](docs/acceptance/README.md#2026-12-12--interrupted-cancellation-intent),
the delayed writer stays blocked even if the temporary file disappears.
The application confirms an unpublished intent under a current grant,
then [reconciles the cancellation](docs/acceptance/README.md#2026-12-12--interrupted-application-cancellation).
The parent waits for both outcomes. The host owns scheduling, storage
and recovery. The VM retains its explicit Effect handoffs.

In a [post-0.3.8 Consumer trial](docs/acceptance/README.md#2026-12-12--interrupted-success-receipt),
an application exited between a panel change and publication of its
success receipt. Fresh inspection reported one write and no reply for
that panel. The other receipt survived. Neither a second write nor a
false cancellation followed. The [application reconciliation trial](docs/acceptance/README.md#2026-12-12--panel-receipt-reconciliation)
then restored one missing receipt under a current grant. It required
explicit application confirmation, the independent panel record and the
other member's receipt. When [both receipts are missing](docs/acceptance/README.md#2026-12-12--two-missing-panel-receipts),
the application confirms both writes and replies, then publishes only
the selected receipt. A fresh confirmation binds the second step to the
first published ID. Both panels retain one write each. The parent still
requires separate recording and an explicit decision to continue or cancel.
In the [parent recovery trial](docs/acceptance/README.md#2026-12-12--parent-decision-after-receipt-recovery),
competing requests agreed on one terminal outcome. A committed successor
prevents cancellation from restoring the older checkpoint Fuel. Explicit
resume reuses its reply and completes the remaining computation.
The [Fuel boundary trial](docs/acceptance/README.md#2026-12-12--terminal-fuel-after-the-last-write)
found identical writes at 245 and 246 Fuel. Only the latter completed.
The group adapter verifies stored success and failure against the exact
metered result using recorded replies, without repeating a host operation.
The [report delivery trial](docs/acceptance/README.md#2026-12-12--revocation-before-report-delivery)
extends the original grant check through publication. Revoking and
regranting after verification blocks the old reader. A fresh reader
recovers the same terminal and Fuel without dispatching or rewriting
the ledger.
The [lost acknowledgement trial](docs/acceptance/README.md#2026-12-12--lost-acknowledgement-after-report-publication)
also covers a reader exiting after publication. Each launch has a
separate report. The caller checks the original execution and request
even if a PID is reused or the active application changes.
In the [report cleanup trial](docs/acceptance/README.md#2026-12-12--reclaiming-acknowledged-reports),
two callers acknowledged 32 reads. Cleanup released 256 KiB of allocated
file blocks and preserved both unacknowledged requests. Reopening after
interruption retained the original Fuel and dispatch history.

LeseLang gives Rust, Node and C#
hosts a shared contract for explicit interruptions and opt-in receipt
verification. In [six cross-host cases](docs/acceptance/agents.md#2026-12-12--cross-host-operation-evidence),
the Consumers rejected a previous job's result and reconciled an interrupted
save under fresh read authority.

The browser Consumer runs a catalog-driven
workflow across two explicitly authorized browser tabs. Its session logs
correlate agent verification with VM Effect boundaries across hosts.
The host selects the severity and storage. [Browser acceptance](docs/acceptance/javascript.md#2026-12-02--explicit-grants-across-independent-tabs) ·
[Session logging](docs/session-logging.md) · [Logging benchmarks](benchmarks/session-log.md)

## Development tensor

The versioned [development tensor](project/status/catalog.json) is the
authoritative inventory of current capability status. Each coordinate has
an owner, a scoped contract, prerequisites, evidence and an acceptance gate.
Use `summary` for closure counts across the registered contracts and modules.
`next` selects the next ready task and reports how many ordered goals have
closed. The [December 20 review](docs/acceptance/development-tensor.md#2026-12-20--cross-application-evidence-review)
separates Rust Consumer reconciliation from the proposed whole-session
VM contract. It also distinguishes a successful two-host handoff from
membership and replacement in a shared directory. The
[Windows x64 run](docs/acceptance/agents.md#2026-12-03--windows-x64-worker-interruption-and-session-logs)
still covers its original worker interruption and C# session logging cases.
Historical runs retain their dates and platform boundaries in the
[acceptance archive](docs/acceptance/README.md).

Build the independent tool from the repository root. After the initial fetch,
validation and queries work offline.

```sh
cargo fetch --locked --manifest-path tools/leselang-dev/Cargo.toml
sh scripts/check.sh tensor
target/lean/leselang-dev tensor summary
target/lean/leselang-dev tensor summary --priority active
target/lean/leselang-dev tensor tree --architecture runtime
target/lean/leselang-dev tensor list --module leselang-syntax --status stable
target/lean/leselang-dev tensor weakest --priority active
target/lean/leselang-dev tensor blocked
target/lean/leselang-dev tensor inspect hosts/consumers/checkpoint-reconciliation
target/lean/leselang-dev tensor inspect runtime/leselang-vm/durable-runtime
target/lean/leselang-dev tensor next --json
```

All commands support `--json` and exact `--architecture`, `--module`,
`--function`, `--status` and `--priority` filters. Use `--root PATH` when
running outside the repository. JSON responses carry schema version 1.
Exit codes are 0 for a valid query, 1 for invalid data or a missing coordinate
and 2 for invalid usage.

Read the [tensor protocol](docs/development-tensor.md) for field and evidence
semantics and the [mainline guide](docs/development-mainline.md) for task selection.
