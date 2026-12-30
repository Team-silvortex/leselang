/** Check fresh host evidence against the task's admitted report contract. */
import { verificationResultType, type Catalog } from "./catalog.js";
import { bool, decode, encoder, equal, fail, list, record, require_, text, uint, U64_MAX, type Json, type RecordValue, type ScalarType } from "./json.js";
import { rejectVerification, VERIFICATION_SUCCESS, type VerificationFailureCode, type VerificationResult } from "../verification.js";

function scalar(value: Json | undefined, type: ScalarType): Json {
  if (value === undefined) fail("missing report scalar");
  switch (type) {
    case "integer": uint(value); break;
    case "boolean": bool(value); break;
    case "string": text(value, 4096); break;
    case "none": require_(value === null, "report none"); break;
    case "optional_string": if (value !== null) text(value, 4096); break;
    case "string_list": {
      const values = list(value, 64); let length = 0;
      for (const value of values) length += encoder.encode(text(value, 4096)).length;
      require_(length <= 4096, "string list bound"); break;
    }
  }
  return value;
}
function literalJson(value: Json | undefined): Json {
  const data = record(value); return data.kind === "none" ? null : data.value!;
}

/** A uniqueness proof belongs to one collection in this single, owned report. */
class ReportPaths {
  private selections?: Map<Json[], Map<string, Map<string, RecordValue>>>;

  constructor(private readonly report: RecordValue) {}

  read(segments: Json[]): Json | undefined {
    let value: Json = this.report;
    for (const raw of segments) {
      const segment = record(raw);
      if (segment.kind === "field") {
        const fields = record(value);
        if (!Object.hasOwn(fields, segment.name as string)) fail("missing report field");
        value = fields[segment.name as string]!;
      } else {
        const match = this.select(list(value, 65_536), segment.field as string, segment.value as string);
        if (match === undefined) return undefined;
        value = match;
      }
    }
    return value;
  }

  private select(rows: Json[], field: string, expected: string): RecordValue | undefined {
    let fields = this.selections?.get(rows);
    let values = fields?.get(field);
    const cached = values?.get(expected);
    if (cached !== undefined) return cached;

    let match: RecordValue | undefined;
    for (const row of rows) {
      if (row === null || typeof row !== "object" || Array.isArray(row) || row[field] !== expected) continue;
      if (match !== undefined) return undefined;
      match = row;
    }
    if (match === undefined) return undefined;
    if (!fields) {
      this.selections ??= new Map();
      fields = new Map();
      this.selections.set(rows, fields);
    }
    if (!values) {
      values = new Map();
      fields.set(field, values);
    }
    values.set(expected, match);
    return match;
  }
}
function reportTerm(paths: ReportPaths, value: Json | undefined, args: Readonly<Record<string, string>>): Json | undefined {
  const term = record(value);
  if (term.kind === "literal") return literalJson(term.value);
  if (term.kind === "input") return args[term.name as string]!;
  const selected = paths.read(list(term.path, 8));
  if (selected === undefined) return undefined;
  if (term.kind === "length") return BigInt(list(selected, 65_536).length);
  if (term.kind === "scalar") return scalar(selected, term.scalar_type as ScalarType);
  return selected;
}
const executionCodes = new Set<VerificationFailureCode>([
  "execution_failed", "execution_object_unavailable", "execution_fuel_exhausted",
  "execution_deadline_exceeded", "execution_scope_closed", "execution_cancelled",
]);

