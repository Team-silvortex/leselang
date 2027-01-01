import assert from "node:assert/strict";
import test from "node:test";
import { boundedText, fields, json, proposal } from "../dist/agent/data.js";
import { readOperationValue } from "../dist/operations/index.js";

const plan = { summary: "Reserve stock", source: "fn main() {}", inputMode: "named_strings" };
const full = "xé界🌿".repeat(409) + "界界";

test("record checks reject a wrong shape before reading descriptors and preserve wire order", () => {
  const keys = ["id", "title"];
  const row = { __proto__: null, title: "审阅", id: "a" };
  const reads = [];
  const watch = value => new Proxy(value, { getOwnPropertyDescriptor(target, key) {
    reads.push(key);
    return Reflect.getOwnPropertyDescriptor(target, key);
  } });
  for (const malformed of [{ id: "a" }, { ...row, extra: 1 }, { id: "a", name: "" },
    { ...row, [Symbol()]: 1 }, Object.assign(Object.create({}), row)]) {
    assert.throws(() => fields(watch(malformed), keys), /invalid_agent_record/);
  }
  assert.throws(() => fields(watch({ [Symbol()]: 1 })), /invalid_agent_record/);
  assert.deepEqual(reads, []);
  const owned = fields(watch(row), keys);
  assert.deepEqual(reads, ["title", "id"]);
  assert.deepEqual(Object.keys(owned), reads);
  assert.notEqual(owned, row);
  assert.deepEqual(owned, row);
});

test("short raw reports avoid counting individual UTF-8 bytes", t => {
  const reports = ['{"effects":1,"fuel_remaining":9999}', '{"label":"雪🌿"}'];
  const units = t.mock.method(String.prototype, "charCodeAt");
  const accepted = reports.map(raw => json(raw, "report"));
  units.mock.restore();
  assert.deepEqual(accepted, reports);
  if (typeof String.prototype.isWellFormed === "function") {
    assert.equal(units.mock.calls.filter(call => reports.includes(call.this)).length, 0);
  }
});

test("multilingual raw reports avoid a Unicode regular expression scan", t => {
  const reports = ['"' + "雪".repeat(1364) + 'aa"', '"' + "🌿".repeat(1023) + 'aa"'];
  const searches = t.mock.method(RegExp.prototype, "test");
  const accepted = reports.map(raw => json(raw, "report"));
  searches.mock.restore();
  assert.deepEqual(accepted, reports);
  assert.equal(searches.mock.calls.filter(call => reports.includes(call.arguments[0])).length, 0);
});

test("ASCII raw reports at the byte limit need no individual byte counts", t => {
  const raw = '"' + "a".repeat(254) + '"';
  const units = t.mock.method(String.prototype, "charCodeAt");
  const accepted = json(raw, "report", raw.length);
  units.mock.restore();
  assert.equal(accepted, raw);
  assert.equal(units.mock.calls.filter(call => call.this === raw).length, 0);
  assert.throws(() => json(raw, "report", raw.length - 1), /invalid_report/);
  assert.throws(() => json(raw.slice(0, -1) + "é", "report", raw.length), /invalid_report/);
});

test("mixed raw reports count the non-ASCII suffix without rescanning the prefix", t => {
  const suffix = '雪🌿"';
  const raw = '"' + "a".repeat(248) + suffix;
  const limit = Buffer.byteLength(raw);
  const slices = t.mock.method(String.prototype, "slice");
  const units = t.mock.method(String.prototype, "charCodeAt");
  const accepted = json(raw, "report", limit);
  units.mock.restore();
  slices.mock.restore();
  assert.equal(accepted, raw);
  assert.ok(units.mock.calls.filter(call => call.this === raw).length <= suffix.length, "rescanned ASCII prefix");
  assert.equal(slices.mock.calls.filter(call => call.this === raw).length, 0, "sliced the report");
  assert.throws(() => json(raw, "report", limit - 1), /invalid_report/);
  assert.throws(() => json(raw + "\udfff", "report", limit + 4), /invalid_report/);
});

