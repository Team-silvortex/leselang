# JavaScript And Tauri Acceptance Records

These dated records retain their original application, platform, source and test
scope. Historical counts describe the named milestone, not the current suite.
Follow the linked source guides for current setup and contracts; see the
[acceptance index](README.md) for other components. Paths under `target/` identify
local ignored evidence and are not distributed artifacts. References within a
record to “this guide” or “above” retain the context of its linked source guide.

## 2026-12-03 — Exact click counts in registered reports

On macOS arm64, the independent Node Consumer published an article with the
Rust worker. The test changed only the title control's click count in the
returned after-state from `0` to `0.0`. The business predicates still passed.
The previous host reported `verified`. The fixed host returned
`observation_invalid` with possible partial effects. A new read-only task
verified the saved article body, and application counters recorded one title
edit, one body edit, and one publication. [Consumer regression](../../consumer/javascript/agent/execution-failure.test.mjs)

The SDK tests exercised both inventories with integer endpoints, decimal and
exponent notation, negative zero and an out-of-range count. A floating-point
metric named `clicks` outside the inventories retained its application meaning.
The same three focused tests failed before the fix and passed afterward.
With the SDK and worker built, run from the repository root.

```sh
node --test --test-name-pattern='registered observation counts require u32|a floating-point observation count' \
  packages/javascript/test/registered-host.test.mjs consumer/javascript/agent/execution-failure.test.mjs
```

## 2026-12-03 — A review button becomes an editor during a click

On macOS arm64 the independent Node Consumer used the Rust worker to click a
review button. The handler committed a switch to a text field displaying
`awaiting confirmation`, then attempted a second commit after an await.
Before the fix the handler ran once and wrote twice. After the fix the task
failed with possible partial effects. A fresh read-only task found the text
field still displaying `awaiting confirmation`, with one click and one write.
[Worker regression](../../consumer/javascript/agent/registered-task.test.mjs)

The Bridge tests covered both button-to-field and field-to-button changes.
An action that ended after the first commit returned `ok`. An action that
attempted the second commit returned `uncertain` with `not_clickable` or
`not_editable` respectively. All three focused cases failed before the fix
and passed after it. With the SDK and worker built, run from the repository root.

```sh
node --test --test-name-pattern='rechecks the control role|a worker click that opens an editor' \
  packages/javascript/test/bridge.test.mjs consumer/javascript/agent/registered-task.test.mjs
```

## 2026-12-03 — Synchronous control reads at click admission

On macOS arm64 with Node 24.6.0, the independent Consumer used a local Rust
worker to write a note, then requested a review click. The control reader
returned a pending native Promise during the click's pre-action read.
Before the fix, adding the cached review fields to that Promise let the
click run and the task reported `verified`. A plain Promise refused the click
but its later rejection escaped to Node.

After the fix both requests failed with zero click-handler invocations. The
original note remained the only write. After the Promise rejected, a fresh
worker task verified the review still read `pending`. The SDK tests also
covered independent application observations and a Promise from another
JavaScript realm in live and disposed DOM bindings using a Node EventTarget
fixture. [Independent Consumer test](../../consumer/javascript/agent/registered-task.test.mjs)

The same five focused cases failed before the fix and passed afterward.
Run from the repository root with the independent Consumer's worker built.

```sh
npm run build --prefix packages/javascript
node --test --test-name-pattern='a Promise from a control reader' \
  packages/javascript/test/registered-application.test.mjs \
  packages/javascript/test/dom.test.mjs consumer/javascript/agent/registered-task.test.mjs
```

The `javascript` and `node-consumer` regression groups passed. The separate
`registered-gui` group matched observations and side effects across Rust, Node
and C# for all 15 shared GUI cases.

## 2026-12-02 — Explicit grants across independent tabs

Chrome 158.0.8127.107 on macOS arm64 opened the launcher, queue and draft as
three top-level tabs with networking and caching disabled. The native
relay was stopped. Each application loaded its own Rust/Wasm runtime. Chrome
input events clicked the grant buttons, and the same offline agent bound
the queue's verified string to the draft's title.

