import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { createSessionLog, prepareSemanticWorkflow } from "@leselang/bridge";
import { catalog, deferred, fixture, read, requireResult, until, write } from "./fixtures/workflow-conditions.mjs";

const observation = { afterStep: 0, format: "string" };
const candidates = [read(), read("read_flag"), write(undefined, { fromStep: 0, format: "string" })];
const stable = () => () => true;

test("cancelling during observation capture skips the next application read", async () => {
  const reads = [];
  let choices = 0;
  const f = fixture(candidates, { decision: observation, choose() { choices++; return 2; },
    guard() {
      reads.push(f.session.state.phase);
      f.session.cancel();
      return () => { reads.push(f.session.state.phase); return true; };
    },
  });
  const result = await f.session.submit("stop while reading the current draft");
  assert.equal(result.status, "cancelled");
  assert.equal(result.possiblePartialEffects, false);
  assert.deepEqual(reads, ["planning"]);
  assert.equal(choices, 0);
  assert.deepEqual(f.calls, { describe: 1, execute: 0, verify: 0 });
  assert.deepEqual(f.writes, []);
});

for (const stage of ["capture", "probe"]) {
  test(`a late rejection from an asynchronous workflow guard ${stage} stays within that attempt`, async () => {
    const pending = Promise.withResolvers();
    let repeat = false;
    const f = fixture(candidates, { decision: observation, choose: () => 2, guard() {
      if (repeat) return () => true;
      return stage === "capture" ? pending.promise : () => pending.promise;
    } });
    const first = await f.session.submit("check this observation");
    assert.equal(first.error, stage === "capture" ? "workflow_decision_guard_required" : "workflow_observation_changed");
    assert.equal(first.possiblePartialEffects, false);
    assert.equal(f.calls.execute, 0);
    pending.reject(new Error("observation unavailable"));
    await new Promise(resolve => setImmediate(resolve));
    repeat = true;
    assert.equal((await f.session.submit("try a fresh observation")).status, "verified");
    assert.deepEqual(f.writes, ["expected"]);
  });
}

test("two providers can choose different admitted terminal tasks from exactly the same verified value", async () => {
  for (const selected of [1, 2]) {
    const states = [];
    const f = fixture(candidates, { decision: observation,
      guard(tasks) {
        assert.deepEqual(tasks, ["read_text", "read_flag", "write_text"]);
        assert.ok(Object.isFrozen(tasks));
        return () => true;
      },
      choose(context, signal) {
        assert.equal(signal.aborted, false);
        assert.deepEqual(context, { taskId: 1, message: "user request", afterStep: 0, format: "string", value: "expected",
          candidates: [{ step: 1, task: "read_flag" }, { step: 2, task: "write_text" }] });
        assert.ok(Object.isFrozen(context) && Object.isFrozen(context.candidates) && Object.isFrozen(context.candidates[0]));
        return selected;
      },
      event(state) { states.push(state); },
    });
    const result = await f.session.submit("user request");
    assert.equal(result.status, "verified", result.error);
    assert.deepEqual(result.selection, { afterStep: 0, step: selected });
    assert.ok(Object.isFrozen(result.selection));
    assert.deepEqual(f.plans.map(p => p.task), ["read_text", selected === 1 ? "read_flag" : "write_text"]);
    assert.deepEqual(f.writes, selected === 1 ? [] : ["expected"]);
    assert.deepEqual(states.filter(s => s.phase === "executing").map(s => s.stepIndex), [0, selected]);
    assert.equal(result.steps.length, 2);
    assert.equal(f.session.state.completedSteps, 2);
    assert.equal(f.session.state.totalSteps, 3);
  }
});

test("decision observations preserve full integer digits, the chosen original index and a verified prefix", async () => {
  const observed = 18_446_744_073_709_551_615n;
  const f = fixture([read(), read("read_count"), read(), write(undefined, { fromStep: 1, format: "decimal" })],
    { decision: { afterStep: 1, format: "decimal" }, integer: observed, guard: stable,
      choose(context) { assert.equal(context.value, String(observed)); return context.candidates[1].step; } });
  const result = await f.session.submit("observe exact counter");
  assert.equal(result.status, "verified", result.error);
  assert.deepEqual(result.selection, { afterStep: 1, step: 3 });
  assert.deepEqual(f.writes, [String(observed)]);
});

