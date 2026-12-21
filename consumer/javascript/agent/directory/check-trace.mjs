// Shared Node and offline browser acceptance. Use the Consumer-visible
// event stream independently of the application snapshots in each test.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const cases = JSON.parse(readFileSync(new URL("../../../../fixtures/discovery/call-log-v1.json", import.meta.url)));
const phases = ["effect_requested", "effect_authorized", "effect_dispatched", "effect_accepted"];

export function checkVerifiedTrace(rows) {
  return checkWorkflowTrace(rows);
}

// A fully executed editor VM can still lose delivery. Check both the
// caller's terminal state and the adapter's later disposition of the reply.
export function checkWorkflowTrace(rows, delivery = "verified") {
  assert.ok(["verified", "missing", "revoked"].includes(delivery));
  const interrupted = delivery !== "verified";
  const status = interrupted ? "cancelled" : "verified";
  const end = rows.find(row => row.event === "workflow_finished" && row.status === status);
  assert.ok(end, status + " workflow");
  const trace = rows.filter(row => row.trace_id === end.trace_id);
  assert.equal(trace[0].event, "workflow_started");
  assert.equal(end.possible_partial_effects, interrupted);
  assert.equal(trace.at(-1).event, interrupted ? cases[delivery].at(-1) : "workflow_finished");
  assert.deepEqual(trace.filter(row => row.call_id === end.call_id).map(row => row.event),
    ["workflow_started", "workflow_finished"]);
  assert.equal(end.trace_id, end.call_id);
  assert.ok(end.caller_instance);
  assert.ok(trace.every(row => row.caller_instance === end.caller_instance));
  const calls = trace.filter(row => row.event === "call_dispatched");
  assert.equal(calls.length, cases.workflow.length);
  assert.equal(new Set(calls.map(call => call.call_id)).size, cases.workflow.length);
  for (const [index, { host, task, effects }] of cases.workflow.entries()) {
    const call = calls[index];
    assert.equal(call.host, host);
    assert.equal(call.task, task);
    assert.equal(call.parent_call_id, end.call_id);
    const events = trace.filter(row => row.call_id === call.call_id);
    for (const field of ["callee_instance", "context_id", "grant_id", "parent_call_id"]) {
      assert.ok(call[field], field);
      for (const row of events) {
        if (field !== "grant_id" || row.event !== "call_requested") assert.equal(row[field], call[field], field);
      }
    }
    const expected = host === "editor" ? cases[delivery] : cases.verified;
    const afterDispatch = expected.indexOf("call_dispatched") + 1;
    const length = 2 + effects * phases.length;
    assert.deepEqual(events.map(row => row.event), [
      ...expected.slice(0, afterDispatch), ...Array(length).fill("runtime"), ...expected.slice(afterDispatch),
    ], host + " delivery order");
    const records = events.slice(afterDispatch, afterDispatch + length).map(row => row.runtime);
    assert.equal(records[0].event, "session_started");
    assert.equal(records.at(-1).event, "session_completed");
    for (const record of records) {
      assert.equal(record.session_id, call.call_id);
      assert.equal(record.kind, "lese_log");
    }
    for (let i = 1; i <= effects; i++) {
      assert.deepEqual(records.filter(record => record.effect_index === i).map(record => record.event), phases);
    }
  }
  return calls;
}
