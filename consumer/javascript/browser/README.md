# Offline browser applications

The draft editor and ticket queue use the same `AgentSession`, offline
semantic provider and registered host. Their catalogs supply the task names,
input and result types, GUI steps and verification predicates. Each application
registers its own DOM controls. Reloading a page resets its state.

## Open the standalone file offline

From the repository root, install the target and fetch the build dependencies
once. Subsequent builds need only the final command.

```sh
rustup target add --toolchain 1.98.0 wasm32-unknown-unknown
cargo fetch --manifest-path hosts/wasm/Cargo.toml --locked
cargo fetch --manifest-path consumer/Cargo.toml --locked
npm ci --prefix packages/javascript --ignore-scripts
npm ci --prefix consumer/javascript --ignore-scripts
npm ci --prefix consumer/javascript/browser/offline --ignore-scripts
sh scripts/check.sh browser-wasm-build
```

The build writes five offline examples under `target/browser-wasm/`. Open them in a
browser with WebAssembly JS Promise Integration (JSPI). The draft, queue,
embedded workflow and live directory each fit in a single file. The independent-tab
launcher opens the adjacent `queue.html` and `draft.html`. Keep these two
files beside `tab-workflow.html` when copying the example. All five work
on first open offline.

In the draft editor, submit `task save_draft:Review notes`. Inspect the generated
Lese program, the returned title and the save count. To exercise failure after
the write, append `?scenario=verification-failure` to the file URL, reload and
submit again. The save count reaches one, the receipt stays `pending` and
the verifier identifies the failed `save_acknowledged` predicate.

In the ticket queue, submit `task advance_queue`, then `task inspect_queue`
without reloading. The first task clicks the call button, returns the integer
`1` and verifies the count and display. The second reads the string `A001`
and verifies that both the count and display stayed the same. To simulate
a stalled display, append `?scenario=verification-failure` to the queue URL.
A call still increments the count, but the screen shows `A000`. Inspection
after the failed verification reads that actual number.

