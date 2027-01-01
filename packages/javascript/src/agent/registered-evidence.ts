import { fitsUtf8, textBytes } from "./data.js";
import type { WorkflowPlan } from "./session.js";
import type { RegisteredApplicationObservation } from "./registered-application.js";
import { list, record, uint, type Json, type RecordValue } from "../semantics/json.js";

const evidenceLimit = 128 * 1024;
const inventoryFields = ["clicks", "editable", "enabled", "identifier", "role", "title", "value"];
const inventoryKeyBytes = inventoryFields.reduce((bytes, key) => bytes + key.length, 0);
const controlFields = inventoryFields.filter(key => key !== "identifier");
const textFields = ["identifier", "role", "title", "value"] as const;

interface CapturedControl {
  readonly prototype: object | null;
  readonly fields: PropertyDescriptorMap;
  readonly identifier: string;
}

/** Detach bounded application data without calling getters or coercions. */
function ownEvidence(value: unknown, rows?: { captured: boolean; exact: boolean }): unknown {
  // The same depth limit as json() bounds the active path to 33 objects.
  const ancestors: object[] = [];
  let nodes = 0;
  let bytes = 0;
  function copy(value: unknown, depth: number, knownAsciiKey = false): unknown {
    if (++nodes > 8192 || depth > 32) throw new Error("invalid_application_evidence");
    if (value === null || typeof value === "boolean") return value;
    if (typeof value === "number" && Number.isSafeInteger(value)) return value;
    if (typeof value === "string") {
      bytes += knownAsciiKey ? value.length : textBytes(value, evidenceLimit - bytes, "application_evidence");
      if (bytes > evidenceLimit) throw new Error("invalid_application_evidence");
      return value;
    }
    if (typeof value !== "object" || value === null || ancestors.includes(value)) throw new Error("invalid_application_evidence");
    ancestors.push(value);
    try {
      if (Array.isArray(value)) {
        // The application builds a fresh, dense outer list of at most 64
        // controls. Only that list is ours. Its values still need full checks.
        if (rows?.captured && depth === 0) {
          return value.map(control => copy(control, 1));
        }
        if (value.length > 8192 || Reflect.ownKeys(value).length !== value.length + 1) throw new Error("invalid_application_evidence");
        return Array.from({ length: value.length }, (_, index) => {
          const field = Object.getOwnPropertyDescriptor(value, String(index));
          if (!field || !("value" in field) || !field.enumerable) throw new Error("invalid_application_evidence");
          return copy(field.value, depth + 1);
        });
      }
      // Only the application reader supplies captured descriptors, one record
      // per top-level control. Nested values still go through ordinary checks.
      const captured = rows?.captured && depth === 1 ? value as CapturedControl : undefined;
      const prototype = captured ? captured.prototype : Object.getPrototypeOf(value);
      if (prototype !== Object.prototype && prototype !== null) throw new Error("invalid_application_evidence");
      const keys = Reflect.ownKeys(captured ? captured.fields : value);
      // A captured control supplies its binding name separately. Count and
      // validate it in the same canonical position as an ordinary field.
      const inventory = keys.length + (captured ? 1 : 0) === inventoryFields.length
        && keys.every((key) => typeof key === "string" && inventoryFields.includes(key));
      let orderedKeys = inventoryFields;
      if (!inventory) {
        // Retain the shape verdict, but finish checking all descriptors
        // and byte limits before reporting an invalid observation.
        if (rows && depth === 1) rows.exact = false;
        if (captured) keys.push("identifier");
        if (keys.length > 8192 || keys.some((key) => typeof key !== "string")) throw new Error("invalid_application_evidence");
        orderedKeys = (keys as string[]).sort();
      }
      const result: Record<string, unknown> = Object.create(null);
      for (const key of orderedKeys) {
        let item: unknown;
        if (captured && key === "identifier") item = captured.identifier;
        else {
          const field = captured ? captured.fields[key] : Object.getOwnPropertyDescriptor(value, key);
          if (!field || !("value" in field) || !field.enumerable) throw new Error("invalid_application_evidence");
          item = field.value;
        }
        copy(key, depth + 1, inventory);
        result[key] = copy(item, depth + 1);
      }
      return result;
    } finally { ancestors.pop(); }
  }
  return copy(value, 0);
}

function serializeEvidence(owned: unknown): string {
  const result = JSON.stringify(owned);
  if (!fitsUtf8(result, evidenceLimit)) throw new Error("invalid_application_evidence");
  return result;
}

function checkedInventory(value: unknown, captured = false): RegisteredApplicationObservation[] {
  const shape = { captured, exact: true };
  const rows = ownEvidence(value, shape);
  if (!shape.exact || !validInventory(rows)) {
    // The escaped size limit takes precedence over invalid application rows.
    serializeEvidence(rows);
    throw new Error("invalid_application_observation");
  }
  return rows;
}

