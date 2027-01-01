import assert from "node:assert/strict";
import { channel } from "node:diagnostics_channel";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { hrtime } from "node:process";
import { pairedTurn, taskAt, validBurst } from "./order.mjs";
import { createNodeTaskHost } from "../../packages/javascript/dist/node/index.js";
import { Stock } from "../../consumer/javascript/agent/stock.mts";
import { verifyStockTask } from "../../consumer/javascript/agent/stock-tasks.mjs";
import { bindOperations, descriptor } from "../../consumer/javascript/agent/generated/bindings.mjs";

const fixture = name => JSON.parse(readFileSync(new URL("../../fixtures/" + name, import.meta.url)));
const cases = fixture("application-operations/direct-task-outcomes.json");
const catalog = fixture("host-semantics/" + cases.catalog);
const tasks = ["read", "reserve"].map(id => cases.cases.find(entry => entry.id === id));
const children = channel("child_process");
const local = { createNodeTaskHost, bindOperations, descriptor };

// Both benchmarks time the same invocation and check the same ledger outside it.
export function inventoryHost(executable, id, version, instrument = sdk => sdk) {
  return createHost(executable, cases.cases.find(entry => entry.id === id), version, instrument(local));
}

function createHost(executable, spec, version, sdk, marks) {
  let stock, grants = spec.grants;
  // Registration captures the methods once. Each call gets the fixture's
  // grants and a fresh ledger before the invocation clock starts.
  const host = sdk.createNodeTaskHost({
    descriptor: sdk.descriptor, executable, grants: () => grants, observe: () => stock.observe(),
    registry: sdk.bindOperations({
      available: () => stock.available(),
      reserve: item => stock.reserve(item),
      remaining: ticket => stock.remaining(ticket),
    }),
    receiptOperations: ["stock.reserve"], verify: verifyStockTask,
    ...(marks ? { [sdk.exchangeProbe]: marks } : {}),
    ...(version ? { workerReuse: "sequential-" + version } : {}),
  });
  const discovered = host.discover();
  assert.deepEqual(JSON.parse(JSON.stringify(discovered)), catalog);
  return {
    close: host.close,
    async invoke(bounds, current = spec) {
      const { expected } = current;
      const { id } = discovered.tasks.find(t => t.id === expected.task);
      const args = cases.intents[current.intent].arguments;
      grants = current.grants;
      stock = new Stock();
      const start = hrtime.bigint();
      const outcome = await host.invoke(id, args);
      const end = hrtime.bigint();
      if (bounds) { bounds.start = start; bounds.end = end; }
      assert.deepEqual(outcome, cases.outcomes[expected.outcome]);
      const { available, reservations } = stock.snapshot();
      assert.deepEqual({ available: String(available), reservations: reservations.map(([n, item]) => [String(n), item]) },
        cases.ledgers[expected.ledger]);
      return Number(end - start);
    },
  };
}

