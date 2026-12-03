import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import test from "node:test";
import { decodeWorkerJson, FRAME_LIMIT } from "../dist/node/worker-protocol.js";

const read = (source, version) => decodeWorkerJson(Buffer.from(source), version);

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
