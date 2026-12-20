import assert from "node:assert/strict";
import test from "node:test";
import { AgentSession, createSessionLog } from "@leselang/bridge";
import { createNodeOperationHost } from "@leselang/bridge/node";
import { createOperationRegistry } from "@leselang/bridge/operations";
import { worker } from "../agent/worker.mjs";

const source = `fn main(key: string) =
  bind(version: documents.save(key: key), body:
    bind(job: jobs.submit(version: version), body: jobs.open(job: job)))`;

test("a fresh read grant collects repeated optional receipts without retaining a failed run", async t => {
  const stored = new Map(), observations = [];
  let lookups = 0;
  const registry = createOperationRegistry([
    { name: "documents.save", parameters: { key: "string" }, result: "string", capability: "documents.write",
      handle({ key }, context) {
        context.commit(() => stored.set(key, "version-one"));
        return "version-one";
      } },
    { name: "jobs.submit", parameters: { version: "string" }, result: "string", capability: "jobs.write",
      handle(_, context) { context.interrupt("context_changed"); } },
    { name: "jobs.open", parameters: { job: "string" }, result: "string", capability: "jobs.read",
      handle() { assert.fail("unexpected trailing read"); } },
    { name: "documents.lookup", parameters: { key: "string" }, result: "optional_string", capability: "documents.read",
      handle({ key }) { lookups++; return stored.get(key) ?? null; } },
  ]);
  let grants = ["documents.write", "jobs.write", "jobs.read"];
  const host = createNodeOperationHost({ executable: worker, profile: "lese.operations", registry,
    receiptOperations: ["documents.save", "documents.lookup"], grants: () => grants,
    verify({ receipts, report }) {
      observations.push(receipts);
      return report.result.value === stored.get("original") && receipts[1].value === report.result.value;
    },
  });
  t.after(() => host.close());
  const lookup = `fn main(key: string) =
    bind(absent: documents.lookup(key: "unknown"), body: documents.lookup(key: key))`;
  const session = new AgentSession({ host, provider: { async plan({ message }) {
    return { source: message === "save" ? source : lookup, arguments: { key: "original" }, summary: message };
  } } });
  const failed = await session.submit("save");
  assert.deepEqual(failed.interruption, { operation: "jobs.submit", requestId: 2, code: "context_changed" });
  assert.equal(failed.report, undefined);
  assert.equal(lookups, 0);
  assert.deepEqual(observations, []);
  assert.equal(stored.size, 1);
  grants = ["documents.read"];
  const recovered = await session.submit("check");
  assert.equal(recovered.status, "verified", recovered.error);
  assert.equal(lookups, 2);
  assert.deepEqual(observations, [[
    { operation: "documents.lookup", requestId: 1, value: null },
    { operation: "documents.lookup", requestId: 2, value: "version-one" },
  ]]);
});

test("a verifier links this run's saved version and job even when two results look identical", async t => {
  let version = 9007199254740992n, selected, stale = false;
  const jobs = new Map(), evidence = [], records = [];
  const registry = createOperationRegistry([
    { name: "documents.save", parameters: { key: "string" }, result: "integer", capability: "documents.write",
      handle(_, context) { return context.commit(() => ++version); } },
    { name: "jobs.submit", parameters: { version: "integer" }, result: "string", capability: "jobs.write",
      handle(args, context) {
        return context.commit(() => {
          const job = "private-job-" + (jobs.size + 1);
          jobs.set(job, { job, version: args.version, result: "done" });
          return job;
        });
      } },
    { name: "jobs.open", parameters: { job: "string" }, result: "string", capability: "jobs.read",
      handle({ job }) { selected = jobs.get(stale ? "private-job-1" : job); return selected.result; } },
  ]);
  const receiptOperations = ["jobs.submit", "documents.save"];
  const host = createNodeOperationHost({ executable: worker, profile: "lese.operations", registry, receiptOperations,
    grants: () => ["documents.write", "jobs.write", "jobs.read"],
    verify({ report, receipts }) {
      evidence.push(receipts);
      return receipts?.length === 2 && selected.version.toString() === receipts[0].value
        && selected.job === receipts[1].value && selected.result === report.result.value;
    },
  });
  t.after(() => host.close());
  receiptOperations.splice(0, 2, "jobs.open");
  const session = new AgentSession({ host, provider: { async plan() {
    return { source, arguments: { key: "private-intent" }, summary: "Save and open" };
  } } });
  const log = createSessionLog({ sessionId: "receipts", minLevel: "debug", sink: e => records.push(e) });
  const first = await session.submit("save", log);
  assert.deepEqual(evidence[0], [
    { operation: "documents.save", requestId: 1, value: "9007199254740993" },
    { operation: "jobs.submit", requestId: 2, value: "private-job-1" },
  ]);
  assert.ok(Object.isFrozen(evidence[0]) && evidence[0].every(Object.isFrozen));
  assert.equal(first.status, "verified", first.error);
  stale = true;
  const second = await session.submit("save", log);
  assert.equal(second.status, "failed");
  assert.equal(second.error, "application_verification_failed");
  assert.equal(second.possiblePartialEffects, true);
  assert.equal(second.report, first.report);
  assert.deepEqual(evidence[1], [
    { operation: "documents.save", requestId: 1, value: "9007199254740994" },
    { operation: "jobs.submit", requestId: 2, value: "private-job-2" },
  ]);
  assert.equal(jobs.size, 2);
  assert.equal(jobs.get("private-job-2").version, version);
  assert.doesNotMatch(JSON.stringify([records, first.report, second.report, session.state]), /private-|9007199254/);
});
