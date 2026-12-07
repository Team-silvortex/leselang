import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import {
  AgentWorkflowSession, createRoutedWorkflowHost, defineSemanticCatalog, prepareSemanticCatalog, prepareSemanticWorkflow,
} from "@leselang/bridge";

const max = 18446744073709551615n;
const scalar = (name) => ({ kind: "scalar", name });
const input = { name: "content", scalar_type: "string" };
const native = {
  schema_version: 1, protocol_version: 1, catalog_version: 1, profile: "routed.fixture", native_types: [],
  operations: [
    { name: "app.read", required_capability: "read", parameters: [], result: scalar("integer") },
    { name: "app.save", required_capability: "write", result: scalar("string"),
      parameters: [{ name: "content", required: true, types: [scalar("string")] }] },
  ],
};
function catalog(task, options = {}) {
  const reading = task === "read_count";
  const operation = reading ? "app.read" : "app.save";
  return defineSemanticCatalog(options.base ?? native, {
    version: 1, operations: [
      { operation: "app.read", summary: task, effect: "read", completion: options.readCompletion ?? "value" },
      ...(!reading ? [{ operation, summary: task, effect: "write", completion: "submission" }] : []),
    ],
    tasks: [{
      id: task, summary: task, inputs: reading ? [] : [input], execution: reading ? "no_text" : "named_text",
      steps: [{ kind: "call", binding: "observed", operation, arguments: reading ? []
        : [{ name: "content", value: { kind: "input", name: "content" } }] }],
      result: { kind: "binding", name: "observed" },
      verification: { kind: "routed_test", max_fuel: 100, require_verified: false,
        result: reading ? { kind: "integer", value: max } : { kind: "string", value: "saved" },
        predicates: [{ id: "confirmed", left: { kind: "path", path: [{ kind: "field", name: "confirmed" }] },
          relation: { kind: "equal" }, right: { kind: "literal", value: { kind: "boolean", value: true } } }] },
    }],
  });
}

function endpoint(task, options) {
  const calls = [];
  const state = { raw: catalog(task, options), calls };
  const host = {
    executionReports: "v1",
    async describe() { calls.push("describe"); return state.raw; },
    async execute(plan) {
      calls.push(["execute", plan.task, { ...plan.arguments }]);
      const result = task === "read_count" ? `{"type":"integer","value":${max}}` : '{"type":"string","value":"saved"}';
      return `{"schema_version":1,"kind":"routed_test","profile":"routed.fixture","effects":1,"fuel_remaining":99,"confirmed":true,"result":${result}}`;
    },
    async verify() { throw new Error("detailed verifier should be used"); },
    async verifyDetailed(...args) {
      calls.push("verify");
      return state.verify?.(...args) ?? { verified: true };
    },
  };
  return { host, state };
}

function workflow(first, second) {
  return new AgentWorkflowSession({
    host: createRoutedWorkflowHost([first.host, second.host]),
    provider: { async plan({ catalog }) {
      return prepareSemanticWorkflow(catalog, [
        { task: "read_count", arguments: {} },
        { task: "save_count", arguments: { content: { fromStep: 0, format: "decimal" } } },
      ]);
    } },
  });
}
const signal = new AbortController().signal;

test("separate hosts verify their own work and pass the exact verified result across endpoints", async () => {
  const source = endpoint("read_count"), destination = endpoint("save_count");
  const outcome = await workflow(source, destination).submit("read and save");
  assert.equal(outcome.status, "verified", outcome.error);
  assert.deepEqual(source.state.calls, ["describe", "describe", ["execute", "read_count", {}], "verify", "describe"]);
  assert.deepEqual(destination.state.calls, ["describe", "describe", "describe",
    ["execute", "save_count", { content: max.toString() }], "verify"]);
});

test("the owner can refuse a semantically valid report before the downstream host receives a task", async () => {
  const source = endpoint("read_count"), destination = endpoint("save_count");
  source.state.verify = () => ({ verified: false, diagnostic: { code: "after_observation_mismatch" } });
  const outcome = await workflow(source, destination).submit("read and save");
  assert.equal(outcome.status, "failed");
  assert.equal(outcome.verificationFailure.code, "after_observation_mismatch");
  assert.equal(outcome.possiblePartialEffects, true);
  assert.equal(outcome.stoppedStep, 0);
  assert.deepEqual(destination.state.calls, ["describe", "describe"]);
});

