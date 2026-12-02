# Acceptance Records

These records preserve observed results from named development milestones.
Dates, application versions, source flows, Effect/Fuel counts and failure scope
belong to those runs. Historical test totals are not the current suite size.
Current setup and contract instructions remain in the linked guides.

| Record | Milestones and evidence |
| --- | --- |
| [Development tensor](development-tensor.md) | 2026-11-27 local Phase I catalog validation, task selection, dependency isolation and language and host regressions |
| [AppKit](appkit.md) | 2026-11-13 native form inspection, typed inputs and native helpers |
| [macOS Accessibility](macos-ax.md) | 2026-11-13 TextEdit, Calculator, Stickies, Finder, Preview and explicit wait checks |
| [JavaScript and Tauri](javascript.md) | 2026-11-13 independent Node Consumer and real Tauri form execution, 2026-12-02 [native browser drafts](javascript.md#2026-12-02--drafts-in-a-regular-chrome-tab), [offline Wasm parity](javascript.md#2026-12-02--offline-wasm-and-native-draft-parity), [one agent in two applications](javascript.md#2026-12-02--one-offline-agent-in-two-web-applications), [verified transfers between offline pages](javascript.md#2026-12-02--verified-ticket-transfer-between-offline-pages) and [explicit grants across independent tabs](javascript.md#2026-12-02--explicit-grants-across-independent-tabs) |
| [Agents](agents.md) | 2026-11-13 Rust catalog agent, semantic planning and conversation entry; 2026-11-20 workflows, observed results, conditions, two TypeScript GUIs, public registered/Node interfaces, installed Consumers, standalone Rust worker and typed semantic authoring. The 2026-11-27 records cover application-declared operations, the Windows worker, conditional selection, [shared operation failures](agents.md#2026-11-27--shared-operation-failure-vectors), [lost write replies](agents.md#2026-11-27--losing-a-write-request-or-its-successful-reply) and [same-key retry](agents.md#2026-11-27--same-key-retry-after-an-interrupted-write) across Rust, Node and C# Consumers. |

The [Python, C and C++ scalar run](agents.md#2026-11-27--scalar-hosts-in-python-c-and-c)
records the two granted Effects, refusal before a write and invalid handler
result after a write on macOS arm64.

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
