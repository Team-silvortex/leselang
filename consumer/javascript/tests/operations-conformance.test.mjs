import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { AgentSession } from "@leselang/bridge";
import { createNodeOperationHost, NodeOperationCompileError, NodeOperationCompileReasonError } from "@leselang/bridge/node";
import { createOperationRegistry } from "@leselang/bridge/operations";
import { worker } from "../agent/worker.mjs";

test("a real scalar worker locates unknown operations and wrong argument types before calling the application", async (t) => {
  const fixture = JSON.parse(await readFile(new URL("../../../fixtures/application-operations/compile-diagnostics-v1.json", import.meta.url), "utf8"));
  let calls = 0;
  const registry = createOperationRegistry(fixture.operations.map(schema => ({
    ...schema, handle() { calls++; return "page"; },
  })));
  const host = createNodeOperationHost({ executable: worker, profile: fixture.profile, registry, compileDiagnostics: "v1",
    grants: () => fixture.grants, verify: () => true });
  t.after(() => host.close());
  for (const { source, diagnostic } of fixture.cases) {
    await t.test(diagnostic.code, async () => {
      const plan = { source, arguments: {}, summary: "Look up a catalog page" };
      await assert.rejects(host.execute(plan, new AbortController().signal), error => {
        assert.ok(error instanceof NodeOperationCompileError, error.message);
        assert.deepEqual(error.diagnostic, diagnostic);
        assert.doesNotMatch(error.message + JSON.stringify(error.diagnostic), /private-正文/);
        return true;
      });
      assert.equal(calls, 0);
    });
  }
});

test("scalar nesting preserves the returned read or stops before the first exchange", async t => {
  const fixture = JSON.parse(await readFile(new URL("../../../fixtures/application-operations/scalar-nesting-v2.json", import.meta.url), "utf8"));
  for (const sample of fixture.cases) {
    await t.test(sample.id, async t => {
      let calls = 0;
      const registry = createOperationRegistry(fixture.operations.map(schema => ({
        ...schema, handle(args) {
          if (schema.name === "meter.field") {
            assert.equal(args.revision, 1n);
            assert.equal(args.index, BigInt(Math.floor((calls - 2) / 3) % 5));
          }
          return BigInt(++calls);
        },
      })));
      const host = createNodeOperationHost({ executable: worker, registry, profile: fixture.profile,
        compileDiagnostics: fixture.compile_diagnostics, grants: () => fixture.grants,
        verify: ({ report }) => report.result.type === "integer" && report.result.value === String(sample.result_request) });
      t.after(() => host.close());
      const plan = { source: sample.source, arguments: {}, summary: "Review meter readings" };
      const signal = new AbortController().signal;
      const run = host.execute(plan, signal);
      if (sample.diagnostic) {
        await assert.rejects(run, error => {
          assert.ok(error instanceof NodeOperationCompileReasonError, error.message);
          assert.deepEqual(error.diagnostic, sample.diagnostic);
          return true;
        });
      } else {
        const report = await run;
        assert.equal(JSON.parse(report).effects, sample.effects);
        assert.equal(await host.verify(report, plan, signal), true);
      }
      assert.equal(calls, sample.effects);
    });
  }
});

function createMeter(initialBalance, writeReply) {
  assert.ok(["balance", "string"].includes(writeReply), `Unknown meter reply mode: ${writeReply}`);
  const state = { balance: initialBalance, addCalls: 0, readCalls: 0, committedWrites: 0 };
  const registry = createOperationRegistry([
    { name: "meter.add", parameters: { amount: "integer" }, result: "integer", capability: "meter.write",
      handle({ amount }, context) {
        state.addCalls++;
        context.commit(() => { state.balance += amount; state.committedWrites++; });
        return writeReply === "string" ? "wrong type" : state.balance;
      } },
    { name: "meter.read", parameters: {}, result: "integer", capability: "meter.read",
      handle() { state.readCalls++; return state.balance; } },
  ]);
  return { registry, state };
}

