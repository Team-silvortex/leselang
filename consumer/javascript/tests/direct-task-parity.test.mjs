import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { invokeByEffect } from "../agent/direct-tasks.mjs";

const path = relative => fileURLToPath(new URL(relative, import.meta.url));
const json = async file => JSON.parse(await readFile(path(file), "utf8"));
const fixture = await json("../../../fixtures/application-operations/direct-task-outcomes.json");
const catalog = await json("../../../fixtures/host-semantics/" + fixture.catalog);
const suffix = process.platform === "win32" ? ".exe" : "";
const rust = [path("../../../target/lean/examples/inventory_endpoint" + suffix)];
const typescript = [process.execPath, path("../agent/stock-endpoint.mjs")];

test("the offline caller follows the discovered ID and refuses ambiguous or missing choices", async () => {
  const calls = [];
  let tasks = [{ effect: "read", id: "current_supply" }];
  const endpoint = {
    discover: async () => ({ profile: "lese.tasks", schema_version: 1, tasks }),
    invoke: async (...args) => { calls.push(args); return fixture.outcomes.read; },
  };
  const selected = await invokeByEffect(endpoint, "read", {});
  assert.equal(selected.task, "current_supply");
  assert.deepEqual(selected.outcome, fixture.outcomes.read);
  tasks.push({ effect: "read", id: "elsewhere" });
  await assert.rejects(invokeByEffect(endpoint, "read", {}), /unique/);
  await assert.rejects(invokeByEffect(endpoint, "write", {}), /unique/);
  await assert.rejects(invokeByEffect({ ...endpoint,
    discover: () => ({ profile: "lese.tasks", schema_version: 2, tasks: [tasks[0]] }),
  }, "read", {}), /catalog/);
  assert.deepEqual(calls, [["current_supply", {}]]);
});

test("the paired inventory matrix covers both sides of commit and delivery", () => {
  assert.equal(fixture.schema_version, 1);
  assert.deepEqual(fixture.cases.map(row => row.id).sort(), [
    "read", "reserve", "missing_read", "missing_write", "undeclared", "extra_input",
    "revoke_before_commit", "cancel_before_commit", "revoke_after_commit", "cancel_after_commit",
    "lost_reply", "wrong_balance", "revoke_during_verify", "cancel_during_verify",
  ].sort());
});

test("a missing endpoint or a clean exit with no reply cannot satisfy discovery", async () => {
  const discover = exchange => exchange({ op: "discover" });
  await assert.rejects(withProcess([path("missing-inventory-endpoint")], discover), { code: "ENOENT" });
  await assert.rejects(withProcess([process.execPath, "-e", "process.stdin.once('data', () => process.exit(0))"], discover),
    /closed before discover/);
});

for (const row of fixture.cases) {
  test("paired inventory: " + row.id, async t => {
    const a = await observe(rust, row);
    const b = await observe(typescript, row);
    assert.deepEqual(a, b);
    const { task, attempts, events, outcome, ledger, fresh_read } = row.expected;
    const state = { ...fixture.ledgers[ledger], attempts, events,
      grants: row.expected.remaining_grants ?? row.grants };
    assert.deepEqual(a, {
      call: { catalog, task, outcome: fixture.outcomes[outcome] },
      state,
      ...(fresh_read && {
        recovery: { catalog, task: "read_stock", outcome: fixture.outcomes[fresh_read] },
        recoveredState: { ...state, grants: ["stock.read"], attempts: [...attempts, "stock.available"] },
      }),
    });
    const result = a.call.outcome;
    t.diagnostic([result.status, result.error ?? result.result.value,
      "attempts=" + a.state.attempts.length, "writes=" + a.state.reservations.length,
      "balance=" + a.state.available,
      ...(a.recovery ? ["fresh read=" + a.recovery.outcome.result.value] : []),
    ].join(" "));
  });
}

// Only the test driver can provision grants, inject faults or inspect private data.
async function observe(command, { intent, grants, fault }) {
  return withProcess(command, async exchange => {
    const endpoint = Object.freeze({
      discover: () => exchange({ op: "discover" }),
      invoke: (task, args) => exchange({ op: "invoke", task, arguments: args }),
    });
    assert.deepEqual(await exchange({ op: "setup", grants, fault }), { ready: true });
    assert.deepEqual(await exchange({ op: "inspect" }), { ...fixture.ledgers.initial, grants, attempts: [], events: [] });
    const request = fixture.intents[intent];
    // A deliberately stale ID probes host admission directly.
    const call = request.task
      ? { catalog: await endpoint.discover(), task: request.task,
          outcome: await endpoint.invoke(request.task, request.arguments) }
      : await invokeByEffect(endpoint, request.effect, request.arguments);
    const state = await exchange({ op: "inspect" });
    if (fault === "none") return { call, state };
    assert.deepEqual(await exchange({ op: "reauthorize" }), { ready: true });
    const recovery = await invokeByEffect(endpoint, "read", {});
    const recoveredState = await exchange({ op: "inspect" });
    return { call, state, recovery, recoveredState };
  });
}

async function withProcess([program, ...args], run) {
  const child = spawn(program, args, { stdio: ["pipe", "pipe", "inherit"] });
  // A failed spawn may never emit exit. Release the deadline on close too.
  const deadline = setTimeout(() => child.kill(), 15_000).unref();
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let failure;
  child.once("error", error => { failure = error; });
  child.stdin.on("error", error => { failure ??= error; });
  const closed = new Promise(resolve => child.once("close", status => {
    clearTimeout(deadline);
    resolve(status);
  }));
  try {
    const result = await run(async command => {
      child.stdin.write(JSON.stringify(command) + "\n");
      const { value, done } = await lines.next();
      if (failure) throw failure;
      assert.ok(!done, program + " closed before " + command.op);
      return JSON.parse(value);
    });
    child.stdin.end();
    assert.ok((await lines.next()).done, "unsolicited output after the last command");
    assert.equal(await closed, 0, "inventory endpoint failed or timed out");
    if (failure) throw failure;
    return result;
  } finally {
    if (child.exitCode === null && !child.signalCode) child.kill();
    await closed;
  }
}
