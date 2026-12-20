import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const fixture = JSON.parse(await readFile(new URL(
  "../../../fixtures/discovery/delegation-v1.json", import.meta.url), "utf8"));
const demo = fileURLToPath(new URL("../agent/delegation-demo.mjs", import.meta.url));
const run = (...args) => promisify(execFile)(process.execPath, [demo, ...args], { timeout: 15000 });

test("the standalone delegation demo recovers with logging off or on and never repeats the action", async () => {
  const plain = await run();
  const traced = await run("--trace");
  assert.equal(plain.stderr, "");
  assert.deepEqual(JSON.parse(plain.stdout), {
    action: "unconfirmed", withoutGrant: "permission_denied", submitAsReader: "permission_denied",
    query: "verified", observations: ["queued", "succeeded"], sameReceipt: true, result: fixture.result,
    retained: { submissions: 1, jobs: 1, reads: 4 },
  });
  assert.equal(traced.stdout, plain.stdout);
  assert.ok(!traced.stderr.includes(fixture.input));
  assert.doesNotMatch(traced.stderr, /receipt|permit|arguments|result|observation/);
  const rows = traced.stderr.trim().split("\n").map(line => JSON.parse(line));
  assert.equal(rows.filter(row => row.task === "submit" && row.event === "call_dispatched").length, 1);
  assert.equal(rows.filter(row => row.task === "recover" && row.event === "call_verified").length, 2);
});

test("the demo distinguishes missing evidence from an authoritative failure", async () => {
  const unknown = JSON.parse((await run("unknown")).stdout);
  const failed = JSON.parse((await run("failure")).stdout);
  assert.deepEqual(unknown.observations, ["unknown"]);
  assert.equal(unknown.sameReceipt, null);
  assert.deepEqual(unknown.retained, fixture.before_submit.after);
  assert.deepEqual(failed.observations, ["queued", "failed"]);
  assert.equal(failed.sameReceipt, true);
  assert.deepEqual(failed.retained, { submissions: 1, jobs: 1, reads: 4 });
  for (const report of [unknown, failed]) {
    assert.equal(report.action, "unconfirmed");
    assert.equal(report.query, "verified");
    assert.equal(report.result, null);
    assert.equal(report.submitAsReader, "permission_denied");
  }
});