| Submission | Verified queue display | Observed draft and workflow result |
| --- | --- | --- |
| Draft declines its invitation | No call, display `A000` | Run disabled, zero inputs, clicks and saves |
| Both pages grant | `A001` | One input, one save click, receipt `confirmed`. Both steps verified, with 6 and 10 Effects. |
| Refresh before save delivery | `A002` | Workflow cancelled. The old draft received no additional input or click. The reloaded and newly granted draft each stayed empty. |
| Close before save delivery | `A003` | Workflow cancelled. The replacement stayed empty after granting and replaying the old request on its original port. |
| Close after save, before the reply arrives | `A004` | The old draft showed one confirmed save. The launcher reported possible partial effects. The replacement received zero inputs and zero save clicks. |
| New submission after reauthorization | `A005` | One input and one confirmed save of `A005` in the replacement. |

The acceptance driver delays one message on its original port to position
the interruption precisely. It reads the controls of each document and
counts DOM input and save events independently of the workflow report.
All three interruptions retained the verified queue step. One full run
measured 36 ms from refresh to cancellation, 28 ms from close before
delivery, and 2 ms from close after save. The test allows five seconds
for each observation. Reproduce with `sh scripts/check.sh browser-wasm`.
[Interactive example](../../consumer/javascript/browser/README.md#run-the-workflow-in-independent-tabs) · [Chrome acceptance](../../consumer/javascript/browser/tabs-acceptance.mjs)

## 2026-12-02 — Verified ticket transfer between offline pages

Chrome 158.0.8127.107 on macOS arm64 opened `workflow.html` with the native
relay stopped and browser networking and cache disabled. One parent workflow
session connected the two sandboxed documents to their own registered Rust/Wasm
hosts. Each click proposed two tasks, `call_ticket` followed by `save_draft`
with its title bound to the first task's verified string result.

| Submission | Queue count / screen | Saved title / count | Attempted steps | Effects / remaining Fuel |
| --- | --- | --- | --- | --- |
| First call | 1 / `A001` | `A001` / 1, confirmed | Call, save | 6 / 9,813 and 10 / 9,575 |
| Second call in the same documents | 2 / `A002` | `A002` / 2, confirmed | Call, save | 6 / 9,813 and 10 / 9,567 |
| Stalled display in fresh documents | 1 / `A000` | Empty / 0, idle | Call, failed `display_matches_call` | 6 / 9,813 |

Five fresh browser processes repeated the two transfers and the stalled
display. The test inspected the compiled module's registered-runtime exports
in each document, read the controls through Chrome's isolated test world and
compared them with the raw Rust snapshots. For the stalled display
it counted zero draft input events and zero save-button clicks. The first
step reported possible partial effects. Its queue call remained recorded, and
the draft page received no executable plan. The offline run produced no HTTP,
WebSocket or sibling-file requests. Reproduce with `sh scripts/check.sh browser-wasm`.
[Interactive workflow](../../consumer/javascript/browser/README.md#call-a-ticket-and-save-it-in-the-other-page)

## 2026-12-02 — One offline agent in two web applications

On macOS arm64, Chrome 158.0.8127.88 ran both standalone applications through
the public `@leselang/bridge/wasm` entry. The draft's native and Wasm results
matched the two cases below, including source, raw reports and DOM. The ticket
queue used the same form controller and offline provider with its own
two-task catalog. On each fresh queue page, submitting the draft's
`save_draft` command failed before source generation. The count stayed at
zero and the display stayed at `A000`.

| Queue page | Command | Agent result | Count | Display | Effects | Remaining Fuel |
| --- | --- | --- | ---: | --- | ---: | ---: |
| Normal | `task advance_queue` | Integer `1`, verified | 1 | `A001` | 6 | 9,814 |
| Same page, after advancing | `task inspect_queue` | String `A001`, verified | 1 | `A001` | 2 | 9,945 |
| Stalled display | `task advance_queue` | Integer `1`, failed `display_matches_call` with possible partial effects | 1 | `A000` | 6 | 9,814 |
| Same page, after failure | `task inspect_queue` | String `A000`, verified | 1 | `A000` | 2 | 9,945 |

The runner read the visible counter and screen independently of the Rust
report for every submission. The native relay was already closed on first
navigation to the standalone files, with browser networking and caching
disabled. Chrome recorded Wasm compilation and zero HTTP, WebSocket or other
local file requests. Reproduce with `sh scripts/check.sh browser-wasm`.
[Browser Consumer guide](../../consumer/javascript/browser/README.md)

## 2026-12-02 — Offline Wasm and native draft parity

On macOS arm64 with Chrome 158.0.8127.88, the same agent form, catalog and DOM
handlers ran the two draft scenarios against the native worker and the embedded
Rust compiler and VM. After both native runs, the test closed the loopback
relay and created a fresh browser context. It disabled networking and caching
before opening the standalone HTML file. Chrome reported loading WebAssembly
and observed zero HTTP or WebSocket requests during either offline run.

| Submitted title | Agent result in both runs | Saved count | Receipt | Effects | Remaining Fuel |
| --- | --- | ---: | --- | ---: | ---: |
| 草稿 "A" ✓ | Verified, returned the submitted title | 1 | `confirmed` | 10 | 9,535 |
| 保留的草稿 B | Returned the title, failed `save_acknowledged`, reported possible partial effects | 1 | `pending` | 10 | 9,525 |

The generated programs and raw Rust reports matched exactly between runtimes.
The runner independently read the input, saved title, count and receipt from
the document and checked them against each report's before/after snapshots.
The failed verification retained one committed write. Reproduce with
`sh scripts/check.sh browser-wasm`. [Browser Consumer guide](../../consumer/javascript/browser/README.md)

## 2026-12-02 — Drafts in a regular Chrome tab

On macOS arm64, Chrome 158.0.8127.88 ran the
[draft Consumer](../../consumer/javascript/browser/README.md) headlessly with a
temporary profile. The test submitted each task through the page's agent form.
The offline provider read the declared catalog and generated Lese. The local
Rust worker executed ten Effects per submission. Each case started in its own
tab with a save count of zero.

| Input title | Agent outcome | Actual saved title | Save count | Acknowledgement | Remaining Fuel |
| --- | --- | --- | --- | --- | --- |
| 草稿 "A" ✓ | Verified | 草稿 "A" ✓ | 1 | `confirmed` | 9,535 |
| 保留的草稿 B | Verification failed at `save_acknowledged` | 保留的草稿 B | 1 | `pending` | 9,525 |

The runner read the rendered draft, saved title, counter and acknowledgement
from the DOM and compared them with the worker's report. The second program
returned the saved title and the agent reported possible partial effects.
The relay tests separately exercised a busy run, disconnection and a late
reply during a new execution. Reproduce both checks with
`sh scripts/check.sh browser-consumer`.

## Standalone JavaScript Consumer

Source guide: [javascript-sdk.md](../javascript-sdk.md).

On 2026-11-13, the standalone Node application ran on macOS using the package
entry and the real Rust compiler/VM. A task containing Chinese text, quotes,
a backslash and a newline returned Boolean `true`, nine Effects and 9,149
remaining Fuel. Its five-object report passed the caller's publish, callback
count and unchanged-control checks. The consumer tests also established that a
throw after commit preserves one publication and exits with failure.

The packed-package JavaScript execution and TypeScript declaration checks
passed independently of the repository's source imports. Explicit Node
transport tests passed for pre-sent replies and a stalled child. After migrating
the Tauri frontend to this same package, the real macOS WebView acceptance
passed both successful execution and failure after Save. Linux coverage is
configured in CI; this local record does not claim a Linux run.

## Tauri Form

Source guide: [typescript-host.md](../typescript-host.md).

On 2026-11-13, the host was exercised on a real macOS Tauri WebView:

- The direct form run with `TypeScript ✓` returned Boolean `true`,
  `verified: true`, nine Effects and 9,425 remaining Fuel.
- The independent catalog agent read the Tauri executable's actual catalog,
  generated its LeseLang task, executed it and independently accepted the
  program result and before/after public-state evidence. This used the same
  external agent executable as the AppKit workflow.
- A separate inspection of the native window's Accessibility tree confirmed
  the `tauri://localhost` page, `TypeScript 控件 ✓` in both the input and
  Saved message, one save, zero Other clicks and the page's Verified status.
  This was an independent Accessibility observation, not screenshot evidence.
- The native process regression passed both exit paths: the successful form
  exited zero; a form that completed Save before returning false exited one,
  with `verified: false` and the saved value still present. The Tauri event
  loop returns control to Rust main so the CLI preserves that outcome.

The visible form and saved state were produced by the TypeScript input and
asynchronous Save handlers. Initialization and final public-state checks remain
extra host queries outside the reported nine VM Effects. These results establish
this registered form's macOS desktop workflow; they do not claim a Linux GUI
run or control of arbitrary third-party Tauri applications.
