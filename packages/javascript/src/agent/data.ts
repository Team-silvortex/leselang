import type { AgentJson, WorkflowPlan } from "./session.js";

const JSON_LIMIT = 128 * 1024;
const JSON_NODE_LIMIT = 8192;
const CATALOG_LIMIT = 256 * 1024;

export function fault(message: string): never { throw new Error(message); }

const nonAscii = /[^\x00-\x7f]/;

/** Validate every scalar while counting bytes, including both halves of surrogate pairs. */
export function textBytes(value: string, limit: number, label: string): number {
  if (value.length > limit) fault(`invalid_${label}`);
  // Close to the budget, count the ASCII prefix in bulk and scan the rest in place.
  const prefix = value.length * 3 > limit ? value.search(nonAscii) : 0;
  if (prefix === -1) return value.length;
  const bytes = utf8Size(value, prefix);
  if (!Number.isFinite(bytes) || bytes > limit) fault(`invalid_${label}`);
  return bytes;
}

// An isolated surrogate cannot round-trip as a Rust UTF-8 string.
function utf8Size(value: string, asciiPrefix = 0): number {
  let bytes = asciiPrefix, index = asciiPrefix;
  while (index < value.length) {
    const unit = value.charCodeAt(index++);
    if (unit < 0x80) bytes++;
    else if (unit < 0x800) bytes += 2;
    else if (unit < 0xd800 || unit > 0xdfff) bytes += 3;
    else {
      const next = value.charCodeAt(index++);
      if (unit > 0xdbff || !(next >= 0xdc00 && next <= 0xdfff)) return Infinity;
      bytes += 4;
    }
  }
  return bytes;
}

/** UTF-8 uses at most three bytes per UTF-16 unit of already validated text. */
export function fitsUtf8(value: string, limit: number): boolean {
  return value.length <= limit && (value.length * 3 <= limit || utf8Size(value) <= limit);
}

// isWellFormed is optional on ES2022 hosts.
const { isWellFormed } = String.prototype as { isWellFormed?: (this: string) => boolean };

export function boundedText(value: unknown, limit: number, label: string, nonempty = false): string {
  if (typeof value !== "string" || (nonempty && value.trim().length === 0)) fault(`invalid_${label}`);
  // A well-formed string costs at most three bytes per unit, ASCII exactly one.
  if (value.length * 3 <= limit && isWellFormed) {
    if (!isWellFormed.call(value)) fault(`invalid_${label}`);
    return value;
  }
  textBytes(value, limit, label);
  return value;
}

function fieldNames(value: unknown, expected?: readonly string[], nonProxy = false): string[] {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return fault("invalid_agent_record");
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) fault("invalid_agent_record");
  // On Node, separate lists cost less for ordinary records. Each query can
  // invoke an ownKeys trap, so proxies and unknown hosts keep a single pass.
  if (nonProxy && !expected) {
    if (Object.getOwnPropertySymbols(value).length) fault("invalid_agent_record");
    return Object.getOwnPropertyNames(value);
  }
  const keys = Reflect.ownKeys(value);
  if (expected && keys.length !== expected.length) fault("invalid_agent_record");
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    if (typeof key !== "string" || (expected && !expected.includes(key))) fault("invalid_agent_record");
  }
  return keys as string[];
}

function detachFields(value: unknown, keys: string[], compact = false): Record<string, unknown> {
  // V8 can keep small, repeated layouts compact. Remove the prototype on
  // the empty target before assigning any key, including "__proto__".
  const result: Record<string, unknown> = compact ? Object.setPrototypeOf({}, null) : Object.create(null);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]!;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) fault("invalid_agent_record");
    result[key] = descriptor.value;
  }
  return result;
}

export function fields(value: unknown, expected?: readonly string[]): Record<string, unknown> {
  return detachFields(value, fieldNames(value, expected));
}

function possibleIndex(key: string): boolean {
  const first = key.charCodeAt(0);
  return first >= 48 && first <= 57;
}

interface ObservationHints {
  readonly isProxy: (value: object) => boolean;
  readonly layouts: Int32Array;
}

