import assert from "node:assert/strict";
import test from "node:test";
import { observations, snapshots } from "../dist/agent/registered-evidence.js";
import { readReport } from "../dist/semantics/report.js";

function control(identifier, value = "") {
  return { identifier, title: "", role: "text_field", value, enabled: true, editable: true, clicks: 0 };
}

test("frozen application inventory and permuted wire fields yield the same ordered snapshot", () => {
  const application = Object.freeze([
    Object.freeze({ ...control("z", "last"), clicks: -0 }),
    Object.freeze({ ...control("a", "first"), clicks: 0xffff_ffff }),
  ]);
  const expected = JSON.stringify([
    { clicks: 0xffff_ffff, editable: true, enabled: true, identifier: "a", role: "text_field", title: "", value: "first" },
    { clicks: 0, editable: true, enabled: true, identifier: "z", role: "text_field", title: "", value: "last" },
  ]);
  const reversed = [...application].reverse().map(row => Object.fromEntries(Object.entries(row).reverse()));
  const report = readReport(JSON.stringify({ previous: reversed, latest: application }));
  assert.equal(snapshots(application), expected);
  assert.deepEqual(observations(report, { before: "previous", after: "latest" }), { before: expected, after: expected });
  assert.equal(application[0].identifier, "z");
  assert.ok(Object.is(application[0].clicks, -0));
  assert.deepEqual(report.latest.map(row => [row.identifier, row.clicks]), [["z", 0n], ["a", 0xffff_ffffn]]);
});

test("single-control snapshots need no identifier index and larger lists still reject duplicates", t => {
  const row = control("review", "pending");
  const adds = t.mock.method(Set.prototype, "add");
  const single = snapshots([row]);
  adds.mock.restore();
  assert.deepEqual(JSON.parse(single), [row]);
  assert.throws(() => snapshots([{ ...row }, control("other"), control("review", "done")]),
    /invalid_application_observation/);
  assert.throws(() => snapshots([control("")]), /invalid_application_observation/);
  assert.equal(adds.mock.calls.filter(call => call.arguments[0] === row.identifier).length, 0);
});

test("standard application rows produce canonical snapshots without sorting their field names", () => {
  const first = Object.freeze(control("z", "last"));
  const second = Object.freeze(Object.assign(Object.create(null),
    Object.fromEntries(Object.entries(control("a", "first")).reverse())));
  const rows = Object.freeze([first, second]);
  const fields = ["clicks", "editable", "enabled", "identifier", "role", "title", "value"];
  const expected = JSON.stringify([second, first], fields);
  const sort = Array.prototype.sort;
  let fieldSorts = 0;
  Array.prototype.sort = function (...args) {
    if (this.length === fields.length && this.every(key => fields.includes(key))) fieldSorts++;
    return sort.apply(this, args);
  };
  let snapshot;
  try { snapshot = snapshots(rows); } finally { Array.prototype.sort = sort; }
  assert.equal(snapshot, expected);
  assert.equal(rows[0], first);
  assert.equal(rows[1], second);
  assert.equal(fieldSorts, 0);
});

test("decoded report observations use owned row values without repeating descriptor reads", (t) => {
  const before = [control("z"), control("a")], after = [control("a", "saved"), control("z")];
  const fields = { before: "previous", after: "latest" };
  const expected = { before: snapshots(before), after: snapshots(after) };
  const report = readReport(JSON.stringify({ previous: before, latest: after }));
  const rowFields = new Set(Object.keys(before[0]));
  const descriptor = Object.getOwnPropertyDescriptor;
  let descriptorReads = 0;
  const probe = t.mock.method(Object, "getOwnPropertyDescriptor", (target, key) => {
    if (rowFields.has(key)) descriptorReads++;
    return descriptor(target, key);
  });
  const result = observations(report, fields);
  probe.mock.restore();
  assert.deepEqual(result, expected);
  assert.equal(descriptorReads, 0);
});

test("report observations require exact inventory rows and unique identifiers on either side", () => {
  const valid = [control("a")];
  const { enabled, ...incomplete } = valid[0];
  const invalid = [
    [{ ...valid[0], annotation: "unexpected" }],
    [{ ...incomplete, active: enabled }],
    [valid[0], control("a", "another value")],
    [{ ...valid[0], clicks: 0x1_0000_0000 }],
    [{ ...valid[0], clicks: -1 }],
    [{ ...valid[0], clicks: JSON.rawJSON("0.0") }],
  ];
  const fields = { before: "previous", after: "latest" };
  for (const inventory of invalid) {
    for (const field of [fields.before, fields.after]) {
      const report = readReport(JSON.stringify({ previous: valid, latest: valid, [field]: inventory }));
      assert.ok(report);
      assert.throws(() => observations(report, fields));
    }
  }
});

