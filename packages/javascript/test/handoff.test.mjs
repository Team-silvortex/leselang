import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import * as sdk from "../dist/index.js";

const { envelope, cases } = JSON.parse(readFileSync(new URL("../../../fixtures/handoff/v1.json", import.meta.url)));
const delivery = JSON.stringify(envelope);
const plan = { task: envelope.target_task, arguments: { [envelope.input]: envelope.value } };
function receiver(options) {
  assert.equal(typeof sdk.createHandoffReceiver, "function");
  return sdk.createHandoffReceiver({
    id: envelope.id, currentTarget: () => envelope.target, authorized: () => true, ...options,
  });
}

test("handoff v1 compares every delivered field with independent source evidence", () => {
  for (const { name, change, accepted } of cases) {
    const wire = JSON.stringify({ ...envelope, ...change, source: { ...envelope.source, ...change.source },
      target: { ...envelope.target, ...change.target } });
    const attempt = receiver();
    assert.deepEqual(attempt.offer, { id: envelope.id, target: envelope.target });
    const accept = () => attempt.accept(wire, envelope, plan);
    if (accepted) accept()();
    else assert.throws(accept, /handoff/, name);
    assert.throws(() => attempt.accept(delivery, envelope, plan), /handoff_spent/, name);
  }
});

test("handoff v1 owns bounded scalar data and rejects ambiguous or extra authority", () => {
  assert.equal(typeof sdk.readHandoff, "function");
  const raw = structuredClone(envelope);
  const owned = sdk.readHandoff(raw);
  raw.target.visit = "later";
  assert.deepEqual(owned, envelope);
  for (const value of [owned, owned.source, owned.target]) assert.ok(Object.isFrozen(value));
  assert.deepEqual(sdk.readObjectReference(JSON.stringify(owned.source)), owned.source);
  const edge = "中".repeat(1365) + "!";
  assert.equal(sdk.readHandoff({ ...envelope, value: edge }).value, edge);
  for (const value of [
    delivery.replace('"id":', '"id":"x","id":'), delivery.replace('"visit":', '"visit":"x","visit":'),
    delivery.replace('"schema_version":1', '"schema_version":1.0'), " ".repeat(32768) + delivery,
    { ...envelope, source: JSON.stringify(envelope.source) }, { ...envelope, id: "x".repeat(65) },
    { ...envelope, target: { ...envelope.target, visit: "" } }, { ...envelope, target_task: "x\n" },
    ...[edge + "!", "\ud800", "a\0", 12, null].map(value => ({ ...envelope, value })),
    { ...envelope, get source() { assert.fail("accessor invoked"); } },
  ]) assert.throws(() => sdk.readHandoff(value), /invalid_handoff/);
});

test("a matching delivery cannot redirect a local offer or widen the receiving task", () => {
  for (const changed of [{ ...envelope, id: "new" }, { ...envelope, target: { ...envelope.target, visit: "new" } }]) {
    assert.throws(() => receiver().accept(changed, changed, plan), /handoff_mismatch/);
  }
  for (const next of [{ ...plan, arguments: JSON.stringify(plan.arguments) }, { ...plan, task: "other" }, { ...plan, arguments: { title: "A002" } },
    { ...plan, arguments: { title: "A001", body: "extra" } }]) {
    assert.throws(() => receiver().accept(delivery, envelope, next), /handoff_mismatch/);
  }
});

test("local permission and visit are live at reservation, admission, commit and receipt", () => {
  assert.throws(() => receiver({ authorized: () => Promise.resolve(true) }), /handoff_denied/);
  let live = true;
  const target = structuredClone(envelope.target);
  const options = { authorized: () => live, currentTarget: () => target };
  const prior = receiver(options);
  target.revision = "2";
  assert.throws(() => prior.accept(delivery, envelope, plan), /handoff_stale/);
  target.revision = "0";
  const attempt = receiver(options);
  const check = attempt.accept(delivery, envelope, plan);
  check();
  live = false;
  assert.throws(check, /handoff_denied/);
  live = true;
  assert.throws(check, /handoff_spent/);
  const fresh = receiver(options);
  const guard = fresh.accept(delivery, envelope, plan);
  fresh.close();
  assert.throws(guard, /handoff_spent/);
});