// Repeatedly creating new object layouts costs more than a dictionary for
// dynamic keys. Keep only a bounded numeric hint per row position on one
// host. A collision affects allocation only. No key or value is reused.
function compactLayout(keys: string[], layouts: Int32Array, index: number): boolean {
  if (index >= layouts.length || keys.length > 16) return false;
  let code = 1;
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]!;
    if (key.length > 64) return false;
    code = Math.imul(code, 31) + key.length | 0;
    for (let j = 0; j < key.length; j++) code = Math.imul(code, 31) + key.charCodeAt(j) | 0;
  }
  const previous = layouts[index];
  layouts[index] = code || 1;
  return previous === 0 || previous === layouts[index];
}

// Only our own detached plans have fully validated, frozen arguments. A frozen
// provider object can still have accessors or refer to mutable arguments.
const ownedPlans = new WeakSet<WorkflowPlan>();

function ownPlan(plan: WorkflowPlan): WorkflowPlan {
  ownedPlans.add(plan);
  return Object.freeze(plan);
}

function identifier(value: unknown): value is string {
  return typeof value === "string" && value.length <= 64 && /^[A-Za-z_][A-Za-z0-9_]*$/u.test(value)
    && !["fn", "true", "false", "none", "body"].includes(value) && !value.startsWith("_lese_");
}

function checkNames(names: readonly string[], named: boolean): void {
  if (names.length > (named ? 8 : 1) || names.some(name => !identifier(name))) fault("invalid_plan_arguments");
}

// fields() has already detached these data properties into a null-prototype record.
function freezeArguments(values: Record<string, unknown>, names: readonly string[], named: boolean) {
  let bytes = 0;
  for (const name of names) {
    const value = values[name];
    if (typeof value !== "string") fault("invalid_plan_text");
    bytes += textBytes(value, 4096, "plan_text");
    if (named && value.includes("\0")) fault("invalid_plan_text");
  }
  if (named && bytes > 16 * 1024) fault("invalid_plan_arguments");
  return Object.freeze(values) as Readonly<Record<string, string>>;
}

/** Capture only static task data. Every invocation owns a new plan and arguments. */
export function prepareNamedPlan(task: string, summary: string, source: string, inputs: readonly string[]) {
  if (!identifier(task)) fault("invalid_plan_task");
  boundedText(summary, 1024, "plan_summary", true);
  boundedText(source, 16 * 1024, "plan_source", true);
  const names = [...inputs];
  checkNames(names, true);
  return (args: unknown) => ownPlan({
    summary, source, task, inputMode: "named_strings",
    arguments: freezeArguments(fields(args, names), names, true),
  });
}

export function proposal(value: unknown): WorkflowPlan {
  if (ownedPlans.has(value as WorkflowPlan)) return value as WorkflowPlan;
  const plan = fields(value);
  const expected = ["summary", "source", "arguments", "task", "inputMode"];
  if (["summary", "source", "arguments"].some((key) => !(key in plan)) ||
      Object.keys(plan).some((key) => !expected.includes(key))) fault("invalid_agent_record");
  if ("task" in plan && !identifier(plan.task)) fault("invalid_plan_task");
  if ("inputMode" in plan && plan.inputMode !== "named_strings") fault("invalid_plan_input_mode");
  const named = plan.inputMode === "named_strings";
  const arguments_ = fields(plan.arguments);
  const names = Object.keys(arguments_);
  checkNames(names, named);
  const owned = freezeArguments(arguments_, names, named);
  return ownPlan({
    summary: boundedText(plan.summary, 1024, "plan_summary", true),
    source: boundedText(plan.source, 16 * 1024, "plan_source", true),
    ...("task" in plan ? { task: plan.task as string } : {}),
    ...(named ? { inputMode: "named_strings" as const } : {}),
    arguments: owned,
  });
}