for (const method of ["verify", "verifyDetailed"]) {
  test(`retiring a routed execution interrupts its pending ${method} readback`, async () => {
    const source = endpoint("read_count"), dest = endpoint("save_count");
    const execution = new AbortController(), verification = new AbortController();
    const cleanup = Promise.withResolvers();
    let observedSignal, writes = 0;
    const execute = dest.host.execute;
    dest.host.execute = (...args) => { writes++; return execute(...args); };
    if (method === "verify") delete dest.host.verifyDetailed;
    dest.host[method] = async (_report, _plan, signal) => {
      observedSignal = signal;
      await cleanup.promise;
      signal.throwIfAborted();
      return method === "verify" ? true : { verified: true };
    };
    const router = createRoutedWorkflowHost([source.host, dest.host]);
    const catalog = prepareSemanticCatalog(await router.describe(execution.signal));
    const plan = catalog.prepare("save_count", { content: "7" }).plan;
    const report = await router.execute(plan, execution.signal);
    const pending = router.verifyDetailed(report, plan, verification.signal);
    try {
      execution.abort(new Error("the original page was closed"));
      assert.equal(observedSignal.aborted, true);
      assert.equal(observedSignal.reason, execution.signal.reason);
      assert.equal(verification.signal.aborted, false);
      await assert.rejects(router.describe(signal), /workflow_host_busy/);
    } finally { cleanup.resolve(); }
    assert.deepEqual(await pending, { verified: false, diagnostic: { code: "verification_interrupted" } });
    await router.describe(signal);
    const read = catalog.prepare("read_count", {}).plan;
    assert.equal(await router.verify(await router.execute(read, signal), read, signal), true);
    assert.equal(writes, 1);
  });
}

test("refusing a page's foreign verification Promise also handles its late rejection", async () => {
  const source = endpoint("read_count"), destination = endpoint("save_count");
  let rejectVerification;
  source.host.verifyDetailed = runInNewContext(
    "() => new Promise((_, reject) => register(reject))",
    { register(reject) { rejectVerification = reject; } });
  const result = await workflow(source, destination).submit("read before saving");
  assert.equal(result.status, "failed");
  assert.equal(result.verificationFailure.code, "invalid_verification_result");
  assert.equal(destination.state.calls.filter(Array.isArray).length, 0);
  rejectVerification(new Error("the embedded page closed"));
  await new Promise(resolve => setImmediate(resolve));
});

test("drift in an individual catalog blocks the tail even when the merged tasks would look identical", async () => {
  const source = endpoint("read_count"), destination = endpoint("save_count");
  source.state.verify = () => { source.state.raw += " "; return { verified: true }; };
  const outcome = await workflow(source, destination).submit("read and save");
  assert.equal(outcome.status, "failed");
  assert.equal(outcome.error, "workflow_catalog_changed");
  assert.equal(outcome.possiblePartialEffects, true);
  assert.equal(outcome.stoppedStep, 1);
  assert.equal(outcome.steps[0].status, "verified");
  assert.deepEqual(destination.state.calls, ["describe", "describe"]);
});

test("routing refuses ambiguous task ownership, incompatible runtimes, and conflicting operation contracts", async () => {
  const first = endpoint("read_count");
  for (const [other, expected] of [
    [endpoint("read_count"), /ambiguous_workflow_task/],
    [endpoint("save_count", { base: { ...native, profile: "other" } }), /incompatible_workflow_catalogs/],
    [endpoint("save_count", { readCompletion: "submission" }), /incompatible_workflow_operation/],
  ]) {
    const router = createRoutedWorkflowHost([first.host, other.host]);
    await assert.rejects(router.describe(signal), expected);
    await assert.rejects(router.execute({}, signal), /workflow_catalog_unavailable/);
    assert.deepEqual(other.state.calls, ["describe"]);
  }
});

