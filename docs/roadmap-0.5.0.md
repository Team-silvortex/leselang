# LeseLang 0.5.0 roadmap

**0.5.0 focuses on performance and reliability of the paths that already
ship.** Start from [0.4.9](versioning.md#upgrade-from-048-to-049). For each
change, show where time went, what improved and what the host actually kept
when a call stopped. Keep the current defaults and the host's authority
over decisions, writes and recovery.

## Performance and reliability before 0.5.0

The first three checks have local evidence on macOS arm64. The
[worker comparison and interruption replay](acceptance/agents.md#2026-12-20--bounded-local-worker-output)
found a repeatable gain for sequential calls. Waiting for readiness still
accounts for most of the profiled first call. The remaining check needs
one clean candidate and its exact artifacts.

1. **Establish the comparison.** The [0.4.9 inventory baseline](acceptance/agents.md#2026-12-20--inventory-baseline-for-050)
   measures an in-process Rust call and a Node call to a real worker.
   Compare within each path. Separate first calls, sustained calls,
   repeated programs and alternating tasks. Keep the slow runs.
2. **Improve a measured cost.** The largest interval in the profiled
   Node replay was launch to readiness. Separate synchronous launch
   from the wait for the first response. Compare the original and
   changed builds under the same workload, reverse their order and repeat.
   Report paired changes, p50 and p95 for complete calls as well as the
   affected phase. Confirm the gain with profiling off. Investigate a
   repeatable regression before accepting a change. A switch to opt-in
   worker reuse would change the comparison.
3. **Interrupt the same work.** Check Fuel, Effect order, the caller's
   result and the independent ledger together. On denial or interruption
   before commit expect zero writes. After commit, a lost reply leaves
   one write and no confirmed success. Exercise cancellation, revocation,
   worker exit, a return visit and a login change at controlled boundaries.
   A new session must obtain its own grant. Check the [recovery proof](recovery-proof.md)
   before attributing an observed result to an attempt. Never replay a
   write merely to obtain its receipt.
4. **Qualify one candidate.** Repeat the [installed checks](#5-qualify-the-release-candidate)
   with the exact candidate artifacts. Include the [shared Consumer cases](testing.md),
   the existing Node and Wasm workflows, and callers from 0.4.0 and 0.4.9.
   Record skipped platforms, outstanding failures and build identities.

Extending discovery to new transports, adding a binding or adopting a
new runtime architecture can wait. The [cross-application trials](development-mainline.md#cross-application-trials)
remain separate experiments. Existing cross-application behavior stays
in the regression suite.

## Project layout and the 0.5.0 GitHub page

During the performance and reliability work, keep [one route into the
examples](../examples/README.md). Give each task one maintained implementation
per host. Keep failure variants in tests, measurements in the
[benchmark archive](../benchmarks/README.md) and historical outcomes in the
[acceptance records](acceptance/README.md). Check links and rerun the same
commands when moving sources.

After candidate qualification, redesign the GitHub landing page around a
single verified interaction. Keep the pulsar identity and show the grant,
the action and the independent readback together. Use the same example and
version in English and Chinese. A reader should be able to run it, choose a
host and see which paths are experimental without reading the release history.

Use the qualified build for any screenshots and performance claims. Link to
the measured workloads, compatibility results and release notes. Check both
READMEs at narrow widths and in light and dark themes, then align the repository
description, topics and social preview with the released scope.

## Portable task results

The original five portability goals passed on the [0.4.3 codebase](versioning.md#upgrade-from-042-to-043).
The [TypeScript binding](acceptance/agents.md#2026-12-13--shared-interface-cases-and-typescript-binding)
and [Rust binding](acceptance/agents.md#2026-12-13--independent-rust-source-mapping)
passed the shared cases independently. The [paired trial](acceptance/agents.md#2026-12-13--one-offline-caller-on-two-inventory-hosts)
then exercised both endpoints with the same caller. The [review board trial](acceptance/agents.md#2026-12-13--generated-review-tasks-across-visits)
checked a generated task across visits. The [qualification trial](acceptance/portable-tasks.md)
used the clean 0.4.3 tag. The [0.4.4 release](acceptance/README.md#2026-12-13--leselang-044-source-release)
repeated the installed task checks with compiled program reuse. The
[0.4.5 release](acceptance/README.md#2026-12-13--leselang-045-source-release)
repeated them after changes to worker scheduling and JSON framing. The
[0.4.6 release](acceptance/README.md#2026-12-13--leselang-046-source-release)
tested the same interruption cases through both the full signal path and
the smaller context used by generated methods. The
[0.4.7 release](acceptance/README.md#2026-12-13--leselang-047-source-release)
adds an optional [handoff](cross-host-handoff.md) between two independently
authorized applications and repeats the installed checks with prepared tasks.
The [0.4.8 release](acceptance/README.md#2026-12-20--leselang-048-source-release)
pairs a native Rust queue with a TypeScript editor. Its independent
Consumers also exercise [live discovery](host-directory.md) and
[query-only delegation](host-delegation.md). These experiments leave
the public workflow and worker contracts intact.
The [0.4.9 release](acceptance/README.md#2026-12-20--leselang-049-source-release)
tests a fresh login after all processes exit, changing accounts during
delivery and [attributing a result to several requests](batch-evidence.md).
These are experimental Consumer examples.

## The application contract

An application declares which methods it offers and how they compose into
tasks. A build tool reads those declarations and produces a portable
[interface](operation-interface.md), native bindings and a discoverable
task catalog. At runtime, a caller selects a task and supplies data.

```js
const task = agent.discover().tasks.find(t => t.id === "reserve_stock");
const outcome = await agent.invoke(task.id, { item: "Spare parts" });
```

The caller decides what to do. The host supplies the object, current grants,
commit checks and evidence. The VM meters the program and hands off every
Effect through `poll → authorize → dispatch → accept`. A task catalog can
describe required capabilities without giving the caller any permission.
The caller needs no generated source, native handler or private receipt.

The first five [ordered goals](../project/status/milestones.json) below
describe the behavior and measurements to preserve during optimization.

## 1. Define the shared interface cases

The [shared cases](../fixtures/application-operations/interface-v1.json)
define hand-reviewed inputs and expected decisions. Keep shared catalog
goldens in [the host semantics fixtures](../fixtures/host-semantics/README.md).
Use the [inventory declarations](../consumer/javascript/agent/stock.mts) as a
worked example. Derive the expected values from the contract independently
of the generator being tested.

- Cover the zero-input `read_stock` and the two-step `reserve_stock`. Add a
  two-input case with different source and map orders. A binding must preserve
  native parameter positions. Map order cannot change the meaning of a call.
- Compare task IDs, declaration and step order, named inputs, final type,
  read/write classification and capabilities in first-use order. Keep
  summaries visible and private methods out of the catalog.
- Include raw JSON with duplicate keys, unknown versions, invalid names,
  UTF-8 boundary cases, missing or repeated steps and incompatible types.
  Reject invalid declarations before discovery or dispatch. Check mismatched
  binding signatures and capabilities before entering a handler.

The [TypeScript acceptance](acceptance/agents.md#2026-12-13--shared-interface-cases-and-typescript-binding)
records the first binding. For each binding, run generation and drift checks on the actual
source. Exercise checked artifacts from a packed SDK without the development
mapper installed. A stale artifact must fail without rewriting the files.
The [schema](schemas/lese-interface-v1.schema.json) covers structure.
The shared cases also cover semantic rules that the schema cannot express.

## 2. Generate Rust bindings from an independent implementation

The [Rust SDK](../packages/rust/README.md) maps explicit methods on the
[inventory ledger](../consumer/examples/mapped_inventory/stock.rs).
Its attribute macro generates the description, catalog and binding calls
without evaluating application methods or reading Node output. Unsupported
signatures produce compiler diagnostics. Source parsing stays outside the VM.

The independent [Consumer](../consumer/tests/interface_mapping.rs) runs with
Node absent. It checks the shared catalogs and uses the public
[Rust embedding API](embedding.md) to verify a read and a reservation
against the ledger, preserving a ticket above JavaScript's safe integer
range. The existing manual host API remains available.

Both adapters depend on the shared contract. Requiring one adapter at
runtime to translate the other's output would defeat this test.

## 3. Switch hosts without changing the caller

The [offline caller](../consumer/javascript/agent/direct-tasks.mjs)
discovers a task on both real endpoints. Only the launch command changes.
The [paired test](../consumer/javascript/tests/direct-task-parity.test.mjs)
compares the two observations and checks them against the
[expected outcomes](../fixtures/application-operations/direct-task-outcomes.json).
A missing endpoint or missing reply fails the run. [Reproduce the comparison](operation-interface.md#compare-two-inventory-hosts).

Start each row with a fresh ledger containing `9007199254740999` units.
Record attempted and committed operations separately. Observe the application
outside the agent's result channel.

| Case | What the caller may receive | Retained reservations |
| --- | --- | ---: |
| Discover, then `read_stock` | Verified `9007199254740999` after one read | 0 |
| `reserve_stock` with both grants | Verified `9007199254740998` after reserve and receipt-bound read | 1 |
| Missing either grant, undeclared task or extra argument | Refusal without a value | 0 |
| Cancel or revoke before commit | No verified value, including after a late reply | 0 |
| Incorrect balance, lost reply or cancellation after commit | No verified value and no automatic second submission | 1 |
| Revoke while the verifier is running | No delivery to the old caller | 1 |

After an uncertain write, authorize a fresh read of the same ledger.
The balance proves the current state. Only evidence tied to the original
attempt can confirm that attempt. Compare exact typed values, Effect order,
Fuel accounting for equivalent programs, and the retained item and ticket.
Keep disagreements visible even if both APIs returned the same status.

## 4. Keep a GUI task tied to the original visit

Use the existing [review board](node-agent-host.md#when-the-user-leaves-and-comes-back).
Expose its task through a generated binding. Record the owning view, object
identity, revision and visit generation in host state. The binding must use
the same business rules as the GUI. The application can expose a reason such
as a draft conflict without forcing the agent to retry, wait or ask a user.

1. Show that a previously completed review needs no write. On a fresh
   authorized action, verify the intended control and the backing record.
2. Pause after observation. Move from A to B and back to A, then deliver
   the old response. Even if the page and object IDs match, the old visit
   cannot commit or trigger a follow-up action. Repeat with an edited draft
   or replaced owner. Check the user's actual input.
3. Change context after commit and before delivery. Keep the one write,
   withhold the stale result and leave the new view untouched. A later
   invocation must observe the current object with fresh authority.

Use [deterministic pauses](../consumer/javascript/tests/context-bound-tasks.test.mjs)
on the [generated binding](operation-interface.md#bind-a-review-task-to-one-visit).
Record whether each trial used an in-memory board, a real frontend or an
installed application. The host owns context lifetime. The static descriptor
contains no live handles or grants.

## 5. Qualify the release candidate

Run `sh scripts/check.sh portable-tasks` for the [installed comparison and
signature changes](acceptance/portable-tasks.md#install-and-change-one-signature).
Use both the [0.4.0 application](acceptance/portable-tasks.md#run-040-callers)
and the [0.4.9 interruption matrix](acceptance/agents.md#delivery-and-interruption-checks-on-both-builds)
to exercise compatibility. The [first paired cost measurements](../benchmarks/inventory/README.md)
used the 0.4.2 development tree. Repeat them on each selected candidate
alongside the installation and compatibility checks below.
For the optional [sequential worker](operations-host-protocol.md#sequential-workers),
repeat the [Node comparison](../benchmarks/worker-reuse/README.md) and check
that the default path still works with an older worker.

- **Build and install.** From a clean checkout, generate and check artifacts,
  install each binding in an independent Consumer and run the two endpoints.
  Document the smallest source annotation, build command and verification
  callback. Include a deliberate signature change to demonstrate drift detection.
- **Compatibility.** Run existing 0.4.0 callers against the candidate. Preserve
  manual registration, program composition, scalar worker v4 and registered
  GUI v3 defaults. Test refusal, revocation, partial effects, late replies and
  Fuel boundaries. Keep `lese.interface` and `lese.tasks` versioning independent
  of package versions and the worker protocol.
- **Cost.** Compare generated and manual bindings within each host on the
  same reads and two-Effect reservations. Measure build-time generation,
  host setup, discovery, worker startup where applicable, compilation,
  execution and verification separately. Record sample counts, median,
  p95 and raw paired observations using the [benchmark conventions](../benchmarks/README.md).
  Investigate reproducible regressions under equal work before closing this goal.
- **Evidence.** Add a dated [acceptance record](acceptance/README.md) with
  exact revisions, artifact digests, platforms, skips and observed outcomes.
  Follow the [release procedure](versioning.md#register-a-source-release)
  only after the candidate meets these criteria. Completing the plan does
  not publish a release.

## Scope boundaries

The first contract covers explicit opt-in methods, named string entry
arguments, the existing scalar types and bounded linear task chains.
General program composition remains available through the existing API.
Applications choose the interface they offer, including GUI, CLI and any
optional conversation UI. A live model, a specific product, new syntax,
a scheduler, automatic retries and public package publication are outside
the release gates. Additional language mappers can reuse the cases once
the first two independently agree.
