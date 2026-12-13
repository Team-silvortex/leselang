import assert from "node:assert/strict";
import test from "node:test";
import { archive, verify } from "./abort.mjs";

test("retirement replay separates reason creation, propagation and observed delivery on matched calls", () => {
  const config = { calls: 64, warmup: 0, reverse: false };
  const raw = {};
  for (const version of ["v1", "v2"]) {
    raw[version] = {};
    for (const [i, task] of ["read_stock", "reserve_stock"].entries()) {
      raw[version][task] = Array.from({ length: 64 }, (_, j) => ({
        first: j % 3, launches: j % 64 ? 0 : 3, effects: i + 1, notifications: i + 1,
        native_ns: 33, reason_ns: 20, propagation_ns: 10, split_ns: 30,
        listened_reason_ns: 21, listened_propagation_ns: 15, listened_ns: 36,
      }));
    }
  }
  const metadata = { configuration: config };
  const { summary, compressed } = archive(raw, metadata);
  assert.deepEqual(verify(summary, compressed), raw);
  const result = summary.results.v2.reserve_stock;
  assert.equal(result.warm, 63);
  assert.equal(result.reason_ns.p50, 20);
  assert.equal(result.propagation_ns.p50, 10);
  assert.equal(result.listener_delta_ns.p50, 5);
  for (const change of [
    r => r.first++, r => r.launches--, r => r.notifications--, r => r.effects--, r => r.payload = "private",
    r => r.split_ns++, r => r.listened_ns++, r => { r.reason_ns = -1; r.propagation_ns = 31; },
    r => { r.reason_ns -= 0.5; r.propagation_ns += 0.5; },
  ]) {
    const copy = structuredClone(raw);
    change(copy.v1.reserve_stock[0]);
    assert.throws(() => archive(copy, metadata));
  }
});
