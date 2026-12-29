# JavaScript And Tauri Acceptance Records

These dated records retain their original application, platform, source and test
scope. Historical counts describe the named milestone, not the current suite.
Follow the linked source guides for current setup and contracts; see the
[acceptance index](README.md) for other components. Paths under `target/` identify
local ignored evidence and are not distributed artifacts. References within a
record to “this guide” or “above” retain the context of its linked source guide.

## 2026-12-29 — Handing back an edited draft

On macOS 27.0.1 arm64, a development tree based on `7e864cd` used
Rust 1.98.0, Node 24.6.0 and Chrome 159.0.8154.113. This trial follows
the [0.5.1 baseline](README.md#2026-12-21--leselang-051-release-candidate).
The [mixed test](../../consumer/javascript/browser/directory/mixed.test.mjs)
paired an independent Rust catalog, a Node service and a Wasm editor.
Chrome delivered real input events to the sandboxed document. The driver
checked its title, input events, saved text, count and receipt separately
from the agent report.

Before the change the held remote save stopped correctly, but the
document offered no way to delegate the remaining work. A second failing
test changed the page after verification without firing an input event.
The UI still claimed the new title was saved. The editor now rechecks
the live copy before displaying confirmation. A startup check also found
the title visible while the first transport was opening, before the
takeover listener existed. The editor now reveals the input only after
installing that listener.

Chrome accepted a multibyte title of 4,097 UTF-8 bytes in the text
field. The assistant declined it before execution but the page reported
an uncertain save. The editor now explains that nothing was submitted
and keeps the entire title available for editing or manual saving.

| Interruption or decision | Observed result | Saves in the original page |
| --- | --- | ---: |
| Edit before the remote save, then explicitly hand back | The user text survived. The local agent verified it without a third input event. A synthetic click did nothing. | 1 |
| Remote save committed, delivery held, edit away and back | A confirmed copy verified read-only. With a pending receipt the result stayed unconfirmed. The delayed delivery was discarded. | 1 in each case |
| Edit away and back during a local save | The held click was rejected. A fresh grant saved the current copy. | 0, then 1 |
| Edit away and back during local verification | The old reply could not complete the new edit. A fresh grant verified the saved copy read-only. | 1, then 1 |
| Page changes its own title without an input event | A change before commit blocked the save. A change before delivery left the earlier copy intact. Neither claimed the current title. | 0 or 1 |
| Previous save pending with different new text | No new submission. | 1 |
| Local transport unavailable | No assistant save. Manual save remained usable. | 0, then 1 |
| Hand back 4,097 and 9,000 UTF-8 bytes, then 4,096 | Both overlong titles stayed intact without submission. The last title saved exactly as typed. | 0, 0, then 1 |

The interrupted transfers read the upstream selection once. The local
agent used a new task in the same open page. The original plan stayed
spent and the old reference could no longer invoke the editor. In the
[standalone directory](../../consumer/javascript/browser/directory/acceptance.mjs)
the original successful run stored `document-7` at count 1. After another
plan was cancelled, local handback saved `保留手写草稿` at count 2 with
directory tracing off and on. The old plan remained cancelled.

One traced browser run failed before typing. The parent had focus on
the frame but the title field did not have focus inside it. Moving
the frame during scrolling reproduced the same failure. The acceptance
driver had measured the click before the next paint. It now measures
after the scroll and sends one click. The [focus regression](../../consumer/javascript/browser/directory/mixed.test.mjs)
checks one actual input event on the moved frame. This rules out stale
coordinates in that case without attributing every focus loss to it.
Three additional browser contexts each ran the standalone directory
with tracing off and on. In all six runs the same two titles appeared in
order and the counter ended at two saves.

`sh scripts/check.sh browser-wasm` passed 3 relay tests, 60 transport
and workflow tests, 27 mixed directory tests and the Chrome acceptance
run. The 27 include 10 new handback cases and the focus regression.
`sh scripts/check.sh node-consumer`
passed the 838-test JavaScript suite without skips. To repeat the new
cases after the browser build, run the following from the repository root.

```sh
node --test --test-reporter=tap --test-name-pattern='handback' consumer/javascript/browser/directory/mixed.test.mjs
```

The trial used a deterministic offline provider, local test data and an
in-memory draft. It did not resume a closed page, restore remote authority,
test live inference or qualify a new release.

## 2026-12-21 — Tracing across owner restart

On macOS 27.0.1 arm64 a development tree based on `a2d47d8` used
Rust 1.98.0, Node 24.6.0 and Chrome 159.0.8154.112. Each
[grant owner](../../consumer/javascript/browser/directory/trace-owner.mjs)
paired a native Rust catalog, a Node service with a registered worker
and three successive Wasm editors. A fresh caller ran one workflow per
document. The [driver](../../consumer/javascript/browser/directory/trace-acceptance.mjs)
waited for the owner process to exit before launching its replacement.
It kept the old pages open and read their controls again after the
replacement finished.

| Delivery after the editor saved | Caller | Final editor call event at debug level | Edits / saves |
| --- | --- | --- | --- |
| Disconnect with the verification reply still in the page | Cancelled, no result | `ended_without_reply` | 1 / 1 |
| Release the verified outcome after the caller left | Cancelled, no result | `late_reply_discarded` | 1 / 1 |
| Complete a newly approved workflow | Verified | `call_verified` | 1 / 1 |

Both interruptions produced `delivery_cancelled` before the workflow
ended. The caller reported `dependency_retired`, the last step reported
`caller_left` and possible partial effects stayed true. The owner observed
the adapter settle **after** the caller stopped. Killing the owner before
that observation could leave the disposition unknown. The test covers
retained controls in live documents and a process restart between trials.
It makes no durability claim for browser storage.

All three cases ran on both sides of a restart with logging off, at debug
level, with a subscriber throwing after each record and with 260 denied
approval checks filling the first dispatch batch. All 24 documents began
empty and retained one edit and one save each. Each owner read the native
selection three times. The same plan returned `spent` on reuse. Copied
references were stale. The old call record and its individual call,
trace, grant and context labels could not exercise a new grant.

The [shared check](../../consumer/javascript/agent/directory/check-trace.mjs)
matched three calls to three VM sessions, with 2, 2 and 10 accepted
Effects and 62 VM records per traced workflow. The overflow marker
accounted for the omitted denials. Traces excluded arguments, values
and authority. With logging off there were no records. A separate
[cold recovery](../account-pairing.md#follow-the-host-session) without
logging recovered the Rust writer's original receipt in Node with new
read authority. Independent SQLite inspection found one job, one
document and zero recovery submissions.

The focused tests first found zero Rust VM records instead of ten. The
mapped host lacked `start_logged` and the logging re-export. The browser
completed before the hold. The checker initially accepted a mismatched
caller and premature delivery, and required a verified workflow for
the missing-reply case. The panel stopped at `delivery_cancelled` for a
settled call. Each focused check passed after its corresponding change.
With the [build prerequisites](../../consumer/javascript/browser/README.md#pair-a-native-catalog-with-a-browser-editor)
in place, rerun from the repository root.

```sh
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test interface_mapping logged_task
cargo build --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --example directory_catalog
node --test --test-reporter=tap --test-name-pattern='mapped Rust VM' consumer/javascript/tests/directory-native.test.mjs
node --test --test-reporter=tap --test-name-pattern='real worker records' consumer/javascript/tests/directory-log-process.test.mjs
node --test --test-reporter=tap --test-name-pattern='held verification' consumer/javascript/browser/directory/mixed.test.mjs
node --test --test-reporter=tap --test-name-pattern='grant owner restarts' consumer/javascript/browser/directory/mixed.test.mjs
node consumer/javascript/agent/delegation-cold-demo.mjs --host-sessions lost_reply rust node per_request
node benchmarks/directory-log.mjs --warmup 0 --samples 6
```

`language` passed 2,451 checks and `consumer` passed 1,112 with the
inventory build-time probe ignored by default. Both passed strict Clippy.
`smoke` passed. `node-consumer` passed 838 Consumer tests and
`javascript` passed 578 SDK and 115 Tauri frontend tests.
`browser-wasm` passed 3 server, 60 transport and workflow, and 16 mixed
directory tests plus Chrome acceptance. `operation-evidence` matched six
existing Rust, Node and C# cases. The new matrix ran on macOS only.
The [separate Node measurements](../../benchmarks/session-log.md#three-application-directory)
used the same Effect counts. Local evidence is under
`target/verification/cross-host-log.tmPoy6/`.

## 2026-12-21 — Host session recovery

On macOS 27.0.1 arm64, a development checkout based on `a2d47d8`
ran the [host session trial](../account-pairing.md#follow-the-host-session)
with Node 24.6.0, Rust 1.98.0 and the 0.5.0 protocols. The local
application owned two opaque profiles, independent of the supervisor,
restart notes and jobs. The writer and its peers exited. Each new launcher
paired a JavaScript reader with a read-only Rust or Node executor.
The trial used private temporary storage and simulated display callbacks.
It exercised no external identity provider, real user account or browser UI.

The reader paused after verification and before delivery. A separate read
reached the application but awaited publication. The owner switched from
the first account to the other and back. For each of the [six event orders](../../fixtures/discovery/delegation-account-v1.json)
it delivered the old login, logout and deferred result across three
boundaries. These were the first login to the other account, the other
account to the returning login, and the first login directly to the returning
login. The held pipe resumed during the last replay. Each old handle with
a current grant returned `not_found`. Each current handle with an old
grant returned `permission_denied`. The earlier read ended with
`account_changed` and no observation. The active grants remained usable.
Closing the owner cleared displayed and queued updates.

| Case | First request | Second request | Jobs | Documents | Recovery submissions |
| --- | --- | --- | ---: | ---: | ---: |
| `lost_reply` | succeeded | unknown, reservation only | 1 | 1 | 0 |
| `same_goal_twice` | succeeded | succeeded, distinct receipt | 2 | 2 | 0 |
| `other_completed` | unknown | succeeded | 1 | 1 | 0 |
| `other_after_failure` | failed | succeeded | 2 | 1 | 0 |
| `superseded` | succeeded | succeeded, later edition | 2 | 2 | 0 |
| `other_environment` and `other_target` | unknown | succeeded elsewhere | 1 | 1 | 0 |

Each row gives counts for one store. For all seven cases the
[cold demo](../../consumer/javascript/agent/delegation-cold-demo.mjs)
ran both proof rules with all four combinations of writer and replacement.
The 56 stores yielded 336 cold reads interrupted before delivery, 672
refused assignments to the wrong subject, 1,008 blocked updates and zero
new submissions during recovery. The original result remained unknown
when only the second writer reached the same goal. The two conclusions
were `goal_met` and `unresolved`. Independent SQLite checks matched both
receipts to their intents and retained documents. The database, notes
and profile records stayed byte-identical across recovery.

The [pairing test](../../consumer/javascript/tests/directory-account.test.mjs)
first failed with `account_required`. Replaying an old sign-in then
incorrectly aborted the live grant. Another failing test caught a newer
login overwritten during a revocation callback. With an application
logout listener registered first, a handler ran once while the host
signal had already ended. Checking both paired endpoints at dispatch
reduced the count to zero and prevented another grant during logout.
The [cold tests](../../consumer/javascript/tests/delegation-host-sessions.test.mjs)
first failed with `invalid_trial`, then exposed a missing return-visit
check and a displayed receipt left behind on close. A missing profile
store now reports `identity_source_unavailable`. Exchanging the account
assignments produces `restart_not_eligible`. Neither case falls back to
the note. The [installed Bridge check](../../consumer/javascript/tests/installed-jobs.test.mjs)
initially failed to load an optional module in the legacy launch. It now
runs the earlier modes without that module and checks a single write
with the module installed and no standalone worker.

```sh
node --test --test-reporter=tap --test-name-pattern='delayed login and logout' consumer/javascript/tests/directory-account.test.mjs
node --test --test-reporter=tap --test-name-pattern='host ends authority' consumer/javascript/tests/directory-account.test.mjs
node --test --test-reporter=tap --test-name-pattern='login triggered by retirement' consumer/javascript/tests/delegation-host-sessions.test.mjs
node --test --test-reporter=tap --test-name-pattern='all six orders' consumer/javascript/tests/delegation-host-sessions.test.mjs
node consumer/javascript/agent/delegation-cold-demo.mjs --host-sessions
node consumer/javascript/agent/delegation-cold-demo.mjs --host-sessions same_goal_twice rust node per_request
node consumer/javascript/agent/delegation-cold-demo.mjs --host-sessions other_completed node rust goal_state
```

The five focused files passed 93 tests. Local logs, the matrix driver
and all 56 reports are under `target/verification/host-session.QbU5Nb/`.
`sh scripts/check.sh consumer` passed 1,111 Rust checks and strict Clippy.
The inventory build-time probe remained ignored by default.
`sh scripts/check.sh node-consumer` passed 837 Node Consumer tests,
including the installed Bridge trial. `javascript` passed 578 SDK and
115 Tauri frontend tests. `operation-evidence` matched all six existing
Rust, Node and C# scenarios. Separately, `browser-wasm` passed three
server, 60 transport and workflow, and 14 mixed-directory checks plus
offline Chrome acceptance. The C# and browser checks covered existing
workflows. Only the Rust and Node executors ran this session matrix.

## 2026-12-21 — Mixed directory

On macOS 27.0.1 arm64, a working tree based on `a2d47d8` paired a
[Rust 1.98.0 process](../../consumer/examples/directory_catalog.rs), a
Node 24.6.0 service with the registered worker and a sandboxed Wasm
editor in Chrome 159.0.8154.112. One Node owner kept the directory
and grants. Only the invitation page used loopback. The embedded editor
had an opaque origin and `connect-src 'none'`. The test driver used
Chrome to operate the pairing controls and inspect the actual documents.
Application calls used the [page relay](../../consumer/javascript/browser/directory/editor-server.mjs).
No VM, public SDK or worker frame changed.

The caller found the late service, pinned all three instances and
received `document-7`, `ready`, `document-7` after 2, 2 and 10 accepted
Effects. With no save grant the route stopped before its first read.
With permission it read the title once, edited once and saved once.
Repeating the same plan returned `spent`. The native counter advances
in the title method. The independent browser read counted input events
and read the current title, saved title, save count and acknowledgement.

The [same three boundaries](../../fixtures/discovery/v1.json) ran for
each column below. Values are **edits / saves** in the original editor.
The two selections kept identical title bytes through revisions 0, 1 and 2.

| Interruption | Selection A → B → A | Rust killed and restarted | Editor disconnected and replaced |
| --- | ---: | ---: | ---: |
| Before edit | 0 / 0 | 0 / 0 | 0 / 0 |
| After edit, before save | 1 / 0 | 1 / 0 | 1 / 0 |
| After save, before delivery | 1 / 1 | 1 / 1 | 1 / 1 |

All nine callers returned `cancelled` with `dependency_retired`,
possible partial effects and no result for the write. In the first two
rows a [test-only entry](../../consumer/javascript/browser/directory/view/controlled.mjs)
held a real Wasm request until the editor observed cancellation. Delivery
to its original bridge then returned `rejected`. In the third row the
launcher held an already verified report before delivery to the caller.
The trace recorded one `late_reply_discarded` and no verified editor call.
These checks order observation at the destination. Cancellation at the
caller alone cannot establish whether a remote save committed.

- Rust had read the title once before exit. Its replacement started
  with zero reads. Both replacement paths rejected the old reference
  and denied its permit on the new reference.
- Each new editor retained 0 / 0 until explicit selection and fresh
  approval. A fresh workflow left 1 / 1 without changing the retired
  document. In a separate run the old verified reply arrived while the
  new save was pending. Only the replacement's own reply completed it.
- A real reload could not reuse the invitation. The test sampled the old DOM
  before reload and checked the fresh editor separately. This check
  covers in-memory drafts. It makes no claim about disk persistence.
- Trusted input replaced the pending title with `用户草稿` and kept
  zero saves. An unrelated same-name arrival made new lookups ambiguous.
  Changing its selection left the pinned workflow verified with one save.

After the [build steps](../../consumer/javascript/browser/README.md#pair-a-native-catalog-with-a-browser-editor),
repeat the focused cases from the repository root.

```sh
node --test --test-reporter=tap consumer/javascript/tests/directory-native.test.mjs
node --test --test-reporter=tap --test-name-pattern='native relay' consumer/javascript/browser/workflow/page-link.test.mjs
node --test --test-reporter=tap consumer/javascript/browser/directory/mixed.test.mjs
```

| Focused test pattern | Observed before the change | Verified afterwards |
| --- | --- | --- |
| `Rust catalog joins` | `invalid_executor` | The Rust binding publishes its read without invoking it. |
| `A to B to A` | No owner selection method | Each revision retires only the affected grant. |
| `native relay` | Zero paired ports reached the relay | Exactly the introduced document's port is bound. |
| `one directory pairs` | No directory editor launcher | The three applications verify one save. |
| `A to B to A at before` | The application finished before either test pause | The acceptance build can hold the actual edit or save request. |
| `cannot attach` | Uncaught `relay_unavailable` left pairing pending | The caller receives that error and the page port closes. |

The interruption controls exercised the existing grant and delivery
checks once the participants could connect. `sh scripts/check.sh browser-wasm`
passed 3 local server checks, 60 transport and workflow checks, 14 mixed
directory cases and the existing browser acceptance run. Three additional
runs of all 14 mixed cases passed without skips. The `browser-consumer`
group passed the five relay checks and the native browser runs.
`sh scripts/check.sh node-consumer` passed 812 Node Consumer tests,
including 3 native catalog cases. The offline Tauri plan also passed.
The `javascript` group passed 578 SDK and 115 Tauri frontend tests.
`sh scripts/check.sh consumer` passed 1,111 Rust checks and strict Clippy.
The default run omits the inventory expansion timing probe. This trial
did not run on Windows or Linux.

## 2026-12-21 — Directory task projection

On macOS 27.0.1 arm64 and Node 24.6.0, a working tree based on
`a2d47d8` corrected the [paired Consumer](../../consumer/javascript/agent/directory/participant.mjs).
The [expectations](../../fixtures/discovery/v1.json) are hand-written.
The VM, public SDK, task catalogs and frames are unchanged.

After [building the Node Consumer](../node-agent-host.md#build-and-run),
run the [focused suite](../../consumer/javascript/tests/directory-projection.test.mjs)
from the repository root. For one red/green pair use the corresponding
pattern below in place of the first one.

```sh
suite=consumer/javascript/tests/directory-projection.test.mjs
node --test --test-reporter=tap --test-name-pattern='directory preserves both' "$suite"
node --test --test-reporter=tap "$suite"
```

| Pattern | Failure observed before the corresponding change | Passing check |
| --- | --- | --- |
| `directory preserves both` | The published input list was empty. | Bind `title` and `content` by name even when supplied in reverse order. Reject missing and extra keys before dispatch. |
| `classifies article\|renaming a mixed` | Three reads appeared as writes. Renaming a write to `inspect` made it a read. | Use all admitted calls, including guarded writes. |
| `generated inventory` | The adapter required `describe()` from a task host. | Read the existing `discover()` result and use the host's verified `invoke()`. |
| `revoking a directory grant` | The initial inventory adapter returned cancellation while a reservation still committed. | Pass the stop to the active host. Before the first Effect, wait for it to drain and check zero reservations. |
| `refuses a scalar declaration` | Four malformed descriptions produced rows and missing parameters raised a generic type error. | Reject all five at admission and close the host. |

All 15 focused checks passed. With the [installed 0.5.0 worker and Bridge](0.5.0-macos-arm64.json)
the original adapter from `dea5b4e` failed the three article regression
cases and the updated adapter passed all 15. Both artifact digests
matched the inventory and all 81 installed Bridge files matched the archive.

| Task | Declared inputs | Access | VM Effects on success | Independently observed change |
| --- | --- | --- | ---: | --- |
| `read_title`, `read_content`, `check_article` | None | Read | 2, 2, 1 | None |
| `publish_article` | `title`, `content` | Write | 12 | Both values saved, one publication |
| `read_stock` | None | Read | 1 | None |
| `reserve_stock` | `item` | Write | 2 | One ticket, balance 9007199254740999 → 9007199254740998 |

A fault after publication left one publication and an unconfirmed outcome.
Revoking after inventory verification but before delivery kept one ticket
and withheld success. When both objects advertised `reserve_stock`, the
article read and inventory write kept distinct inputs and grants. An
unqualified lookup was ambiguous. A grant for one object could not
authorize the other.

In a separate Node JSPI check, one directory paired the Wasm article
with the generated stock host. A verified title became the item name.
Seven calls verified with 12, 2, 2, 1, 1, 2 and 1 Effects respectively,
retaining one publication and one reservation.

`sh scripts/check.sh node-consumer` passed, including 809 Consumer tests.
`sh scripts/check.sh javascript` passed 578 SDK and 115 Tauri frontend tests.
After allowing the local test server to listen on loopback,
`sh scripts/check.sh browser-wasm` passed 2 server and 58 transport and
Wasm checks. In offline Chrome 159.0.8154.112 the existing directory
retired five stale plans, ran 2, 2 and 10 Effects and saved once.
The [native process and browser page trial](../roadmap-0.6.0.md#2-use-one-live-directory-across-runtimes)
remains open. Windows and Linux were outside this run.

## 2026-12-21 — Directory projection and context

On macOS 27.0.1 arm64 with Node 24.6.0, the independent 0.5.0 installation
used the worker and packed Bridge from [`dea5b4e`](0.5.0-macos-arm64.json).
Both SHA-256 digests matched that inventory. All 81 installed package
files matched the archive. The two groups below passed 100 and 181 tests
respectively, with zero skips. The second uses the [native job authority](../host-delegation.md#compare-rust-and-node-executors).

```sh
node --test --test-reporter=tap --test-concurrency=1 \
  consumer/javascript/tests/directory*.test.mjs \
  consumer/javascript/tests/multi-input.test.mjs \
  consumer/javascript/tests/context-bound-tasks.test.mjs \
  consumer/javascript/tests/report-handoff.test.mjs
node --test --test-reporter=tap --test-concurrency=1 \
  consumer/javascript/tests/delegation-account.test.mjs \
  consumer/javascript/tests/delegation-proof.test.mjs \
  consumer/javascript/tests/delegation-native.test.mjs \
  consumer/javascript/tests/delegation-contract.test.mjs \
  consumer/javascript/tests/first-gui.test.mjs \
  consumer/javascript/tests/node-execution-reports.test.mjs \
  consumer/javascript/tests/registered-gui.test.mjs
```

**What the two suites missed.** A separate read-only comparison supplied
the [v3 article declarations](../../consumer/javascript/agent/multi-input-catalog.mjs)
to the [directory sample](../../consumer/javascript/agent/directory/participant.mjs).
It normally uses a fixed set of v2 tasks. Its adapter reads only
`inputName` and labels every task except `inspect` as a write.
No handler ran. Reproduce after [building the Node Consumer](../node-agent-host.md#build-and-run)
from the 0.5.0 source, starting at the repository root.

```sh
cd consumer/javascript
node --input-type=module <<'JS'
import { execFileSync } from "node:child_process";
import { prepareSemanticCatalog } from "@leselang/bridge";
import { createArticleCatalog } from "./agent/multi-input-catalog.mjs";
import { bindParticipant } from "./agent/directory/participant.mjs";
const base = execFileSync("../../target/lean/leselang-agent-worker", ["--describe"], { encoding: "utf8" });
const catalog = createArticleCatalog(base);
const { manifest } = await bindParticipant("editor", { describe: async () => catalog, close() {} });
const { operations, tasks } = JSON.parse(catalog).semantics;
const effects = new Map(operations.map(op => [op.operation, op.effect]));
for (const { id, inputNames } of prepareSemanticCatalog(catalog).tasks) {
  const calls = tasks.find(t => t.id === id).steps.filter(s => s.kind === "call");
  const row = manifest.objects[0].tasks.find(t => t.id === id);
  console.log(id, inputNames, [...new Set(calls.map(c => effects.get(c.operation)))], row);
}
JS
```

| Task | Admitted inputs and operation effects | Sample directory row |
| --- | --- | --- |
| `publish_article` | `title`, `content` with reads and writes | Empty input list, write |
| `read_title`, `read_content`, `check_article` | No inputs, reads only | Empty input list, write for all three |

**Same argument, different context.** A separate in-memory check used
the [three participants](../../fixtures/discovery/v1.json) and
[`prepareSave`](../../consumer/javascript/agent/directory/transfer.mjs).
The editor paused immediately before its synchronous write or immediately
after it, before returning success. During the pause the source owner
switched A → B → A, calling `changed("selection")` at each change.
The editor reference, grant and title `document-7` stayed the same.
The editor checked its cancellation signal before writing, then returned
the same reply in each case.

| Source change | Caller outcome | Retained writes, logging off / on |
| --- | --- | --- |
| None | Verified | 1 / 1 |
| Before write | Cancelled, dependency retired | 0 / 0 |
| After write | Cancelled, dependency retired | 1 / 1 |

Both interrupted calls flagged possible partial effects. With tracing on,
each recorded one `late_reply_discarded`. This check used in-memory
callbacks. The [mixed native and browser trial](../roadmap-0.6.0.md#2-use-one-live-directory-across-runtimes)
and the host-managed login trial remain open.

## 2026-12-20 — Native exit before startup delivery

Working tree on `a092a96`, macOS 27.0.1 arm64, Node 24.6.0 and the Rust
1.98.0 jobs authority. A concurrent recovery test occasionally lost
`job_store_exists` while refusing a second creation. The Rust child
had sent an error. The [launcher](../../consumer/javascript/agent/directory/process.mjs)
observed process exit first and replaced it with `participant_closed`.

The [focused tests](../../consumer/javascript/tests/delegation-native.test.mjs)
pause the real child's stdout until exit and inspect the frame that was
waiting. With the 0.4.9 launcher the error case failed. All three passed
with the fix. The original database bytes stayed identical, a buffered
`ready` could not publish a host and an already joined application's
grant was revoked before its pending snapshot drained. The launcher
preserves only a startup error during that interval.

After building the [Node Consumer and Rust authority](../host-delegation.md#compare-rust-and-node-executors)
run the focused checks from the repository root.

```sh
node --test --test-name-pattern='native authority exit' consumer/javascript/tests/delegation-native.test.mjs
node --test --test-name-pattern='independent recovery launchers' consumer/javascript/tests/delegation-cold-demo.test.mjs
```

The three controlled cases passed in 16 consecutive runs. Four repeats
of both concurrent-reader cases recovered one job without resubmission.
The contract, VM and job-store format are unchanged.

## 2026-12-20 — Batch observations and result sources

Development checkout based on `cc17aef`, macOS 27.0.1 arm64, Node 24.6.0
and a local Rust worker. The [two examples](../batch-evidence.md) use
[synthetic records](../../fixtures/application-operations/batch-evidence.json).
The application owns the decision and the records of work performed.
The worker, Bridge and verification predicates retain their existing
contracts.

### What the observation established

A downstream report from Kyuubiki daji 3.9.9 described a control that
combined current progress with a selection captured earlier. The same
`12/12` could precede either a positive or a negative finding. The
standalone probe supplied with the report reproduced all four outcomes
twice here using the local `agent_worker` example. Each read took two
Effects. The missing, negative and positive observations verified. A
switch from B to C between the worker reply and verification returned
`after_observation_mismatch`. The downstream application and solver
runs belong to that report and were not rerun here.

The downstream adapter changed during review. The report identified
`leselang-load-cases.ts` by SHA-256 prefix `d92fba960fff`. A later
source inspection (`ed6cf94b3bc9`) found one state read and a
`report_not_ready` error for a completed design without a selection.
The independent test exercises that refusal separately from a verified
incomplete value. Both leave the decision open.

The [registered reader](../../consumer/javascript/agent/batch-observation.mjs)
added an independent input version, visit lifetime and explicit refresh.
One submission left one successful job. Two verified read-only sessions
returned `unknown` for a missing selection and then `feasible` with D2.
Explicit negative, conflicting and withheld reports remained distinct.
An older visit, newer read, changed input, cancelled read or departure
could not publish a delayed answer. The application chose when to read.

### Which requests contributed

The [directory reader](../../consumer/javascript/agent/result-sources.mjs)
used only `reports.read`. Requests A, B and C contributed 2, 2 and 8
unique jobs. Reordering the rows preserved that result. The small records
fit one page. Wider Unicode records required three. Duplicates across
pages, missing IDs, reassigned sources, a different input version and
unexpected jobs all withheld counts. Replacement under the same ID,
revocation and cancellation also stopped publication, including retirement
between final page verification and delivery.

A separate local sweep held the input fixture at 12 rows. All 12 cyclic
orders passed. Every one of the 192 altered inputs withheld counts.
For each position, the sweep removed its job ID, changed its input version
or replaced it with each of the other 11 rows, one change at a time.
It also swapped just the owner labels for each of the 36 unordered pairs
from different requests. A second sweep gave each job its own request
and added 1,200 copies of `试` per row. The reader accepted 1, 12 and 64
jobs in 1, 12 and 64 pages respectively. These extra probes are separate
from the regression totals below.

### Reproduction and regression checks

The first focused runs exposed a verified report without a separate
decision, a stale read rendered after a switch and a duplicate job
accepted with unchanged counts. The initial one-page reader also missed
later rows. Two delivery checks then caught counts escaping after the
final grant or snapshot retired. Cancellation during directory verification
surfaced as `unverified_directory` until the reader checked the signal
before classifying the verification result. The same cases passed after
the changes. With the [Node prerequisites](../node-agent-host.md#build-and-run),
run from the repository root.

```sh
node consumer/javascript/agent/batch-observation.mjs
node consumer/javascript/agent/result-sources.mjs
node --test consumer/javascript/tests/batch-evidence.test.mjs \
  consumer/javascript/tests/result-sources.test.mjs consumer/javascript/tests/report-directory.test.mjs
sh scripts/check.sh javascript
sh scripts/check.sh node-consumer
```

All 30 focused tests passed. A separate temporary Consumer installed
the 0.4.8 tarball offline and used the matching worker after checking
both SHA-256 values against the [release inventory](0.4.8-macos-arm64.json).
It passed 73 tests across the three focused files, report handoff, paging,
page batching, receipt jobs, verification and guarded jobs. These were
development examples running on the released interfaces. The JavaScript
group passed 578 SDK and 115 frontend tests. The final Node Consumer
run passed 791 main tests, 23 and 51 tooling checks, both Rust launcher
test selections and offline plan generation.

## 2026-12-20 — Account pairing and late delivery

Development checkout based on `cc17aef`, macOS arm64, Node 24.6.0 and
Rust 1.98.0. The [account trial](../account-pairing.md) used a separate
local supervisor with randomly generated issuer and subject identifiers.
Neither launcher selected an account from the reservation or job. A
JavaScript reader used the same [transitions](../../fixtures/discovery/delegation-account-v1.json)
with Rust and Node executors.

### Results at the delivery boundary

| Interruption | What D received | Independent check |
| --- | --- | --- |
| Another subject or the same subject from another issuer | `restart_not_eligible` | No query Effect. Changing the saved subject failed B's evidence check. |
| Account changes during handle creation or assignment, then changes back | `restart_not_eligible` | No live grant or readable old handle. |
| After lookup, goal read or receipt observation | `cancelled` with `account_changed` | B had performed 1, 2 or 3 reads. The old caller settled before B resumed. A new call on the occupied pipe returned `busy`. |
| After verification, before delivery | The same cancellation, without a receipt, observation or proof | D cleared both buffered and later replies on its own pipe. Signing in again, including with the same identity, required a fresh assignment and grant. |
| Two logins with distinct jobs for the same target | The second login read only its own receipt while the first reply drained | The two original receipts remained distinct. Two jobs and two documents remained. Recovery submitted zero jobs. |
| Identity source disconnected before delivery | The launcher failed without publishing a result | The reservation and database were byte-identical. A new eligible reader recovered the original receipt. |

D's read cancellation reported `possiblePartialEffects: false`. A's lost
submission reply still allowed partial effects. D's old handle returned
`not_found` with a fresh permit and its old permit yielded
`permission_denied` on a fresh handle. The registered editor also cleared
a cached selection and withheld a pending lookup and preview. Other
applications' approvals remained live. The directory log omitted the
account identifiers, handles, receipt, inputs, result and private path.

### Focused account checks

After the [build steps](../host-delegation.md#compare-rust-and-node-executors)
the following commands cover the focused assertions.

```sh
node --test --test-name-pattern='account restart pins|account pairing schema' consumer/javascript/tests/delegation-contract.test.mjs
cargo test --manifest-path consumer/rust-jobs/Cargo.toml --locked --offline --target-dir target --profile lean account_restart
node --test consumer/javascript/tests/directory-account.test.mjs
node --test --test-name-pattern='a new account cannot reuse|pending account read|buffered receipt|delayed keep acknowledgement|Node executor checks' consumer/javascript/tests/delegation-account.test.mjs
node --test --test-name-pattern='account switching retires' consumer/javascript/tests/directory-process.test.mjs
node --test --test-name-pattern='account switch with separate owners|the account supervisor' consumer/javascript/tests/delegation-cold-demo.test.mjs
node --test consumer/javascript/tests/delegation-account.test.mjs consumer/javascript/tests/installed-jobs.test.mjs
node consumer/javascript/agent/delegation-cold-demo.mjs --account-switch
```

Both decoders initially rejected the new record. After adding the login
source, a new grant alone could still read the old account's receipt in
both implementations. Pending reads waited for the held process, the
reader could still emit a verified payload, and a delayed keep could
return an expired handle. The Node authority also accepted a mismatched
independent subject. The editor could publish a stale `located` reply.
A second sign-in from a retirement callback could create a temporary
grant, and an unexpected request on the supervisor pipe could leave its
completion pending. Each focused failure passed after the corresponding
fix. Ajv 8.17.1 in strict Draft 2020-12 mode accepted 8 additional valid
samples and rejected 68 additional invalid or cross-version samples.

### Account pairing regression scope

* The directory, delegation, receipt and page-link group passed 451 tests
  locally and 451 in a temporary Consumer. That installation used the
  [0.4.8 Bridge and standalone worker](0.4.8-macos-arm64.json) after
  checking both digests, plus the development Rust executor.
* The installed trial covered all eight [business cases](../../fixtures/discovery/delegation-v2.json)
  under both proof rules with each of four Rust and Node writer and
  recovery pairs. All 64 reports agreed across executors for a given case
  and rule. Each withheld the earlier result, kept the exact job evidence
  and submitted zero jobs during recovery. A separate installation with
  only the native executable passed 23 applicable checks and ten more
  rounds of 12 interruption checks.
* `sh scripts/check.sh consumer` passed 1,110 Rust tests, with one
  build-time inventory probe intentionally ignored. `javascript` passed
  578 SDK and 115 Tauri checks. `node-consumer` passed 769 main tests and
  both tooling groups (23 and 51). The six `operation-evidence` cases
  agreed across Rust, Node and C#. The `browser-wasm` and
  `browser-consumer` regressions passed on Chrome 159.0.8154.112.

The account switch was local to the Node owner and JS reader. Browser
and C# runs checked existing behavior. This trial used simulated logins
and private SQLite storage. It did not exercise a production account
provider, remote authentication or loss of power.

## 2026-12-20 — Goal and per-request recovery

Development checkout based on `cc17aef`, macOS arm64, Rust 1.98.0 and
Node 24.6.0. The [recovery rule](../recovery-proof.md) was selected
before the write. The [matrix](../../consumer/javascript/tests/delegation-proof.test.mjs)
ran all eight [cases](../../fixtures/discovery/delegation-v2.json) with
both rules and all four Rust and Node writer and replacement combinations.
All 64 passed. The independent reader D always ran in JavaScript.

The launcher interrupted A before B dispatched the write or after its
commit and before the Effect reply. A saw `unconfirmed` with possible
partial effects. Where indicated, a separately paired X used a new intent
and grant to submit through the same VM host. B was killed. A new owner
opened the store read-only and paired D again. The original grant was
refused. A new read grant allowed two identical reports.

| Case | A's request | Goal rule | Per-request rule | Submit calls A / X | Jobs / documents | Reads per query |
| --- | --- | --- | --- | ---: | ---: | ---: |
| Reply lost after commit | `succeeded` | `goal_met` | `request_succeeded` | 1 / 0 | 1 / 1 | 3 |
| X published the requested edition | `unknown` | `goal_met` | `unresolved` | 0 / 1 | 1 / 1 | 2 |
| X published after A's validation failed | `failed` | `goal_met` | `request_failed` | 1 / 1 | 2 / 1 | 3 |
| Both published the same edition | `succeeded` | `goal_met` | `request_succeeded` | 1 / 1 | 2 / 2 | 3 |
| X replaced A's edition | `succeeded` | `goal_not_met` | `request_succeeded` | 1 / 1 | 2 / 2 | 3 |
| X published in another environment | `unknown` | `unresolved` | `unresolved` | 0 / 1 | 1 / 1 | 2 |
| X published another target | `unknown` | `unresolved` | `unresolved` | 0 / 1 | 1 / 1 | 2 |
| Reservation only | `unknown` | `unresolved` | `unresolved` | 0 / 0 | 0 / 0 | 2 |

Each recovered endpoint recorded **zero submit calls**. A separate
SQLite connection checked job and document identity, result, current
edition and revision. D never received X's receipt. Identical results
kept distinct receipts. The database remained byte-identical across both
queries. Without a goal, a per-request query of a committed job used only
two read Effects. The call log matched the session counts and omitted
the private identifiers, target, edition, result and proof conclusion.

### Focused proof checks

```sh
node --test --test-name-pattern='v2 fixes|v2 schemas' consumer/javascript/tests/delegation-contract.test.mjs
cargo test --manifest-path consumer/rust-jobs/Cargo.toml --locked --offline --target-dir target --profile lean recovery_proof
cargo build --manifest-path consumer/rust-jobs/Cargo.toml --locked --offline --target-dir target --profile lean
node --test --test-name-pattern='proof selection|live edition|between authorization|reconcile |cross-reopen ' consumer/javascript/tests/delegation-proof.test.mjs
node --test --test-name-pattern='withholds mismatched|revocation after the goal|already assigned proof|replacement edition' consumer/javascript/tests/delegation-proof.test.mjs
node --test consumer/javascript/tests/delegation-cold-demo.test.mjs consumer/javascript/tests/installed-jobs.test.mjs
```

Initially JavaScript raised `invalid_delegation` and Rust could not
decode v2. The first reports omitted the goal read and proof. The Rust
decoder also accepted an object in place of a basis string. A write
could succeed after the stored environment changed. Node could replace a live
assignment after its stored rule changed. A verified envelope could pass
D with a missing proof or a result for the replacement edition. Each
focused check passed with the same assertions after its fix. Strict
Draft 2020-12 validation with Ajv 8.17.1 accepted 52 valid samples and
rejected 63 invalid samples across the schemas.

Rolling back the current-edition update rolled back both job and
document. Changing the edition away and back between observation and
publication invalidated the older revision. Revocation after the goal
read stopped the third Effect. Revocation while a verified report was
waiting in D withheld it even after fresh approval. Missing storage and
contradictory evidence never supplied a successful result.

The [installed client](../../consumer/javascript/tests/installed-jobs.test.mjs)
ran all 16 proof trials and three v1 cases in a temporary app without
a standalone worker, GUI host or Node executor. Each launched a new
owner after all original processes exited. In a separate check, 407
delegation, directory, receipt and page-link tests passed both locally
and in a temporary Consumer using the [0.4.8 Bridge and worker](0.4.8-macos-arm64.json)
after checking both SHA-256 digests. The native B came from this
development checkout. These checks cover local process loss, fixture
pairing and private SQLite storage. They make no claim about external
effects, production identity or power loss.

### Recovery regression scope

With only the native B executable in the temporary Consumer, 38 applicable
checks passed. Ten further rounds of 17 interruption and proof checks
passed with fresh processes and stores each time. The concurrent
Rust-and-Node reader test requires the standalone worker and ran in the
full 407-test group.

| Local check | Result |
| --- | --- |
| `sh scripts/check.sh consumer` | 1,109 passed including 6 native job checks. The separate inventory build-time benchmark was ignored. Formatting and Clippy passed. |
| `sh scripts/check.sh javascript` | 578 SDK and 115 Tauri frontend tests passed. |
| `sh scripts/check.sh node-consumer` | 725 Consumer tests passed with zero skips. The carrier, qualification, Rust-launched application and offline plan checks also passed. |
| `sh scripts/check.sh operation-evidence` | All six existing Rust, Node and C# cases agreed. The new recovery matrix covers Rust and Node only. |
| `sh scripts/check.sh browser-consumer` | Five relay tests and both Chrome 159 workflows passed. The guarded draft stayed at `37 N` and a failed job displayed no previous result. |
| `docs`, `versions`, `tensor` | Local links, 14 version checks, 113 tensor cells and 16 planning tool tests passed. The release registration also passed `node scripts/check-version.mjs --history`. |

## 2026-12-20 — Cross-language job recovery

Development checkout based on `cc17aef`, macOS arm64, Node 24.6.0 and
Rust 1.98.0. The [standalone Rust application](../../consumer/rust-jobs/)
embedded the VM and operated its own SQLite connection. The original
Node implementation used the 0.4.8 worker. Both executed the same
[Lese programs](../../fixtures/application-operations/receipt-jobs.json).
A and D were separate JavaScript processes. The owner paired them and
kept the live grants. The [guide](../host-delegation.md#compare-rust-and-node-executors)
includes the build commands.

The [restart harness](../../consumer/javascript/tests/delegation-cold-demo.test.mjs)
ran each row with Rust → Rust, Rust → Node, Node → Rust and Node → Node
for the writer and the replacement read-only executor. It killed B at
the named barrier, waited for the original launcher and its participants
to exit and started a new launcher. All 12 cases agreed.

| Interruption | D's observation on both reads | Jobs | Documents | Read Effects | Recovery submissions |
| --- | --- | ---: | ---: | ---: | ---: |
| After document commit, before the first Effect reply | `succeeded`, original receipt, `validated-document-7` | 1 | 1 | 4 | 0 |
| After empty-input rejection, before the reply | `failed`, own receipt, null result | 1 | 0 | 4 | 0 |
| After reservation, before dispatch | `unknown`, null receipt and result | 0 | 0 | 2 | 0 |

The interrupted call returned `cancelled` with `host_left` and possible
partial effects in all three rows. A new D initially got
`permission_denied`. A fresh read grant enabled a verified query.
Submitting again on the reopened endpoint gave `unknown_task`. A separate
connection compared the intent, receipt, status, result and document
contents with D's report and the fixture. Both files stayed byte-identical.
One Node and one Rust reader could also query the same store concurrently.
Neither writer could recreate it.

The [shared tests](../../consumer/javascript/agent/delegation/authority-tests.mjs)
ran 66 cases per executor across the [queue](../../fixtures/discovery/delegation-v1.json),
[executor restart](../../fixtures/discovery/delegation-restart-v1.json) and
[full restart](../../fixtures/discovery/delegation-cold-v1.json). They
covered revocation on either side of the write, transaction rollback,
conflicting evidence, an old success followed by a failed job, a second
crash during lookup and revocation on the last delivery hop. A complete
4,096-byte observation including escaped and multibyte text survived
restart. One extra byte left zero jobs and zero documents.

### Focused checks and observed failures

```sh
node --test --test-name-pattern='advertises|unsupported executor|one submit Effect|dispatch boundary|retires the Rust pipe|outbound-only' consumer/javascript/tests/delegation-native.test.mjs
node --test --test-name-pattern='rust /' consumer/javascript/tests/delegation.test.mjs consumer/javascript/tests/delegation-restart.test.mjs consumer/javascript/tests/delegation-cold.test.mjs
node --test --test-name-pattern='paired outbound client' consumer/javascript/tests/directory.test.mjs
cargo test --manifest-path consumer/rust-jobs/Cargo.toml --locked --offline --target-dir target --profile lean
node --test consumer/javascript/tests/installed-jobs.test.mjs
```

Initially the launcher ignored the executor choice. The native process
then lacked the dispatch approval exchange, the restart reader and the
successor record. Before the restart changes 26 of 30 executor restart
cases and all 13 full restart cases failed. The first queued queries
also lacked the two VM completion records. The checks passed after
adding the corresponding native paths. The native decoder tests caught
positional records, duplicate task argument names and one extra byte
at the 32 KiB frame boundary. Wrong call IDs, unrelated operations and
oversized approvals left the pipe usable. All three now end the exchange
without dispatch.

An external installation without the standalone worker initially failed
all 72 selected checks with `node_worker_spawn_failed`. A and D tried to
register GUI tasks they never used. With [outbound pairing](../host-directory.md#authority-and-retirement)
all 72 passed, including 65 shared cases. The remaining shared case
explicitly checks the Node worker catalog. A separate Rust test checks
the embedded read-only catalog even with an extra submit grant. The
[minimal installed Consumer](../../consumer/javascript/tests/installed-jobs.test.mjs)
initially failed to import `worker.mjs`. Loading GUI adapters only for
participants that offer GUI tasks let all three cases run with just the
packed SDK, client modules, fixtures and one native executable.

The same 301 delegation, directory, receipt and page-link checks passed
in the checkout and a temporary external Consumer with zero skips. The
external run checked the 0.4.8 Bridge archive and worker against the
[release inventory](0.4.8-macos-arm64.json) and added a locally built
Release job executor from the development checkout.

The `consumer` group passed, including four native executor tests and
strict Clippy. The inventory build-time probe remained opt-in. The
`javascript` group passed 578 SDK and 115 frontend tests. The
`node-consumer` group passed 619 application tests. All six existing
`operation-evidence` cases agreed across Rust, Node and C#. Those six
exercise a separate fixture. The `browser-wasm` checks also passed for
the shared directory in headless Chrome.

The interruption subset covered launcher exit at commit, independent
concurrent reads, a second executor crash, retirement during assignment
and revocation during dispatch and delivery. One run overlapped a clean
SDK rebuild and lost `dist/index.js` during startup. After the build
finished, ten consecutive rounds passed all 27 cases each (270 of 270,
zero skips). The interrupted run is excluded from this total.

The experiment assumes trusted local storage and uses a fixed test subject.
It covers process exit, including a launcher killed at commit. It leaves
account authentication, power-loss durability and deduplication of effects
outside the local SQLite transaction to the application.

## 2026-12-20 — Recovery after all participants exit

Development checkout based on `cc17aef`, macOS arm64, Node 24.6.0,
experimental `node:sqlite` and the Rust 1.98.0 worker (0.4.8, protocol v4).
The [cold restart demo](../../consumer/javascript/agent/delegation-cold-demo.mjs)
ran two separate launcher processes. The first reserved a reader before
granting submission, killed the executor at a controlled barrier, closed
the other participants and exited. The second received only the private
directory path and paired fresh processes. The [fixture identity](../../fixtures/discovery/delegation-cold-v1.json)
stands in for the owner's authentication step.

| Barrier | Job observed twice | Jobs | Documents | Read Effects | New submissions |
| --- | --- | ---: | ---: | ---: | ---: |
| Commit, before the Effect reply | `succeeded` with the original receipt | 1 | 1 | 4 | 0 |
| Commit of the empty-input rejection | `failed` with its own receipt and no result | 1 | 0 | 4 | 0 |
| Reservation, before execution | `unknown` with no receipt or result | 0 | 0 | 2 | 0 |

In all rows A received `cancelled` with possible partial effects. The
new reader initially got `permission_denied`. Only a new approval enabled
observation. A submit attempt on the new endpoint returned `unknown_task`.
The harness separately checked the job and document counts, and compared
the SQLite file and saved record byte for byte before and after recovery.

The [launcher tests](../../consumer/javascript/tests/delegation-cold-demo.test.mjs)
also killed the launcher itself at the commit barrier and ran two independent
readers concurrently against a closed store. Both readers found the same
receipt. Reopening the same directory for submission gave `job_store_exists`.
Swapping notes between a successful and a failed job stopped lookup. A
live writer kept another launcher out even after leaving the directory.
The [process tests](../../consumer/javascript/tests/delegation-cold.test.mjs)
crossed two intents, changed stored evidence after observation, revoked
a verified result before delivery and killed a second executor during
lookup. No old approval released a result.

```sh
node --test --test-name-pattern='full reader' consumer/javascript/tests/delegation-cold.test.mjs
node --test --test-name-pattern='damaged' consumer/javascript/tests/delegation-cold-demo.test.mjs
node --test consumer/javascript/tests/delegation-cold*.test.mjs
```

Initially a reader with 64 occupied slots reported `recovery_capacity`
but the executor still returned a verified observation and two read Effects
on a direct query. Reserving the reader slot first left the route unbound
with zero reads. A malformed note also appeared in JSON error diagnostics.
The bounded reader now reports only `invalid_restart_record`. Both focused
checks passed. All 20 cold restart tests passed ten consecutive rounds
(200 of 200). An external copy of the development Consumer passed 145
delegation, directory, job and page-link tests. It used an offline install
of the 0.4.8 SDK archive and the Release worker, both checked against the
[registered inventory](0.4.8-macos-arm64.json). The new launcher code
belongs to the development Consumer. The `javascript` group passed
578 SDK and 115 Tauri frontend tests. `node-consumer` passed 462
application tests. The six
existing `operation-evidence` cases matched across Rust, Node and C#.

Only the Node application implemented the new recovery route. The
[contract](../host-delegation.md#recover-after-all-participants-exit)
assumes trusted local storage. The trial covers process loss on one
machine. It leaves power loss, identity verification and recovery of
external side effects outside its scope.

## 2026-12-20 — Recovery after executor restart

Development checkout based on `dd6eeb0`, macOS arm64, Node 24.6.0 with
`node:sqlite` and the real Rust 1.98.0 worker (protocol v4). The
[restart demo](../../consumer/javascript/agent/delegation-restart-demo.mjs)
ran A, B and D on private IPC pipes. It killed B at a controlled barrier,
closed A and started a new read-only B over the same application database.
D and the launcher remained alive. The [guide](../host-delegation.md#recover-after-an-executor-restart)
describes how D rebinds the original intent and obtains a new grant.

| Interruption or fault | Caller and reader | Application evidence |
| --- | --- | --- |
| B killed immediately after commit, before the first Effect reply | A received `cancelled / host_left` with possible partial effects. D read `succeeded` and `validated-document-7` twice. | One submit, one job, one document. The receipt matched an independent SQL read. |
| A exited first at the same barrier, then B was killed | A's call remained `unconfirmed`. Its write grant ended first. D's old read grant ended when B exited. | D verified the same successful job after fresh approval. The stored rows did not change. |
| B killed after the VM accepted the Effect but before the IPC reply | The original address was stale. On the new address the old read and write permits were denied. | Two fresh queries used four read Effects and zero submissions. The database bytes were unchanged. |
| B killed after recording an empty document's failure | D verified `failed` with a receipt and a null result. | One job, zero documents. A different intent's success stayed separate. |
| B killed before submit or document insert rolled back | D verified `unknown` without a receipt or result. | One reservation, zero jobs and zero documents. No write on restart. |
| Mismatched binding, changed receipt, missing document or changed result | Rebinding or verification failed with `evidence_mismatch`. | No successful observation or repair write. A missing table at startup prevented registration. |
| Original directory entry retired while B remained alive | `authority_live` until actual process exit. | The original job and document survived. |
| Read revoked between lookup and observation | No result. A new query required a new grant. | One read Effect before cancellation, two more for the new query. |
| Replacement killed after verification, before publication by D | A later grant let D query a second replacement. The held reply was still cancelled. | One original job, zero replacement submissions. |

The [fixture](../../fixtures/discovery/delegation-restart-v1.json),
[process tests](../../consumer/javascript/tests/delegation-restart.test.mjs)
and [CLI checks](../../consumer/javascript/tests/delegation-restart-demo.test.mjs)
compare the outcome, submit handler entries, receipt identity and retained
business rows. Reads cannot invoke `submit` through the new directory
entry, the VM catalog or the store. This covers process death and a trusted
local transaction. It does not establish recovery after loss of D or the
launcher, power failure, store rollback or an external side effect.

### Reproduce executor restart

```sh
node --test --test-name-pattern='killing B' consumer/javascript/tests/delegation-restart.test.mjs
node --test consumer/javascript/tests/delegation-restart*.test.mjs
node consumer/javascript/agent/delegation-restart-demo.mjs
sh scripts/check.sh node-consumer
```

The first test failed with `unable to open database file` after the
in-memory executor died. Later failures included a verified result with
a missing business row, an accessible write method on the reader and a
replacement accepted before process exit. The corrected restart suite
passed 33 tests. Eleven timing cases passed ten consecutive rounds (110 of
110). The combined delegation, directory, job and page-link suite passed
124 tests. The Node application suite passed 441 tests. The JavaScript
SDK and Tauri frontend passed 578 and 115 respectively. The six existing
`operation-evidence` cases agreed across Rust, Node and C#. The new
restart cases ran on the Node applications only.

## 2026-12-20 — Delegated job recovery

Development checkout based on `dd6eeb0`, macOS arm64, Rust 1.98.0,
Node 24.6.0 and the local 0.4.7 worker using protocol v4. The
[query-only delegation prototype](../host-delegation.md) used three
independent Node application processes on private pipes. A submitted
through B. D kept the route before the write and obtained its own read
grant after A exited. B's job service and the pairing process stayed live.
The harness controlled job completion. No installed applications or
external jobs participated.

| Controlled interruption | Delivered evidence | State retained by B |
| --- | --- | --- |
| Kill A after submission and before returning the receipt | A's call was unconfirmed. D read `queued`, then `succeeded` twice for the same receipt. | One submit handler entry, one job, six verified read Effects. |
| Close A before B starts submission | D verified `unknown` with neither receipt nor result. | Zero submissions, zero jobs, one verified lookup. |
| B records a failure | D verified `failed` with a null result. A prior success on a different object remained separate. | One submission per intent. No replay. |
| Revoke after the lookup or after observation | No snapshot reached the reader. A fresh grant could query after the old request drained. | One job and respectively one or two completed read Effects before the stop. |
| Revoke between directory verification and forwarding or final publication | The next boundary withheld the verified payload. | One job, two completed read Effects. |
| Wrong caller, altered reader, copied grant label, stale visit or replacement process | No new job and no redirected result. | A replacement B started empty. |

The [shared fixture](../../fixtures/discovery/delegation-v1.json) and
[process tests](../../consumer/javascript/tests/delegation.test.mjs)
compare callback entries with distinct stored jobs. The separate
[CLI test](../../consumer/javascript/tests/delegation-demo.test.mjs)
queried twice in the successful run. With tracing disabled and enabled
the reports matched byte for byte.

### Reproduce delegated recovery

```sh
node --test consumer/javascript/tests/delegation*.test.mjs
node consumer/javascript/agent/delegation-demo.mjs --trace
sh scripts/check.sh node-consumer
```

The first focused run stopped at `unknown_application`. Later red cases
showed one real submission with a mismatched recovery copy, a verified
snapshot still published after revocation, and an object coerced into a
valid string by IPC. The corrected paths rejected the mismatched copy
and non-string input before dispatch and withheld the revoked snapshot.
All 25 focused tests passed. The combined run with directory, job and page
link tests passed 91. Nine cases covering exits, concurrent intents and
revocation passed ten consecutive runs (90 of 90). The Node application
suite passed 408 tests. The JavaScript SDK and Tauri frontend passed 578
and 115 tests. The six existing `operation-evidence` cases still agreed
across Rust, Node and C#.

The shared directory also passed `browser-wasm` (2 launcher and 58
transport and grant tests, then live Chrome) and `browser-consumer`
(5 relay tests and both live runs) on Chrome 159.0.8154.112. Those
checks covered existing browser workflows. Delegation was tested on Node.
The trial makes no durability claim across loss of the authority's store.

## 2026-12-20 — Cross-host call logging

Development checkout based on `dd6eeb0` on macOS arm64, Node 24.6.0,
Rust 1.98.0, registered worker v4 and offline Chrome 159.0.8154.112.
The [directory subscription](../host-directory.md#trace-calls-and-grants)
linked existing session records to live application calls. The experiment
used private pipes and opaque-origin documents. The launcher held the local
permissions. It used no external identity system or durable audit store.

| Case | Observation |
| --- | --- |
| Same workflow on Node and Wasm | Three calls under one root produced 14 accepted Effects. Each mode with debug tracing produced 62 VM records. The [common check](../../consumer/javascript/agent/directory/check-trace.mjs) matched the four phases of every Effect by session and call. The editor saved `document-7` once. |
| Restarted IPC caller | Two editor instances read the same catalog context using different grants. Neither could use the launcher's grant. Both left the draft unchanged. |
| Nested in-memory calls | B could not reuse A's permission to invoke C. B used its own grant. A exited while C was working. The original delivery was cancelled, the child verified and its parent's late response was discarded. |
| Interrupted real editor | A snapshot taken before interruption showed one save. Revocation yielded a discarded late reply. Forced exit yielded no reply. Neither produced verified delivery. The logged grant label could not write into the fresh editor, which retained zero saves. |
| Browser on and off | Both runs stopped five stale routes at zero steps. The trace distinguished two missing approvals before dispatch. Clearing the view retained the manual title and one prior save. |
| Bounds | 2,048 refused calls in one burst produced 255 rows and one marker reporting 3,841 omitted records. A subsequent authorized write succeeded once. A separate oversized VM stream ended with a truncation marker in the 64th slot. |

The [fixture](../../fixtures/discovery/call-log-v1.json) describes expected
observations. The [process tests](../../consumer/javascript/tests/directory-log-process.test.mjs)
and [browser check](../../consumer/javascript/browser/directory/acceptance.mjs)
also inspect the applications independently. These records cannot issue
grants, decide a business result or recover a lost job.

### Reproduce tracing

Use the Node and browser prerequisites in the directory record below.

```sh
node --test consumer/javascript/tests/directory*.test.mjs consumer/javascript/browser/workflow/page-link.test.mjs
node consumer/javascript/agent/directory-demo.mjs --trace
node benchmarks/directory-log.mjs --warmup 0 --samples 6
sh scripts/check.sh javascript
sh scripts/check.sh node-consumer
sh scripts/check.sh browser-wasm
sh scripts/check.sh browser-consumer
```

Focused failures started with no observed calls, zero workflow roots and
zero of ten required VM events for the first read. The old planner accepted
a mismatched grant wrapper. A page initially honored a logging request
without its own opt-in. Forced exit was also reported as a late reply.
The revised assertions distinguish all of these cases. All 60 focused
tests passed. The SDK and frontend suites passed 578 and 115 tests, the
Node application suite passed 383, and the Wasm group passed 2 native
launcher and 58 transport and grant tests followed by the Chrome checks.
The browser Consumer passed five relay tests and both live runs.
The [benchmark](../../benchmarks/session-log.md#three-application-directory)
separately compared three subscriptions with 90 timed workflows each.

## 2026-12-20 — Dynamic host discovery

Development checkout based on `dd6eeb0` on macOS arm64 with Rust 1.98.0,
Node 24.6.0, registered worker v4 and Chrome 159.0.8154.112. The
[host directory](../host-directory.md) paired known participant processes
or sandboxed documents. The [shared cases](../../fixtures/discovery/v1.json)
describe three roles. Only the example caller knows the order of tasks.
The launcher chose the programs and held the local grants. This trial used
no external applications, OS discovery, model services or durable storage.

| Run | Observed outcome |
| --- | --- |
| Three local processes | Service joined last. Restarting the selected editor cancelled the pinned route at zero steps. The old address failed as `stale_reference` and a fresh address with the old grant failed as `permission_denied`. Fresh approval saved `document-7` once. The selection, status and save used 2, 2 and 10 Effects. |
| Twelve local processes | Ten editors shared the same host and object labels. Nine retained zero saves. Only the explicitly selected replacement saved once. The change feed showed service join, editor exit and editor join. |
| Editor-initiated preview | The editor process found the catalog and requested a read through its private pipe. The launcher's grant was refused. Its own grant allowed a two-Effect read. Restarting either peer prevented reuse. A second catalog made a fresh lookup ambiguous. No edits or saves. |
| Interrupted write | Departure before input, before save or after save retained respectively 0 edits / 0 saves, 1 / 0 and 1 / 1 in the old process. Replacements stayed empty. A forced exit after an observed save yielded no verified response and no repeat on the surviving peer. |
| Offline browser | Two initial documents grew to three, then four. One verified save reached the actual DOM. Revocation followed by renewed approval, restart, selection change and return, frame reload and manual input each stopped a plan at zero steps. The editor retained `保留手写草稿` and the previously confirmed save. |
| Synthetic directory | 2,048 registrations paged without omissions. A separate 128 × 16 object case selected one exact match and kept it live through 125 unrelated exits. A gap exceeding the 256-transition history required resynchronization. These counts measure directory behavior only. |

The [process tests](../../consumer/javascript/tests/directory-process.test.mjs)
use application-owned snapshots. The [browser check](../../consumer/javascript/browser/directory/acceptance.mjs)
inspects the DOM in isolated frames while offline. The trial covers interactive
membership and scoped authority. It makes no claim about persistence, mixed
native/browser membership or independent handoff v1 evidence.

### Reproduce the checks

After the [Node build](../node-agent-host.md#build-and-run) and the
[browser prerequisites](../../consumer/javascript/browser/README.md#open-the-standalone-file-offline),
run from the repository root.

```sh
node --test consumer/javascript/tests/directory.test.mjs consumer/javascript/tests/directory-process.test.mjs consumer/javascript/browser/workflow/page-link.test.mjs
node consumer/javascript/agent/directory-demo.mjs
node consumer/javascript/agent/directory-demo.mjs --editors 10
sh scripts/check.sh javascript
sh scripts/check.sh node-consumer
sh scripts/check.sh browser-wasm
sh scripts/check.sh browser-consumer
```

The first focused runs lacked the directory and process adapter. Later
failures included an absent change checkpoint and no editor-initiated
lookup. Revoking during a paused save allowed a new read to return
`verified` before the callback drained. The corrected test waits for the worker
request to settle and expects `busy` until release. A closing frame
left two pairing listeners attached and changing the selected peer twice
allowed an old browser plan to return `verified`. The same assertions now
require zero listeners and zero steps respectively.

All 39 focused tests passed. The JavaScript and frontend groups passed 578
and 115 tests. The Node application suite passed 364. The Wasm group passed
2 native launcher tests and 56 transport and grant tests, followed by the
offline and loopback Chrome checks. The browser Consumer passed its five
relay tests and both live Chrome runs.

## 2026-12-13 — Native Rust queue and TypeScript editor

Development checkout after `c9fa77e` on macOS arm64, Rust 1.98.0,
Node 24.6.0 and Chrome 158.0.8127.108. The [native queue](../../consumer/examples/ticket_endpoint/main.rs)
ran its generated task in process. A trusted Node launcher paired its private
pipe with one [TypeScript document](../../consumer/javascript/browser/native/draft.mts)
over IPv4 loopback. The editor used its own Wasm compiler and VM. This trial
used a headless queue with an in-memory display, a real browser editor and
a fixed two-task route. It required no model service or native desktop window.

The [browser check](../../consumer/javascript/browser/native/acceptance.mjs)
started each row fresh. It counted actual input events and save clicks in an
isolated browser world, checked the saved title and acknowledgement, and read
the Rust state independently over the launcher's private pipe. Scripted clicks
could not grant the task. The six shared interruptions use the same
[fixture](../../fixtures/handoff/v1.json) as the two-tab run below.

| Scenario | Calls | Saves | Observation |
| --- | ---: | ---: | --- |
| Authorized once | 1 | 1 | Verified `A001`. Native queue used 2 Effects, editor used 10. |
| Edit and undo before delivery | 1 | 0 | Failed. Both input events were manual. |
| Substituted source object | 1 | 0 | Failed. No editor input. |
| Missing envelope | 1 | 0 | Failed. The source discarded the offer. |
| Manual call before delivery | 2 | 0 | Failed. The display retained `A002`. |
| Source revoked before claim | 1 | 0 | Cancelled. No editor input. |
| Editor revoked after save | 1 | 1 | Cancelled. The saved title and confirmed local receipt remained. The late reply could not verify the workflow. |
| Dirty editor before consent | 0 | 0 | Cancelled before pairing. Manual input remained intact. |
| Source process exits before claim | 1 before exit | 0 | Failed. No restart or second call. |
| Reload before claim | 1 | 0 | The invitation was spent. The source refused a subsequent claim. |
| Editor revoked while the source reply was held | 1 | 0 | Cancelled. The relay discarded the outstanding evidence, and a fresh claim returned `handoff_spent`. |

The [Rust schema tests](../../packages/rust/schema/tests/handoff.rs) applied
the same 21 envelope variants as the JavaScript SDK. Five failed decoding,
15 more differed from the trusted evidence and one matched. The Rust source
and Node pipe tests also checked single-use pairing, rejected or stale
claims, malformed frames, timeouts and child exit.

The first browser run failed waiting for native consent on the standalone
draft. After connecting the paired entry, a command trace detected a fourth
request on success. A completed claim now ends the exchange after `pair`,
`call_ticket` and `claim`. Separately, withholding the Rust reply while
revoking the editor initially left the call without a discard. The same
ordering now observes one discard and preserves the one committed call.

After the [build prerequisites](../../consumer/javascript/browser/README.md#open-the-standalone-file-offline),
run `sh scripts/check.sh consumer`, `sh scripts/check.sh javascript`,
`sh scripts/check.sh node-consumer` and `sh scripts/check.sh browser-wasm`.
For the focused browser rerun, use `node consumer/javascript/browser/acceptance.mjs --wasm`
after building the artifacts. The results above cover local handoff in one
direction. They make no guarantee about durable state after a process exit.

## 2026-12-13 — Cross-host object handoff

The [v1 contract](../cross-host-handoff.md) ran in a local development build
after `b2fa5b7` on macOS arm64 with Chrome 158.0.8127.108. The
[independent tabs](../../consumer/javascript/browser/tabs-acceptance.mjs)
loaded only the launcher, queue and editor files, with network access disabled.
Both applications used their own Wasm VM, registered DOM controls, verifier
and explicit grant. A deterministic local provider ran the two-step workflow.

Before the change, delaying delivery while the user edited and restored
`A005` let the old request save `A006`, increasing the save count from one
to two. A separate case delivered cancellation before the held request.
Initially the workflow missed its five-second stop bound. The same checks
passed after binding the destination edit revision and remembering the
cancellation for that request.

| Observation | Independent application state | Workflow |
| --- | --- | --- |
| Both grants, fresh documents | Queue displayed `A001` in 6 Effects. Draft saved it once and confirmed it in 10 Effects. | Verified |
| Refresh or close before delivery | The source call remained. Replacement editor saw zero input and click events. | Stopped |
| Close after save | One save on the original document, no writes on its replacement. | Possible partial effects |
| Fresh grant and new submission | Queue reached `A005`. New document saved once. | Verified |
| User edited and restored `A005` | Queue reached `A006`. Editor kept `A005` and its single save. A fresh request while dirty made no call. | Failed |
| Wrong source visit, substituted object or missing envelope | Each call remained. No draft edits or saves. The wrong visit produced no accepted envelope. | Failed |
| User called the next ticket before delivery | Queue moved from `A010` to `A011`. No draft writes. | Failed |
| Source revoked before delivery | Queue kept `A012`. No draft writes. | Cancelled |
| Draft revoked after save, reply delayed | A newly granted queue produced `A001`. One save remained and the late reply could not verify it. | Cancelled |

The SDK and the [Consumer port tests](../../consumer/javascript/browser/workflow/ticket-handoff.test.mjs)
both applied the [21 envelope cases](../../fixtures/handoff/v1.json).
An independent local check with Ajv 8.17.1 in Draft 2020-12 mode rejected
five cases by shape or version. Fifteen more passed the schema but failed
the binding check. Only the unchanged envelope was accepted. Replaying it
added no save. Run
`sh scripts/check.sh javascript` and `sh scripts/check.sh browser-wasm` to
repeat the checks. This evidence covers the two web applications under a
trusted local launcher. Native inter-application transport remains untested.

## 2026-12-12 — DOM events and action completion

On macOS arm64, Chrome 158.0.8127.108 loaded two independently bundled
copies of each development build in one page. Each pair had distinct
`Bridge` constructors. The earlier build was the
[two-copy installation check](#2026-12-12--registered-applications-with-two-sdk-copies)
below. The updated SDK tarball had SHA-256
`35fe5de867e50b8bad177d2ebd77aac0acd259cc78a70f54ec1bfd2c50be7900`.
Both were local builds after `7632b96` with the 0.3.6 package version.

The page bound Save in one bundle and a second button in the other. An
earlier Save listener retained the agent event and synchronously clicked
the second button. After detaching and disposing Save, the other bundle
bound the same element. The test dispatched the retained event to it and
then sent a fresh mouse click through Chrome.

| Observation | Earlier build | Updated build |
| --- | --- | --- |
| Attempt to bind the live Save button again | Accepted | `dom_control_already_bound` |
| Agent click reply | `ok` | `uncertain` |
| Original Save writes | 1 | 0 |
| Second button writes | 1 | 0 |
| Writes on the new binding after redispatch | 1 | 0 |
| Counter on that binding after the fresh mouse click | 2 | 1 |

The reply was uncertain because the DOM adapter had started. The independent
counters established the absence of a write. This browser comparison used
the JavaScript Bridge directly. The Node 24.6.0 EventTarget tests also
covered disposal before the first handler ran and synchronous validation
errors. The packed Consumer checked duplicate text and button bindings
in both installation directions.

Two separately controlled Node tests checked the ordering of application
callbacks and transport delivery.

- A synchronous handler committed once and queued another commit before
  returning or throwing. Originally the model and fresh observation showed
  two writes. They now show only the first. A returned Promise still allows
  commits while pending and loses that ability when settlement is observed.
- A transport handed the host a click and threw during the previous reply,
  or queued the click behind a rejection. Both cases originally wrote twice.
  Now the earlier text edit remains, the click is rejected without a handler
  call and the host waits for execution to settle. When failure arrives
  after the click committed, both writes remain. None of these failed
  deliveries produces a verifiable completion.

After building the SDK and worker with `sh scripts/check.sh javascript`
and `sh scripts/check.sh node-consumer`, rerun the focused tests with

```sh
node --test packages/javascript/test/{bridge,dom,registered-host}.test.mjs consumer/javascript/tests/sdk-copies.test.mjs
```

## 2026-12-12 — Registered applications with two SDK copies

On macOS arm64 with Node 24.6.0, the development checkout after
`7632b96` ran the [publication Consumer](../../consumer/javascript/tests/sdk-copies.test.mjs)
with the host and application in separate installation directories.
Both directories used the same packed SDK. The test confirmed that their
`Bridge` constructors differed and compiled the connection types with
TypeScript 5.9.3 in strict mode.

With the 0.3.6 release the first real worker run stopped at
`registered_application_detached`. After the change, the two installations
exchanged roles. In each direction the host published once in nine Effects
and read the published text through a fresh worker in two Effects. The
application model retained one publication and zero unrelated clicks.

The initial change that admitted the second constructor still delivered
one stale save after a same-value project switch. A second dynamic
attachment could also displace the original application's revision check.
With a revision reader bound to each adapter in the Bridge owner's SDK,
both cases rejected the old click with `stale_revision` and retained zero
writes. A new observation allowed a fresh click. Tests for cancellation,
revocation and detach waited for a blocked handler to finish after the
next connection opened. Its late commit and notification left the next
session unchanged.

For the [Wasm article test](../../packages/javascript/test/wasm/registered.mjs),
each SDK tarball was unpacked twice, under `packages/javascript` and
`consumer/javascript/node_modules/@leselang/bridge`. The same
[0.3.6 Wasm module](0.3.6-macos-arm64.json) ran in both checks. The original
tarball reproduced the attachment failure. The updated tarball passed
all five tests, including the twelve-Effect publication and independent
readback of both title and content. The regular browser suite also passed
47 checks and the Chrome 158 acceptance run. The two-copy check used
one Node realm. Chrome exercised the regular bundled pages.

```sh
npm run build --prefix packages/javascript
node --test packages/javascript/test/registered-application.test.mjs packages/javascript/test/dynamic-application.test.mjs
node --test consumer/javascript/tests/sdk-copies.test.mjs
node --experimental-wasm-jspi --test packages/javascript/test/wasm/registered.mjs
```

Run the Consumer with the worker built by `sh scripts/check.sh node-consumer`.
For the two-copy Wasm check, run the last command in the unpacked layout
described above. Both SDK packages carry the 0.3.6 manifest version.
The [release receipt](0.3.6-macos-arm64.json) identifies the original
package. The development tarball used for the final check had SHA-256
`80a1712e4a243bbd59e12544031d7e73977f9ce98ab6bd1450ba7bc346f44e1c`.

[Installation guidance](../javascript-sdk.md#when-the-application-and-host-install-the-sdk-separately)

## 2026-12-07 — Repeated article catalog discovery

On macOS 27.0.1 arm64 with Node 24.6.0, 24 pairs compared the article
Consumer with its original SDK and with the reusable declaration builder.
The release worker was identical. Each workload ran in a fresh Node process
per build and pair, alternating build order. Each process ran one first
call and five repeats. The table shows medians across processes in ms,
using each process's median for its repeats. The paired change uses the
median of the 24 after/before ratios.

| Timed work | Before (ms) | After (ms) | Paired change | Faster pairs |
| --- | ---: | ---: | ---: | ---: |
| First publication including catalog module load | 23.71 | 23.91 | +1.1% | 8/24 |
| Repeat publication with fresh discovery and execution workers | 9.67 | 7.49 | −21.6% | 23/24 |
| Catalog callback within repeat publication | 1.960 | 0.00108 | −99.94% | 24/24 |
| Isolated repeat authoring with a mutable object base | 2.054 | 0.715 | −64.9% | 24/24 |

The first publication includes catalog module import and task declaration
setup plus the submission interval. SDK and application module imports
precede those intervals. Catalog module load alone went from 0.225 to
3.372 ms as declaration expansion moved to setup. Each repeat still
discovered the worker catalog, ran 12 program Effects in a fresh scope,
published exactly once and performed two independent application reads.
In the separately profiled repeats, the candidate spent 2.32 ms obtaining
the base description, 1.91 ms starting the execution worker through ready,
1.71 ms across its 25 exchanges and 0.256 ms preparing and compiling the
Lese program. These are medians of individual phases.

Both isolated input forms matched the shared Rust catalog and program
fixtures byte for byte. The real-worker regression replaced a fixed
declaration with a stricter `published_once` predicate. The same source
published once and verification identified the failed predicate. When the
next discovery withdrew `gui.click`, execution never started and the saved
article and publication count held their preceding values.
[Consumer regression](../../consumer/javascript/tests/verification.test.mjs) ·
[Benchmark commands](../../benchmarks/README.md#registered-gui-publication) ·
[Raw samples and build identities](../../benchmarks/baselines/2026-12-07-macos-arm64/catalog-authoring.ndjson.gz)

The focused SDK test first failed with `createSemanticCatalogBuilder is not a function`
and passed after the builder was exported. The consumer test exercises the same
public entry point with a real worker.

```sh
node --test --test-name-pattern='reusable catalog builder|rediscovery applies a changed' packages/javascript/test/semantic-authoring.test.mjs consumer/javascript/tests/verification.test.mjs
```

The `javascript`, `node-consumer`, `consumer`, `docs` and `tensor` check
groups passed. The Node run included the external packed SDK Consumer.
The 45 Node-hosted Wasm, page link, tab grant and routed host tests also passed.

## 2026-12-07 — Independent application readback

The registered application captures the property descriptors returned by each
control reader before invoking the next reader. When two readers reused the
same object and the second changed its value, the first row retained the
value that its reader saw. Each call returned independent, mutable plain
records in declaration order. The SDK kept the escaped 128 KiB inventory
bound, the 64-byte role bound and the normalization of a click count of
`-0` to `0`. Two controls required two descriptor captures, zero subsequent
per-field descriptor reads and zero JSON parses. The previous build performed
14 additional field reads and one parse.
[Application tests](../../packages/javascript/test/registered-application.test.mjs)

In the real-worker Consumer an article publication returned a valid report,
but the final application read supplied an accessor for the title value.
Verification returned `observation_invalid` with possible partial effects.
The accessor was never invoked. A new read-only task verified the saved
body, and the application recorded one title edit, one body edit and one
publication. A separate comparison with the previous SDK exercised 312
application readbacks with permuted keys, ordinary and null prototypes, and
valid or malformed fields on either of two controls. Both builds returned the
same 96 successful observations and the same diagnostics in the 216 rejections.
[Consumer regression](../../consumer/javascript/tests/execution-failure.test.mjs)

On an Apple M2 running macOS 27.0.1 and Node 24.6.0, eight pairs compared
the two SDKs in separate processes, alternating which build ran first. Each
process ran 64 warm-ups and 16 batches of 24 runs per case. Times are the
medians of the eight process medians in µs per run.

| Timed operation | Controls | Previous | Current | Pairs favoring current |
| --- | ---: | ---: | ---: | ---: |
| Canonical snapshot of application rows | 4 | 7.99 | 7.49 | 8/8 |
| Canonical snapshot of application rows | 48 | 96.19 | 87.93 | 8/8 |
| Registered application `observe()` | 4 | 19.77 | 14.20 | 8/8 |
| Registered application `observe()` | 48 | 224.13 | 156.61 | 8/8 |
| Host with an application supplying prebuilt rows | 4 | 100.74 | 100.73 | 4/8 |
| Host with an application supplying prebuilt rows | 48 | 668.06 | 664.85 | 4/8 |
| Host using registered application readers | 4 | 151.30 | 131.83 | 8/8 |
| Host using registered application readers | 48 | 1,187.14 | 975.64 | 8/8 |

Both host benchmarks used a prebuilt transport report. The registered-reader
case checked one submission, two application observations and three total reads
of each control, including Bridge registration. Replacing the published state
after execution produced `after_observation_mismatch`. Worker startup,
compilation, VM execution and IPC are outside these timings.

[Benchmark commands](../../benchmarks/README.md#javascript-registered-host-report-verification)
· [Batch times and SDK digests](../../benchmarks/baselines/2026-12-07-macos-arm64/application-readback.ndjson)

## 2026-12-07 — Control snapshots from decoded reports

The registered JavaScript host now reads the seven control fields directly
from rows owned by the report decoder. It checks the row shape and exact
unsigned 32-bit click count, orders a new snapshot by identifier and compares
its canonical JSON with the independent application observation. A regression
with two controls before and after publication counted 28 repeated property
descriptor reads in the previous build and zero in the new build. Both yielded
the same snapshots and preserved the original report. A malformed control in
the first inventory also stops verification before that inventory is serialized.
[Snapshot tests](../../packages/javascript/test/registered-evidence.test.mjs)

A comparison with the previous build exercised inventory lengths 0, 1, 4, 64
and 65, seven field orders, and changes to either side of the report. Both
builds accepted 196 cases with byte-identical snapshots and rejected 364.

Application callbacks still supply two independent observations. In the
real-worker test a publication completed, then a click count encoded as
`0.0` caused `observation_invalid`. A fresh read-only task verified the saved
content. The host recorded one title edit, one content edit and one publication.
[Real-worker test](../../consumer/javascript/tests/execution-failure.test.mjs)

On an Apple M2 with macOS 27.0.1 and Node 24.6.0, eight pairs compared the
previous and current SDK in separate processes with alternating build order.
Each process warmed up with 64 runs per case and recorded 16 batches of 24.
Times in µs per run are medians of the eight process medians.

| Timed operation | Controls | Previous | Current | Reduction |
| --- | ---: | ---: | ---: | ---: |
| Make both snapshots from a decoded report | 4 | 26.57 | 10.69 | 59.8% |
| Make both snapshots from a decoded report | 48 | 337.06 | 146.89 | 56.4% |
| Execute and verify through the in-memory host | 4 | 119.39 | 101.53 | 15.0% |
| Execute and verify through the in-memory host | 48 | 867.77 | 677.48 | 21.9% |

Every pair favored the current SDK in all four cases. The full host benchmark
checks one submission and two application observations for each accepted
publication. The transport uses a prebuilt report. VM execution, worker startup
and IPC are outside these timings.
[Benchmark commands](../../benchmarks/README.md#javascript-registered-host-report-verification)
· [Batch timings and compiled SDK digests](../../benchmarks/baselines/2026-12-07-macos-arm64/report-observations.ndjson)

## 2026-12-07 — Unique control selection in report verification

The JavaScript verifier checks that exactly one row of a report array matches
the requested field and string value. A second match ends the lookup. An
observed result and later predicates can reuse a successful lookup in the
same verification. The verifier retains only the successful selections the
declared paths actually use. The 32-row taskboard regression counted 32 identifier reads
for one observed result and three predicates, down from 128. Adding a second
matching row to the next report rejected the observed result. Tests also
distinguished before and after arrays, different fields and different values.
[Taskboard regressions](../../packages/javascript/test/tauri-board-semantics.test.mjs)

The independent Node Consumer published an article through the Rust worker,
then received a report with a duplicate title row. The workflow stopped on
`predicate_evidence_invalid` at `title_input` and reported possible partial
effects. A fresh read-only task verified the saved title. The application
recorded one title edit, one content edit and one publication.
[Real-worker regression](../../consumer/javascript/tests/execution-failure.test.mjs)

On an Apple M2 with macOS 27.0.1 and Node 24.6.0, each build ran in a fresh
process in eight pairs with alternating build order. Each process warmed up
with 64 runs per case and measured 16 batches of 24. The table gives the
median across processes of their median batch times, in µs per run.

| Timed operation | Controls | Previous | Current |
| --- | ---: | ---: | ---: |
| Verify decoded publication report | 4 | 4.15 | 3.92 |
| Reject duplicate title at row two | 4 | 7.72 | 1.01 |
| Verify decoded publication report | 48 | 20.45 | 11.03 |
| Reject duplicate title at row two | 48 | 11.98 | 1.80 |
| Execute and verify through the in-memory host | 4 | 119.37 | 118.97 |
| Execute and verify through the in-memory host | 48 | 865.68 | 857.53 |

The four isolated verification cases improved in all eight pairs. The full
host also decodes the report and checks two application observations. At each
inventory size, four pairs favored each build, so the measurements establish
no consistent full-host speedup.
[Benchmark commands](../../benchmarks/README.md#javascript-registered-host-report-verification)
· [Round samples and compiled SDK digests](../../benchmarks/baselines/2026-12-07-macos-arm64/report-selectors.ndjson)

## 2026-12-07 — Bounded report decoding

The semantic verifier now checks each decoded JSON key and string value against
the 4,096-byte UTF-8 limit while reading the report. This includes nested and
application-defined metadata. A rejected field stops further token decoding
or object copying. Raw input still undergoes a whole-message size and Unicode
check before parsing. Plain strings can be taken directly from validated wire
text. Escaped strings go through the JSON string parser and decoded text check.

The independent Node Consumer published an article through a real Rust worker.
A 4,097-byte metadata field made the report fail with `invalid_report` and
possible partial effects. A fresh read-only task with a 4,096-byte field
verified the saved content. The host recorded one title edit, one content edit
and one publication.
[Consumer regression](../../consumer/javascript/tests/execution-failure.test.mjs)

On an Apple M2 with macOS 27.0.1 and Node 24.6.0, two passes compared the
previous source-reuse build and the new SDK. Each pass alternated the builds
across 16 rounds of 24 reads. The second pass reversed the starting build.
The timings below are medians of per-round means for the raw report reader.
The rejected workload places an over-limit field before the inventories.

| Controls | Report | Previous → new (µs) | Reversed order (µs) |
| ---: | --- | ---: | ---: |
| 4 | Accepted | 31.60 → 18.99 | 32.71 → 19.01 |
| 4 | Rejected | 53.52 → 26.82 | 55.87 → 27.09 |
| 48 | Accepted | 331.01 → 193.28 | 330.44 → 192.76 |
| 48 | Rejected | 264.57 → 47.58 | 266.92 → 47.52 |

Measuring the full in-memory host in the shared Node process gave mixed
results. At 4 controls the candidate took 40.4% longer in the first pass and
10.9% less time in the reversed pass. At 48 controls the corresponding
changes were +3.8% and −13.4%.
[Benchmark commands](../../benchmarks/README.md#javascript-registered-host-report-verification)
· [Paired samples and SDK digests](../../benchmarks/baselines/2026-12-07-macos-arm64/report-ingress.ndjson)

A follow-up used 12 pairs of fresh Node processes, one build per process,
alternating which build ran first. The same host benchmark ran with one SDK
argument per invocation. The median within-pair host time fell 2.3% for four
controls (7 of 12 pairs faster) and 3.3% for 48 (9 of 12 pairs faster).
[Isolated host samples](../../benchmarks/baselines/2026-12-07-macos-arm64/report-host-isolated.ndjson)

The focused regression first saw a later raw token parsed twice and a later
object descriptor visited twice across two rejected inputs. Both counts fell
to zero. Tests also covered the total 128 KiB limit, equivalently escaped keys,
unpaired surrogates and exact integers. The Rust Consumer suite, JavaScript SDK,
Tauri frontend and independent Node Consumer passed. All 15 shared GUI cases
agreed on outcome and retained state across Rust, Node and C#.

```sh
node --test --test-name-pattern='report admission stops|report limits count|plain wire strings|extension field byte bounds' \
  packages/javascript/test/semantics.test.mjs consumer/javascript/tests/execution-failure.test.mjs
```

## 2026-12-07 — Preparing a semantic task for repeated execution

On first preparation, the SDK records the last step that references each input
or binding when choosing helper parameters. The 20-step article publication
task required 20 step traversals in this analysis, down from 210. Its generated
Lese program matched the shared golden byte for byte.

An admitted catalog retains the generated source after a task's first successful
preparation. The cache holds at most eight sources of up to 16 KiB each. Every
preparation validates and owns its arguments and binds its verifier to those
inputs. Tests prepared a form twice with different text. Each verifier accepted
its own report and rejected the other's. A new catalog with a changed control
identifier produced the new source for the same task ID.

On an Apple M2 running macOS 27.0.1 and Node 24.6.0, two passes compared the
previous snapshot-optimized build with the new build. Both passes alternated
build order across 16 rounds. The second pass reversed the starting build.
Values are medians of per-round means.

| Timed operation | Previous → new | Reversed order |
| --- | ---: | ---: |
| First `publish_article` prepare on a fresh, already admitted catalog | 455.7 → 146.7 µs | 431.4 → 164.6 µs |
| Repeat prepare on the same catalog with fresh inputs | 433.5 → 4.4 µs | 412.9 → 4.8 µs |
| Repeat host execute and verify, 4 controls | 0.539 → 0.122 ms | 0.512 → 0.116 ms |
| Repeat host execute and verify, 48 controls | 1.312 → 0.888 ms | 1.260 → 0.874 ms |

The preparation benchmark checked the owned inputs, exact source, 12 expected
Effects and six named predicates on every plan. The host benchmark used an
in-memory transport and checked one submission, two independent reads and the
original report on each successful execution.
[Benchmark commands](../../benchmarks/README.md#javascript-semantic-task-preparation)
· [Raw samples and SDK digests](../../benchmarks/baselines/2026-12-07-macos-arm64/semantic-source.ndjson)

The old and new SDKs produced identical source bytes, plans, Effect counts and
predicate identifiers on first and repeated preparation for all 29 tasks in the
nine shared semantic catalogs. The JavaScript SDK, Tauri frontend and independent
Node Consumer checks passed. The 15 GUI cases matched across Rust, Node and C#.

The focused regression counted repeated literal escaping on the second preparation
before the change. The new build generates the task once per catalog. After
building the SDK, run the source traversal, argument isolation and golden tests.

```sh
node --test packages/javascript/test/semantic-source.test.mjs packages/javascript/test/semantics.test.mjs
```

## 2026-12-07 — Registered control snapshots

The JavaScript host copies an application inventory once, orders the detached
rows by identifier, and serializes them once. It counts UTF-8 bytes while
checking surrogate pairs. The public workflow still reads the application
before execution and again at verification. A later edit causes the original
report to fail verification.

On an Apple M2 with Node 24.6.0 and macOS 27.0.1, the baseline was the
single-pass report verifier in the record below. Only the compiled
`registered-evidence.js` differed between builds. Each pass alternated both
builds for 16 rounds of 24 runs after 64 warm-ups per inventory and build.
The second pass reversed the starting build. Values below are medians of
per-round means.

| Timed work | Controls | Baseline → candidate | Reversed order |
| --- | ---: | ---: | ---: |
| One application snapshot | 4 | 63.63 → 11.23 µs | 53.14 → 11.24 µs |
| One application snapshot | 48 | 685.58 → 126.25 µs | 769.17 → 125.18 µs |
| Host execute and verify | 4 | 0.719 → 0.612 ms | 0.749 → 0.602 ms |
| Host execute and verify | 48 | 2.863 → 1.542 ms | 2.841 → 1.467 ms |

The snapshot benchmark compared the exact sorted bytes and checked that the
application retained its row order. The in-memory host benchmark checked the
original report, one submission, and two independent reads for each successful
iteration. The focused regression initially observed two serializations and one
parse per application snapshot. It now observes one serialization and zero
parses. A mixed-width 4,096-byte field went from two temporary byte buffers to
zero. Boundary tests also cover a 4,097-byte field, lone surrogates, negative
zero in application data, exact wire counts, and the 128 KiB escaped byte limit.

```sh
node --test packages/javascript/test/registered-evidence.test.mjs packages/javascript/test/registered-host.test.mjs
```

[Benchmark instructions](../../benchmarks/README.md#javascript-registered-host-report-verification)
· [Round samples and compiled SDK digests](../../benchmarks/baselines/2026-12-07-macos-arm64/registered-snapshots.ndjson)

## 2026-12-07 — Single-pass registered report verification

The JavaScript registered host retains the bounded wire string until the caller
verifies it. After checking the plan, original bytes and live bindings, the host
decodes the report once for both the admitted task and the registered control
inventories. It then reads the current application state. Short semantic text
fields whose maximum possible UTF-8 size fits the limit skip the byte allocation.

On an Apple M2 with macOS 27.0.1 and Node 24.6.0, two runs compared the SDK at
`65fda9c` with the changed build in the same process. Each run alternated both builds
for 16 rounds of 24 executions per inventory. The repeat inverted the starting
build. Times are the median of the per-round means for `execute` plus
`verifyDetailed` using an in-memory article transport.

| Controls | Report bytes | Baseline → candidate (ms) | Repeat (ms) |
| ---: | ---: | ---: | ---: |
| 4 | 1,202 | 0.762 → 0.668 | 0.776 → 0.649 |
| 48 | 12,354 | 3.479 → 2.491 | 3.525 → 2.542 |

Each successful iteration checked the original report, one submission, and two
application observations. Changing the application after execution produced
`after_observation_mismatch`. The focused regression first counted two decodes
of a report-only token and now counts one. A short mixed-Unicode field went
from two temporary byte encodings to zero. A 4,096-byte field still passed and
a 4,097-byte field or an unpaired surrogate failed.
[Benchmark instructions](../../benchmarks/README.md#javascript-registered-host-report-verification)
· [Round samples and compiled SDK digests](../../benchmarks/baselines/2026-12-07-macos-arm64/registered-host-report.ndjson)

The JavaScript SDK, Tauri frontend and independent Node Consumer checks passed.
The real-worker Consumer retained one publication after rejecting a report with
a click count written as `0.0`. All 15 shared GUI cases agreed across Rust, Node
and C#, including one edit and zero clicks when cancelled after the edit.

## 2026-12-03 — Exact click counts in registered reports

On macOS arm64, the independent Node Consumer published an article with the
Rust worker. The test changed only the title control's click count in the
returned after-state from `0` to `0.0`. The business predicates still passed.
The previous host reported `verified`. The fixed host returned
`observation_invalid` with possible partial effects. A new read-only task
verified the saved article body, and application counters recorded one title
edit, one body edit, and one publication. [Consumer regression](../../consumer/javascript/tests/execution-failure.test.mjs)

The SDK tests exercised both inventories with integer endpoints, decimal and
exponent notation, negative zero and an out-of-range count. A floating-point
metric named `clicks` outside the inventories retained its application meaning.
The same three focused tests failed before the fix and passed afterward.
With the SDK and worker built, run from the repository root.

```sh
node --test --test-name-pattern='registered observation counts require u32|a floating-point observation count' \
  packages/javascript/test/registered-host.test.mjs consumer/javascript/tests/execution-failure.test.mjs
```

## 2026-12-03 — A review button becomes an editor during a click

On macOS arm64 the independent Node Consumer used the Rust worker to click a
review button. The handler committed a switch to a text field displaying
`awaiting confirmation`, then attempted a second commit after an await.
Before the fix the handler ran once and wrote twice. After the fix the task
failed with possible partial effects. A fresh read-only task found the text
field still displaying `awaiting confirmation`, with one click and one write.
[Worker regression](../../consumer/javascript/tests/registered-task.test.mjs)

The Bridge tests covered both button-to-field and field-to-button changes.
An action that ended after the first commit returned `ok`. An action that
attempted the second commit returned `uncertain` with `not_clickable` or
`not_editable` respectively. All three focused cases failed before the fix
and passed after it. With the SDK and worker built, run from the repository root.

```sh
node --test --test-name-pattern='rechecks the control role|a worker click that opens an editor' \
  packages/javascript/test/bridge.test.mjs consumer/javascript/tests/registered-task.test.mjs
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
fixture. [Independent Consumer test](../../consumer/javascript/tests/registered-task.test.mjs)

The same five focused cases failed before the fix and passed afterward.
Run from the repository root with the independent Consumer's worker built.

```sh
npm run build --prefix packages/javascript
node --test --test-name-pattern='a Promise from a control reader' \
  packages/javascript/test/registered-application.test.mjs \
  packages/javascript/test/dom.test.mjs consumer/javascript/tests/registered-task.test.mjs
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
