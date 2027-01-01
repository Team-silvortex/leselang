import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import test from "node:test";
import { admitWorkerChallenge, checkWorkerRequestSize, decodeWorkerJson, exact, FRAME_LIMIT, parseWorkerJsonText, validText } from "../dist/node/worker-protocol.js";

const read = (source, version) => decodeWorkerJson(Buffer.from(source), version);

test("worker shape checks require every expected own key regardless of wire order", () => {
  const keys = Object.freeze(["type", "value"]);
  exact(read('{"value":"done","type":"string"}', 4), keys);
  exact({}, []);
  for (const record of [null, [], "ok", { type: "string" }, { type: "string", extra: 0 },
    { type: "string", value: "done", extra: 0 }, { __proto__: { value: "done" }, type: "string", extra: 0 }]) {
    assert.throws(() => exact(record, keys), /node_worker_invalid_frame/);
  }
});

test("checking a worker result needs no new field iterator", t => {
  const keys = ["type", "value"];
  const iterator = t.mock.fn(keys[Symbol.iterator]);
  keys[Symbol.iterator] = iterator;
  exact(read('{"type":"string","value":"done"}', 4), keys);
  assert.equal(iterator.mock.callCount(), 0);
});

test("short worker text needs no byte count and rejects only unpaired surrogates", t => {
  const bytes = t.mock.method(Buffer, "byteLength");
  for (const value of ["", "a", "雪", "😄", "\ud800\udc00\udbff\udfff", "😄雪😄"]) {
    assert.equal(validText(value, 48), true);
  }
  for (const value of ["\ud800", "\udfff", "\ud800x", "😄\udc00", "\ud800😄", "\udfff\ud800"]) {
    assert.equal(validText(value, 48), false);
    assert.throws(() => read(JSON.stringify(value)), /node_worker_invalid_json/);
  }
  assert.equal(bytes.mock.callCount(), 0);
  assert.equal(validText("😄雪", 7), true);
  assert.equal(validText("😄雪", 6), false);
});

test("an embedded report preserves U+FEFF in scalar text and rejects it before the JSON document", () => {
  const report = JSON.stringify({ schema_version: 1, kind: "operation_task_run", profile: "lese.operations",
    result: { type: "string", value: "\uFEFF雪" }, effects: 0, fuel_remaining: 9999 });
  const prefixed = "\uFEFF" + report;
  assert.equal(parseWorkerJsonText(report, 4).result.value, "\uFEFF雪");
  assert.equal(read(prefixed, 4).result.value, "\uFEFF雪");
  assert.throws(() => parseWorkerJsonText(prefixed, 4), /node_worker_invalid_json/);
});

test("worker request frame size is bounded in every protocol version", () => {
  for (const version of [1, 2, 3, 4]) {
    assert.doesNotThrow(() => checkWorkerRequestSize(version, 64 * 1024, {}));
    assert.throws(() => checkWorkerRequestSize(version, 64 * 1024 + 1, {}), /node_worker_invalid_request/);
  }
});

test("v4 request admission counts compact UTF-8 bytes including escaped application strings", (t) => {
  const limit = 32 * 1024;
  const request = { transport_version: 1, window: "counter", epoch: "boot", session: "run_1",
    request_id: 1, budget_ms: 5000, operation: "counter.measure",
    arguments: { text: '草😀"\\\n'.repeat(340), tail: "" } };
  for (let index = 0; index < 6; index++) request.arguments[`field${index}`] = "x".repeat(4096);
  request.arguments.tail = "x".repeat(limit - Buffer.byteLength(JSON.stringify(request)));
  assert.ok(request.arguments.tail.length < 4096);
  function check(version) {
    const spaced = JSON.stringify(request, null, 2);
    const frameBytes = Buffer.byteLength(spaced) + 128;
    assert.ok(frameBytes > limit && frameBytes <= 64 * 1024);
    checkWorkerRequestSize(version, frameBytes, read(spaced, version));
  }
  assert.equal(Buffer.byteLength(JSON.stringify(request)), limit);
  check(4);
  request.arguments.tail += "x";
  assert.equal(Buffer.byteLength(JSON.stringify(request)), limit + 1);
  assert.throws(() => check(4), /node_worker_invalid_request/);
  for (const version of [1, 2, 3]) check(version);

  const stringify = t.mock.method(JSON, "stringify");
  checkWorkerRequestSize(4, limit, {});
  assert.equal(stringify.mock.callCount(), 0);
});

test("worker challenge admission checks a lowercase 32-byte hex string", () => {
  const challenges = new Set();
  const value = "ab".repeat(32);
  assert.equal(admitWorkerChallenge(value, challenges), value);
  for (const malformed of [null, [value], value.toUpperCase(), value.slice(1)]) {
    assert.throws(() => admitWorkerChallenge(malformed, challenges), /node_worker_invalid_request/);
  }
});

