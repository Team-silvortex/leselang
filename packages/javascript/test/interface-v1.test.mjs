import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createOperationRegistry, prepareOperationInterface } from "@leselang/bridge/operations";
import { createNodeTaskHost } from "@leselang/bridge/node";
import { generateInterface } from "../tools/generate-interface.mjs";

const read = name => readFileSync(new URL("../../../" + name, import.meta.url), "utf8");
const vectors = () => JSON.parse(read("fixtures/application-operations/interface-v1.json"));
const golden = name => JSON.parse(read("fixtures/host-semantics/" + name));
const plain = value => JSON.parse(JSON.stringify(value));

test("interface v1 projects the shared declarations into the independent task catalogs", () => {
  const { schema_version, valid } = vectors();
  assert.equal(schema_version, 1);
  assert.deepEqual(valid.map(row => row.id), ["stock", "label", "review"]);
  for (const { id, descriptor, catalog } of valid) {
    for (const input of [descriptor, JSON.stringify(descriptor)]) {
      const prepared = prepareOperationInterface(input);
      assert.deepEqual(plain(prepared.operations), descriptor.operations, id);
      assert.deepEqual(plain(prepared.catalog), golden(catalog), id);
    }
  }
});

test("mapped inventory signatures and discovery match the portable contract", () => {
  const stock = vectors().valid.find(row => row.id === "stock");
  const files = generateInterface(read("consumer/javascript/agent/stock.mts"));
  assert.deepEqual(JSON.parse(files["interface.json"]), stock.descriptor);
  assert.deepEqual(JSON.parse(files["catalog.json"]), golden(stock.catalog));
});

test("invalid interface vectors stop before registration, grants or dispatch", () => {
  const { invalid } = vectors();
  assert.ok(invalid?.length, "missing rejection vectors");
  const calls = [];
  const registry = {
    describe() { calls.push("describe"); return []; },
    dispatch() { calls.push("dispatch"); },
  };
  for (const { id, raw, descriptor } of invalid) {
    // Decode the original JSON token stream. A generic parser can erase duplicate keys.
    const input = raw ?? JSON.stringify(descriptor);
    assert.throws(() => prepareOperationInterface(input), /invalid_semantics|invalid_operation_interface/, id);
    assert.throws(() => createNodeTaskHost({
      descriptor: input, executable: process.execPath, registry,
      grants() { calls.push("grants"); return []; }, verify: () => true,
    }), /invalid_semantics|invalid_operation_interface/, id);
    assert.deepEqual(calls, [], id);
  }
});

test("mismatched interface bindings cannot publish a task or enter a handler", () => {
  const { valid, mismatched_bindings } = vectors();
  assert.ok(mismatched_bindings?.length, "missing binding vectors");
  for (const { id, base, operations } of mismatched_bindings) {
    const { descriptor } = valid.find(row => row.id === base);
    const calls = [];
    const registry = createOperationRegistry(operations.map(op => ({
      ...op, handle() { calls.push(op.name); },
    })));
    assert.throws(() => createNodeTaskHost({
      descriptor, registry, executable: process.execPath,
      grants() { calls.push("grants"); return []; }, verify: () => true,
    }), /operation_registry_mismatch/, id);
    assert.deepEqual(calls, [], id);
  }
});

test("interface byte limits accept a full multibyte field and reject one more byte", () => {
  const { valid, utf8_limits } = vectors();
  assert.ok(utf8_limits, "missing UTF-8 boundaries");
  const { descriptor, call } = valid.find(row => row.id === "label");
  const fill = size => "中".repeat(Math.floor(size / 3)) + "a".repeat(size % 3);
  const raw = JSON.stringify(descriptor);
  const padded = raw + " ".repeat(utf8_limits.document - Buffer.byteLength(raw));
  const prepared = prepareOperationInterface(padded);
  assert.throws(() => prepareOperationInterface(padded + " "));
  const summary = fill(utf8_limits.summary);
  const withSummary = text => ({ ...descriptor, tasks: [{ ...descriptor.tasks[0], summary: text }] });
  assert.equal(prepareOperationInterface(withSummary(summary)).catalog.tasks[0].summary, summary);
  assert.throws(() => prepareOperationInterface(withSummary(summary + "a")));
  const zone = fill(utf8_limits.argument);
  const plan = value => prepared.prepare(call.task, { ...call.arguments, zone: value });
  assert.equal(plan(zone).arguments.zone, zone);
  assert.throws(() => plan(zone + "a"));
});
