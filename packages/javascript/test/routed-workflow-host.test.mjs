import assert from "node:assert/strict";
import test from "node:test";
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
