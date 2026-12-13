import assert from "node:assert/strict";
import test from "node:test";
import { boundedText, json, proposal } from "../dist/agent/data.js";
import { readOperationValue } from "../dist/operations/index.js";

const plan = { summary: "Reserve stock", source: "fn main() {}", inputMode: "named_strings" };
const full = "xé界🌿".repeat(409) + "界界";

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