test("raw reports keep their exact text, paired surrogates and UTF-8 budget", () => {
  const limit = 128 * 1024;
  const raw = ' {"value":9007199254740993,"label":"雪🌿"}\n';
  const atLimit = raw + "界".repeat(Math.floor((limit - Buffer.byteLength(raw)) / 3));
  const exact = atLimit + " ".repeat(limit - Buffer.byteLength(atLimit));
  assert.equal(json(raw, "report"), raw);
  assert.equal(json(exact, "report"), exact);
  assert.throws(() => json(exact + " ", "report"), /invalid_report/);
  for (const bad of ["\ud800", "\udfff", "🌿\ud800", "\ud800🌿", "a\udc00b"]) {
    assert.throws(() => json(bad, "report"), /invalid_report/);
  }
});

test("each stock observation owns just one detached record", t => {
  const stock = { count: 0, available: "9007199254740999", lastTicket: null, lastItem: null };
  const create = t.mock.method(Object, "create");
  const before = json(stock, "operation_observation");
  stock.count++;
  const after = json(stock, "operation_observation");
  const copies = create.mock.calls.filter(({ result }) => Object.hasOwn(result, "count")).length;
  create.mock.restore();
  assert.equal(copies, 2);
  assert.equal(before.count, 0);
  assert.equal(after.count, 1);
  assert.ok(Object.isFrozen(before) && Object.isFrozen(after));
});

test("small stock observations need no JSON serialization for the byte limit", t => {
  const stock = { count: 0, available: "9007199254740999", lastTicket: null, lastItem: null };
  const encode = t.mock.method(JSON, "stringify");
  const before = json(stock, "operation_observation");
  const after = json({ count: 1, available: "9007199254740998",
    lastTicket: "9007199254740993", lastItem: "Spare parts" }, "operation_observation");
  assert.equal(encode.mock.callCount(), 0);
  assert.equal(before.lastItem, null);
  assert.equal(after.lastItem, "Spare parts");
});

test("detaching observations does not materialize another key list for each owned row", t => {
  const control = { value: "草稿", clicks: 0 };
  const model = { control, ["__proto__"]: "literal", record: { status: "pending" } };
  const keys = t.mock.method(Object, "keys");
  const before = json(model, "operation_observation");
  keys.mock.restore();
  const records = [before, before.control, before.record];
  control.value = "edited";
  assert.equal(before.control.value, "草稿");
  assert.equal(before.__proto__, "literal");
  assert.ok(records.every(row => Object.getPrototypeOf(row) === null && Object.isFrozen(row)));
  assert.equal(keys.mock.calls.filter(c => records.includes(c.arguments[0])).length, 0);
});

test("review snapshots walk captured field names without per-record iterators", t => {
  const source = { control: { clicks: 0, value: "pending" }, record: { completions: 0 } };
  const inputs = [source, source.control, source.record];
  const ownKeys = Reflect.ownKeys;
  let iterators = 0;
  const keys = t.mock.method(Reflect, "ownKeys", value => {
    const names = ownKeys(value);
    if (inputs.includes(value)) {
      names[Symbol.iterator] = function () {
        iterators++;
        return Array.prototype[Symbol.iterator].call(this);
      };
    }
    return names;
  });
  const snapshot = json(source, "operation_observation");
  keys.mock.restore();
  assert.deepEqual(keys.mock.calls.map(call => call.arguments[0]), inputs);
  source.control.clicks++;
  assert.equal(snapshot.control.clicks, 0);
  assert.ok(Object.isFrozen(snapshot.record));
  assert.equal(iterators, 0);
});

test("nested observations keep detached property order even with reordered index keys", () => {
  const visits = [];
  const child = id => new Proxy({ id }, { ownKeys(value) {
    visits.push(id);
    return Reflect.ownKeys(value);
  } });
  const source = new Proxy({ 2: child(2), 7: child(7), last: child(8) },
    { ownKeys: () => ["last", "7", "2"] });
  const snapshot = json(source, "operation_observation");
  assert.deepEqual(visits, [2, 7, 8]);
  assert.deepEqual(Object.keys(snapshot), ["2", "7", "last"]);
});

test("bounded observation paths distinguish shared children from cycles without hashing each record", t => {
  const shared = { status: "pending" };
  const record = { control: shared, history: [shared] };
  const adds = t.mock.method(Set.prototype, "add");
  const snapshot = json(record, "observation");
  adds.mock.restore();
  assert.notEqual(snapshot.control, snapshot.history[0]);
  assert.deepEqual(snapshot.control, snapshot.history[0]);
  assert.ok(Object.isFrozen(snapshot.history[0]));
  record.history.push(record);
  assert.throws(() => json(record, "observation"), /invalid_observation/);
  let deep = 0;
  for (let i = 0; i < 32; i++) deep = [deep];
  assert.deepEqual(json(deep, "observation"), deep);
  assert.throws(() => json([deep], "observation"), /oversized_observation/);
  assert.equal(adds.mock.calls.filter(call => call.arguments[0] === record || call.arguments[0] === shared).length, 0);
});

