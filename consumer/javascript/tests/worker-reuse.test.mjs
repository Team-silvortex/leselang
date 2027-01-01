import assert from "node:assert/strict";
import { channel } from "node:diagnostics_channel";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createSessionLog } from "@leselang/bridge";
import { createNodeOperationHost, createNodeTaskHost } from "@leselang/bridge/node";
import { createCommitOnlyRegistry } from "@leselang/bridge/operations";
import { bindOperations, descriptor } from "../agent/generated/bindings.mjs";
import { createStockTasks, verifyStockTask } from "../agent/stock-tasks.mjs";
import { Stock } from "../agent/stock.mts";
import { worker } from "../agent/worker.mjs";

const executable = worker + (process.platform === "win32" ? ".exe" : "");
const fixture = name => JSON.parse(readFileSync(new URL("../../../fixtures/application-operations/" + name, import.meta.url)));
const { outcomes, intents, ledgers, cases } = fixture("direct-task-outcomes.json");
const reuse = fixture("worker-reuse-v1.json");
const v2 = fixture("worker-reuse-v2.json");
const second = v2.sequence.find(step => step.outcome === "reserved_twice");

function stockRegistry(stock, dispatch, kind) {
  const generated = bindOperations(stock);
  if (!dispatch) return generated;
  if (kind === "custom") return {
    describe: () => generated.describe(),
    dispatch: (name, args, authority) => dispatch(name, () => generated.dispatch(name, args, authority), authority.signal),
  };
  // Pause inside the registered handler so the task host receives the SDK registry itself.
  const methods = {
    "stock.available": () => stock.available(),
    "stock.reserve": ({ item }, context) => context.commit(() => stock.reserve(item)),
    "stock.remaining": ({ ticket }) => stock.remaining(ticket),
  };
  const operations = generated.describe().map(schema => ({
    ...schema,
    handle(args, context) {
      assert.deepEqual(Reflect.ownKeys(context), ["commit"]);
      return dispatch(schema.name, () => methods[schema.name](args, context));
    },
  }));
  return createCommitOnlyRegistry(operations);
}

function ledgerOf({ available, reservations }) {
  return { available: String(available), reservations: reservations.map(([id, item]) => [String(id), item]) };
}

function open(t, dispatch, workerReuse = "sequential-v1", kind = "custom") {
  const stock = new Stock(), processes = [], receipts = [], compilations = [];
  captureChildren(t, processes, workerReuse === "sequential-v2" ? compilations : undefined);
  let grants = ["stock.read"];
  const agent = createNodeTaskHost({
    descriptor, executable, workerReuse,
    registry: stockRegistry(stock, dispatch, kind),
    grants: () => grants,
    observe: () => stock.observe(),
    receiptOperations: ["stock.reserve"],
    verify(evidence) {
      receipts.push(evidence.receipts.map(({ requestId, value }) => [requestId, value]));
      return verifyStockTask(evidence);
    },
  });
  t.after(() => agent.close());
  return { agent, ledger: () => ledgerOf(stock.snapshot()), processes, receipts, compilations,
    grant: allowed => { grants = allowed; } };
}

function captureChildren(t, processes, compilations) {
  const children = channel("child_process");
  const capture = ({ process }) => process.once("spawn", () => {
    if (process.spawnfile !== executable) return;
    processes.push(process);
    if (compilations) {
      // Inspect the worker's outer frame independently of the public task result.
      createInterface({ input: process.stdout }).on("line", line => {
        const frame = JSON.parse(line);
        if (frame.kind === "report") compilations.push(frame.compilation);
      });
    }
  });
  children.subscribe(capture);
  t.after(() => children.unsubscribe(capture));
}

for (const contract of [undefined, reuse, v2]) {
  const workerReuse = contract && "sequential-v" + contract.reuse_version;
  test("stock entry preserves the caller's worker choice and rechecks grants " + (workerReuse ?? "default"), async t => {
    const processes = [];
    captureChildren(t, processes);
    let grants = [];
    const { agent, snapshot } = createStockTasks({
      executable, grants: () => grants, ...(workerReuse && { workerReuse }),
    });
    t.after(() => agent.close());
    // Reserve, read back with read-only authority, then refuse a second reservation.
    for (const step of reuse.sequence.slice(1)) {
      grants = step.grants;
      assert.deepEqual(await agent.invoke(step.task, step.arguments), outcomes[step.outcome]);
      assert.deepEqual(ledgerOf(snapshot()), ledgers[step.ledger]);
    }
    assert.deepEqual(processes.map(child => child.spawnargs.at(-1)), contract ? [contract.flag] : ["--serve", "--serve"]);
  });
}

