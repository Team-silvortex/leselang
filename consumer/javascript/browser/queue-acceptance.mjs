import assert from "node:assert/strict";
import { withAgentPage } from "./chrome-test.mjs";

const queueState = `({
  count: Number(document.querySelector("#served-count").textContent),
  ticket: document.querySelector("#serving-ticket").textContent
})`;

function checkQueueReport(outcome, before, after, expectedResult, effects) {
  const report = JSON.parse(outcome.report);
  assert.equal(report.kind, "javascript_task_run");
  assert.equal(report.profile, "javascript.registered");
  assert.deepEqual(report.result, expectedResult);
  assert.equal(report.effects, effects);
  assert.ok(Number.isInteger(report.fuel_remaining));
  assert.ok(report.fuel_remaining > 0 && report.fuel_remaining < 10_000);
  for (const [snapshot, dom] of [[report.objects_before, before], [report.objects_after, after]]) {
    const button = snapshot.find((object) => object.identifier === "advance");
    const display = snapshot.find((object) => object.identifier === "display");
    assert.equal(button.clicks, dom.count);
    assert.equal(button.value, `A${String(dom.count).padStart(3, "0")}`);
    assert.equal(display.value, dom.ticket);
  }
  return {
    status: outcome.status, predicate: outcome.reason, result: report.result, effects,
    fuel_remaining: report.fuel_remaining, ...after,
  };
}

export async function runQueue(browser, url, browserContextId, scenario) {
  return withAgentPage(browser, url, browserContextId, async ({ read, submit }) => {
    const before = await read(queueState);
    assert.deepEqual(before, { count: 0, ticket: "A000" });

    const refused = await submit("task save_draft:test");
    assert.equal(refused.status, "failed", refused.outcome);
    assert.equal(refused.partial, "false");
    assert.match(refused.outcome, /没有声明/);
    assert.equal(refused.source, "");
    assert.equal(refused.report, "");
    assert.deepEqual(await read(queueState), before);

    const advance = await submit("task advance_queue");
    const failed = scenario === "failure";
    assert.equal(advance.status, failed ? "failed" : "verified", `${advance.outcome}\n${advance.report}`);
    assert.equal(advance.partial, String(failed));
    assert.equal(advance.reason, failed ? "display_matches_call" : undefined);
    assert.match(advance.source, /gui\.find\(name: "advance"\)/);
    assert.match(advance.source, /gui\.click\(/);
    assert.match(advance.source, /gui\.find\(name: "display"\)/);
    const after = await read(queueState);
    assert.deepEqual(after, { count: 1, ticket: failed ? "A000" : "A001" });
    const called = checkQueueReport(advance, before, after, { type: "integer", value: 1 }, 6);

    // Submit a different declared task in the same live document. In the
    // failure case it must read the stale display and retain the single call.
    const inspect = await submit("task inspect_queue");
    assert.equal(inspect.status, "verified", inspect.outcome);
    assert.equal(inspect.partial, "false");
    assert.equal(inspect.reason, undefined);
    assert.match(inspect.source, /gui\.find\(name: "display"\)/);
    assert.match(inspect.source, /gui\.observe\(/);
    assert.doesNotMatch(inspect.source, /gui\.(click|set_text)\(/);
    const inspectedState = await read(queueState);
    assert.deepEqual(inspectedState, after);
    const inspected = checkQueueReport(inspect, after, inspectedState, { type: "string", value: after.ticket }, 2);
    return { undeclaredTask: refused.status, advance: called, inspect: inspected };
  });
}
