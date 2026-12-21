import { createRegisteredAgentHost, defineRegisteredTask, prepareSemanticCatalog } from "../packages/javascript/dist/index.js";
import { createWasmTransport } from "../packages/javascript/dist/wasm/index.js";
import { ReviewBoard } from "../consumer/javascript/agent/review-board.mjs";

const field = (phase, name) => [
  { kind: "field", name: phase }, { kind: "match", field: "identifier", value: "review" },
  ...(name ? [{ kind: "field", name }] : []),
];
const at = (phase, name) => ({ kind: "path", path: field(phase, name) });
const after = name => at("objects_after", name);
const equals = (id, left, right) => ({ id, left, relation: { kind: "equal" }, right });
const literal = value => ({ kind: "literal", value: { kind: typeof value, value } });

function task(id, summary, kind, predicates) {
  return defineRegisteredTask({
    id, summary, inputs: [], execution: "no_text", failure: { kind: "string", value: "" },
    steps: [{ kind, control: "review", binding: "report" }],
    result: { kind: "field", binding: "report", name: "value" },
    verification: {
      kind: "javascript_task_run", max_fuel: 10_000, require_verified: false, predicates,
      result: { kind: "observed", scalar_type: "string", path: field("objects_after", "value") },
    },
  });
}

const semantics = {
  version: 2,
  operations: [
    { operation: "gui.find", summary: "Find the review button.", effect: "read", completion: "value" },
    { operation: "gui.observe", summary: "Read its current state.", effect: "read", completion: "value" },
    { operation: "gui.click", summary: "Submit the review.", effect: "write", completion: "submission" },
  ],
  tasks: [
    task("complete_review", "Mark the report as reviewed once.", "click_control", [
      equals("done", after("value"), literal("done")),
      equals("disabled", after("enabled"), literal(false)),
      { id: "once", left: at("objects_before", "clicks"), relation: { kind: "increased_by", amount: 1 }, right: after("clicks") },
    ]),
    task("read_review", "Read the report without modifying it.", "read_control", [
      equals("unchanged", at("objects_before"), after()),
    ]),
  ],
};

// Trace only operation names and reply status. Each host gets a new endpoint,
// a new Wasm instance and a separate binding to the same application record.
async function execute(module, application, taskId, signal) {
  const transport = createWasmTransport(module, { semantics });
  const exchanges = [];
  const host = createRegisteredAgentHost({
    window: "review", epoch: crypto.randomUUID(), application, executionReports: "v1",
    observations: { before: "objects_before", after: "objects_after" },
    transport: {
      ...transport,
      execute(run, lifetime) {
        return transport.execute({ ...run, onRequest(request) {
          exchanges.push({ operation: request.operation });
          run.onRequest(request);
        } }, lifetime);
      },
      reply(reply) {
        exchanges.at(-1).status = reply.status;
        return transport.reply(reply);
      },
    },
  });
  try {
    const catalog = prepareSemanticCatalog(await host.describe(signal));
    const { plan } = catalog.prepare(taskId, {});
    const { verification, report } = await host.executeVerified(plan, signal);
    const evidence = verification.verified ? JSON.parse(report) : null;
    return { exchanges, source: plan.source, verified: verification.verified,
      effects: evidence?.effects ?? null, value: evidence?.result.value ?? null };
  } finally {
    host.close();
  }
}

export async function runReview(module, mode, signal, board = new ReviewBoard("item-7", mode === "lost")) {
  if (!["grant", "read", "lost"].includes(mode)) throw new Error("Unknown scenario");
  signal.throwIfAborted();
  const action = await execute(module, mode === "read" ? board.readOnly : board.controls, "complete_review", signal);
  const receipt = action.exchanges.find(reply => reply.operation === "gui.click")?.status ?? null;
  const read = await execute(module, board.readOnly, "read_review", signal);
  const { status, completions: writes } = board.record();
  const verified = receipt === "ok" && action.verified && action.value === "done" && writes === 1
    && read.verified && read.value === status && status === "done";
  return { receipt, observed: read.value, writes, verified, action, read };
}
