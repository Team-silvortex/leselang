import assert from "node:assert/strict";
import { channel } from "node:diagnostics_channel";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createSessionLog } from "@leselang/bridge";
import { createNodeOperationHost, createNodeTaskHost } from "@leselang/bridge/node";
import { bindOperations, descriptor } from "./generated/bindings.mjs";
import { verifyStockTask } from "./stock-tasks.mjs";
import { Stock } from "./stock.mts";
import { worker } from "./worker.mjs";

const executable = worker + (process.platform === "win32" ? ".exe" : "");
const fixture = name => JSON.parse(readFileSync(new URL("../../../fixtures/application-operations/" + name, import.meta.url)));
const { outcomes, intents, ledgers, cases } = fixture("direct-task-outcomes.json");
const reuse = fixture("worker-reuse-v1.json");

function open(t, dispatch) {
  const stock = new Stock(), processes = [], receipts = [];
  const generated = bindOperations(stock);
  captureChildren(t, processes);
  let grants = ["stock.read"];
  const agent = createNodeTaskHost({
    descriptor, executable, workerReuse: "sequential-v1",
    registry: dispatch ? {
      describe: () => generated.describe(),
      dispatch: (name, args, authority) => dispatch(name, () => generated.dispatch(name, args, authority), authority.signal),
    } : generated,
    grants: () => grants,
    observe: () => stock.observe(),
    receiptOperations: ["stock.reserve"],
    verify(evidence) {
      receipts.push(evidence.receipts.map(({ requestId, value }) => [requestId, value]));
      return verifyStockTask(evidence);
    },
  });
  t.after(() => agent.close());
  function ledger() {
    const { available, reservations } = stock.snapshot();
    return { available: available.toString(), reservations: reservations.map(([id, item]) => [id.toString(), item]) };
  }
  return { agent, ledger, processes, receipts, grant: allowed => { grants = allowed; } };
}

function captureChildren(t, processes) {
  const children = channel("child_process");
  const capture = ({ process }) => process.once("spawn", () => {
    if (process.spawnfile === executable) processes.push(process);
  });
  children.subscribe(capture);
  t.after(() => children.unsubscribe(capture));
}

test("logging and profiling still measure one complete worker lifetime", async t => {
  const processes = [], samples = [], lines = [];
  captureChildren(t, processes);
  const host = createNodeOperationHost({ executable, profile: reuse.profile, workerReuse: "sequential-v1",
    registry: bindOperations(new Stock()), grants: () => ["stock.read"], verify: () => true });
  t.after(() => host.close());
  const log = createSessionLog({ sessionId: "inventory", minLevel: "debug", sink: line => lines.push(line) });
  const plan = { summary: "Read", source: "fn main() = stock.available()", arguments: {} };
  for (const mode of ["ordinary", "profile", "ordinary", "log", "ordinary"]) {
    const signal = new AbortController().signal;
    const raw = mode === "profile" ? await host.executeProfiled(plan, signal, sample => samples.push(sample))
      : await host.execute(plan, signal, mode === "log" ? log : undefined);
    assert.equal(JSON.parse(raw).result.value, ledgers.initial.available);
    assert.equal(await host.verify(raw, plan, signal), true);
    if (mode !== "ordinary") assert.equal(processes.at(-1).exitCode, 0);
  }
  assert.deepEqual(processes.map(p => p.spawnargs.at(-1)), [reuse.flag, "--serve", reuse.flag, "--serve", reuse.flag]);
  assert.deepEqual(samples.map(s => s.worker_profile.effects_accepted), [1]);
  assert.equal(lines.filter(l => l.event === "effect_accepted").length, 1);
});

test("sequential tasks reuse one real worker with fresh Fuel, grants, request IDs and receipts", async t => {
  const { agent, processes, receipts, grant, ledger } = open(t);
  for (const step of reuse.sequence) {
    grant(step.grants);
    assert.deepEqual(await agent.invoke(step.task, step.arguments), outcomes[step.outcome]);
    assert.deepEqual(ledger(), ledgers[step.ledger]);
  }
  assert.deepEqual(receipts, [[], [[1, ledgers.reserved.reservations[0][0]]], []]);
  assert.equal(processes.length, 1);
  assert.equal(processes[0].spawnargs.at(-1), reuse.flag);
});

