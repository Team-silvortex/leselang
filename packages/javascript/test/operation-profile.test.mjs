import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createNodeOperationHost } from "../dist/node/index.js";
import { createOperationRegistry } from "../dist/operations/index.js";

const worker = fileURLToPath(new URL("./fixtures/profiled-operation-worker.mjs", import.meta.url));
const phases = { compile_ns: 7, vm_local_ns: 3, exchange_ns: 10, exchange_count: 1, effects_accepted: 1 };

function fixture(t, mode = "normal", handle = () => 1n) {
  const host = createNodeOperationHost({ executable: process.execPath, args: [worker, mode], timeoutMs: 2500,
    registry: createOperationRegistry([{ name: "test.read", parameters: {}, result: "integer", capability: "test.read", handle }]),
    grants: () => ["test.read"], verify: () => true });
  const plan = { source: "fn main() = test.read()", arguments: {}, summary: "Read" };
  t.after(() => host.close());
  return { host, plan, signal: new AbortController().signal };
}

test("scalar profiling is selected for one execution and preserves business results across observer failures", async t => {
  const { host, plan, signal } = fixture(t);
  const ordinary = await host.execute(plan, signal);
  const samples = [];
  const measured = await host.executeProfiled(plan, signal, async sample => {
    samples.push(sample);
    throw new Error("observer disconnected");
  });
  assert.equal(measured, ordinary);
  assert.equal(await host.verify(measured, plan, signal), true);
  assert.equal(await host.execute(plan, signal), ordinary);
  assert.equal(samples.length, 1);
  const [s] = samples;
  assert.deepEqual(Object.keys(s).sort(), ["wall_ns","spawn_call_ns","startup_ns","shutdown_ns","request_count","handler_ns","worker_profile"].sort());
  assert.deepEqual(s.worker_profile, phases);
  assert.equal(s.request_count, 1);
  assert.ok(s.spawn_call_ns >= 0 && s.startup_ns >= s.spawn_call_ns && s.shutdown_ns >= 0);
  assert.ok(s.handler_ns > 0 && s.startup_ns + s.handler_ns + s.shutdown_ns <= s.wall_ns);
});

test("missing or invalid scalar timing data cannot change a valid execution report", async t => {
  for (const mode of ["missing", "bad-count", "extra-field", "fraction"]) {
    const { host, plan, signal } = fixture(t, mode);
    const samples = [];
    const raw = await host.executeProfiled(plan, signal, s => samples.push(s));
    assert.equal(await host.verify(raw, plan, signal), true);
    assert.equal(samples.length, 1);
    assert.equal(samples[0].worker_profile, null, mode);
  }
});

test("failure summaries retain only measured phases, and an incomplete request cannot report handler completion", async t => {
  const compile = fixture(t, "compile-error");
  const errors = [];
  await assert.rejects(compile.host.executeProfiled(compile.plan, compile.signal, s => { errors.push(s); throw Error(); }), /fixture compile error/);
  assert.deepEqual(errors[0].worker_profile, { compile_ns: 7, vm_local_ns: null, exchange_ns: 0, exchange_count: 0, effects_accepted: 0 });
  assert.equal(errors[0].handler_ns, 0);

  const interrupted = new AbortController();
  const cancel = fixture(t, "normal", async () => { interrupted.abort(); return 1n; });
  const samples = [];
  await assert.rejects(cancel.host.executeProfiled(cancel.plan, interrupted.signal, s => samples.push(s)), /cancelled/);
  assert.equal(samples.length, 1);
  assert.equal(samples[0].worker_profile, null);
  assert.equal(samples[0].handler_ns, null);
  assert.equal(samples[0].request_count, 1);
});

test("unselected extensions, wrong negotiation and unclean closure still fail", async t => {
  const unselected = fixture(t, "unnegotiated");
  await assert.rejects(unselected.host.execute(unselected.plan, unselected.signal), /invalid_frame/);
  for (const mode of ["bad-ready", "exit-before-ready", "trailing", "nonzero-exit"]) {
    const { host, plan, signal } = fixture(t, mode);
    const samples = [];
    await assert.rejects(host.executeProfiled(plan, signal, s => samples.push(s)));
    assert.equal(samples.length, 1, mode);
    assert.equal(samples[0].worker_profile, null, mode);
    if (mode === "bad-ready" || mode === "exit-before-ready") {
      assert.equal(samples[0].startup_ns, null);
      assert.equal(samples[0].request_count, 0);
    }
  }
});

test("terminal error timings require positive worker exit and clean EOF even on a failed run", async t => {
  for (const mode of ["compile-error-trailing", "compile-error-exit-zero"]) {
    const { host, plan, signal } = fixture(t, mode);
    const samples = [];
    await assert.rejects(host.executeProfiled(plan, signal, s => samples.push(s)));
    assert.equal(samples.length, 1);
    assert.equal(samples[0].worker_profile, null, mode);
  }
});

test("ordinary execute keeps its original arity and ignores unrecognized extra arguments", async t => {
  const { host, plan, signal } = fixture(t);
  const samples = [];
  await host.execute(plan, signal, undefined, sample => samples.push(sample));
  assert.equal(samples.length, 0);
});
