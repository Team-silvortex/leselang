import { Buffer } from "node:buffer";
import { isOperationScalarType, operationIdentifier, qualifiedOperationName, type OperationScalarType } from "../operations/schema.js";
import { exact } from "./worker-protocol.js";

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

function invalid(): never { throw new Error("node_worker_invalid_diagnostic"); }

/** The enclosing frame was decoded as strict v4 JSON. Retain only admitted diagnostic fields. */
export function readCompileDiagnostic(value: unknown, source: string): OperationCompileDiagnostic {
  const common = ["phase", "code", "operation", "span"];
  const mismatch = !!value && typeof value === "object" && "code" in value && value.code === "argument_type_mismatch";
  exact(value, mismatch ? [...common, "parameter", "expected", "actual"] : common);
  if (value.phase !== "compile" || !qualifiedOperationName(value.operation)) return invalid();
  exact(value.span, ["start", "end"]);
  const { start, end } = value.span;
  const bytes = Buffer.from(source);
  if (typeof start !== "number" || typeof end !== "number" || start < 0 || end <= start || end > bytes.length
    || (bytes[start]! & 0xc0) === 0x80 || (end < bytes.length && (bytes[end]! & 0xc0) === 0x80)) return invalid();
  const span = Object.freeze({ start, end });
  if (value.code === "unknown_operation") {
    return Object.freeze({ phase: "compile", code: value.code, operation: value.operation, span });
  }
  if (!mismatch || !operationIdentifier(value.parameter) || !isOperationScalarType(value.expected)
    || !isOperationScalarType(value.actual) || value.expected === value.actual) return invalid();
  return Object.freeze({ phase: "compile", code: "argument_type_mismatch", operation: value.operation, span,
    parameter: value.parameter, expected: value.expected, actual: value.actual });
}
