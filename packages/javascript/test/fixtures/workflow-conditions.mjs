import assert from "node:assert/strict";
import { AgentWorkflowSession, prepareSemanticWorkflow } from "@leselang/bridge";

export const exact = (value) => typeof value === "bigint" ? String(value)
  : Array.isArray(value) ? `[${value.map(exact).join(",")}]`
  : value !== null && typeof value === "object" ? `{${Object.entries(value).map(([k, v]) => `${JSON.stringify(k)}:${exact(v)}`).join(",")}}`
  : JSON.stringify(value);
const field = (name) => [{ kind: "field", name }];
const scalar = (name, scalar_type) => ({ kind: "scalar", path: field(name), scalar_type });
const literal = (kind, value) => ({ kind: "literal", value: { kind, value } });
const equal = (id, left, right) => ({ id, left, relation: { kind: "equal" }, right });
export function catalog() {
  const kinds = { read_text: "string", read_count: "integer", read_flag: "boolean", no_result: "none", write_text: "string" };
  const operations = Object.entries(kinds).map(([id, kind]) => ({
    name: `sample.${id}`, required_capability: "sample",
    parameters: id === "write_text" ? [{ name: "content", required: true, types: [{ kind: "scalar", name: "string" }] }] : [],
    result: { kind: "scalar", name: kind },
  }));
  return exact({ schema_version: 1, protocol_version: 1, catalog_version: 1, profile: "requirements.fixture",
    native_types: [], operations, semantics: { version: 2,
      operations: operations.map((op) => ({ operation: op.name, summary: op.name,
        effect: op.name.endsWith("write_text") ? "write" : "read", completion: "value" })),
      tasks: Object.entries(kinds).map(([id, kind]) => ({
        id, summary: id, inputs: id === "write_text" ? [{ name: "content", scalar_type: "string" }] : [],
        execution: id === "write_text" ? "named_text" : "no_text",
        steps: [{ kind: "call", binding: "observed", operation: `sample.${id}`,
          arguments: id === "write_text" ? [{ name: "content", value: { kind: "input", name: "content" } }] : [] }],
        result: { kind: "binding", name: "observed" },
        verification: { kind: "requirement_report", max_fuel: 100, require_verified: false,
          result: kind === "none" ? { kind: "none" } : id === "write_text" ? { kind: "string", value: "saved" }
            : { kind: "observed", scalar_type: kind, path: field("observed_value") },
          predicates: [equal("proof", scalar("proof", "boolean"), literal("boolean", true)),
            ...(id === "write_text" ? [equal("saved", scalar("saved", "string"), { kind: "input", name: "content" })] : [])],
        },
      })),
    },
  });
}
export const read = (task = "read_text") => ({ task, arguments: {} });
export const requireResult = (fromStep = 0, format = "string", equals = "expected") => ({ fromStep, format, equals });
export const write = (requires, content = "replacement") => ({ task: "write_text", arguments: { content }, ...(requires ? { requires } : {}) });
export function deferred() {
  let resolve;
  const promise = new Promise((yes) => { resolve = yes; });
  return { promise, resolve };
}
export async function until(predicate) {
  for (let index = 0; index < 100 && !predicate(); index++) await Promise.resolve();
  assert.ok(predicate(), "expected stage reached");
}
export function fixture(steps = [read(), write(requireResult())], options = {}) {
  const raw = options.catalog ?? catalog();
  const calls = { describe: 0, execute: 0, verify: 0 };
  const writes = [], plans = [];
  const values = { read_text: options.string ?? "expected", read_count: options.integer ?? 3n,
    read_flag: options.boolean ?? true, no_result: null, write_text: "saved" };
  const kinds = { read_text: "string", read_count: "integer", read_flag: "boolean", no_result: "none", write_text: "string" };
  const report = (plan) => exact({ schema_version: 1, profile: "requirements.fixture", kind: "requirement_report",
    effects: 1, fuel_remaining: 99, result: { type: kinds[plan.task], value: values[plan.task] },
    observed_value: values[plan.task], proof: true, ...(plan.task === "write_text" ? { saved: plan.arguments.content } : {}) });
  const session = new AgentWorkflowSession({
    provider: {
      async plan() { return options.plan ?? prepareSemanticWorkflow(raw, steps, options.decision); },
      ...(options.choose ? { choose: options.choose } : {}),
    },
    host: {
      ...(options.guard ? { captureWorkflowGuard: options.guard } : {}),
      async describe(signal) { calls.describe++; return options.describe ? options.describe(raw, calls.describe, signal) : raw; },
      async execute(plan, signal) {
        calls.execute++; plans.push(plan);
        if (plan.task === "write_text") writes.push(plan.arguments.content);
        return options.execute ? options.execute(plan, signal, report(plan), calls.execute) : report(plan);
      },
      async verify(value, plan, signal) {
        calls.verify++; return options.verify ? options.verify(value, plan, signal, calls.verify) : true;
      },
    },
    onEvent(state) { options.event?.(state, session); },
  });
  return { session, calls, writes, plans, raw, report };
}
