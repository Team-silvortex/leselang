import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { AgentSession } from "@leselang/bridge";
import { createNodeOperationHost } from "@leselang/bridge/node";
import { createOperationRegistry } from "@leselang/bridge/operations";
import { worker } from "../agent/worker.mjs";

const fixtureUrl = new URL("../../../fixtures/application-operations/lost-reply.json", import.meta.url);
const suffix = process.platform === "win32" ? ".exe" : "";
const relay = fileURLToPath(new URL(`../../../target/lean/examples/lost_reply_relay${suffix}`, import.meta.url));
const workerExecutable = worker + suffix;
const writeGrants = () => ["ledger.write", "ledger.read"];

function createLedger(initialBalance, operation, interceptWrite, interceptLookup) {
  const state = { balance: BigInt(initialBalance), addCalls: 0, writes: 0, tailReads: 0, lookupKeys: [] };
  const receipts = new Map();
  const registry = createOperationRegistry([
    { name: operation, parameters: { key: "string" }, result: "integer", capability: "ledger.write",
      handle({ key }, context) {
        state.addCalls++;
        if (operation === "ledger.add_once" && receipts.has(key)) return receipts.get(key);
        const commit = () => context.commit(() => {
          state.balance++;
          state.writes++;
          receipts.set(key, state.balance);
          return state.balance;
        });
        return interceptWrite ? interceptWrite(context, commit) : commit();
      } },
    { name: "ledger.read", parameters: {}, result: "integer", capability: "ledger.read",
      handle() { state.tailReads++; return state.balance; } },
    { name: "ledger.lookup", parameters: { key: "string" }, result: "optional_string", capability: "ledger.lookup",
      handle({ key }) {
        state.lookupKeys.push(key);
        const value = receipts.get(key)?.toString() ?? null;
        return interceptLookup ? interceptLookup(value) : value;
      } },
  ]);
  return { state, registry };
}

async function checkInterruptedWrite({ registry, state }, fixture, source, sample) {
  let diagnostics = "";
  const failed = await submit({
    executable: relay, registry, grants: writeGrants, verify: () => false,
    onStderr(chunk) { diagnostics += chunk; },
  }, source, sample.key, "Interrupt the ledger write");
  assert.equal(failed.plan?.source, source);
  assert.equal(failed.status, "failed", failed.error);
  assert.equal(failed.possiblePartialEffects, true);
  assert.equal(failed.report, undefined);
  assert.ok(diagnostics.split(/\r?\n/u).includes(`lese-test-cut ${sample.id}`), diagnostics);
  const receipt = await lookup(registry, fixture.lookup_source, sample.key, sample.expected.lookup_receipt);
  const unknownReceipt = await lookup(registry, fixture.lookup_source, fixture.unknown_key, sample.expected.unknown_receipt);
  assert.deepEqual(state.lookupKeys, [sample.key, fixture.unknown_key]);
  const observed = {
    run_report: failed.report !== undefined,
    add_calls: state.addCalls,
    committed_writes: state.writes,
    tail_reads: state.tailReads,
    lookup_receipt: receipt,
    unknown_receipt: unknownReceipt,
    balance: state.balance.toString(),
  };
  assert.deepEqual(observed, sample.expected);
  return observed;
}

async function lookup(registry, source, key, expected) {
  const recovered = await submit({
    executable: workerExecutable, registry, grants: () => ["ledger.lookup"],
    verify: ({ report }) => report.effects === 1
      && report.result.type === "optional_string" && report.result.value === expected,
  }, source, key, "Read the application receipt");
  assert.equal(recovered.status, "verified", recovered.error);
  return JSON.parse(recovered.report).result.value;
}

// Each submission owns a fresh carrier, worker and AgentSession. Only the application's ledger survives.
function start(options, source, key, summary) {
  const host = createNodeOperationHost({ profile: "lese.operations", ...options });
  const session = new AgentSession({ host, provider: { async plan({ catalog }) {
    assert.equal(catalog.profile, "lese.operations");
    return { source, arguments: { key }, summary };
  } } });
  return { host, session, outcome: session.submit(summary) };
}

async function submit(options, source, key, summary) {
  const { host, outcome } = start(options, source, key, summary);
  try { return await outcome; } finally { host.close(); }
}

