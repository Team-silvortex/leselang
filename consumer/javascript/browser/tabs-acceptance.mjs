import assert from "node:assert/strict";
import { withOfflineTabs } from "./chrome-tabs.mjs";

const queueState = `({
  calls: Number(document.querySelector("#served-count").textContent),
  ticket: document.querySelector("#serving-ticket").textContent
})`;
const editorState = `({
  input: document.querySelector("#draft-title").value,
  saved: document.querySelector("#saved-title").textContent,
  saves: Number(document.querySelector("#save-count").textContent),
  receipt: document.querySelector("#acknowledgement").textContent
})`;
const empty = { input: "", saved: "", saves: 0, receipt: "idle" };
const ready = '!!document.querySelector("#run-workflow:enabled")';
const terminal = `["verified","cancelled","failed"].includes(document.querySelector("#workflow-outcome").dataset.status)
  && document.querySelector("#workflow-report").textContent !== ""`;
const readReport = 'JSON.parse(document.querySelector("#workflow-report").textContent)';

async function assertEmpty(tab) {
  assert.deepEqual(await tab.read(editorState), empty);
  assert.deepEqual(await tab.events(), { input: 0, click: 0 });
}

// Delay exactly one real message on its original port. No specialized pause
// or test-only route is needed in either application or in the production SDK.
function holdSave(phase) {
  const send = MessagePort.prototype.postMessage;
  const gate = globalThis.testDelivery = { held: false };
  MessagePort.prototype.postMessage = function (...args) {
    const packet = args[0];
    const executeCall = phase === "request" && packet?.kind === "call" && packet.method === "execute";
    const savedReport = phase === "reply" && packet?.kind === "result";
    const serialized = executeCall ? packet.plan : savedReport && packet.value;
    if (typeof serialized === "string") {
      const data = JSON.parse(serialized);
      if (executeCall ? data.task === "save_draft" : data.kind === "javascript_task_run" && data.objects_after) {
        MessagePort.prototype.postMessage = send;
        gate.ticket = executeCall ? data.arguments.title : data.result.value;
        gate.held = true;
        gate.release = () => send.apply(this, args);
        return;
      }
    }
    return send.apply(this, args);
  };
}

// Give each destination a posted-message turn after replaying the stale call.
function postedMessageTurn() {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port2.onmessage = () => { port1.close(); port2.close(); resolve(); };
    port1.postMessage(null);
  });
}

async function runVerified(launcher, queue, draft, count) {
  await launcher.wait(ready, "both explicit grants");
  // The prior report may still be visible until the genuine button click.
  await launcher.click("#run-workflow");
  await launcher.wait(terminal, "verified tab workflow");
  const outcome = await launcher.read(readReport);
  assert.equal(outcome.status, "verified", JSON.stringify(outcome));
  assert.deepEqual(outcome.steps.map((step) => step.plan.task), ["call_ticket", "save_draft"]);
  const expected = `A${String(count).padStart(3, "0")}`;
  const [call, save] = outcome.steps.map((step) => JSON.parse(step.report));
  assert.deepEqual(call.result, { type: "string", value: expected });
  assert.deepEqual(save.result, call.result);
  assert.equal(outcome.steps[1].plan.arguments.title, expected);
  assert.deepEqual(await queue.read(queueState), { calls: count, ticket: expected });
  assert.deepEqual(await draft.read(editorState), { input: expected, saved: expected, saves: 1, receipt: "confirmed" });
  assert.deepEqual(await draft.events(), { input: 1, click: 1 });
  const effects = [call.effects, save.effects];
  assert.deepEqual(effects, [6, 10]);
  return { ticket: expected, effects };
}