The [shared form](agent-form.mjs) passes an application's declarations to
`createWasmTransport(module, { semantics })`. The SDK attaches them to the
real operation catalog exported by Wasm. Compare the [queue declarations](queue/catalog.mjs)
and [draft declarations](catalog.mjs), or see the [public embedding API](../../../docs/javascript-sdk.md#embed-the-registered-runtime-in-a-web-page).

## Discover live applications

Open `target/browser-wasm/directory.html`. The [directory](../../../docs/host-directory.md)
starts with a catalog and an editor. Each card contains an independent,
sandboxed application document with its own Wasm VM.

1. Click **＋ 状态服务** to add the missing service. Approve **授权读取**
   on the catalog and service and **授权保存** on the editor.
2. Click **准备交接** to pin the three addresses. Restart the editor
   (**重启**), then click **执行一次**. The old route stops before its
   first request. The replacement editor still shows zero saves.
3. Approve the new editor, prepare again and run once. The editor shows
   `document-7`, one save and `confirmed`. Expand **查看对象引用与执行结果**
   to inspect all three addresses and the verified results.
4. Add another service. Use **选用** to choose between identical roles.
   Switching the selection invalidates a pending plan even if you switch
   back. **退出** removes just that instance. Typing in the editor ends its
   remote session while leaving the local draft available.
5. Change the title yourself. Click **交给助手保存并核对** inside that
   editor to finish just this draft. The editor saves the title you typed
   and checks the result. The original route stays disconnected. Edit the
   title and return to the saved text, then hand it back again. The editor
   confirms the saved copy without incrementing its count. If a previous
   save lacks confirmation, the assistant stops. You can keep editing.
   A title longer than 4,096 UTF-8 bytes stays intact. The assistant
   makes no submission and the manual save button remains available.
   After a confirmed manual save, you can shorten the title and hand
   back the new edit without deleting the old record.

Click **在新窗口追踪调用 ↗** or open `directory.html?trace=1` to start
a separate directory with tracing enabled. Approve its fresh instances.
**调用追踪** shows the caller, per-step destination, grant labels and
accepted Effect counts. **查看事件元数据** shows up to 256 recent local
records. **清空记录** clears this view without changing any grant or
application state. This view contains only [call metadata](../../../docs/host-directory.md#trace-calls-and-grants).
**停止接收** means the caller stopped waiting. **未收到回执** means
the adapter ended without an outcome. **已丢弃迟到回执** means a reply
arrived after cancellation. Check the saved value in the application.
The separate execution report can include application values.
Both an opted-in page and a caller subscription are needed for VM records.

## Pair a native catalog with a browser editor

Use the [build prerequisites](#open-the-standalone-file-offline), Node
with JSPI and Chrome or Chromium. From the repository root, run the full
check once. The second command repeats just the mixed directory cases.

```sh
cargo fetch --manifest-path hosts/registered/Cargo.toml --locked
sh scripts/check.sh browser-wasm
node --test --test-reporter=tap consumer/javascript/browser/directory/mixed.test.mjs
```

The [test launcher](directory/mixed.test.mjs) starts an independent Rust
selection owner and a Node status service. It opens a one-use invitation
in an isolated Chrome profile. **加入本机目录** pairs one editor document.
The launcher selects the three instances and grants the two reads and
one save separately. The expected result is one saved `document-7`
after 2, 2 and 10 accepted Effects. **断开** ends the pairing and keeps
the draft visible. Reloading shows the invitation has been used. A new document needs
a new invitation, selection and grant.

The enclosing page can contact only its own loopback server. The sandboxed
editor runs the embedded Wasm module with `connect-src 'none'`. Both
`directory-pair*.html` files are launcher templates. Only the acceptance
variant can pause an Effect or a verification reply for [interruption checks](../../../docs/host-directory.md#one-directory-across-runtimes).
The same [local handback](../../../docs/host-directory.md#hand-back-only-the-remaining-work)
is available after typing in a paired editor. The saved copy belongs to this
live page. Closing or reloading it loses the in-memory draft.

To repeat the [owner restart check](../../../docs/host-directory.md#read-a-trace-after-the-caller-leaves)
after the build, run the following from the repository root.

```sh
node --test --test-reporter=tap --test-name-pattern='grant owner restarts' consumer/javascript/browser/directory/mixed.test.mjs
```

The driver leaves the old documents open in Chrome while replacing the
Node process that owns the grants. Each process checks a missing reply, a
late reply and a fresh verified save in three separate editors. The test
reads the controls again after the replacement finishes. It repeats with
logging disabled, at debug level, with a throwing subscriber and with a full
log queue. Each document should retain one edit and one save.

## Call a ticket and save it in the other page

Open `target/browser-wasm/workflow.html` and click **叫号并保存**. The queue
shows `A001` and the draft editor shows one confirmed save with that title.
Click again to advance both pages to `A002`. Expand **工作流执行报告** to
inspect each step's program, literal arguments and Rust report.

Select **模拟显示屏停滞** to open a fresh run with the queue's stalled-display
fixture. After one click the queue counts one call, the screen stays at
`A000`, and the workflow reports the failed `display_matches_call` predicate.
Both draft title fields stay empty and its save count stays at zero.

The launcher contains the complete queue and draft documents in separate
sandboxed frames. Each owns its registered controls, Wasm runs and verifier.
One `AgentWorkflowSession` in the parent discovers both catalogs through
paired message ports. The queue's `call_ticket` task clicks and observes the
screen in the same Lese run, verifies that the count increased once and
matches the display against the call record. A verified-result binding
passes its exact returned string as `save_draft.title`. A failed queue step
keeps the committed call and ends the workflow before the draft executes.
Closing or reloading a participating document retires its port.
[Shared workflow source](workflow/ticket-workflow.mjs) · [Queue declarations](queue/catalog.mjs)

## Run the workflow in independent tabs

1. Open the local file `target/browser-wasm/tab-workflow.html`. Click
   **打开叫号台**, then **允许此任务** in the queue tab. This grants
   `call_ticket` for that document.
2. Return to the launcher, click **打开草稿页**, and choose **允许此任务**
   in the draft tab to grant `save_draft`. Either page can decline the
   invitation or revoke a grant. The launcher enables **叫号并保存** once
   both pages have granted their task.
3. Click **叫号并保存** in the launcher. Inspect the queue's display, the
   draft's saved title and receipt, and the launcher's **工作流执行报告**.
   Another submission uses the same two grants and advances the queue again.

The report's `handoff` shows the source display, destination title, both
visits, revisions and a fresh attempt ID. The [launcher](tabs/transfer.mjs)
reserves the destination before calling the next number. The [draft asks
the queue directly](workflow/ticket-handoff.mjs) to confirm that number on
a separate channel before it writes. The [v1 contract](../../../docs/cross-host-handoff.md)
describes how to implement this exchange with other transports.

Try typing a title manually before the next submission. The editor refuses
the reservation and the queue stays put. Click **保存草稿** yourself to finish
the edit before starting a new workflow. Editing during a transfer invalidates
that transfer even when you restore the same text.

Each invitation opens a fresh top-level tab. The two pages have 20 seconds to
pair. Once the grant button is enabled, the user can take as long as needed
to decide while both documents remain open. The granted document exposes
one task from its catalog through a private message port. A refresh, close
or revocation retires that port and stops an active workflow. A queue call
that already advanced stays advanced. If the draft saved before its reply
was lost, the report records possible partial effects. To resume, use the
launcher to invite a fresh document, approve there, and submit a new
workflow. The surviving tab keeps its grant and state. [Tab launcher](tabs/app.mjs)

## Pair a native Rust queue with the editor

After the [build above](#open-the-standalone-file-offline), run the following
command from the repository root with Node 24.6.0. The flag grants the
launcher permission to call one ticket in a new, in-memory Rust process.

```sh
node consumer/javascript/browser/native/server.mjs --allow-queue
```

Open the printed one-use localhost URL in a JSPI-capable browser. Keep the URL
private. The launcher fills in the pairing details in `native-draft.html`, so
open the URL directly. Loading the page leaves the queue idle.

1. Click **允许叫号并保存一次** to authorize this editor. The process advances
   the queue and reads its display through the native Lese VM. The page checks
   the result with the source before letting its Wasm VM edit the title.
2. Check **已保存标题** for `A001`, **保存次数** for `1` and **保存回执** for
   `confirmed`. Expand **执行报告** to see the two object references and the
   Effect counts for the queue and editor. The queue runs without a desktop
   window. Only the draft has a browser UI in this example.
3. Stop the launcher with Ctrl+C. To try another transfer, start a fresh
   process and grant a new invitation. A reload cannot reuse the first URL.
   Try editing the title before granting the transfer. A dirty draft blocks
   the reservation before the queue acts.

The [local relay](native/server.mjs) listens only on IPv4 loopback. This
separate entry allows same-origin requests. The four offline examples retain
their network restrictions. [Contract and trust boundaries](../../../docs/cross-host-handoff.md#native-rust-source)

## Run the page with a native worker

From the repository root, with the Rust and npm dependencies installed as in
the [testing guide](../../../docs/testing.md), run:

```sh
npm run build --prefix packages/javascript
cargo build --locked --offline --profile lean --target-dir target --manifest-path hosts/registered/Cargo.toml --bin leselang-agent-worker
node consumer/javascript/browser/server.mjs
```

Open the printed loopback URL in a browser. Enter `task save_draft:Review notes`
in the agent form and submit it. Inspect the generated Lese program, saved
title and save count. The deterministic command provider uses the discovered
task declaration and passes the title as input. No model credentials are needed.
Stop the server with Ctrl+C.

Open the same URL with `?scenario=verification-failure` to exercise a failure
after a write. Submit the same command. The page saves the title once and
leaves its acknowledgement pending. The declared postcondition requires
confirmation, so the agent reports failed verification. The saved title and
count remain available for independent inspection.

## Where the work runs

1. The runtime describes its registered operations. The application adds its
   task declarations and the page's provider generates Lese from that catalog.
2. The registered host takes an initial observation. Both runtimes admit the
   same plan and use the Rust compiler and VM to drive its Effects.
3. With the worker, the loopback relay streams requests to the page. In the
   standalone file, a fresh Wasm instance for each run suspends at the host
   exchange until the SDK replies. Both use the same scoped DOM bridge and
   return the original Rust report as JSON text. The VM retains its pending
   Effect, permissions and remaining Fuel across an exchange.
4. The registered host checks the report against the task predicates and
   checks successful evidence against fresh observations of the application.
   The browser acceptance runner separately reads the rendered page.

The relay binds to IPv4 loopback and accepts one active execution at a time.
Closing the page's streaming connection cancels that run. This example
controls registered elements in its own document.

## Reproduce the browser acceptance

Use a locally installed Chrome or Chromium. Set `CHROME_BIN` to its
executable when it is outside the default search locations.

```sh
sh scripts/check.sh browser-consumer
sh scripts/check.sh browser-wasm
```

The first check exercises the HTTP relay and native worker. The second builds
the offline pages, exercises cancellation, stale replies and deadlines in
Node with JSPI (tested on Node 24.6.0) and runs the two native cases. It then
shuts down the relay and opens both standalone files with the cache and network
disabled. It compares the draft's reports and DOM with the native baseline.
On the queue it submits an undeclared draft task, then the two declared queue
tasks, and independently inspects the actual counter and display. It opens
the composite workflow, runs two consecutive transfers and a stalled display,
and counts actual input and click events in the isolated draft document.
The [directory check](directory/acceptance.mjs) adds and replaces applications,
changes the selected instance, reloads a service and types in the editor.
It compares the original cancellation and the separately approved local
save with directory tracing off and on.
The independent-tab test then grants each page in its own top-level browsing
context, interrupts pending saves with a real refresh or close, and checks
the replacement documents for input events and save clicks. The
[handoff cases](../../../fixtures/handoff/v1.json) also interrupt the request
or reply and compare the outcome with actual queue calls and draft saves. The launcher
opens only its local sibling applications. All offline tests disable networking.
Finally, the [Rust-to-browser cases](native/acceptance.mjs) use a fresh loopback
invitation and child process for each run. They repeat the shared interruptions
and cover a source exit, a reload and revocation during the source call.
[Browser acceptance records](../../../docs/acceptance/javascript.md)
