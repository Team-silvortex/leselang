// Shared Node and offline browser acceptance. Use the Consumer-visible
// event stream independently of the application snapshots in each test.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const cases = JSON.parse(readFileSync(new URL("../../../../fixtures/discovery/call-log-v1.json", import.meta.url)));
const phases = ["effect_requested", "effect_authorized", "effect_dispatched", "effect_accepted"];

export function checkVerifiedTrace(rows) {
  const end = rows.find(row => row.event === "workflow_finished" && row.status === "verified");
  assert.ok(end, "verified workflow");
  const trace = rows.filter(row => row.trace_id === end.trace_id);
  assert.equal(trace[0].event, "workflow_started");
  const calls = trace.filter(row => row.event === "call_dispatched");
  assert.equal(new Set(calls.map(call => call.call_id)).size, cases.workflow.length);
  for (const [index, { host, task, effects }] of cases.workflow.entries()) {
    const call = calls[index];
    assert.equal(call.host, host);
    assert.equal(call.task, task);
    assert.equal(call.parent_call_id, end.call_id);
    const events = trace.filter(row => row.call_id === call.call_id);
    assert.deepEqual(events.filter(row => !row.runtime).map(row => row.event), cases.verified);
    const records = events.filter(row => row.event === "runtime").map(row => row.runtime);
    assert.equal(records.length, 2 + effects * phases.length, host + " VM events");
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
