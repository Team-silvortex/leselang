import assert from "node:assert/strict";
import { withBrowserPage } from "./chrome-page.mjs";

const screen = `({
  calls: Number(document.querySelector("#served-count").textContent),
  ticket: document.querySelector("#serving-ticket").textContent,
})`;
const draft = `({
  input: document.querySelector("#draft-title").value,
  saved: document.querySelector("#saved-title").textContent,
  saves: Number(document.querySelector("#save-count").textContent),
  receipt: document.querySelector("#acknowledgement").textContent,
  source: document.querySelector("#generated-source").textContent,
})`;

function stepReport(step, expectedTask, expectedEffects) {
  assert.equal(step.plan.task, expectedTask);
  const report = JSON.parse(step.report);
  assert.equal(report.kind, "javascript_task_run");
  assert.equal(report.profile, "javascript.registered");
  assert.equal(report.effects, expectedEffects);
  assert.ok(Number.isInteger(report.fuel_remaining) && report.fuel_remaining > 0 && report.fuel_remaining < 10_000);
  return report;
}

function checkQueueSnapshot(snapshot, observed) {
  const button = snapshot.find((control) => control.identifier === "advance");
  const display = snapshot.find((control) => control.identifier === "display");
  assert.equal(button.clicks, observed.calls);
  assert.equal(display.value, observed.ticket);
}

function checkDraftSnapshot(snapshot, observed) {
  const find = (name) => snapshot.find((control) => control.identifier === name);
  assert.equal(find("title").value, observed.input);
  assert.equal(find("save").value, observed.saved);
  assert.equal(find("save").clicks, observed.saves);
  assert.equal(find("receipt").value, observed.receipt);
}

export async function runPageWorkflow(browser, url, browserContextId, scenario) {
  return withBrowserPage(browser, url, browserContextId, async ({ read, click, waitFor, openFrame }) => {
    await waitFor('document.querySelector("#run-workflow:enabled") !== null', "both registered pages");
    const readQueue = await openFrame("#queue-page");
    const readDraft = await openFrame("#draft-page");
    assert.deepEqual(await readQueue(screen), { calls: 0, ticket: "A000" });
    const initialDraft = { input: "", saved: "", saves: 0, receipt: "idle", source: "" };
    assert.deepEqual(await readDraft(draft), initialDraft);
    // Count actual editor events in the test's isolated JS world. A write
    // followed by restoration of the original text must still be detectable.
    await readDraft(`(() => {
      globalThis.draftEvents = { input: 0, click: 0 };
      document.querySelector("#draft-title").addEventListener("input", () => draftEvents.input++);
      document.querySelector("#save").addEventListener("click", () => draftEvents.click++);
    })()`);
    const failed = scenario === "failure";
    const runs = [];
    // Keep this document alive for the second normal submission. It must bind
    // A002 from a new verified result and advance both application counters.
    for (let attempt = 1; attempt <= (failed ? 1 : 2); attempt++) {
      const beforeQueue = await readQueue(screen);
      const beforeDraft = await readDraft(draft);
      await click("#run-workflow");
      await waitFor(`["verified", "failed", "cancelled"].includes(document.querySelector("#workflow-outcome")?.dataset.status)
        && document.querySelector("#run-workflow:enabled") !== null
        && JSON.parse(document.querySelector("#workflow-report").textContent || "null")?.taskId === ${attempt}`,
      "the workflow result");
      const outcome = await read('JSON.parse(document.querySelector("#workflow-report").textContent)');
      const afterQueue = await readQueue(screen);
      const afterDraft = await readDraft(draft);
      const events = await readDraft("draftEvents");
      assert.deepEqual(events, { input: failed ? 0 : attempt, click: failed ? 0 : attempt });
      const ticket = failed ? "A000" : `A00${attempt}`;

      assert.equal(outcome.status, failed ? "failed" : "verified", JSON.stringify(outcome));
      assert.equal(outcome.possiblePartialEffects, failed);
      assert.equal(outcome.steps.length, failed ? 1 : 2);
      assert.deepEqual(outcome.plan.bindings, [{ step: 1, argument: "title", fromStep: 0, format: "string" }]);
      assert.equal(outcome.plan.steps[1].arguments.title, "", "The destination template must await the verified result");
      assert.deepEqual(afterQueue, { calls: attempt, ticket });
      const source = outcome.steps[0];
      assert.equal(source.status, failed ? "failed" : "verified");
      const called = stepReport(source, "call_ticket", 6);
      checkQueueSnapshot(called.objects_before, beforeQueue);
      checkQueueSnapshot(called.objects_after, afterQueue);
      const effects = [called.effects];
      const fuel = [called.fuel_remaining];
      if (failed) {
        assert.equal(outcome.stoppedStep, 0);
        assert.equal(outcome.verificationFailure?.predicate, "display_matches_call");
        assert.equal(source.verificationFailure?.predicate, "display_matches_call");
        assert.deepEqual(afterDraft, initialDraft, "A failed call must not even enter the draft task");
      } else {
        const destination = outcome.steps[1];
        assert.equal(destination.status, "verified");
        assert.deepEqual(called.result, { type: "string", value: ticket });
        assert.deepEqual(destination.plan.arguments, { title: called.result.value });
        assert.ok(!destination.plan.source.includes(ticket), "The verified ticket must travel as literal input");
        const saved = stepReport(destination, "save_draft", 10);
        assert.deepEqual(saved.result, called.result);
        assert.deepEqual(afterDraft, { input: ticket, saved: ticket, saves: attempt,
          receipt: "confirmed", source: destination.plan.source });
        checkDraftSnapshot(saved.objects_before, beforeDraft);
        checkDraftSnapshot(saved.objects_after, afterDraft);
        effects.push(saved.effects);
        fuel.push(saved.fuel_remaining);
      }
      runs.push({ status: outcome.status, predicate: outcome.verificationFailure?.predicate,
        calls: afterQueue.calls, display: afterQueue.ticket, saves: afterDraft.saves, saved: afterDraft.saved,
        steps: outcome.steps.map((step) => step.plan.task), draftEvents: events, effects, fuel });
    }
    return runs;
  }, { observeFrames: true });
}
