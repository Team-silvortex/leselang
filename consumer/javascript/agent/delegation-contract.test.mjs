import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { readDelegation } from "./delegation/contract.mjs";

const load = async path => JSON.parse(await readFile(new URL("../../../" + path, import.meta.url), "utf8"));
const { contract } = await load("fixtures/discovery/delegation-v1.json");

test("the contract, fixture and existing object handoff use the same closed reference", async () => {
  const schema = await load("docs/schemas/lese-delegation-v1.schema.json");
  const handoff = await load("docs/schemas/lese-handoff-v1.schema.json");
  assert.deepEqual(schema.$defs, handoff.$defs);
  assert.equal(schema.properties.authority.$ref, "#/$defs/objectReference");
  assert.equal(schema.properties.profile.const, contract.profile);
  assert.equal(schema.properties.schema_version.const, contract.schema_version);
  assert.equal(schema.properties.recovery.properties.mode.const, contract.recovery.mode);
  for (const [field, rule] of [[null, schema], ["authority", schema.$defs.objectReference],
    ["recovery", schema.properties.recovery]]) {
    const sample = field ? contract[field] : contract;
    assert.equal(rule.additionalProperties, false);
    assert.deepEqual(new Set(rule.required), new Set(Object.keys(sample)));
    assert.deepEqual(Object.keys(rule.properties).sort(), Object.keys(sample).sort());
    for (const key of rule.required) {
      const copy = structuredClone(contract);
      delete (field ? copy[field] : copy)[key];
      assert.throws(() => readDelegation(copy), /invalid_delegation/);
    }
  }
  assert.deepEqual(readDelegation(contract), contract);
});

test("a delegated route admits only decoded inert data, three distinct roles and two distinct tasks", () => {
  let touched = false;
  const accessor = Object.defineProperty({ ...contract }, "caller", {
    enumerable: true, get() { touched = true; return contract.caller; },
  });
  for (const value of [
    null, JSON.stringify(contract), accessor, Object.create(contract), { ...contract, [Symbol()]: "hidden" },
    { ...contract, authority: JSON.stringify(contract.authority) }, { ...contract, caller: contract.authority.instance },
    { ...contract, caller: contract.recovery.reader }, { ...contract, submit_task: contract.recovery.task },
    { ...contract, recovery: { ...contract.recovery, reader: contract.authority.instance } },
    { ...contract, recovery: { ...contract.recovery, task: "x".repeat(65) } },
    { ...contract, caller: "name with spaces" }, { ...contract, schema_version: "1" },
  ]) assert.throws(() => readDelegation(value), /invalid_delegation/);
  assert.equal(touched, false);
});