test("the Node meter matches the Rust and .NET operation fixture", async (t) => {
  const fixture = JSON.parse(await readFile(new URL("../../../fixtures/application-operations/two-effects.json", import.meta.url), "utf8"));
  const { registry, state } = createMeter(9_007_199_254_740_992n, "balance");
  const host = createNodeOperationHost({ executable: worker, registry, profile: "lese.operations",
    grants: () => fixture.grants, observe: () => state.balance.toString(),
    verify: ({ report, before, after }) => BigInt(after) === BigInt(before) + 1n && report.result.value === after,
  });
  t.after(() => host.close());
  const session = new AgentSession({ host, provider: {
    async plan({ catalog }) {
      assert.equal(catalog.profile, "lese.operations");
      assert.deepEqual(JSON.parse(JSON.stringify(catalog.operations)), fixture.operations);
      return { source: fixture.source, arguments: fixture.arguments, summary: "Increment and read the meter" };
    },
  } });
  const outcome = await session.submit("increment and read");
  assert.equal(outcome.status, "verified", outcome.error);
  const { profile, effects, result, fuel_remaining } = JSON.parse(outcome.report);
  assert.equal(profile, "lese.operations");
  assert.deepEqual({ effects, result, fuel_remaining }, fixture.expected);
});

test("the Node meter matches the shared operation failure vectors", async (t) => {
  const fixture = JSON.parse(await readFile(new URL("../../../fixtures/application-operations/failure-vectors.json", import.meta.url), "utf8"));
  assert.equal(fixture.entry, "main");
  assert.deepEqual(fixture.cases.map(({ id }) => id).sort(), ["missing-grant", "post-write-invalid-result"]);

  for (const sample of fixture.cases) {
    await t.test(sample.id, async (t) => {
      const { registry, state } = createMeter(BigInt(fixture.initial_balance), sample.write_reply);
      const host = createNodeOperationHost({
        executable: worker, registry, profile: "lese.operations",
        grants: () => sample.grants,
        verify: () => true,
      });
      t.after(() => host.close());
      const session = new AgentSession({ host, provider: {
        async plan({ catalog }) {
          assert.equal(catalog.profile, "lese.operations");
          return { source: fixture.source, arguments: {}, summary: "Increment and read the meter" };
        },
      } });
      const outcome = await session.submit("increment and read");
      assert.equal(outcome.plan?.source, fixture.source);
      assert.equal(outcome.possiblePartialEffects, true); // The session entered host execution.
      assert.equal(outcome.report, undefined);
      const observed = {
        outcome: outcome.status,
        add_calls: state.addCalls,
        read_calls: state.readCalls,
        committed_writes: state.committedWrites,
        balance: state.balance.toString(),
      };
      assert.deepEqual(observed, sample.expected);
      t.diagnostic(`Shared failure ${sample.id}: ${JSON.stringify(observed)}`);
    });
  }
});

test("per-run profiling preserves the shared meter report, failures and committed state", async t => {
  const readFixture = async name => JSON.parse(await readFile(
    new URL(`../../../fixtures/application-operations/${name}.json`, import.meta.url), "utf8"));
  const meter = await readFixture("two-effects");
  const failures = await readFixture("failure-vectors");
  const success = { id: "two-effects", write_reply: "balance", grants: meter.grants,
    expected: { outcome: "reported", balance: meter.expected.result.value, add_calls: 1, read_calls: 1, committed_writes: 1 } };
  for (const sample of [success, ...failures.cases]) {
    await t.test(sample.id, async () => {
      const runs = [];
      const { outcome, ...expectedState } = sample.expected;
      for (const profiled of [false, true]) {
        const { registry, state } = createMeter(BigInt(failures.initial_balance), sample.write_reply);
        const host = createNodeOperationHost({ executable: worker, registry, profile: "lese.operations",
          grants: () => sample.grants, verify: ({ report }) => report.result.value === state.balance.toString() });
        const plan = { source: meter.source, arguments: meter.arguments, summary: "Increment and read the meter" };
        const signal = new AbortController().signal;
        const summaries = [];
        try {
          const execution = profiled ? host.executeProfiled(plan, signal, stats => summaries.push(stats))
            : host.execute(plan, signal);
          if (outcome === "reported") {
            const raw = await execution;
            assert.equal(await host.verify(raw, plan, signal), true);
            const { effects, result, fuel_remaining } = JSON.parse(raw);
            assert.deepEqual({ effects, result, fuel_remaining }, meter.expected);
            runs.push(raw);
          } else {
            await assert.rejects(execution, error => { runs.push(error.message); return true; });
          }
          const observed = { add_calls: state.addCalls, read_calls: state.readCalls,
            committed_writes: state.committedWrites, balance: state.balance.toString() };
          assert.deepEqual(observed, expectedState);
          assert.equal(summaries.length, profiled ? 1 : 0);
          if (profiled) {
            const [stats] = summaries;
            assert.equal(stats.worker_profile.exchange_count, observed.add_calls + observed.read_calls);
            assert.equal(stats.request_count, stats.worker_profile.exchange_count);
            assert.equal(stats.worker_profile.effects_accepted, outcome === "reported" ? meter.expected.effects : 0);
          }
        } finally { host.close(); }
      }
      assert.equal(runs[0], runs[1]);
    });
  }
});

