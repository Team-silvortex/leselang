// Keep the documents alive in Chrome while their grant owner exits. Only
// public references and diagnostic labels are copied to the replacement.
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { on, once } from "node:events";
import { checkWorkflowTrace } from "../../agent/directory/check-trace.mjs";
import { summarizeTrace } from "./trace.mjs";

const deliveries = ["missing", "revoked", "verified"];

function examine({ rows, caller, outcome, source }, mode, delivery, index, fixture) {
  assert.deepEqual(source, { selected: "A", revision: "0", title: fixture.values.selection, reads: index + 1 });
  const { steps } = outcome;
  if (delivery !== "verified") assert.equal(steps[2].error, "caller_left");
  assert.deepEqual(steps.slice(0, 2).map(step => step.result.value), [fixture.values.selection, fixture.values.status]);
  if (mode === "off") return assert.deepEqual(rows, []);
  assert.doesNotMatch(JSON.stringify(rows), /document-7|not-authorized|ready|confirmed|arguments|challenge|receipt|result|permit/);
  assert.ok(rows.every(row => row.schema_version === 1 && row.kind === "lese_call"));
  const truncated = rows.filter(row => row.event === "trace_truncated");
  assert.equal(truncated.length, mode === "overflow" ? 1 : 0);
  if (truncated.length) {
    assert.equal(rows.filter(row => row.event === "approval_denied").length + truncated[0].dropped, 260);
  }
  const calls = checkWorkflowTrace(rows, delivery);
  const summary = summarizeTrace(rows);
  assert.equal(summary.effects, 14);
  assert.equal(summary.calls.get(calls[2].call_id).count, 10);
  const final = { missing: "ended_without_reply", revoked: "late_reply_discarded", verified: "call_verified" };
  assert.equal(summary.calls.get(calls[2].call_id).state, final[delivery]);
  assert.equal(rows.filter(row => row.event === "call_dispatched").length, 3);
  for (const [i, call] of calls.entries()) {
    assert.equal(call.caller_instance, caller);
    assert.equal(call.callee_instance, steps[i].reference.instance);
    const grants = rows.filter(row => row.grant_id === call.grant_id && !row.call_id);
    assert.deepEqual(grants.map(row => row.event), ["grant_issued", "grant_retired"]);
    assert.equal(grants[1].reason, "caller_left");
    for (const row of grants) {
      assert.equal(row.caller_instance, caller);
      assert.equal(row.callee_instance, call.callee_instance);
      assert.equal(row.context_id, call.context_id);
    }
  }
  if (delivery !== "verified") {
    const cancel = rows.find(row => row.event === "delivery_cancelled");
    assert.equal(cancel.possible_partial_effects, true);
    assert.equal(cancel.reason, "caller_left");
    assert.ok(cancel.sequence < rows.find(row => row.event === "workflow_finished").sequence);
    assert.throws(() => checkWorkflowTrace(rows, delivery === "missing" ? "revoked" : "missing"), assert.AssertionError);
  }
  return calls.at(-1);
}

async function run(mode, view, previous, restart) {
  const child = fork(new URL("./trace-owner.mjs", import.meta.url), [mode], {
    execArgv: [], stdio: ["ignore", "ignore", "inherit", "ipc"], timeout: 60_000,
  });
  const exited = once(child, "exit");
  const messages = on(child, "message", { close: ["disconnect", "exit"] });
  const next = async expected => {
    const { value } = await messages.next();
    assert.equal(value?.[0].event, expected, "owner must report " + expected);
    return value[0];
  };
  const proofs = [], results = [];
  let sequence = 0;
  async function visit(index) {
    if (index === deliveries.length) {
      assert.deepEqual(await exited, [0, null]);
      return restart?.(proofs, results);
    }
    const delivery = deliveries[index];
    child.send({ event: "open", delivery });
    const { url } = await next("editor");
    await view.withDocument(new URL(url), async ({ editor, click, waitFor, snapshot }) => {
      if (delivery === "missing") await editor('document.body.dataset.pause = "before-reply"');
      child.send({ event: "paired", previous: previous?.[index] });
      await next("ready");
      assert.deepEqual(await snapshot(), view.retained());
      child.send({ event: "approve", delivery });
      if (delivery !== "verified") {
        if (delivery === "missing") await view.boundary(editor, "held");
        else assert.equal((await next("held")).effects, 10);
        assert.deepEqual(await snapshot(), view.retained(1, 1));
        child.send({ event: "retire" });
        view.stopped((await next("stopped")).outcome);
        if (delivery === "missing") await click("#leave");
        else child.send({ event: "deliver" });
      }
      const report = await next("settled");
      const { outcome, rows, source } = report;
      if (delivery === "verified") {
        assert.equal(outcome.status, "verified");
        assert.deepEqual(outcome.steps.map(step => step.effects), [2, 2, 10]);
        assert.equal(outcome.steps[2].result.value, view.fixture.values.selection);
      } else view.stopped(outcome);
      await waitFor('document.querySelector("#connection").textContent === "已断开"', "old page disconnected");
      if (delivery === "missing") await editor('document.dispatchEvent(new Event("resume"))');
      const dom = await snapshot();
      assert.deepEqual(dom, view.retained(1, 1));
      const label = examine(report, mode, delivery, index, view.fixture);
      for (const row of rows) assert.equal(row.sequence, ++sequence);
      const previousLabel = previous?.[index].label;
      if (previousLabel) {
        for (const field of ["caller_instance", "callee_instance", "trace_id", "call_id", "context_id", "grant_id"]) {
          assert.notEqual(label[field], previousLabel[field], field);
        }
      }
      proofs.push({ reference: outcome.steps[2].reference, label });
      const { steps, ...status } = outcome;
      results.push({ ...status, steps: steps.map(({ reference, ...step }) => step), source, dom });
      await visit(index + 1);
      assert.deepEqual(await snapshot(), dom, "a later call changed a retired editor");
    });
  }
  try { await visit(0); }
  finally {
    await messages.return();
    if (child.connected) child.disconnect();
    await exited;
  }
  return results;
}

export async function compareOwners(mode, view) {
  return run(mode, view, undefined, async (proofs, before) => {
    const after = await run(mode, view, proofs);
    assert.deepEqual(after, before, "restart changed results or retained writes");
  });
}