test("an invalid decoded report inventory is rejected before serialization", (t) => {
  const report = readReport(JSON.stringify({ previous: [{ ...control("a"), role: ["text_field"] }], latest: [] }));
  assert.ok(report);
  const stringify = JSON.stringify;
  let serializations = 0;
  const probe = t.mock.method(JSON, "stringify", (value, ...options) => {
    if (Array.isArray(value)) serializations++;
    return stringify(value, ...options);
  });
  assert.throws(() => observations(report, { before: "previous", after: "latest" }));
  probe.mock.restore();
  assert.equal(serializations, 0);
});

test("an application row with a replacement field fails the observation check", () => {
  const row = control("a");
  for (const field of Object.keys(row)) {
    const { [field]: original, ...others } = row;
    assert.throws(() => snapshots([{ ...others, replacement: original }]), /invalid_application_observation/, field);
  }
});

test("application evidence rejects non-data properties and holes before diagnosing row contents", () => {
  const invalid = { ...control("a"), clicks: -1 };
  assert.throws(() => snapshots([invalid]), /invalid_application_observation/);
  const extra = { ...control("a"), annotation: true };
  assert.throws(() => snapshots([extra, control("b")]), /invalid_application_observation/);
  const hidden = Object.defineProperty(control("b"), "title", { enumerable: false });
  const symbol = { ...control("b"), [Symbol("note")]: "annotation" };
  let reads = 0;
  const accessor = { enumerable: true, get() { reads++; return "title"; } };
  const rowAccessor = Object.defineProperty(control("b"), "title", accessor);
  const arrayAccessor = Object.defineProperty([invalid, control("b")], 1, accessor);
  const hole = [invalid];
  hole.length = 2;
  for (const rows of [[invalid, hidden], [invalid, symbol], [invalid, rowAccessor], [extra, rowAccessor], arrayAccessor, hole]) {
    assert.throws(() => snapshots(rows), /invalid_application_evidence/);
  }
  assert.equal(reads, 0);
});

test("snapshot fields admit 4096 UTF-8 bytes and require paired surrogates", () => {
  const atLimit = "🌿".repeat(1024);
  assert.equal(JSON.parse(snapshots([control("a", atLimit)]))[0].value, atLimit);
  assert.throws(() => snapshots([control("a", atLimit + "x")]), /invalid_application_observation/);
  for (const unit of ["\ud800", "\udc00"]) {
    assert.throws(() => snapshots([control("a", unit)]), /invalid_application_evidence/);
  }
});

test("the complete escaped inventory fits exactly 128 KiB before one extra byte is refused", () => {
  const limit = 128 * 1024;
  const rows = Array.from({ length: 6 }, (_, index) => control(String(index), "\0".repeat(3600)));
  // Each NUL uses six ASCII bytes in the serialized snapshot.
  const padding = limit - Buffer.byteLength(JSON.stringify(rows));
  assert.ok(padding > 0 && padding < 4096);
  rows[0].title = "x".repeat(padding);
  assert.equal(Buffer.byteLength(snapshots(rows)), limit);
  rows[0].title += "x";
  assert.throws(() => snapshots(rows), /invalid_application_evidence/);
  rows[0].clicks = -1;
  assert.throws(() => snapshots(rows), /invalid_application_evidence/, "the byte limit precedes row diagnostics");
});

test("one application snapshot uses one serialization and no JSON round trip", (t) => {
  const rows = [control("z"), control("a")];
  const stringify = JSON.stringify, parse = JSON.parse;
  let serializations = 0, parses = 0;
  t.mock.method(JSON, "stringify", (...args) => {
    if (Array.isArray(args[0])) serializations++;
    return stringify(...args);
  });
  t.mock.method(JSON, "parse", (...args) => {
    if (args[0].startsWith("[{")) parses++;
    return parse(...args);
  });
  assert.deepEqual(parse(snapshots(rows)).map(row => row.identifier), ["a", "z"]);
  assert.deepEqual({ serializations, parses }, { serializations: 1, parses: 0 });
});

test("bounded UTF-8 accounting admits mixed-width fields without per-field byte buffers", (t) => {
  // 1 + 2 + 3 + 4 bytes per repetition.
  const atLimit = "xé界🌿".repeat(409) + "界界";
  assert.equal(Buffer.byteLength(atLimit), 4096);
  const encode = TextEncoder.prototype.encode;
  let buffers = 0;
  t.mock.method(TextEncoder.prototype, "encode", function (value) {
    if (value === atLimit) buffers++;
    return encode.call(this, value);
  });
  assert.equal(JSON.parse(snapshots([control("a", atLimit)]))[0].value, atLimit);
  assert.throws(() => snapshots([control("a", atLimit + "x")]), /invalid_application_observation/);
  assert.equal(buffers, 0);
});
