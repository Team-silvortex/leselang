# Documentation

These guides cover the [LeseLang 0.4.8 source baseline](../README.md#leselang).
Use the [upgrade guide](versioning.md#upgrade-from-047-to-048) to move an
existing application from 0.4.7. Earlier instructions cover
[0.4.6](versioning.md#upgrade-from-046-to-047),
[0.4.5](versioning.md#upgrade-from-045-to-046),
[0.4.4](versioning.md#upgrade-from-044-to-045),
[0.4.3](versioning.md#upgrade-from-043-to-044),
[0.4.2](versioning.md#upgrade-from-042-to-043),
[0.4.1](versioning.md#upgrade-from-041-to-042),
[0.4.0](versioning.md#upgrade-from-040-to-041),
[0.3.8](versioning.md#upgrade-from-038-to-040),
[0.3.7](versioning.md#upgrade-from-037-to-038),
[0.3.6](versioning.md#upgrade-from-036-to-037) and
[0.3.0](versioning.md#upgrade-from-030-to-036). Acceptance records
identify the platforms and revisions tested.
[Source revisions and artifact verification](versioning.md#development-snapshots) · [Acceptance records](acceptance/README.md)

## Start Here

[0.4.0 Developer Preview](preview-0.4.0.md) covers the source trial,
upgrade scope and what to check after a missing acknowledgement.

**[How to use Lese](using-lese.md) · [Lese 的正确打开方式](using-lese.zh-CN.md)**
Follow one review request from the user's intent to a verified result.
Try the success, refusal and lost-confirmation cases before choosing an SDK.

The [0.5.0 roadmap](roadmap-0.5.0.md) defines the tests for calling the
same task on two independently generated bindings and keeping a GUI task
within the original user's intent.

Use [project status](../STATUS.md) for current capability state, the
[tensor protocol](development-tensor.md) for evidence and scoring rules, and the
[development mainline](development-mainline.md) to check goal completion or find a ready task.

| Goal | Recommended route |
| --- | --- |
| Write and run LeseLang | [Language and CLI](language.md) → [examples](../examples) |
| Let an agent invoke a predefined task | [Interface v1, Rust and TypeScript source mapping](operation-interface.md) |
| Pass a verified result between independent applications | [Cross-host object handoff v1](cross-host-handoff.md), [offline tabs](../consumer/javascript/browser/README.md#run-the-workflow-in-independent-tabs) and [Rust to TypeScript](cross-host-handoff.md#native-rust-source) |
| Find live application objects and track restarts | [Host directory prototype](host-directory.md), [Node process demo](../consumer/javascript/agent/directory-demo.mjs) and [offline directory](../consumer/javascript/browser/README.md#discover-live-applications) (experimental) |
| Recover a result after the submitting application exits | [Query-only delegation](host-delegation.md) and [three-process demo](../consumer/javascript/agent/delegation-demo.mjs) (experimental) |
| Check a job after the executor commits and crashes | [Read-only restart](host-delegation.md#recover-after-an-executor-restart) and [process crash demo](../consumer/javascript/agent/delegation-restart-demo.mjs) (experimental) |
| Query a job after every application and the launcher exit | [Pair a fresh reader](host-delegation.md#recover-after-all-participants-exit) and [cold restart demo](../consumer/javascript/agent/delegation-cold-demo.mjs) (experimental, development checkout after 0.4.8) |
| Check a Rust executor's retained writes from JavaScript | [Compare Rust and Node executors](host-delegation.md#compare-rust-and-node-executors) with the same reader and failure cases (experimental) |
| Decide what a lost reply can prove when someone else reached the same goal | [Goal state and per-request evidence](recovery-proof.md) with a [shared fixture](../fixtures/discovery/delegation-v2.json) (experimental) |
| Withhold a verified receipt when the reader switches accounts | [Account pairing and delayed reads](account-pairing.md) (experimental, development checkout after 0.4.8) |
| Decide when a completed batch has enough evidence and trace each row to its request | [Batch observations and result sources](batch-evidence.md) (Node examples after 0.4.8) |
| Use a language SDK or implement a new binding | [Host SDKs and support by language](../packages/README.md) → [scalar host contract and optional stdio binding](operations-host-protocol.md) |
| Plan a scalar task | [Check each target's catalog capacity](scalar-catalog-capacity.md) → [compare nesting and helper expansion](scalar-source-shape.md) → [opt-in compiler limit diagnostics](operations-host-protocol.md#identify-compile-limits-before-dispatch) |
| Embed the compiler and VM in Rust | [Rust embedding](embedding.md) → [host protocol](host-protocol.md) for native objects |
| Measure the cost of two host Effects | [VM benchmarks](../benchmarks/README.md#two-effect-vm-sessions) → [session grants and allocations](../benchmarks/second-poll/grants.md) or [individual calls and batch percentiles](../benchmarks/second-poll/tails.md) |
| Expose a JS/TS application's objects | [JavaScript SDK](javascript-sdk.md) → [independent Node consumer](../consumer/README.md) or [Tauri host](typescript-host.md) |
| Give an agent typed application commands and verify their effects | [JS/TS application operations](application-operations.md) → [stock Consumer](../consumer/javascript/agent/operations.mjs) |
| Reduce repeated Node worker startup costs | [Opt in to sequential calls](application-operations.md#reuse-a-worker-for-sequential-tasks) → [first-call and sustained measurements](../benchmarks/worker-reuse/README.md) |
| Connect a C# application to the VM | [.NET host](dotnet-host.md) → [independent C# Consumer](../consumer/dotnet/) |
| Add an application-owned agent | [Agent entry](agent-entry.md) → [registered application host](registered-agent-host.md) → [JS sequential workflows](agent-workflows.md) → optional [model provider](model-provider.md) |
| Implement a GUI or CLI adapter | [Host protocol](host-protocol.md) → [catalog discovery](host-discovery.md) → [host semantics](host-semantics.md) → [reference hosts](../hosts/README.md) |
| Contribute to the repository | [Architecture](architecture.md) → [contributing](../CONTRIBUTING.md) → [check groups](../scripts/README.md) and [regression requirements](testing.md) |

## Catalogs And Agent Workflows

These references serve different layers:

| Guide | Contract |
| --- | --- |
| [Host protocol](host-protocol.md) | Objects, observation, action, identity and live authority |
| [Catalog discovery](host-discovery.md) | Versioned operation and type descriptions; no live grants |
| [Host semantics](host-semantics.md) | Finite tasks and report predicates; compatible v1 fixed results and opt-in v2 observed results |
| [Independent Rust catalog agent](agent-workflow.md) | A separate Consumer executable that discovers, generates, executes one task and verifies; no model call |
| [Application agent entry](agent-entry.md) | `AgentSession`, provider and application-host responsibilities |
| [Registered application agent host](registered-agent-host.md) | Reusable `createRegisteredAgentHost`, application connection, transport and independent observation checks |
| [Application DOM controls](dom-controls.md) | Optional shared text/button event handlers, scoped commits, completion and view disposal |
| [Dynamic application controls](dynamic-controls.md) | Fixed logical slots, explicit mount/replace/unmount and independent binding identity verification |
| [Node-owned agent and Rust worker](node-agent-host.md) | A live independent JS application using the public host and optional Node transport with a fresh real VM worker per task |
| [Standalone registered-object core](../hosts/registered/README.md) | Framework-free Rust library and worker, shared with the Tauri compatibility layer |
| [JavaScript/TypeScript semantic authoring](semantic-authoring.md) | Public declaration types and validated composition of application task catalogs |
| [Named string task inputs](named-task-inputs.md) | Opt-in v3 multi-parameter tasks, verified result bindings and versioned Node/Tauri execution |
| [Registered GUI task declarations](registered-tasks.md) | Reusable read, set-text and click sequences with explicit application verification |
| [Guarded submission and long-running jobs](guarded-jobs.md) | Machine-readable draft conflicts, single submission and read-only tracking after reopening a window |
| [JavaScript sequential workflows](agent-workflows.md) | `AgentWorkflowSession`, complete-plan admission, verified result bindings and [agent-selected final steps](agent-workflows.md#let-the-agent-choose-the-final-step) |
| [Session logging](session-logging.md) | Optional per-session agent and VM records, severity filtering, host-owned storage and [cross-host call tracing](host-directory.md#trace-calls-and-grants) in the development Consumer |
| [Verification diagnostics](verification-diagnostics.md) | Optional detailed verification, bounded failure reasons and unchanged stop/authority boundaries |
| [Execution failure reports](execution-reports.md) | Explicit report contract, typed host failure causes and terminal-failure rejection before success evidence |
| [Model provider](model-provider.md) | Natural-language task selection through an application-owned transport |
| [Shared fixtures](../fixtures/host-semantics/README.md) | Catalog bytes and generated source compared across Rust and JavaScript |

The Rust catalog-agent example and JavaScript workflow session are distinct
integration paths. They share catalog semantics and explicit verified execution;
the latter coordinates several ordinary host sessions from one admitted plan.

## Reference Hosts

| Host | Use it for |
| --- | --- |
| [AppKit](appkit-host.md) | Application-owned native macOS controls |
| [TypeScript through Tauri](typescript-host.md) | Registered JS objects, a Rust VM and a desktop WebView |
| [TypeScript task board](taskboard-host.md) | A second GUI sharing the same agent, with observed task status and one-time completion |
| [TypeScript article application](article-host.md) | A multi-input GUI using v3 named parameters and independently verified publication |
| [macOS Accessibility](macos-ax-host.md) | Explicitly scoped control of another application's window |

The [host source map](../hosts/README.md) identifies each independent workspace.
For Accessibility integration, continue with the relevant operation family:

- [Application and window selection](macos-ax-applications.md)
- [Control discovery and actions](macos-ax-controls.md)
- [Menus, checkboxes, lists and scrolling](macos-ax-widgets.md)
- [Explicit auxiliary-process grants](macos-ax-auxiliary-processes.md)
- [Host-driven observation waits](macos-ax-observation-wait.md)
- [Source-declared value waits](macos-ax-source-waits.md)
- [Source-declared checked, selection and scroll waits](macos-ax-state-waits.md)

## History And Provenance

[Acceptance records](acceptance/README.md) collect dated native desktop, Node and
agent checks with their original platform and evidence limits.
[Repository handoff](migration.md) records the product extraction and release
gates. The [provenance index](provenance/README.md) explains preserved source
references and the original snapshot scope. The [extraction baseline](provenance/extraction-baseline.md),
[runtime-core baseline](provenance/runtime-core-baseline.md),
[source checkpoint](provenance/source-checkpoint.json) and
[bootstrap verification](provenance/bootstrap-verification.json) are historical
evidence, not additional runtime dependencies.
