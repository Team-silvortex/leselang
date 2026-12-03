// Draft declarations and external agent shared by the Node, JSPI and Chromium Consumers.
import { defineRegisteredTask, prepareSemanticWorkflow } from "@leselang/bridge";
import { draftSemantics } from "../browser/catalog.mjs";

const titleInput = { kind: "input", name: "title" };
const path = (name, field) => [
  { kind: "field", name: "objects_after" }, { kind: "match", field: "identifier", value: name }, { kind: "field", name: field },
];
const equal = (id, left, right) => ({ id, left, relation: { kind: "equal" }, right });
const unchanged = equal("readonly", { kind: "path", path: [{ kind: "field", name: "objects_before" }] },
  { kind: "path", path: [{ kind: "field", name: "objects_after" }] });

function readTask(id, control, inputs, predicates) {
  return defineRegisteredTask({
    id, summary: id === "inspect_draft" ? "Read the draft title, stored title and receipt." : "Confirm that the requested draft is already saved.",
    inputs, execution: inputs.length ? "named_text" : "no_text", failure: { kind: "string", value: "" },
    steps: [{ kind: "read_control", control, binding: "current" }],
    result: { kind: "field", binding: "current", name: "value" },
    verification: { kind: "javascript_task_run", max_fuel: 10_000, require_verified: false,
      result: { kind: "observed", scalar_type: "string", path: path(control, "value") },
      predicates: [unchanged, ...predicates] },
  });
}

export const decisionDraftSemantics = { ...draftSemantics, tasks: [
  readTask("inspect_draft", "draft_state", [], []),
  readTask("confirm_draft", "save", [{ name: "title", scalar_type: "string" }], [
    equal("edited_title", { kind: "path", path: path("title", "value") }, titleInput),
    equal("saved_title", { kind: "path", path: path("save", "value") }, titleInput),
    equal("acknowledged", { kind: "path", path: path("receipt", "value") },
      { kind: "literal", value: { kind: "string", value: "confirmed" } }),
  ]),
  ...draftSemantics.tasks,
] };

// Application-owned policy. The agent is free to request another admitted candidate.
export function draftAgent(goal, choose = next => next) {
  return {
    async plan({ catalog }) {
      return prepareSemanticWorkflow(catalog, [
        { task: "inspect_draft", arguments: {} },
        { task: "confirm_draft", arguments: { title: goal } },
        { task: "save_draft", arguments: { title: goal } },
      ], { afterStep: 0, format: "string" });
    },
    async choose(context, signal) {
      const { title, savedTitle, receipt } = JSON.parse(context.value);
      const next = title === goal && savedTitle === goal && receipt === "confirmed" ? 1 : 2;
      return choose(next, signal, context);
    },
  };
}
