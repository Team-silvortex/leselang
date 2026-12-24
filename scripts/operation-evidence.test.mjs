import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { observationDirectory, verifiedObservations, verifiedTapObservations } from "./consumer-observations.mjs";

const fixture = JSON.parse(await readFile(new URL("../fixtures/application-operations/operation-evidence.json", import.meta.url)));
const prefix = "LESE_OPERATION_EVIDENCE ";
const rows = fixture.cases.map(({ id, expected: observed }) => ({ id, observed }));
const expected = new Map(rows.map(row => [row.id, row.observed]));
const verify = records => verifiedObservations(
  records.map(record => prefix + JSON.stringify(record)).join("\r\n"), expected, "test", prefix);

test("Consumer comparisons keep independent raw results beside the managed receipt", async t => {
  const parent = await mkdtemp(join(tmpdir(), "lese-observations."));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const env = { DEV_EVIDENCE_DIR: join(parent, "run evidence"), DEV_SCRATCH_DIR: join(parent, "scratch") };
  const first = await observationDirectory("gui-consumers", env);
  const next = await observationDirectory("gui-consumers", env);
  const operations = await observationDirectory("operation-evidence", env);
  assert.notEqual(first, next);
  for (const path of [first, next, operations]) assert.equal(dirname(path), env.DEV_EVIDENCE_DIR);
});

test("archived callers must match pinned evidence in top-level and nested TAP diagnostics", () => {
  const check = records => verifiedTapObservations(records.map((row, i) =>
    (i % 2 ? "    # " : "# ") + prefix + JSON.stringify(row)).join("\r\n"), expected, "pinned caller", prefix);
  assert.deepEqual(check(rows), expected);
  assert.throws(() => check(rows.slice(1)));
  assert.throws(() => check([...rows, rows[0]]));
  const wrong = structuredClone(rows);
  wrong.find(row => row.id === "lost-save-reply").observed.writes++;
  assert.throws(() => check(wrong));
});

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
