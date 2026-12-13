import { Buffer } from "node:buffer";
import { isOperationScalarType, operationIdentifier, qualifiedOperationName, type OperationScalarType } from "../operations/schema.js";
import { exact } from "./worker-protocol.js";

export type CompileDiagnosticsVersion = "v1" | "v2";

interface CompileLocation {
  readonly phase: "compile";
  readonly operation: string;
  /** Half-open UTF-8 byte offsets in the submitted program. */
  readonly span: { readonly start: number; readonly end: number };
}

export type OperationCompileDiagnostic = CompileLocation & (
  | { readonly code: "unknown_operation" }
  | { readonly code: "argument_type_mismatch"; readonly parameter: string;
      readonly expected: OperationScalarType; readonly actual: OperationScalarType }
);

export class NodeOperationCompileError extends Error {
  constructor(message: string, readonly diagnostic: OperationCompileDiagnostic) {
    super(message);
    this.name = "NodeOperationCompileError";
  }
}

/** Content-free compile failures available with the v2 worker option. */
export type OperationCompileReason =
  | { readonly phase: "compile"; readonly code: "syntax_call_depth_exceeded" }
  | { readonly phase: "compile"; readonly code: "control_source_rejected";
      readonly reason: "call_limit" | "node_limit" | "depth_limit" };

export class NodeOperationCompileReasonError extends Error {
  constructor(message: string, readonly diagnostic: OperationCompileReason) {
    super(message);
    this.name = "NodeOperationCompileReasonError";
  }
}

function invalid(): never { throw new Error("node_worker_invalid_diagnostic"); }

/** The enclosing frame was decoded as strict v4 JSON. Retain only admitted diagnostic fields. */
export function readCompileDiagnostic(value: unknown, source: string,
  version: CompileDiagnosticsVersion): OperationCompileDiagnostic | OperationCompileReason {
  const code = value && typeof value === "object" && "code" in value && value.code;
  if (version === "v2" && code === "syntax_call_depth_exceeded") {
    exact(value, ["phase", "code"]);
    if (value.phase !== "compile") return invalid();
    return Object.freeze({ phase: "compile", code });
  }
  if (version === "v2" && code === "control_source_rejected") {
    exact(value, ["phase", "code", "reason"]);
    const { reason } = value;
    if (value.phase !== "compile" || (reason !== "call_limit" && reason !== "node_limit" && reason !== "depth_limit")) return invalid();
    return Object.freeze({ phase: "compile", code, reason });
  }
  const common = ["phase", "code", "operation", "span"];
  const mismatch = code === "argument_type_mismatch";
  exact(value, mismatch ? [...common, "parameter", "expected", "actual"] : common);
  if (value.phase !== "compile" || !qualifiedOperationName(value.operation)) return invalid();
  exact(value.span, ["start", "end"]);
  const { start, end } = value.span;
  const bytes = Buffer.from(source);
  if (typeof start !== "number" || typeof end !== "number" || start < 0 || end <= start || end > bytes.length
    || (bytes[start]! & 0xc0) === 0x80 || (end < bytes.length && (bytes[end]! & 0xc0) === 0x80)) return invalid();
  const span = Object.freeze({ start, end });
  if (code === "unknown_operation") {
    return Object.freeze({ phase: "compile", code, operation: value.operation, span });
  }
  if (!mismatch || !operationIdentifier(value.parameter) || !isOperationScalarType(value.expected)
    || !isOperationScalarType(value.actual) || value.expected === value.actual) return invalid();
  return Object.freeze({ phase: "compile", code: "argument_type_mismatch", operation: value.operation, span,
    parameter: value.parameter, expected: value.expected, actual: value.actual });
}
