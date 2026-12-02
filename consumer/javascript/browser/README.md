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
npm ci --prefix packages/javascript --ignore-scripts
npm ci --prefix consumer/javascript --ignore-scripts
npm ci --prefix consumer/javascript/browser/offline --ignore-scripts
sh scripts/check.sh browser-wasm-build
```

The build writes `draft.html`, `queue.html` and `workflow.html` under
`target/browser-wasm/`. Open any one of these files in a browser with
WebAssembly JS Promise Integration (JSPI). Each file contains the SDK, the
Rust Wasm module and the pages it needs, including on first open offline.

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
[Workflow source](workflow/app.mjs) · [Queue declarations](queue/catalog.mjs)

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
the standalone file, exercises cancellation, stale replies and deadlines in
Node with JSPI (tested on Node 24.6.0) and runs the two native cases. It then
shuts down the relay and opens both standalone files with the cache and network
disabled. It compares the draft's reports and DOM with the native baseline.
On the queue it submits an undeclared draft task, then the two declared queue
tasks, and independently inspects the actual counter and display. It opens
the composite workflow, runs two consecutive transfers and a stalled display,
and counts actual input and click events in the isolated draft document.
All files are exercised with zero HTTP, WebSocket or sibling file requests.
[Browser acceptance records](../../../docs/acceptance/javascript.md)
