import { defineRegisteredTask, defineSemanticCatalog } from "@leselang/bridge";

export const draftTaskId = "save_draft";

function field(phase, control, name) {
  return [
    { kind: "field", name: phase },
    { kind: "match", field: "identifier", value: control },
    { kind: "field", name },
  ];
}

const at = (phase, control, name) => ({ kind: "path", path: field(phase, control, name) });
const equal = (id, left, right) => ({ id, left, relation: { kind: "equal" }, right });
const title = { kind: "input", name: "title" };

export const saveDraft = defineRegisteredTask({
  id: draftTaskId, summary: "Save the supplied draft title once and check its acknowledgement.",
  inputs: [{ name: "title", scalar_type: "string" }], execution: "named_text",
  failure: { kind: "string", value: "" },
  steps: [
    { kind: "set_control_text", control: "title", binding: "edited", text: title },
    { kind: "click_control", control: "save", binding: "saved" },
    { kind: "read_control", control: "receipt", binding: "acknowledgement" },
  ],
  result: { kind: "field", binding: "saved", name: "value" },
  verification: {
    kind: "javascript_task_run", max_fuel: 10_000, require_verified: false,
    result: { kind: "observed", scalar_type: "string", path: field("objects_after", "save", "value") },
    predicates: [
      equal("edited_title", at("objects_after", "title", "value"), title),
      equal("saved_title", at("objects_after", "save", "value"), title),
      { id: "saved_once", left: at("objects_before", "save", "clicks"),
        relation: { kind: "increased_by", amount: 1 }, right: at("objects_after", "save", "clicks") },
      equal("save_acknowledged", at("objects_after", "receipt", "value"),
        { kind: "literal", value: { kind: "string", value: "confirmed" } }),
    ],
  },
});

export const draftSemantics = {
  version: 2,
  operations: ["gui.list", "gui.find", "gui.observe", "gui.set_text", "gui.click"].map((operation) => {
    const writes = operation === "gui.click" || operation === "gui.set_text";
    return { operation, summary: `Use the registered ${operation} operation on this draft.`,
      effect: writes ? "write" : "read", completion: writes ? "submission" : "value" };
  }),
  tasks: [saveDraft],
};

export function createDraftCatalog(baseRaw) {
  return defineSemanticCatalog(baseRaw, draftSemantics);
}
