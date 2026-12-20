# Register JavaScript Objects For LeseLang

The independent [`@leselang/bridge`](../packages/javascript/package.json)
package lets a JavaScript or TypeScript application register the objects that
LeseLang may observe and operate. It exports browser-compatible ESM and TypeScript
declarations, with no runtime package dependencies. The package is currently a
private, repository-local integration; it has not been published to npm.

## When the application and host install the SDK separately

In the **0.3.6 release**, a registered application and its host must load
one shared SDK instance. With two installations, the application can report
`registered_application_detached` even when the package versions match.

In **0.3.7, 0.3.8, 0.4.0, 0.4.1, 0.4.2, 0.4.3, 0.4.4, 0.4.5, 0.4.6, 0.4.7 and 0.4.8**, the registered GUI connection
also works when a shell and an application load separate copies of the
same updated SDK in one JavaScript realm. The shell can pass an application
created by `createRegisteredApplication` or `createDynamicRegisteredApplication`
directly to `createRegisteredAgentHost`. Each connection still uses the
host's own Bridge, scope and authority. No application changes are required.

If attachment fails, check that the Bridge is still open and that both
packages contain the updated connection code. For a mixed deployment
with the 0.3.6 release, resolve both imports to one module. The
[two-copy checks](acceptance/javascript.md#2026-12-12--registered-applications-with-two-sdk-copies)
cover this GUI connection within one realm. They do not establish
interoperability for log subscriptions, scalar interruption records,
different windows or isolated workers.

## Application hosts

The same bridge serves the [real Tauri form](typescript-host.md) and the
[standalone JavaScript consumer](../consumer/javascript/package.json). The
consumer uses a Node.js process with its own application model, without a
WebView or a Tauri runtime. The Rust compiler and VM still execute LeseLang.
The package does not evaluate JavaScript supplied by an agent.

For application-owned task catalogs, the public
[`defineSemanticCatalog`](semantic-authoring.md) writer accepts readonly
TypeScript declarations, checks them against the real base catalog and returns
exact raw JSON. Plain JavaScript can use the same types through JSDoc/checkJs.

For an application-owned conversation entry, the same package exports
`AgentSession`, `createSemanticProvider`, `prepareSemanticCatalog` and a
provider/host contract. The shared offline provider compiles host-declared
tasks and the host independently verifies their declared report conditions.
See the
[in-app agent guide](agent-entry.md) for message-to-workflow planning, explicit
execution, verification and cancellation across sequential tasks.
The Tauri task carrier accepts no input, one exact named string, or opt-in
[v3 named string inputs](named-task-inputs.md), and returns any existing scalar
result type. Its raw report preserves full `u64`
values; the in-app host checks declared predicates and fresh observations.
The Node reference below retains its existing Boolean publication contract.
The additional [Node-owned agent](node-agent-host.md) uses the public registered
host and the optional `@leselang/bridge/node` transport with typed task reports,
verified-result bindings and a fresh Rust worker for each task while retaining
its JavaScript model across submissions. The Node entry uses built-in process
APIs; the browser root entry remains independent of them.

For registered applications, [`createRegisteredAgentHost`](registered-agent-host.md)
now provides the common host implementation: catalog and source admission,
per-execution bridges, cancellation fencing and independent before/current
observations. [`createRegisteredApplication`](registered-agent-host.md#declare-the-application-controls)
builds its application connection from a static map of `read`, `click` and
`setText` handlers, including exclusive attachment, cleanup and fresh state
observations. An application supplies those handlers and a trusted transport;
it need not copy the Tauri reference's evidence and lifetime code. The original
`AgentHost` and `Bridge` interfaces remain available for other host contracts.

The optional [`createDynamicRegisteredApplication`](dynamic-controls.md) adds
explicit mount, replacement and unmount for fixed logical names. Its structural
revision lets the registered host detect same-value replacement independently
of observation values; static connections keep their original API.

For application-owned DOM controls, the optional
[`@leselang/bridge/dom` entry](dom-controls.md) supplies text and button bindings
that route manual and agent events through the same declared handlers. It handles
per-invocation completion and lifecycle fencing while the application retains its
own readers, business rules and semantic verification.

## Embed the registered runtime in a web page

For a separate application, build the SDK package and the Wasm module from
the same [pinned project revision](../README.md#leselang). From its root:

```sh
npm ci --prefix packages/javascript --ignore-scripts
npm run build --prefix packages/javascript
rustup target add --toolchain 1.98.0 wasm32-unknown-unknown
cargo build --locked --release --target wasm32-unknown-unknown --target-dir target --manifest-path hosts/wasm/Cargo.toml
npm pack ./packages/javascript --ignore-scripts --pack-destination target
```

Install the tarball from `target/` in the application and
serve `target/wasm32-unknown-unknown/release/leselang_registered_wasm.wasm`
as a static asset. Record the Git revision and artifact digests with the
application's dependency lock. The project baseline is 0.4.8 for this release.
Verify the installed package version separately.
This release uses `@leselang/bridge@0.4.8`.

Use `build-manifest.mjs create --wasm … --bridge …` to inventory the
deployed pair and `verify` at installation. [Artifact verification](versioning.md#identify-the-actual-build)

Import `createWasmTransport` from the optional `@leselang/bridge/wasm` entry.
Supply a compiled `hosts/wasm` module and a `SemanticDescription`. Write the
tasks with `defineRegisteredTask` and register the corresponding DOM controls
with `createRegisteredApplication`. The SDK validates the declarations against
the module's own operation signatures. A single transport serves all tasks in
that application's catalog.

```js
import { AgentSession, createRegisteredAgentHost, createSemanticProvider } from "@leselang/bridge";
import { createWasmTransport } from "@leselang/bridge/wasm";

// wasmBytes, application and semantics are supplied by the embedding page.
const module = await WebAssembly.compile(wasmBytes);
const host = createRegisteredAgentHost({
  window: "ticket-desk", epoch: crypto.randomUUID(), application,
  transport: createWasmTransport(module, { semantics }),
  executionReports: "v1",
  observations: { before: "objects_before", after: "objects_after" },
});
const agent = new AgentSession({ host, provider: createSemanticProvider() });
const result = await agent.submit("task inspect_queue");
```

The host passes the selected task ID, arguments and generated source to the
transport. It checks the plan against the same catalog before creating a fresh
Wasm instance. JSPI lets Rust wait for the scoped DOM reply while retaining
the pending Effect and Fuel. Each page owns its UI, registered handlers and
application state. For example, the [queue declarations](../consumer/javascript/browser/queue/catalog.mjs)
return an integer for an advance and a string for a read. The [standalone build](../consumer/javascript/browser/README.md)
produces both standalone pages and a [two-page workflow](../consumer/javascript/browser/README.md#call-a-ticket-and-save-it-in-the-other-page)
that passes a verified ticket into the draft editor.

For separate application instances, the 0.4.8 SDK provides
[`createHandoffReceiver`, `readObjectReference` and `readHandoff`](cross-host-handoff.md#reference-implementation).
The [independent tabs](../consumer/javascript/browser/README.md#run-the-workflow-in-independent-tabs)
use these helpers to bind a verified string to a particular visit and edit
revision. The applications supply their own local grants and peer pairing.

When the Wasm transport detects cancellation, expiry or a failed dispatch, it
calls the active run's `onInterrupted` hook before waiting for the VM to
return. The registered host uses this hook to close pending controls' commit
gates. Closing the endpoint after the title edit preserves the edited title.
A save handler that has already committed leaves one save in the model.

## Register An Application Adapter

Import the public package entry in either JavaScript or TypeScript:

```js
import { Bridge } from "@leselang/bridge";

const bridge = new Bridge({
  window: "node-main",
  epoch: crypto.randomUUID(),
  session: crypto.randomUUID(),
});
let count = 0;

bridge.register("increment", {
  read() {
    return {
      role: "button", title: "Increment", value: String(count),
      enabled: true, editable: false, clicks: count,
    };
  },
  async click(context) {
    await Promise.resolve();
    context.commit(() => { count += 1; });
  },
});
```

The application's transport delivers each decoded request to
`await bridge.handle(request)` and returns its reply to the same Rust session.
Registration alone does not start a VM, poll for tasks or install a scheduler.
`window` is a transport endpoint label in this protocol; a Node endpoint does
not need a graphical window. The Tauri transport separately restricts its
endpoint to the bundled `main` WebView.

An adapter implements `read()` and, when supported, `click(context)` or
`setText(text, context)`. The current control vocabulary provides
`gui.list`, `gui.find`, `gui.observe`, `gui.set_text` and `gui.click`, with
`button` and `text_field` snapshots. Applications choose their own names and
behavior within that vocabulary. This version does not infer arbitrary method
signatures from JavaScript objects.

`read()` must be side-effect free and return the current scalar state. Each
mutation made through an asynchronous adapter must enter the synchronous
`context.commit` gate after its last await. This rechecks the current lifetime,
grant, object generation, observation revision and deadline. A Promise returned
from the commit callback is invalid; place asynchronous preparation outside it.

Return the Promise for the whole action from `click` or `setText`. A synchronous
return or throw ends the handler's ability to commit immediately. For a returned
Promise, that ability ends when the Bridge observes fulfillment or rejection.
A detached microtask cannot keep a synchronous handler open. Work committed
before a later error remains visible to independent readback.

An action may disable its own control, make it read-only, or change its role
inside a successful commit. The Bridge checks the current role and flags before
invocation and before each mutation. For example, a click can turn a button
into a text field. If its handler attempts another commit, the Bridge returns
`uncertain` with `not_clickable` and preserves the text field. A handler that
finishes after the role change can settle successfully. Settlement still checks
authority, cancellation, deadline, object identity and the captured revision.
External disabling outside the commit changes the revision and remains stale. The
[task board reference](taskboard-host.md) exercises this completion lifecycle.

Call `bridge.changed(name)` when an external application change or dependency
must invalidate an earlier observation, including A → B → A changes. For example,
changing a draft also invalidates a publish control whose action depends on
that draft. Use `replace(name, adapter)` for a new object instance, and
`unregister(name)` when an instance is removed. Do not silently redirect a
registered adapter to a different DOM node or application object.

When using `createRegisteredApplication`, call `context.changed(...names)`
inside that action's synchronous `context.commit` to notify dependencies.
The notification is bound to the captured execution, including after an await.
Use `application.changed(...names)` for manual application events affecting the
currently attached execution. The helper's readers must still check the real
model and control instances; the helper does not provide DOM discovery or
automatic dependency tracking.

These are contracts for trusted application code. The bridge cannot stop an
adapter that bypasses `context.commit`, undo network requests, or preempt
arbitrary JavaScript computation. `context.signal` supports application work
that cooperates with cancellation. Existing side effects survive cancellation
and errors; the bridge never retries an uncertain action.

If the application calls `bridge.revoke()` while an invoked action is waiting,
the reply carries `status: "uncertain"` and `error: "revoked"`. A later
`context.commit` is refused. An earlier commit still counts, so an agent
needs independent readback to establish the result. If the action deadline
has already elapsed when the application revokes, the cause is `deadline`.

## Generic Rust Execution And Object Lifetimes

`leselang_tauri_host::run_registered(transport, scope, source, text)` provides
the portable execution entry. It is available with `--no-default-features`,
without linking the desktop Tauri runtime. It uses `main(text: string)`, the
existing typed compiler, local object owners, 10,000 initial Fuel and an explicit
`poll → authorize → dispatch → pump → accept` loop.

The registered inventory has at most 64 unique ASCII names of 1–64 characters
(`A–Z`, `a–z`, digits, `_`, `-`). Initialization establishes stable local slots
for that session. Reordering the same inventory is allowed; adding or removing
names requires a new session. A changed inventory retires the current bridge
when an explicit `gui.list` observes it; there is no background inventory
monitor. The frozen name-to-slot mapping never assigns an old reference to a
different object, and finding a name outside it fails. A same-name
replacement requires a fresh `gui.find` and a higher generation; previous
references remain invalid.

The generic report identifies `javascript.registered`, returns the Boolean
program result, Effect count, remaining Fuel and `objects_before` /
`objects_after` snapshots. It does not add a `verified` field or interpret the
application's business postcondition. The calling host must perform those
checks. Initialization and final snapshot reads are extra host queries outside
the reported VM Effects and Fuel. JavaScript work itself is not metered by
LeseLang Fuel.

The original Tauri form entry and `tauri.typescript` report remain available.
That wrapper still requires its three named controls and verifies its specific
Save postcondition. Generic Rust and TypeScript planners use explicit semantic
task declarations; they do not infer a task from a custom inventory's signatures.
`describe_registered()` exposes the shared operation signatures under the
`javascript.registered` profile without opening a session or launching Node.

## Run The Independent JavaScript Consumer

From the repository root, using Node.js 24 and the pinned Rust toolchain:

```sh
npm ci --prefix packages/javascript --ignore-scripts
npm test --prefix packages/javascript
npm ci --prefix consumer/javascript --ignore-scripts
cargo fetch --manifest-path hosts/tauri/Cargo.toml --locked
cargo fetch --manifest-path hosts/registered/Cargo.toml --locked
cargo fetch --manifest-path consumer/Cargo.toml --locked
sh scripts/check.sh node-consumer
```

The reference child-process transport currently targets Linux and macOS and
uses the operating system's random source for per-request challenges. Its
offline catalog can be read with `target/lean/examples/node_host --describe`;
this does not start the JavaScript application.
The Node carrier also accepts `--run FILE --text VALUE`, admitting at most
16 KiB of UTF-8 source before starting its child. Omitting `--run` preserves
the original reference program.
The explicit ignored Rust tests launch controlled Node fixtures to check early
and pre-sent future replies and a child that stalls without reading its input.
Ordinary Rust tests remain usable without Node installed.

The SDK tests exercise the installed package surface, including a packed
artifact imported by an external JavaScript/TypeScript consumer. The standalone
application imports only that public entry. Its Rust driver launches the fixed
consumer program with literal arguments and transports JSON over bounded
standard-input/output records. It does not execute task text as JavaScript or
interpolate it into LeseLang source. This carrier adds its own envelope and a
fresh random challenge for each exchange, so a pre-sent future reply cannot
become valid merely because the reader thread is scheduled late. The inner SDK
transport protocol remains version 1. Writes, reads and child lifetime are
bounded; a missing or invalid reply retires the transport without replay and
kills/reaps its direct Node child. This is not a descendant-process supervisor.
The challenge correlates one exchange; it is not a permission grant. This
reference carrier's JSON record limit is 32 KiB including LF, its per-exchange
deadline is five seconds, and its final report limit is 128 KiB. Its fixed
application emits bounded diagnostic state to stderr separately from replies.

The application registers `draft`, `publish`, `status`, `reset` and `unrelated`.
The LeseLang program changes the draft, invokes its asynchronous publish handler
and makes fresh observations. The caller verifies the published value, callback
count and unchanged unrelated controls. A separate failure mode commits the
publish operation and then throws; its state evidence preserves that mutation,
and the process fails without retrying the operation.

The same Consumer also declares its own `publish_article` semantic task in
[`semantic-contract.mjs`](../consumer/javascript/semantic-contract.mjs).
The public `createSemanticProvider` and `AgentSession` generate a program from
`task publish_article:...`, execute that exact source through the Rust carrier,
and verify the actual report. This uses the application's five custom controls,
without importing the Tauri form planner or source. Tests cover literal input
isolation, an undeclared task, committed failure without retry and a report
that passes Rust's reference check but fails the application's stronger
declared status condition.

The Node Consumer covers model and cross-process behavior. For DOM changes,
run the [ordinary browser Consumer](../consumer/javascript/browser/README.md)
and keep the [native Tauri acceptance](typescript-host.md#bounds-and-verification)
for WebView-specific behavior.

## Recorded Acceptance

The dated evidence is preserved in [Standalone JavaScript Consumer](acceptance/javascript.md#standalone-javascript-consumer).
