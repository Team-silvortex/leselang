import { fields, proposal } from "../agent/data.js";
import type { WorkflowPlan } from "../agent/session.js";
import { decode, list, record, text, type Json } from "../semantics/json.js";
import type { OperationSchema } from "./index.js";
import { isOperationScalarType, operationIdentifier, qualifiedOperationName, type OperationScalarType } from "./schema.js";

type Effect = "read" | "write";
type Declaration = OperationSchema & { readonly effect: Effect };

export interface OperationTaskInfo {
  readonly id: string;
  readonly summary: string;
  readonly parameters: Readonly<Record<string, "string">>;
  readonly result: OperationScalarType;
  readonly steps: readonly string[];
  readonly capabilities: readonly string[];
  readonly effect: Effect;
}

export interface OperationTaskCatalog {
  readonly schema_version: 1;
  readonly profile: "lese.tasks";
  readonly tasks: readonly OperationTaskInfo[];
}

export interface PreparedOperationInterface {
  readonly operations: readonly Declaration[];
  readonly catalog: OperationTaskCatalog;
  prepare(task: string, args: unknown): WorkflowPlan;
}

function check(valid: unknown, reason: string): asserts valid {
  if (!valid) throw new Error("invalid_operation_interface: " + reason);
}

function operation(raw: Json): Declaration {
  const op = record(raw, ["name", "parameters", "result", "capability", "effect"]);
  const { name, capability, result, effect } = op;
  check(qualifiedOperationName(name) && qualifiedOperationName(capability), "operation or capability");
  check(isOperationScalarType(result) && (effect === "read" || effect === "write"), "result or effect");
  const args = Object.entries(record(op.parameters));
  check(args.length <= 8, "parameter count");
  const parameters: Record<string, OperationScalarType> = Object.create(null);
  for (const [key, type] of args) {
    check(operationIdentifier(key) && isOperationScalarType(type), "parameter");
    parameters[key] = type;
  }
  return Object.freeze({ name, parameters: Object.freeze(parameters), result, capability, effect });
}

// Parameter maps have no ordering. Only the source extractor knows the target's
// positional argument order. The generated Lese calls always use names.
function program(steps: Declaration[], inputs: string[]): string {
  let body = "";
  for (let i = steps.length - 1; i >= 0; i--) {
    const op = steps[i]!;
    const args = i === 0 ? inputs.map(key => key + ": " + key).join(", ")
      : Object.keys(op.parameters)[0] + ": _lese_" + (i - 1);
    const call = op.name + "(" + args + ")";
    body = body ? "bind(_lese_" + i + ": " + call + ", body: " + body + ")" : call;
  }
  return "fn main(" + inputs.map(key => key + ": string").join(", ") + ") = " + body;
}

/** Validate an owned v1 descriptor once. No handler, grant or program input is read here. */
export function prepareOperationInterface(value: unknown): PreparedOperationInterface {
  const root = record(decode(value, 256 * 1024), ["schema_version", "profile", "operations", "tasks"]);
  check(root.schema_version === 1n && root.profile === "lese.interface", "version or profile");
  const operations = Object.freeze(list(root.operations, 32, true).map(operation));
  const byName = new Map(operations.map(op => [op.name, op]));
  check(byName.size === operations.length, "duplicate operation");
  const plans = new Map<string, { source: string; summary: string; inputs: string[] }>();
  const tasks = list(root.tasks, 32, true).map((raw): OperationTaskInfo => {
    const row = record(raw, ["id", "summary", "steps"]);
    const { id } = row;
    check(operationIdentifier(id) && !plans.has(id), "invalid or duplicate task");
    const summary = text(row.summary, 1024);
    check(summary.trim().length > 0 && !summary.includes("\0"), "task summary");
    const sequence = list(row.steps, 8, true).map(name => {
      const op = typeof name === "string" && byName.get(name);
      check(op, "unknown step");
      return op;
    });
    check(new Set(sequence).size === sequence.length, "repeated step");
    const first = sequence[0]!;
    const inputs = Object.keys(first.parameters).sort();
    check(inputs.every(key => first.parameters[key] === "string"), "task inputs must be strings");
    for (let i = 1; i < sequence.length; i++) {
      const types = Object.values(sequence[i]!.parameters);
      check(types.length === 1 && types[0] === sequence[i - 1]!.result, "step type mismatch");
    }
    plans.set(id, { source: program(sequence, inputs), summary, inputs });
    return Object.freeze({ id, summary, parameters: first.parameters as OperationTaskInfo["parameters"],
      steps: Object.freeze(sequence.map(op => op.name)), result: sequence.at(-1)!.result,
      capabilities: Object.freeze([...new Set(sequence.map(op => op.capability))]),
      effect: sequence.some(op => op.effect === "write") ? "write" : "read" });
  });
  const catalog: OperationTaskCatalog = Object.freeze({ schema_version: 1, profile: "lese.tasks", tasks: Object.freeze(tasks) });
  return Object.freeze({ operations, catalog,
    prepare(task: string, args: unknown) {
      const plan = plans.get(task);
      check(plan, "unknown task");
      return proposal({ task, summary: plan.summary, source: plan.source, inputMode: "named_strings",
        arguments: fields(args, plan.inputs) });
    },
  });
}