/** Own and freeze bounded JSON, rejecting coercions, accessors and cycles. */
export function json(value: unknown, label: string, limit = JSON_LIMIT, hints?: ObservationHints): AgentJson {
  // Raw JSON is already encoded. Preserve its exact numeric tokens and count
  // the wire bytes, not an additional JSON string wrapper's escape overhead.
  if (typeof value === "string") return boundedText(value, limit, label);
  let nodes = 0;
  let rows = 0;
  let totalBytes = 0;
  let hasArray = false;
  // Only ancestors on this path can form a cycle. At most 32 precede
  // the current value, and sibling fields may share a child.
  const ancestors: object[] = [];
  function string(value: string): string {
    totalBytes += textBytes(value, limit, label);
    if (totalBytes > limit) fault(`oversized_${label}`);
    return value;
  }
  function copy(value: unknown, depth: number): AgentJson {
    if (++nodes > JSON_NODE_LIMIT || depth > 32) fault(`oversized_${label}`);
    if (value === null || typeof value === "boolean") return value;
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string") return string(value);
    if (typeof value !== "object" || value === null || ancestors.includes(value)) fault(`invalid_${label}`);
    ancestors.push(value);
    try {
      if (Array.isArray(value)) {
        hasArray = true;
        if (value.length > JSON_NODE_LIMIT) fault(`oversized_${label}`);
        const entries: AgentJson[] = [];
        // Reject holes, getters and extra properties instead of coercing them.
        if (Reflect.ownKeys(value).length !== value.length + 1) fault(`invalid_${label}`);
        for (let index = 0; index < value.length; index += 1) {
          const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
          if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) fault(`invalid_${label}`);
          entries.push(copy(descriptor.value, depth + 1));
        }
        return Object.freeze(entries);
      }
      const nonProxy = hints && !hints.isProxy(value);
      const keys = fieldNames(value, undefined, nonProxy);
      const record = detachFields(value, keys, nonProxy && compactLayout(keys, hints.layouts, rows++));
      // Read all data properties before visiting children. A Proxy can supply
      // integer keys out of order, so follow the detached record in that case.
      const ordered = keys.some(possibleIndex) ? Object.keys(record) : keys;
      for (let i = 0; i < ordered.length; i++) {
        const key = ordered[i]!;
        string(key);
        // Every value pays the validation and size checks. Only nested
        // records and arrays replace the value captured by detachFields.
        const item = record[key];
        const child = copy(item, depth + 1);
        if (child !== item) record[key] = child;
      }
      return Object.freeze(record) as AgentJson;
    } finally {
      ancestors.pop();
    }
  }
  const result = copy(value, 0);
  // A control byte can expand to six bytes. Per node, 32 covers a finite
  // number (at most 25 bytes) or delimiters, plus key quotes, colon and comma.
  // Only records have null prototypes. Arrays can inherit a toJSON method.
  const fits = !hasArray && 6 * totalBytes + 32 * nodes <= limit;
  if (!fits && !fitsUtf8(JSON.stringify(result), limit)) fault(`oversized_${label}`);
  return result;
}

// The public description keeps its original shape. Only an SDK-owned static
// description can share its detached, bounded JSON across provider calls.
const fixedCatalogs = new WeakMap<object, AgentJson>();

export function pinCatalog<T extends object>(description: T): T {
  fixedCatalogs.set(description, json(description, "catalog", CATALOG_LIMIT));
  return description;
}

export function readCatalog(description: unknown): AgentJson {
  return fixedCatalogs.get(description as object) ?? json(description, "catalog", CATALOG_LIMIT);
}

const isJsonArray: (value: object) => value is readonly AgentJson[] = Array.isArray;

/** Compare values already owned by json(), including field order and signed zero. */
export function sameJson(left: AgentJson, right: AgentJson): boolean {
  if (Object.is(left, right)) return true;
  if (left === null || right === null || typeof left !== "object" || typeof right !== "object") return false;
  if (isJsonArray(left)) {
    if (!isJsonArray(right) || left.length !== right.length) return false;
    for (let i = 0; i < left.length; i++) {
      if (!sameJson(left[i]!, right[i]!)) return false;
    }
    return true;
  }
  if (isJsonArray(right)) return false;
  const keys = Object.keys(left), other = Object.keys(right);
  if (keys.length !== other.length) return false;
  for (let index = 0; index < keys.length; index++) {
    const key = keys[index]!;
    if (key !== other[index] || !sameJson(left[key]!, right[key]!)) return false;
  }
  return true;
}

export function errorText(error: unknown): string {
  try {
    const message = error instanceof Error ? error.message : typeof error === "string" ? error : "agent_task_failed";
    // Only display a bounded valid string; never stringify arbitrary thrown data.
    return boundedText(message, 1024, "error") || "agent_task_failed";
  } catch { return "agent_task_failed"; }
}