test("a host closed by an Effect cleanup callback cannot strand an idle process", async t => {
  const { agent, processes, ledger } = open(t, (_, run, signal) => {
    signal.addEventListener("abort", () => agent.close(), { once: true });
    return run();
  });
  assert.deepEqual(await agent.invoke("read_stock", {}), outcomes.cancelled);
  assert.deepEqual(ledger(), ledgers.initial);
  assert.equal(processes[0].stdin.writable, false);
});

test("the next task rotates a full worker without replaying a reservation", async t => {
  const { agent, processes, grant, ledger } = open(t);
  for (let n = 1; n < reuse.max_starts; n++) assert.deepEqual(await agent.invoke("read_stock", {}), outcomes.read);
  grant(["stock.read", "stock.write"]);
  assert.deepEqual(await agent.invoke("reserve_stock", intents.reserve.arguments), outcomes.reserved);
  assert.equal(processes.length, 1);
  assert.deepEqual(await agent.invoke("read_stock", {}), outcomes.read_after_write);
  assert.equal(processes.length, 2);
  assert.deepEqual(ledger(), ledgers.reserved);
});

test("idle expiry retires the worker and host close retires its replacement", { timeout: 10_000 }, async t => {
  function untilClosed(child) {
    // Keep the test alive even if the carrier unrefs its idle pipes.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4_000);
    return once(child, "close", { signal: controller.signal }).finally(() => clearTimeout(timer));
  }
  const { agent, processes } = open(t);
  assert.deepEqual(await agent.invoke("read_stock", {}), outcomes.read);
  const [idle] = processes;
  assert.equal(idle.exitCode, null);
  assert.equal(idle.signalCode, null);
  assert.deepEqual(await untilClosed(idle), [0, null]);
  assert.deepEqual(await agent.invoke("read_stock", {}), outcomes.read);
  assert.equal(processes.length, 2);
  const replacement = processes[1];
  const closed = untilClosed(replacement);
  agent.close();
  assert.ok(replacement.killed || !replacement.stdin.writable, "host close must retire the worker without waiting for idle expiry");
  assert.deepEqual(await closed, [0, null]);
  await assert.rejects(agent.invoke("read_stock", {}), /task_host_closed/);
  assert.equal(processes.length, 2);
});

for (const fault of ["cancel_before_commit", "cancel_after_commit", "revoke_before_commit", "revoke_after_commit", "lost_reply"]) {
  test("interrupted warm reservation and fresh read: " + fault, { timeout: 15_000 }, async t => {
    const { expected, grants } = cases.find(row => row.fault === fault);
    const paused = Promise.withResolvers(), resume = Promise.withResolvers();
    const attempts = [];
    let recovering = false;
    const { agent, ledger, grant, processes, receipts } = open(t, async (name, run) => {
      if (recovering) {
        // The old callback settles while a fresh task owns request #1.
        resume.resolve();
        await setImmediate();
      }
      attempts.push(name);
      if (name !== "stock.reserve") return run();
      const before = fault.endsWith("_before_commit");
      const ticket = before ? undefined : await run();
      paused.resolve();
      await resume.promise;
      return before ? run() : ticket;
    });
    t.after(resume.resolve);
    assert.deepEqual(await agent.invoke("read_stock", {}), outcomes.read);
    grant(grants);
    const reservation = agent.invoke("reserve_stock", intents.reserve.arguments);
    await paused.promise;
    if (fault.startsWith("revoke_")) {
      grant(expected.remaining_grants);
      resume.resolve();
    } else if (fault.startsWith("cancel_")) {
      assert.equal(agent.cancel(), true);
    } else {
      // The ledger has committed, but the worker never receives its ticket.
      assert.equal(processes.at(-1).kill(), true);
    }
    assert.deepEqual(await reservation, outcomes[expected.outcome]);
    assert.deepEqual(ledger(), ledgers[expected.ledger]);
    assert.equal(processes.length, 1);
    // Leave write permission intact on cancellation. Only retirement of the
    // old scope can prevent a delayed pre-commit dispatch from writing.
    recovering = true;
    assert.deepEqual(await agent.invoke("read_stock", {}), outcomes[expected.fresh_read]);
    assert.equal(processes.length, 2);
    assert.deepEqual(receipts, [[], []]);
    assert.deepEqual(attempts, ["stock.available", ...expected.attempts, "stock.available"]);
    assert.deepEqual(ledger(), ledgers[expected.ledger]);
  });
}