test("observation records keep detached values and exact escaped JSON limits", () => {
  const source = { stock: { count: 1, ["\0\"🌿"]: "\0".repeat(40), item: "界" }, amount: -1.0000000000000002e-6 };
  const limit = Buffer.byteLength(JSON.stringify(source));
  const owned = json(source, "observation", limit);
  assert.equal(JSON.stringify(owned), JSON.stringify(source));
  assert.ok(Object.isFrozen(owned) && Object.isFrozen(owned.stock));
  assert.equal(Object.getPrototypeOf(owned.stock), null);
  assert.throws(() => json(source, "observation", limit - 1), /oversized_observation/);
  source.stock.count = 2;
  assert.equal(owned.stock.count, 1);
  const fresh = json(source, "observation");
  assert.equal(fresh.stock.count, 2);
  assert.notEqual(fresh.stock, owned.stock);
  let reads = 0;
  assert.throws(() => json({ get count() { reads++; return 1; } }, "observation"), /invalid_agent_record/);
  assert.equal(reads, 0);
  source.stock.parent = source;
  assert.throws(() => json(source, "observation"), /invalid_observation/);
});

test("only plans detached and frozen by the SDK can cross layers without copying", () => {
  const args = { item: "Spare parts" };
  const input = Object.freeze({ ...plan, arguments: args });
  const owned = proposal(input);
  assert.ok(Object.isFrozen(owned) && Object.isFrozen(owned.arguments));
  assert.notEqual(owned, input);
  args.item = "Other";
  assert.equal(owned.arguments.item, "Spare parts");
  assert.equal(proposal(input).arguments.item, "Other");
  const foreign = Object.freeze({ ...owned });
  assert.notEqual(proposal(foreign), foreign);
  let reads = 0;
  const accessor = Object.freeze({ ...owned, get arguments() { reads++; return args; } });
  assert.throws(() => proposal(accessor), /invalid_agent_record/);
  assert.equal(reads, 0);
  assert.equal(proposal(owned), owned);
});

test("agent and operation byte budgets count UTF-8 without allocating encoded buffers", (t) => {
  assert.equal(Buffer.byteLength(full), 4096);
  const args = { a: full, b: full, c: full, d: full };
  const report = { "🌿": [full, "\n\0\""] };
  const size = Buffer.byteLength(JSON.stringify(report));
  const encode = t.mock.method(TextEncoder.prototype, "encode");
  assert.equal(boundedText(full, 4096, "text"), full);
  assert.equal(proposal({ ...plan, arguments: args }).arguments.d, full);
  assert.deepEqual(readOperationValue("string_list", [full, ""]), [full, ""]);
  assert.deepEqual(json(report, "report", size)["🌿"], report["🌿"]);
  assert.equal(encode.mock.callCount(), 0);
});

test("UTF-8 checks preserve individual, aggregate and escaped wire limits", () => {
  assert.throws(() => boundedText(full + "x", 4096, "text"), /invalid_text/);
  const args = { a: full, b: full, c: full, d: full, e: "x" };
  assert.throws(() => proposal({ ...plan, arguments: args }), /invalid_plan_arguments/);
  assert.throws(() => readOperationValue("string_list", [full, "x"]), /invalid_operation_string_list/);
  assert.throws(() => readOperationValue("string_list", [full + "x"]), /invalid_operation_string$/);
  assert.equal(json(full, "report", 4096), full);
  const report = { "🌿": [full, "\n\0\""] };
  const size = Buffer.byteLength(JSON.stringify(report));
  assert.throws(() => json(report, "report", size - 1), /oversized_report/);
  assert.throws(() => json(["界", "界"], "report", 5), /oversized_report/);
  for (const bad of ["\ud800", "\udc00", "\ud800x", "\udc00\ud800"]) {
    assert.throws(() => json({ [bad]: "" }, "report"), /invalid_report/);
    assert.throws(() => json([bad], "report"), /invalid_report/);
    assert.throws(() => proposal({ ...plan, arguments: { a: bad } }), /invalid_plan_text/);
    assert.throws(() => readOperationValue("string_list", [bad]), /invalid_operation_string/);
  }
});
