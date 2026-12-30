// Two independent execution transports exercise this exact host, agent and set of cases.
// The view is an in-memory control fixture. A separate draft model supplies the host's readback.
import assert from "node:assert/strict";
import {
  AgentWorkflowSession, createDynamicRegisteredApplication, createRegisteredAgentHost, createSessionLog,
} from "@leselang/bridge";
import { decisionDraftSemantics, draftAgent } from "./draft-decision.mjs";

const goal = "周报";

function draft(initial) {
  const view = { ...initial }, model = { ...initial };
  let edits = 0, saves = 0;
  const field = (title, value, editable = false) => ({ role: "text_field", title, value, editable, enabled: true, clicks: 0 });
  const save = () => ({
    read: () => ({ role: "button", title: "保存", value: view.savedTitle, clicks: saves, enabled: true, editable: false }),
    click(context) {
      context.commit(() => {
        saves++;
        model.savedTitle = model.title;
        model.receipt = "confirmed";
        view.savedTitle = model.savedTitle;
        view.receipt = model.receipt;
        context.changed("save", "draft_state", "receipt");
      });
    },
  });
  const controls = createDynamicRegisteredApplication({
    title: { read: () => field("标题", view.title, true), setText(value, context) {
      context.commit(() => {
        edits++;
        model.title = value;
        view.title = value;
        context.changed("title", "draft_state");
      });
    } },
    save: save(),
    receipt: { read: () => field("回执", view.receipt) },
    draft_state: { read: () => field("当前草稿", JSON.stringify(view)) },
  });
  return { ...controls, view, model, writes: () => ({ edits, saves }),
    replaceSave: () => controls.replace("save", save()),
    observe() {
      if (view.title !== model.title || view.savedTitle !== model.savedTitle || view.receipt !== model.receipt) {
        throw new Error("draft_view_model_disagree");
      }
      return controls.observe();
    },
  };
}

/** Execute both alternatives, refusals and an explicitly different agent decision on the same verified state. */
export async function checkDraftDecisions(transportFor) {
  const saved = { title: goal, savedTitle: goal, receipt: "confirmed" };
  const cases = [
    { id: "already-saved", initial: saved, step: 1 },
    { id: "needs-title", initial: { ...saved, title: "草稿", savedTitle: "草稿" }, step: 2 },
    { id: "needs-confirmation", initial: { ...saved, receipt: "pending" }, step: 2 },
    { id: "agent-requests-save", initial: saved, override: 2, step: 2 },
    { id: "agent-declines", initial: saved, override: null, error: "workflow_decision_declined" },
    { id: "declines-after-edit", initial: saved, change: "edit", override: null, error: "workflow_decision_declined" },
    { id: "invalid-after-edit", initial: saved, change: "edit", override: 0, error: "invalid_workflow_selection" },
    { id: "contradictory-readback", initial: saved, mismatch: true, error: "draft_view_model_disagree" },
    { id: "replaced-during-choice", initial: { ...saved, savedTitle: "" }, change: "replace", error: "workflow_observation_changed" },
    { id: "edited-during-choice", initial: { ...saved, title: "旧草稿" }, change: "edit", error: "workflow_observation_changed" },
  ];
  for (const scenario of cases) {
    const app = draft(scenario.initial);
    if (scenario.mismatch) app.view.savedTitle = "页面与模型不一致";
    const host = createRegisteredAgentHost({ window: "agent-draft", epoch: scenario.id, application: app,
      transport: transportFor(decisionDraftSemantics), executionReports: "v1",
      observations: { before: "objects_before", after: "objects_after" } });
    let decisions = 0;
    const pause = Promise.withResolvers(), release = Promise.withResolvers();
    const provider = draftAgent(goal, async (next, _signal, context) => {
      assert.deepEqual(context.candidates.map(({ step, task }) => [step, task]), [[1, "confirm_draft"], [2, "save_draft"]]);
      decisions++;
      if (scenario.change) {
        pause.resolve();
        await release.promise;
      }
      return "override" in scenario ? scenario.override : next;
    });
    const session = new AgentWorkflowSession({ host, provider });
    const logs = [];
    try {
      const pending = session.submit("确保草稿以周报为标题保存",
        createSessionLog({ sessionId: scenario.id, minLevel: "debug", sink: r => logs.push(r) }));
      if (scenario.change) {
        // A failure before choose must surface as a test failure instead of waiting forever.
        await Promise.race([pause.promise, pending.then(result => assert.fail(`choice never reached: ${result.error}`))]);
        const before = app.observe();
        if (scenario.change === "replace") {
          app.replaceSave();
          assert.deepEqual(app.observe(), before, "same-value replacement exercises the structural identity guard");
        } else {
          // External editing leaves both sides consistent under the same control identity.
          app.view.title = app.model.title = "用户刚编辑的草稿";
        }
        release.resolve();
      }
      const outcome = await pending;
      assert.equal(decisions, scenario.mismatch ? 0 : 1, scenario.id);
      assert.equal(outcome.status, scenario.step ? "verified" : "failed", scenario.id + ": " + outcome.error);
      if (scenario.error) assert.equal(outcome.error, scenario.error, scenario.id);
      const attempted = outcome.steps.map(step => step.plan?.task).filter(Boolean);
      if (scenario.step) {
        assert.deepEqual(attempted, ["inspect_draft", scenario.step === 1 ? "confirm_draft" : "save_draft"]);
      } else {
        assert.ok(attempted.every(task => task === "inspect_draft"), scenario.id);
        if (!scenario.mismatch) assert.deepEqual(attempted, ["inspect_draft"]);
        assert.equal(outcome.selection, undefined);
      }
      const runtimeSteps = logs.filter(r => r.event === "session_started").map(r => r.step_index);
      if (scenario.step) {
        assert.deepEqual(outcome.selection, { afterStep: 0, step: scenario.step });
        assert.deepEqual(runtimeSteps, [0, scenario.step]);
        assert.deepEqual(outcome.steps.map(step => JSON.parse(step.report).effects), [2, scenario.step === 1 ? 2 : 10]);
      } else {
        assert.ok(runtimeSteps.every(index => index === 0), scenario.id);
      }
      const writes = scenario.step === 2 ? 1 : 0;
      assert.deepEqual(app.writes(), { edits: writes, saves: writes }, scenario.id);
      const writeEffects = logs.filter(r => r.event === "effect_accepted" && ["gui.click", "gui.set_text"].includes(r.operation));
      assert.deepEqual(writeEffects.map(r => r.operation), writes ? ["gui.set_text", "gui.click"] : [], scenario.id);
      const expected = scenario.change === "edit" ? { ...scenario.initial, title: "用户刚编辑的草稿" }
        : scenario.step ? saved : scenario.initial;
      assert.deepEqual(app.model, expected, scenario.id);
      assert.deepEqual(app.view, scenario.mismatch ? { ...scenario.initial, savedTitle: "页面与模型不一致" } : app.model, scenario.id);
    } finally { release.resolve(); session.cancel(); host.close(); }
  }
}