test("a worker challenge remains consumed for the full run and starts fresh in another", () => {
  const challenges = new Set();
  const first = "00".repeat(32), next = "ef".repeat(32);
  assert.equal(admitWorkerChallenge(first, challenges), first);
  assert.equal(admitWorkerChallenge(next, challenges), next);
  assert.throws(() => admitWorkerChallenge(first, challenges), /node_worker_invalid_request/);
  assert.equal(admitWorkerChallenge(first, new Set()), first);
});

test("challenge admission uses one set operation per well-formed value and leaves duplicates consumed", t => {
  const first = "01".repeat(32), next = "fe".repeat(32);
  const seen = new Set([first]);
  const lookups = t.mock.method(seen, "has");
  const inserts = t.mock.method(seen, "add");
  for (const malformed of [null, [next], next.slice(2), next.toUpperCase()]) {
    assert.throws(() => admitWorkerChallenge(malformed, seen), /node_worker_invalid_request/);
  }
  assert.equal(lookups.mock.callCount() + inserts.mock.callCount(), 0);
  assert.equal(admitWorkerChallenge(next, seen), next);
  for (const value of [first, next]) {
    assert.throws(() => admitWorkerChallenge(value, seen), /node_worker_invalid_request/);
  }
  assert.deepEqual([...seen], [first, next]);
  assert.equal(lookups.mock.callCount() + inserts.mock.callCount(), 3);
});

test("plain and escaped worker strings retain their contents and key identity", () => {
  const result = read('{"雪😀":["","尾😀","\\ud83d\\ude00","\\t\\u0000\\\\\\""]}');
  assert.deepEqual(result["雪😀"], ["", "尾😀", "😀", "\t\0\\\""]);
  for (const duplicate of ['{"雪":1,"\\u96ea":2}', '{"\\u96ea":1,"雪":2}']) {
    assert.throws(() => read(duplicate), /node_worker_invalid_json/);
  }
  for (const rawControl of ["\0", "\t", "\n", "\x1f"]) {
    assert.throws(() => read('["a' + rawControl + 'b"]'), SyntaxError);
  }
  assert.throws(() => read('"\\ud800"'), /node_worker_invalid_json/);
  assert.throws(() => read('"unfinished'), /node_worker_invalid_json/);
});

test("a report escape already found in the short scan needs no second boundary search", t => {
  const raw = '{"kind":"operation_task_run","effects":1}';
  const frame = JSON.stringify({ report_json: raw });
  const searches = t.mock.method(RegExp.prototype, "test");
  const result = read(frame, 4);
  searches.mock.restore();
  assert.equal(result.report_json, raw);
  assert.equal(searches.mock.calls.filter(call => call.arguments[0] === frame).length, 0);
});

test("decoded multilingual reports need no Unicode regular expression pass", t => {
  const raw = JSON.stringify({ value: "xé界🌿".repeat(400) });
  const frame = JSON.stringify({ report_json: raw });
  const searches = t.mock.method(RegExp.prototype, "test");
  const result = read(frame, 4);
  searches.mock.restore();
  assert.equal(result.report_json, raw);
  if (typeof String.prototype.isWellFormed === "function") {
    assert.equal(searches.mock.calls.filter(call => call.arguments[0] === raw).length, 0);
  }
});

test("escaped reports keep their exact contents across errors and quote boundaries", () => {
  for (const n of [0, 1, 30, 31, 32, 33, 128, 4096]) {
    const raw = JSON.stringify({ value: "a".repeat(n) + '"\\' + "雪🌿" });
    const encoded = JSON.stringify({ report_json: raw, version: 4 });
    assert.equal(read(encoded, 4).report_json, raw);
    for (const suffix of ['\\', '\\"', '\\\\', '\\n', '\\u0000']) {
      assert.throws(() => read('"' + "a".repeat(n) + suffix, 4), /node_worker_invalid_json/);
    }
    assert.throws(() => read('"' + "a".repeat(n) + '\\q"', 4), SyntaxError);
    assert.throws(() => read('"' + "a".repeat(n) + '\\udfff"', 4), /node_worker_invalid_json/);
    assert.throws(() => read('{"report_json":0,"report\\u005fjson":1}', 4), /node_worker_invalid_json/);
    assert.equal(read(encoded, 4).report_json, raw);
  }
});

test("worker strings have the same UTF-8 byte limit in both spellings", () => {
  const plain = "😀".repeat(FRAME_LIMIT / 4);
  const escaped = plain.slice(2) + "\\ud83d\\ude00";
  assert.equal(Buffer.byteLength(plain), FRAME_LIMIT);
  for (const spelling of [plain, escaped]) {
    assert.equal(read('"' + spelling + '"'), plain);
    assert.throws(() => read('"' + spelling + 'x"'), /node_worker_invalid_json/);
  }
});