export async function runIndependentTabs(browser, url) {
  return withOfflineTabs(browser, url, async ({ launcher, open, closeTab }) => {
    assert.equal(await launcher.read(ready), false);
    const queue = await open("queue");
    const declined = await open("draft");
    assert.notEqual(queue.targetId, declined.targetId);
    await queue.click("#grant-tab");
    await declined.read('document.querySelector("#grant-tab").click()');
    assert.equal(await declined.read('document.querySelector("#outcome").dataset.status'), "invited");
    assert.equal(await launcher.read(ready), false);
    await declined.click("#deny-tab");
    await launcher.wait('!!document.querySelector("#open-draft:enabled")', "a new invitation after denial");
    assert.equal(await launcher.read(ready), false);
    assert.deepEqual(await queue.read(queueState), { calls: 0, ticket: "A000" });
    await assertEmpty(declined);

    let draft = await open("draft");
    await draft.click("#grant-tab");
    const first = await runVerified(launcher, queue, draft, 1);
    const interruptions = [];

    for (const [index, scenario] of ["refresh-before-write", "close-before-write", "close-after-save"].entries()) {
      const count = index + 2;
      const ticket = `A${String(count).padStart(3, "0")}`;
      const postCommit = scenario === "close-after-save";
      const gate = postCommit ? draft : launcher;
      await gate.read(`(${holdSave})(${JSON.stringify(postCommit ? "reply" : "request")})`);
      const before = await draft.read(editorState);
      const beforeEvents = await draft.events();
      await launcher.click("#run-workflow");
      await gate.wait("globalThis.testDelivery.held", "the verified ticket at the save boundary");
      assert.equal(await gate.read("testDelivery.ticket"), ticket);
      assert.deepEqual(await queue.read(queueState), { calls: count, ticket });
      if (postCommit) {
        assert.deepEqual(await draft.read(editorState), { input: ticket, saved: ticket, saves: 1, receipt: "confirmed" });
        assert.deepEqual(await draft.events(), { input: 1, click: 1 });
      } else {
        assert.deepEqual(await draft.read(editorState), before);
        assert.deepEqual(await draft.events(), beforeEvents);
      }

      const invalidated = draft;
      const start = performance.now();
      if (scenario.startsWith("refresh")) {
        await invalidated.send("Page.reload", { ignoreCache: true });
      } else await closeTab(invalidated);
      await launcher.wait(terminal, `old workflow stopped on ${scenario}`, 5000);
      const stopMs = Math.round(performance.now() - start);
      const outcome = await launcher.read(readReport);
      assert.ok(["cancelled", "failed"].includes(outcome.status), JSON.stringify(outcome));
      assert.equal(outcome.possiblePartialEffects, true);
      assert.equal(outcome.steps[0].status, "verified");
      assert.deepEqual(JSON.parse(outcome.steps[0].report).result, { type: "string", value: ticket });
      assert.ok(!outcome.steps.some((step) => step.plan?.task === "save_draft" && step.status === "verified"));
      assert.equal(await launcher.read(ready), false);
      assert.ok(stopMs < 5000, `Took ${stopMs} ms to retire the old document`);
      if (scenario.startsWith("refresh")) {
        await invalidated.wait('!!document.querySelector("#submit:enabled")', "standalone refreshed editor");
        assert.equal(await invalidated.read('!!document.querySelector("#grant-tab:enabled")'), false);
        await assertEmpty(invalidated);
      }

      draft = await open("draft");
      assert.notEqual(draft.targetId, invalidated.targetId);
      await assertEmpty(draft);
      assert.equal(await launcher.read(ready), false);
      await draft.click("#grant-tab");
      await launcher.wait(ready, "replacement explicitly authorized");
      if (!postCommit) await launcher.read("testDelivery.release()");
      await draft.read(`(${postedMessageTurn})()`);
      await assertEmpty(draft);
      if (scenario.startsWith("refresh")) {
        await invalidated.read(`(${postedMessageTurn})()`);
        await assertEmpty(invalidated);
      }
      assert.deepEqual(await launcher.read(readReport), outcome);
      interruptions.push({ scenario, ticket, status: outcome.status, partial: outcome.possiblePartialEffects,
        oldDraftSaveCommitted: postCommit, replacementEvents: await draft.events(), stopMs });
    }

    const recovered = await runVerified(launcher, queue, draft, 5);
    return { first, interruptions, recovered };
  });
}