test("cancelling a real profiled handler with a committed write retains one write and no late commit", async () => {
  let writes = 0;
  const entered = Promise.withResolvers(), release = Promise.withResolvers(), finished = Promise.withResolvers();
  const registry = createOperationRegistry([{ name: "meter.add", parameters: {}, result: "integer", capability: "meter.write",
    async handle(_, context) {
      context.commit(() => { writes++; });
      entered.resolve();
      await release.promise;
      try { context.commit(() => { writes++; }); finished.resolve(null); }
      catch (error) { finished.resolve(error); }
      return BigInt(writes);
    } }]);
  const host = createNodeOperationHost({ executable: worker, registry, profile: "lese.operations",
    grants: () => ["meter.write"], verify: () => true });
  const controller = new AbortController(), samples = [];
  try {
    const attempt = host.executeProfiled({ source: "fn main() = meter.add()", arguments: {}, summary: "Add once" },
      controller.signal, sample => samples.push(sample));
    await Promise.race([entered.promise, attempt.then(() => assert.fail("handler did not enter"))]);
    controller.abort();
    await assert.rejects(attempt);
    assert.equal(samples.length, 1);
    assert.equal(samples[0].worker_profile, null);
    assert.equal(samples[0].request_count, 1);
    assert.equal(samples[0].handler_ns, null);
    release.resolve();
    assert.ok((await finished.promise) instanceof Error);
    assert.equal(writes, 1);
  } finally { release.resolve(); host.close(); }
});

test("only an exact filter returned by the application is selected", async (t) => {
  const fixture = JSON.parse(await readFile(new URL("../../../fixtures/application-operations/list-membership.json", import.meta.url), "utf8"));
  for (const { options, wanted, matched } of fixture.cases) {
    let reads = 0;
    const selections = [];
    const registry = createOperationRegistry([
      { name: "filters.available", parameters: {}, result: "string_list", capability: "filters.read",
        handle() { reads++; return options; } },
      { name: "filters.select", parameters: { value: "string" }, result: "boolean", capability: "filters.write",
        handle({ value }, context) { context.commit(() => selections.push(value)); return true; } },
    ]);
    const host = createNodeOperationHost({ executable: worker, registry, profile: "lese.operations",
      grants: () => ["filters.read", "filters.write"],
      verify: ({ report }) => report.result.type === "boolean" && report.result.value === matched
        && report.effects === (matched ? 2 : 1) && reads === 1
        && (matched ? selections.length === 1 && selections[0] === wanted : selections.length === 0),
    });
    t.after(() => host.close());
    const session = new AgentSession({ host, provider: { async plan() {
      return { source: fixture.source, arguments: { wanted }, summary: "Select an available filter" };
    } } });
    const outcome = await session.submit("select filter");
    assert.equal(outcome.status, "verified", outcome.error);
  }
});