/** Only an explicitly selected host contract gives these otherwise ordinary fields meaning. */
function executionFailure(report: RecordValue): VerificationResult | undefined {
  const hasStatus = Object.hasOwn(report, "status"), hasFailure = Object.hasOwn(report, "execution_failure");
  if (!hasStatus && !hasFailure) return undefined;
  try {
    require_(report.status === "failed" || report.status === "cancelled", "execution report status");
    text(report.error, 4096, true);
    bool(report.possible_partial_effects);
    let code: VerificationFailureCode = report.status === "cancelled" ? "execution_cancelled" : "execution_failed";
    if (hasFailure) {
      const marker = record(report.execution_failure, ["code"]);
      require_(typeof marker.code === "string" && executionCodes.has(marker.code as VerificationFailureCode), "execution failure code");
      code = marker.code as VerificationFailureCode;
      require_((report.status === "cancelled") === (code === "execution_cancelled"), "execution failure status mismatch");
    }
    return rejectVerification(code);
  } catch { return rejectVerification("invalid_report"); }
}

const REPORT_LIMIT = 128 * 1024;

/** Retain bounded diagnostic text verbatim, including malformed reports. */
export function retainReport(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > REPORT_LIMIT) return null;
  // Even a lone surrogate encodes to at most three bytes per UTF-16 unit.
  return raw.length * 3 <= REPORT_LIMIT || encoder.encode(raw).length <= REPORT_LIMIT ? raw : null;
}

/** Decode and bound all fields, including extensions outside the admitted predicates. */
export function readReport(raw: unknown): RecordValue | null {
  try {
    return record(decode(raw, REPORT_LIMIT, 4096));
  } catch { return null; }
}

export function verifyReport(catalog: Catalog, task: RecordValue, args: Readonly<Record<string, string>>, effects: number, report: RecordValue,
  executionReports?: "v1"): VerificationResult {
  const contract = record(task.verification);
  try {
    require_(uint(report.schema_version) === 1n && report.profile === catalog.profile && report.kind === contract.kind, "report identity");
  } catch { return rejectVerification("report_identity_mismatch"); }
  if (executionReports === "v1") {
    const failed = executionFailure(report);
    if (failed) return failed;
  }
  try {
    require_(uint(report.effects) === BigInt(effects) && uint(report.fuel_remaining) <= uint(contract.max_fuel), "report budget");
  } catch { return rejectVerification("report_budget_mismatch"); }
  if (contract.require_verified && report.verified !== true) return rejectVerification("host_verification_missing");
  const expected = record(contract.result), resultType = verificationResultType(expected, catalog.semanticVersion);
  let actual: Json;
  try {
    const result = record(report.result);
    if (expected.kind === "observed") {
      require_(result.type === resultType && Object.hasOwn(result, "value"), "typed observed result");
      actual = scalar(result.value, resultType);
    } else {
      require_(result.type === resultType && Object.hasOwn(result, "value") && equal(result.value!, literalJson(expected)), "typed report result");
      actual = result.value!;
    }
  } catch { return rejectVerification("result_mismatch"); }
  const paths = new ReportPaths(report);
  if (expected.kind === "observed") {
    let evidence: Json;
    try { evidence = scalar(paths.read(list(expected.path, 8, true)), resultType); }
    catch { return rejectVerification("result_evidence_invalid"); }
    if (!equal(actual, evidence)) return rejectVerification("result_evidence_mismatch");
  }
  for (const raw of list(contract.predicates, 64)) {
    const predicate = record(raw), relation = record(predicate.relation);
    let satisfied: boolean;
    try {
      const left = reportTerm(paths, predicate.left, args);
      if (left === undefined) return rejectVerification("predicate_evidence_invalid", predicate.id as string);
      const right = reportTerm(paths, predicate.right, args);
      if (right === undefined) return rejectVerification("predicate_evidence_invalid", predicate.id as string);
      if (relation.kind === "equal") satisfied = equal(left, right);
      else if (relation.kind === "at_most") satisfied = uint(left) <= uint(right);
      else { const sum = uint(left) + uint(relation.amount); satisfied = sum <= U64_MAX && sum === uint(right); }
    } catch { return rejectVerification("predicate_evidence_invalid", predicate.id as string); }
    if (!satisfied) return rejectVerification("predicate_failed", predicate.id as string);
  }
  return VERIFICATION_SUCCESS;
}