test("Node fences pending writes and late completions across cancellation or worker exit", async (t) => {
  const f = JSON.parse(await readFile(fixtureUrl, "utf8"));
  for (const { id, key, expected } of f.interruptions) {
    await t.test(id, { timeout: 10000 }, async (t) => {
      const entered = Promise.withResolvers(), release = Promise.withResolvers(), finished = Promise.withResolvers();
      const reading = Promise.withResolvers(), finishRead = Promise.withResolvers();
      let pauseLookup = false;
      const { registry, state } = createLedger(f.initial_balance, "ledger.add", async (context, commit) => {
        if (id.endsWith("after-commit")) commit();
        entered.resolve(context.signal);
        await release.promise;
        try { commit(); finished.resolve("committed"); }
        catch (error) { finished.resolve(error.message); }
        return state.balance;
      }, value => {
        if (!pauseLookup) return value;
        pauseLookup = false;
        reading.resolve();
        return finishRead.promise.then(() => value);
      });
      const exiting = id.startsWith("exit-");
      const directory = await mkdtemp(join(tmpdir(), "lese-node-interruption-"));
      const gate = join(directory, "handler-entered");
      const prior = process.env.LESE_TEST_EXIT_GATE;
      if (exiting) process.env.LESE_TEST_EXIT_GATE = gate;
      t.after(async () => {
        if (exiting) {
          if (prior === undefined) delete process.env.LESE_TEST_EXIT_GATE;
          else process.env.LESE_TEST_EXIT_GATE = prior;
        }
        await rm(directory, { recursive: true, force: true });
      });
      let diagnostics = "";
      const { host, session, outcome } = start({ executable: exiting ? relay : workerExecutable,
        registry, grants: writeGrants, onStderr(chunk) { diagnostics += chunk; }, verify: () => false,
      }, f.write_source, key, "Interrupt a pending ledger write");
      try {
        const signal = await Promise.race([entered.promise, outcome.then(result => {
          throw new Error("worker stopped before dispatch: " + result.error);
        })]);
        if (exiting) await writeFile(gate, "", { flag: "wx" });
        else assert.equal(session.cancel(), true);
        const stopped = await outcome;
        assert.equal(signal.aborted, true);
        assert.equal(stopped.possiblePartialEffects, true);
        if (exiting) assert.ok(diagnostics.split(/\r?\n/u).includes(`lese-test-cut ${id}`), diagnostics);
        async function readback() {
          return { outcome: stopped.status, run_report: stopped.report !== undefined,
            add_calls: state.addCalls, committed_writes: state.writes, tail_reads: state.tailReads,
            lookup_receipt: await lookup(registry, f.lookup_source, key, expected.lookup_receipt),
            unknown_receipt: await lookup(registry, f.lookup_source, f.unknown_key, null),
            balance: state.balance.toString() };
        }
        assert.deepEqual(await readback(), expected);
        pauseLookup = true;
        const fresh = lookup(registry, f.lookup_source, key, expected.lookup_receipt);
        try {
          await Promise.race([reading.promise, fresh.then(() => assert.fail("receipt handler did not pause"))]);
          release.resolve();
          assert.equal(await finished.promise, "operation_scope_closed");
          await new Promise(resolve => setImmediate(resolve));
        } finally { finishRead.resolve(); }
        assert.equal(await fresh, expected.lookup_receipt);
        const observed = await readback();
        assert.deepEqual(observed, expected);
        assert.deepEqual(state.lookupKeys, [key, f.unknown_key, key, key, f.unknown_key]);
        t.diagnostic(`LESE_INTERRUPTION ${JSON.stringify({ id, observed })}`);
      } finally { release.resolve(); host.close(); }
    });
  }
});

test("Node reconciles a lost worker reply with a read-only receipt lookup", async (t) => {
  const fixture = JSON.parse(await readFile(fixtureUrl, "utf8"));
  assert.deepEqual(fixture.cases.map(({ id }) => id).sort(), ["reply-lost", "request-lost"]);
  assert.equal(fixture.replay_control.case, "reply-lost");
  for (const sample of fixture.cases) {
    await t.test(sample.id, async (t) => {
      const ledger = createLedger(fixture.initial_balance, "ledger.add");
      const { state, registry } = ledger;
      const observed = await checkInterruptedWrite(ledger, fixture, fixture.write_source, sample);
      t.diagnostic(`${sample.id} ${JSON.stringify(observed)}`);

      if (sample.id === fixture.replay_control.case) {
        const replay = await submit({
          executable: workerExecutable, registry, grants: writeGrants,
          verify: ({ report }) => report.effects === 2 && report.result.type === "integer"
            && report.result.value === state.balance.toString(),
        }, fixture.write_source, sample.key, "Deliberately repeat the original write");
        assert.equal(replay.status, "verified", replay.error);
        assert.equal(state.addCalls, observed.add_calls + 1);
        assert.equal(state.tailReads, observed.tail_reads + 1);
        const control = { case: sample.id, committed_writes: state.writes, balance: state.balance.toString() };
        assert.deepEqual(control, fixture.replay_control);
        t.diagnostic(`blind replay ${JSON.stringify(control)}`);
      }
    });
  }
});

test("Node retries a settled write once per business key after either cut", async (t) => {
  const fixture = JSON.parse(await readFile(fixtureUrl, "utf8"));
  assert.deepEqual(fixture.cases.map(({ id }) => id).sort(), ["reply-lost", "request-lost"]);
  for (const sample of fixture.cases) {
    await t.test(sample.id, async (t) => {
      const ledger = createLedger(fixture.initial_balance, "ledger.add_once");
      const { state, registry } = ledger;
      await checkInterruptedWrite(ledger, fixture, fixture.idempotent_source, sample);

      async function write(key, expectedReceipt) {
        const outcome = await submit({
          executable: workerExecutable, registry, grants: writeGrants,
          verify: ({ report }) => report.effects === 2 && report.result.type === "integer"
            && report.result.value === expectedReceipt,
        }, fixture.idempotent_source, key, "Increment once using the supplied operation key");
        assert.equal(outcome.status, "verified", outcome.error);
        return JSON.parse(outcome.report);
      }
      const report = await write(sample.key, sample.idempotent_retry.receipt);
      const observed = {
        add_calls: state.addCalls,
        committed_writes: state.writes,
        tail_reads: state.tailReads,
        effects: report.effects,
        receipt: report.result.value,
        balance: state.balance.toString(),
      };
      assert.deepEqual(observed, sample.idempotent_retry);
      await lookup(registry, fixture.lookup_source, sample.key, observed.receipt);
      t.diagnostic(`idempotent retry ${sample.id} ${JSON.stringify(observed)}`);

      const isolation = fixture.key_isolation;
      assert.notEqual(isolation.other_key, sample.key);
      const other = await write(isolation.other_key, isolation.other_receipt);
      const original = await write(sample.key, isolation.replayed_receipt);
      const isolated = {
        other_key: isolation.other_key,
        other_receipt: other.result.value,
        replayed_receipt: original.result.value,
        balance: state.balance.toString(),
        committed_writes: state.writes,
      };
      assert.deepEqual(isolated, isolation);
      t.diagnostic(`key isolation ${sample.id} ${JSON.stringify(isolated)}`);
    });
  }
});
