import { randomUUID } from "node:crypto";
import { createRegisteredAgentHost, createRegisteredApplication, createSemanticCatalogBuilder,
  defineRegisteredTask, prepareSemanticCatalog } from "@leselang/bridge";
import { createNodeAgentTransport } from "@leselang/bridge/node";
import { parseGuiReport } from "./gui-report.mjs";
import { worker } from "./worker.mjs";

const field = name => ({ kind: "field", name });
const rows = name => ({ kind: "path", path: [field(name)] });
const task = defineRegisteredTask({
  id: "read_batch", summary: "Read the batch report without changing it.",
  inputs: [], execution: "no_text", failure: { kind: "string", value: "unavailable" },
  steps: [{ kind: "read_control", control: "report", binding: "observed" }],
  result: { kind: "field", binding: "observed", name: "value" },
  verification: {
    kind: "javascript_task_run", max_fuel: 10000, require_verified: false,
    result: { kind: "observed", scalar_type: "string", path: [field("objects_after"),
      { kind: "match", field: "identifier", value: "report" }, field("value")] },
    predicates: [{ id: "unchanged", left: rows("objects_before"), relation: { kind: "equal" },
      right: rows("objects_after") }],
  },
});
const catalog = createSemanticCatalogBuilder({ version: 2, tasks: [task],
  operations: ["gui.find", "gui.observe"].map(operation => ({
    operation, summary: "Read a registered control.", effect: "read", completion: "value",
  })) });

export function batchTransport() {
  return createNodeAgentTransport({ executable: process.platform === "win32" ? worker + ".exe" : worker, catalog });
}

// Each explicit refresh obtains a fresh read-only control. Its adapter reads
// a complete publication in one call, including progress and any decision.
async function observe(current, signal, transport) {
  const application = createRegisteredApplication({
    report: { read: () => ({ role: "text_field", title: "Batch report", value: JSON.stringify(current()),
      enabled: true, editable: false, clicks: 0 }) },
  });
  const host = createRegisteredAgentHost({ window: "batch", epoch: randomUUID(), application, transport,
    observations: { before: "objects_before", after: "objects_after" } });
  try {
    const { plan } = prepareSemanticCatalog(await host.describe(signal)).prepare(task.id, {});
    const { verification, report } = await host.executeVerified(plan, signal);
    const { effects, result } = parseGuiReport(report, { readOnly: true });
    return { verification, effects, value: verification.verified ? JSON.parse(result.value) : null };
  } finally { host.close(); }
}

// Business evidence belongs to this example. A completed counter cannot
// supply a missing selection or repair two contradictory fields.
function decide(report, expected) {
  const { status, completed, total, selection } = report;
  const conflict = { state: "conflict" };
  if (completed == null || total == null) return { state: "unknown", reason: "missing_progress" };
  if (total !== expected.total || !Number.isSafeInteger(completed) || completed < 0 || completed > total)
    return conflict;
  if (status !== "completed") return { state: "unknown", reason: "not_completed" };
  if (completed !== total) return conflict;
  if (selection == null || !Object.hasOwn(selection, "outcome") || !Object.hasOwn(selection, "ids"))
    return { state: "unknown", reason: "missing_selection" };
  const { outcome, ids, feasibleCount } = selection;
  if (!Array.isArray(ids) || ids.length > total || new Set(ids).size !== ids.length ||
      !ids.every(id => typeof id === "string" && id.trim())) return conflict;
  if (outcome !== (ids.length ? "feasible" : "infeasible")) return conflict;
  if (feasibleCount !== undefined && (!Number.isSafeInteger(feasibleCount) || feasibleCount > total ||
      feasibleCount < ids.length || (!ids.length && feasibleCount !== 0))) return conflict;
  return { state: outcome, ids };
}

export function createBatchView(render, open = batchTransport) {
  let selected, latest;
  function clear() {
    selected = undefined;
    latest = undefined;
    render(null);
  }
  return {
    clear,
    select(target) {
      clear();
      const { runId, inputVersion, total } = target ?? {};
      if (![runId, inputVersion].every(id => typeof id === "string" && id.trim() && id.length <= 128) ||
          !Number.isSafeInteger(total) || total < 1) throw new Error("invalid_batch");
      selected = { runId, inputVersion, total };
    },
    async refresh(current, signal) {
      if (!selected) throw new Error("no_batch_selected");
      signal.throwIfAborted();
      const context = selected, token = {};
      latest = token;
      const { verification, effects, value } = await observe(current, signal, open());
      signal.throwIfAborted();
      if (!verification.verified) return { verification, effects, decision: null };
      // A later visit can have the very same run ID and input version.
      if (token !== latest || value?.runId !== context.runId || value.inputVersion !== context.inputVersion)
        return { verification, effects, decision: null, withheld: "stale_context" };
      const decision = decide(value, context);
      render(decision);
      return { verification, effects, decision };
    },
  };
}

if (import.meta.main) {
  const { readFile } = await import("node:fs/promises");
  const { createJobService, jobPrograms, openJobWindow } = await import("./receipt-jobs.mjs");
  const { request, completed, observations } = JSON.parse(await readFile(new URL(
    "../../../fixtures/application-operations/batch-evidence.json", import.meta.url)));
  const jobs = createJobService();
  let submissions = 0, runId;
  const writer = openJobWindow({ ...jobs, submit(key, value) {
    submissions++;
    return jobs.submit(key, value);
  } }, { grants: () => ["jobs.submit"] });
  try {
    const submitted = await writer.run(jobPrograms.submit, { key: request.key, value: request.inputVersion });
    if (submitted.status !== "verified") throw new Error("submission_unconfirmed");
    runId = JSON.parse(submitted.report).result.value;
  } finally { writer.close(); }
  jobs.start(runId);
  jobs.succeed(runId, "computed");

  const view = createBatchView(() => {});
  const identity = { runId, inputVersion: request.inputVersion };
  view.select({ ...identity, total: request.total });
  let report = Object.freeze({ ...identity, ...completed });
  const first = await view.refresh(() => report, AbortSignal.timeout(10000));
  // The application later publishes its selection. Only an explicit read follows.
  report = Object.freeze({ ...report, selection: observations.find(item => item.name === "winner").selection });
  const second = await view.refresh(() => report, AbortSignal.timeout(10000));
  console.log(JSON.stringify({ submissions, jobs: jobs.size, status: jobs.observe(runId).status, reads: [first, second] }, null, 2));
}
