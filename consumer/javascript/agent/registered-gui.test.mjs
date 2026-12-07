import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { checkRegisteredGui, parseGuiReport } from "./registered-gui.mjs";

test("primary and readback GUI reports require canonical remaining Fuel within the initial budget", () => {
  const identity = { schema_version: 1, kind: "javascript_task_run", profile: "javascript.registered" };
  for (const result of [{ type: "boolean", value: true }, { type: "string", value: "draft" }]) {
    const base = { ...identity, result, effects: 2, objects_before: [], objects_after: [] };
    const report = (token) => JSON.stringify({ ...base, fuel_remaining: "FUEL" }).replace('"FUEL"', token);
    for (const token of ["0", "10000"]) assert.equal(parseGuiReport(report(token)).fuel_remaining, Number(token));
    for (const token of ["10001", "-1", '"1"', "1.0", "1e0", "-0", "9999.00000000000001"]) {
      assert.throws(() => parseGuiReport(report(token)), /Fuel/, token);
    }
    assert.throws(() => parseGuiReport(JSON.stringify(base)), /Fuel/);
    assert.throws(() => parseGuiReport(JSON.stringify({ ...base, objects_after: [{ fuel_remaining: 1 }] })), /Fuel/);
  }
  const failed = { ...identity, status: "failed", execution_failure: { code: "execution_failed" }, possible_partial_effects: true };
  assert.deepEqual(parseGuiReport(JSON.stringify(failed)), failed);
});

test("a failed GUI execution cannot supply a fresh readback value", () => {
  const identity = { schema_version: 1, kind: "javascript_task_run", profile: "javascript.registered" };
  const successfulRead = { ...identity, result: { type: "string", value: "current draft" }, effects: 2,
    fuel_remaining: 9994, objects_before: [], objects_after: [] };
  const failure = { status: "failed", execution_failure: { code: "execution_failed" },
    error: "Read failed", possible_partial_effects: true };
  const read = (record) => parseGuiReport(JSON.stringify(record), { readOnly: true });
  assert.equal(read(successfulRead).result.value, "current draft");
  assert.deepEqual(parseGuiReport(JSON.stringify({ ...identity, ...failure })), { ...identity, ...failure });
  assert.throws(() => parseGuiReport(JSON.stringify({ ...successfulRead, execution_failure: failure.execution_failure })),
    /failure status/);
  assert.throws(() => read({ ...successfulRead, ...failure }), /readback/);
  assert.throws(() => read({ ...successfulRead, execution_failure: failure.execution_failure }), /readback/);
});

test("the Node GUI Consumer verifies the shared publication cases and reads both controls in fresh workers", async (t) => {
  const suffix = process.platform === "win32" ? ".exe" : "";
  const worker = fileURLToPath(new URL(`../../../target/lean/leselang-agent-worker${suffix}`, import.meta.url));
  const fixture = fileURLToPath(new URL("../../../fixtures/registered-gui/publication.json", import.meta.url));
  await checkRegisteredGui(worker, fixture, ({ id }) => t.diagnostic(id));
});
