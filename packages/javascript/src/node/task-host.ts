import { isDeepStrictEqual } from "node:util";
import { fields } from "../agent/data.js";
import type { OperationInterruption } from "../agent/interruption.js";
import { AgentSession, type WorkflowPlan } from "../agent/session.js";
import { prepareOperationInterface, type OperationTaskCatalog, type OperationTaskInfo,
  type OperationRegistry, type OperationWireValue } from "../operations/index.js";
import { commitOnlyRegistries, registrySchemas } from "../operations/schema.js";
import { createTaskOperationHost, grantChecker, type NodeOperationHostOptions, type OperationTaskReport } from "./operation-host.js";
import { exact } from "./worker-protocol.js";

type Report = OperationTaskReport<"lese.operations">;

export type NodeTaskHostOptions = Omit<Extract<NodeOperationHostOptions, { profile: "lese.operations" }>, "profile"> & {
  readonly descriptor: unknown;
};

export type NodeTaskOutcome =
  | { readonly status: "verified"; readonly possiblePartialEffects: false;
      readonly result: Report["result"]; readonly effects: number; readonly fuel_remaining: number }
  | { readonly status: "failed" | "cancelled"; readonly possiblePartialEffects: boolean;
      readonly error: "agent_task_cancelled" | "task_execution_failed" | "application_verification_failed" | "task_delivery_withheld";
      readonly interruption?: OperationInterruption };

export interface NodeTaskHost {
  discover(): OperationTaskCatalog;
  invoke(task: string, args: Readonly<Record<string, string>>): Promise<NodeTaskOutcome>;
  cancel(): boolean;
  close(): void;
}

interface Invocation {
  readonly session: AgentSession;
  readonly task: OperationTaskInfo;
  readonly plan: WorkflowPlan;
  cursor: number;
  previous?: OperationWireValue;
  report?: Report;
}

/** Expose declared tasks, keeping the registry, generated programs and raw reports private. */
export function createNodeTaskHost(options: NodeTaskHostOptions): NodeTaskHost {
  const { descriptor, registry, verify, ...policy } = options;
  if (typeof verify !== "function") throw new Error("operation_invalid_host_options");
  const prepared = prepareOperationInterface(descriptor);
  const declared = registry.describe();
  const hasTaskGrants = grantChecker(policy.grants, new Set(declared.map(op => op.capability)));
  if (declared.length !== prepared.operations.length || prepared.operations.some(op => {
    const bound = declared.find(item => item.name === op.name);
    return !bound || bound.result !== op.result || bound.capability !== op.capability ||
      !isDeepStrictEqual(fields(bound.parameters), op.parameters);
  })) throw new Error("operation_registry_mismatch");

  // Only the SDK owns immutable declarations. Custom schemas stay live.
  const parameterNames = registrySchemas.has(declared)
    ? new Map(declared.map(op => [op.name, Object.keys(op.parameters)])) : undefined;
  let closed = false;
  let active: Invocation | undefined;
  const taskRegistry: OperationRegistry = {
    describe: () => declared,
    async dispatch(name, args, authority) {
      // An invocation can use only its own steps and wire values, even if the
      // underlying registry offers other operations with the same capability.
      const run = active;
      if (!run || name !== run.task.steps[run.cursor]) throw new Error("task_step_mismatch");
      const keys = parameterNames?.get(name) ?? Object.keys(declared.find(op => op.name === name)!.parameters);
      // This private wrapper receives only plain data from the strict worker
      // decoder. Check the exact keys in place. The registry owns handler inputs.
      exact(args, keys);
      for (const key of keys) {
        if (!isDeepStrictEqual(args[key], run.cursor ? run.previous : run.plan.arguments[key])) {
          throw new Error("task_argument_mismatch");
        }
      }
      const value = await registry.dispatch(name, args, authority);
      run.previous = value;
      run.cursor++;
      return value;
    },
  };
  // This wrapper only forwards the authority to the captured registry.
  if (commitOnlyRegistries.has(registry)) commitOnlyRegistries.add(taskRegistry);
  const host = createTaskOperationHost({ ...policy, profile: "lese.operations", registry: taskRegistry,
    verify(evidence) {
      const run = active, { report } = evidence;
      if (!run || run.cursor !== run.task.steps.length || report.effects !== run.cursor ||
          report.result.type !== run.task.result || !isDeepStrictEqual(report.result.value, run.previous)) return false;
      run.report = report;
      return verify(evidence);
    },
  });
  function authorized(task: OperationTaskInfo): boolean {
    try {
      return hasTaskGrants(task.capabilities) && !closed;
    } catch { return false; }
  }
  async function invoke(id: string, args: Readonly<Record<string, string>>): Promise<NodeTaskOutcome> {
    if (closed) throw new Error("task_host_closed");
    if (active) throw new Error("task_host_busy");
    const plan = prepared.prepare(id, args);
    const task = prepared.catalog.tasks.find(task => task.id === id)!;
    const session = new AgentSession({ host, provider: { async plan() {
      // Refuse a known missing grant before entering execute. The execution,
      // commit and final delivery checks still use current permissions.
      if (!authorized(task)) throw new Error("task_permission_denied");
      return plan;
    } } });
    const run: Invocation = { session, task, plan, cursor: 0 };
    active = run;
    try {
      const { status, possiblePartialEffects, report, interruption } = await session.submit(id);
      // A thrown application error may contain the very result the verifier withheld.
      if (status !== "verified") return { status, possiblePartialEffects,
        error: status === "cancelled" ? "agent_task_cancelled"
          : report === undefined ? "task_execution_failed" : "application_verification_failed",
        ...(interruption && { interruption }) };
      if (!authorized(task)) return { status: "failed", possiblePartialEffects: true, error: "task_delivery_withheld" };
      const { result, effects, fuel_remaining } = run.report!;
      return { status, possiblePartialEffects: false, result: { ...result }, effects, fuel_remaining };
    } finally {
      active = undefined;
    }
  }
  return Object.freeze({
    discover: () => prepared.catalog, invoke,
    cancel: () => active?.session.cancel() ?? false,
    close() { closed = true; active?.session.cancel(); host.close(); },
  });
}
