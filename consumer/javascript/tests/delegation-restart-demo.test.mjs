import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const demo = fileURLToPath(new URL("../agent/delegation-restart-demo.mjs", import.meta.url));
const fixture = JSON.parse(await readFile(new URL(
  "../../../fixtures/discovery/delegation-restart-v1.json", import.meta.url), "utf8"));

for (const mode of ["success", "failure", "unknown"]) {
  const scenario = fixture.cases[mode];
  test("the restart demo independently counts writes and reads for " + mode, async () => {
    const args = mode === "success" ? [demo] : [demo, mode];
    const { stdout } = await promisify(execFile)(process.execPath, args, { timeout: 15000 });
    assert.deepEqual(JSON.parse(stdout), {
      originalCall: fixture.interrupted,
      oldAddress: "stale_reference", oldPermit: "permission_denied", submitOnRestart: "unknown_task",
      query: "verified", job: scenario.status, result: scenario.result,
      sameReceipt: scenario.submissions ? true : null,
      originalSubmissions: scenario.submissions, restartedSubmissions: 0,
      jobs: scenario.submissions, documents: scenario.documents, databaseUnchanged: true,
    });
  });
}
