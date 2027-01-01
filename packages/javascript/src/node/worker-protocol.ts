import { Buffer } from "node:buffer";

export type WorkerVersion = 1 | 2 | 3 | 4;
export const DEFAULT_WORKER_VERSION = 1;
export const FRAME_LIMIT = 512 * 1024;
export const REQUEST_LIMIT = 64 * 1024;
const SCALAR_MESSAGE_LIMIT = 32 * 1024;
const frameDecoder = new TextDecoder("utf-8", { fatal: true });

/** The request comes from decodeWorkerJson. v4 numbers are canonical on ingress. */
export function checkWorkerRequestSize(version: WorkerVersion, frameBytes: number, request: unknown): void {
  if (frameBytes > REQUEST_LIMIT) throw new Error("node_worker_invalid_request");
  if (version === 4 && frameBytes > SCALAR_MESSAGE_LIMIT
    && Buffer.byteLength(JSON.stringify(request)) > SCALAR_MESSAGE_LIMIT) throw new Error("node_worker_invalid_request");
}

export function admitWorkerChallenge(value: unknown, used: Set<string>): string {
  if (typeof value !== "string" || !/^[0-9a-f]{64}$/.test(value)) {
    throw new Error("node_worker_invalid_request");
  }
  // A duplicate leaves the worker's private set unchanged.
  const count = used.size;
  used.add(value);
  if (used.size === count) throw new Error("node_worker_invalid_request");
  return value;
}

/** A decoded string needs at most three UTF-8 bytes per UTF-16 code unit. */
export function fitsDecodedText(value: unknown, limit: number): value is string {
  return typeof value === "string" && value.length <= limit &&
    (value.length * 3 <= limit || Buffer.byteLength(value) <= limit);
}

const { isWellFormed } = String.prototype as { isWellFormed?: (this: string) => boolean };
// On older hosts Unicode mode consumes a valid pair as one code point outside this range.
const loneSurrogate = /[\ud800-\udfff]/u;
export function validText(value: unknown, limit: number): value is string {
  return fitsDecodedText(value, limit) && (isWellFormed?.call(value) ?? !loneSurrogate.test(value));
}

/** Strict bounded envelope JSON. Report JSON stays an opaque original string. */
export function decodeWorkerJson(bytes: Uint8Array, version: WorkerVersion = DEFAULT_WORKER_VERSION, scalarProfile = false): unknown {
  return parseWorkerJsonText(frameDecoder.decode(bytes), version, scalarProfile);
}

/** The fatal UTF-8 decoder or a previous strict frame parse supplies well-formed text. */
export function parseWorkerJsonText(source: string, version: WorkerVersion, scalarProfile = false): unknown {
  const stringBoundary = /["\\\x00-\x1f]/g;
  const numberToken = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y;
  let offset = 0, nodes = 0;
  const invalid = (): never => { throw new Error("node_worker_invalid_json"); };
  const whitespace = () => {
    // JSON permits only space, tab, LF and CR.
    for (;;) {
      const unit = source.charCodeAt(offset);
      if (unit !== 32 && unit !== 9 && unit !== 10 && unit !== 13) return;
      offset++;
    }
  };
  const string = (): string => {
    if (source[offset] !== '"') invalid();
    const start = offset;
    let cursor = start + 1;
    // Most keys and identifiers fit in this prefix. Stop at the first
    // escape or control so the full JSON string checks still see it.
    const end = Math.min(cursor + 32, source.length);
    while (cursor < end) {
      const unit = source.charCodeAt(cursor);
      if (unit === 34) {
        offset = cursor + 1;
        return source.slice(start + 1, cursor);
      }
      if (unit === 92 || unit < 32) break;
      cursor++;
    }
    // Only seek a boundary if the prefix did not already find one.
    if (cursor === end) {
      stringBoundary.lastIndex = cursor;
      if (!stringBoundary.test(source)) return invalid();
      cursor = stringBoundary.lastIndex - 1;
      if (source[cursor] === '"') {
        // In well-formed text each UTF-16 code unit accounts for at most three UTF-8 bytes.
        const plain = source.slice(start + 1, cursor);
        if (plain.length > FRAME_LIMIT / 3 && Buffer.byteLength(plain) > FRAME_LIMIT) invalid();
        offset = cursor + 1;
        return plain;
      }
    }
    while (cursor < source.length) {
      const unit = source.charCodeAt(cursor++);
      if (unit === 92) cursor++;
      else if (unit === 34) {
        const value = JSON.parse(source.slice(start, cursor));
        if (!validText(value, FRAME_LIMIT)) invalid();
        offset = cursor;
        return value;
      }
    }
    return invalid();
  };
  const value = (depth: number, profileField = false): unknown => {
    if (++nodes > 16_384 || depth > 32) invalid();
    whitespace();
    const token = source[offset];
    if (token === '"') return string();
    if (token === "{") {
      offset++; whitespace();
      const object: Record<string, unknown> = Object.create(null);
      if (source[offset] === "}") { offset++; return object; }
      for (;;) {
        whitespace();
        const key = string();
        if (Object.hasOwn(object, key)) invalid();
        whitespace();
        if (source[offset++] !== ":") invalid();
        object[key] = value(depth + 1, profileField || (scalarProfile && depth === 0 && key === "worker_profile"));
        whitespace();
        const next = source[offset++];
        if (next === "}") return object;
        if (next !== ",") invalid();
      }
    }
    if (token === "[") {
      offset++; whitespace();
      const array: unknown[] = [];
      if (source[offset] === "]") { offset++; return array; }
      for (;;) {
        array.push(value(depth + 1, profileField)); whitespace();
        const next = source[offset++];
        if (next === "]") return array;
        if (next !== ",") invalid();
      }
    }
    if (token === "n" && source.startsWith("null", offset)) { offset += 4; return null; }
    if (token === "t" && source.startsWith("true", offset)) { offset += 4; return true; }
    if (token === "f" && source.startsWith("false", offset)) { offset += 5; return false; }
    // A compact unsigned integer of at most nine digits fits in 30 bits.
    // Commit only at a delimiter. Leading zeroes, fractions, exponents
    // and longer spellings must pass the complete grammar below.
    let end = offset, small = 0;
    while (end - offset < 9) {
      const digit = source.charCodeAt(end) - 48;
      if (!(digit >= 0 && digit <= 9)) break;
      small = small * 10 + digit;
      end++;
      if (small === 0) break;
    }
    if (end > offset && (end === source.length || source[end] === "," || source[end] === "}" || source[end] === "]")) {
      offset = end;
      return small;
    }
    numberToken.lastIndex = offset;
    const number = numberToken.exec(source);
    if (!number) return invalid();
    offset = numberToken.lastIndex;
    const result = Number(number[0]);
    // Protocol 4 emits canonical integer tokens. Converting first without
    // checking the spelling can round a fractional request ID into a valid one.
    if (!Number.isSafeInteger(result) || (version === 4 && String(result) !== number[0])) {
      // Numeric metrics are optional. Never coerce a bad metric into a plausible duration.
      if (profileField) return undefined;
      invalid();
    }
    return result;
  };
  const result = value(0);
  whitespace();
  if (offset !== source.length) invalid();
  return result;
}

export function exact(record: unknown, keys: readonly string[]): asserts record is Record<string, unknown> {
  if (!record || typeof record !== "object" || Array.isArray(record)
    || Object.keys(record).length !== keys.length) {
    throw new Error("node_worker_invalid_frame");
  }
  for (let i = 0; i < keys.length; i++) {
    if (!Object.hasOwn(record, keys[i]!)) throw new Error("node_worker_invalid_frame");
  }
}
