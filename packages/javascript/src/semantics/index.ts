/** Host-authored, bounded semantic tasks. This module never executes an Effect. */
import type { WorkflowPlan } from "../agent/session.js";
import { taskInputs, validate } from "./catalog.js";
import { decode, encoder, fail, list, record, text, type RecordValue } from "./json.js";
import { generate } from "./source.js";
import { readReport, verifyReport } from "./report.js";
import { rejectVerification, type VerificationResult } from "../verification.js";

export interface SemanticTaskInfo {
  readonly id: string;
  readonly summary: string;
  readonly inputName?: string;
  /** Present only for v3, including the empty list of a no-input task. */
  readonly inputNames?: readonly string[];
}

export interface PreparedSemanticTask {
  readonly plan: WorkflowPlan;
  readonly expectedEffects: number;
  readonly checks: readonly string[];
  /** Check host evidence against the admitted task, independently of provider claims. */
  verify(report: unknown): boolean;
  /** Identify the earliest failed check without exposing report values. */
  verifyDetailed(report: unknown): VerificationResult;
}

export interface SemanticCatalog {
  readonly profile: string;
  readonly tasks: readonly SemanticTaskInfo[];
  prepare(task: string, arguments_: Readonly<Record<string, string>>): PreparedSemanticTask;
}

/** Trusted report policy, separate from model-selected plans and catalog bytes. */
export interface SemanticReportOptions {
  /** Explicitly interpret the bounded v1 execution-failure report contract. */
  readonly executionReports?: "v1";
}

function reportConfiguration(options: SemanticReportOptions | undefined): "v1" | undefined {
  if (options === undefined) return undefined;
  if (!options || typeof options !== "object" || Array.isArray(options)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(options))) fail("report options");
  const keys = Reflect.ownKeys(options);
  if (keys.some((key) => key !== "executionReports")) fail("report options");
  const field = Object.getOwnPropertyDescriptor(options, "executionReports");
  if (!field) return undefined;
  if (!field.enumerable || !("value" in field) || (field.value !== undefined && field.value !== "v1")) fail("report options");
  return field.value;
}

/**
 * Validate semantics v1/v2/v3 without a profile-specific strategy or runtime action.
 * Raw JSON preserves duplicate-key and u64 checks; decoded objects must contain
 * only exact safe Number integers. Returned plans contain strings, never BigInt.
 */
export function prepareSemanticCatalog(value: unknown, options?: SemanticReportOptions): SemanticCatalog {
  const { profile, tasks, prepare } = compileSemanticCatalog(value, options);
  return Object.freeze({ profile, tasks,
    prepare(task: string, arguments_: Readonly<Record<string, string>>): PreparedSemanticTask {
      const { plan, expectedEffects, checks, checkReport } = prepare(task, arguments_);
      const verifyDetailed = (raw: unknown) => {
        const report = readReport(raw);
        return report === null ? rejectVerification("invalid_report") : checkReport(report);
      };
      return Object.freeze({ plan, expectedEffects, checks, verifyDetailed,
        verify: (raw: unknown) => verifyDetailed(raw).verified });
    },
  });
}

/** Internal callers may share a readReport result with independent evidence checks. */
export function compileSemanticCatalog(value: unknown, options?: SemanticReportOptions) {
  const executionReports = reportConfiguration(options);
  const catalog = validate(decode(value, 256 * 1024));
  // Source depends only on this catalog's owned declarations (at most eight tasks).
  const sources = new Map<string, string>();
  const tasks = Object.freeze([...catalog.tasks.values()].map((task): SemanticTaskInfo => {
    const inputs = taskInputs(task, catalog.semanticVersion);
    return Object.freeze({ id: task.id as string, summary: task.summary as string,
      ...(catalog.semanticVersion === 3n ? { inputNames: Object.freeze(inputs) } : inputs.length ? { inputName: inputs[0]! } : {}) });
  }));
  return Object.freeze({
    profile: catalog.profile, tasks,
    prepare(taskId: string, arguments_: Readonly<Record<string, string>>) {
      const task = catalog.tasks.get(taskId);
      if (!task) fail("undeclared task");
      const inputs = taskInputs(task, catalog.semanticVersion);
      // A valid 4 KiB input may require 24 KiB of JSON string escapes.
      const raw = record(decode(arguments_, catalog.semanticVersion === 3n ? 128 * 1024 : 32 * 1024), inputs);
      const args: Record<string, string> = Object.create(null);
      let bytes = 0;
      for (const input of inputs) {
        args[input] = text(raw[input], 4096);
        bytes += encoder.encode(args[input]).length;
        if (catalog.semanticVersion === 3n && args[input].includes("\0")) fail("task input contains NUL");
      }
      if (catalog.semanticVersion === 3n && bytes > 16 * 1024) fail("task argument total bound");
      Object.freeze(args);
      let source = sources.get(taskId);
      if (source === undefined) {
        source = generate(catalog, task);
        sources.set(taskId, source);
      }
      const plan: WorkflowPlan = Object.freeze({ task: taskId, summary: task.summary as string, source, arguments: args,
        ...(catalog.semanticVersion === 3n ? { inputMode: "named_strings" as const } : {}) });
      const expectedEffects = list(task.steps, 21).filter((step) => record(step).kind === "call").length;
      const checks = Object.freeze(list(record(task.verification).predicates, 64).map((predicate) => record(predicate).id as string));
      return { plan, expectedEffects, checks,
        checkReport: (report: RecordValue) => verifyReport(catalog, task, args, expectedEffects, report, executionReports) };
    },
  });
}
