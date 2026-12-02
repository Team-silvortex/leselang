import assert from "node:assert/strict";
import test from "node:test";
import { AgentSession, createSessionLog } from "@leselang/bridge";

const sessionId = "job.21-A";
const secret = "NeverRecord_0901";
const native = (level, event, fields = {}) => JSON.stringify({
  schema_version: 1, kind: "lese_log", session_id: sessionId, level, event, ...fields,
});
const subscription = (records, minLevel = "debug") => createSessionLog({ sessionId, minLevel,
  sink: record => records.push(record) });
const makeAgent = (execute, verify = () => true) => new AgentSession({
  host: { describe: async () => ({ private: secret }), execute, verify },
  provider: { plan: async ({ message }) => ({ summary: secret, source: 'fn main(secret: string) = true', arguments: { secret: message } }) },
});

test("agent and imported VM observations share the live task while payloads and foreign records stay private", async () => {
  const records = [], log = subscription(records);
  const agent = makeAgent(async (_plan, _signal, taskLog) => {
    assert.equal(taskLog.acceptRuntimeLine(native("debug", "effect_requested", {
      effect_index: 1, fuel_remaining: 8, operation: "app.save", arguments: [secret], result: secret,
      challenge: secret, source: secret, path: secret, task_id: 999, step_index: 99,
    })), true);
    assert.equal(taskLog.acceptRuntimeLine(native("error", "effect_requested")), false);
    assert.equal(taskLog.acceptRuntimeLine(native("error", "session_failed", { session_id: "another" })), false);
    return { text: secret };
  });
  for (const task_id of [1, 2]) {
    const outcome = await agent.submit(secret, log);
    assert.equal(outcome.status, "verified");
    assert.equal(outcome.report.text, secret);
    assert.deepEqual(records.map(r => r.event), ["agent_describing", "agent_planning", "agent_executing",
      "effect_requested", "agent_verifying", "agent_verified"]);
    assert.ok(records.every(r => r.task_id === task_id && r.session_id === sessionId && Object.isFrozen(r)));
    assert.deepEqual(records[3], { schema_version: 1, kind: "lese_log", session_id: sessionId, level: "debug",
      event: "effect_requested", task_id, effect_index: 1, fuel_remaining: 8, operation: "app.save" });
    assert.ok(!JSON.stringify(records).includes(secret));
    records.length = 0;
  }
});

test("level thresholds select warnings and errors, including partial-effect failures", async () => {
  for (const [minLevel, events] of [
    ["debug", ["effect_authorized", "session_started", "effect_rejected", "session_failed"]],
    ["info", ["session_started", "effect_rejected", "session_failed"]],
    ["warn", ["effect_rejected", "session_failed"]], ["error", ["session_failed"]],
  ]) {
    const records = [], log = subscription(records, minLevel);
    for (const [level, event] of [["debug", "effect_authorized"], ["info", "session_started"],
      ["warn", "effect_rejected"], ["error", "session_failed"]]) log.acceptRuntimeLine(native(level, event));
    assert.deepEqual(records.map(r => r.event), events);
  }
  const records = [], log = subscription(records, "warn");
  const agent = makeAgent(async () => { throw new Error(secret); });
  const result = await agent.submit(secret, log);
  assert.equal(result.error, secret);
  assert.deepEqual(records.map(r => [r.event, r.level, r.possible_partial_effects]), [["agent_failed", "error", true]]);
  assert.ok(!JSON.stringify(records).includes(secret));
});

test("cancellation during execution keeps its actual effect state under a throwing sink", async () => {
  let release;
  const records = [];
  const agent = makeAgent(() => new Promise(resolve => { release = resolve; }));
  const log = createSessionLog({ sessionId, minLevel: "warn", sink(record) {
    records.push(record);
    if (records.length === 1) throw new Error(secret);
    return Promise.reject(new Error(secret));
  } });
  const pending = agent.submit(secret, log);
  while (!release) await Promise.resolve();
  assert.equal(agent.cancel(), true);
  release(secret);
  assert.equal((await pending).status, "cancelled");
  assert.deepEqual(records.map(r => [r.event, r.level, r.possible_partial_effects]), [
    ["agent_cancelling", "warn", true], ["agent_cancelled", "warn", true],
  ]);
});

test("subscriptions validate host configuration and ignore malformed diagnostic input", () => {
  const records = [], log = subscription(records);
  for (const id of ["", "ü", "abc/def", "a".repeat(65), "a\nb"]) {
    assert.throws(() => createSessionLog({ sessionId: id, minLevel: "debug", sink() {} }), /invalid_session_log/);
  }
  for (const minLevel of ["trace", "__proto__", {}, null]) {
    assert.throws(() => createSessionLog({ sessionId, minLevel, sink() {} }), /invalid_session_log/);
  }
  for (const malformed of [secret, "null", "{}", native("warn", "__proto__"), native("debug", "agent_planning"),
    native("debug", "effect_authorized", { kind: "other" }), native("error", "session_failed", { text: secret.repeat(1024) })]) {
    assert.equal(log.acceptRuntimeLine(malformed), false);
  }
  assert.deepEqual(records, []);
  assert.equal(log.acceptRuntimeLine(native("error", "session_failed", {
    effect_index: -1, operation: "sensitive text\n", stage: secret, fuel_remaining: Number.MAX_SAFE_INTEGER + 1,
  })), true);
  assert.deepEqual(records, [{ kind: "lese_log", schema_version: 1, session_id: sessionId, event: "session_failed", level: "error" }]);
});
