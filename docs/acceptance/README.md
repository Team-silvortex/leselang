# Acceptance Records

These records preserve observed results from named development milestones.
Dates, application versions, source flows, Effect/Fuel counts and failure scope
belong to those runs. Historical test totals are not the current suite size.
Current setup and contract instructions remain in the linked guides.

Use [current examples](../../examples/README.md) for setup and expected output.
In checkouts through 0.4.9 the Node tests were in `consumer/javascript/agent/`
and `consumer/javascript/test.mjs`. Current links use
[the test directory](../../consumer/javascript/tests/). Use the original paths
when reproducing a historical run from its revision.

## Find a record

[Releases](#releases) · [Performance](#performance) · [Applications](#applications) ·
[Recovery](#recovery) · [Project checks](#project-checks)

### Releases

- [0.5.3 release candidate](#2027-01-01--leselang-053-release-candidate) · [Candidate inventory](0.5.3-candidate-macos-arm64.json) · [Registered inventory](0.5.3-macos-arm64.json)
- [0.5.2 release candidate](#2026-12-30--leselang-052-release-candidate) · [Candidate inventory](0.5.2-candidate-macos-arm64.json) · [Registered inventory](0.5.2-macos-arm64.json)
- [0.5.1 release candidate](#2026-12-21--leselang-051-release-candidate) · [Candidate inventory](0.5.1-candidate-macos-arm64.json) · [Registered inventory](0.5.1-macos-arm64.json)
- [0.5.0 release candidate](#2026-12-20--leselang-050-release-candidate) · [Candidate inventory](0.5.0-candidate-macos-arm64.json) · [Registered inventory](0.5.0-macos-arm64.json)
- Source releases in the 0.4 series — [0.4.9](#2026-12-20--leselang-049-source-release) · [0.4.8](#2026-12-20--leselang-048-source-release) · [0.4.7](#2026-12-13--leselang-047-source-release) · [0.4.6](#2026-12-13--leselang-046-source-release) · [0.4.5](#2026-12-13--leselang-045-source-release) · [0.4.4](#2026-12-13--leselang-044-source-release) · [0.4.3](#2026-12-13--leselang-043-source-release) · [0.4.2](#2026-12-13--leselang-042-source-release) · [0.4.1](#2026-12-13--leselang-041-source-release) · [0.4.0 Developer Preview](#2026-12-13--leselang-040-developer-preview)
- Preview qualification — [0.4.0 source candidate](#2026-12-13--leselang-040-source-candidate) · [Linux scalar run](#2026-12-13--linux-scalar-consumers-on-the-preceding-revision) · [read-only review across worker versions](agents.md#2026-12-13--read-only-review-across-worker-versions)
- Earlier upgrades — [0.3.8](#2026-12-12--leselang-038-downstream-upgrade) · [0.3.8 artifacts](0.3.8-macos-arm64.json) · [0.3.7](#2026-12-12--leselang-037-downstream-upgrade) · [0.3.6](#2026-12-12--leselang-036-downstream-upgrade)

### Performance

Start with the [0.5.0 candidate results](agents.md#2026-12-20--050-candidate-inventory). Compare the [0.4.9 inventory baseline](agents.md#2026-12-20--inventory-baseline-for-050)
and the [local worker comparison](agents.md#2026-12-20--bounded-local-worker-output)
for 0.5.0. The [benchmark guide](../../benchmarks/README.md) explains how to repeat them.

| What was measured | Records |
| --- | --- |
| Source ranges | [Argument labels, token spans and v3 calls](#2026-12-29--argument-labels-and-source-positions) |
| Catalog agent | [Child deadlines and retained output](agents.md#2026-12-30--rust-catalog-child-deadlines) |
| Fresh worker | [Per-call allocation and Effect lifetime](javascript.md#2027-01-01--node-allocation-per-call) · [64-call review tails](javascript.md#2027-01-01--review-lifetime-tails) · [Before Rust entry and sequential calls](javascript.md#2027-01-01--worker-entry-and-sequential-calls) · [First launch, rotation and first Effect](javascript.md#2026-12-30--worker-launch-to-the-first-effect) · [Ordinary calls, VM timings and resource counts](javascript.md#fresh-worker-comparison) |
| Inventory and review | [Verification signals](javascript.md#2027-01-01--node-verification-signal-allocation) · [Node snapshot isolation](javascript.md#2027-01-01--node-snapshot-isolation) · [Review snapshots](javascript.md#2027-01-01--review-snapshot-allocation) · [Review observation and cleanup costs](javascript.md#2026-12-30--review-observations-and-signal-retirement) · [Node CPU per task](javascript.md#2026-12-30--node-cpu-per-inventory-and-review-task) · [Reservation p95 and review tasks](javascript.md#2026-12-30--reservation-tails-and-review-tasks) · [Short task sequences and compilation](javascript.md#2026-12-30--stock-task-switches-and-program-reuse) · [Task grants and balanced lifetimes](javascript.md#2026-12-30--task-grants-and-balanced-worker-lifetimes) |
| Sequential workers | [Node stream exit and first promise](javascript.md#2026-12-30--node-stream-exit-and-first-promise) · [Node stock return path](javascript.md#2026-12-30--node-stock-return-path) · [Node stock dispatch](javascript.md#2026-12-30--node-stock-dispatch) · [Where stock Effects wait](javascript.md#2026-12-30--where-stock-effects-wait) · [Direct input and Effect tails](javascript.md#2026-12-30--direct-input-for-sequential-workers) · [Worker reply delivery and Node windows](javascript.md#2026-12-30--worker-reply-delivery-and-node-frame-timing) · [Effect handoffs and pipe time](javascript.md#2026-12-30--stock-effect-handoffs-and-pipe-time) · [Node report decoding and verification](javascript.md#2026-12-30--node-report-decoding-and-verification) · [Per-call costs and handoffs](javascript.md#2026-12-30--per-call-stock-costs-and-worker-handoffs) · [Cost on call 64](javascript.md#2026-12-30--worker-retirement-on-call-64) · [First reuse and retirement](javascript.md#first-reuse-and-retirement) · [Inventory p95 and identical-build controls](javascript.md#sequential-worker-comparison) |
| Inventory and directory | [Installed 0.5.0 comparison, matching locks and trace costs](javascript.md#comparison-with-the-original-050-host) |
| Registered report retention | [UTF-8 size check and article host timings](javascript.md#bounded-report-retention) |
| In-process v3 diagnostics | [One parse for the first syntax error](#2026-12-29--registered-v3-syntax-diagnostics) |
| CLI diagnostics | [Text excerpts and fresh process timing](#2026-12-29--cli-diagnostic-excerpts) |
| Inventory tasks | [manual and generated bindings](#2026-12-13--inventory-binding-costs) · [sequential workers](#2026-12-13--sequential-scalar-workers) · [program reuse](agents.md#2026-12-13--compiled-program-reuse) · [alternating prepared tasks](agents.md#2026-12-13--prepared-tasks-and-alternating-calls) · [tail latency](agents.md#2026-12-13--inventory-tail-latency) |
| Effect exchange | [round trips](agents.md#2026-12-13--inventory-effect-round-trips) · [write confirmation](agents.md#2026-12-13--worker-write-confirmation) · [strict JSON decoding](agents.md#2026-12-13--strict-node-json-decoding) · [SDK validation](agents.md#2026-12-13--node-sdk-validation-costs) |
| Node lifecycle | [cancellation](agents.md#2026-12-13--node-cancellation-costs) · [report processing](agents.md#2026-12-13--node-report-processing) · [Effect retirement](agents.md#2026-12-13--node-effect-retirement) |

### Applications

| What was exercised | Records |
| --- | --- |
| Report directories and compiler hints | [Replacement before delivery](javascript.md#2026-12-29--directory-delivery-and-named-arguments) · [Delivery cost](javascript.md#directory-delivery-cost) · [Source hints](javascript.md#source-hints-before-execution) · [Earlier callers](javascript.md#older-callers-on-the-same-sources) |
| Drafts and reports | [Final owner checks and display after cancellation](javascript.md#2026-12-29--final-report-checks-and-source-diagnostics) · [Manual saves, cancelled reads, CLI guidance and inventory costs](javascript.md#2026-12-29--manual-saves-and-report-delivery) |
| Diagnostics and application lifetime | [Names, native helper arguments, declined edits and readback costs](javascript.md#2026-12-29--draft-decisions-and-independent-readback) · [Helper calls, cancelled visits and late save messages](javascript.md#2026-12-29--diagnostics-and-application-lifetime) |
| Portable tasks | [source mapping](agents.md#2026-12-13--source-mapping-and-direct-inventory-calls) · [TypeScript binding](agents.md#2026-12-13--shared-interface-cases-and-typescript-binding) · [Rust binding](agents.md#2026-12-13--independent-rust-source-mapping) · [one caller on two hosts](agents.md#2026-12-13--one-offline-caller-on-two-inventory-hosts) · [review across visits](agents.md#2026-12-13--generated-review-tasks-across-visits) · [qualification on 0.4.3](#2026-12-13--portable-task-qualification) |
| Worker and SDK | [compiler limits](agents.md#2026-12-13--scalar-source-nesting-and-compile-limits) · [SDKs](agents.md#2026-12-07--host-sdk-boundaries) · [Python, C and C++](agents.md#2026-11-27--scalar-hosts-in-python-c-and-c) · [shared failures](agents.md#2026-11-27--shared-operation-failure-vectors) · [admission and cancellation](agents.md#2026-12-07--worker-reply-lifetime-and-request-admission) |
| Registered hosts | [terminal reports](agents.md#2026-12-07--terminal-reports-and-local-gui-replies) · [session ownership](agents.md#2026-12-07--session-ownership-at-admission-and-verification) · [per-run results](agents.md#2026-12-07--per-run-registered-host-results) · [application identity](agents.md#2026-12-12--application-identity-during-a-write) · [two SDK copies](javascript.md#2026-12-12--registered-applications-with-two-sdk-copies) · [DOM and action lifetimes](javascript.md#2026-12-12--dom-events-and-action-completion) |
| Browser | [drafts](javascript.md#2026-12-02--drafts-in-a-regular-chrome-tab) · [Wasm parity](javascript.md#2026-12-02--offline-wasm-and-native-draft-parity) · [two applications](javascript.md#2026-12-02--one-offline-agent-in-two-web-applications) · [offline transfers](javascript.md#2026-12-02--verified-ticket-transfer-between-offline-pages) · [separate tabs](javascript.md#2026-12-02--explicit-grants-across-independent-tabs) · [return visits and report reads](agents.md#2026-12-13--returning-to-a-view-and-reading-its-report) |
| Native and desktop | [AppKit](appkit.md) · [macOS Accessibility](macos-ax.md) · [JavaScript and Tauri](javascript.md) · [Agents](agents.md) · [Rust queue](javascript.md#2026-12-13--native-rust-queue-and-typescript-editor) |
| Workbench | [project and study readback](agents.md#2026-12-12--workbench-project-and-study-readback) · [PWDT and Lese truss comparison](agents.md#2026-12-12--workbench-truss-comparison) · [interruption and receipt checks](agents.md#2026-12-12--host-interruptions-and-receipt-verification) · [cross-host evidence](agents.md#2026-12-12--cross-host-operation-evidence) |

### Recovery

| What was interrupted | Records |
| --- | --- |
| Manual intervention | [Handing back an edited draft](javascript.md#2026-12-29--handing-back-an-edited-draft) · [tensor scope](development-tensor.md#2026-12-29--manual-intervention-and-candidate-scope) |
| Login and receipt delivery | [Tracing across owner restart](javascript.md#2026-12-21--tracing-across-owner-restart) · [host session recovery](javascript.md#2026-12-21--host-session-recovery) · [account switch](javascript.md#2026-12-20--account-pairing-and-late-delivery) |
| Cross-application handoff | [Rust and Chrome in one directory](javascript.md#2026-12-21--mixed-directory) · [article and inventory tasks](javascript.md#2026-12-21--directory-task-projection) · [original mismatch and context](javascript.md#2026-12-21--directory-projection-and-context) · [directory changes](javascript.md#2026-12-20--dynamic-host-discovery) · [object handoff](javascript.md#2026-12-13--cross-host-object-handoff) · [call logging](javascript.md#2026-12-20--cross-host-call-logging) · [delegated jobs](javascript.md#2026-12-20--delegated-job-recovery) |
| Executor and reader | [startup errors](javascript.md#2026-12-20--native-exit-before-startup-delivery) · [executor restart](javascript.md#2026-12-20--recovery-after-executor-restart) · [all participants exit](javascript.md#2026-12-20--recovery-after-all-participants-exit) · [Rust executor and Node reader](javascript.md#2026-12-20--cross-language-job-recovery) · [goal or per-request proof](javascript.md#2026-12-20--goal-and-per-request-recovery) · [account switch](javascript.md#2026-12-20--account-pairing-and-late-delivery) · [batch evidence](javascript.md#2026-12-20--batch-observations-and-result-sources) |
| Writes and receipts | [lost write replies](agents.md#2026-11-27--losing-a-write-request-or-its-successful-reply) · [same-key retry](agents.md#2026-11-27--same-key-retry-after-an-interrupted-write) · [interrupted publication](#2026-12-12--interrupted-success-receipt) · [one missing receipt](#2026-12-12--panel-receipt-reconciliation) · [two missing receipts](#2026-12-12--two-missing-panel-receipts) · [parent decision](#2026-12-12--parent-decision-after-receipt-recovery) |
| Final report | [terminal Fuel](#2026-12-12--terminal-fuel-after-the-last-write) · [revocation before delivery](#2026-12-12--revocation-before-report-delivery) · [lost acknowledgement](#2026-12-12--lost-acknowledgement-after-report-publication) · [cleanup after acknowledgement](#2026-12-12--reclaiming-acknowledged-reports) |

### Project checks

[Development tensor](development-tensor.md) · [documentation link check](development-tensor.md#2026-12-03--documentation-link-check) · [cross-application evidence review](development-tensor.md#2026-12-20--cross-application-evidence-review) · [shared examples and test ownership](development-tensor.md#2026-12-20--shared-examples-and-test-ownership)

Each record distinguishes real GUI execution, an independent application
observation, deterministic test coverage and local model-protocol fixtures.
Predetermined planning replies do not establish online model inference or
natural-language interpretation quality. Paths under `target/` identify local,
ignored evidence rather than committed artifacts available to every checkout.

When adding a record, include the actual platform and application state, the
source or selection used, the executed Effects and observable result, failure
or cancellation behavior actually exercised, and any separate automated
coverage. Preserve older records when a new contract or test count supersedes
them. Do not replace a failed or partially completed run with a later success.

See [testing requirements](../testing.md) for current verification procedures
and [provenance](../migration.md) for the earlier repository extraction history.

## 2026-12-29 — Argument labels and source positions

On the local 0.5.1 tree based on `d55370b`, a [multiline string](../../crates/leselang-vm/tests/cli.rs)
produced `LSE1108` on its opening line. The original byte span was
`[27,55)`. The unsupported `\q` now selects `[46,48)`, line 3, columns
3 and 4 (exclusive end at 5) in `check`, `fmt` and `run`. Both in-process
v3 input modes selected the same pair on line 2 of the shorter
[registered case](../../hosts/registered/tests/execution_failures.rs).
The rejected input produced no requests or VM events.

A bare local in `to_string(answer)` gave only `expected ':'`. The parser
and [independent Rust Consumer](../../consumer/tests/embedding_diagnostics.rs)
now explain `name: value` at the same delimiter, with the same `LSE1106`.
In the [guide's binding example](../language.md#expressions-names-and-helpers), removing
`value:` located the closing parenthesis at line 3, column 27 in `check`,
`fmt` and `run`. The original returned `"42"` with zero host requests.
Appending `Done` or `已完成` to [two_effects.lese](../../examples/two_effects.lese)
gave diagnostics on stderr, empty stdout and no session start. With
a `//` prefix both runs printed the original two lines and produced the
[ten expected trace records](../language.md#trace-host-effects).
No text was stripped or retried automatically.

```sh
cargo test --locked --offline --profile lean -p leselang-syntax invalid_escape_selects
cargo test --locked --offline --profile lean -p leselang-vm --test cli invalid_escape_in_a_multiline
cargo test --locked --offline --profile lean --target-dir target --manifest-path hosts/registered/Cargo.toml --test execution_failures first_syntax_diagnostic
cargo test --locked --offline --profile lean -p leselang-syntax bare_arguments_explain
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test embedding_diagnostics
```

The [range resolver](../../crates/leselang-vm/src/embedding/diagnostics.rs)
advances from the start position to the end. A temporary counter in the
newline filter measured 94 bytes for the 48-byte prefix before the change
and 39 afterwards. Both versions agreed with an independent scalar walk on
all 400 start/end pairs of a 19-byte string including CRLF, consecutive LF,
a combining mark and a four-byte character.

On macOS arm64 with Rust 1.98.0, two optimized, isolated comparisons
reversed method and caller order. Each used 64 pairs of batches after
eight warmups. We checked both endpoints for every token, including trivia
and EOF. The same 96 files also gave byte-identical formatter output
against `d55370b` and all passed `fmt --check` after formatting.

| Committed source | Files | Token spans | Paired median change in resolution time |
| --- | ---: | ---: | ---: |
| Kyuubiki `502e07a` | 48 | 7,405 | −46.8% / −47.1% |
| Gewyvern `589b56b` | 3 | 312 | −43.8% / −42.9% |
| LeseLang `d55370b` | 45 | 17,963 | −54.0% / −54.0% |

Two more comparisons used the full `run_registered_v3_detailed` call on
prebuilt start records, varying only the resolver. Each compared 128 pairs
of batch means with the caller order alternated. An 8,192-byte input
ending in a bare argument (160 calls per batch) went from 9.55 to 8.06 µs
and 10.09 to 8.55 µs. Paired changes for the five short rejections ranged
from −1.06% to +1.25%. Two `gui.list` Effects changed by −0.50% and
+0.49% with identical reports. These measurements exclude process startup
and do not measure downstream application performance.

## 2026-12-29 — Registered v3 syntax diagnostics

The [in-process Rust host](../../hosts/registered/README.md) previously
returned only `syntax rejected`. A caller that needed the first code, line
and column parsed the same source again. The [focused test](../../hosts/registered/tests/execution_failures.rs)
failed at `first parser diagnostic` with the text-only result. It passed for
both input modes once admission retained the first parser diagnostic.

```sh
cargo +1.98.0 test --locked --offline --profile lean --target-dir target \
  --manifest-path hosts/registered/Cargo.toml --test execution_failures \
  first_syntax_diagnostic_comes_from_admission_before_any_exchange -- --exact
```

The [independent Consumer](../../hosts/registered/tests/consumer/src/main.rs)
got `LSE1106` at line 2, column 33 for
`fn main() =\r\n  gui.find(name: "稿", unexpected)` (CRLF), with zero requests
and zero VM log events. Two valid `gui.list` Effects still produced three
requests including the inventory read, and identical reports. The same
error text from a transport carried no syntax location. A live transport
returned a failed report with `possible_partial_effects` set. The [stdio test](../../hosts/registered/tests/worker_gui_profile.rs)
checked the original error frames and exit code 1 for v1 through v3.

We also appended LF and `Done`, or CRLF and `已完成`, in memory to each
of the 45 tracked `.lese` files. Across both v3 input modes, all 180 pairs
preserved the old rejection text. Codes matched the parser and both ends
matched an independent character count. No transport exchange or VM log
event occurred. This check never ran the applications named by the scripts.

On macOS 27.0.1 arm64, a temporary counter measured two parser calls for
the original caller pattern and one for `run_registered_v3_detailed` on all
seven rejected inputs. Both valid controls parsed once. We removed the
counter for timing and used the same locked, offline Rust 1.98.0 Release
dependencies. Each pair measured the in-process call from a prebuilt start
record through the report or the first code and position. Two rounds of 36
batches rotated all six orders of the three paths after six warmups per round.

| Input | Calls per batch | `d55370b` with caller lookup | Local legacy with caller lookup | Local detailed | Paired change vs `d55370b` |
| --- | ---: | ---: | ---: | ---: | ---: |
| Positional argument | 500 | 2511 / 2740 | 2518 / 2800 | 1894 / 2105 | −24.7% |
| GUI argument after CRLF | 500 | 2739 / 2939 | 2732 / 2942 | 2123 / 2309 | −22.9% |
| Trailing `Done` | 500 | 1990 / 2063 | 2010 / 2126 | 1642 / 1703 | −17.6% |
| Trailing `已完成` | 500 | 2226 / 2372 | 2209 / 2352 | 1754 / 1872 | −21.2% |
| 24 trailing Chinese characters | 220 | 4758 / 5262 | 4742 / 5637 | 3087 / 3364 | −35.3% |
| Nested bindings | 180 | 7745 / 8516 | 7798 / 8318 | 4688 / 5257 | −39.9% |
| 8192-byte input | 130 | 10483 / 11069 | 10385 / 10958 | 8569 / 9161 | −18.0% |
| Valid boolean | 220 | 4336 / 4705 | 4274 / 4515 | 4265 / 4548 | −1.4% |
| Two list Effects | 80 | 9316 / 10177 | 9242 / 10461 | 9161 / 10098 | −1.1% |

Times are median / p95 of batch means in ns per call. Changes are medians
of paired percentages. The old interface varied in both directions, including
a higher p95 for the two-Effect control. These local results do not measure
individual-call tails, an installed downstream application or model latency.
The `registered`, `registered-gui`, `node-consumer`, `tauri-portable`,
`tauri-desktop` and `browser-wasm` checks passed. Rust, Node and C# agreed
on observations and retained writes in all 15 shared GUI cases. The
desktop group passed 80 tests and skipped the opt-in two-WebView run.
The unchanged Rust Consumer from `d55370b` also built offline against
both host sources with its original lockfile. Its 15 GUI records and final
two-Effect report matched byte for byte, including 9995 remaining Fuel.
The local `language`, `consumer` and `smoke` groups passed, including 2452
language workspace tests and 1026 independent Rust Consumer tests.

## 2026-12-29 — CLI diagnostic excerpts

On macOS 27.0.1 arm64, we compared `d55370b` with a local change to
[text rendering](../../crates/leselang-vm/src/bin/leselang/diagnostics.rs).
Both used the same Rust 1.98.0 Release library. The input
`fn main() = bind(answer: 42, body: to_string(answer))` reproduced a
reported positional argument mistake. Both checks exited 1 with
`LSE1106` at column 52 and zero Effects. The valid `to_string(value: answer)`
form passed. Across 15,699 span checks, text and JSON output matched byte
for byte, including clipped lines, tabs, escapes and Unicode.

For this 53-byte input the renderer stopped recounting the growing excerpt.
Across 64 alternating pairs, the median batch mean fell from 2.72 to 1.54 µs
for rendering alone (1,800 calls per batch) and from 3.02 to 2.36 µs with
compilation (750 calls). Short trailing explanations showed little change
with compilation. Fresh `leselang check -` timings varied. The positional
case rose from 6.83 to 8.00 ms at p50 in 40 pairs. Repeating in alternating
ABBA and BAAB order with 128 starts per version gave 6.71 to 6.04 ms at
p50 and 13.67 to 14.05 ms at p95. No consistent startup gain was observed.
The local `language`, `consumer` and `smoke` checks passed. The downstream
application and model were outside this run.

## 2027-01-01 — LeseLang 0.5.3 release candidate

Use the [upgrade guide](../versioning.md#upgrade-from-052-to-053) for
the Cargo pin and local SDK versions. We built the worker, Bridge, Wasm
module and Rust job executor from clean
[`4bf946f`](https://github.com/Team-silvortex/leselang/commit/4bf946f7304e55247e1cd7b174502834cfd5a697)
on macOS 27.0.1 arm64 with Rust 1.98.0 and Node 24.6.0.
The [candidate inventory](0.5.3-candidate-macos-arm64.json) retains the
0.5.2 baseline and fails `--require-baseline` as expected.
The [registered inventory](0.5.3-macos-arm64.json) passes that check
for the same worker, Bridge and Wasm bytes.

### What changed in 0.5.3

- [Sequential workers](javascript.md#2026-12-30--direct-input-for-sequential-workers)
  can read on the VM thread for connected local streams. One-shot calls
  and the queued fallback retain the previous framing and deadlines.
- The Node host reduces [snapshot copying](javascript.md#2027-01-01--node-snapshot-isolation)
  and [signal allocation](javascript.md#2027-01-01--node-verification-signal-allocation).
  Review verification still requires a fresh observation. An old visit
  cannot receive a late reply. The measurements came from development
  builds and establish no release-wide latency bound.
- The [catalog deadline tests](agents.md#2026-12-30--rust-catalog-child-deadlines)
  distinguish a silent child from one that has already written a prefix.

### Dependency boundary and build identity

The first candidate (`3559f7c`) failed the independent Consumer's
[Tauri dependency check](../../consumer/tests/repository_boundary.rs).
The Node example included shared framing code and added a direct
macOS development dependency on `libc`. The shared module now declares
Darwin's `getentropy` locally. The original boundary test passed without
changes. The four rebuilt artifacts matched the first build byte for byte.

Both worker descriptions matched 0.5.2. Varying the two installed SDKs
and workers independently produced the same frame shapes and counts in
fresh processes and sequential v1 and v2. The inventory read and
reservation covered 48 calls and 72 Effects. The five public Bridge
entry points and their entry declaration files matched.

### Installed applications and coverage

On the clean source, `sh scripts/check.sh all` completed all 98 commands.
The language workspace passed 2,461 tests and the independent Rust
Consumer passed 1,032. The catalog agent example passed 60. The Tauri desktop group passed 81.
We ran the three opt-in stdio tests, the outgoing frame probe and the inventory
expansion probe. We left the two-WebView desktop test unrun because it
requires an unlocked graphical session.

| Caller or check | Observed result |
| --- | --- |
| Rust | The unchanged 0.5.2 embedded counter resolved five crates at the new Git revision. Two Effects produced 42 with 977 Fuel left. |
| Node | The 0.5.2 caller passed 855 tests for each of four combinations of installed SDK and worker. The 0.5.3 caller passed 861 with both updated. All five runs had zero skips and checked four interruptions and six operation records each. |
| Python | The same five combinations passed the application probe, five meter cases and 21 unit tests each. |
| .NET | All eight caller, SDK and worker combinations passed. Each checked 15 GUI cases, six operation records, four interruptions and the same final state with logging off and on. |
| Shared fixtures | Rust, Node and C# agreed on the 15 GUI cases and six operation records. Python, C and C++ matched all five scalar cases. The portable task groups passed 15 and 50 checks. Both mappers detected a changed reservation argument. |

An earlier .NET matrix run stopped when a concurrent build replaced the
test relay. We pinned a copy of the relay for the comparison and reran
all eight combinations with the final worker.

Chrome 159.0.8154.113 ran the native and Wasm browser checks. The native
relay passed five tests. The draft saved once in both ten-Effect runs.
A missing acknowledgement kept verification from succeeding. After
reopening a failed job, the page showed no earlier result. The Wasm
groups passed 3, 60 and 29 tests. Reloading during the call left zero
saves. Revocation after a save kept that one write and cancelled delivery.

These checks use local fixtures, offline packages and test identities.
They do not establish registry publication, desktop application
installation or qualification on other platforms.

## 2026-12-30 — LeseLang 0.5.2 release candidate

Use the [0.5.2 upgrade guide](../versioning.md#upgrade-from-051-to-052)
for the Cargo pin, local packages and host changes. The source is
`18e6d83c0eacebb96969839f1cd5e781ce6d22a5`. The [candidate inventory](0.5.2-candidate-macos-arm64.json)
records the previous 0.5.1 baseline. The [registered inventory](0.5.2-macos-arm64.json)
binds the same clean checkout and the same worker, Bridge and Wasm bytes to
0.5.2. Only the registered inventory passed `--require-baseline`.

These are local macOS 27.0.1 arm64 checks using Rust 1.98.0 and Node
24.6.0. Registry publication, installed desktop applications and external
identity services are outside their scope.

### What changed for callers

- A Rust host can get the [first syntax diagnostic](#2026-12-29--registered-v3-syntax-diagnostics)
  before dispatch. The [argument and source tests](#2026-12-29--argument-labels-and-source-positions)
  cover named arguments, missing commas and multiline escape locations.
- A [report reader](javascript.md#2026-12-29--directory-delivery-and-named-arguments)
  rechecks the publication and grant at delivery. The [editor](javascript.md#2026-12-29--handing-back-an-edited-draft)
  allows a fresh delegation after a manual edit. No previous write authority carries over.
- The [worker and Node timing study](javascript.md#2026-12-30--worker-reply-delivery-and-node-frame-timing)
  measured development builds before registration. It separates host work,
  handoff and pipe time. Those samples establish no release-wide p95 guarantee.

### Interruption check

The first 0.5.2 build (`4e0a8f1`) exposed a race in the
[.NET Consumer](../../consumer/dotnet/InterruptionChecks.cs). The relay
could observe the exit signal and close before the check observed handler
entry. With `DOTNET_PROCESSOR_COUNT=1`, `exit-before-commit` recorded the
cut but the Consumer threw before checking its witness. Moving the signal
after the wait for handler entry passed ten consecutive runs of all four
interruption cases with the same 0.5.2 SDK and worker and the 0.5.1 relay.
Each run checked retained writes, balances and late replies. The only
source change after `4e0a8f1` was this test ordering.

### Compatibility checks

The clean `4e0a8f1` checkout completed all 98 commands in
`sh scripts/check.sh all`. The language workspace passed 2,461 tests and
the independent Rust Consumer passed 1,032. The two-WebView desktop test
requires an unlocked session and was left unrun. Three opt-in stdio tests
ran in the Node group. We ran the frame and inventory probes separately.

We rebuilt from clean `18e6d83` at the original path. The worker, SDK,
Wasm module and job executor matched the first build byte for byte.
A separate build in another directory produced different Rust artifact
digests. Use the inventory for the actual files installed.
The final source passed these groups with their original assertions.

| `sh scripts/check.sh` group | Result |
| --- | --- |
| `dotnet-consumer`, `registered-gui`, `operation-evidence` | Rust, Node and C# agreed on 15 GUI cases and six operation records. |
| `portable-tasks` | 15 and 47 checks passed. Both mappers detected the changed reservation argument. |
| `browser-consumer`, `browser-wasm` | Chrome 159 ran the native and offline editor checks. The mixed directory passed 29 cases, including a manual edit and a late save reply. |

Both worker descriptions matched 0.5.1. With the installed SDK and
worker varied independently, fresh processes and sequential v1 and v2
produced the same inventory frame shapes and counts across 48 calls and
72 Effects. This covers a read and a two-Effect reservation.

### Earlier applications

- The 0.5.1 Rust counter resolved five 0.5.2 crates at the new revision
  through a local Git dependency. It returned 42 after two calls with
  977 Fuel left. The old Consumer passed 1,025 behavior checks using the
  same Rust sources as the final build. Its separate repository version
  check rejected mixed versions as designed. The old catalog example
  initially missed a child process's output within one second (58/59).
  Both versions then passed 59/59 and three focused repeats each.
  The first timeout remains unexplained.
- The 0.5.1 Node caller passed 838 tests in each of four SDK and worker
  combinations. The newly installed 0.5.2 caller passed 855. All five
  runs had zero skips and matched four interruption and six operation records.
- The Python 3.14.3 wheel checks used the same four upgrade orders and a
  new caller. Each passed the seven scalar examples, five meter cases
  and 21 unit tests.
- The installed .NET SDK retained assembly version `1.0.0.0` and file
  version `0.5.2.0`. Both Consumer versions passed GUI, operation,
  logging and interruption checks across all eight caller, SDK and worker
  combinations in the final run. An earlier run of the unmodified 0.5.1
  binary with the new SDK and old worker hit the same exit-signal race.
  The fix applies to the 0.5.2 Consumer only.

## 2026-12-21 — LeseLang 0.5.1 release candidate

The [upgrade guide](../versioning.md#upgrade-from-050-to-051) covers the
directory fix, login changes and optional tracing. These checks used
local test profiles and isolated application data on macOS 27.0.1 arm64
with Rust 1.98.0, Node 24.6.0 and Chrome 159. They do not establish a
registry release or qualification on other platforms.

All 117 commands matched the local plans for `sh scripts/check.sh`
with `all`, `portable-tasks`, `browser-consumer` and `browser-wasm`.
The language workspace passed 2,451 tests and the independent Rust
Consumer passed 1,026. Rust, Node and C# agreed on 15 GUI cases and
six operation records. Python, C and C++ agreed on five scalar cases.
The desktop build and portable Tauri checks passed. The opt-in test
that opens two real WebViews was left out. The macOS GUI plans ran
offline without driving installed applications.

### Which bytes ran

The clean implementation checkout was
`8452f423459db66140f47a055ff5073d23055693`. Its [first inventory](0.5.1-candidate-macos-arm64.json)
still names 0.5.0 as the previous baseline. The [registered inventory](0.5.1-macos-arm64.json)
passed `--require-baseline` with the same Release worker, packed Bridge
and Wasm module. Only the baseline record changed. The separate Rust job
executor had SHA-256 `7580bb73df7ec323d7499e09fd5fa10350b2209b2ca87735ff62d80bd83cdee1`.

Both worker descriptions matched the [0.5.0 build](0.5.0-macos-arm64.json)
byte for byte. The installed SDK's 78 compiled files also matched.
With both SDKs and workers, inventory reads and two-Effect reservations
used the same frame fields and exchange counts across fresh workers,
sequential v1 and sequential v2. The comparison covered 48 calls and
72 host Effects. The unchanged 0.5.0 Rust counter resolved five 0.5.1
crates at the new Git revision from a local clone and returned 42 after
two calls with 977 Fuel remaining.

The local [inventory](../../benchmarks/inventory/README.md) and
[worker reuse](../../benchmarks/worker-reuse/README.md) checks verified
34 sample archives, including reversed run order and two waves of four
concurrent drivers. All four sustained-call p95 difference intervals
included zero. The samples stayed local. No speedup is claimed.

### What survived restart

The independently installed Node Consumer passed 838 tests with no skips.
The [mixed directory](../host-directory.md#one-directory-across-runtimes)
passed 16 tests with a Rust process, a Node service and Chrome. Across
24 browser documents, two grant-owner lifetimes and four logging modes
(off, debug, throwing sink and overflow), each case retained one save.
The two cancelled calls differed in what arrived at the adapter. One
ended without a reply, the other discarded a late reply. A third call
verified. Enabling logging changed neither outcomes nor stored edits.

[Session recovery](../account-pairing.md#follow-the-host-session) covered
56 cases and 336 event orders with Rust and Node executors. All 336 old
reads were cancelled. No recovery submitted work. After a lost reply,
the original write left one job and one document. A new reader needed a
new grant and recovered the same receipt. When a different request had
created the document, the goal was met but the original request remained
unknown. The lost-reply case retained the executor's durable record.
It did not simulate losing that record too, a physical power failure or
an external identity service.

For a short replay, build the [Node Consumer](../node-agent-host.md#build-and-run)
and [Rust executor](../host-delegation.md#compare-rust-and-node-executors),
then run these local cases from the source root.

```sh
sh scripts/check.sh node-consumer
node consumer/javascript/agent/delegation-cold-demo.mjs --host-sessions lost_reply rust node per_request
node consumer/javascript/agent/delegation-cold-demo.mjs --host-sessions other_completed rust node goal_state
node consumer/javascript/agent/delegation-cold-demo.mjs --host-sessions other_completed rust node per_request
```

### Installed and earlier callers

Each application kept its own sources. We varied its SDK and worker
independently across old/old, old/new, new/old and new/new. For 0.5.0,
we archived the unchanged `consumer/javascript` tree and fixtures from
`dea5b4e`, installed each tarball offline in a separate directory and
ran `node --test --test-concurrency=2 consumer/javascript/tests/*.test.mjs`
with the selected worker. The original Wasm module and job executor
remained fixed. All four runs had zero skips and matched the expected
four interruption and six operation records.

| Caller | Node tests per pairing | .NET records per pairing | Python checks per pairing |
| --- | ---: | ---: | ---: |
| 0.5.0 `dea5b4e` | 794 | 15 GUI + 6 operation | 7 scalar + 5 meter |
| 0.4.9 `a092a96` | 176 | 15 GUI + 6 operation | 7 scalar + 5 meter |
| 0.4.0 `ec68397` | 84 | 15 GUI + 6 operation | 7 scalar + 5 meter |

The [older Node runs](../versioning.md#check-a-mixed-version-deployment)
used selected suites. The 0.4.0 control used the recorded Bridge and the
earlier lean worker. We repeated the Node matrix with a local Release
rebuild. Neither 0.4.0 worker matched the archived Release digest.
The independently installed 0.5.1 Python wheel and local NuGet package
also passed the two-Effect and failure checks.

For the same three Rust callers, only the five local language crate
versions changed in their lockfiles. The mixed runs passed 1,024,
1,023 and 995 tests respectively, plus 59 catalog and 12 native
example tests each. Each mixed run excluded the single repository
version-equality check. The unmodified callers passed their full
repository checks (14, 13 and 12). Counter results, Fuel and cancellation
reports matched the corresponding originals byte for byte.

Both languages of the local [developer site](../../site/README.md) showed
the new version and full source pin. The seven site tests and the Chrome
playground checks passed with the inventoried Wasm module. The first test
directory lacked repository documents needed to validate links. Restoring
those inputs resolved the failure without changing the site or the test.

## 2026-12-20 — LeseLang 0.5.0 release candidate

**The local macOS arm64 candidate passed all four qualification groups.**
The [upgrade guide](../versioning.md#upgrade-from-049-to-050) covers
the worker change and the startup diagnostic. The [timings](agents.md#2026-12-20--050-candidate-inventory)
separate first calls, reuse and concurrent drivers. No release, remote
tag or hosted CI run was part of this local qualification.

### Build identity

We built from a clean, full local Git checkout of
`dea5b4e52addb7aa17a43eb6b439f91d85c13aae` with locked dependencies
on an Apple M2 running macOS 27.0.1, Rust 1.98.0, Node 24.6.0 and
TypeScript 5.9.3. The [first inventory](0.5.0-candidate-macos-arm64.json)
still names 0.4.9 as its baseline. As expected, `--require-baseline`
refused that pairing. After registration the [0.5.0 inventory](0.5.0-macos-arm64.json)
passed the same check against the original checkout and the same three
files. The Release worker, packed Bridge and Wasm module have identical
sizes and SHA-256 digests in both inventories.

The GUI and scalar worker descriptions matched [0.4.9](0.4.9-macos-arm64.json)
byte for byte. The packed Bridge changed its package version. The
compiled JavaScript files matched. The independent Rust application used
the [documented dependency](../embedding.md#dependency-setup) with a
local Git mirror. All five Lese packages resolved to the full candidate
revision. The locked, offline counter returned 42 after two Effects
with 977 Fuel left.

### Calls, interruption and recovery

- The [installed tasks](portable-tasks.md#install-and-change-one-signature)
  passed 47 checks with the recorded worker and Bridge. Both mappers
  detected the changed reservation argument. A withheld grant stopped the
  write. Losing the reply after commit left one reservation and no verified
  success. A fresh read could inspect the ledger without another write.
- An independent installation passed 794 Node tests with zero skips.
  The three commands in both READMEs returned `rejected`, `ok` and
  `uncertain`. The application counted 0, 1 and 1 completions. Only
  the second call verified. The two failures returned exit status 1.
- With the same Rust job authority, the [startup control](javascript.md#2026-12-20--native-exit-before-startup-delivery)
  reproduced the lost `job_store_exists` error three times with the old
  launcher. All three controls passed on each of 24 candidate runs. An
  error already sent survived exit. A delayed `ready` could not register
  a dead participant and an existing grant expired before a pending read
  drained. The separate test authority `leselang-job-authority` had SHA-256
  `68708f16e5c8edf95715cfe9b52aa247d122658164ef958a17638ae1e594f8b4`.
  The recovery tests used test identities and a private SQLite store.
- The four [0.4.9 pairings](../versioning.md#check-a-mixed-version-deployment)
  agreed on all four interruption and six operation records. The caller
  checked grants, Fuel, Effect order and retained state across refusal,
  cancellation, revocation, worker exit and late replies. Returning
  to the same page or switching accounts could not revive an old grant.

### Earlier applications

For each caller we varied the SDK and worker independently. Each row
covers old/old, old/new, new/old and new/new.

| Caller | Node tests per pairing | .NET checks per pairing | Python checks per pairing |
| --- | ---: | ---: | ---: |
| [0.4.0](portable-tasks.md#run-040-callers) `ec68397` | 84 | 15 GUI + 6 operation | 7 scalar + 5 meter |
| [0.4.9](#2026-12-20--leselang-049-source-release) `a092a96` | 176 | 15 GUI + 6 operation | 7 scalar + 5 meter |

The 0.4.9 controls used the recorded Release worker and tarball.
For 0.4.0 we used the [recorded tarball](0.4.0-macos-arm64.json)
and the earlier compatibility suite's lean worker
`dd2ae1c6ece51127f02c90187244a99fb8a57decc800a8f318be07382d90bcae`.
A second run of the four Node pairs passed 84 tests each with a local
Release rebuild of 0.4.0
(`32616fe2ec3e8aa7e499f488726bceae7ad3101c1a9c65666f280ef46df29c21`).
Neither older worker has the archived 0.4.0 Release digest. These checks
qualify the pinned callers and identify which worker bytes they used.

The original Rust repository checks passed 12/12 and 13/13. Swapping only
the language workspace updated five path versions in each temporary
lock. We filtered the one [whole-repository version equality assertion](portable-tasks.md#run-040-callers)
in each mixed tree. The older Consumers passed 995 and 1,023 tests,
plus 59 catalog and 12 native counter tests each. Ten example invocations
per caller matched the originals byte for byte, including refusal and
revocation. CPython 3.14.3, C11 and C++17 agreed on five meter cases.
The C# cases used .NET 10.

### Local package installations

We also built two extra packages from the candidate for offline
installation checks. Their digests are recorded separately from the
three roles in the build inventory.

- [NuGet](../../packages/dotnet/README.md), SHA-256
  `6da9c1cd2112ffbf00daf834117b7ac2deaae4c537a61e30107a6da12ca93cc2`.
  A fresh copy of the Consumer replaced the project reference with
  `[0.5.0]`, restored from a local feed and repeated restore in locked
  mode. The installed assembly matched the one in the compatibility
  matrix. It passed the 15 GUI and six operation cases. With the Release
  worker the two-Effect balance was 9,007,199,254,740,993 with 9,994 Fuel
  left. Losing a request left zero writes. Losing a reply left one write.
  Retrying with the same host key kept it at one. Deliberate blind replay
  left two.
- [Python wheel](../../packages/python/README.md), SHA-256
  `55b47c0cb01dc11ffcd019fef20782a4c1d769a54a2c7209d93745eec61143cf`.
  Python 3.9.6 built the wheel offline. CPython 3.14.3 installed it in an
  empty directory and checked the distribution version and module bytes.
  The independent caller passed seven scalar probes, five meter cases
  and 21 tests with the same Release worker.

### Browser and platform coverage

Chrome 159.0.8154.112 ran both the loopback and offline Wasm drafts
using the installed artifacts. A confirmed save and a save with a missing
acknowledgement each left one change. Both paths consumed ten Effects,
leaving 9,535 and 9,525 Fuel respectively. Only the confirmed save
verified. Five stale directory plans stopped. The live plan saved
`document-7` once. The native handoff saved one `A001` ticket. Revocation
before and after saving left zero and one saves respectively. The guarded
job preserved `37 N`, submitted once and showed no previous result on
reopening a failed job.

From the clean source checkout we ran these groups in order.

```sh
sh scripts/check.sh all
sh scripts/check.sh portable-tasks
sh scripts/check.sh browser-consumer
sh scripts/check.sh browser-wasm
```

The first group included 2,451 language tests, 1,111 Rust Consumer checks,
578 JavaScript SDK tests, 115 Tauri frontend tests and 794 Node tests.
Rust, Node and C# agreed on 15 GUI and six operation cases. The browser
groups passed five relay tests, two launcher tests and 58 Wasm checks.
These counts overlap the independent installation above. The three
stdio fixture tests ran explicitly. The Release benchmarks exercised
the two timing probes that ordinary tests leave out.

Tests needing a local server ran with loopback access. An early isolated
copy omitted the schema files and failed four tests. Copying the original
schemas restored the full suite. Local previews of the two READMEs used
light and dark styles at 360 and 920 CSS pixels. GitHub rendering and
repository settings remain unverified. We did not run Windows, Linux,
the unlocked two-WebView test, installed desktop GUI automation, a
downstream product or a live model.

## 2026-12-20 — LeseLang 0.4.9 source release

The [implementation](https://github.com/Team-silvortex/leselang/commit/8481f25ebea45b68ec261421afc49f4488c681f3)
is pinned at `8481f25ebea45b68ec261421afc49f4488c681f3`. The `v0.4.9` tag
includes its registration and [upgrade guide](../versioning.md#upgrade-from-048-to-049).
The [candidate](0.4.9-candidate-macos-arm64.json) and [registered inventory](0.4.9-macos-arm64.json)
identify the same clean implementation checkout. The macOS arm64 Release
worker, packed Bridge and Wasm module were byte-identical across the two
inventories and passed `--require-baseline` verification against the
registered one.

### Recovery and batch evidence

On macOS 27.0.1 arm64 with Rust 1.98.0 and Node 24.6.0, an isolated
Consumer installed the tarball offline and ran with the Release worker
and Rust job executor. All 518 selected checks passed with zero skips.
They covered the directory, delegation, [account changes](javascript.md#2026-12-20--account-pairing-and-late-delivery),
receipt jobs, page links, verification and [batch evidence](javascript.md#2026-12-20--batch-observations-and-result-sources).
One submission left one job. Its first verified read lacked a selection.
The next read established D2. The row reader rejected duplicates and
swapped owners even when the request counts still read 2, 2 and 8.

A [separate installation](../../consumer/javascript/tests/installed-jobs.test.mjs)
used the same tarball and only the embedded Rust executor. The SHA-256
of `leselang-job-authority` was
`6fe2de642fc3f2a1d1b5bfc4e4d8c8f162d9d0adc1dfe4d3777d83d6b93a9c11`.
The client ran three cold restart cases, 16 combinations of request
history and [proof rule](../recovery-proof.md), and a login switch
after verification. Recovery submitted zero jobs. The account switch
withheld the delayed receipt. These trials used a local supervisor,
a test identity source and a private SQLite store.

### Upgrading individual components

The 0.4.8 and 0.4.9 workers returned byte-identical `--describe` and
`--describe-operations` catalogs. We kept the [0.4.8 application
sources](https://github.com/Team-silvortex/leselang/commit/ba9a4a4f7caf61782ab362aa76f440c1dcb399fd)
fixed and changed the SDK and worker independently.

- Each of the four Node pairings passed 80 tests. The [0.4.0 caller](portable-tasks.md#run-040-callers)
  passed 84 per pairing with 0.4.0 and 0.4.9. The installed 0.4.9
  application passed 79 task and GUI checks. Its plain JavaScript entry
  committed one review and verified it with TypeScript loading disabled.
- The Rust counter on both VMs returned 42 after two calls with 977
  Fuel left. CPython 3.14.3 passed seven scalar probes and five meter
  cases per pairing.
- The same .NET 10 caller assembly passed 15 GUI and six operation
  cases in each of the four library and worker pairings. The initial
  test archive lacked the old GUI program. Including the original
  `fixtures/host-semantics` directory fixed the setup.

### Browser and build checks

Chrome 159.0.8154.112 used the packed SDK, Release worker and Wasm
module in an isolated application. The native and Wasm drafts agreed
on saved content, Effect counts and remaining Fuel for success and
failure after a write. Both retained one save in each case. The
offline directory stopped five stale plans and saved `document-7`
once. The [native handoff](../cross-host-handoff.md#native-rust-source)
issued one A001 ticket and saved it once.

The [installed task checks](portable-tasks.md#install-and-change-one-signature)
passed 47 tests with the SDK and worker digests recorded in the inventory.
Both mappers detected a changed reservation argument. The browser groups
passed five relay checks, two launcher checks and 58 Wasm transport and
workflow tests alongside the live Chrome flows. The guarded job kept the
user's `37 N` draft, submitted once after confirmation and displayed no
previous result when the reopened job failed.

All groups in `sh scripts/check.sh all` passed locally. They included
2,437 language tests, 1,110 checks in the Rust Consumer group, 578
JavaScript SDK tests, 115 Tauri frontend tests and 791 Node application
tests. Rust, Node and C# agreed on 15 GUI and six operation cases.
Python, C and C++ agreed on five meter cases. The cleanup tools passed
ten tests in temporary directories. No installed Tauri GUI was driven.

## 2026-12-20 — LeseLang 0.4.8 source release

The [implementation](https://github.com/Team-silvortex/leselang/commit/ba9a4a4f7caf61782ab362aa76f440c1dcb399fd)
is pinned at `ba9a4a4f7caf61782ab362aa76f440c1dcb399fd`. The `v0.4.8` tag
includes its registration and [upgrade guide](../versioning.md#upgrade-from-047-to-048).
The [candidate](0.4.8-candidate-macos-arm64.json) and [registered inventory](0.4.8-macos-arm64.json)
reference the same clean checkout and byte-identical macOS arm64 Release
worker, packed JavaScript SDK and Wasm module. All three files passed
verification with `--require-baseline`.

### Application handoff and recovery

On Chrome 159.0.8154.112 the installed SDK and Wasm module completed
the [native Rust to TypeScript handoff](../cross-host-handoff.md#native-rust-source)
with one ticket and one save. In the [offline directory](javascript.md#2026-12-20--dynamic-host-discovery),
three applications joined, a fourth briefly overlapped, five stale plans
stopped and the current route saved `document-7` once. A trace linked
62 VM records to the three calls without carrying grants or document values.

The installed SDK and Release worker passed 124 delegation, directory,
receipt and page-link checks on Node 24.6.0. The
[restart trial](javascript.md#2026-12-20--recovery-after-executor-restart)
killed the executor between its SQLite commit and first Effect reply.
The original reader obtained fresh authorization, read the same receipt
twice and made zero new submissions. This experimental example keeps the
reader and pairing owner alive. The store covers a local transaction.

### Upgrade checks

The 0.4.7 and 0.4.8 workers returned byte-identical `--describe` and
`--describe-operations` catalogs. We kept the
[0.4.7 callers](https://github.com/Team-silvortex/leselang/commit/352ec9c2c515decc25edb15f519ab1a99555c01e)
fixed and changed the SDK and worker independently.

- Each of the four Node combinations passed 80 tests. The
  [0.4.0 caller](portable-tasks.md#run-040-callers) passed 84 per combination
  with 0.4.0 and 0.4.8. The separately installed 0.4.8 application also
  passed 79 task and GUI tests and completed a review without TypeScript loading.
- The Rust embedded counter returned 42 after two calls with 977 Fuel
  remaining on both VMs.
- CPython 3.14.3 passed seven scalar probes and five meter cases per
  combination. The same .NET 10 caller binary produced the expected
  results and retained writes for 15 GUI and six operation cases in
  each of the four assembly and worker pairings.

### Release checks

The [installed task checks](portable-tasks.md#install-and-change-one-signature)
passed 47 tests using the same SDK and worker digests as the inventory.
Both mappers detected a changed reservation argument. The browser groups
passed two launcher, 58 Wasm transport and workflow, and five relay tests
alongside the live Chrome flows. Cleanup tools passed ten tests in
temporary directories.

All groups in `sh scripts/check.sh all` passed on macOS arm64, including
2,437 language tests, 1,103 checks in the Rust Consumer group, 578
JavaScript SDK tests, 115 Tauri frontend tests and 441 Node application
tests. Rust, Node and C# agreed on 15 GUI and six operation cases.
Python, C and C++ agreed on five scalar cases.

We ran the browser builds separately after an overlapping SDK rebuild
removed `dist` while two benchmark tests were reading it. Both tests passed
unchanged in the serialized run. The sandbox denied five Tauri tests a
loopback listener. We reran `tauri-desktop` with local loopback access
and completed `smoke` separately. No installed Tauri GUI was driven.

## 2026-12-13 — LeseLang 0.4.7 source release

The [implementation](https://github.com/Team-silvortex/leselang/commit/352ec9c2c515decc25edb15f519ab1a99555c01e)
is pinned at `352ec9c2c515decc25edb15f519ab1a99555c01e`. The `v0.4.7` tag
includes the registration and [upgrade guide](../versioning.md#upgrade-from-046-to-047).
On macOS arm64 the [candidate](0.4.7-candidate-macos-arm64.json) and
[registered inventory](0.4.7-macos-arm64.json) identify the same packed SDK,
Release worker and Wasm module from the clean implementation commit. The
three artifacts passed verification with `--require-baseline`.

### Handoff and task preparation

With the installed SDK and those binaries, Chrome 158.0.8127.108 repeated
the [independent-tab workflow](javascript.md#2026-12-13--cross-host-object-handoff).
The queue verified the displayed ticket in six Effects. The editor confirmed
one save in ten. Editing and restoring the old text, changing the source
object, losing the envelope, advancing the queue and revoking the source
before delivery each produced zero additional saves. Revoking the editor
after saving left one write and no verified completion. These checks used
a trusted launcher and two offline web applications.

The [Node preparation measurements](agents.md#2026-12-13--prepared-tasks-and-alternating-calls)
used a development SDK and a fixed 0.4.6 worker. Across the repeated and
initial trials, median paired call times fell by 0.88–2.15%. The p95
results varied. Each invocation still checks its arguments and grants.

### Downstream compatibility

The 0.4.6 and 0.4.7 Release workers returned byte-identical output for
`--describe` and `--describe-operations`. We kept
[0.4.6 callers](https://github.com/Team-silvortex/leselang/commit/f2eaeea0e777c517de8215689e172a9e25bd8a23)
fixed and varied the SDK and worker independently.

- Node 24.6.0 passed 80 tests in each of the four combinations. The
  [0.4.0 caller](portable-tasks.md#run-040-callers) passed 84 per combination
  with 0.4.0 and 0.4.7. The separately installed 0.4.7 application passed
  79 tests and completed one review with TypeScript loading disabled.
- Both Rust VMs returned 42 after two calls with 977 Fuel remaining.
- CPython 3.14.3 passed seven scalar probes and five meter cases per
  combination. On .NET SDK 10.0.201 the same compiled caller produced
  matching outcomes and retained writes in 15 GUI and six operation cases
  across the four assembly and worker combinations.

### Release checks

The local `sh scripts/check.sh all` run passed. It covered 2,437 language
tests, 1,080 checks in the Rust Consumer group, 578 JavaScript SDK tests,
115 Tauri frontend tests and the 320-test Node Consumer suite. Rust, Node
and C# agreed on 15 GUI cases and six operation cases. Python, C and C++
matched on five scalar cases. Native Tauri WebViews were outside this run.

The [installed task checks](portable-tasks.md#install-and-change-one-signature)
passed 47 tests. Both mappers detected the changed reservation argument.
The worker and SDK digests matched the registered inventory. The
`browser-wasm` and `browser-consumer` groups passed 54 and five Node checks
respectively, plus the Chrome acceptance flows. The cleanup tools passed
ten tests on temporary directories.

## 2026-12-13 — LeseLang 0.4.6 source release

The [implementation](https://github.com/Team-silvortex/leselang/commit/f2eaeea0e777c517de8215689e172a9e25bd8a23)
is pinned at `f2eaeea0e777c517de8215689e172a9e25bd8a23`. The `v0.4.6`
tag includes the subsequent registration and [upgrade guide](../versioning.md#upgrade-from-045-to-046).
On macOS arm64 we built the Release worker, packed JavaScript SDK and Wasm
module from that clean commit. The [candidate](0.4.6-candidate-macos-arm64.json)
and [registered](0.4.6-macos-arm64.json) inventories identify the same
artifacts. The registered set passed verification with `--require-baseline`.

On Node 24.6.0 the installed SDK passed 79 tests with no skips. With TypeScript
loading disabled, the JavaScript review example verified one completion.
The [installed task checks](portable-tasks.md#install-and-change-one-signature)
passed 47 tests with no skips. The Rust and TypeScript inventory tasks
agreed on readback and retained writes. Both mappers detected a renamed
argument. In both sequential modes, handlers with full cancellation signals
and those with only a commit gate agreed on cancellations, revoked grants
and lost replies. The worker and SDK digests matched the registered set.

The 0.4.5 and 0.4.6 workers returned byte-identical output for `--describe`
and `--describe-operations`. We kept the 0.4.5 callers fixed at
[`d75e82e`](https://github.com/Team-silvortex/leselang/commit/d75e82ece77d4b94a8488b8a32f8ee9b32f3f14a)
and tested them against the new components.

- Each of the four Node SDK and worker combinations passed 68 tests with
  no skips. The [0.4.0 caller](portable-tasks.md#run-040-callers) also
  passed 84 tests per combination with the 0.4.0 and 0.4.6 SDKs and workers.
- With either VM, the Rust counter returned 42 after two calls with
  977 Fuel remaining on Rust 1.98.0.
- All four SDK and worker combinations on CPython 3.14.3 agreed on seven
  scalar probes and five meter cases. The same compiled C# application on
  .NET SDK 10.0.201 produced identical reports across four assembly and
  worker combinations for 15 GUI and six operation cases.

In headless Chrome 158.0.8127.108 the installed SDK and Release worker
agreed with the offline Wasm pages. Both saved the draft once in ten
Effects. A confirmed save verified with 9,535 Fuel left. A pending
acknowledgement failed verification with 9,525 Fuel left and kept the one
write. Refreshing or closing the draft tab before the write prevented
the save. Closing it after the write preserved it. The replacement tab
received zero input or click events in all three cases.

The local `sh scripts/check.sh all` run passed, including 2,437 language
tests and 1,080 independent Rust Consumer and example checks. Rust, Node
and C# agreed on 15 GUI and six operation cases. Python, C and C++ agreed
on five scalar cases. The separate Wasm and cleanup suites passed 47 and
ten tests respectively. This run did not open native Tauri WebViews.

The [report](agents.md#2026-12-13--node-report-processing) and
[cancellation](agents.md#2026-12-13--node-cancellation-costs) measurements
used development SDKs with a fixed 0.4.5 worker. The latter recorded
9.14–10.13% lower median paired call durations on four inventory cases.
The benchmark build passed 17 worker tests and strict Clippy.

## 2026-12-13 — LeseLang 0.4.5 source release

The [source pin](../../project/version.json) is
[`d75e82ece77d4b94a8488b8a32f8ee9b32f3f14a`](https://github.com/Team-silvortex/leselang/commit/d75e82ece77d4b94a8488b8a32f8ee9b32f3f14a).
The `v0.4.5` tag includes the subsequent registration and
[upgrade guide](../versioning.md#upgrade-from-044-to-045). The Release
worker, packed JavaScript SDK and Wasm module came from the clean source
commit on macOS arm64. The [candidate](0.4.5-candidate-macos-arm64.json)
and [registered](0.4.5-macos-arm64.json) inventories identify the same local
artifacts. Verification with `--require-baseline` passed for the registered set.

On Node 24.6.0 the installed SDK passed 67 tests with no skips. With
TypeScript loading disabled, the JavaScript review example verified one
completion. The [installed task checks](portable-tasks.md#install-and-change-one-signature)
passed 35 tests with no skips, including 14 Rust and TypeScript inventory
pairs. They covered cancellation and revocation before and after a commit,
a lost reply and failed readback. Both mappers detected a renamed argument.
The worker and SDK digests matched the registered inventory.

The 0.4.4 and 0.4.5 workers returned byte-identical output for both
`--describe` and `--describe-operations`. With the 0.4.4 application
fixed at [its source pin](../versioning.md#development-snapshots), we
tested the following combinations.

- Each of the four Node SDK and worker combinations passed 68 tests with
  no skips, including both sequential modes. In a separate run the
  [0.4.0 caller](portable-tasks.md#run-040-callers) passed 84 tests per
  combination with the 0.4.0 and 0.4.5 SDKs and workers.
- The Rust embedded counter linked to the 0.4.5 VM on Rust 1.98.0. Two
  calls returned 42 with 977 Fuel remaining.
- On CPython 3.14.3 each SDK and worker combination passed seven scalar
  probes and produced identical results for five meter cases. On .NET SDK
  10.0.201 all four assembly and worker combinations agreed on 15 GUI and
  six operation evidence cases.

The Wasm suites passed 47 tests. In headless Chrome 158.0.8127.108 the
installed SDK and Release worker produced the same draft reports and DOM
state as the offline Wasm pages. Each path saved once with ten Effects.
A confirmed save verified with 9,535 Fuel left. A pending acknowledgement
failed verification with 9,525 Fuel left and retained the one save. In the
two-page workflow a stale display stopped the run after six Effects with
zero saves. Refreshing or closing the draft tab before the write cancelled
the workflow without saving. Closing it after the save preserved the write.
In all three cases the replacement tab received zero input and click events.

The local `sh scripts/check.sh all` run passed, including 2,437 language
tests and 1,080 independent Rust Consumer and example checks. Rust, Node
and C# agreed on all 15 GUI and six operation cases. Python, C and C++
agreed on all five scalar cases. The separate cleanup suite passed ten
tests. This run did not open native Tauri WebViews.

The [inventory comparison](agents.md#both-changes-against-044) used
development builds. Across four cases the median paired change in call
duration ranged from −2.58% to −1.59%. The v1 read p95 showed no consistent
direction. The separate benchmark build passed 17 worker tests and strict
Clippy. The Node exchange and tail checks passed 14 tests.

## 2026-12-13 — LeseLang 0.4.4 source release

The [release record](../../project/version.json) pins
[`d4cb8208bd2d32e6059a5331a549fbc64d6c5960`](https://github.com/Team-silvortex/leselang/commit/d4cb8208bd2d32e6059a5331a549fbc64d6c5960).
The `v0.4.4` tag includes the subsequent registration and
[upgrade guide](../versioning.md#upgrade-from-043-to-044). We built the
Release worker, JavaScript SDK archive and Wasm module from that clean
implementation commit on macOS arm64. The [candidate inventory](0.4.4-candidate-macos-arm64.json)
and [registered inventory](0.4.4-macos-arm64.json) contain identical artifact
digests. The registered set passed `--require-baseline`. These hashes
identify the local builds used for acceptance.

On Node 24.6.0 the installed SDK and worker passed 67 tests with no skips.
The plain JavaScript GUI test also verified exactly one completion with
TypeScript loading disabled. The [portable task check](portable-tasks.md#install-and-change-one-signature)
passed 35 tests with no skips, including 14 paired inventory cases.
Both mappers detected a renamed parameter. The worker and SDK matched
the registered digests. Repeated tasks covered fresh arguments, grants,
Fuel and receipts, cancellation, revocation and a lost reply after commit.

The 0.4.3 application used the [previous registered source](../versioning.md#development-snapshots).
The 0.4.3 and 0.4.4 workers produced byte-identical output for both
`--describe` and `--describe-operations`.

- The four combinations of installed Node SDK and worker passed 60 tests
  each with no skips. With the new SDK and old worker, a default or
  `sequential-v1` reservation committed once, used two Effects and had
  9,988 Fuel left. An explicit `sequential-v2` request failed the handshake
  with one launch, zero dispatches and zero writes. The SDK conservatively
  reported possible partial effects. There was no fallback. The new worker
  completed the same reservation in all three modes.
- The previous Rust embedded counter linked to the 0.4.4 VM on Rust 1.98.0
  and returned 42 after two calls with 977 Fuel left.
- On CPython 3.14.3 the four SDK and worker combinations passed seven scalar
  probes each and agreed on all five meter observations. On .NET SDK 10.0.201
  the previous C# application ran against both assemblies and both workers.
  All four combinations agreed on 15 GUI and six operation evidence cases.
- The [0.4.0 caller](portable-tasks.md#run-040-callers) also passed 84 Node
  application and wire tests per combination with the 0.4.0 and 0.4.4 SDKs
  and workers. Each worker's capability probes ran separately.

The local `sh scripts/check.sh all` run passed, including 2,437 language
tests and the independent Rust Consumer. Rust, Node and C# agreed on
15 GUI and six operation evidence cases. Python, C and C++ agreed on
five scalar cases. The optional exchange benchmark passed three worker
tests and four Node checks. The separate cleanup suite passed ten tests.
We built the offline Wasm pages. This run did not include a browser session.

The [compiled program comparison](agents.md#2026-12-13--compiled-program-reuse),
[Effect timings](agents.md#2026-12-13--inventory-effect-round-trips) and
[strict JSON comparison](agents.md#2026-12-13--strict-node-json-decoding)
refer to development builds. Replaying the archived data checks its
integrity. Timing a new installation requires a fresh measurement.

## 2026-12-13 — Portable task qualification

On macOS arm64 the [candidate trial](portable-tasks.md) used clean
`e774755` with the 0.4.3 worker and bridge. Both installed applications
agreed on 14 inventory cases. Both detected a renamed argument. The
[old caller checks](portable-tasks.md#run-040-callers) include the two
version-specific diagnostics differences and the one Rust repository
check excluded from a mixed tree. Three [paired runs](portable-tasks.md#paired-invocation-costs)
retain the initial tail latency spike and two follow-ups. This completes
the five [roadmap goals](../roadmap-0.5.0.md) for that source snapshot.
Publishing 0.5.0 remains a separate decision.

## 2026-12-13 — LeseLang 0.4.3 source release

The [release record](../../project/version.json) pins
[`2d3a610c45fe3f8e29eb3d06607cefaa7cec0843`](https://github.com/Team-silvortex/leselang/commit/2d3a610c45fe3f8e29eb3d06607cefaa7cec0843).
The `v0.4.3` tag includes the subsequent registration and
[upgrade guide](../versioning.md#upgrade-from-042-to-043). On macOS 27.0.1
arm64 we built the Release worker, packed JavaScript SDK and Wasm module
from the clean source commit. The [candidate inventory](0.4.3-candidate-macos-arm64.json)
and [registered inventory](0.4.3-macos-arm64.json) have identical artifact
digests. The registered inventory passed `--require-baseline`. These
digests identify the local acceptance build.

We installed the 0.4.3 SDK offline and ran 59 tests against the 0.4.3
worker on Node 24.6.0, with no skips. The tests covered generated inventory
tasks, [process reuse](../application-operations.md#reuse-a-worker-for-sequential-tasks),
the first GUI workflow and review tasks bound to one visit. The first GUI
workflow also verified one completion with TypeScript loading disabled.
The sequential tests covered worker rotation, fresh grants and receipts,
idle exit, cancellation, revoked permissions and a lost reply after commit.

For compatibility we used the [0.4.2 application sources](../versioning.md#development-snapshots).
The 0.4.2 and 0.4.3 Release workers returned byte-identical output for both
`--describe` and `--describe-operations`. The 0.4.3 worker lists the new
command in `--help` and confirms it at run time with a ready frame.

- The previous Node application passed all four installed SDK and worker
  pairings. With the 0.4.3 SDK and 0.4.2 worker the default mode reserved
  one item in two Effects with 9,988 Fuel left. Explicit reuse failed
  during the handshake, with zero writes and no second launch.
- On Rust 1.98.0 the previous embedded counter linked to the local 0.4.3
  VM and returned 42 after two calls with 977 Fuel left.
- On CPython 3.14.3 each of the four SDK and worker combinations passed
  seven scalar probes. All five meter observations matched across pairings.
- With .NET SDK 10.0.201 the previous C# application and SDK matched 15 GUI
  cases and six operation cases on both workers. The initial isolated copy
  lacked the host semantics fixtures. We restored them from the same 0.4.2
  revision and repeated the checks.

The local `sh scripts/check.sh all` run passed. It covered 2,437 language
tests, 14 Rust interface SDK tests,
1,018 independent Rust Consumer tests, 59 catalog agent tests and three
inventory benchmark tests. The JavaScript SDK and Tauri frontend passed
659 tests and the Node Consumer passed 300. Rust, Node and C# agreed
on 15 GUI and six operation cases. Python, C and C++ agreed on five
scalar cases. Both archived benchmark runs for each comparison verified
against their recorded samples. The separate cleanup suite passed ten tests.
The desktop checks ran without opening interactive WebViews.

The [paired latency samples](#2026-12-13--sequential-scalar-workers) below
come from the earlier development build. Sequential worker measurements
cover the Node host on macOS. [0.5.0 qualification](../roadmap-0.5.0.md#5-qualify-the-release-candidate)
remains open.

## 2026-12-13 — Sequential scalar workers

The development tree based on `2dff98e43e11f817293e72fd4e41452b59ce7778`
ran the [shared sequence](../../fixtures/application-operations/worker-reuse-v1.json)
on Apple M2, macOS 27.0.1 arm64, Rust 1.98.0 and Node 24.6.0. The registered
worker and the generated Node inventory Consumer used the same sequence.
One worker served a read, a reservation and a read of the updated ledger.
The last read returned `9007199254740998`. Both reads accepted one Effect
and retained 9,998 Fuel. The reservation accepted two Effects, retained
9,988 Fuel and supplied its verifier with ticket `9007199254740993`.
The next reservation lacked the write grant. The direct Node task host
refused it at preflight and the Rust wire test separately demonstrated
refusal at worker admission.

In independent interruptions the ledger retained zero reservations on
revocation or cancellation before commit and exactly one after commit.
Killing a worker with a committed ticket still in the handler also left
one reservation. The next read in a new process kept its own request 1
when a late callback finished. Closing the host or leaving it idle for
one second released the waiting worker with exit status zero.

The [Release comparison](../../benchmarks/worker-reuse/README.md) used worker
`4635429896d7b0e63c44921ef9da1948eb174be6b0ce9eb5e0aa6d434d545d26`
(SHA-256). Two runs each measured 100 pairs per task for the first call
and 100 for sustained use. With launches on calls 1 and 65, the sustained
median paired time fell by 88.79% and 89.60% for reads and by 86.81% and
87.08% for reservations. The first-call reductions were 9.46–10.60%.
The sequential caller can proceed after the scoped report and application
verification. The default caller waits for clean worker exit as well.

A separate local run alternated 1,024 reservations with 1,024 reads on
one persistent ledger. Every accepted ticket matched the corresponding
ledger row. All 32 workers exited normally and the final balance was
`9007199254739975`. This run checked retention across rotations and
contributed no samples to the latency comparison.

With the preserved 0.4.2 worker from the [binding trial](#2026-12-13--inventory-binding-costs),
the updated SDK completed a default reservation. Explicit reuse failed
the handshake with zero writes and no second launch. The task still
reported `possiblePartialEffects: true` because execution had begun.

```sh
cargo test --locked --offline --profile lean --target-dir target --manifest-path hosts/registered/Cargo.toml --test worker_reuse
node --test packages/javascript/test/worker-reuse.test.mjs consumer/javascript/tests/worker-reuse.test.mjs benchmarks/worker-reuse/run.test.mjs
```

The old worker emitted no ready frame, and the old SDK launched three
processes for the first three successful tasks. The first implementation
also accepted repeated sessions and killed a healthy idle child. After
correction, 8 Rust and 20 Node focused checks passed, including a stalled
second call and refusal of a concurrent one. The `registered`,
`consumer`, `javascript`, `node-consumer`, `dotnet-consumer`,
`scalar-consumers`, `operation-evidence`, `registered-gui`, `tauri-portable`,
`versions`, `docs` and `tensor` groups passed. Rust, Node and C# matched on
all six operation cases and all 15 GUI cases using the default transports.
Five Tauri desktop tests first failed to bind a loopback
listener. The desktop group passed with local listening allowed. The
separate interactive WebView test stayed disabled. Sequential reuse was
measured only with the Node entry and a local in-memory inventory.

## 2026-12-13 — Inventory binding costs

Two local runs used a working tree based on the 0.4.2 registration
`2dff98e43e11f817293e72fd4e41452b59ce7778` with the benchmark changes
present. The machine was an Apple M2 running macOS 27.0.1 arm64, Rust 1.98.0,
Node 24.6.0 and TypeScript 5.9.3. Both runs used the Release Rust example
`70255feb83b88cb9ffd29fa0f872996befe0a4b0f67ec23f01118f73721eafe8`
and worker `2ed9ff8e1a69c5da1770e9123a8cc650e47023ebb60bffc882e96fce7e89b551`
(SHA-256). The [trial](../../benchmarks/baselines/2026-12-13-macos-arm64/inventory-bindings/trial/summary.json)
and [repeat](../../benchmarks/baselines/2026-12-13-macos-arm64/inventory-bindings/repeat/summary.json)
include the SDK, fixture, driver, generated binding and raw sample digests.

Both bindings passed every measured read and reservation, including
verification of the ledger, exact integer result, accepted Effect count and
Fuel. Each run retained 100 pairs per task per host after 20 warmup pairs.
Rust sampled means of 100 calls. Node sampled individual invocations and
replayed the same programs separately to profile the worker. The eight
median paired changes ranged from −0.61% to +0.54%. See the
[timer boundaries, p95 and registration control](../../benchmarks/inventory/README.md).

No measured case was skipped. This trial used in-memory inventories and
local release builds. Clean candidate installation, signature drift and
0.4.0 caller qualification remain open for [0.5.0](../roadmap-0.5.0.md).

The focused regression checks were:

```sh
cargo test --manifest-path consumer/Cargo.toml --profile lean --target-dir target --locked --offline --example inventory_bindings
node --test benchmarks/inventory/*.test.mjs
```

The Rust test first saw zero of four expected timing rows. A negative
case then exposed acceptance of the wrong result type. The Node checks
exposed missing worker timings, duplicate expansion reports and a worker
phase total larger than its lifetime. All three Rust tests and six Node
tests passed after the fixes. The expansion probe runs explicitly during
measurement, including a separate two-sample check with
`RUST_TEST_THREADS=1` after single-threaded test output hid the report.
The `consumer`, `javascript`, `node-consumer`, `tensor`, `versions` and
`docs` check groups passed.

## 2026-12-13 — LeseLang 0.4.2 source release

The [release record](https://github.com/Team-silvortex/leselang/blob/v0.4.2/project/version.json) pins
[`acb3a4faf6e9119248ab9237d622b46a845bf8f4`](https://github.com/Team-silvortex/leselang/commit/acb3a4faf6e9119248ab9237d622b46a845bf8f4).
The `v0.4.2` tag includes the subsequent registration and upgrade guide.
The [candidate inventory](0.4.2-candidate-macos-arm64.json) and
[registered inventory](0.4.2-macos-arm64.json) identify the same packed
JavaScript SDK, worker and Wasm module built from that clean source on
macOS arm64. The registered inventory passed `--require-baseline`.
The digests identify this local acceptance build.

We installed the packed SDK offline and ran the [generated review
tasks](agents.md#2026-12-13--generated-review-tasks-across-visits) and
[first GUI workflow](../node-agent-host.md#first-gui-workflow) against
the release worker. All 45 tests passed on Node 24.6.0. The JavaScript
entry point also verified one completion with type stripping disabled.
A separate Git checkout using `core.autocrlf=true` initially changed the
nested review files and failed `generate-interface.mjs --check`. After
extending the LF rules to subdirectories, all six generated files matched
the original bytes. This checkout simulation ran on macOS.

We used application sources from the [0.4.1 pin](../versioning.md#development-snapshots)
for the compatibility checks.

- With Rust 1.98.0, an isolated copy of the previous counter linked to
  the 0.4.2 VM via a local path. It returned 42 after two calls with 977 Fuel left.
- The installed Node Consumer passed all four pairings of the 0.4.1 and
  0.4.2 SDK tarballs and workers, including a failure after a write and cancellation.
- On CPython 3.14.3, each of the four SDK and worker pairings passed
  seven scalar probes. All five meter observations matched across pairings.
- The 0.4.1 C# application and SDK built with .NET SDK 10.0.201. With
  each worker, the 15 GUI cases and six operation cases matched the shared
  fixtures and all three 0.4.2 Consumers, including retained writes after
  a lost reply.

The local `sh scripts/check.sh all` run passed. It covered 2,437 language
tests, 14 Rust interface SDK tests, 1,018 independent Consumer tests and
59 catalog agent tests. Rust, Node and C# agreed on 15 GUI cases and six
operation cases. Python, C and C++ agreed on five scalar cases. The
separate cleanup suite passed all ten tests. The [0.5.0 qualification
work](../roadmap-0.5.0.md) remains open.

## 2026-12-13 — LeseLang 0.4.1 source release

The [release record](https://github.com/Team-silvortex/leselang/blob/v0.4.1/project/version.json) pins
[`719e7c02dfdadea95ed5f6897b96d00fba62bed1`](https://github.com/Team-silvortex/leselang/commit/719e7c02dfdadea95ed5f6897b96d00fba62bed1).
The `v0.4.1` tag includes the subsequent registration and upgrade guide.
The [candidate](0.4.1-candidate-macos-arm64.json) and [registered inventory](0.4.1-macos-arm64.json)
identify the same worker, packed JavaScript SDK and Wasm bytes built
from that clean checkout on macOS arm64. The registered inventory passed
`--require-baseline`. These digests apply only to the local acceptance build.

We tested applications from the [0.4.0 source pin](../versioning.md#development-snapshots)
against the new implementation.

- An isolated copy of the Rust embedded counter used a local path to the
  0.4.1 VM. All five LeseLang crates resolved to 0.4.1. With Rust 1.98.0,
  the locked offline run returned 42 after two calls with 977 Fuel left.
- With Node 24.6.0, the 0.4.0 package test installed the packed bridge
  into a fresh application for each run. All four combinations of
  0.4.0 and 0.4.1 bridge and worker passed, including both mixed pairs.
  Each returned `9007199254740998` after two Effects, retained one
  publication after a post-write failure and added none on cancellation.
  The old worker was rebuilt from the 0.4.0 source.
- On .NET SDK 10.0.201, the 0.4.0 C# Consumer and SDK ran against
  the 0.4.1 worker. After adding the missing host-semantics fixture to
  the extracted test directory, the 15 GUI observations and six operation
  records matched the current Rust, Node and C# Consumers by case ID.
- On CPython 3.14.3, the 0.4.0 probes passed with all four combinations
  of the two SDK source trees and workers. Each pairing passed seven
  scalar probes and returned identical observations for five meter cases.
  Python and C# both reported `9007199254740993` and 9,994 Fuel after
  two Effects.

The [offline inventory comparison](agents.md#2026-12-13--one-offline-caller-on-two-inventory-hosts)
covers the new opt-in path. It checks outcomes and retained writes across
14 Rust and TypeScript pairs, including revocation, cancellation and lost replies.

The local `sh scripts/check.sh all` run passed through the cross-language
comparisons. The all-feature workspace passed 2,437 tests. The independent
Rust Consumer and catalog agent passed 1,077. Python, C and C++ agreed on
five scalar cases. Five Tauri tests then stopped at a denied loopback
bind. The full `tauri-desktop` group passed with localhost access, and
the remaining `smoke` group passed separately.

## 2026-12-13 — LeseLang 0.4.0 Developer Preview

The [release record](https://github.com/Team-silvortex/leselang/blob/v0.4.0/project/version.json) for this source preview
pins [`ec683971b77043b3c7cce6278f6706634a27108d`](https://github.com/Team-silvortex/leselang/commit/ec683971b77043b3c7cce6278f6706634a27108d).
The `v0.4.0` tag also includes the registration and guides. The
[registered inventory](0.4.0-macos-arm64.json) verified the same macOS
worker, bridge and Wasm bytes as the [candidate inventory](0.4.0-candidate-macos-arm64.json)
with `--require-baseline`. These hashes identify the local acceptance
build, and a downstream build needs its own inventory.

An independent Rust application on macOS arm64 fetched the public Git
dependency using an empty Cargo home. Its lockfile recorded all five
LeseLang crates at 0.4.0 and the pinned SHA. With Rust 1.98.0,
`cargo run --locked --offline` returned 42, two calls and 977 Fuel.

[GitHub Actions #46](https://github.com/Team-silvortex/leselang/actions/runs/49033805317)
passed all seven jobs on that implementation commit. The native
[Ubuntu](https://github.com/Team-silvortex/leselang/actions/runs/49033805317/job/150823770621)
and [macOS](https://github.com/Team-silvortex/leselang/actions/runs/49033805317/job/150823770616)
jobs each confirmed identical Python, C11 and C++17 observations across
all five scalar cases. Both TypeScript host jobs passed. The following
.NET 10.0.201 Consumer jobs matched across all 25 cases by fixture ID.

| Platform | GUI | Operation evidence | Interruptions | Two-Effect result | Fuel left |
| --- | ---: | ---: | ---: | ---: | ---: |
| [Windows Server 2022](https://github.com/Team-silvortex/leselang/actions/runs/49033805317/job/150823770633) | 15 | 6 | 4 | 9007199254740993 | 9994 |
| [Ubuntu 26.04.1](https://github.com/Team-silvortex/leselang/actions/runs/49033805317/job/150823770617) | 15 | 6 | 4 | 9007199254740993 | 9994 |
| [macOS 26.7.3](https://github.com/Team-silvortex/leselang/actions/runs/49033805317/job/150823770615) | 15 | 6 | 4 | 9007199254740993 | 9994 |

Worker exit and caller cancellation each left zero commits before the
write and one after it. No interruption produced a successful report
or a tail read. Fresh lookups found a receipt only for a committed write.

[Upgrade from 0.3.8](../versioning.md#upgrade-from-038-to-040) ·
[Local first run, old Consumers and browser checks](#2026-12-13--leselang-040-source-candidate)

## 2026-12-13 — LeseLang 0.4.0 source candidate

The frozen implementation is `ec683971b77043b3c7cce6278f6706634a27108d`.
This [candidate inventory](0.4.0-candidate-macos-arm64.json) records its
clean checkout and the digests of the Release worker, Release Wasm module
and packed `@leselang/bridge@0.4.0`. The registered baseline at build time
was [0.3.8](0.3.8-macos-arm64.json). Both artifact sets verified against
their inventories. A separate registration rehearsal checked the proposed
0.4.0 pin against Git history and the same three candidate artifacts with
`--require-baseline`. The rehearsal left the published pin unchanged.

### First run from a source archive

On macOS 27.0.1 arm64, a fresh home directory, Cargo home and npm cache
exercised the [quick start](../../README.md#try-it) with Rust 1.98.0,
Node 24.6.0 and npm 11.5.1. A separate fetch for the worker completed
its locked dependencies. With `CARGO_TARGET_DIR` set elsewhere, the
documented commands still ran the local binaries from `target/lean`.
The CLI returned `42`. Two authorized prints produced `first` and
`second`. With no grant it produced no application output and reported
`LSC0001`. The worker reported 0.4.0, the registered GUI catalog and
scalar protocol v4 before opening a session.

Each [review button run](../node-agent-host.md#first-gui-workflow) began
with a pending review. A fresh read matched the application's own state
in all three cases.

| Grant and handler | Exit | Writes | Readback | Verified |
| --- | ---: | ---: | --- | --- |
| Read only | 1 | 0 | pending | No |
| Click allowed | 0 | 1 | done | Yes |
| Click allowed, error after commit | 1 | 1 | done | No |

### Upgrade from the 0.3.8 implementation

Application sources came from `7a2cc85c1d9a315cb70fedaaaa4895e37aed6179`.

| Application | Pairing and observed result |
| --- | --- |
| Rust | All 68 embedding, diagnostic, receipt, operation evidence and logging checks passed after refreshing the five local LeseLang dependencies. |
| Node | The installed 0.3.8 bridge worked with the 0.4.0 worker and the 0.4.0 bridge with the 0.3.8 worker. The new Consumer passed with both new components. |
| C# | One application compiled against 0.3.8 on .NET SDK 10.0.201 loaded the DLL from each NuGet package with the new worker. Both runs agreed on 15 GUI, six operation evidence, four interruption, two failure and nine lost-reply cases. |
| CPython 3.14.3 | All four pairings of installed 0.3.8 and 0.4.0 wheels and workers passed seven scalar probes and five meter cases each. |
| CPython 3.8.20 | At the declared minimum minor version, the installed 0.4.0 wheel and new worker passed the same seven probes. All five meter observations matched 3.14.3. |

C# and Python returned `9007199254740993` with 9,994 Fuel after two
Effects. The 0.4.0 NuGet package SHA-256 was
`aa0874af704e6fc9104ad645f170ca46b7b078fdfde3b5579a13438a524b92bf`.
The 0.4.0 wheel SHA-256 was
`b3577e51bb58df8ce17be7c1e12ede68a5837b36d6778d8e89bd17f23be4bfab`.

### Independent application and local regression

A separate Rust application pinned the full candidate SHA through a
local Git URL. Cargo recorded `leselang-vm 0.4.0` at that revision.
After fetching the lockfile's dependencies, the
[embedded counter](../../crates/leselang-vm/examples/embedded_counter.rs)
ran offline with value 42, two calls and 977 Fuel left.

On the frozen checkout, `sh scripts/check.sh all`, `browser-consumer`
and `browser-wasm` passed. The all-feature language workspace recorded
2,437 passing tests. The independent Rust Consumer and its catalog
agent recorded 1,055. These are counts from the corresponding Cargo
test commands in this run.

- Rust, Node and C# agreed on all 15 registered GUI and six operation
  evidence cases. A lost save reply left one write and no submitted job.
  A stale result failed verification even after a successful submission.
  Python, C11 and C++17 agreed on the five meter cases listed below.
- In Chrome 158.0.8127.108, the native worker and offline Wasm module
  produced the same two draft outcomes. Each ran 10 Effects and saved once.
  Success left 9,535 Fuel. Missing acknowledgement left 9,525 Fuel
  and failed verification. In the receipt job, the human draft `37 N`
  survived, the job was submitted once and its failure after reopening
  displayed no previous result.
- A stale ticket display stopped the workflow before any draft input.
  Refreshing or closing the draft tab before the write left it unsaved.
  Closing after the save retained that write. The replacement page
  received zero input and click events in all three interruptions.
- The explicit macOS [Tauri WebView test](../../hosts/tauri/tests/native_exit.rs)
  opened the sample host twice. Each instance performed nine Effects,
  saved once and left the other button untouched. A true final predicate
  exited with status 0 and a false one with status 1. No external desktop
  application or live model service was used.

## 2026-12-13 — Linux scalar Consumers on the preceding revision

[Ubuntu job, step 17](https://github.com/Team-silvortex/leselang/actions/runs/49030276857/job/150812366336#step:17:1)
in CI run 45 tested `f973e310f4f430e028145995a1aba9222c449500`
with the 0.3.8 worker on Ubuntu 26.04.1 x86-64, Rust 1.98.0 and
libcjson-dev 1.7.19-2. The C11 and C++17 probes compiled and ran
against the copied public header and codec. Both applications and
the Python source Consumer used worker protocol v4. All three agreed
on each [shared case](../../fixtures/application-operations).

| Case | Add calls | Read calls | Commits | Final balance |
| --- | ---: | ---: | ---: | ---: |
| Two Effects | 1 | 1 | 1 | 9007199254740993 |
| Missing grant | 0 | 0 | 0 | 9007199254740992 |
| Invalid result after write | 1 | 0 | 1 | 9007199254740993 |
| Reach unsigned maximum | 1 | 1 | 1 | 18446744073709551615 |
| Overflow | 1 | 0 | 0 | 18446744073709551615 |

The codec, Consumer sources, shared cases and comparison script were
unchanged in the candidate. This CI run establishes Linux coverage
for those contracts. It cannot establish a CI result for the later 0.4.0 commit.

## 2026-12-12 — LeseLang 0.3.8 downstream upgrade

The clean macOS arm64 implementation commit
[`7a2cc85c1d9a315cb70fedaaaa4895e37aed6179`](https://github.com/Team-silvortex/leselang/commit/7a2cc85c1d9a315cb70fedaaaa4895e37aed6179)
produced the 0.3.8 Release worker, Release Wasm module and packed
`@leselang/bridge@0.3.8`. The [inventory](0.3.8-macos-arm64.json)
verified all three with `--require-baseline`. Rebuilding these components
requires a new inventory. The [0.3.7 inventory](0.3.7-macos-arm64.json)
also matched the previous artifacts before the comparison.

The previous application sources came from
`14b6ff25f3d7e17f66d82c6cc6b9c324f09cc94d`. The checks used Rust 1.98.0, Node
24.6.0, .NET SDK 10.0.201 and Python 3.14.3.

| Application | Pairing and observed result |
| --- | --- |
| Rust 0.3.7 | All 68 embedding, diagnostic, receipt, operation evidence and logging tests passed after updating only the five local LeseLang dependencies to 0.3.8. |
| Node 0.3.7 | Installed-package workflows passed with the old bridge and new worker, then the new bridge and old worker. The 0.3.8 Consumer passed with both new components. |
| C# compiled against 0.3.7 | Using the 0.3.8 worker, the same application loaded the Operations DLL from each NuGet package. Both returned `9007199254740993` and 9,994 Fuel. Observations agreed across 15 GUI, six operation evidence and four interruption cases. |
| Python 0.3.7 | All four pairings of the two installed wheels and two workers passed seven scalar probes and five meter cases each, including the unsigned 64-bit maximum and the retained write after an invalid result. |

Node passed 47 Wasm and workflow checks and two SDK copy checks.
Chrome 158 compared native and offline Wasm execution. Each draft case
performed one write and 10 Effects. Success left 9,535 Fuel. A missing
acknowledgement failed verification with 9,525 Fuel and preserved the
draft. The receipt job preserved the human draft `37 N`, submitted once
and displayed no previous result when the reopened job failed.

The [independent application recovery checks](#2026-12-12--interrupted-cancellation-intent)
exercise a local Rust Consumer with cooperating processes. Persistence
and recovery decisions remain with the host.
[Upgrade instructions](../versioning.md#upgrade-from-037-to-038) ·
[Shared Rust tests](#2026-12-12--shared-rust-tests-and-local-storage)

## 2026-12-12 — Reclaiming acknowledged reports

On macOS arm64 with Rust 1.98.0, the [independent Rust Consumer](../../consumer/tests/support/native_report_retirement.rs)
ran on a working tree based on `20270bc`. The driver collected 32
terminal reads of a panel execution. Two callers each acknowledged 16
in reverse order. The two earlier requests stayed unacknowledged.

| Measurement | Request directories | Regular files | Logical bytes | Allocated file blocks in KiB |
| --- | ---: | ---: | ---: | ---: |
| Before the batch | 2 | 6 | 940 | 20 |
| After collecting 32 replies | 34 | 70 | 15,781 | 276 |
| After both callers acknowledged | 2 | 6 | 977 | 20 |

The measurement includes request logs, reports, the index and its lock.
It excludes directory metadata and application records. Allocated bytes
are the sum of `st_blocks × 512` for those regular files. The batch
released 64 files, 32 directories and 256 KiB of file blocks. File
lengths can vary with PID digits and acknowledgement order.

| Focused failure observed during development | Verified behavior |
| --- | --- |
| Collection left every report and log on disk. | A separate acknowledgement releases only the selected request. |
| After retiring 5 then 4, three drivers allocated `[4, 5, 6]`. | The original, previously opened and reopened handles all reserve distinct numbers above 5. |
| Changing one unit of Fuel after collection allowed deletion of the replacement. | The caller must confirm the original execution and exact report bytes. Duplicate and foreign acknowledgements fail. |
| A process died after deleting the report, leaving a log and directory behind. | The next acknowledgement finishes the committed cleanup before recording a new one. |
| An unpublished index blocked later acknowledgements. | A new acknowledgement rebuilds the staging file using the committed index. The earlier unconfirmed report and log survive. |
| Cleanup could only finish on a subsequent request. | The reopened host can explicitly finish twice with no new request, even while reads remain revoked. |

The [host storage trial](../architecture.md#reclaiming-acknowledged-reports)
killed a real driver after syncing the temporary index, after publishing
it, and after each removal of the report, log and directory. With two
recovered panel receipts, the completed, failed and cancelled cases
kept 0, 1 and 59 Fuel respectively. Both panels retained one write each.
Dispatch stopped at 13 for success and failure, and at 12 for cancellation.
The other reader's files, checkpoint, application records and ledger
remained unchanged. These checks concern host storage only. The public
VM, worker protocol and SDKs did not change.

All seven focused tests passed in three consecutive runs. The full
Rust Consumer group passed 1,055 tests and strict Clippy. A separate
single-threaded run passed all 149 process recovery tests.

```sh
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test native_host_pipeline process_reopen::external::overlap::write_publication::reconciliation::pair::parent::report_handoff::retirement:: -- --nocapture
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test native_host_pipeline process_reopen:: -- --test-threads=1
sh scripts/check.sh consumer
```

## 2026-12-12 — Lost acknowledgement after report publication

On macOS arm64 with Rust 1.98.0, the [independent Rust Consumer](../../consumer/tests/support/native_report_handoff.rs)
ran on a working tree based on `20270bc`. The driver killed a real
child after the report rename and before a successful exit. The caller
already waited for the child it launched. Killing that child alone did
not cause the caller to accept its report.

To reproduce PID reuse deterministically, the driver substituted the
next real child's PID in the earlier report. Late delivery was injected
separately by placing an earlier report at the new request's destination.
The tests did not wait for the OS to recycle a PID.

| Focused failure before each fix | Result after the fix |
| --- | --- |
| A new refusal overwrote an unacknowledged success for the same phase and PID. | The new report and log have a separately reserved directory. The old bytes survive. |
| A delayed inspection reported both receipts missing after the application had restored member 12. | The caller rejects the earlier request number. A fresh inspection finds member 12's receipt and member 11 still outstanding. |
| With matching local request numbers and PIDs, another execution's success hid a Fuel failure. | The report must match the execution. The two stores independently allocated the same request number in the final test. |
| The caller switched stores while waiting for a panel report and collected a counter result. | The caller checks the execution and phase it selected at launch, before opening a report. Both ledgers remain unchanged. |

In the [reopen check](../architecture.md#matching-a-published-report-to-its-request),
the driver revoked the grant, observed a refusal, regranted authority
and reopened the store with a fresh request counter. The new request
skipped all reserved directories. The unacknowledged report, checkpoint,
parent ledger and both application records remained byte-for-byte intact.
Each panel retained one write.

| Initial Fuel | Fresh result | Remaining Fuel | Dispatch log |
| --- | --- | --- | --- |
| 246 | Completed with `seedC!oldCnewColdAnewA` | 0 | `[10, 11, 12, 13]` |
| 245 | Failed without a value | 1 | `[10, 11, 12, 13]` |
| 246 | Cancelled before the successor | 59 | `[10, 11, 12]` |

These checks cover cooperating processes in a host-private directory.
They exercise the Consumer's local report files. The public worker
protocol, SDKs and VM are unchanged.

All five focused tests passed, including three repeated runs of the
group. The full Rust Consumer group passed 1,048 tests and strict
Clippy. The single-threaded run passed all 142 process recovery tests.

```sh
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test native_host_pipeline process_reopen::external::overlap::write_publication::reconciliation::pair::parent::report_handoff::
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test native_host_pipeline process_reopen:: -- --test-threads=1
sh scripts/check.sh consumer
```

## 2026-12-12 — Revocation before report delivery

On macOS arm64 with Rust 1.98.0, the independent Rust Consumer on a
working tree based on `20270bc` paused real child processes at three
points. The [panel test](../../consumer/tests/support/native_external_parent_decision.rs)
reused the two recovered receipts and rebuilt parent recording from the
[terminal Fuel trial](#2026-12-12--terminal-fuel-after-the-last-write).

| Pause | Observation |
| --- | --- |
| After consuming the final cached reply, still inside recovery | Revocation followed by regrant stopped the old verifier. Another opener could proceed once recovery ownership ended. |
| After verification, before handing off the report | Before the fix, the revoked child returned `seedC!oldCnewColdAnewA` and zero Fuel. With the fix it returned only a refusal, even when a fresh reader had already retrieved the result under a replacement grant. |
| After syncing the report, before rename | The controller could not confirm revocation until the worker published or exited. Killing the worker left an unpublished file. Fresh reads ignored those bytes. |

The [delivery check](../architecture.md#delivering-a-verified-result-under-the-original-grant)
preserved each panel's single write, the checkpoint, application records
and parent ledger. Fresh continue and cancel requests agreed on the
previously published outcome.

| Initial Fuel | Terminal | Remaining Fuel | Dispatch log after fresh reads |
| --- | --- | --- | --- |
| 246 | Completed | 0 | `[10, 11, 12, 13]` |
| 245 | Failed without a value | 1 | `[10, 11, 12, 13]` |
| 246 | Cancelled before the successor | 59 | `[10, 11, 12]` |

The same gap initially exposed the [two-Effect counter](../../consumer/tests/support/native_revocation.rs)
result `19` with 9,903 Fuel left and [both panel observations](../../consumer/tests/support/native_external_write_pair.rs)
with status `WriteInterrupted`. Both paths now withhold all payload fields.
If the application has already reconciled one receipt, a new inspection
sees that receipt and the outstanding sibling.

The first delivery check also refused a legitimate winner while a
competing reader briefly held the grant lock. The [contention test](../../consumer/tests/support/native_concurrent_reopen.rs)
now verifies delivery under an unchanged grant and refusal if the grant
changed during the wait. These are host fixture checks. The public VM,
worker protocol and SDKs did not change.

All seven added tests passed. The full Rust Consumer group passed
1,043 tests and strict Clippy. A separate single-threaded run passed
all 137 process recovery tests.

```sh
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test native_host_pipeline delivery
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test native_host_pipeline process_reopen::external::overlap::write_publication::reconciliation::pair::parent::
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test native_host_pipeline process_reopen:: -- --test-threads=1
sh scripts/check.sh consumer
```

## 2026-12-12 — Terminal Fuel after the last write

On macOS arm64 with Rust 1.98.0, the [independent Rust Consumer](../../consumer/tests/support/native_external_parent_decision.rs)
measured the uninterrupted panel program on a working tree based on
`20270bc` with the parent recovery changes. The driver recovered both
missing receipts, rebuilt the interrupted parent recording and killed
the owner after successor 13 committed but before terminal publication.

| Initial Fuel | Checkpoint Fuel | Uninterrupted, resumed and replayed outcome | Remaining Fuel |
| --- | --- | --- | --- |
| 245 | 58 | Failed, no value | 1 |
| 246 | 59 | Completed with `seedC!oldCnewColdAnewA` | 0 |

The final charge could not fit in the smaller budget. A failed
[Fuel charge](../../crates/leselang-runtime-core/src/fuel.rs) leaves the
balance intact. Both runs retained one write per panel and exactly
`[10, 11, 12, 13]` in the dispatch log. A late cancellation could not
settle either pending run. Revocation blocked both requests. With fresh
authority, explicit resume matched the control. Subsequent continue and
cancel requests returned that same result without changing the files.

Three [focused tests](../../consumer/tests/support/native_group_handoff.rs)
initially reproduced incorrect reads.

| Changed evidence | Initial observation |
| --- | --- |
| Substitute the neighboring budget's terminal | A run with 245 Fuel returned the successful panel result. |
| Change only the terminal balance within the checkpoint limit | The cancellation reader reported zero Fuel for a failure with one unit left. |
| Remove successor 13 and restore the matching earlier panel state | A failure was still accepted despite the missing receipt. |

After [read-only verification](../architecture.md#verifying-terminal-fuel-against-receipts)
all three tests refused the inconsistent histories. The exchange test
covered both directions on the counter and panel hosts with `Seq` and
`All`. Restoring the original records allowed both readers to return the
correct outcome. These checks assume a trusted checkpoint and cooperating
local processes. They do not authenticate storage or change the public VM.

All four focused tests passed, including the three original failure
cases. The Consumer group passed 1,036 tests and strict Clippy. A
single-threaded rerun of all 130 process recovery tests also passed.

```sh
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test native_host_pipeline process_reopen::external::overlap::write_publication::reconciliation::pair::parent::one_unit_of_fuel_separates_success_and_failure_after_the_last_write -- --nocapture
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test native_host_pipeline process_reopen::handoff::a_terminal_from_the_neighboring_fuel_budget_cannot_replace_the_real_outcome
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test native_host_pipeline process_reopen::handoff::terminal_fuel_must_be_exact_even_when_the_outcome_is_unchanged
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test native_host_pipeline process_reopen::handoff::a_failed_terminal_cannot_hide_a_missing_successor_receipt
sh scripts/check.sh consumer
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test native_host_pipeline process_reopen:: -- --test-threads=1
```

## 2026-12-12 — Parent decision after receipt recovery

On macOS arm64 with Rust 1.98.0, the [independent Rust Consumer](../../consumer/tests/support/native_external_parent_decision.rs)
ran on a working tree based on `20270bc` with the two-receipt changes.
After recovering 12 and then 11, the driver killed the parent recorder
halfway through the file, after sync or after replacement. At the first
two stops both decisions were refused until explicit rebuilding. At the
last stop the published rows survived the lost acknowledgement.

At each stop the driver exercised three controlled process interleavings
and released two readers of the same checkpoint together in a separate run.

| Owner paused | Competing request | Result after releasing the owner | Dispatch trace |
| --- | --- | --- | --- |
| Before cancellation intent | Continue | Cancelled, 9,813 Fuel, no value | `[10, 11, 12]` |
| Before dispatch of 13 | Cancel | Completed, 9,754 Fuel | `[10, 11, 12, 13]` |
| After 13 committed, before terminal publication | Cancel | Same value and Fuel as uninterrupted execution | `[10, 11, 12, 13]` |

The competing process could not change the ledger while the owner was
paused. With simultaneous release a later reader could also observe the
published decision. Only one terminal outcome was visible. Replaying
both choices left the ledger unchanged. The checkpoint, both application
records and both panel files remained byte-identical. Each panel had
one write, and rows 11 and 12 retained the same receipt IDs.

Two focused tests initially failed. Killing the owner after 13 committed
let a late cancellation report 9,813 Fuel, 59 more than the uninterrupted
result. Separately, [replaying a previously stored cancellation](../../consumer/tests/support/native_group_handoff.rs)
alongside 13 returned a cancelled result with 9,878 Fuel in the first
counter case. The [checkpoint boundary check](../architecture.md#continuing-or-cancelling-after-parent-recording)
now refuses the late request and preserves the successor receipt for
explicit resume. A contradictory stored cancellation, with or without a
terminal reply, blocks both requests for `Seq` and `All` on the counter and
panel hosts. Neither case modifies the public VM or SDK contract.

Both regressions passed with their original fixtures. Five additional
runs of the simultaneous start covered all three interruption points
each time. The Consumer group passed 1,032 tests and strict Clippy. A
single-threaded rerun of the 126 process recovery tests also passed.

```sh
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test native_host_pipeline process_reopen::external::overlap::write_publication::reconciliation::pair::parent::a_late_cancellation_cannot_refund_an_already_committed_successor
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test native_host_pipeline process_reopen::handoff::a_committed_successor_excludes_old_checkpoint_cancellation_records
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test native_host_pipeline process_reopen::external::overlap::write_publication::reconciliation::pair::parent::
sh scripts/check.sh consumer
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test native_host_pipeline process_reopen:: -- --test-threads=1
```

## 2026-12-12 — Two missing panel receipts

On macOS arm64 with Rust 1.98.0, the [independent Rust Consumer](../../consumer/tests/support/native_external_write_pair.rs)
ran in a working tree based on `20270bc`. The driver stopped the caller,
then killed writer 12 after file sync and writer 11 halfway through
receipt publication. It removed both temporary files. Inspection still
found `seedB` on panel 11 and `seedC` on panel 12, each written once.
Initially, even after the application confirmed both results,
`reconcile-write` refused to publish the selected receipt.

With [paired confirmation](../architecture.md#reconciling-two-missing-panel-receipts),
the same test passed in both orders. At each step the driver compared
the caller's report with the published application records.

| After recovery step | Published evidence | Parent |
| --- | --- | --- |
| Inspect both changes | No receipts | `write_interrupted`. No cancellation, continuation or recording. |
| Confirm both results and select one member | One fresh ID for the original request | Still `write_interrupted`. Replaying or retargeting the pair confirmation failed. |
| Confirm the other result against the first receipt | Both IDs, first receipt unchanged | `reserved`. A selection containing just one receipt failed. |
| Record both receipts | Rows 11 and 12 in declaration order | `recorded`. No terminal value or successor dispatch. |

In a separate run the driver killed the first reconciler after sync,
then its replacement after publication and before acknowledgement.
The published ID survived revocation, regrant and a further interruption
while syncing the other receipt. Neither synced temporary ID could
substitute for a published one. A competing process could not take
ownership, and a paused owner could not use a new grant to publish the
other target. Mixed executions, incomplete confirmations, swapped members,
invisible replies and a zero-write sibling all failed before publication.

Both panel files remained byte-for-byte unchanged. Dispatches stayed at
`[10, 11, 12]` through recording. Explicit continuation dispatched only
13 and matched uninterrupted execution. Cancellation retained checkpoint
Fuel and suppressed 13. Terminal replay added no dispatch. The trial
assumes cooperating local processes and trusted storage. The application
must independently attest to both replies.

All five new cases passed within the 17 write-publication tests. The
Consumer group passed 1,028 tests and strict Clippy. A single-threaded
rerun of all 122 process recovery tests also passed.

```sh
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test native_host_pipeline process_reopen::external::overlap::write_publication::reconciliation::pair::two_missing_receipts_are_reconciled_one_at_a_time_before_the_parent_can_choose
sh scripts/check.sh consumer
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test native_host_pipeline process_reopen:: -- --test-threads=1
```

## 2026-12-12 — Panel receipt reconciliation

On macOS arm64 with Rust 1.98.0, the [independent Rust Consumer](../../consumer/tests/support/native_external_write_reconciliation.rs)
ran in a working tree based on `51d8e99`. The first test removed the synced
temporary receipt after writer 11 exited. Even with fresh authority and
explicit application confirmation, recovery initially refused to restore
the receipt.

With [explicit reconciliation](../architecture.md#reconciling-a-missing-panel-receipt),
the application issued a fresh ID for the original request. The parent
rejected the old staged ID and recorded the published pair in declaration
order only after explicit selection. Continuation dispatched only successor
13. With 12 as the interrupted member, a foreign staging file supplied no
reply. Explicit parent cancellation preserved both writes and checkpoint Fuel.

The driver interrupted the same reconciliation at three successive points.
It checked the worker PID and target before each kill. The panel files
remained byte-for-byte unchanged, with `seedB` and `seedC` each written once.
The parent checkpoint, pending reservation, committed prefix, sibling
receipt and dispatch trace `[10, 11, 12]` also stayed intact.

| Reconciler stopped | Observation after restart |
| --- | --- |
| After half the receipt | Inspection reported `write_interrupted`. The parent refused the incomplete pair. |
| After file sync | The complete temporary ID could not settle the parent. Regrant invalidated the prior confirmation. |
| After replacement | The new published ID survived lost acknowledgement and removal of the confirmation. A second publication was refused. |

Another test paused an owner after admission. A competing process could
not reconcile the write. Revocation and regrant prevented the old owner
from using a replacement confirmation. A new owner then succeeded.
Changed request identity, panel data, sibling receipt, invisible or
mismatched replies and incomplete confirmations were refused. With the
sibling still waiting or with both receipts missing, inspection remained
available and single-member reconciliation failed.

The trial covers cooperating local processes and trusted storage. The
application supplies its own confirmation. The test does not establish
recovery across power loss or network storage failure.

All six reconciliation tests passed, including the original refusal case
with the same application confirmation. The Consumer group passed 1,023
tests and strict Clippy. A separate single-threaded run passed all 117
process recovery tests.

```sh
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test native_host_pipeline process_reopen::external::overlap::write_publication::reconciliation::
sh scripts/check.sh consumer
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test native_host_pipeline process_reopen:: -- --test-threads=1
```

## 2026-12-12 — Interrupted success receipt

On macOS arm64 with Rust 1.98.0, the [independent Rust Consumer](../../consumer/tests/support/native_external_write_publication.rs)
ran in a working tree based on `51d8e99`. A control first reproduced false
cancellation. Panel 11 had changed to `seedB`, yet restoring the old waiting
record let the application accept `cancel-member`. The dispatch trace
`[10, 11, 12]` could not establish which panels had changed.

The application now saves a [separate panel record](../architecture.md#interrupted-success-receipt)
before publishing its reply. After panel 12 committed and the caller exited,
the driver released writer 11, checked its PID, member and publication point,
then killed it before acknowledgement. The driver read each panel directly
and compared the observations with a freshly authorized inspection.

| Writer 11 stopped | Panel 11 | Panel 12 | Inspection and permitted action |
| --- | --- | --- | --- |
| Halfway through the receipt | `seedB`, 1 write | `seedC`, 1 write | `write_interrupted`, only 12 has a receipt. Inspect only. |
| After sync, before replacement | `seedB`, 1 write | `seedC`, 1 write | Same observation, even when the complete temporary receipt was selected. |
| After replacement | `seedB`, 1 write | `seedC`, 1 write | `reserved`, both original receipts available for explicit recording. |

Revocation blocked inspection. After regrant, removing the temporary
file at either earlier stop preserved both counts, the original sibling
receipt, the checkpoint and the pending parent. Repeated delivery,
recording, cancellation and continuation were refused. Stopping writer 12
after sync instead preserved 11's receipt.

After replacement, the parent recorded both receipts once in declaration
order. Explicit continuation dispatched only successor 13. Explicit
cancellation retained checkpoint Fuel and both writes. Terminal replay
added no dispatch. Changed or missing panel records blocked both recording
and replay. These tests assume cooperating processes and trusted local
storage. They do not exercise power loss, network storage or recovery of
an unpublished success reply.

All six focused tests passed. The Consumer group passed 1,017 tests
and strict Clippy. A separate single-threaded run repeated all 111
process recovery tests successfully.

```sh
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test native_host_pipeline process_reopen::external::overlap::write_publication::
sh scripts/check.sh consumer
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test native_host_pipeline process_reopen:: -- --test-threads=1
```

## 2026-12-12 — Interrupted cancellation intent

On macOS arm64 with Rust 1.98.0, the working tree based on `eff505f`
ran the [independent Rust Consumer](../../consumer/tests/support/native_external_intent_publication.rs).
The VM caller had exited, panel 12 had committed and writer 11 was
waiting. The driver killed the application during publication of its
intent to cancel 11, before any cancellation ID was staged. It checked
the process ID, target, publication point and both panel records.

| Process stopped | Inspection after restart | Panel 11 | Panel 12 |
| --- | --- | --- | --- |
| Halfway through writing the intent | `intent_interrupted` | `seedA`, 0 writes | `seedC`, 1 write |
| After sync, before replacement | `intent_interrupted` | `seedA`, 0 writes | `seedC`, 1 write |
| After replacement, before staging cancellation | `member_interrupted` | `seedA`, 0 writes | `seedC`, 1 write |

The delayed writer initially stopped at all three cuts while the files
remained present. Removing the synced temporary intent before releasing
the writer exposed a real write to 11. Inspection refused a partial
intent and the existing reconciliation action could not rebuild it.
A later control found that inspection accepted a malformed hold marker.

With a [separate hold and explicit confirmation](../architecture.md#interrupted-cancellation-intent),
the writer remained blocked even when temporary bytes disappeared.
Recovery rebuilt the intent from the waiting record and sibling receipt
after checking the current grant. It rejected a changed writer PID, a
different receipt ID, mixed publications, an invalid hold and an old
confirmation. An owner admitted before revocation could not use a fresh
confirmation supplied after regrant. Another process could not advance
the same recovery while that owner was paused.

The driver repeated all three cuts during confirmation. A published
intent survived a lost acknowledgement. Only the next explicit
application action issued a cancellation ID. Reversing the target left
11 at `seedB` with one write and 12 at `seedA` with zero writes. Parent
cancellation and terminal replay retained checkpoint Fuel, no result
value and the dispatch trace `[10, 11, 12]`.

The trial assumes cooperating processes and trusted local storage that
retains the hold and published application records. It covers process
exit. Power loss and network storage remain untested.

All 10 focused tests passed within the 71 external receipt tests. The
full Consumer group passed 1,011 tests and strict Clippy. A separate
single-threaded run passed all 105 process recovery tests.

```sh
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test native_host_pipeline process_reopen::external::overlap::cancellation::intent::
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test native_host_pipeline process_reopen::external::
sh scripts/check.sh consumer
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test native_host_pipeline process_reopen:: -- --test-threads=1
```

## 2026-12-12 — Interrupted application cancellation

On macOS arm64 with Rust 1.98.0, the working tree based on `eff505f`
ran the [independent Rust Consumer](../../consumer/tests/support/native_external_cancel_publication.rs)
with two panel writers. After member 12 committed, the driver stopped
its process and the VM caller. It left writer 11 alive while killing
the application process that was publishing the cancellation of 11.
Each interruption during publication used a marker with the process
ID, member and publication point. A fresh process inspected the records.

The first focused run with the new interruption points let writer 11
commit after cancellation stopped. A check for the temporary file
prevented that write, but a separate test that removed the file before
releasing writer 11 still observed one write. Inspection also reported
an ordinary reservation, and the existing cancellation action could
not settle the interruption.

The [application intent](../architecture.md#interrupted-application-cancellation)
now survives loss of the temporary file. Inspection reports
`member_interrupted` without a cancellation ID. Only explicit
reconciliation can issue a fresh ID. The host refused a selection made
from the synced temporary record. After reconciliation it also rejected
a selection made with a substituted temporary ID.

| Interruption | Panel 11 | Panel 12 | Accepted next step |
| --- | --- | --- | --- |
| Half of the cancellation written, or synced before replacement | `seedA`, 0 writes | `seedC`, 1 write | Inspect, then explicitly reconcile 11 |
| Reconciliation stopped at either of those points | `seedA`, 0 writes | `seedC`, 1 write | Recheck the same intent under a current grant |
| Reconciliation replaced the record but lost its reply | `seedA`, 0 writes | `seedC`, 1 write | Read the published cancellation ID |
| Member 12 cancelled after 11 committed | `seedB`, 1 write | `seedA`, 0 writes | Reconcile 12 and retain the receipt for 11 |

A competing recovery process, a revoked grant and an owner holding a
previous grant generation all failed to reconcile. Changing only the
successful receipt ID or waiting writer PID also blocked reconciliation.
The application left the parent ledger and checkpoint intact. Explicit
parent recording and cancellation preserved checkpoint Fuel, returned
no value and kept dispatches at `[10, 11, 12]` through terminal replay.

This local process trial assumes trusted storage and a published
application intent. It does not cover power loss or network storage.

All 8 focused tests passed within the 61 external receipt tests.
The full Consumer group passed 1,001 tests and strict Clippy. The
separate single-threaded run passed all 95 process recovery tests.

```sh
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test native_host_pipeline process_reopen::external::overlap::cancellation::publication::
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test native_host_pipeline process_reopen::external::
sh scripts/check.sh consumer
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test native_host_pipeline process_reopen:: -- --test-threads=1
```

## 2026-12-12 — Cancelling one outstanding All member

On macOS arm64 with Rust 1.98.0, the working tree based on `eff505f`
ran the [independent Consumer](../../consumer/tests/support/native_external_cancellation.rs)
with two panel writes in flight. Member 12 committed first. The driver
stopped its writer and the VM caller, leaving writer 11 alive. It forced
each possible ordering of cancellation and commit, then released both
processes from the same signal in six races. Each race had one winner.

| First operation to finish | Panel 11 | Panel 12 | Evidence checked before parent cancellation |
| --- | --- | --- | --- |
| Cancel 11 | `seedA`, 0 writes | `seedC`, 1 write | Cancellation of 11 and success of 12 |
| Commit 11 | `seedB`, 1 write | `seedC`, 1 write | Both success receipts |

The control with 11 committed and 12 cancelled kept `seedB` and `seedA`.
Every completed cancellation returned the original checkpoint Fuel, no
value and the dispatch trace `[10, 11, 12]`. Inspection of a zero-write
snapshot alone could not confirm cancellation.

Early tests observed a waiting writer replace its cancellation with a
real write. Redelivery also recreated an offline application directory
and wrote again, even after the parent had terminated. Restoring the
old zero-write snapshot let the original writer ignore parent cancellation.
Inspection accepted a cancellation sharing its sibling's receipt ID.
The fixed paths checked delivery ownership, the current parent ledger
and both distinct application outcomes. Regrant did not release either
participant in an old race.

Fresh processes recovered a lost acknowledgement after the application
published its cancellation. The driver separately killed the parent
recorder halfway through a write, after sync and after replacement.
Explicit rebuild checked both original records. A published intent
survived removal of the transient selection. Ordinary continuation
stopped there. Only an explicit cancellation retry finished the parent.
Revocation or missing, substituted or inconsistent evidence blocked
readback even after terminal publication.

These tests cover local processes and trusted storage. Interruption
inside the application's own cancellation write before replacement and
power loss remain outside this trial.

All 17 partial cancellation tests passed within the 53 external receipt
tests. The full Consumer group passed 993 tests and strict Clippy. A
separate serial run passed all 87 process recovery tests.

```sh
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test native_host_pipeline process_reopen::external::overlap::cancellation::
sh scripts/check.sh consumer
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test native_host_pipeline process_reopen:: -- --test-threads=1
```

## 2026-12-12 — Overlapping All requests

On macOS arm64 with Rust 1.98.0, the working tree based on `eff505f`
ran the [independent Rust Consumer](../../consumer/tests/support/native_external_overlap.rs).
The host restored a native `All` barrier and dispatched members 11 and 12
before either replied. Two application processes each published a zero-write
snapshot of a separate panel starting at `seedA`. The driver released 12
first, waited for its commit, then killed that writer and the VM caller.
The original writer for 11 was still waiting.

| Observation | Panel 11 | Panel 12 | Caller dispatches |
| --- | --- | --- | --- |
| Fresh inspection after exit | `seedA`, 0 writes | `seedC`, 1 write | 10, 11, 12 |
| Original writer 11 finishes | `seedB`, 1 write | `seedC`, 1 write | 10, 11, 12 |
| Explicit cancellation after recording both | `seedB`, 1 write | `seedC`, 1 write | 10, 11, 12 |
| Explicit continuation after recording both | `seedB`, 1 write | `seedC`, 1 write | 10, 11, 12, 13 |

The first run stopped after dispatching 11. The second writer initially
inferred the same target as the first. The ordered reader then refused
a valid partial observation, accepted a single receipt when its sibling
was unavailable and later checked member 12 against the state after 11.
Separate tests found a delayed request could write after regrant and
duplicate delivery could terminate the duplicate process with an error.
An earlier test report from the duplicate was also mistaken for the
original writer's acknowledgement.

With the fixes, a partial observation could neither advance the parent
nor confirm cancellation. Regrant allowed fresh inspection while fencing
old deliveries and waiting writers. A duplicate delivery returned a
refusal without changing either application record. The host checked
both selected receipts in completion order `[12, 11]` and published them
together in declaration order `[11, 12]`.

The six interruption cases paired a partial local write, a synced file
and a lost acknowledgement after replacement with continuation or
cancellation. The original checkpoint and both application records
survived recording. Continuation matched the uninterrupted result and
remaining Fuel. Cancellation kept checkpoint Fuel. Terminal replay
dispatched nothing. The `Seq` control waited for the first receipt to be
recorded. Shared counter updates also remained ordered.

This trial uses trusted local storage and independent targets. A
zero-write observation cannot establish that an outstanding request
will never commit. The host has to settle that uncertainty separately.

All 10 overlap tests passed within the 36 external receipt tests. The
full Consumer group passed 976 tests and strict Clippy. A separate
serial run passed all 70 process recovery tests.

```sh
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test native_host_pipeline process_reopen::external::overlap::
sh scripts/check.sh consumer
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test native_host_pipeline process_reopen:: -- --test-threads=1
```

## 2026-12-12 — Two application receipts in one group

On macOS arm64 with Rust 1.98.0, the working tree based on `eff505f`
ran the [two-member trial](../../consumer/tests/support/native_external_pair.rs).
The driver kept the original parent checkpoint. After local member 10,
two separate application processes committed 11 and 12 in order. The
host recorded 11 before dispatching 12. The driver killed the second
recorder after ledger replacement and before acknowledgement, then
removed the transient selection.

Early runs overwrote the first request and the second writer encountered
an existing directory. After separating the records, the original
single-member check could not inspect 12. Removing the second reservation
before publication produced dispatches `[10, 11, 12, 12, 13]`. The two
application processes each wrote once. A separate run accepted a duplicate
receipt ID. The host now checks every delegated member and refuses these
inconsistent histories before dispatching a suffix.

Three further tests initially allowed recording after a member reorder,
inspection with a duplicate member index, and terminal replay with a
changed member name. The common checkpoint check now refuses each case.

All eight combinations of host, `Seq` or `All`, and explicit continuation
or cancellation kept both application records byte-identical. Revocation
blocked inspection and both choices. Under fresh authority two successive
inspections returned the same two receipts. Neither repeated recording
nor rebuilding was allowed.

| Host | After 11 | After 12 and on cancellation | After continuation through 13 |
| --- | --- | --- | --- |
| Counter | 17 | 21 | 43 |
| Panel | `seedB` | `seedC` | `seedC!` |

Continuation matched the uninterrupted program result and remaining
Fuel. Cancellation kept the checkpoint Fuel. Terminal replay dispatched
nothing. Separate checks withheld results for swapped receipts, swapped
IDs, or a missing record. A second application stopped before its write
reported zero writes and could not reuse the first receipt.

The trial covers cooperating local processes with one outstanding write
at a time. It does not test simultaneous external commits or power loss.

All 13 two-member tests passed within the 26 external receipt tests.
The full Consumer group passed 966 tests and strict Clippy. A separate
serial run passed all 60 process recovery tests.

```sh
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test native_host_pipeline process_reopen::external::pair::
sh scripts/check.sh consumer
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test native_host_pipeline process_reopen:: -- --test-threads=1
```

## 2026-12-12 — Interrupted local receipt publication

On macOS arm64 with Rust 1.98.0, the working tree based on `eff505f`
extended the [independent receipt trial](#2026-12-12--external-receipts-after-both-processes-exit).
After the caller and application exited, a third process recorded member 11.
The [driver](../../consumer/tests/support/native_external_publication.rs)
waited for a marker containing the recorder PID, member and publication
point, then killed the recorder before it could return a report.

| Recorder stopped | Published ledger | Fresh authorized inspection |
| --- | --- | --- |
| After half the bytes | Through 10 | `interrupted`. The original prefix and pending bytes stayed unchanged. |
| After syncing the whole file | Through 10 | `interrupted`, even though the temporary file decoded as a complete ledger. |
| After replacing the ledger | Through 11 | `recorded`. Two inspections recovered the same receipt without the original selection file. |

Early runs refused inspection after a partial write and after a lost
confirmation. A changed application receipt ID still allowed dispatches
12 and 13 when the returned value was unchanged. Removing the reservation
before publication produced the dispatch trace `[10, 11, 11, 12, 13]`.
These were caller dispatches. The independent application recorded one
write. Both inconsistent histories now stop at `[10, 11]`.

The 24 combinations covered a counter and panel, `Seq` and `All`, three
interruption points and explicit continuation or cancellation. After
revocation, inspection was refused. Under a new grant, an explicit rebuild
used the actual application receipt. A separate case changed the synced
temporary result to 42 and verified that the host discarded that value.
An already published receipt required no rebuild.

Continuation and terminal replay left `[10, 11, 12, 13]` and matched the
uninterrupted result and remaining Fuel. Cancellation preserved checkpoint
Fuel and left `[10, 11]`. The application record remained byte-identical
with one write in every combination. This covers cooperating processes
on a single local filesystem, with one externally committed member.

All seven publication tests passed. The full Consumer group passed 953
tests and strict Clippy. A separate serial run passed all 47 process
recovery tests.

```sh
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test native_host_pipeline process_reopen::external::publication::
sh scripts/check.sh consumer
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test native_host_pipeline process_reopen:: -- --test-threads=1
```

## 2026-12-12 — External receipts after both processes exit

On macOS arm64 with Rust 1.98.0, the working tree based on `eff505f`
ran the [independent Consumer](../../consumer/tests/support/native_external.rs)
with a counter and a panel. Both used a pending `Seq` or `All` after two
completed groups. The VM caller reserved its local ledger update for
member 11 and sent the typed request while holding its grant. A separate
application process published a zero-write snapshot, then, in the commit
case, invoked the operation and atomically replaced that snapshot with
the new state, write count and application-issued receipt.

The driver stopped the application on the selected side of commit and
killed the caller before delivery. Each inspection or recovery used a
new process. In both cases the caller's dispatch trace was `[10, 11]`
and its published ledger ended at 10.

| Observation or explicit action | Result |
| --- | --- |
| Two authorized inspections before commit | Zero external writes and no receipt. Neither recording nor ordinary resume could proceed. |
| Two authorized inspections after commit | One external write and the same receipt. No local ledger or checkpoint change. |
| Record the selected receipt | The local ledger advanced to 11. No new application write, parent outcome or successor. |
| Explicit continue, then reopen again | The trace ended at `[10, 11, 12, 13]`. Result and remaining Fuel matched uninterrupted execution. |
| Explicit cancel, then reopen again | The trace remained `[10, 11]`. The external commit survived and the cancellation retained checkpoint Fuel. |

Early checks accepted a receipt from another execution with identical
arguments and result, and later accepted a matching receipt over a damaged
prefix. Both now refuse without publishing a row. The checks also covered
an absent, malformed or pending application record, a changed selection,
revocation and a competing recorder. Regranting did not revive an owner
paused under the previous grant generation.

The test uses cooperating processes on one local filesystem. It checks
the application's actual reply against its state. The existing program
fixture still supplies the expected order of the preceding calls and the
uninterrupted comparison. It establishes no network or power-loss guarantee.

During the first full run the test executable was rebuilt while it was
launching copies of itself. Three receipt checks failed and one child
could not start. With one fixed build the six focused checks and all 946
Consumer tests passed, including the catalog agent. Strict Clippy passed.
A serial rerun passed all 40 process recovery tests. Run these checks
sequentially when changing the worker fixture.

```sh
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test native_host_pipeline process_reopen::external::
sh scripts/check.sh consumer
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test native_host_pipeline process_reopen:: -- --test-threads=1
```

## 2026-12-12 — Shared Rust tests and local storage

On macOS arm64, the working tree based on `44935320` moved common test
bodies to [shared Rust fixtures](../../fixtures/rust/README.md). The
offline lean `cargo test --tests -- --list --format terse` output matched
byte for byte before and after in each workspace (2,240 all-feature language
tests, 881 independent Consumer tests). Both `protocol_hosts` examples
reported two observations, one submission and 937 remaining Fuel for each
adapter. Rust, Node and C# matched all six operation cases and 15 GUI cases.
Losing the save reply left one write and zero submitted jobs.

The five [per-call archives](../../benchmarks/second-poll/tails.md#restore-the-archived-samples)
fell from 11,508,930 to 4,215,944 bytes. Decoding reproduced all 54,103,159
bytes from the previous gzip files, their SHA-256 values and the recorded
tail statistics. With the shared tests, the checkout's source and data
went from 27.78 to 19.44 MiB (file lengths, including new paths, excluding
ignored outputs and Git history). The [cleanup tools](../../CONTRIBUTING.md#build-output-and-cleanup)
were tested on temporary directories before local cache removal.

The local checkout fell from 7.54 GiB to 753 MiB by `du -sk`. This included
the dev profile, three isolated build roots, compiler caches and a one-time
removal of 76 hashed example builds matched to Cargo fingerprints and
dependency files. All 40 named artifacts matched their pre-cleanup digests.
Compared with the start of the refactor, only the rebuilt `protocol_hosts`
example changed. Reusing the compiled Rust test executable, registered
worker and standalone Consumers gave the same 21 cross-language outcomes
after cleanup. Subsequent builds will recreate compiler caches.

## 2026-12-12 — LeseLang 0.3.7 downstream upgrade

The clean macOS arm64 source commit
[`14b6ff25f3d7e17f66d82c6cc6b9c324f09cc94d`](https://github.com/Team-silvortex/leselang/commit/14b6ff25f3d7e17f66d82c6cc6b9c324f09cc94d)
produced a Release worker reporting `leselang-agent-worker 0.3.7`,
a Release Wasm module and the packed `@leselang/bridge@0.3.7`.
The [inventory](0.3.7-macos-arm64.json) verified all three with
`--require-baseline`. Python wheel and NuGet package metadata each
reported 0.3.7. These digests identify the tested artifacts of a source
release. Rebuilt artifacts need their own inventory.

The previous Consumers came from `b4633c6fbf974dee2449b9e711198c2b0306f020`.
The previous worker, bridge and Wasm bytes matched the
[0.3.6 inventory](0.3.6-macos-arm64.json) before testing.

| Application | Pairing and result |
| --- | --- |
| Rust 0.3.6 | 65 embedding, diagnostic, receipt, operation evidence and session logging tests passed with the five 0.3.7 crates. |
| Node 0.3.6 | Installed-package workflows passed with the 0.3.6 bridge and 0.3.7 worker, then the 0.3.7 bridge and 0.3.6 worker. The current Consumer also passed with both 0.3.7 components. |
| C# compiled against 0.3.6 | The same application ran with the 0.3.7 worker and each version of the Operations DLL. Both runs returned `9007199254740993` with 9,994 Fuel remaining and passed the interruption and GUI checks. |
| Python 0.3.6 probe | Both wheel versions passed with both worker versions. Each of the four pairings ran seven two-Effect cases, including the exact unsigned 64-bit maximum, optional strings and a string list. |

The first C# interruption run stopped before the intended lost-reply
cut because the isolated relay could not find its sibling worker.
Placing the verified 0.3.7 executable in the relay's Cargo profile
directory allowed both runs to complete without changing the application.

Node 24.6.0 passed 47 Wasm and workflow checks and two separate-copy
SDK checks. Chrome 158 compared the native worker with offline Wasm.
The draft cases each wrote once. Success used 10 Effects and left 9,535
Fuel. A missing acknowledgement failed verification with 9,525 Fuel
and preserved the draft. Queue, cross-page and independent-tab workflows
passed. The receipt job preserved the human draft `37 N`, submitted
once and displayed no prior result after reopening a failed job.

[Upgrade instructions](../versioning.md#upgrade-from-036-to-037) ·
[Cross-process grant checks](#2026-12-12--revocation-during-checkpoint-recovery) ·
[SDK copies](javascript.md#2026-12-12--registered-applications-with-two-sdk-copies)

## 2026-12-12 — Revocation during checkpoint recovery

On macOS arm64 the [Rust Consumer](../../consumer/tests/support/native_revocation.rs)
ran the 0.3.6 development tree based on `7632b96`. The driver paused
process A after local authorization, revoked the execution's grant
and started B with the same parent checkpoint. It checked the ledger
and independent dispatch log, then tried another process after A exited
to separate lock contention from permission denial. Neither the job
arguments nor the saved checkpoint changed.

Before the fix A still ran `[1, 2]` or `[10, 11, 12, 13]` after
revocation before the first write. When A was killed after member 10,
a fresh process ran 11 through 13 despite the revocation. A stale
cancellation also changed the ledger. The recovery lock prevented
simultaneous writers but the workers only knew their local grants.

The [host grant record](../../consumer/tests/support/native_authority.rs)
now ties each successful update to an execution and generation. The
counter and panel exercised two ordinary Effects, a three-member
`Seq` or `All` after two earlier groups, and successor 13.

| Timing or state | Observed result |
| --- | --- |
| Revoked before either ordinary Effect, group member 10 or 11, or successor 13 | A stopped with the exact committed prefix. B could not advance it. After A exited a fresh process still refused the checkpoint. |
| Revoked after reserving member 11, before dispatch | Only this worker's unstarted reservation was discarded. The published ledger still ended at 10. |
| Revoked and regranted while A remained paused | A's original generation could not continue. An explicit reopen completed the suffix. |
| Revoked after 11 ran and before recording its reply | Both group kinds on the counter retained 11's receipt and stopped before 12. Reopening after regrant dispatched 12 and 13 once each. |
| Update attempted while the application call still held the grant lock | The nonblocking update failed and the grant stayed unchanged. A later explicit revocation succeeded and prevented terminal readback. |
| Revoked before cancellation intent or final result publication | The ledger stayed unchanged. Neither cancellation nor success was acknowledged. |
| Missing, malformed, foreign or pending grant record | Recovery refused without invoking the host or changing the ledger. |

With fresh authority the two-Effect log ended at `[1, 2]` and the group
log at `[10, 11, 12, 13]`. Result and remaining Fuel matched uninterrupted
execution. These checks cover cooperating processes using local fixture
storage. The VM does not issue grants or coordinate external services.

```sh
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test native_host_pipeline handoff::concurrent::revocation::
cargo test --locked --offline --release --target-dir target --manifest-path consumer/Cargo.toml --test native_host_pipeline process_reopen::
sh scripts/check.sh consumer
```

## 2026-12-12 — Concurrent checkpoint recovery

On macOS arm64 the [independent Rust Consumer](../../consumer/tests/support/native_concurrent_reopen.rs)
ran two processes against one saved execution in the 0.3.6 development
tree based on `7632b96`. The driver checked each child's PID and used
barriers to control when it could proceed. An append-only log counted
actual dispatches separately from the replaceable receipt ledger.

| Overlap | Before the fix | With exclusive recovery |
| --- | --- | --- |
| Two ordinary Effects | The host ran `[1, 2, 1, 2]`. | The log contained `[1, 2]`. A fresh read preserved the value and remaining Fuel. |
| A second resume after the first process checked its ledger | The host ran `[10, 11, 12, 13]` twice. The ledger showed one set of receipts. | Each member and the successor ran once. |
| Cancellation paused before publishing intent | A stale cancellation erased four committed receipts. | The competing resume was refused. The owner recorded cancellation without dispatching. |
| Cancellation during completion | The same execution reported both `Cancelled` and `Completed(69)`. | The second process could not publish a cancellation. The completed value and Fuel matched uninterrupted execution. |
| After member 10 replaced the ledger, with its writer still alive | The other process ran members 11 through 13. | The second process was refused. After SIGKILL a fresh process finished 11 through 13 without repeating 10. |

The counter and panel hosts both exercised pending `Seq` and `All` groups
after two previous groups. In a separate run both processes read the
same checkpoint before a common release. A contender could be refused
or read the completed outcome, depending on scheduling. The ledger
retained all six previous receipts and four new ones. A further read
caused no dispatch. An unrelated execution finished while the first
remained paused.

The [host store](../../consumer/tests/support/native_checkpoint.rs)
locks a stable file per execution for the duration of each reopen.
Lock contention returns a refusal without an automatic retry.
The first full regression with this lock refused two immediate rereads.
A focused Unix test reproduced the refusal by keeping a duplicate file
descriptor open after the recovery scope ended. The guard now explicitly
unlocks at scope exit. A new owner can enter immediately, and dropping
the old duplicate leaves that owner's lock intact.

The [interrupted group publication checks](#2026-12-12--process-exit-between-a-child-write-and-parent-delivery)
still require reconciliation when a pending file survives. These tests
cover cooperating processes in one local directory per execution.
They do not establish distributed coordination or atomicity with an
external service.

```sh
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test native_host_pipeline handoff::concurrent::
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test native_host_pipeline recovery_scope_releases_lock_even_when_a_descriptor_survives
cargo test --locked --offline --release --target-dir target --manifest-path consumer/Cargo.toml --test native_host_pipeline -- process_reopen:: recovery_scope_releases_lock_even_when_a_descriptor_survives disk_mixed_two_predecessors_keep_distinct_owners_and_every_pending_frontier disk_cancel_never_overwrites_an_already_committed_success_or_failure
sh scripts/check.sh consumer
```

## 2026-12-12 — Process exit between a child write and parent delivery

On macOS arm64 the [Rust Consumer](../../consumer/tests/support/native_group_handoff.rs)
used the 0.3.6 development tree based on `7632b96`. A native VM checkpoint
retained two predecessor groups and a pending three-member `Seq` or `All`.
The test driver killed its own writer with SIGKILL at an observed boundary
and waited for it to exit. Fresh processes reopened the old parent.
An append-only test log counted actual dispatches after the checkpoint,
independently of the application's receipt ledger.

Before the fix an adapter holding a stale ledger invoked an already
committed member once more. Killing a writer immediately after dispatch
but before the first receipt byte also yielded `[10, 10, 11, 12, 13]`.
The previous in-place writes changed a reader's already open image.
Replacing a member's result or substituting another execution's receipt
allowed three successor writes. A stale terminal value returned 38
instead of 69. A truncated ledger panicked during decode.

The [fixture host](../../consumer/tests/support/native_group_checkpoint.rs)
now checks the current ledger and reserves publication before dispatch.
It validates each ordered commit against its execution, inputs, reply and
application state. The two fixed test programs supply the expected input
sequence and successful output. Private fixture format 6 binds the parent
and receipts to one execution directory. No public wire format changed.

| Interruption or mismatch | Observed result after the fix |
| --- | --- |
| After publication of any of members 10, 11, 12 or successor 13 | Across two hosts and both group kinds, all 16 restarts preserved the original checkpoint. Denied authority caused no writes. Authorized completion and a second read matched uninterrupted value and Fuel. Each log contained `[10, 11, 12, 13]` exactly once. |
| Before dispatch, immediately afterwards, during a partial write or after file sync before rename | All 16 restarts refused to advance. The original ledger and pending file stayed intact, with zero calls before dispatch or one afterwards. |
| Cancellation on restart after member 12 | All four cases retained the three child calls, skipped 13 and returned the same cancellation and Fuel on a second read. |
| Cross-run or wrong-member reply, duplicate or missing serial, reordered history, changed input or state, stale success, missing or truncated ledger | Recovery refused without further dispatch. |

The counter ended at 43 with program result 69. The panel stored
`seedC!` with result `seedC!oldCnewColdAnewA`. These are controlled
application models with one serialized writer. The run covers process
death. Power loss, concurrent writers, authenticated storage and atomic
settlement with an independent external service remain open.

```sh
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test native_host_pipeline process_reopen::handoff::
cargo test --locked --offline --release --target-dir target --manifest-path consumer/Cargo.toml --test native_host_pipeline process_reopen::
sh scripts/check.sh consumer
```

## 2026-12-12 — Child results waiting for parent delivery

On macOS arm64, the independent Rust Consumer used the 0.3.6 development
tree based on `7632b96`. The [source check](../../consumer/tests/prepared_counter_host.rs)
rejects direct mixed nesting before operation mapping. In the
[handoff tests](../../consumer/tests/saved_group/nested.rs) the host
explicitly ran a second flat group for the parent's first operation.
The two groups shared one Fuel meter and the host checked the original
scope's lease at each write. The first two balances below belong to the
child and the third belongs to the parent's other operation.

| Parent waiting on child | Balances after cancellation | Successful control |
| --- | --- | --- |
| Seq waiting on All | `[40, 41, 0]` with no subsequent request | `[40, 41, 42]` after one subsequent request |
| All waiting on Seq | `[40, 41, 42]` with the peer already accepted and no group result | `[40, 41, 42]` and one ordered result |

Each direction covered cancellation on the live parent, while saved,
while saved with a replacement scope, inside restore admission, after
restoration before delivery and inside result validation. The seventh
case completed normally. A closed scope stopped restore before admission.
A new scope reached host admission, where the original revoked lease
blocked recovery. After cancellation, parents still in memory returned
the same late child result and refused further transfer.

In both successful controls a prior execution used the same child IR and
values. Its stale key failed correlation before result validation. With
the current key, the host rejected the stale member identities. The
current reply then succeeded once. Each current run prepared and
dispatched two child requests total. Fuel went from 100 to 94 after
parent preparation and correlation, then to 88 after child execution
and assembly. Recovery and delivery left 88. These are in-memory tests.

Two [group reply checks](../../crates/leselang-hir/tests/group_reply.rs)
also reproduced a cleanup fault. After admission refused initial assembly
or restoration, a panic dropping the first accepted row left two owners
of the native error instead of one. With the fix, the refusal is released
once, both rows are dropped, the original panic propagates and 94 of
100 Fuel remain in that separate fixture. Both focused tests passed.
Release runs of `saved_group`, `group_reply` and `group_reply_reentry`
passed all 79 tests.

```sh
cargo test --locked --offline --profile lean --target-dir target -p leselang-hir --test group_reply refusal_releases_native_error_on_child_cleanup_unwind
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test saved_group nested::
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test prepared_counter_host composed_sequence_refuses_parallel_hidden_groups_and_unused_cold_policy_before_mapping
```

## 2026-12-12 — Restored Seq and All interruptions

The independent Rust Consumer on macOS arm64 used the 0.3.6 development
tree based on `7632b96`. These tests transferred in-memory group members
and kept the application model alive. Both three-member fixtures started
with 1,000 Fuel and retained 989 after preparation and correlation.
Transferring, restoring, polling and receiving late replies left it at 989.

In [Seq](../../consumer/tests/saved_sequence.rs), the application wrote
40 and 41. The first reply was accepted, the second was in flight and
the third request remained queued. Before the fix, releasing an unused
admission closure could close the owner but return `Awaiting`. A panic
could discard the queued request yet leave the collector waiting, and the
unscoped collector still accepted the delayed reply.

After the fix, closing the scope returned `Cancelled`. A panic left the
collector `HostUncertain` with or without a borrowed scope. Both stopped paths
returned the exact late buffer without invoking equality. Neither could
be saved again. The accepted prefix still contained 40 and the committed
writes remained `[40, 41]`. Ordinary idle cleanup kept the original third
request available after acceptance.

In [All](../../consumer/tests/saved_parallel.rs), three requests were
dispatched once. Member 2 was accepted, member 0 had committed and member
1 was queued. The host checked the lease before executing the queued write.
A duplicate reply for member 2 was rejected after restoration.

| Interruption | Application balances by member | Collector output |
| --- | --- | --- |
| Before the last write | `[40, 0, 42]` | Cancelled, delayed input returned |
| During identity comparison after the last write | `[40, 41, 42]` | Cancelled, both outstanding buffers returned |
| After all replies, before result handoff | `[40, 41, 42]` | Cancelled, no group result |
| None, receipts accepted in order 2, 0, 1 | `[40, 41, 42]` | `[40, 41, 42]` once in declaration order |

The [parallel preparation test](../../crates/leselang-hir/tests/parallel_evaluation.rs)
also rejected member 2 before batch publication. A destructor panic in
the prefix previously leaked the native error. The error now drops once
alongside both unpublished requests. The collector remains
`HostUncertain` with 90 of 100 Fuel.

The [checkpoint tests](../../consumer/tests/recovery_fences.rs) observed
the same lost error during cleanup of unused input, an admitted receipt,
the current group or an uninspected row. All four paths now release the
error once, stop further inspection and skip checkpoint commit. These
observations cover a single escaping unwind. Native callback internals,
process aborts and crash settlement remain outside the checks.

The four commands below passed all ten focused tests. Running the same
four test binaries without filters under `--release` passed all 81 tests.

```sh
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test saved_sequence restored_wait_
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test saved_parallel restored_all_late
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test recovery_fences refusal_survives_
cargo test --locked --offline --profile lean --target-dir target -p leselang-hir --test parallel_evaluation prefix_cleanup_unwind_releases_the_native_preparation_error_once
```

## 2026-12-12 — Unpublished Effects and log sink cleanup

On macOS arm64, the independent Rust Consumer used the development tree
based on 0.3.6 (`7632b96`). Its [cleanup tests](../../consumer/tests/control_session/cleanup.rs)
recorded lease state inside native destructors, the number of drops and
writes, and the original buffer of a refused late reply. The host started
at 41. Re-entry cases committed 73 before the next poll. No case dispatched
the prepared write of 99.

| Interruption | Before the change | Verified outcome |
| --- | --- | --- |
| Capture refusal, callback panic, duplicate binding, binding or frame limit | Unpublished request dropped while the lease was open | Lease closed before disposal. Refusal ended in `Failed`, callback panic in `HostUncertain`. |
| Initial or restored binding destructor panicked after request preparation | Unpublished request still saw an open lease during disposal | Request dropped once with lease closed. The two cases retained 98 and 93 of 100 Fuel respectively. |
| A nested local destructor panicked after preparation or rejection | The prepared request or opaque native error had zero drops | Each case released its output once. No request escaped. |
| Outer capture ran out of Fuel and the inner frame destructor panicked | The outer native error had zero drops | Request, frame and error each dropped once. The original five Fuel were spent. |

The [session logging tests](../../consumer/tests/session_logging.rs) used
an in-memory Rust host that wrote 73 and charged seven Fuel. A subscriber
panicked, and its panic payload panicked during disposal. Previously the
caller lost the receipt or caught the subscriber's panic in place of the
host's. The successful run now accepts the receipt and returns 73. The
panicking host still unwinds with its original `73_u64` payload and ends
in `HostUncertain`. Both runs recorded exactly one write. A separate test
used a recursively panicking payload to check the
[limit on secondary cleanup](../session-logging.md).

The optimized two-Effect allocation check matched the preceding scoped
polling run in all three rounds. Each request allocated once with no
arguments, twice with one argument, and neither final poll allocated.
The Rust logging benchmark checked 128,000 measured sessions per mode.
Off and filtered modes delivered zero records. Counting and JSONL each
delivered 1,280,000. Every session returned 3 with the same Fuel and
exactly two calls. These checks ran alongside regression tests, so no
latency comparison is reported.

The ten cleanup cases and three logging cases passed within the 841-test
Rust Consumer suite. The language workspace passed 2,434 tests. Rust,
Node and C# agreed on all 15 GUI and six operation cases. Python, C and C++
agreed on all five scalar cases. Chrome 158 repeated the native and Wasm
draft checks and the tab interruptions. The optional Tauri two-WebView
test and the outgoing worker frame benchmark were outside this run.

```sh
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test control_session cleanup::
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test session_logging sink_payload_cleanup
cargo bench --locked --offline -p leselang-vm --bench effect-allocations -- --check-grants --check-polls
cargo bench --locked --offline -p leselang-vm --bench session-log
```

## 2026-12-12 — Scoped polling and Fuel diagnostics

On macOS arm64, the independent [Rust Consumer](../../consumer/tests/control_session.rs)
used a borrowed local execution scope with 100 Fuel. Before the fix, closing
the scope during successful request correlation still returned `Request`.
Closing it in final reply projection returned `Value`. Blocking only the
handoff still allowed later hooks to run. The updated poll checks liveness
between Effect hooks and again before handing off any result.

| Owner closed during | Observed result |
| --- | --- |
| Initial preflight | Cancelled with all 100 Fuel, no preparation or dispatch |
| Nested preparation or first capture | Cancelled with 96 Fuel, no correlation or dispatch |
| Correlation | No request handed out, 98 Fuel for the final call and 96 for the nested call |
| Resume preflight, restore or projection | The host retained 73 from one write. The planned write of 99 never ran. A late receipt was returned intact. |
| Final projection | No result was published. One write of 73 remained and repeated polls stayed cancelled with 98 Fuel. |

Cleanup unwind after cancelled correlation preserved cancellation. The
separate host-work test still allows an explicit pending outcome to return
its input, with cancellation taking effect on the next scoped call.

The [registered-host cases](../../hosts/registered/tests/execution_failures.rs)
used a 10,000 Fuel budget and an empty GUI inventory. With 998 loop updates
followed by two bindings and `gui.list()`, the worker completed one Effect
with 4 Fuel. At 999 updates the same program exhausted Fuel during capture
before dispatch. Omitting the extra binding at 999 updates exhausted Fuel
on resume after one list call. The initial inventory request is separate
from program Effects. The local v3 worker reported
`execution_fuel_exhausted` in both failures, preserving the previous
error text and partial-effect warning. A loop limit still gave
`execution_failed`. This boundary check used only reads.

The independent [Node Consumer](../../consumer/javascript/tests/node-execution-reports.test.mjs)
then used a publication model initialized with the draft `Retained`.
The first click published it once. An intervening loop exhausted Fuel,
so the second observation and click never reached the application.
The worker returned `execution_fuel_exhausted` with
`possible_partial_effects: true`. A fresh worker found and observed the
publish control in two Effects, read back `Retained` and left the
publication count at one.

```sh
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test control_session scoped_poll_
cargo test --locked --offline --profile lean --target-dir target --manifest-path hosts/registered/Cargo.toml --test execution_failures
cargo build --locked --offline --profile lean --target-dir target --manifest-path hosts/registered/Cargo.toml --bin leselang-agent-worker
npm run build --prefix packages/javascript
node --test --test-name-pattern='worker3 Fuel' consumer/javascript/tests/node-execution-reports.test.mjs
cargo bench --locked --offline -p leselang-vm --bench effect-allocations -- --check-grants --check-polls
```

The allocation check measured one allocation on each request poll for
zero arguments and two for one argument. Neither case reallocated. Both
final polls allocated nothing.

The `all` run passed through the cross-host comparisons. Rust, Node and C#
agreed on 15 GUI and six operation cases. Python, C and C++ agreed on five
scalar cases. Five Tauri tests initially could not bind their local HTTP
listener. With loopback available, `tauri-desktop` passed, followed by
`smoke`. The optional two-WebView test remained outside this run.

The separate `browser-wasm` check passed 47 tests and ran Chrome 158.
Native and Wasm draft runs each saved once, both on success and on missing
acknowledgement. Refreshing or closing the tab before saving left the old
draft unsaved. Closing it after saving retained the write. All three
replacement pages recorded zero input and click events.

## 2026-12-07 — Session-local grant lookup

The allocation probe first failed on a short grant with three startup
allocations. The retained implementation used one allocation of 24 bytes
on macOS arm64 and replaced a short grant without allocating. A separate
64-operation regression first failed with 71 allocations on the first
session in an indexed candidate. The retained implementation used one on
both the first and second starts. The allocator check is reproducible with
`cargo bench --locked --offline -p leselang-vm --bench effect-allocations -- --check-grants --check-polls`.

The independent Consumer exercised exact UTF-8 grants, revocation after
authorization and dispatch, two sessions sharing one host and catalogs of
64 and 65 operations. Rejected calls preserved Fuel and the observed write
count. After reauthorization the two-Effect program returned 2 with 7 of 10
Fuel. The peer completed independently with one write and 9 Fuel. The Rust
workspace and independent Consumer passed. All 15 registered GUI cases
agreed across Rust, Node and C#, and Python, C and C++ agreed on all five
scalar cases. Node executed both focused Consumer cases in Wasm32.
[Two-Effect timings, startup controls, regressions and reproduction](../../benchmarks/second-poll/grants.md)

## 2026-12-07 — Second poll latency distribution

Two comparisons and a same-binary control recorded 1,536,000 individual
second polls on macOS arm64. Every measured session completed two writes,
returned the actual host balance (2 or 4) and retained 997 or 995 Fuel.
The previous 1,570 ns batch-mean p95 came from two adjacent batches. Using
the original release binaries, single-argument batch-mean p95 measured
373 → 359 and 391 → 353 ns on the two fresh comparisons. With individual
calls recorded, single-argument call p95 measured 500 → 417 and 375 → 375 ns.
The probe contract first failed on the original executable because it
supplied no `poll_2_ns` samples. The new executable passed the same checks
in both workload orders. The two cases in `node --test benchmarks/poll-tail-stats.test.mjs`
verify the percentile calculation and distinguish a single spike from many
slower calls at the same batch mean. Compressed samples retain their order
and were verified against the uncompressed SHA-256 in each summary.
[Measurements, raw samples and reproduction](../../benchmarks/second-poll/tails.md)

## 2026-12-07 — Single-operand request ownership

The allocation check first measured 3 allocations per single-argument poll
against a limit of 2. After storing a short owned name directly in the VM
argument row, both polls measured 2 allocations and zero reallocations.
With zero arguments each poll still allocated once. The two programs made
two writes each, returned the host's actual state (2 and 4 respectively),
and left 997 and 995 Fuel.

The independent Consumer detached a single supplied string after omitting
an earlier optional parameter. After dropping the host, program and session,
it could read the complete name and original value through both lookup and
iteration. Shortened names and the omitted key returned no value. The same
test body passed on both native builds and in a Wasm32 module executed by
Node, for lengths 1, 4, 11, 12, 23, 24 and 64. The Rust language and
Consumer checks passed, as did all 15 registered GUI cases across Rust,
Node and C#, five scalar cases across Python, C and C++, and 16 tests of
the rebuilt registered Wasm module.
[Wasm32 ownership receipt](../../benchmarks/baselines/2026-12-07-macos-arm64/operand-storage-sessions/wasm-ownership.json)

```sh
cargo bench --locked --offline -p leselang-vm --bench effect-allocations -- --check-polls
cargo test --locked --offline --profile lean --manifest-path consumer/Cargo.toml --test embedding detached_single_argument_keeps_its_complete_name_and_value -- --exact
```

[Operand timings, allocation counts and whole-session measurements](../../benchmarks/second-poll/operand.md)

## 2026-12-07 — Preparing a single declared Effect parameter

The allocation check initially observed four allocations in each of the two
request-producing polls when passing one integer. Its new limit of three
failed. After moving the one-parameter borrowed signature to the stack, the
same check measured three allocations in each poll across all three measured
rounds. Each poll with zero arguments still allocated once. On macOS arm64,
the allocator counted 24 fewer requested bytes per single-argument poll.
Each run made exactly two writes. The zero-argument session returned and
left 2 in the host with 997 Fuel remaining. The single-argument session
returned and left 4 with 995 Fuel remaining.

An independent Rust Consumer registered a single optional integer and
compiled a call that omits it. With an execution parameter limit of zero
the first poll failed before a write. A limit of one admitted the same
source, delivered an empty argument list and produced one verified write.
Both the baseline and candidate passed this Consumer test. The candidate
passed the language and independent Consumer suites, all 15 registered GUI
cases across Rust, Node and C#, all five scalar cases across Python, C and
C++, and 16 transport and registered-host tests with the rebuilt Wasm module.

```sh
cargo bench --locked --offline -p leselang-vm --bench effect-allocations -- --check-polls
cargo test --locked --offline --profile lean --manifest-path consumer/Cargo.toml --test embedding omitted_single_optional_parameter_counts_toward_the_execution_limit -- --exact
```

[Request preparation and paired session measurements](../../benchmarks/second-poll/README.md#preparing-the-next-request)

## 2026-12-07 — Restoring a session for its second Effect

On macOS arm64 the allocation check first failed in both request-producing
polls. With zero arguments it measured 2 allocations per poll against a limit
of 1. With one integer it measured 6 against a limit of 4. Repeating the
check after retaining up to two candidate Effect sites inline and borrowing
the zero- or one-element name slices measured 1 and 4 respectively on both
polls. The HIR test checks traversal order and repeated visits across the
inline/overflow boundary.

An independent workload resumed into a tree of eight candidate operations.
When all were granted, the first receipt selected `canvas.site0`. Both
builds wrote twice, returned and left 4 in the host, with 991 Fuel left.
Revoking only the unselected `canvas.site7` after the first receipt made
the second poll fail. The first write of 1 remained the only side effect.
The granted workload's median fell from 1.759 to 1.736 µs over 32 pairs.
Local source, binary digests and samples are in
`target/verification/cold-sites-spill.cI5S32Dq/`.

The registered GUI runs matched all 15 cases across Rust, Node and C#, and
the scalar runs matched all five cases across Python, C and C++. Rebuilding
the Wasm module and running the transport and registered-host tests under
Node passed all 16 tests. HIR regressions also cover revocation between
acceptance and resume, cold denial before restoration and Fuel consumption,
and cleanup after failure during restoration. The language and independent
Rust Consumer check groups both passed, including strict Clippy.

```sh
cargo bench --locked --offline -p leselang-vm --bench effect-allocations -- --check-polls
cargo test --locked --offline --profile lean -p leselang-hir-core --lib effect_evaluation::site_tests::cold_sites_preserve_order_and_repeated_visits_across_the_inline_boundary -- --exact
```

[Second-poll stages, full-session comparison and raw samples](../../benchmarks/second-poll/README.md)

## 2026-12-07 — Short Effect preflight

An isolated allocator probe measured each public session boundary in three
repetitions of the two-Effect benchmark on macOS arm64. The original zero-argument
program allocated three times in each request-producing poll. With one integer
argument those counts were ten and nine. All four exceeded the probe's expected
ceilings of two, two, nine and eight. Running the same assertions after the
change observed two, two, six and six allocations. The independent HIR unit
test covers inline traversal of a binary fork and depth-first order on overflow.

A second control passed the sum of eight integer leaves in a balanced tree
to each of two Effects. Four nodes could be pending at once. Each session
dispatched two writes of 36, returned 72 and left 72 in the host with 967
Fuel remaining. Median session time fell from 2.536 to 2.218 µs across 32
alternating pairs. Local source, samples and binary digests are in
`target/verification/effect-spill.loP8mmmt/`.

The registered GUI checks matched all 15 cases across Rust, Node and C#.
The Python, C and C++ hosts matched all five scalar cases. The rebuilt Wasm
module passed all 16 transport and registered-application tests under Node.

```sh
cargo bench --locked --offline -p leselang-vm --bench effect-allocations -- --check-polls
cargo test --locked --offline --profile lean -p leselang-hir-core --lib preflight_stack::tests::binary_frontier_stays_inline_and_spilled_nodes_keep_depth_first_order -- --exact
```

Rechecking the allocator probe initially exposed a stale dependency record in
the default Release target pointing to a previous benchmark checkout.
Rebuilding HIR from the current source made the same probe pass in that
target too. The paired timing builds used separate scratch directories from
the default target.

[Phase timings, allocation counts and two-Effect comparison](../../benchmarks/session-log.md#zero-and-one-argument-effects-2026-12-07)

## 2026-12-07 — Named arguments on the Effect path

With four required keys in declaration order, the focused runtime-core test
observed 26 comparisons involving submitted keys and failed its expectation
of four. The same test now passes. The schema still checks its own keys for
duplicates first. A duplicate declaration and a duplicate submission in the
same call still report the declaration error at index 1.

The independent Rust Consumer submitted `right: 2, left: 4` to a signature
with an optional argument between them. After dropping the session, program
and host, it read `left = 4` followed by `right = 2` from the pending request.
The optional argument was absent and the handler had never run.

An earlier prototype shared each registered parameter table with pending
requests. The eight-argument reverse-source workload improved by 9.23%, but
cold registration took 15.35% to 21.81% longer across catalogs of 1, 25, 32
and 64 operations (24 pairs per size). Those measurements led us to retain
the original ownership model and optimize validation in runtime-core.
Local prototype samples are in `target/benchmarks/effect-argument-pairs.8w0VAQ/`
and `target/benchmarks/host-registration.J8eyyg/`.

Rust, Node and C# agreed on the observed results and edits for all 15 shared
GUI cases. Python, C and C++ agreed on all five scalar cases. A missing grant
left the balance untouched. An invalid result after a write left exactly one
commit. The language, independent Consumer and CLI smoke checks passed. Five
Tauri HTTP tests initially lacked permission to listen on loopback. The
desktop group passed when run with local loopback access.

```sh
cargo test --locked --offline --profile lean -p leselang-runtime-core --test signature complete_declaration_order_compares_each_submitted_key_once -- --exact
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test embedding detached_request_retains_supplied_arguments_in_declaration_order -- --exact
```

[Two-Effect measurements](../../benchmarks/session-log.md#named-argument-validation-2026-12-07)

## 2026-12-07 — Reusing a scalar catalog across compilations

On macOS arm64 the scoped compiler first failed its focused test at the
missing `with_compiler` entry. The same test then admitted a program with
its read grant, refused the same cold branch on a fresh compile with empty
grants, and accepted a subsequent typed program. Source limits and syntax
errors remained distinguishable. After the scope ended, an owned program ran
on its original host and another host refused to start it.

The independent receipt Consumer compiled lookup, observe and submit against
one catalog. A submission grant was insufficient to compile observe.
Supplying the read grant succeeded. No host callbacks ran during compilation.
The window reconciliation scenario ended with the two original submissions
and six reads. It verified both the current failure and the prior job's success.

A separate old/new Release control exercised the ordinary `Host::compile_task`
entry on a single host. Each of 32 pairs timed 512 different two-Effect
programs per size. The median paired change was +2.22% at 25 operations and
−2.00% at 32. Local samples and binary digests are in
`target/benchmarks/direct-compile-control.5jWhth/`. The scoped comparison
below uses one binary for both strategies and includes the cost of opening
and closing its compiler scope.

```sh
cargo test --locked --offline --profile lean -p leselang-vm --test embedding_entry scoped_compiler_checks_each_source_entry_and_grant
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test receipt_jobs
```

[Embedding guide](../embedding.md#select-and-inspect-a-program) ·
[Repeated compilation measurements](../../benchmarks/README.md#repeated-compilation-on-one-rust-host)

## 2026-12-07 — Incremental host registration

An independent Rust Consumer registered 31 operations in descending name
order and submitted conflicting declarations at slot 31. Parameter count,
duplicate operation name and duplicate parameter errors retained their
precedence and indexes. After a corrected retry filled the last slot,
the operation limit took precedence. Discovery returned all 32 operations
in registration order with their original capabilities. The read-only grant
refused compilation of the write. With both grants the Consumer authorized
and accepted two Effects, returned 30, and recorded one read and one write.

The focused core test first failed because incremental validation was
unavailable. For a valid 31-entry prefix it now observes exactly 31 key
comparisons on success, or one comparison for a duplicate of the first key.
The full catalog constructor still validates arbitrary schema slices.
[Independent Consumer](../../consumer/tests/embedding.rs) ·
[Comparison-count test](../../crates/leselang-runtime-core/tests/catalog.rs) ·
[Registration benchmark](../../benchmarks/README.md#rust-host-registration)

```sh
cargo test --locked --offline --profile lean -p leselang-runtime-core --test catalog appending_compares_only_the_new_key_against_the_accepted_prefix
```

On macOS arm64 the Rust, Node and C# Consumers agreed on all 15 shared GUI
cases. Python, C and C++ agreed on the five scalar cases. Five Tauri desktop
HTTP tests initially lacked permission to bind a loopback socket. The
desktop group passed with loopback access, and the CLI and embedding smoke
group passed separately.

## 2026-12-02 — CLI Effect tracing

On macOS arm64, the local CLI ran `examples/two_effects.lese` with the
`stdio` grant, both with and without `--trace-effects`, for Fuel budgets
0 through 64 and 10,000. All 66 pairs matched on stdout, exit status and
runtime diagnostic. At 15 Fuel, stdout contained only `first\n`. The trace
recorded acceptance of the first print and a failure dispatching the second
with code `LSR0001` and zero Fuel remaining. At 22 Fuel both prints completed
and the trace contained ten events. The [language guide](../language.md#trace-host-effects)
includes the command and event fields.

After adding call sites, the same 66 pairs matched again. All 435 Effect
records with an `effect_index` pointed to the exact original call; the
second dispatch failure covered bytes `[68, 96)`, line 3, columns 11–39
(exclusive end). A separate CLI test ran a helper's right, left and right
branches in that order and checked each range against its original Unicode
and CRLF source. The independent Rust Consumer also read the offsets after
dropping the source buffer used for compilation.

## 2026-12-02 — Correlated session logs

On macOS arm64 a Node agent submitted the publication task through the real
registered worker with a per-task debug subscriber. A successful run produced
43 records, including nine accepted Effects and agent verification. With the
application set to fail immediately after committing the publish action, the
same subscriber received 37 records. It observed eight requests, seven accepts
and a terminal dispatch failure on Effect 8 (`gui.click`, 9409 Fuel remaining).
The model retained exactly one publication. Both captures excluded the private
article text. The independent Wasm Consumer received a failed `gui.find` from
the in-page VM with the chosen outer label.

The C# scalar Consumer ran the two-Effect meter with debug, info and error
thresholds. It collected 10, 2 and 0 records, respectively, and checked the
same result, Fuel and single committed write against the ordinary run. A
throwing sink also preserved the result. A Python process read the CLI JSON
Lines directly, with counts of 10, 2, 0 and 0 at the four thresholds and
identical program output. These checks ran locally. [Session log contract](../session-logging.md) ·
[Benchmark procedure and measurements](../../benchmarks/session-log.md)

## 2026-12-03 — Host boundaries and Effect outcomes

On macOS arm64, a Tauri gateway test used the Rust VM and an in-memory
transport to find a draft, pass the returned object through a pure helper
and observe it. The program read back `draft from the host` in two Effects
and the host counted zero writes. The HIR tests also checked that a snapshot
of the wrong type and a helper performing an additional Effect are rejected.
[Gateway test](../../hosts/tauri/tests/gateway.rs)

The Rust embedding registered and called single-segment operations of 100 and
128 bytes and a dotted name with a long segment. Registration rejected a
129-byte name. A separate callback charged 3 Fuel, wrote once and panicked.
The subscriber observed one `session_failed` at dispatch for the
first Effect, with the updated Fuel. The caller caught the original panic
and observed `HostUncertain` on the next poll.
[Embedding tests](../../crates/leselang-vm/tests/embedding.rs)

The independent Rust agent discovered a test host and saved a plan. The
host executable lost its execute permission before the run. The agent
reported an execution-phase failure with `execution_started` and
`possible_partial_effects` both false. The execution marker and report
were absent. [Catalog agent tests](../../consumer/examples/catalog_agent/tests.rs)

Python, C11 and C++17 each ran five meter cases against the registered
worker. Starting at `u64::MAX - 1`, each host committed one add, read back
the exact maximum and had 9994 Fuel left. Starting at the maximum, each
host counted one add attempt, zero commits and zero reads. The balance
remained at the maximum. The other cases covered an ordinary success,
a missing grant and a wrong result type after a write.
[Shared meter cases](../../fixtures/application-operations/two-effects.json)

The local `language` and `consumer` check groups passed 2,424 and 861 tests,
respectively, including the original 100-byte catalog discovery case. The
registered GUI comparison matched all 15 cases across Rust, Node and C#.

## 2026-12-03 — Reply delivery, request deadlines and CLI input

On macOS arm64, the Node worker and the in-page Wasm VM each completed a
read-only program when the application replied to every request and then
threw during cleanup. Each transport delivered two inventory requests,
including bootstrap. An exception before reply reached the caller. The
Wasm error subscriber also received exactly one dispatch failure for
`gui.list`, Effect 1. [Node worker test](../../consumer/javascript/tests/integration.test.mjs)
· [Wasm tests](../../packages/javascript/test/wasm/registered.mjs)

A C# protocol test gave a handler 250 ms. The handler committed once and
then waited for its request token. Expiry faulted the task with
`TimeoutException`. The same host completed a subsequent zero-Effect task.
The CLI tests supplied different programs on stdin and in a file named
`-`. The literal argument `-` returned 42 from stdin and `./-` returned 7
from the file. Missing paths `-/` and `-/.` produced `LSI0001` and empty
stdout. [C# deadline test](../../consumer/dotnet/ProtocolChecks.cs)
· [CLI tests](../../crates/leselang-vm/tests/cli.rs)

Two Release runs used the same local Apple M2 build, fixtures and runtime
versions, with 3 warm-ups and 30 measured rounds each. In the ordinary
15-case GUI suite, median process times were 8.54 ms for embedded Rust,
194.07 ms for Node and 850.43 ms for C#. In the separate profiled run,
worker launch through the ready handshake took 42.1% of total suite time
for Node and 77.2% for C#. The ordinary and instrumented raw samples are in
`target/benchmarks/registered-gui.ut4P5Y` and `target/benchmarks/worker-phases.3BD0m5`.
Each summary includes the .NET apphost, both assemblies, dependency manifest
and runtime configuration hashes. [Benchmark method](../../benchmarks/README.md)

## 2026-12-03 — Cancellation and observers in application hosts

On macOS arm64, the independent Node publication Consumer ran
`publish_article` followed by `read_publication` against the Rust worker.
The first run's asynchronous stderr subscriber rejected during the second run.
Node in strict unhandled-rejection mode previously failed this check. Both
tasks now verified, the read returned `Retained draft`, and the application's
publish count stayed at one. Separate tests delivered a late UI observer
rejection to both the single-task and workflow session during the next task.
[Node Consumer](../../consumer/javascript/tests/integration.test.mjs) ·
[Agent sessions](../../packages/javascript/test/workflow.test.mjs)

A profiled Node worker fixture returned its original report when the timing
subscriber threw, and an explicitly cancelled run still reported cancellation.
A late rejection from the timing subscriber also preserved both outcomes.
Invalid timing frames continued to fail the transport checks.
[Worker tests](../../packages/javascript/test/node-transport.test.mjs)

The JavaScript GUI bridge was revoked while an invoked click waited, both
before and after its commit. Both replies carried `uncertain/revoked`.
The first action left zero writes and the second left one click. Revoking
at the deadline returned `uncertain/deadline`. In the Rust embedding,
cancelling before a request, while it awaited authorization, after dispatch,
and after accepting its receipt preserved the remaining Fuel. Only the
two outstanding requests appeared in cancellation metadata. The Consumer
also checked the committed write count and rejection of the late receipt.
[GUI bridge](../../packages/javascript/test/bridge.test.mjs) ·
[Rust Consumer](../../consumer/tests/session_logging.rs)

The C# Consumer rejected direct `async void` log subscribers at construction,
including either position in a two-subscriber multicast delegate. Two
synchronous subscribers each received 10 debug records, 2 info records,
and 0 error records across three runs of the same two-Effect meter.
Each run committed one write and used the same Fuel as the ordinary run.
[C# Consumer](../../consumer/dotnet/Program.cs)

Kyuubiki's own `hub-leselang-navigation.test.mjs` loaded this checkout's
JavaScript SDK and native worker. It exercised the Hub frontend in headless
Chrome with the test desktop backend and the bundled project fixture.
Opening the project library and opening Tools each issued one click on the
initial run and zero on repeat. Changing the visible page between click and
readback returned false. The project lookup also passed during sync, failure
and retry. Both tests passed with zero skips.

In the browser Consumer, the same draft workflow used 10 Effects with
the native worker and with offline Wasm. Both retained one save when
the acknowledgement stayed pending and reported the failed predicate
`save_acknowledged`. Across independent tabs, refreshing or closing the
draft before its write left zero saves. Closing it after its save retained
the committed write. All three replacement pages received zero input and
click events. Rust, Node and C# also matched all 15 shared registered-GUI
cases, including their application readbacks and commit counts.
[Browser acceptance](../../consumer/javascript/browser/acceptance.mjs) ·
[Shared GUI cases](../../fixtures/registered-gui/publication.json)

## 2026-12-03 — Node protocol module and build cache cleanup

On macOS arm64, the packed SDK and an external JS/TS Consumer exercised the
Node entry after GUI and scalar worker decoding moved into a private module.
The SDK passed 384 tests, the Tauri frontend 115, and the Node Consumer 94.
The scalar Consumer's five cases produced byte-identical Python, C and C++
observation files. Removing the native intermediates after a successful run
reduced one run directory from 116 KiB to 12 KiB. A simulated C++ compiler
failure retained the C executable and both object files for inspection.

Cargo removed 3,244 files (788.1 MiB) from the lean build of 211 Tauri
desktop dependency packages. The allocated size of `target/` went from
2,841,568 to 2,024,216 KiB immediately across cleanup. SHA-256 checks matched
for 1,565 files, including the existing workers, desktop bundles, offline Wasm
artifacts and recorded verification and benchmark outputs.

After cleanup, Kyuubiki's `hub-leselang-navigation.test.mjs` used the existing
native worker and the rebuilt SDK to navigate the real Hub frontend in
headless Chrome. The first navigation to the library clicked once. Repeating
it clicked zero times, and changing tabs before readback returned false.
Both tests passed with the local backend fixture. The existing Rust, Node
and C# Consumers also matched on all 15 registered GUI cases after cleanup,
including actual edits and clicks when a write lost its acknowledgement.

## 2026-12-03 — Human edits and receipt-scoped long jobs

The independent reference submitted a human-confirmed draft through a native
GUI worker and used a scalar worker to observe the application-owned job. In
headless Chrome 158 on macOS arm64, the button initially admitted `350 N`.
After the VM observed the button, the test entered `37 N` using a browser
input event. The stale click was refused, the disabled button exposed
`draft_conflict`, the model and input retained `37 N`, and zero jobs were
submitted. After a human confirmation, the submit handler created one job
and reported an uncertain outcome when its acknowledgement was interrupted.

Once the first Chrome target disappeared, the application advanced the job
to `running` and then `failed`. Lookup in the second window was refused until
the user granted read access. The window first displayed a different job's
successful output, then recovered the submitted job's receipt. Selecting
that receipt cleared the old output. A verified observation showed `failed`
and an empty result on screen. A write was refused under the new read grant.
[Chrome acceptance](../../consumer/javascript/browser/receipt-job-acceptance.mjs)

The Node and embedded Rust Consumers used the same submit, lookup and
observe programs. Node closed the submitting host after recording the job
and before delivery of the worker reply. Rust dropped the dispatched receipt
before VM acceptance, and separately dropped a request before dispatch. A
fresh read found one job after the former cut and no job after the latter.
Independent checks also covered a late success after window closure and a
job changing status between the handler's snapshot and the verifier's read.
The host remained alive across window closure in these runs.
[Shared fixture](../../fixtures/application-operations/receipt-jobs.json) ·
[Integration guide](../guarded-jobs.md)

The Workbench feedback also identified two follow-ups for future acceptance.
A release manifest should bind the source revision and development dirty flag
to hashes of the exact worker and shipped SDK artifact. For large reports,
a reader should obtain a summary and snapshot ID, then read numbered pages
from that immutable snapshot or receive an explicit expiry. Both were open
at this milestone. Later checks cover the
[worker and SDK build inventory](../versioning.md#identify-the-actual-build)
and the [snapshot reader](../guarded-jobs.md#read-a-completed-report-by-snapshot-and-page).

## 2026-12-03 — Source release and downstream build identity

On macOS arm64, a local Git archive of the published `0.2.5` implementation
at `642cbc348a3896cd3218d5048aa1705bf8763d56` supplied the reference worker
and SDK sources. The build used the locked offline Rust dependencies and
the pinned TypeScript compiler with matching SDK lockfile bytes. The current
working checkout separately built its own worker and packed SDK.

The released SDK with the development worker passed the installed Node
Consumer, and the development SDK with the released worker passed the same
Consumer. Each run installed one tarball in a fresh application and tested
typed public imports, scalar Effects, GUI publication, a failed write with
a committed side effect, and cancellation followed by readback.

The local development inventory identified checkout `07007c2` as dirty and
the published source baseline as `642cbc3`. Its native worker, packed
`@leselang/bridge@0.1.0` and Wasm digests verified against the delivered
bytes. Substituting the tarball built from the published source kept the
package name and version identical and failed with `Artifact mismatch: bridge`.
This qualifies the two tested Node-worker pairings and the artifact identity
check. Browser runtime execution and independent product workflows have
their own acceptance records. [Upgrade procedure](../versioning.md)

Workbench's existing `describeLeselang` probe also recognized the source
version and registered GUI catalog. Its SHA-256 for the compatibility
example worker matched the inventory for that executable. Its existing
single-module bridge digest and the new tarball digest cover different
files. Local artifacts and the two installed-Consumer runs are under
`target/verification/version-line.rsR21s/`.

## 2026-12-03 — Compiled scalar operations and live authority

On macOS arm64, we built the CLI from an archive of `0269dd8` and from the
optimized working tree. Both ran `examples/two_effects.lese` with JSON
diagnostics and Effect tracing at Fuel budgets 0 through 64 and 10,000,
with and without permission for `stdio`. All 132 pairs produced identical
stdout, stderr and exit status. With permission and 15 Fuel, the first line
was written and the second dispatch failed. At 22 Fuel both lines were written.
Without permission the host wrote zero lines at every budget.

An independent Rust Consumer registered two integer-returning operations
with different grants and compiled a program choosing between them. Revoking
the unselected branch's grant before the first poll failed the session with
zero handler calls. A fresh session with both grants returned the selected
operation and its original source span, then dispatched once and returned 7.
The [paired benchmark](../../benchmarks/session-log.md#frozen-operation-lookup-2026-12-03)
records the in-process execution cost and the measured artifacts.

Rust, Node and C# matched all 15 registered GUI cases, including cancellation
after one edit and a grant revoked before a write. Python, C and C++ matched
all five scalar cases through the native worker. Missing authority left zero
commits, while a bad result after a write left one. The release Wasm module
also passed all nine transport tests under Node with JSPI enabled.

## 2026-12-03 — Registered gateway byte limits

The original and optimized gateways ran the same three wire-boundary tests on
macOS arm64. A transport recorded each write. A 32,769-byte request left zero
writes, and the next 32,768-byte request reached the host with request ID 2.
A 32,768-byte reply returned the full value. After a 32,769-byte reply, the
connection was retired and a second call left the host's write count at one.
When the host also revoked authority during the write, revocation took
precedence. The tests sized the complete encoded objects with nested values,
multibyte UTF-8, quotes, backslashes and control characters.

The independent Rust, Node and C# GUI Consumers agreed on outcomes, readbacks
and commits in all 15 cases. Python, C and C++ matched all five scalar cases
using the real worker.

On Chrome 158.0.8127.107, native and offline Wasm draft runs agreed on both
the report and actual page state. A verified save took 10 Effects and left
9,535 Fuel. With acknowledgement pending, verification failed after one
committed save and left 9,525 Fuel. Closing a tab after the save preserved
that write, and the replacement page recorded zero input and click events.
The [gateway measurements](../../benchmarks/worker-phases.md#registered-gateway-size-checks-2026-12-03)
include in-process write/read exchanges and both independent worker Consumers.

## 2026-12-03 — Node worker string decoding

On macOS arm64, the original and optimized Node SDKs passed the same three
decoder tests. Both accepted the same Unicode strings at the 512 KiB limit
and rejected oversized strings, duplicate keys with different spellings and
invalid UTF-8. A subsequent valid frame decoded successfully after a failure.
The independent installed SDK Consumer passed workflow, partial-write and
cancellation checks. The Rust, Node and C# Consumers agreed on all 15
registered GUI cases.

Chrome 158.0.8127.107 used the native worker through the Node relay to save
`草稿 "A" ✓` once and verify the result with 9,535 Fuel remaining. A second
draft remained saved exactly once when acknowledgement stayed pending.
Verification reported failure with 9,525 Fuel remaining. Both runs accepted
10 Effects. The [decoder and real-worker measurements](../../benchmarks/node-worker-decoding.md)
cover the same-worker SDK comparison and the combined gateway and SDK changes.

## 2026-12-03 — Standalone worker request encoding

On macOS arm64 the locked worker build produced identical compact request
bytes to the previous encoder for protocol versions 1–4. A record of 65,536
bytes including LF was accepted. Adding one byte produced the existing
wire-limit error. With each Release worker, the Node and C# Consumers matched
all 15 publication scenarios, including committed mutations and readbacks
from fresh sessions. The independent Rust Consumer agreed with both hosts
on all 15 cases. Python, C11 and C++17 matched the five scalar scenarios.
Missing authorization left the balance untouched, while a bad return value
after a write left exactly one committed change.

Chrome 158.0.8127.107 saved once and verified the draft with 9,535 Fuel
remaining. With acknowledgement pending, verification failed with one
committed save and 9,525 Fuel remaining. The guarded job fixture preserved the
human's `37 N` edit, submitted once, and displayed an empty result when the
reopened job reported failure.
[Encoding and end-to-end results](../../benchmarks/worker-phases.md#outgoing-request-frames-2026-12-03)

## 2026-12-03 — C# host runtime and worker startup

On macOS 27.0.1 arm64, the same Release `net10.0` Consumer and registered
worker passed all 15 publication scenarios under .NET 10.0.5 and 11.0.0.
Both runs matched the authorized operations, committed edits and clicks,
failure or cancellation outcome, and two fresh readbacks in every case.
Cancellation before an edit left zero writes. Cancellation after an edit
left one edit and zero clicks. In 60 ordinary paired comparisons the
.NET 11 host finished the entire suite sooner in every pair.
Both runtimes also passed the scalar Consumer's grant, post-write failure,
revocation, lost-reply and cancellation checks. The Rust, Node and C#
Consumers agreed on the same 15 GUI observations in the cross-language check.
[Startup measurements and runtime fingerprints](../../benchmarks/dotnet-startup.md)

## 2026-12-03 — Repeated worker sessions and failed host callbacks

On macOS arm64 with .NET 10.0.5, 24 real worker sessions exercised scalar
success, compilation failure and registered GUI success. The C# Consumer's
open descriptor count rose from 82 to 100 before the fix. Closing the
redirected streams at session exit kept the count at 81 across the same run.
[Consumer regression](../../consumer/dotnet/ProtocolChecks.cs)

The Node scalar host was tested with a synchronously required grant or
observation callback returning a Promise that rejected after the task failed.
The direct and routed agent workflows also exercised this mistake during guard
capture and freshness checks. The late rejection stayed inside the failed
attempt. The direct workflow made zero writes and a fresh attempt made one
verified write.
[Scalar host](../../packages/javascript/test/operation-host.test.mjs) ·
[Direct workflow](../../packages/javascript/test/workflow-decision.test.mjs) ·
[Routed workflow](../../packages/javascript/test/routed-workflow-host.test.mjs)

An embedded host with a string-to-string operation now gets a purity
diagnostic at the inner call when two Effects are nested directly. Binding
the result first compiles. Malformed `field` and `member` calls retain their
own diagnostics and source locations.
[Compiler regression](../../crates/leselang-vm/src/embedding/diagnostics.rs)

## 2026-12-07 — LeseLang 0.3.0 downstream upgrade

On macOS arm64, the CLI built from `fb5e28cb3f29b3f9d8b5a685ce8966dcffe835f9`
reported `leselang 0.3.0`. The build inventory verified the native worker,
Wasm module and packed `@leselang/bridge@0.3.0` against that clean source
revision. The Python wheel and NuGet package each declared version `0.3.0`.
An application compiled against the previous .NET SDK loaded the DLL from
the new package and read its request limit without recompilation.

The same installed-package Consumer exercised both mixed deployments using
the 0.2.5 artifacts recorded above. The old bridge with the new worker and
the new bridge with the old worker each passed scalar Effects, GUI readback,
cancellation and failure after a write. Importing the new example catalog
with the old bridge failed at its `createSemanticCatalogBuilder` import.
The shared-contract runs used the earlier application's catalog and public
API. [Reproduce both pairings](../versioning.md#check-a-mixed-version-deployment)

Rust, Node and C# agreed on all 15 registered GUI cases. Python, C and C++
agreed on the five scalar cases, including the balance left by a write that
returned an invalid result. Chrome 158 verified draft readback against both
the native worker and offline Wasm. The offline workflow also passed queue
verification and independent-tab interruption checks.
[GUI fixture](../../fixtures/registered-gui/publication.json) ·
[Browser acceptance](../../consumer/javascript/browser/acceptance.mjs)

## 2026-12-07 — Inspecting a worker before the first session

On macOS arm64, the registered 0.3.0 worker returned exit status 1 and a
partial-effect warning for `--help` and `--version`. In the subsequent
development build, both queries exited successfully with empty stderr
and closed stdin. The version line was `leselang-agent-worker 0.3.0`.
An independent Node probe copied outside the source checkout used help
to identify the GUI catalog and scalar capability queries, then read each
JSON response. Invalid command combinations produced no protocol frames.
An interrupted `--serve` invocation retained its partial-outcome diagnostic.
[Worker tests](../../hosts/registered/tests/worker_capabilities.rs) ·
[Independent probe](../../consumer/javascript/tests/worker-capabilities.test.mjs)

The first-host walkthrough ran the independent Python meter against this
executable. A granted add and read left one write, a missing grant left
zero, and an invalid reply after the add left one. The Python, C and C++
Consumers agreed on all five shared scalar cases. One diagnostic still
misidentified the caller: the Python write with an invalid reply printed
`JavaScript uncertain: invalid_result` on worker stderr.

## 2026-12-07 — First registered GUI workflow

On macOS arm64, the post-0.3.0 Node Consumer ran the same review-button
program against the standalone Rust worker in three fresh processes.
Each started with a pending review. The read-only worker and the Node
model agreed on every final state. The documented commands also ran from
a clean source copy using locked dependencies from local caches.

| Host grant and behavior | Click reply | Verified | State | Commits |
| --- | --- | --- | --- | ---: |
| Grant `review.click` | `ok` | true | done | 1 |
| Provide read access only | `rejected` | false | pending | 0 |
| Grant the click and throw after commit | `uncertain` | false | done | 1 |

Interrupting delivery of a successful local click reply left one completed
review. A new read-only worker confirmed it while execution remained
unverified. When a readback was unavailable or disagreed with the model,
the Consumer preserved the model and refused verification. The separate
Rust, Node and C# comparison still matched all 15 shared GUI scenarios.
[Run the example](../node-agent-host.md#first-gui-workflow) ·
[Independent Consumer tests](../../consumer/javascript/tests/first-gui.test.mjs)
[Run the walkthrough](../../packages/README.md#run-a-first-host-from-source)

## 2026-12-07 — Registered GUI readback and host failure handling

On macOS arm64, the review workflow completed one real write. Reusing its
action report as the readback, or returning a previous read-only report
without observing this run, previously produced `verified: true`. Both
now leave verification false and preserve the one completion. A contradictory
snapshot or a missing Fuel, Effect count or action snapshot also leaves
the write unverified. The Rust, Node and C# Consumers agreed on all 15
shared GUI scenarios. [Review tests](../../consumer/javascript/tests/first-gui.test.mjs)

The registered JavaScript host accepted a fresh call after a caller passed
an AbortController in place of its signal, and after a wrapped signal threw
while adding or removing an abort listener. A previously committed edit
remained visible. [SDK tests](../../packages/javascript/test/registered-host.test.mjs)

The Python Consumer checked both the terminal error and worker stderr for
the generic `lese.operations` profile. Overflow reported
`host rejected: balance_overflow` with zero writes. A wrong return type
after an add reported `host uncertain: invalid_result` with one write.
Neither case reached the next read. Python, C and C++ agreed on the retained
state in all five shared scalar cases. [Python tests](../../consumer/python/test_meter.py)

## 2026-12-07 — Scalar compile diagnostics before dispatch

Viento Studio reported that an unknown operation and a mis-typed page
offset produced only category text with its pinned worker. On macOS arm64,
an independent Node application ran both cases against the local Rust
worker with v4 compile diagnostics enabled. The SDK received the unknown
operation name or the parameter name and both scalar types. Ranges selected
the callee and the literal in source containing multibyte characters. A
qualified name with a comment between segments produced the same normalized
operation name. All three runs stopped before the application's first callback.
The ordinary v4 error frame and successful report remained unchanged.
A separate Node run registered two read-only signatures using the names in
the feedback. It located `studio.world.summry` at bytes `[12, 31)` and
the string passed to `studio.objects.page` as `offset` at `[66, 69)`.
Both stopped with zero handler calls. This run used a local test host.
The Studio UI and its publishing service were outside this verification.
[Shared cases](../../fixtures/application-operations/compile-diagnostics-v1.json) ·
[Independent Node tests](../../consumer/javascript/tests/operations-conformance.test.mjs)

## 2026-12-07 — Request argument ownership

The registered gateway delivered a nested string to the transport using the
caller's original allocation. Two Release benchmark runs on macOS arm64
measured lower in-process exchange times with both short and escaped text.
The independent Node article workflow retained one publication and two
application reads on each submission. Repeat submission latency was within
run-to-run variation. [Measurements and workload](../../benchmarks/worker-phases.md#moving-request-arguments-into-the-frame-2026-12-07)

## 2026-12-12 — LeseLang 0.3.6 downstream upgrade

On macOS arm64, the clean source revision
[`b4633c6fbf974dee2449b9e711198c2b0306f020`](https://github.com/Team-silvortex/leselang/commit/b4633c6fbf974dee2449b9e711198c2b0306f020)
produced a Release worker reporting `leselang-agent-worker 0.3.6`, a Release
Wasm module and a packed `@leselang/bridge@0.3.6`. The
[acceptance inventory](0.3.6-macos-arm64.json) verified all three with
`--require-baseline`. Its digests identify the files tested here. A separate
build needs its own inventory. The Python wheel and NuGet package each
declared 0.3.6. This is a source release.

The previous Consumer came from
`fb5e28cb3f29b3f9d8b5a685ce8966dcffe835f9`. The following checks used
the earlier application's existing APIs.

| Consumer | Pairing | Result |
| --- | --- | --- |
| Rust 0.3.0 | 0.3.6 crates | All 54 embedding, diagnostic, job receipt and session log tests passed. |
| Node 0.3.0 | 0.3.0 bridge with 0.3.6 worker, then 0.3.6 bridge with 0.3.0 worker | Both installed-package runs passed GUI readback, scalar execution, partial failure and cancellation. |
| C# built against 0.3.0 | 0.3.6 worker with the original DLL, then the DLL from the 0.3.6 package | Both runs passed without recompiling the application. Two Effects returned `9007199254740993` with 9,994 Fuel remaining. |

The 0.3.6 Node application also passed with the new worker and packed SDK.
The 0.3.6 Node and C# Consumers each ran the [six receipt and interruption
cases](../../fixtures/application-operations/operation-evidence.json) with
both workers. All 24 observed records matched the fixture, including
committed writes and fresh read-only lookups.

Chrome 158 verified native and offline draft behavior, queue and cross-page
workflows, including independent-tab cancellation. In the initial Node
Wasm setup the application and host loaded separate copies of the same
SDK, and the article test failed with `registered_application_detached`.
With both resolving to the packed SDK, all 47 checks passed.
[SDK setup](../javascript-sdk.md) · [Mixed-version checks](../versioning.md#check-a-mixed-version-deployment) ·
[Cross-host operation evidence](agents.md#2026-12-12--cross-host-operation-evidence)
