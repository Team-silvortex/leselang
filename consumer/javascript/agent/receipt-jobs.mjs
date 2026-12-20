import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { AgentSession } from "@leselang/bridge";
import { createNodeOperationHost } from "@leselang/bridge/node";
import { createOperationRegistry } from "@leselang/bridge/operations";
import { worker } from "./worker.mjs";

const { sources } = JSON.parse(await readFile(
  new URL("../../../fixtures/application-operations/receipt-jobs.json", import.meta.url), "utf8"));
export const jobPrograms = Object.freeze(sources);

// The application owns this service across window lifetimes. Its executor
// records progress even while no Lese session is attached.
export function createJobService() {
  const byKey = new Map(), byReceipt = new Map();

  function transition(receipt, from, status, result = null) {
    const job = byReceipt.get(receipt);
    if (job?.status !== from) throw new Error("invalid_job_transition");
    job.status = status;
    job.result = result;
  }

  return {
    get size() { return byReceipt.size; },
    submit(key, value) {
      if (typeof key !== "string" || !key || typeof value !== "string") throw new Error("invalid_job_intent");
      const previous = byKey.get(key);
      if (previous) {
        if (previous.value !== value) throw new Error("job_intent_conflict");
        return previous.receipt;
      }
      const receipt = randomUUID();
      const job = { receipt, value, status: "queued", result: null };
      byKey.set(key, job);
      byReceipt.set(receipt, job);
      return receipt;
    },
    lookup(key) { return byKey.get(key)?.receipt ?? null; },
    observe(receipt) {
      const job = byReceipt.get(receipt);
      return job ? { receipt: job.receipt, status: job.status, result: job.result } : null;
    },
    start(receipt) { transition(receipt, "queued", "running"); },
    succeed(receipt, result) {
      if (typeof result !== "string") throw new Error("invalid_job_result");
      transition(receipt, "running", "succeeded", result);
    },
    fail(receipt) { transition(receipt, "running", "failed"); },
  };
}

function readSnapshot(jobs, receipt) {
  const snapshot = jobs.observe(receipt);
  if (snapshot === null) return null;
  if (snapshot.receipt !== receipt) throw new Error("job_receipt_mismatch");
  return JSON.stringify(snapshot);
}

// Each window has its own live grants. The plans are independently
// callable; launching a read never submits or schedules work.
export function openJobWindow(jobs, { grants = () => [], beforeSubmitReply, readGoal } = {}) {
  let closed = false;
  function canDeliver(source) {
    if (closed) return false;
    try {
      const current = grants();
      return Array.isArray(current) && current.includes(source === sources.submit ? "jobs.submit" : "jobs.read") && !closed;
    } catch {
      return false;
    }
  }
  const operations = [
    { name: "jobs.lookup", parameters: { key: "string" }, result: "optional_string", capability: "jobs.read",
      handle({ key }) { return jobs.lookup(key); } },
    { name: "jobs.observe", parameters: { receipt: "string" }, result: "optional_string", capability: "jobs.read",
      handle({ receipt }) { return readSnapshot(jobs, receipt); } },
  ];
  const programs = [sources.lookup, sources.observe];
  if (readGoal) {
    programs.push(sources.goal);
    operations.push({
      name: "jobs.goal", parameters: { key: "string" }, result: "string", capability: "jobs.read",
      handle({ key }) { return JSON.stringify(readGoal(key)); },
    });
  }
  const writable = typeof jobs.submit === "function";
  if (writable) programs.push(sources.submit);
  if (writable) operations.unshift({
    name: "jobs.submit", parameters: { key: "string", value: "string" }, result: "string", capability: "jobs.submit",
    handle({ key, value }, context) {
      const receipt = context.commit(() => jobs.submit(key, value));
      // The test host can hold the reply after the synchronous commit.
      return beforeSubmitReply ? beforeSubmitReply().then(() => receipt) : receipt;
    },
  });
  const registry = createOperationRegistry(operations);
  const host = createNodeOperationHost({
    executable: process.platform === "win32" ? worker + ".exe" : worker, profile: "lese.operations", registry, grants,
    verify({ plan, report }) {
      if (report.effects !== 1 || !canDeliver(plan.source)) return false;
      const { key, receipt } = plan.arguments;
      if (plan.source === sources.goal)
        return report.result.type === "string" && report.result.value === JSON.stringify(readGoal(key)) && canDeliver(plan.source);
      const expected = plan.source === sources.observe ? readSnapshot(jobs, receipt) : jobs.lookup(key);
      const type = plan.source === sources.submit ? "string" : "optional_string";
      return report.result.type === type && report.result.value === expected && canDeliver(plan.source);
    },
  });
  return {
    describe: registry.describe,
    async run(source, args, log) {
      const session = new AgentSession({ host, provider: { plan() {
        if (!programs.includes(source)) throw new Error("unknown_job_program");
        return { source, arguments: args, inputMode: "named_strings", summary: "Execute the selected job operation" };
      } } });
      const outcome = await session.submit("Run the selected job program", log);
      if (outcome.report === undefined || (outcome.status === "verified" && canDeliver(source))) return outcome;
      // The SDK retains raw execution evidence on verification failure.
      // This window publishes only verified reports under a live grant.
      const { report, ...withheld } = outcome;
      if (outcome.status !== "verified") return Object.freeze(withheld);
      return Object.freeze({ ...withheld, status: "failed", error: "job_report_withheld",
        possiblePartialEffects: source === sources.submit });
    },
    close() { closed = true; host.close(); },
  };
}
