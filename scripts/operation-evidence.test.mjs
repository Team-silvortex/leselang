import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { verifiedObservations } from "./consumer-observations.mjs";

const fixture = JSON.parse(await readFile(new URL("../fixtures/application-operations/operation-evidence.json", import.meta.url)));
const prefix = "LESE_OPERATION_EVIDENCE ";
const rows = fixture.cases.map(({ id, expected: observed }) => ({ id, observed }));
const expected = new Map(rows.map(row => [row.id, row.observed]));
const verify = records => verifiedObservations(
  records.map(record => prefix + JSON.stringify(record)).join("\r\n"), expected, "test", prefix);

test("the operation comparison checks the full evidence from every scenario exactly once", () => {
  assert.equal(expected.size, 6);
  assert.deepEqual(verify(rows), expected);
  assert.throws(() => verify(rows.slice(1)));
  assert.throws(() => verify([...rows, rows[0]]));
  for (const change of [
    row => row.writes++,
    row => row.interruption = null,
    row => row.lookup_receipts.reverse(),
    row => row.lookup_result = null,
  ]) {
    const modified = structuredClone(rows);
    change(modified.find(row => row.id === "lost-save-reply").observed);
    assert.throws(() => verify(modified));
  }
});
