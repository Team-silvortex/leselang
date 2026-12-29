# Development tensor acceptance

On 2026-11-27 the v1 catalog and the standalone `leselang-dev` 0.1.0
tool were exercised on macOS arm64 with Rust 1.98.0. The local working
tree was based on `326c98969dc507ec55afdf14ba8a807eacb7f740` and included
uncommitted language and host changes. The SHA-256 of the catalog file inventory
was `a57a5b341023e6c06cef63a2695c84ea838435de8e6ea5b592ff2e5258930c6f`.
The hash input is one UTF-8 line per JSON file under `project/status/`, sorted
by repository-relative path, containing the lowercase file SHA-256, two spaces,
the path and LF.

`sh scripts/check.sh tensor` passed formatting, eight validator tests,
seven CLI integration tests and strict Clippy. Its native validator accepted
eight domains, 37 owned modules and 90 coordinates. Independent tree traversal
reproduced the portfolio and delivery aggregates. The five deferred system
integration cells had zero delivery weight. The evidence inventory contained
262 references and zero benchmark references. A repeated source anchor was
identified during calibration and replaced with a unique identity.

`tensor next --json` produced a ready card for
`hosts/conformance/shared-failure-vectors`. The expected artifact was a shared
denial and partial-write fixture with assertions in the three independent
Consumers. Test fixtures also exercised blocked and complete mainlines, drift
outside active filters and a genuinely isolated capability with a recorded
reason. Cargo resolved separate workspace graphs for the tool and language VM.

The existing language suite passed 2,413 tests and the separate Rust Consumer
group passed 850. The AppKit, macOS AX, JavaScript, registered worker, portable
Tauri, Node Consumer, .NET Consumer and smoke groups passed. The initial Tauri
desktop run encountered a sandbox refusal to bind its loopback HTTP fixtures.
The complete desktop group passed with local loopback access. Smoke generated
offline plans. This run used the noninteractive host checks, and historical
GUI and Windows receipts retain their own platform and revision.

For current results and reproduction commands, query the [development tensor](../../STATUS.md).

## 2026-11-27 — interpreting closure after the first mainline goal

After the three Consumers passed the shared failure vectors, the mainline had
one closed goal out of one. The same checkout contained 79 closed contracts
out of 90. In 27 of the 37 registered modules, every registered contract was
closed. The unfiltered portfolio mean was 88. The priority-weighted delivery
mean was 99 across 80 eligible contracts, with ten deferred targets carrying
zero weight.

The CLI regression covered a completed mainline with an open deferred
contract, an empty selection, and filters that selected only part of a module.
Module closure counts follow the matches in a summary. Task selection reports
the full mainline and catalog populations even under a filter.

## 2026-11-27 — turning a replay observation into the next task

