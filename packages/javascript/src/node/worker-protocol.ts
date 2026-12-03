import { Buffer } from "node:buffer";

export type WorkerVersion = 1 | 2 | 3 | 4;
export const DEFAULT_WORKER_VERSION = 1;
export const FRAME_LIMIT = 512 * 1024;
const frameDecoder = new TextDecoder("utf-8", { fatal: true });

export function validText(value: unknown, limit: number): value is string {
  if (typeof value !== "string" || Buffer.byteLength(value) > limit) return false;
  for (let index = 0; index < value.length; index++) {
    const unit = value.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(++index);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) return false;
  }
  return true;
}

/** Strict bounded envelope JSON. Report JSON stays an opaque original string. */
export function decodeWorkerJson(bytes: Uint8Array, version: WorkerVersion = DEFAULT_WORKER_VERSION): unknown {
  const source = frameDecoder.decode(bytes);
  const stringBoundary = /["\\\x00-\x1f]/g;
  let offset = 0, nodes = 0;
  const invalid = (): never => { throw new Error("node_worker_invalid_json"); };
  const whitespace = () => { while (/[\x20\t\r\n]/.test(source[offset] ?? "x")) offset++; };
  const string = (): string => {
    if (source[offset] !== '"') invalid();
    const start = offset++;
    stringBoundary.lastIndex = offset;
    if (!stringBoundary.test(source)) return invalid();
    offset = stringBoundary.lastIndex - 1;
    if (source[offset] === '"') {
      // Fatal UTF-8 decoding yielded well-formed text. A UTF-16 code unit
      // accounts for at most three UTF-8 bytes, including units in pairs.
      const plain = source.slice(start + 1, offset++);
      if (plain.length > FRAME_LIMIT / 3 && Buffer.byteLength(plain) > FRAME_LIMIT) invalid();
      return plain;
    }
    while (offset < source.length) {
      const unit = source[offset++];
      if (unit === "\\") offset++;
      else if (unit === '"') {
        const value = JSON.parse(source.slice(start, offset));
        if (!validText(value, FRAME_LIMIT)) invalid();
        return value;
      }
    }
    return invalid();
  };
  const value = (depth: number): unknown => {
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
        object[key] = value(depth + 1);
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
        array.push(value(depth + 1)); whitespace();
        const next = source[offset++];
        if (next === "]") return array;
        if (next !== ",") invalid();
      }
    }
    for (const [word, result] of [["null", null], ["true", true], ["false", false]] as const) {
      if (source.startsWith(word, offset)) { offset += word.length; return result; }
    }
    const number = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/.exec(source.slice(offset));
    if (!number) return invalid();
    offset += number[0].length;
    const result = Number(number[0]);
    // Protocol 4 emits canonical integer tokens. Converting first without
    // checking the spelling can round a fractional request ID into a valid one.
    if (!Number.isSafeInteger(result) || (version === 4 && String(result) !== number[0])) invalid();
    return result;
  };
  const result = value(0);
  whitespace();
  if (offset !== source.length) invalid();
  return result;
}

export function exact(record: unknown, keys: readonly string[]): asserts record is Record<string, unknown> {
  if (!record || typeof record !== "object" || Array.isArray(record)
    || Object.keys(record).length !== keys.length || keys.some((key) => !Object.hasOwn(record, key))) {
    throw new Error("node_worker_invalid_frame");
  }
}
