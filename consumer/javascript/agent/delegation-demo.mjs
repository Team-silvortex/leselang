// All three applications run on private pipes with in-memory test data.
// The launcher chooses the roles, approves the calls and controls timing.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHostDirectory } from "./directory/directory.mjs";
import { startApplication } from "./directory/process.mjs";

const fixture = JSON.parse(await readFile(new URL(
  "../../../fixtures/discovery/delegation-v1.json", import.meta.url), "utf8"));
const args = process.argv.slice(2);
const trace = args.includes("--trace");
if (trace) args.splice(args.indexOf("--trace"), 1);
const mode = args[0] ?? "success";
if (args.length > 1 || !["success", "failure", "unknown"].includes(mode))
  throw new Error("Usage: node delegation-demo.mjs [success|failure|unknown] [--trace]");

const directory = createHostDirectory({
  log: trace && { minLevel: "debug", sink: row => console.error(JSON.stringify(row)) },
});
const launched = [];
async function start(host, pause) {
  const app = await startApplication(directory, host, { pause });
  launched.push(app);
  return app;
}

try {
  const a = await start(fixture.roles.caller);
  const b = await start(fixture.roles.authority, mode === "unknown" ? "before-submit" : "after-submit");
  const d = await start(fixture.roles.reader);
  const authority = directory.agent.resolve({ instance: b.instance });
  const contract = await b.bindDelegation({
    ...fixture.contract, caller: a.instance, authority, recovery: { ...fixture.contract.recovery, reader: d.instance },
  });
  const handle = await d.keepRecovery(contract);
  const write = b.grant(authority, contract.submit_task, a.agent);
  const pending = a.delegate(contract, fixture.input, write.permit);
  const checkpoint = await Promise.race([b.paused, pending]);
  assert.equal(checkpoint.submissions, mode === "unknown" ? 0 : 1);
  await a.close();
  const action = await pending;
  assert.equal(action.status, "unconfirmed");
  await b.resume();

  const withoutGrant = await d.recover(handle);
  const read = b.grant(authority, contract.recovery.task, d.agent);
  const submitAsReader = await d.agent.invoke(authority, contract.submit_task, { value: fixture.input }, read.permit);
  assert.equal(withoutGrant.error, "permission_denied");
  assert.equal(submitAsReader.error, "permission_denied");
  const first = await d.recover(handle, read.permit);
  assert.equal(first.status, "verified");
  const observations = [first.observation.status];
  let latest = first, sameReceipt = null;
  if (mode !== "unknown") {
    // Only B's job executor completes this job. The agent can only read.
    const stored = mode === "failure" ? await b.finish(authority, "failed")
      : await b.finish(authority, "succeeded", fixture.result);
    latest = await d.recover(handle, read.permit);
    assert.equal(latest.status, "verified");
    assert.deepEqual(latest.observation, stored);
    sameReceipt = latest.observation.receipt === first.observation.receipt;
    observations.push(latest.observation.status);
  }
  const retained = await b.snapshot();
  assert.equal(retained.submissions, checkpoint.submissions);
  console.log(JSON.stringify({ action: action.status, withoutGrant: withoutGrant.error,
    submitAsReader: submitAsReader.error, query: latest.status, observations, sameReceipt,
    result: latest.observation.result, retained }, null, 2));
} finally {
  await Promise.all(launched.map(app => app.close()));
}
