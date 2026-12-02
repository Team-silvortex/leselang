# JavaScript And Tauri Acceptance Records

These dated records retain their original application, platform, source and test
scope. Historical counts describe the named milestone, not the current suite.
Follow the linked source guides for current setup and contracts; see the
[acceptance index](README.md) for other components. Paths under `target/` identify
local ignored evidence and are not distributed artifacts. References within a
record to “this guide” or “above” retain the context of its linked source guide.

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
