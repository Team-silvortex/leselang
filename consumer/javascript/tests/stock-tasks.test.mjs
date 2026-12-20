import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";

const path = relative => fileURLToPath(new URL(relative, import.meta.url));
const grants = () => ["stock.write", "stock.read"];
async function open(t, options) {
  const { createStockTasks } = await import("../agent/stock-tasks.mjs");
  const app = createStockTasks(options);
  t.after(() => app.agent.close());
  return app;
}

test("the checked-in stock bindings, descriptor and agent catalog match the annotated source", () => {
  execFileSync(process.execPath, [path("../../../packages/javascript/tools/generate-interface.mjs"), "--check",
    path("../agent/stock.mts"), path("../agent/generated/")], { timeout: 15_000 });
});

test("an agent discovers and invokes a generated inventory task with two verified VM Effects", async t => {
  const { agent, snapshot } = await open(t, { grants });
  const catalog = agent.discover();
  assert.deepEqual(JSON.parse(JSON.stringify(catalog)), JSON.parse(await readFile(path("../agent/generated/catalog.json"), "utf8")));
  const write = catalog.tasks.find(task => task.effect === "write");
  assert.deepEqual(write.capabilities, ["stock.write", "stock.read"]);
  assert.deepEqual(Object.keys(write.parameters), ["item"]);
  const label = 'bin "15"\n备件\nfn main() = false';
  const args = { item: label };
  const pending = agent.invoke(write.id, args);
  args.item = "later";
  const outcome = await pending;
  assert.equal(outcome.status, "verified", outcome.error);
  assert.equal(outcome.effects, 2);
  assert.ok(outcome.fuel_remaining > 0 && outcome.fuel_remaining < 10_000);
  assert.deepEqual(outcome.result, { type: "integer", value: "9007199254740998" });
  assert.deepEqual(snapshot(), { available: 9007199254740998n, reservations: [[9007199254740993n, label]] });
  const read = catalog.tasks.find(task => task.effect === "read");
  const observed = await agent.invoke(read.id, {});
  assert.equal(observed.status, "verified", observed.error);
  assert.equal(observed.effects, 1);
  assert.deepEqual(observed.result, outcome.result);
  assert.equal(snapshot().reservations.length, 1);
});

test("a raw operation, invented inputs and incomplete grants cannot reserve stock", async t => {
  let allowed = [];
  const { agent, snapshot } = await open(t, { grants: () => allowed });
  const before = snapshot();
  await assert.rejects(agent.invoke("stock.reserve", { item: "x" }));
  await assert.rejects(agent.invoke("reserve_stock", { item: "x", source: "fn main() = false" }));
  for (allowed of [[], ["stock.read"], ["stock.write"]]) {
    const result = await agent.invoke("reserve_stock", { item: "x" });
    assert.equal(result.status, "failed");
    assert.equal(result.result, undefined);
    assert.deepEqual(snapshot(), before);
  }
});

test("a false balance after a real stock write is withheld with no replay", async t => {
  const { Stock } = await import("../agent/stock.mts");
  class Drift extends Stock {
    remaining(ticket) { return super.remaining(ticket) + 1n; }
  }
  const { agent, snapshot } = await open(t, { grants, stock: new Drift() });
  const result = await agent.invoke("reserve_stock", { item: "parts" });
  assert.equal(result.status, "failed");
  assert.equal(result.error, "application_verification_failed");
  assert.equal(result.possiblePartialEffects, true);
  assert.equal(result.result, undefined);
  assert.deepEqual(snapshot(), { available: 9007199254740998n, reservations: [[9007199254740993n, "parts"]] });
});