for (const mode of ["v1", undefined]) {
  test(`routed verification keeps its original ${mode ?? "default"} report contract at first discovery`, async () => {
    const source = endpoint("read_count"), dest = endpoint("save_count");
    for (const { host } of [source, dest]) host.executionReports = mode;
    const router = createRoutedWorkflowHost([source.host, dest.host]);
    for (const { host } of [source, dest]) host.executionReports = mode === "v1" ? undefined : "v1";

    const catalog = prepareSemanticCatalog(await router.describe(signal));
    const plan = catalog.prepare("save_count", { content: "7" }).plan;
    const execute = dest.host.execute;
    dest.host.execute = async (...args) => JSON.stringify({ ...JSON.parse(await execute(...args)),
      status: "failed", error: "The application could not finish", possible_partial_effects: true,
      execution_failure: { code: "execution_object_unavailable" } });
    const report = await router.execute(plan, signal);
    assert.equal(router.executionReports, mode);
    const expected = mode === "v1"
      ? { verified: false, diagnostic: { code: "execution_object_unavailable" } } : { verified: true };
    assert.deepEqual(await router.verifyDetailed(report, plan, signal), expected);
    assert.equal(await router.verify(report, plan, signal), false);

    dest.host.execute = execute;
    await router.describe(signal);
    assert.equal(await router.verify(await router.execute(plan, signal), plan, signal), true);
  });
}

test("composing raw catalogs preserves the types of numeric tokens and validates each original signature", async () => {
  const first = endpoint("read_count"), second = endpoint("save_count");
  for (const participant of [first, second]) {
    participant.state.raw = participant.state.raw.replace('{"schema_version"', '{"metadata":[1.0,-0,18446744073709551615],"schema_version"');
  }
  const router = createRoutedWorkflowHost([first.host, second.host]);
  assert.match(await router.describe(signal), /"metadata":\[1\.0,-0\.0,18446744073709551615\]/);
  first.state.raw = first.state.raw.replace('"schema_version":1,', '"schema_version":1.0,');
  const invalid = createRoutedWorkflowHost([first.host, second.host]);
  await assert.rejects(invalid.describe(signal), /unsigned integer/);
});

test("a substituted plan, substituted report or second verification cannot consume another host's evidence", async () => {
  const source = endpoint("read_count"), dest = endpoint("save_count");
  const router = createRoutedWorkflowHost([source.host, dest.host]);
  const catalog = prepareSemanticCatalog(await router.describe(signal));
  const plan = catalog.prepare("read_count", {}).plan;
  const changed = { ...plan, source: "fn main() = 42" };
  await assert.rejects(router.execute(changed, signal), /invalid_workflow_plan/);
  for (const kind of ["plan_mismatch", "report_mismatch"]) {
    await router.describe(signal);
    const report = await router.execute(plan, signal);
    const failure = kind === "plan_mismatch" ? await router.verifyDetailed(report, changed, signal)
      : await router.verifyDetailed(report + " ", plan, signal);
    assert.deepEqual(failure, { verified: false, diagnostic: { code: kind } });
    assert.equal(await router.verify(report, plan, signal), false);
  }
  assert.ok(!source.state.calls.includes("verify"));
  assert.ok(!dest.state.calls.includes("verify"));
});

test("each endpoint keeps its catalog representation across discoveries", async () => {
  for (const objectFirst of [false, true]) {
    const source = endpoint("read_count"), dest = endpoint("save_count");
    const object = JSON.parse(dest.state.raw);
    const text = JSON.stringify(object);
    dest.state.raw = objectFirst ? object : text;
    const router = createRoutedWorkflowHost([source.host, dest.host]);
    const joined = await router.describe(signal);
    const plan = prepareSemanticCatalog(joined).prepare("save_count", { content: "7" }).plan;
    dest.state.raw = objectFirst ? text : object;
    await assert.rejects(router.describe(signal), /workflow_catalog_changed/);
    await assert.rejects(router.execute(plan, signal), /workflow_catalog_unavailable/);
    assert.equal(dest.state.calls.filter(Array.isArray).length, 0);
    dest.state.raw = objectFirst ? structuredClone(object) : text;
    assert.equal(await router.describe(signal), joined);
  }
});

