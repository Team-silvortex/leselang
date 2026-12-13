import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readExpansion } from "./build.mjs";

const fixture = path => JSON.parse(readFileSync(new URL("../../fixtures/" + path, import.meta.url)));
const docs = {
  INTERFACE_JSON: fixture("application-operations/interface-v1.json").valid.find(v => v.id === "stock").descriptor,
  CATALOG_JSON: fixture("host-semantics/stock-tasks-v1.json"),
};
const line = (samples, output = docs) => "INVENTORY_BUILD " + JSON.stringify({ samples, docs: output }) + "\n";

test("only measured stock expansions with the checked interface and catalog enter the report", () => {
  const valid = line([100, 101]);
  assert.deepEqual(readExpansion("running 1 test\n" + valid + "ok\n", 2), [100, 101]);
  for (const input of ["running 0 tests\n", valid + valid, line([100]), line([100, 0]), line([1.2, 101]),
    line([100, 101], { ...docs, INTERFACE_JSON: {} }), line([100, 101], { ...docs, CATALOG_JSON: {} })]) {
    assert.throws(() => readExpansion(input, 2));
  }
});
