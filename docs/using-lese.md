# How to use Lese

[简体中文](using-lese.zh-CN.md) · [LeseLang 0.5.3](versioning.md#upgrade-from-052-to-053)

> I've reviewed this report. Mark it as reviewed. If it's already marked, leave it alone. Tell me what you changed and what the status is now.

The person has reviewed the content. The agent has one job, to update a
marker. If the first read shows that the report is already marked,
**the right outcome is zero writes**.

Lese gives an agent a way to use a graphical application much like a CLI
tool. The application describes available operations through its host
interface. The agent reads the catalog, chooses a task and supplies its
inputs. The host connects the LeseLang program to real objects, runs it within
the granted scope and checks the result.
People can keep working in the same interface.

If your app already knows the steps, publish a named task. Version 0.5.3
can [generate bindings and a catalog from Rust or TypeScript](operation-interface.md).
On Node, the agent calls `agent.invoke("reserve_stock", { item: "Spare parts" })`.
An agent can also [compose a program from operation signatures](application-operations.md).

To try this first, [run three commands](#try-a-failure-after-a-write).
To integrate your own application, start with one action whose effect
you can check independently.

## What changed and what is true now

Suppose the agent reads `done`. Any of the first three explanations
below could be accurate. The evidence determines which one to give.

| Evidence about this action | Fresh observation | What the agent can say |
| --- | --- | --- |
| Already complete on the first read, no write attempted | `done` | It was already marked. I made no changes. |
| Action verified, completion count increased by one | `done` | I marked it as reviewed and confirmed that it's still marked. |
| Reply lost after a write | `done` | It now shows as reviewed. I didn't receive confirmation for my attempt, so I didn't submit it again. |
| Action verified, then someone reopened the task | `reopened` | The change took effect. Someone then reopened the task, so it needs attention again. |
| Action verified, object changed during readback | Unavailable | My change was confirmed. I couldn't establish the current status. |

The [review cases](node-agent-host.md#distinguish-an-action-receipt-from-the-current-state)
exercise all five outcomes. **A receipt describes one attempt. A fresh
observation describes the current state.** Keep both.

## Design the first action

Pick a task people already perform in your application. Start with the
last row of this table and work back to the operations you need.

| Question | Mark a report as reviewed |
| --- | --- |
| What did the user authorize? | Change the review marker on this report. Preserve the body and notes. |
| How will we recognize the same object? | Locate `review` within the selected project and report. Retain its identity and observed revision. |
| What can a reader learn? | Current status, availability and completion count. The application can also explain why the action is disabled. |
| When may the host write? | The same report is still selected, the revision matches, the status is still `pending` and the current grant permits the action. |
| How can we prove the change? | The status went from `pending` to `done`, the count increased exactly once, a fresh read agrees with the application model and unrelated content is unchanged. |

**Share the application's business rules.** A button, menu, CLI and agent
can call the same application action. Use one rule for observation and
submission, and check it again at the instant of mutation. If someone
starts typing `37 N` after the agent observes an enabled button, refuse
the stale submission and preserve the draft. The [draft guard](guarded-jobs.md#use-one-rule-for-the-button-the-observation-and-the-write)
uses application-defined reasons such as `draft_conflict`, `busy` and
`stale_context`.

**Choose an interface that fits the task.** For an existing control,
register the object and offer discovery, observation and an action tied
to the observed revision. For an existing business command, declare its
parameters, result type and required capability directly. For instance,
if the caller needs a job ID, let submission return a receipt. Use a
single submission path so a click and a command cannot submit the same job twice.

An application can add [task semantics](host-semantics.md) to its catalog
to describe inputs, steps and verification criteria. The
[review task declarations](../consumer/javascript/tests/registered-task.test.mjs)
separate `read_review` from `complete_review`. An agent can read first and
stop if the goal is already satisfied. The catalog describes capabilities.
The host checks actual grants at execution time.

## Handle a request as an agent

1. **Establish scope.** Identify the project, object and goal. Request only
   read access for an inspection. If several objects fit and you cannot
   distinguish them, ask the user to clarify.
2. **Read the current host catalog.** Check signatures and verification
   criteria. For example, the registered worker's `--describe` lists base
   operations. A JS application's `host.describe(signal)` can add task
   declarations. Observe the application to establish whether the object
   exists. Explain missing capabilities or unsupported semantic versions.
3. **Observe before choosing an action.** Compare the state with the goal.
   If someone is editing, a job is busy or the project has changed, use
   the user's instructions to decide whether to ask, wait, read again or stop.
4. **Generate and check the program.** Use operations the host offers.
   Pass user content as typed arguments. Compilation checks types and call
   structure. At commit time the host still checks live authority, object
   identity and revision.
5. **Verify with a fresh observation.** Retain the original request and
   receipt. Check the business state of that same object. Pass only verified
   values to dependent steps. State which changes are confirmed and what
   remains unknown.

This [read-only program](../fixtures/host-semantics/tauri-board-read-review.lese)
runs in a GUI host that provides the named operations.

```lese
fn main() = bind(task_object: gui.find(name: "review"), body:
  bind(task_state: gui.observe(target: task_object), body:
    field(value: task_state, name: "value")))
```

The [write program](../fixtures/host-semantics/tauri-board-complete-review.lese)
also checks the control's identity and state, passes the observed `revision`
to `gui.click` as `expected_revision`, then observes again. If the object
was replaced or the project changed, discard the old reference and check the
target again. A same-named button on the next page cannot inherit the old grant.

## Try a failure after a write

Follow the [one-time setup](node-agent-host.md#build-and-run) for Node.js 24,
the pinned Rust toolchain, the JS SDK and the worker. Run these commands
separately from the repository root. Each invocation creates a fresh
in-memory button, runs an existing program on the real Rust VM and uses
a new read-only worker to observe the result. No model service or desktop
access is needed.

```sh
node consumer/javascript/first-gui.mjs
node consumer/javascript/first-gui.mjs --allow-review
node consumer/javascript/first-gui.mjs --allow-review --fail-after-commit
```

| Run | `click.status` | `readback.value` | `application.completions` | `verified` | Exit |
| --- | --- | --- | ---: | --- | ---: |
| Read only | `rejected` | `pending` | 0 | `false` | 1 |
| Review allowed | `ok` | `done` | 1 | `true` | 0 |
| Handler fails after commit | `uncertain` | `done` | 1 | `false` | 1 |

The first and third runs both exit with code 1 as expected. In the third,
the application changed before the error. Retrying on the exit code alone
could repeat the write. The [receipt and readback test](node-agent-host.md#distinguish-an-action-receipt-from-the-current-state)
reproduces the five cases at the start of this guide.

## Extend one action into a workflow

**Leave decisions with the user and agent.** An in-app conversation is one
useful entry point. A command palette, CLI or existing workflow can also
start a task. The application selects a planner. The agent chooses how to
reach the goal. LeseLang handles compilation, execution and Fuel metering.
The host owns objects, permissions, event processing and business verification.

An agent observing the same draft can make different choices for “just
check it” and “save it if it checks out.” In the [JS workflow decision
interface](agent-workflows.md#let-the-agent-choose-the-final-step), an
application can offer two candidate final steps. After a verified
observation, the agent may choose one or decline both.

A request to perform a host operation is an Effect. Each Effect follows
`poll → authorize → dispatch → accept`. The VM yields a
request. The host checks authority and performs the operation. Only a
matching, validated reply can resume evaluation on a later poll. The host
manages waits, deadlines and cancellation. Cancelling a session or failing
a later step does not undo a committed change.

- **Pass verified values between steps.** After the setup above, run
  `npm run agent-demo --prefix consumer/javascript`. The [offline workflow](node-agent-host.md#run-the-publication-agent)
  reads a draft, checks its content before passing it to publication, then
  reads back the publication and checks application state. Success takes
  14 Effects. Append `-- --fault-after-commit` and the workflow stops at
  step two with one publication retained. This example uses a predefined
  offline plan. An application can select a [provider](agent-entry.md) for
  natural language.
- **Check who still wants the result.** When a user leaves and returns to
  the same item, a delayed reply belongs to the earlier visit. Check the
  [visit generation](node-agent-host.md#when-the-user-leaves-and-comes-back)
  before writing. Pass the [observed snapshot ID](guarded-jobs.md#pass-a-gui-snapshot-to-the-reader)
  into a paged read so it cannot silently select a newer report.
- **Track long jobs.** Keep the original request key before submitting.
  Submit once and follow the receipt with read-only queries. If a reply
  goes missing, look up the original key first. An empty lookup cannot
  prove the write never happened. Obtain a new grant after reopening the
  window. If this job reports `failed`, show that failure and keep the
  previous result out of this job's view. [Receipts and read-only tracking](guarded-jobs.md#keep-the-intent-and-the-receipt-distinct)
- **Verify the field that determines the result.** In a [2D truss trial](acceptance/agents.md#2026-12-12--workbench-truss-comparison),
  the selected material label was `210` while all 23 bars still used 70 GPa.
  To verify the material, inspect the actual parameters on the bars in
  the saved version. This trial used a temporary host and Lese 0.3.0 with
  local JS changes.

## Hand back the rest after an edit

In the [local offline directory](../consumer/javascript/browser/README.md#discover-live-applications),
type a new title in the editor. The original transfer ends. You can save
it yourself or select **交给助手保存并核对** to let the assistant save and
check it. The assistant cannot replace your wording.

Check the saved title and count. If the confirmed copy already matches,
the count stays the same. If the previous save still lacks confirmation,
the assistant stops without submitting again. You can keep typing during
verification. An earlier reply cannot confirm a newer draft. This
[development trial](host-directory.md#hand-back-only-the-remaining-work)
keeps the draft in the current page only. Reloading or closing it clears
the contents.

## Apply this to your application

Fill in this acceptance criterion so the developer and agent can use it together.

> Only when **condition** holds, perform **action** on **object**.
> Check **expected change** against **independent source** and confirm
> **protected content** is unchanged. If the reply goes missing, check the
> **original request ID or other evidence**. If the outcome remains unknown,
> stop dependent writes and report what is known.

Use those answers to choose a [language SDK](../packages/README.md),
[registered GUI tasks](registered-tasks.md) or [application operations](application-operations.md).
Before rollout, exercise read-only refusal, normal execution, a failure
after commit and a human edit after observation. Compare the agent's
account with the changes the application actually retained in every case.
