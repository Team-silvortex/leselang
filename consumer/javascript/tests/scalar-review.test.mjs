import assert from "node:assert/strict";
import test from "node:test";
import { createNodeOperationHost, getOperationInterruption, NodeOperationCompileError } from "@leselang/bridge/node";
import { createOperationRegistry } from "@leselang/bridge/operations";
import { worker } from "../agent/worker.mjs";

const executable = process.platform === "win32" ? worker + ".exe" : worker;
const capability = "records.read";
const review = "records.recovery.review";
const summary = Object.freeze({ status: "busy", revision: null, generation: 2 });
const original = Object.freeze({ ...summary, owner: "b".repeat(64) });
const replacement = Object.freeze({ ...summary, owner: "c".repeat(64) });

function reader(t, changeAt) {
  const observations = [], dispatches = [];
  function observe() {
    const current = observations.length + 1 >= changeAt ? replacement : original;
    observations.push(current);
    return current;
  }
  const registry = createOperationRegistry([
    { name: review, parameters: {}, result: "string", capability,
      handle(_, context) {
        dispatches.push(review);
        if (observe().owner !== original.owner) context.interrupt("owner_changed");
        return JSON.stringify(summary);
      } },
    { name: "records.value", parameters: { key: "string" }, result: "string", capability,
      handle() { dispatches.push("records.value"); assert.fail("unexpected value read"); } },
  ]);
  const host = createNodeOperationHost({ executable, registry, profile: "lese.operations", compileDiagnostics: "v1",
    grants: () => [capability], observe,
    verify({ report, before, after }) {
      return before.owner === original.owner && after.owner === before.owner
        && report.effects === 1 && report.result.type === "string" && report.result.value === JSON.stringify(summary);
    },
  });
  t.after(() => host.close());

  // Keep the raw worker report private until the owner has verified this read.
  async function read(call = review + "()") {
    const plan = { summary: "Review a pending record", source: "fn main() = " + call, arguments: {} };
    const signal = new AbortController().signal;
    const raw = await host.execute(plan, signal);
    if (!await host.verify(raw, plan, signal)) return { verified: false };
    return { verified: true, value: JSON.parse(JSON.parse(raw).result.value) };
  }
  return { observations, dispatches, read };
}

test("a read-only review checks the same owner at admission, callback and delivery", async t => {
  const app = reader(t, Infinity);
  assert.deepEqual(await app.read(), { verified: true, value: summary });
  assert.deepEqual(app.observations, [original, original, original]);
  assert.deepEqual(app.dispatches, [review]);
});

// The worker sees the selected catalog only. A name from a different scope
// and a misspelling both identify an unknown operation in that catalog.
for (const [label, call, detail, marked] of [
  ["different scope", "jobs.current()", { code: "unknown_operation", operation: "jobs.current" }, "jobs.current"],
  ["typo", "records.recovery.reveiw()", { code: "unknown_operation", operation: "records.recovery.reveiw" }, "records.recovery.reveiw"],
  ["wrong key type", "records.value(key: 1)", { code: "argument_type_mismatch", operation: "records.value",
    parameter: "key", expected: "string", actual: "integer" }, "1"],
]) {
  test(`a read-only review rejects a ${label} before dispatch`, async t => {
    const app = reader(t, Infinity);
    await assert.rejects(app.read(call), error => {
      assert.ok(error instanceof NodeOperationCompileError);
      const start = Buffer.from("fn main() = " + call).indexOf(marked);
      assert.deepEqual(error.diagnostic, { phase: "compile", ...detail, span: { start, end: start + marked.length } });
      assert.equal(getOperationInterruption(error), undefined);
      return true;
    });
    assert.deepEqual(app.observations, [original]);
    assert.deepEqual(app.dispatches, []);
  });
}

test("a new owner at callback interrupts a review even with the same status and revision", async t => {
  const app = reader(t, 2);
  await assert.rejects(app.read(), error => {
    assert.deepEqual(getOperationInterruption(error), { operation: review, requestId: 1, code: "owner_changed" });
    assert.doesNotMatch(error.message, /busy|b{64}|c{64}/);
    return true;
  });
  assert.deepEqual(app.observations, [original, replacement]);
  assert.deepEqual(app.dispatches, [review]);
});

test("a new owner before delivery withholds the completed review even with the same status and revision", async t => {
  const app = reader(t, 3);
  assert.deepEqual(await app.read(), { verified: false });
  assert.deepEqual(app.observations, [original, original, replacement]);
  assert.deepEqual(app.dispatches, [review]);
});
