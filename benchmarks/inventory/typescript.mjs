import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { hrtime } from "node:process";
import { createNodeOperationHost, createNodeTaskHost } from "../../packages/javascript/dist/node/index.js";
import { createCommitOnlyRegistry, prepareOperationInterface } from "../../packages/javascript/dist/operations/index.js";
import { Stock } from "../../consumer/javascript/agent/stock.mts";
import { verifyStockTask } from "../../consumer/javascript/agent/stock-tasks.mjs";
import { bindOperations, descriptor } from "../../consumer/javascript/agent/generated/bindings.mjs";

const now = hrtime.bigint;
const fixture = name => JSON.parse(readFileSync(new URL("../../fixtures/" + name, import.meta.url), "utf8"));
const cases = fixture("application-operations/direct-task-outcomes.json");
const catalog = fixture("host-semantics/" + cases.catalog);
const tasks = ["read", "reserve"].map(id => cases.cases.find(row => row.id === id));

// Only the binding changes. Both paths keep the typed registry, live authority,
// receipt selection, prepared Lese programs and application verifier.
export function manualBindings(stock) {
  return createCommitOnlyRegistry([
    { name: "stock.available", parameters: {}, result: "integer", capability: "stock.read",
      handle: () => stock.available() },
    { name: "stock.reserve", parameters: { item: "string" }, result: "integer", capability: "stock.write",
      handle: ({ item }, context) => context.commit(() => stock.reserve(item)) },
    { name: "stock.remaining", parameters: { ticket: "integer" }, result: "integer", capability: "stock.read",
      handle: ({ ticket }) => stock.remaining(ticket) },
  ]);
}

const bindings = { manual: manualBindings, generated: bindOperations };

function checkStock(stock, expected) {
  const { available, reservations } = stock.snapshot();
  assert.deepEqual({ available: String(available), reservations: reservations.map(([id, item]) => [String(id), item]) },
    cases.ledgers[expected.ledger]);
}

async function sample(executable, spec, bind) {
  const { expected, grants } = spec;
  const intent = cases.intents[spec.intent];
  const stock = new Stock();
  let verify_ns;
  const start = now();
  const registry = bind(stock);
  const registered = now();
  const host = createNodeTaskHost({
    descriptor, registry, executable, grants: () => grants, observe: () => stock.observe(),
    receiptOperations: ["stock.reserve"],
    verify(evidence) {
      const begin = now();
      const ok = verifyStockTask(evidence);
      verify_ns = Number(now() - begin);
      return ok;
    },
  });
  const ready = now();
  try {
    const discovered = host.discover();
    const task = discovered.tasks.find(entry => entry.id === expected.task);
    const selected = now();
    const outcome = await host.invoke(task.id, intent.arguments);
    const done = now();
    assert.deepEqual(JSON.parse(JSON.stringify(discovered)), catalog);
    assert.equal(task.id, expected.task);
    assert.deepEqual(outcome, cases.outcomes[expected.outcome]);
    checkStock(stock, expected);
    return { setup_ns: Number(ready - start), registry_ns: Number(registered - start),
      discover_ns: Number(selected - ready), invoke_ns: Number(done - selected), verify_ns };
  } finally { host.close(); }
}

// The ready handshake is opt-in at the operation layer. Replay the same Lese
// program on an independent ledger so instrumentation cannot affect invoke_ns.
const prepared = prepareOperationInterface(descriptor);
async function probe(executable, spec, bind) {
  const { expected, grants } = spec;
  const outcome = cases.outcomes[expected.outcome];
  const stock = new Stock();
  const registry = bind(stock);
  const plan = prepared.prepare(expected.task, cases.intents[spec.intent].arguments);
  const attempts = [];
  let elapsed = 0n;
  const host = createNodeOperationHost({
    profile: "lese.operations", executable, grants: () => grants, observe: () => stock.observe(),
    registry: {
      describe: registry.describe,
      async dispatch(name, args, authority) {
        attempts.push(name);
        const start = now();
        const value = await registry.dispatch(name, args, authority);
        elapsed += now() - start;
        return value;
      },
    },
    receiptOperations: ["stock.reserve"], verify: verifyStockTask,
  });
  try {
    const { signal } = new AbortController();
    const profiles = [];
    const raw = await host.executeProfiled(plan, signal, sample => profiles.push(sample));
    const begin = now();
    const ok = await host.verify(raw, plan, signal);
    const probe_verify_ns = Number(now() - begin);
    assert.equal(ok, true);
    const report = JSON.parse(raw);
    for (const key of ["effects", "result", "fuel_remaining"]) assert.deepEqual(report[key], outcome[key]);
    assert.deepEqual(attempts, expected.attempts);
    checkStock(stock, expected);
    assert.equal(profiles.length, 1);
    const { wall_ns, startup_ns, spawn_call_ns, shutdown_ns, handler_ns, worker_profile, request_count } = profiles[0];
    const { compile_ns, exchange_ns, vm_local_ns, exchange_count, effects_accepted } = worker_profile;
    for (const n of [request_count, exchange_count, effects_accepted]) assert.equal(n, outcome.effects);
    return { worker_ns: wall_ns, startup_ns, spawn_call_ns, shutdown_ns, compile_ns, vm_local_ns,
      exchange_ns, handler_ns, dispatch_ns: Number(elapsed), probe_verify_ns };
  } finally { host.close(); }
}

// Control for the time between registrations. Reuse one untouched ledger
// per batch and construct only the registry, without starting a worker.
function batchRegistration(bind, count) {
  const stock = new Stock();
  const before = stock.snapshot();
  let registry;
  const start = now();
  for (let i = 0; i < count; i++) registry = bind(stock);
  const perBind = Number(now() - start) / count;
  assert.deepEqual(registry.describe(), prepared.operations.map(({ effect, ...op }) => op));
  assert.deepEqual(stock.snapshot(), before);
  return perBind;
}

async function pairedCalls(arms, pairs, warmup) {
  const rows = [];
  const [a, b] = Object.keys(arms);
  for (let pair = -warmup; pair < pairs; pair++) {
    for (const [index, spec] of tasks.entries()) {
      const order = (pair + index) % 2 ? [b, a] : [a, b];
      const row = { pair, task: spec.expected.task, first: order[0] };
      for (const key of order) row[key] = await sample(arms[key].executable, spec, arms[key].bind);
      for (const key of order) Object.assign(row[key], await probe(arms[key].executable, spec, arms[key].bind));
      rows.push(row);
    }
  }
  return rows;
}

export async function measureStartup({ before, after }, pairs, warmup) {
  const rows = await pairedCalls({
    before: { executable: before, bind: bindOperations },
    after: { executable: after, bind: bindOperations },
  }, pairs, warmup);
  return rows.filter(row => row.pair >= 0);
}

export async function measureTypeScript(executable, pairs, warmup, batch) {
  assert.ok(Number.isSafeInteger(batch) && batch > 0);
  const rows = await pairedCalls({
    manual: { executable, bind: manualBindings },
    generated: { executable, bind: bindOperations },
  }, pairs, warmup);
  // Run the tight loop last so it cannot prime the primary task comparison.
  for (const row of rows) {
    const order = row.first === "manual" ? ["manual", "generated"] : ["generated", "manual"];
    for (const key of order) row[key].registry_batch_ns = batchRegistration(bindings[key], batch);
  }
  return rows.filter(row => row.pair >= 0);
}
