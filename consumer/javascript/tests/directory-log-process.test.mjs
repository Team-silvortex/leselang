import assert from "node:assert/strict";
import test from "node:test";
import { createHostDirectory } from "../agent/directory/directory.mjs";
import { startApplication } from "../agent/directory/process.mjs";
import { prepareSave } from "../agent/directory/transfer.mjs";
import { checkVerifiedTrace } from "../agent/directory/check-trace.mjs";

function setup(t, minLevel = "debug") {
  const rows = [];
  const directory = createHostDirectory({ log: { minLevel, sink: row => rows.push(row) } });
  const start = async (name, options) => {
    const app = await startApplication(directory, name, options);
    t.after(() => app.close());
    return app;
  };
  return { agent: directory.agent, start, rows };
}

test("real worker records join the exact call, its grant and one three-application workflow", { timeout: 30000 }, async t => {
  const { start, agent, rows } = setup(t);
  const approvals = new Map();
  const editor = await start("editor");
  for (const app of [editor, await start("catalog"), await start("service")]) {
    const ref = agent.resolve({ instance: app.instance });
    approvals.set(app.instance, app.grant(ref, ref.host === "editor" ? "save_draft" : "inspect"));
  }
  const result = await prepareSave(agent, approvals).run();
  assert.equal(result.status, "verified");
  assert.equal((await editor.snapshot()).saves, 1);
  const calls = checkVerifiedTrace(rows);
  for (const [index, call] of calls.entries()) {
    assert.equal(call.callee_instance, result.steps[index].reference.instance);
    assert.ok(rows.some(row => row.event === "grant_issued" && row.grant_id === call.grant_id));
  }
  const editorSession = rows.find(row => row.host === "editor" && row.runtime);
  for (const field of ["caller_instance", "callee_instance", "context_id", "grant_id", "parent_call_id"]) {
    const crossed = rows.map(row => row === editorSession ? { ...row, [field]: "another-owner" } : row);
    assert.throws(() => checkVerifiedTrace(crossed), assert.AssertionError, field);
  }
  const delivered = rows.find(row => row.host === "editor" && row.event === "call_verified");
  const premature = rows.filter(row => row !== delivered);
  premature.splice(premature.indexOf(editorSession), 0, delivered);
  assert.throws(() => checkVerifiedTrace(premature), assert.AssertionError, "delivery before VM records");
  assert.doesNotMatch(JSON.stringify(rows), /document-7|ready|confirmed|arguments|challenge|receipt|result|permit/);
});

test("the CLI demo emits opt-in JSON Lines on stderr and keeps the report unchanged", { timeout: 30000 }, async () => {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const { fileURLToPath } = await import("node:url");
  const demo = fileURLToPath(new URL("../agent/directory-demo.mjs", import.meta.url));
  const run = (...args) => promisify(execFile)(process.execPath, [demo, "--editors", "2", ...args], { timeout: 12000 });
  const plain = await run();
  const traced = await run("--trace");
  assert.equal(plain.stderr, "");
  assert.equal(traced.stdout, plain.stdout);
  assert.deepEqual(JSON.parse(traced.stdout).writes, [0, 1]);
  const rows = traced.stderr.trim().split("\n").map(line => JSON.parse(line));
  checkVerifiedTrace(rows);
  const refused = rows.filter(row => row.event === "call_rejected");
  assert.deepEqual(refused.map(row => row.reason), ["stale_reference", "permission_denied"]);
  assert.equal(rows.filter(row => row.event === "workflow_finished" && row.status === "cancelled").length, 1);
  assert.doesNotMatch(traced.stderr, /document-7|obsolete|title|arguments|receipt|permit/);
});

for (const interrupted of ["revoke", "exit"]) {
  test("real editor after a retained save distinguishes " + interrupted + " from verified delivery",
    { timeout: 20000 }, async t => {
      const { agent, start, rows } = setup(t);
      const original = await start("editor", { pause: "after-save" });
      const target = agent.resolve({ instance: original.instance });
      const grant = original.grant(target, "save_draft");
      const pending = agent.invoke(target, "save_draft", { title: "retained-title" }, grant.permit);
      const retained = await Promise.race([original.paused, pending]);
      assert.equal(retained.saves, 1);
      assert.equal(retained.saved, "retained-title");
      if (interrupted === "revoke") grant.revoke();
      else process.kill(original.pid, "SIGKILL");
      const result = await pending;
      assert.equal(result.status, "cancelled");
      assert.equal(result.possiblePartialEffects, true);
      const stop = rows.find(row => row.event === "delivery_cancelled");
      assert.equal(stop.reason, interrupted === "revoke" ? "permission_revoked" : "host_left");
      if (interrupted === "revoke") {
        await original.workerStopped;
        await original.resume();
        assert.deepEqual(await original.snapshot(), retained);
        await original.close();
      } else await original.exited;
      const replacement = await start("editor");
      const fresh = agent.resolve({ instance: replacement.instance });
      const denied = await agent.invoke(fresh, "save_draft", { title: "repeat" }, stop.grant_id);
      assert.equal(denied.error, "permission_denied");
      assert.equal((await replacement.snapshot()).saves, 0);
      const old = rows.filter(row => row.call_id === stop.call_id);
      assert.equal(old.at(-1).event, interrupted === "revoke" ? "late_reply_discarded" : "ended_without_reply");
      assert.equal(rows.some(row => row.event === "call_verified"), false);
      assert.doesNotMatch(JSON.stringify(rows), /retained-title|repeat/);
    });
}

test("the live IPC requester is the recorded caller even across same-name replacements", { timeout: 20000 }, async t => {
  const { start, agent, rows } = setup(t, "info");
  const source = await start("catalog");
  const ref = agent.resolve({ instance: source.instance });
  const launcher = source.grant(ref, "inspect");
  const readers = [];
  for (let i = 0; i < 2; i++) {
    const editor = await start("editor");
    readers.push(editor.instance);
    assert.deepEqual((await editor.locateSelection()).reference, ref);
    assert.equal((await editor.readSelection(launcher.permit)).error, "permission_denied");
    const own = source.grant(ref, "inspect", editor.agent);
    assert.equal((await editor.readSelection(own.permit)).status, "verified");
    assert.equal((await editor.snapshot()).saves, 0);
    await editor.close();
    assert.equal(own.signal.aborted, true);
  }
  const delivered = rows.filter(row => row.event === "call_verified");
  assert.deepEqual(delivered.map(row => row.caller_instance), readers);
  assert.deepEqual(rows.filter(row => row.event === "call_rejected").map(row => row.caller_instance), readers);
  assert.equal(new Set(delivered.map(row => row.grant_id)).size, 2);
  assert.equal(new Set(delivered.map(row => row.context_id)).size, 1);
  for (const call of delivered) {
    assert.equal(call.callee_instance, source.instance);
    assert.deepEqual(rows.filter(row => row.call_id === call.call_id && row.runtime)
      .map(row => row.runtime.event), ["session_started", "session_completed"]);
    assert.ok(rows.some(row => row.event === "grant_retired" && row.grant_id === call.grant_id && row.reason === "caller_left"));
  }
});