test("each worker frame starts an independent fatal UTF-8 decode", () => {
  const source = '\ufeff{"kind":"\ufeff雪","request_id":1.0}';
  assert.equal(read(source, 3).kind, "\ufeff雪");
  assert.throws(() => decodeWorkerJson(Uint8Array.of(0xc3)), TypeError);
  assert.equal(read(source, 3).request_id, 1);
  assert.throws(() => read(source, 4), /node_worker_invalid_json/);
});

test("worker integer spelling is versioned and safe integer limits apply to all versions", () => {
  for (const version of [1, 2, 3, 4]) {
    assert.deepEqual(read("[-9007199254740991,0,9007199254740991]", version),
      [Number.MIN_SAFE_INTEGER, 0, Number.MAX_SAFE_INTEGER]);
    for (const token of ["-0", "1.0", "1e+0", "1.0000000000000001"]) {
      if (version === 4) assert.throws(() => read(token, version), /node_worker_invalid_json/);
      else assert.equal(read(token, version), Number(token));
    }
    for (const token of ["9007199254740992", "-9007199254740992", "1.5", "1e400", "01", "+1", "1.", "1e"]) {
      assert.throws(() => read(token, version), /node_worker_invalid_json/);
    }
  }
});

test("worker numbers are read in place without slicing the remaining frame", t => {
  const slice = t.mock.method(String.prototype, "slice");
  const values = parseWorkerJsonText("[4,1,5000,0,-1,9007199254740991]", 4);
  const legacy = parseWorkerJsonText("[1.0, 1e3, -0]", 3);
  slice.mock.restore();
  assert.deepEqual(values, [4, 1, 5000, 0, -1, Number.MAX_SAFE_INTEGER]);
  assert.deepEqual(legacy, [1, 1000, -0]);
  assert.equal(slice.mock.calls.filter(call => call.arguments.length === 1).length, 0);
});

test("short token scans preserve the full string and number checks at their boundaries", () => {
  for (const length of [30, 31, 32, 33]) {
    const key = "a".repeat(length);
    assert.equal(read('"' + key + '\\n😀"', 4), key + "\n😀");
    assert.throws(() => read('"' + key + '\t"', 4), SyntaxError);
    assert.throws(() => read('"' + key + '\\ud800"', 4), /node_worker_invalid_json/);
    assert.throws(() => read('{"' + key + 'x":0,"' + key + '\\u0078":1}', 4), /node_worker_invalid_json/);
  }
  for (const digits of ["0", "999999999", "1000000000"]) {
    const n = Number(digits);
    assert.equal(read(digits, 4), n);
    assert.equal(read('{"n":' + digits + '}', 4).n, n);
    assert.deepEqual(read("[" + digits + "," + digits + " ]", 4), [n, n]);
    for (const suffix of [".0", "e0"]) {
      assert.equal(read(digits + suffix, 3), n);
      assert.throws(() => read(digits + suffix, 4), /node_worker_invalid_json/);
    }
    assert.throws(() => read("0" + digits, 4), /node_worker_invalid_json/);
  }
});

test("only the opted-in top-level worker profile tolerates noncanonical numeric metrics", () => {
  const profile = '{"worker_profile":{"metrics":[1.0,1e400,2]}}';
  assert.deepEqual(parseWorkerJsonText(profile, 4, true).worker_profile.metrics, [undefined, undefined, 2]);
  assert.throws(() => read(profile, 4), /node_worker_invalid_json/);
  for (const text of ['{"request":' + profile + '}', '{"worker_profile":1.0,"request_id":1.0}',
    '{"worker_profile":{"ms":1.0,"ms":1}}', '{"worker_profile":1e}']) {
    assert.throws(() => parseWorkerJsonText(text, 4, true), /node_worker_invalid_json/);
  }
});

test("worker objects preserve own keys, strict whitespace and duplicate checks at every depth", () => {
  const root = read(' \n{\t"request" \r: [{"__proto__":true, "constructor":false, "toString":null}]} \t', 4);
  const nested = root.request[0];
  for (const value of [root, nested]) assert.equal(Object.getPrototypeOf(value), null);
  assert.deepEqual(Object.entries(nested), [["__proto__", true], ["constructor", false], ["toString", null]]);
  for (const text of ['[{"id":0,"\\u0069d":1}]', '{"__proto__":1,"__proto__":2}', '{"x":\u00a01}',
    '\v[]', '[1,]', '{"x":1,}', 'true false']) {
    assert.throws(() => read(text, 4), /node_worker_invalid_json/);
  }
});

test("the worker counts the root toward the node budget and starts it at depth zero", () => {
  const chain = n => "[".repeat(n) + "null" + "]".repeat(n);
  const array = n => "[" + "0,".repeat(n - 1) + "0]";
  assert.doesNotThrow(() => read(chain(32), 4));
  assert.throws(() => read(chain(33), 4), /node_worker_invalid_json/);
  assert.equal(read(array(16_383), 4).length, 16_383);
  assert.throws(() => read(array(16_384), 4), /node_worker_invalid_json/);
});
