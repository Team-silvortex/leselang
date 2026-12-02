import { defineRegisteredTask } from "@leselang/bridge";

function field(phase, control, name) {
  return [
    { kind: "field", name: phase },
    { kind: "match", field: "identifier", value: control },
    { kind: "field", name },
  ];
}

const at = (phase, control, name) => ({ kind: "path", path: field(phase, control, name) });
const equal = (id, left, right) => ({ id, left, relation: { kind: "equal" }, right });

function verify(control, name, scalar_type, predicates) {
  return {
    kind: "javascript_task_run", max_fuel: 10_000, require_verified: false,
    result: { kind: "observed", scalar_type, path: field("objects_after", control, name) },
    predicates,
  };
}

const callSteps = [
  { kind: "click_control", control: "advance", binding: "call" },
  { kind: "read_control", control: "display", binding: "screen" },
];
const callPredicates = [
  { id: "called_once", left: at("objects_before", "advance", "clicks"),
    relation: { kind: "increased_by", amount: 1 }, right: at("objects_after", "advance", "clicks") },
  equal("display_matches_call", at("objects_after", "display", "value"), at("objects_after", "advance", "value")),
];
const advance = defineRegisteredTask({
  id: "advance_queue", summary: "叫下一号，确认显示屏与叫号记录一致，返回累计叫号次数。",
  inputs: [], execution: "no_text", failure: { kind: "integer", value: 0 }, steps: callSteps,
  result: { kind: "field", binding: "call", name: "clicks" },
  verification: verify("advance", "clicks", "integer", callPredicates),
});
const callTicket = defineRegisteredTask({
  id: "call_ticket", summary: "叫下一号并读回本次叫号的屏显号码。",
  inputs: [], execution: "no_text", failure: { kind: "string", value: "" }, steps: callSteps,
  result: { kind: "field", binding: "screen", name: "value" },
  verification: verify("display", "value", "string", callPredicates),
});
const inspect = defineRegisteredTask({
  id: "inspect_queue", summary: "查看显示屏上的号码，保持叫号次数和屏幕内容不变。",
  inputs: [], execution: "no_text", failure: { kind: "string", value: "" },
  steps: [{ kind: "read_control", control: "display", binding: "screen" }],
  result: { kind: "field", binding: "screen", name: "value" },
  verification: verify("display", "value", "string", [
    equal("count_unchanged", at("objects_before", "advance", "clicks"), at("objects_after", "advance", "clicks")),
    equal("display_unchanged", at("objects_before", "display", "value"), at("objects_after", "display", "value")),
  ]),
});

export const queueSemantics = {
  version: 2,
  operations: [
    { operation: "gui.find", summary: "查找已注册的叫号按钮或显示屏。", effect: "read", completion: "value" },
    { operation: "gui.observe", summary: "读取叫号记录或显示屏。", effect: "read", completion: "value" },
    { operation: "gui.click", summary: "向叫号台提交一次叫号。", effect: "write", completion: "submission" },
  ],
  tasks: [advance, inspect, callTicket],
};