All three Consumers could look up a receipt in a fresh session after a lost
write reply. All three also applied an ordinary write twice when the caller
resubmitted the same key. The [loss experiment](agents.md#2026-11-27--losing-a-write-request-or-its-successful-reply)
records both observations.

We added `hosts/conformance/write-reconciliation` as the second ordered goal.
Its reviewed status is `usable` at 50. Receipt lookup has three-Consumer
evidence. Safe resubmission for an operation offering same-key replay is
the outstanding part of the contract. After the catalog change, `tensor next`
selected that coordinate with no blocked prerequisites. It reported one
closed goal out of two and 79 closed contracts out of 91.

The [same-key retry run](agents.md#2026-11-27--same-key-retry-after-an-interrupted-write)
subsequently met the outstanding criterion. Rust, Node and C# each committed
once across the interrupted attempt and its retry. After a second key changed
the balance, the original key still returned its own receipt. The coordinate
moved to `stable` at 100 for settled writes in the same live application.
`tensor next` reported two closed goals out of two and 80 closed contracts
out of 91.

## 2026-12-03 — Worker interruption evidence

This review used the working tree based on `c235f943a17c3203ae8cdf46db956ab19d25aacf`,
including the uncommitted worker fixes. The registered source baseline was
still `0.2.5` at `642cbc3`. The audit compared all eight architecture shards
with their owners, test commands, prerequisites and dated receipts.
The inventory SHA-256, using the file-list method above, was
`419b35637b0adb1777214570810e9aafbea8eb846a3d82217d688314cf7427cd`.

| Scope | Before review | After review |
| --- | ---: | ---: |
| Closed contracts | 87 / 100 | 86 / 100 |
| Modules with all registered contracts closed | 28 / 39 | 27 / 39 |
| Closed ordered goals | 2 / 2 | 2 / 3 |
| Mean progress across all contracts | 88 | 88 |
| Priority-weighted delivery progress | 97 across 90 cells | 98 across 89 cells |

The weighted figure rose because the proposed Nuis Consumer moved from
active to deferred priority. Its progress remains zero. Windows worker
progress moved from 100 to 67 on an expanded, three-part gate. The earlier
Windows x64 CI receipt covers the original worker baseline. The four current
commit-boundary cases have a macOS reference run. A Windows x64 run on a
revision containing the interruption and inherited-pipe tests is still due.
The planner selected `hosts/dotnet/windows-worker` with all prerequisites
closed. [Original Windows run](agents.md#2026-11-27--native-windows-worker-and-c-consumer) ·
[Four interruption cases](agents.md#2026-12-03--worker-exit-and-late-completion-during-a-ledger-write)

On macOS 27.0.1 arm64, `sh scripts/check.sh tensor` passed its eight validator
tests, seven CLI tests and strict Clippy check. A separate traversal of the
shards reproduced the aggregate values and the CLI selected the expected
third goal. The Rust, Node and C# records matched all four fixture rows;
the registered GUI comparison matched all 15 cases. Python, C and C++
matched the five scalar cases. The checks also exercised the named-source
fixtures, direct and routed agent guards, and browser Wasm.

### Windows follow-up on the same day

The native Windows x64 job on `8a70d110c88c0c802affc880caba1f6b5095ecdf`
closed the worker interruption gate. The same Consumer checked all three
log thresholds and compared both application state and Fuel after a
subscriber threw. With both receipts recorded, the tensor validated 100
contracts, of which 88 were closed. The planner reported all three ordered
goals complete. [Windows run and measured outcomes](agents.md#2026-12-03--windows-x64-worker-interruption-and-session-logs)

## 2026-12-03 — Documentation link check

On macOS 27.0.1 arm64 with Python 3.14.3, `sh scripts/check.sh docs` checked
201 local links in the documentation index and all six Markdown files under
`docs/acceptance/`. All targets resolved, including 26 heading fragments.
The working tree was based on `c235f943a17c3203ae8cdf46db956ab19d25aacf`.
The SHA-256 of `scripts/check-doc-links.py` was
`722c599eaf6c2ef1a0019ec3869ef45730c5e3bb7e7489bd53a23874e9ff4e1e`.

All seven CLI regression tests passed offline. In one fixture, the
index and a nested acceptance record both linked to an existing Lese
program. After the test removed it, the checker exited with an error and
identified both references at `docs/README.md:3` and
`docs/acceptance/2026/draft.md:2`. In another fixture, renaming the second
of two identical headings invalidated the numbered fragment while its
Markdown file still existed.

## 2026-12-20 — Cross-application evidence review

This review used `leselang-dev` 0.4.8 on macOS 27.0.1 arm64, Rust 1.98.0,
Node 24.6.0 and Chrome 159.0.8154.112. The working tree was based on
`cc17aefc92dea71dd19eb8b8a89d223f529f2a10` and included the
[unreleased account pairing trial](javascript.md#2026-12-20--account-pairing-and-late-delivery).
The registered 0.4.8 source and the five [portable task goals](../roadmap-0.5.0.md)
keep their original scope.

### What the measurements cover

For this pass, each reviewed open Consumer contract received one count
per fully demonstrated acceptance criterion. The estimate is the whole
number percentage rounded down. An observation on only one required
transport gives no credit for a mixed run. These counts measure the scope
covered by evidence. They do not estimate the effort left or change the
v1 aggregation rules.

* **Directory** moved from 70 to 83. Five of six checks have evidence.
  [Discovery and replacement](javascript.md#2026-12-20--dynamic-host-discovery)
  ran on Node and offline documents. [Outbound pairing](javascript.md#2026-12-20--cross-language-job-recovery)
  and [login retirement](javascript.md#2026-12-20--account-pairing-and-late-delivery)
  ran on local processes. The [Rust queue and TypeScript editor](javascript.md#2026-12-13--native-rust-queue-and-typescript-editor)
  demonstrated a handoff. A mixed directory still needs the same
  membership changes, interruption points and retained edit/save counts.
* **Delegated recovery** moved from 75 to 88. Eight of nine checks have
  evidence. The [cold restart](javascript.md#2026-12-20--recovery-after-all-participants-exit)
  and [proof comparison](javascript.md#2026-12-20--goal-and-per-request-recovery)
  preserved the original intent and write counts. A separate local
  supervisor supplied identities in the switch trial. A host-managed
  provider still needs to deliver older session notifications after a
  replacement login without reviving or retiring the wrong permission.
* **Cross-host logging** moved from 70 to 75. Three of four checks have
  evidence. [Call tracing](javascript.md#2026-12-20--cross-host-call-logging)
  covered grants, bounded delivery and observer failures. The
  [native executor tests](../../consumer/javascript/tests/delegation.test.mjs)
  also correlated a discarded reply and an independent reader's sessions.
  Tracing needs a paired comparison in the shared native and browser
  directory, including loss and retirement across a grant-owner restart.

### Host and VM ownership

The Rust [checkpoint experiment](../architecture.md#restarting-after-a-child-write)
belongs to `hosts/consumers/checkpoint-reconciliation`. The sixteen
original criteria, 64 Consumer test references, 16 guide references and
15 dated receipts moved together. All 64 named tests ran successfully
in the Rust Consumer group. A killed process during
[report cleanup](README.md#2026-12-12--reclaiming-acknowledged-reports)
demonstrated recovery after exit. A filesystem error at the same point
still needs its own check. That leaves 16 of 17 criteria supported
(94). This follow-up remains deferred.

The public whole-session VM target stays at zero. The local checkpoint
and continuation APIs keep their existing, separately tested contracts.
The host owns the private files, cancellation decisions and settlement
of external effects. No test of this cooperating local process model
establishes a platform identity service or a production durable VM.

### Selection and independent checks

Before review the selector returned `complete` for the five portable task
goals. Those same goals occupy the first five positions of the revised
[mainline](../../project/status/milestones.json). With the three trials
admitted it returned `ready` for `hosts/consumers/host-directory`, with
five of eight goals closed. The active `weakest` query ranked logging
first. Both logging and delegated recovery require the directory, so
neither can precede it. The active filter preserved the selected card.
A runtime-only filter returned `no-ready-task` with the global scope intact.

In a disposable copy, marking the directory complete selected recovery.
Blocking recovery then selected logging. Marking all eight goals complete
returned `complete`. Breaking an evidence anchor in the deferred host
experiment invalidated even an active-only query. These simulated
transitions left the working inventory and all actual estimates intact.

The three cross-application estimates averaged 71 before review and 82
after review, using integer division on the same three coordinates.
The original active filter also included the closed worker inspection
contract and therefore reported 78 across four cells. The worker's
command and installed-Consumer checks passed again. Its priority moved
to maintenance.

An independent traversal reproduced all 163 hierarchy nodes before and
164 after, including weighted scores, module closure and blocked
dependencies. The same 99 contracts stayed closed. The inventory grew
from 113 to 114 as host reconciliation acquired its own coordinate.
Thirty of 41 modules had all registered contracts closed. The portfolio
mean remained 89 and weighted delivery remained 98 over 102 eligible
contracts. Of these, 99 are closed maintenance contracts. The active
filter provides a more useful view of the three open delivery goals.

All 801 earlier evidence references survived. Including the
[batch observation and attribution cases](javascript.md#2026-12-20--batch-observations-and-result-sources),
the revised inventory contained 826 references to 787 distinct evidence
identities in 365 files. The new examples illustrate existing verification
and scalar operation contracts. They add no delivery credit to the three
cross-application trials. A check of literal anchors confirmed each
identity. The
[inventory digest procedure](#development-tensor-acceptance) yielded
`c4a325feb114de573b9d6d523542317630caac716b2ec8e185f0c7f0101a92c6`
before and
`fb92e0d44304bdf115a5205827c9e29ea5fcc426bcef0ec62abe356b8c7caf98`
after review.

The local tensor check passed nine validator and seven CLI tests,
formatting and strict Clippy. The language, Rust Consumer and registered
groups passed 2,437, 1,110 and 91 tests respectively. The latter two
each excluded one opt-in benchmark. The Node Consumer passed 769 main
tests before the batch examples and 791 after them, plus 23 and 51 tooling
checks in both runs. Browser Wasm passed two launcher
and 58 transport checks followed by live Chrome acceptance. The short
directory log probe ran six samples per mode. Off, info and debug each
retained six saves, with 0, 14 and 76 call records per workflow. This
sample establishes observer behavior only. Historical platform and CI
receipts retain their original revisions.

### Recheck the reviewed scope

With the [local prerequisites](../testing.md) in place, run the groups
sequentially from the repository root.

```sh
sh scripts/check.sh language
sh scripts/check.sh consumer
sh scripts/check.sh registered
sh scripts/check.sh node-consumer
sh scripts/check.sh browser-wasm
node benchmarks/directory-log.mjs --warmup 0 --samples 6
sh scripts/check.sh tensor
target/lean/leselang-dev tensor summary --json
target/lean/leselang-dev tensor tree --json
target/lean/leselang-dev tensor summary --priority active
target/lean/leselang-dev tensor weakest --priority active
target/lean/leselang-dev tensor blocked --priority active
target/lean/leselang-dev tensor next --json
```

## 2026-12-20 — Performance and reliability for 0.5.0

With `leselang-dev` 0.4.9 on macOS arm64, the original selection on
`a092a96` was `hosts/consumers/host-directory`. The working tree added
`project/verification/release-hardening` after the five completed
portability goals and ahead of the three cross-application trials.
The default and active-only queries selected the new goal without
blocked prerequisites. Filtering to hosts still selected the directory.
Five of nine goals and 99 of 115 registered contracts were closed.

One of the four [candidate checks](../roadmap-0.5.0.md#performance-and-reliability-before-050)
has evidence, the [0.4.9 baseline](agents.md#2026-12-20--inventory-baseline-for-050).
This accounts for the new cell's 25 points. A before-and-after improvement,
interruption tests on the changed builds and qualification of the exact
candidate remain open. All previous estimates and the 0.4.9 pin are unchanged.

## 2026-12-20 — Local worker comparison and interruption replay

The [worker comparison](agents.md#2026-12-20--bounded-local-worker-output)
adds evidence for two more checks on macOS arm64. Two sets of reversed
trials measured the same generated tasks. Both workers passed 176 tests
each, with matching interruption and operation evidence. Only
`project/verification/release-hardening` moves from 25 to 75. That figure
counts three of four checks for this goal. Five of nine goals and 99 of
115 contracts remain closed. The task stays active until one clean build
has its own installation, compatibility and platform record.

## 2026-12-20 — Shared examples and test ownership

Working tree based on `a092a96`, macOS 27.0.1 arm64, Node 24.6.0 and
Python 3.14.3. The [workspace check](../../consumer/tests/repository_boundary.rs)
first reported two sources for `embedded_counter`. It passed once both
manifests built the same three [VM examples](../../crates/leselang-vm/examples/).
The counter returned 42 from two calls in both builds. The protocol example
retained one submission and two observations for each host.

An offline build in a temporary copy of the sources started with cached
Cargo dependencies and an empty `target/`. Both workspaces produced
identical stdout for each of the three examples. The freshly built CLI
ran seven invocations across the six programs. Sharing the example sources
removed 37,519 bytes. The 24 test targets and their shared bodies went from
1,050,352 to 556,758 bytes. These counts cover uncompressed source files.

After sharing twelve [Rust test bodies](../../fixtures/rust/README.md), comparison
of test names retained the original 2,437 language tests and 1,024 main
Consumer tests. The language workspace also ran 14 cases previously checked
only by the Consumer. The new workspace check brought the latter to 1,025.
The full `language` and `consumer` groups passed 2,451 and 1,111 tests
respectively. The Consumer group leaves its build-time benchmark probe ignored.

All 791 named Node Consumer tests passed from [their new directory](../../consumer/javascript/tests/).
With the unmodified 0.4.0 caller, each pairing of the 0.4.0 and 0.4.9 SDKs
and workers passed 84 tests. Installed portable tasks, registered GUI cases
and operation evidence checks also passed.

The [guide tests](../../scripts/tests/test_doc_links.py) initially missed both
a deleted example referenced by component guides and a new CLI program absent
from the example guide. They now detect both. An extra temporary program
also passed unnoticed by the original [CLI output check](../../crates/leselang-vm/tests/cli.rs).
The same probe now fails with the uncovered filename. After removing it,
all [six CLI programs](../../examples/README.md) produced the documented
results. Without `stdio`, the two-Effect invocation
returned status 1 with `LSC0001` and empty stdout. This maintenance pass
changed no contract scores or release milestones.

Reproduce the focused checks from the repository root with the locked
dependencies already available.

```sh
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml \
  --test repository_boundary both_workspaces_build_the_same_reference_example_sources -- --exact
python3 -B -m unittest discover -s scripts/tests -p test_doc_links.py
cargo test --locked --offline --profile lean --target-dir target -p leselang-vm --all-features \
  --test cli documented_examples_check_and_run_through_the_installed_command_contract -- --exact
```

## 2026-12-20 — Local 0.5.0 candidate qualification

The [clean macOS arm64 run](README.md#2026-12-20--leselang-050-release-candidate)
and the [paired comparison](agents.md#2026-12-20--050-candidate-inventory)
close the fourth check for `project/verification/release-hardening`.
This one cell moves from 75 to 100. The result covers the four planned
checks on the recorded build. First-call and concurrent p95 still vary.
Windows, Linux and the interactive two-WebView test remain outside this run.

The 0.5.0 tool validated 115 cells. It reported 100 closed contracts and
six of nine closed goals. Both `tensor next --json` and
`tensor next --priority active --json` selected `hosts/consumers/host-directory`.
The other two cross-application trials retain their earlier status.

## 2026-12-21 — Planning the 0.6.0 trials

On the working tree based on `a2d47d8`, the [protocol review](../protocol-map.md)
and the [0.5.0 comparison](javascript.md#2026-12-21--directory-projection-and-context)
changed the objective and the first action for `hosts/consumers/host-directory`.
Check named inputs and read/write classification before pairing the native
and browser participants. The in-memory check leaves the mixed trial open.

On macOS arm64, `sh scripts/check.sh tensor` passed. Both unfiltered
and active-only `tensor next --json` selected the directory. Goal order,
dependencies and scores stayed unchanged. Six of nine goals and 100 of
115 contracts remained closed.

## 2026-12-21 — Task declarations in discovery

The [article and inventory comparison](javascript.md#2026-12-21--directory-task-projection)
resolved the input and effect mismatch in the independent Consumer.
`hosts/consumers/host-directory` now points directly to the mixed
native and browser check. The separate Node and Chrome runs leave the
sixth criterion open. The cell retains five of six checks and 83% progress.

## 2026-12-21 — One directory across runtimes

The [Rust, Node and Chrome check](javascript.md#2026-12-21--mixed-directory)
closed the sixth criterion for `hosts/consumers/host-directory`. The cell
now tracks maintenance of this specific trusted local Consumer contract.
It does not establish OS-wide discovery, distributed commit or general
browser support. The public packages remain at 0.5.0.

The inventory retained 115 cells, with 101 closed contracts and seven
of nine mainline goals closed. Both default and active-only
`tensor next --json` selected `hosts/consumers/delegated-recovery`.
The [login provider and tracing trials](../roadmap-0.6.0.md#3-check-recovery-and-tracing-independently)
remain independent, with their existing acceptance criteria.

## 2026-12-21 — Recovery under a host session

The [host session checks](javascript.md#2026-12-21--host-session-recovery)
closed the ninth criterion of `hosts/consumers/delegated-recovery`.
The maintained contract covers a local application on macOS arm64 with
an independent profile source, JavaScript reader and Node or Rust
executor. The host still owns authentication. Each new login required
fresh assignment and approval. No recovery run submitted a job.

The inventory kept 115 cells, with 102 closed contracts and eight of
nine ordered goals closed. Both `tensor next --json` and
`tensor next --priority active --json` selected
`hosts/consumers/cross-host-logging`. That remaining goal checks the
mixed directory across grant-owner restart with and without tracing.
Candidate qualification remains separate.

## 2026-12-21 — Tracing across owner restart

The [mixed directory matrix](javascript.md#2026-12-21--tracing-across-owner-restart)
closed the fourth criterion of `hosts/consumers/cross-host-logging`.
The local Consumer distinguished an adapter ending without a reply from
a reply discarded after caller retirement. A fresh grant owner refused
the old labels. All four subscription modes retained the same edits.
The cell now tracks maintenance of this trusted local contract.

Both `tensor next --json` and `tensor next --priority active --json`
returned `complete` for the nine ordered goals. The inventory retained
115 cells, with 103 closed contracts. The remaining 12 cells and the
[0.6.0 candidate checks](../roadmap-0.6.0.md#4-qualify-the-same-candidate)
are outside that completion claim.

## 2026-12-29 — Manual intervention and candidate scope

The development checkout started from `7e864cd` on macOS arm64. The
previous nine goals were still closed. Its directory tests showed that
typing retired a pending remote save. They did not show that the person
could delegate just the remaining work. The [0.6.0 qualification](../roadmap-0.6.0.md#4-qualify-the-same-candidate)
also had no open goal in the ordered list.

| Scope | Previous list | Two goals added | After the handback trial |
| --- | ---: | ---: | ---: |
| Closed mainline goals | 9 / 9 | 9 / 11 | 10 / 11 |
| Closed registered contracts | 103 / 115 | 103 / 117 | 104 / 117 |

Both additions use existing modules. The [draft trial](javascript.md#2026-12-29--handing-back-an-edited-draft)
closed `hosts/consumers/draft-handback` for one live document. It needs
the directory, the registered Wasm draft and the offline provider.
The editor offers one task under fresh consent, so it has no dependency
on a provider choosing between two workflow branches.

After the trial 29 of 41 modules had all registered contracts closed,
down from 30 because verification now includes an open candidate gate.
The 12 deferred contracts remain outside delivery weighting. Across
all 117 contracts the mean is 89. The weighted delivery mean of 98
covers 105 contracts. Neither number estimates release readiness.

Both the default and active-only `tensor next --json` returned `ready`
for `project/verification/cross-application-release`. No active cell
was blocked. The 0.5.1 checks remain a baseline. The new goal requires
one clean candidate, installed callers and artifacts, recovery and
logging comparisons, and reversed timing samples including p95.
