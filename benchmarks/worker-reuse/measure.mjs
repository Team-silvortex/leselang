import assert from "node:assert/strict";
import { channel } from "node:diagnostics_channel";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { hrtime } from "node:process";
import { createNodeTaskHost } from "../../packages/javascript/dist/node/index.js";
import { Stock } from "../../consumer/javascript/agent/stock.mts";
import { verifyStockTask } from "../../consumer/javascript/agent/stock-tasks.mjs";
import { bindOperations, descriptor } from "../../consumer/javascript/agent/generated/bindings.mjs";

const fixture = name => JSON.parse(readFileSync(new URL("../../fixtures/" + name, import.meta.url)));
const cases = fixture("application-operations/direct-task-outcomes.json");
const catalog = fixture("host-semantics/" + cases.catalog);
const children = channel("child_process");

function createHost(executable, spec, mode) {
  const { expected, grants } = spec;
  const args = cases.intents[spec.intent].arguments;
  let stock;
  // Registration captures the methods once. Reset only the fixture ledger
  // before each invocation, including on the default one-shot path.
  const host = createNodeTaskHost({
    descriptor, executable, grants: () => grants, observe: () => stock.observe(),
    registry: bindOperations({
      available: () => stock.available(),
      reserve: item => stock.reserve(item),
      remaining: ticket => stock.remaining(ticket),
    }),
    receiptOperations: ["stock.reserve"], verify: verifyStockTask,
    ...(mode === "sequential" ? { workerReuse: "sequential-v1" } : {}),
  });
  const discovered = host.discover();
  assert.deepEqual(JSON.parse(JSON.stringify(discovered)), catalog);
  const { id } = discovered.tasks.find(t => t.id === expected.task);
  return {
    close: host.close,
    async invoke() {
      stock = new Stock();
      const start = hrtime.bigint();
      const outcome = await host.invoke(id, args);
      const ns = Number(hrtime.bigint() - start);
      assert.deepEqual(outcome, cases.outcomes[expected.outcome]);
      const { available, reservations } = stock.snapshot();
      assert.deepEqual({ available: String(available), reservations: reservations.map(([n, item]) => [String(n), item]) },
        cases.ledgers[expected.ledger]);
      return ns;
    },
  };
}

async function series(executable, spec, index, count, cold) {
  const rows = [], spawned = [];
  const capture = ({ process }) => spawned.push(process);
  const hosts = {};
  let resident;
  async function close() {
    const drain = resident && resident.exitCode === null && resident.signalCode === null && once(resident, "close");
    resident = null;
    for (const host of Object.values(hosts)) host.close();
    if (drain) await drain;
  }
  children.subscribe(capture);
  try {
    for (let pair = 0; pair < count; pair++) {
      const order = (pair + index) % 2 ? ["sequential", "default"] : ["default", "sequential"];
      const row = { pair, first: order[0] };
      for (const mode of order) {
        if (cold || !pair) hosts[mode] = createHost(executable, spec, mode);
        assert.equal(spawned.length, 0);
        row[mode + "_ns"] = await hosts[mode].invoke();
        row[mode + "_spawns"] = spawned.length;
        const sequential = mode === "sequential";
        assert.equal(spawned.length, Number(!sequential || cold || pair % 64 === 0));
        if (spawned.length) {
          const child = spawned.pop();
          assert.deepEqual(child.spawnargs, [executable, sequential ? "--serve-operations=v1" : "--serve"]);
          if (sequential) resident = child;
          else assert.equal(child.exitCode, 0);
        }
      }
      rows.push(row);
      if (cold && pair + 1 < count) await close();
    }
    return rows;
  } finally {
    children.unsubscribe(capture);
    await close();
  }
}

export async function measure(executable, pairs, warmup) {
  const samples = {};
  for (const [index, id] of ["read", "reserve"].entries()) {
    const spec = cases.cases.find(entry => entry.id === id);
    await series(executable, spec, index, warmup, false);
    samples[spec.expected.task] = {
      cold: await series(executable, spec, index, pairs, true),
      sustained: await series(executable, spec, index, pairs, false),
    };
  }
  return samples;
}