for (const contract of [reuse, v2]) {
  const workerReuse = "sequential-v" + contract.reuse_version;
  test("logging and profiling still measure one complete worker lifetime " + workerReuse, async t => {
    const processes = [], samples = [], lines = [];
    captureChildren(t, processes);
    const host = createNodeOperationHost({ executable, profile: contract.profile, workerReuse,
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
    assert.deepEqual(processes.map(p => p.spawnargs.at(-1)), [contract.flag, "--serve", contract.flag, "--serve", contract.flag]);
    assert.deepEqual(samples.map(s => s.worker_profile.effects_accepted), [1]);
    assert.equal(lines.filter(l => l.event === "effect_accepted").length, 1);
  });
}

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

test("sequential-v2 reuses generated programs with fresh arguments, grants, Fuel and receipts", async t => {
  const { agent, processes, receipts, compilations, grant, ledger } = open(t, undefined, "sequential-v2");
  for (const step of v2.sequence) {
    grant(step.grants);
    assert.deepEqual(await agent.invoke(step.task, step.arguments), v2.outcomes[step.outcome] ?? outcomes[step.outcome]);
    assert.deepEqual(ledger(), v2.ledgers[step.ledger] ?? ledgers[step.ledger]);
  }
  const tickets = v2.ledgers.reserved_twice.reservations.map(([id]) => [[1, id]]);
  assert.deepEqual(receipts, [[], [], ...tickets]);
  assert.deepEqual(compilations, v2.sequence.filter(step => step.compilation).map(step => step.compilation));
  assert.deepEqual(processes.map(p => p.spawnargs.at(-1)), [v2.flag]);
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

for (const contract of [reuse, v2]) {
  const workerReuse = "sequential-v" + contract.reuse_version;
  test("a custom registry observes both Effect signals retire together before verification " + workerReuse, async t => {
    const signals = [], events = [];
    const { agent, grant, processes, receipts, ledger } = open(t, (name, run, signal) => {
      assert.equal(signal.aborted, false);
      signals.push(signal);
      signal.addEventListener("abort", () => {
        events.push([name, signals.every(s => s.aborted), receipts.length]);
      });
      return run();
    }, workerReuse);
    grant(second.grants);
    assert.deepEqual(await agent.invoke("reserve_stock", intents.reserve.arguments), outcomes.reserved);
    assert.deepEqual(ledger(), ledgers.reserved);
    assert.deepEqual(await agent.invoke("reserve_stock", second.arguments), v2.outcomes.reserved_twice);
    assert.deepEqual(ledger(), v2.ledgers.reserved_twice);
    assert.equal(processes.length, 1);
    assert.deepEqual(events, [
      ["stock.reserve", true, 0], ["stock.remaining", true, 0],
      ["stock.reserve", true, 1], ["stock.remaining", true, 1],
    ]);
    assert.equal(new Set(signals).size, 4);
    assert.notEqual(signals[0].reason, signals[2].reason);
    for (const i of [0, 2]) {
      const { reason } = signals[i];
      assert.ok(reason instanceof DOMException);
      assert.equal(reason.name, "AbortError");
      assert.equal(reason.message, AbortSignal.abort().reason.message);
      assert.equal(signals[i + 1].reason, reason);
      assert.throws(() => signals[i + 1].throwIfAborted(), error => error === reason);
    }
  });

  test("the next task rotates a full worker without replaying a reservation " + workerReuse, { timeout: 15_000 }, async t => {
    let deliverClose;
    const { agent, processes, grant, ledger, compilations, receipts } = open(t, async (name, run, signal) => {
      if (deliverClose) {
        assert.equal(name, "stock.available");
        assert.deepEqual(await deliverClose(), [0, null]);
        deliverClose = undefined;
        assert.equal(signal.aborted, false);
      }
      return run();
    }, workerReuse);
    for (let n = 1; n < contract.max_starts; n++) assert.deepEqual(await agent.invoke("read_stock", {}), outcomes.read);
    const [full] = processes;
    // Hold only the notification. The real child and its pipes still close normally.
    const closed = Promise.withResolvers();
    const emit = full.emit;
    const held = t.mock.method(full, "emit", function (event, ...args) {
      if (event !== "close") return emit.call(this, event, ...args);
      closed.resolve(args);
      return true;
    });
    grant(["stock.read", "stock.write"]);
    assert.deepEqual(await agent.invoke("reserve_stock", intents.reserve.arguments), outcomes.reserved);
    assert.equal(processes.length, 1);
    assert.equal(full.stdin.writableEnded, true);
    // Deliver the old notification while request #1 on the new child is active.
    deliverClose = async () => {
      const args = await closed.promise;
      held.mock.restore();
      full.emit("close", ...args);
      return args;
    };
    grant(["stock.read"]);
    assert.deepEqual(await agent.invoke("read_stock", {}), outcomes.read_after_write);
    assert.equal(deliverClose, undefined);
    assert.deepEqual(processes.map(p => p.spawnargs.at(-1)), [contract.flag, contract.flag]);
    assert.deepEqual(receipts.slice(-2), [[[1, ledgers.reserved.reservations[0][0]]], []]);
    if (contract === v2) {
      assert.deepEqual(compilations, ["compiled", ...Array(v2.max_starts - 2).fill("reused"), "compiled", "compiled"]);
    }
    assert.deepEqual(await agent.invoke("reserve_stock", intents.reserve.arguments), outcomes.denied);
    assert.deepEqual(ledger(), ledgers.reserved);
  });
}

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

const faults = ["cancel_before_commit", "cancel_after_commit", "revoke_before_commit", "revoke_after_commit", "lost_reply"];
for (const mode of ["sequential-v1", "sequential-v2"]) for (const kind of ["custom", "commit-only"]) {
  for (const fault of faults) interruptedReservation(mode, kind, fault);
}

function interruptedReservation(mode, kind, fault) {
  const suffix = kind === "custom" ? "" : " commit-only";
  test("interrupted warm reservation and fresh read: " + fault + " " + mode + suffix, { timeout: 15_000 }, async t => {
    const { expected, grants } = cases.find(row => row.fault === fault);
    const paused = Promise.withResolvers(), resume = Promise.withResolvers();
    const attempts = [];
    const compiled = mode === "sequential-v2";
    let priming = compiled, recovering = false;
    const { agent, ledger, grant, processes, receipts, compilations } = open(t, async (name, run, signal) => {
      assert.equal(signal === undefined, kind === "commit-only");
      if (recovering) {
        // The old callback settles while a fresh task owns request #1.
        resume.resolve();
        await setImmediate();
      }
      attempts.push(name);
      if (priming || name !== "stock.reserve") return run();
      const before = fault.endsWith("_before_commit");
      const ticket = before ? undefined : await run();
      paused.resolve();
      await resume.promise;
      return before ? run() : ticket;
    }, mode, kind);
    t.after(resume.resolve);
    let retained = ledgers[expected.ledger], readback = outcomes[expected.fresh_read];
    if (compiled) {
      // Warm the exact write program and preserve its first ticket throughout recovery.
      grant(grants);
      assert.deepEqual(await agent.invoke("reserve_stock", intents.reserve.arguments), outcomes.reserved);
      assert.deepEqual(ledger(), ledgers.reserved);
      priming = false;
      const committed = expected.ledger === "reserved";
      retained = committed ? v2.ledgers.reserved_twice : ledgers.reserved;
      readback = committed ? v2.outcomes.read_after_two : outcomes.read_after_write;
    } else {
      assert.deepEqual(await agent.invoke("read_stock", {}), outcomes.read);
      grant(grants);
    }
    const reservation = agent.invoke("reserve_stock", compiled ? second.arguments : intents.reserve.arguments);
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
    assert.deepEqual(ledger(), retained);
    assert.equal(processes.length, 1);
    // Leave write permission intact on cancellation. Only retirement of the
    // old scope can prevent a delayed pre-commit dispatch from writing.
    recovering = true;
    assert.deepEqual(await agent.invoke("read_stock", {}), readback);
    assert.equal(processes.length, 2);
    if (compiled) {
      assert.deepEqual(processes.map(p => p.spawnargs.at(-1)), [v2.flag, v2.flag]);
      assert.deepEqual(compilations, ["compiled", "compiled"]);
    }
    assert.deepEqual(receipts, [compiled ? [[1, ledgers.reserved.reservations[0][0]]] : [], []]);
    const initial = compiled ? ["stock.reserve", "stock.remaining"] : ["stock.available"];
    assert.deepEqual(attempts, [...initial, ...expected.attempts, "stock.available"]);
    assert.deepEqual(ledger(), retained);
  });
}