test("a routed object's verification uses the exact numeric evidence that was returned", async () => {
  const source = endpoint("read_count"), dest = endpoint("save_count");
  const execute = dest.host.execute;
  dest.host.execute = async (...args) => ({ ...JSON.parse(await execute(...args)), offsets: [-0] });
  const router = createRoutedWorkflowHost([source.host, dest.host]);
  const plan = prepareSemanticCatalog(await router.describe(signal)).prepare("save_count", { content: "7" }).plan;
  const report = await router.execute(plan, signal);
  const restored = JSON.parse(JSON.stringify(report));
  assert.ok(Object.is(report.offsets[0], -0) && Object.is(restored.offsets[0], 0));
  assert.deepEqual(await router.verifyDetailed(restored, plan, signal),
    { verified: false, diagnostic: { code: "report_mismatch" } });
  assert.equal(dest.state.calls.includes("verify"), false);
  await router.describe(signal);
  const fresh = await router.execute(plan, signal);
  assert.equal(await router.verify(structuredClone(fresh), plan, signal), true);
});

test("a routed agent choice guards only participating endpoints and leaves the other candidate unexecuted", async () => {
  for (const replace of [false, true]) {
    const source = endpoint("read_count"), destination = endpoint("save_count"), unrelated = endpoint("other_task");
    const scopes = [];
    let generation = 7;
    for (const [index, participant] of [source, destination].entries()) {
      participant.host.captureWorkflowGuard = names => {
        scopes.push([index, ...names]);
        const snapshot = generation;
        return () => snapshot === generation;
      };
    }
    const session = new AgentWorkflowSession({
      host: createRoutedWorkflowHost([source.host, destination.host, unrelated.host]),
      provider: {
        async plan({ catalog }) {
          return prepareSemanticWorkflow(catalog, [
            { task: "read_count", arguments: {} },
            { task: "save_count", arguments: { content: { fromStep: 0, format: "decimal" } } },
            { task: "read_count", arguments: {} },
          ], { afterStep: 0, format: "decimal" });
        },
        choose({ value, candidates }) {
          assert.equal(value, max.toString());
          assert.equal(candidates[0].task, "save_count");
          if (replace) generation++;
          return candidates[0].step;
        },
      },
    });
    const outcome = await session.submit("use the selected route");
    const executions = host => host.state.calls.filter(Array.isArray);
    assert.deepEqual(scopes, [[0, "read_count", "read_count"], [1, "save_count"]]);
    assert.equal(outcome.status, replace ? "failed" : "verified", outcome.error);
    assert.equal(executions(source).length, 1);
    assert.equal(executions(destination).length, replace ? 0 : 1);
    assert.equal(executions(unrelated).length, 0);
  }
});

test("a participating route without a guard refuses capture before sampling another endpoint", async () => {
  const source = endpoint("read_count"), destination = endpoint("save_count");
  let sampled = 0;
  source.host.captureWorkflowGuard = () => { sampled++; return () => true; };
  const router = createRoutedWorkflowHost([source.host, destination.host]);
  await router.describe(signal);
  assert.throws(() => router.captureWorkflowGuard(["read_count", "save_count"]), /workflow_decision_guard_required/);
  assert.equal(sampled, 0);
});

test("a routed guard refuses an asynchronous participant and contains its late rejection", async () => {
  for (const stage of ["capture", "probe"]) {
    const source = endpoint("read_count"), destination = endpoint("save_count");
    const pending = Promise.withResolvers();
    source.host.captureWorkflowGuard = () => stage === "capture" ? pending.promise : () => pending.promise;
    const router = createRoutedWorkflowHost([source.host, destination.host]);
    await router.describe(signal);
    if (stage === "capture") {
      assert.throws(() => router.captureWorkflowGuard(["read_count"]), /workflow_decision_guard_required/);
    } else {
      const guard = router.captureWorkflowGuard(["read_count"]);
      assert.equal(guard(), false);
      assert.equal(guard(), false);
    }
    pending.reject(new Error("page closed"));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(source.state.calls.some(Array.isArray), false);
  }
});