test("an invalid decision, unselected candidate or candidate dependency fails before the prefix runs", async () => {
  for (const [steps, decision, overrides] of [
    [candidates, null],
    [candidates, { ...observation, automatedDefault: 2 }],
    [candidates.slice(0, 2), observation],
    [candidates, { afterStep: 1, format: "string" }],
    [candidates, { afterStep: 0, format: "boolean" }],
    [[write(), read(), read()], observation],
    [[read(), read(), write(undefined, { fromStep: 1, format: "string" })], observation],
    [[read(), read(), write(requireResult(1))], observation],
    [[read(), read(), read("unoffered")], observation],
    [candidates, observation, { choose: undefined }],
    [candidates, observation, { guard: undefined }],
  ]) {
    let choices = 0;
    const f = fixture(steps, { decision, guard: stable, choose() { choices++; return 1; }, ...overrides });
    const result = await f.session.submit("validate every alternative first");
    assert.equal(result.status, "failed");
    assert.equal(f.calls.execute, 0);
    assert.equal(choices, 0);
    assert.equal(result.possiblePartialEffects, false);
  }
});

test("workflow admission rechecks a provider's raw decision and both candidate sources", async () => {
  const base = prepareSemanticWorkflow(catalog(), candidates, observation);
  let getters = 0;
  for (const forged of [
    { ...base, decision: { ...observation, get format() { getters++; return "string"; } } },
    { ...base, steps: base.steps.map((step, i) => i === 2 ? { ...step, source: "fn main() = true" } : step) },
    { ...base, decision: { afterStep: 0, format: "decimal" } },
  ]) {
    const f = fixture(candidates, { plan: forged, choose: () => 1, guard: stable });
    const result = await f.session.submit("untrusted plan");
    assert.equal(result.status, "failed");
    assert.equal(f.calls.execute, 0);
  }
  assert.equal(getters, 0);
});

test("declining, throwing or returning anything outside the offered indices executes no candidate", async () => {
  for (const [reply, code] of [[null, "workflow_decision_declined"], [0, "invalid_workflow_selection"],
    [3, "invalid_workflow_selection"], ["1", "invalid_workflow_selection"], [{ step: 1 }, "invalid_workflow_selection"],
    [undefined, "invalid_workflow_selection"], [new Error("agent unavailable"), "agent unavailable"]]) {
    const f = fixture(candidates, { decision: observation, guard: stable,
      async choose() { if (reply instanceof Error) throw reply; return reply; } });
    const result = await f.session.submit("explicit decision");
    assert.equal(result.status, "failed");
    assert.equal(result.error, code);
    assert.equal(result.stoppedStep, 0);
    assert.equal(result.selection, undefined);
    assert.deepEqual(f.plans.map(step => step.task), ["read_text"]);
    assert.deepEqual(f.writes, []);
  }
});

test("an edit during a decision only needs another read for an offered choice", async () => {
  for (const [reply, expected, probes] of [
    [null, "workflow_decision_declined", 0], [0, "invalid_workflow_selection", 0],
    [1, "workflow_observation_changed", 1], [2, "workflow_observation_changed", 1],
  ]) {
    let edited = false, reads = 0;
    const events = [];
    const f = fixture(candidates, { decision: observation,
      guard: () => () => { if (edited) reads++; return !edited; },
      async choose() { edited = true; return reply; },
      event: state => events.push(state),
    });
    const result = await f.session.submit("decide while I edit the title");
    assert.equal(result.error, expected);
    assert.equal(events.at(-1).error, expected);
    assert.equal(reads, probes);
    assert.equal(result.steps.length, 1);
    assert.equal(result.steps[0].status, "verified");
    assert.equal(result.selection, undefined);
    assert.equal(f.calls.execute, 1);
    assert.deepEqual(f.writes, []);
  }
});

test("observations require both catalog and host verification and a still-current scope before disclosure", async () => {
  for (const reason of ["semantic", "application", "replacement"]) {
    let live = true, choices = 0;
    const f = fixture(candidates, { decision: observation, guard: () => () => live, choose() { choices++; return 2; },
      execute(_plan, _signal, value) { return reason === "semantic" ? value.replace('"proof":true', '"proof":false') : value; },
      verify() { if (reason === "replacement") live = false; return reason !== "application"; },
    });
    const result = await f.session.submit("protect verified evidence");
    assert.equal(result.status, "failed");
    assert.equal(result.error, reason === "replacement" ? "workflow_observation_changed" : "application_verification_failed");
    assert.equal(choices, 0);
    assert.equal(f.calls.execute, 1);
    assert.deepEqual(f.writes, []);
  }
});

