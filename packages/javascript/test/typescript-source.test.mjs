import assert from "node:assert/strict";
import test from "node:test";
import { extractInterface } from "../tools/typescript-source.mjs";

const stock = `
throw new Error("extracting declarations must not run the module");
/** @leseHost stock
 * @leseTask reserve_stock reserve|remaining Reserve an item and return remaining units.
 */
export class Stock {
  /** @lese write stock.write */
  reserve(item: string): bigint { return 1n; }
  snapshot() { return new Map(); }
  /** @lese read stock.read */
  remaining(ticket: bigint): bigint { return 9n; }
}
`;

test("a TypeScript host emits only its declared interface without running application code", () => {
  assert.deepEqual(extractInterface(stock), {
    schema_version: 1,
    profile: "lese.interface",
    operations: [
      { name: "stock.reserve", parameters: { item: "string" }, result: "integer", capability: "stock.write", effect: "write" },
      { name: "stock.remaining", parameters: { ticket: "integer" }, result: "integer", capability: "stock.read", effect: "read" },
    ],
    tasks: [{ id: "reserve_stock", summary: "Reserve an item and return remaining units.",
      steps: ["stock.reserve", "stock.remaining"] }],
  });
});

test("task order, method order and exact scalar annotations are preserved independently", () => {
  const result = extractInterface(`
    /** @leseHost notes
     * @leseTask list_notes list 列出所有条目。
     * @leseTask close_view close Close the view.
     */
    export class Notes {
      /** @lese write notes.write */
      close(): null { return null; }
      /** @lese read notes.read */
      public list(): readonly string[] { return []; }
      /** @lese read notes.read */
      check(names: string[], show: boolean, title: null | string): boolean { return show; }
      /** @lese read notes.read */
      label(): string | null { return null; }
    }`);
  assert.deepEqual(result.tasks, [
    { id: "list_notes", summary: "列出所有条目。", steps: ["notes.list"] },
    { id: "close_view", summary: "Close the view.", steps: ["notes.close"] },
  ]);
  assert.deepEqual(result.operations.map(op => [op.name, op.result]), [
    ["notes.close", "none"], ["notes.list", "string_list"], ["notes.check", "boolean"], ["notes.label", "optional_string"],
  ]);
  assert.deepEqual(result.operations[2].parameters, { names: "string_list", show: "boolean", title: "optional_string" });
});

test("a bounded source must declare exactly one named exported host and parse as TypeScript", () => {
  for (const source of [
    null, " ".repeat(256 * 1024 + 1) + stock, stock + "{", "export class Unrelated {}",
    stock.replace("export class", "class"), stock.replace("export class", "export default class"),
    stock.replace("export class", "export abstract class"), stock.replace("Stock", "Stock<T>"),
    stock + stock.replaceAll("Stock", "Other"),
  ]) assert.throws(() => extractInterface(source), /invalid TypeScript interface/);
});

test("malformed, duplicate and misplaced Lese tags fail instead of silently shrinking the interface", () => {
  for (const source of [
    stock.replace("@leseHost", "@leseHost stock\n * @leseHost"),
    stock.replace("/** @leseHost", "/** @leseHost shadow */\n/** @leseHost"),
    stock.replace("@leseHost stock", "@leseHost two names"),
    stock.replace("@leseTask", "@leseTask reserve_stock reserve Reserve.\n * @leseTask"),
    stock.replace("@leseTask", "@leseTasks"),
    stock.replace("reserve|remaining", "reserve||remaining"),
    stock.replace("reserve|remaining", "snapshot"),
    stock.replace("Reserve an item and return remaining units.", ""),
    stock.replace("write stock.write", "update stock.write"),
    stock.replace("write stock.write", "read"),
    stock.replace("write stock.write", "write stock.write extra"),
    stock.replace("write stock.write", "write stock.write @lese read stock.read"),
    stock.replace("/** @lese write", "/** @lese read stock.read */\n  /** @lese write"),
    stock.replace("@lese write", "@leseTask write"),
    stock.replace("@lese read", "@lesee read"),
    stock + "\n/** @lese read stock.read */\nexport function other(): string { return 'x'; }",
  ]) assert.throws(() => extractInterface(source), /invalid TypeScript interface/, source);
});

test("an unannotated replacement cannot shadow a mapped method by computed name", () => {
  const source = stock.replace("snapshot()", '["reserve"]()');
  assert.throws(() => extractInterface(source), /duplicate @lese method/);
});

test("only concrete public synchronous instance methods with explicit scalar signatures can be mapped", () => {
  for (const signature of [
    "private reserve(item: string): bigint", "protected reserve(): bigint", "#reserve(): bigint",
    "static reserve(): bigint", "async reserve(): bigint", "*reserve(): bigint", "reserve?(): bigint",
    "reserve<T>(): bigint", "get reserve(): bigint", "['reserve'](): bigint", "reserve = (): bigint =>",
    "reserve(item?: string): bigint", "reserve(item: string = 'a'): bigint", "reserve(...args: string[]): bigint",
    "reserve({ item }: Item): bigint", "reserve(item: string, item: string): bigint",
    "reserve(item): bigint", "reserve(item: string)", "reserve(amount: number): bigint",
    "reserve(item: string | undefined): bigint", "reserve(item: string): Promise<bigint>",
    "reserve(): bigint; reserve(): bigint", "reserve(): bigint { return 2n; } reserve(): bigint",
  ]) {
    const source = stock.replace("reserve(item: string): bigint", signature);
    assert.throws(() => extractInterface(source), /invalid TypeScript interface/, signature);
  }
});