async function series(executables, fixed, index, count, cold, sdks) {
  const compilation = Boolean(sdks?.v2);
  const inspectReports = compilation || sdks?.sequentialV2;
  const [a, b] = compilation ? ["v1", "v2"] : sdks ? ["before", "after"] : ["default", "sequential"];
  const rows = [], spawned = [];
  // Collect references on both arms. Parse each terminal only after invoke's timer stops.
  const output = new WeakMap();
  const capture = ({ process }) => {
    spawned.push(process);
    if (inspectReports) {
      const chunks = [];
      output.set(process, chunks);
      process.once("spawn", () => process.stdout.on("data", chunk => chunks.push(chunk)));
    }
  };
  const hosts = {};
  const marks = sdks?.timeDecode ? { before: [], after: [] } : undefined;
  const residents = new Map();
  async function close() {
    const drains = [...residents.values()].filter(child => child.exitCode === null && child.signalCode === null)
      .map(child => once(child, "close"));
    residents.clear();
    for (const host of Object.values(hosts)) host.close();
    await Promise.all(drains);
  }
  children.subscribe(capture);
  try {
    let previous;
    for (let pair = 0; pair < count; pair++) {
      const spec = fixed ?? tasks[taskAt(pair, count, index, sdks.burst)];
      const turn = sdks?.burst ? pairedTurn(pair, 0)
        : !fixed ? Math.floor(pair / 2) + tasks.indexOf(spec)
        : sdks && !compilation ? pairedTurn(pair, index) : pair + index;
      const order = turn % 2 ? [b, a] : [a, b];
      const row = { pair, first: order[0] };
      for (const mode of order) {
        const executable = typeof executables === "string" ? executables : executables[mode];
        const version = mode === "default" ? undefined : mode === "v2" || sdks?.sequentialV2 ? "v2" : "v1";
        if (cold || !pair) hosts[mode] = createHost(executable, spec, version, sdks ? sdks[mode] : local, marks?.[mode]);
        assert.equal(spawned.length, 0);
        row[mode + "_ns"] = await hosts[mode].invoke(undefined, spec);
        if (marks) {
          assert.equal(marks[mode].length, spec.id === "read" ? 1 : 2);
          row[mode + "_decode_ns"] = marks[mode].map(({ decode, decoded }) => Number(decoded - decode));
        }
        row[mode + "_spawns"] = spawned.length;
        assert.equal(spawned.length, Number(!version || cold || pair % 64 === 0));
        if (spawned.length) {
          const child = spawned.pop();
          assert.deepEqual(child.spawnargs, [executable, version ? "--serve-operations=" + version : "--serve"]);
          if (version) residents.set(mode, child);
          else assert.equal(child.exitCode, 0);
        }
        if (inspectReports) {
          const chunks = output.get(residents.get(mode));
          const frame = JSON.parse(Buffer.concat(chunks).toString("utf8").split("\n").at(-2));
          chunks.length = 0;
          assert.equal(frame.kind, "report");
          if (version === "v2") {
            assert.equal(frame.compilation, spec === previous && pair % 64 ? "reused" : "compiled");
            row[compilation ? "compilation" : mode + "_compilation"] = frame.compilation;
          } else assert.equal(frame.compilation, undefined);
        }
      }
      previous = spec;
      rows.push(row);
      if (cold && pair + 1 < count) await close();
    }
    return rows;
  } finally {
    children.unsubscribe(capture);
    await close();
  }
}

export function measureWorkers(workers, pairs, warmup, sequentialV2) {
  return measure(workers, pairs, warmup, { before: local, after: local, sequentialV2 });
}

export async function measure(executable, pairs, warmup, sdks, reverse = false) {
  const samples = {};
  if (sdks?.burst !== undefined) assert.ok(sdks.alternating && validBurst(sdks.burst));
  if (sdks?.alternating) {
    const index = Number(reverse);
    await series(executable, undefined, index, warmup * 2, false, sdks);
    const rows = await series(executable, undefined, index, pairs * 2, false, sdks);
    for (const [offset, spec] of tasks.entries()) {
      samples[spec.expected.task] = rows.filter(row => taskAt(row.pair, rows.length, reverse, sdks.burst) === offset);
    }
    return samples;
  }
  for (const [offset, spec] of tasks.entries()) {
    const index = offset + Number(reverse);
    // First use of another executable can outlast the parked worker's idle
    // deadline. Close that one warmup pair before checking sustained reuse.
    const isolated = offset === 0 && warmup > 1 && typeof executable !== "string"
      && executable.before !== executable.after ? 1 : 0;
    if (isolated) await series(executable, spec, index, isolated, false, sdks);
    await series(executable, spec, index + isolated, warmup - isolated, false, sdks);
    samples[spec.expected.task] = sdks ? await series(executable, spec, index, pairs, false, sdks) : {
      cold: await series(executable, spec, index, pairs, true),
      sustained: await series(executable, spec, index, pairs, false),
    };
  }
  return samples;
}