test("a synchronous malformed selection is rejected without invoking its then getter", async () => {
  let calls = 0;
  const f = fixture(candidates, { decision: observation, guard: stable,
    choose() { return { get then() { calls++; return (resolve) => resolve(2); } }; },
  });
  const result = await f.session.submit("reject foreign decision envelope");
  assert.equal(result.error, "invalid_workflow_selection");
  assert.equal(calls, 0);
  assert.deepEqual(f.writes, []);
});

test("a provider in another realm can return its own native Promise for a verified selection", async () => {
  const choose = runInNewContext("(context) => Promise.resolve(context.value === 'expected' ? 2 : null)");
  const f = fixture(candidates, { decision: observation, guard: stable, choose });
  const result = await f.session.submit("let the external agent choose");
  assert.equal(result.status, "verified", result.error);
  assert.deepEqual(result.selection, { afterStep: 0, step: 2 });
  assert.deepEqual(f.writes, ["expected"]);
});

test("cancelled, retired and stale pending decisions cannot dispatch; cancellation holds the task until settlement", async () => {
  for (const reason of ["cancel", "replace", "after-choice"]) {
    let live = true, deciding = false;
    const answer = deferred();
    const f = fixture(candidates, { decision: observation, guard: () => () => live,
      choose() { deciding = true; return answer.promise; },
      event(state) { if (reason === "after-choice" && state.stepIndex === 2 && state.phase === "executing") live = false; },
    });
    const pending = f.session.submit("pause for agent");
    await until(() => deciding);
    if (reason === "cancel") {
      assert.equal(f.session.cancel(), true);
      assert.equal(f.session.busy, true);
      await assert.rejects(f.session.submit("overlap"), /agent_task_pending/);
    } else if (reason === "replace") live = false;
    answer.resolve(2);
    const result = await pending;
    assert.equal(result.status, reason === "cancel" ? "cancelled" : "failed");
    assert.equal(result.error, reason === "cancel" ? "agent_task_cancelled" : "workflow_observation_changed");
    assert.equal(result.stoppedStep, reason === "after-choice" ? 2 : 0);
    assert.equal(f.calls.execute, 1);
    assert.deepEqual(f.writes, []);
    assert.equal(result.possiblePartialEffects, true);
    if (reason === "after-choice") {
      assert.equal(result.steps[1].status, "failed");
      assert.equal(result.steps[1].possiblePartialEffects, false);
    }
  }
});

test("a committed selected write with a failing semantic postcondition is retained and never falls back", async () => {
  const f = fixture(candidates, { decision: observation, guard: stable, choose: () => 2,
    execute(plan, _signal, value) { return plan.task === "write_text" ? value.replace('"proof":true', '"proof":false') : value; },
  });
  const result = await f.session.submit("save then verify");
  assert.equal(result.status, "failed");
  assert.equal(result.error, "application_verification_failed");
  assert.equal(result.possiblePartialEffects, true);
  assert.equal(result.steps[1].possiblePartialEffects, true);
  assert.equal(result.stoppedStep, 2);
  assert.deepEqual(f.plans.map(step => step.task), ["read_text", "write_text"]);
  assert.deepEqual(f.writes, ["expected"]);
});

test("decision logs retain actual step indices and omit the observation value", async () => {
  const rows = [];
  const log = createSessionLog({ sessionId: "choice", minLevel: "debug", sink: row => rows.push(row) });
  const f = fixture(candidates, { string: "private observation", decision: observation, guard: stable, choose: () => 2 });
  const result = await f.session.submit("read and choose", log);
  assert.equal(result.status, "verified", result.error);
  assert.deepEqual(rows.filter(row => row.event === "agent_executing").map(row => row.step_index), [0, 2]);
  assert.ok(!JSON.stringify(rows).includes("private observation"));
});

test("the read still belongs to the captured state at host verification entry", async () => {
  let current = true, choices = 0;
  const f = fixture(candidates, { decision: observation, guard: () => () => current,
    choose() { choices++; return 2; },
    execute(_plan, _signal, report) { current = false; return report; },
    verify() { current = true; return true; },
  });
  const outcome = await f.session.submit("inspect the original view");
  assert.equal(outcome.error, "workflow_observation_changed");
  assert.equal(f.calls.verify, 0);
  assert.equal(choices, 0);
  assert.deepEqual(f.writes, []);
});
