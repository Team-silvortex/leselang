import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import test from "node:test";
import { admitWorkerChallenge, checkWorkerRequestSize, decodeWorkerJson, FRAME_LIMIT, parseWorkerJsonText } from "../dist/node/worker-protocol.js";

const read = (source, version) => decodeWorkerJson(Buffer.from(source), version);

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