// The caller has already checked each row's keys and data descriptors.
function validInventory(rows: unknown, textSource: "validated" | "reader" = "validated"):
  rows is RegisteredApplicationObservation[] {
  if (!Array.isArray(rows) || rows.length > 64) return false;
  // Charge the same ASCII keys as ownEvidence before checking the escaped size.
  let remaining = evidenceLimit - rows.length * inventoryKeyBytes;
  const identifiers = rows.length > 1 ? new Set<string>() : undefined;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!row || typeof row !== "object" || Array.isArray(row)
      || typeof row.enabled !== "boolean" || typeof row.editable !== "boolean"
      || !Number.isInteger(row.clicks) || row.clicks < 0 || row.clicks > 0xffff_ffff) {
      return false;
    }
    for (let j = 0; j < textFields.length; j++) {
      const text = row[textFields[j]!];
      if (typeof text !== "string") return false;
      if (textSource === "reader") {
        const bytes = textBytes(text, remaining, "application_evidence");
        if (bytes > 4096) return false;
        remaining -= bytes;
      } else if (!fitsUtf8(text, 4096)) return false;
    }
    if (!row.identifier || identifiers?.has(row.identifier)) return false;
    identifiers?.add(row.identifier);
  }
  return true;
}

function sortedSnapshot(rows: RegisteredApplicationObservation[]): string {
  rows.sort((left, right) => left.identifier < right.identifier ? -1 : left.identifier > right.identifier ? 1 : 0);
  return serializeEvidence(rows);
}

export function snapshots(value: unknown): string {
  return sortedSnapshot(checkedInventory(value));
}

// Validated rows have exactly the seven inventory fields.
// Per row, 128 bytes cover keys, punctuation, two booleans and a u32. An
// escaped UTF-16 unit costs at most six bytes. Use exact encoding if in doubt.
function fitsPublicRows(rows: RegisteredApplicationObservation[]): boolean {
  if ("toJSON" in rows) return false;
  let bound = 2 + 128 * rows.length;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    bound += 6 * (row.identifier.length + row.role.length + row.title.length + row.value.length);
  }
  return bound <= evidenceLimit;
}

// The reader has already captured all descriptors. For flat, bounded rows
// we can build the public value directly. Fall back to the full walk for
// malformed data or inherited serializers, without calling readers again.
function publicInventory(controls: CapturedControl[]): RegisteredApplicationObservation[] | undefined {
  if ("toJSON" in controls) return;
  const rows: RegisteredApplicationObservation[] = [];
  for (let i = 0; i < controls.length; i++) {
    const { prototype, fields, identifier } = controls[i]!;
    if ((prototype !== Object.prototype && prototype !== null)
      || Reflect.ownKeys(fields).length !== controlFields.length) return;
    for (let j = 0; j < controlFields.length; j++) {
      const key = controlFields[j]!;
      if (!Object.hasOwn(fields, key)) return;
      const field = fields[key]!;
      if (!field.enumerable || !Object.hasOwn(field, "value")) return;
    }
    const clicks = fields.clicks!.value;
    // Copy primitives in canonical key order. JSON represents -0 as 0.
    rows.push({ clicks: clicks === 0 ? 0 : clicks, editable: fields.editable!.value,
      enabled: fields.enabled!.value, identifier, role: fields.role!.value,
      title: fields.title!.value, value: fields.value!.value });
  }
  // At most 1 + 15 * 64 nodes. Only validated primitives can escape.
  return validInventory(rows, "reader") ? rows : undefined;
}

/** Validate a fresh read once. Public rows keep declaration order. */
export function applicationEvidence(controls: CapturedControl[], order: "declared" | "canonical") {
  const published = order === "declared" ? publicInventory(controls) : undefined;
  const rows = published ?? checkedInventory(controls, true);
  const snapshot = order === "canonical" ? sortedSnapshot(rows)
    : fitsPublicRows(rows) ? undefined : serializeEvidence(rows);
  if (rows.some((row) => !fitsUtf8(row.role, 64))) throw new Error("invalid_application_observation");
  if (!published && order === "declared") {
    // The full walk owns null-prototype rows. Keep public objects ordinary
    // and match JSON's normalization of -0 on this path too.
    return { rows: rows.map(row => ({
      clicks: row.clicks || 0, editable: row.editable, enabled: row.enabled,
      identifier: row.identifier, role: row.role, title: row.title, value: row.value,
    })), snapshot };
  }
  return { rows, snapshot };
}

export function samePlan(left: WorkflowPlan, right: WorkflowPlan): boolean {
  return left.task === right.task && left.source === right.source
    && left.inputMode === right.inputMode
    && serializeEvidence(ownEvidence(left.arguments)) === serializeEvidence(ownEvidence(right.arguments));
}

function reportSnapshots(value: Json | undefined): string {
  // readReport has already detached these rows. Preserve canonical key order
  // while converting the exact wire count to the application's u32 Number.
  const rows = list(value, 64).map((entry) => {
    const row = record(entry, inventoryFields);
    return { __proto__: null, clicks: Number(uint(row.clicks, 0xffff_ffffn)), editable: row.editable,
      enabled: row.enabled, identifier: row.identifier, role: row.role, title: row.title, value: row.value };
  });
  if (!validInventory(rows)) throw new Error("invalid_application_observation");
  return sortedSnapshot(rows);
}

export function observations(report: RecordValue, fields: { before: string; after: string }): { before: string; after: string } {
  return { before: reportSnapshots(report[fields.before]), after: reportSnapshots(report[fields.after]) };
}
