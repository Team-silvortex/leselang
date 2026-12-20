import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { AgentSession, createSessionLog } from "@leselang/bridge";
import { createNodeOperationHost } from "@leselang/bridge/node";
import { createOperationRegistry } from "@leselang/bridge/operations";
import { worker } from "../agent/worker.mjs";

const fixture = JSON.parse(await readFile(
  new URL("../../../fixtures/application-operations/operation-evidence.json", import.meta.url), "utf8"));
const executable = process.platform === "win32" ? worker + ".exe" : worker;

function application(mode) {
  const { previous, current } = fixture;
  const writes = [], jobs = [], opens = [], lookups = [];
  const lookup = key => writes.find(entry => entry.key === key)?.version.toString() ?? null;
  const handlers = {
    "documents.save"({ key }, context) {
      if (mode === "interrupt_before_save") context.interrupt("context_changed");
      const version = BigInt(previous.version) + 1n;
      context.commit(() => writes.push({ key, version }));
      if (mode === "interrupt_after_save") context.interrupt("save_unconfirmed");
      if (mode === "fail_after_save") throw new Error("context_changed");
      return version;
    },
    "jobs.submit"({ version }, context) {
      assert.equal(version, writes.at(-1).version);
      if (mode === "interrupt_before_submit") context.interrupt("context_changed");
      context.commit(() => jobs.push({ ...current, version: version.toString() }));
      return jobs.at(-1).job;
    },
    "jobs.open"({ job }) {
      const requested = jobs.find(entry => entry.job === job);
      assert.ok(requested);
      const view = mode === "open_previous" ? previous : requested;
      opens.push(view);
      return view.result;
    },
    "documents.lookup"({ key }) {
      lookups.push(key);
      return lookup(key);
    },
  };
  const registry = createOperationRegistry(fixture.operations.map(op => ({ ...op, handle: handlers[op.name] })));
  return { registry, writes, jobs, opens, lookups, lookup };
}

async function run(app, program, verify) {
  const host = createNodeOperationHost({
    executable, registry: app.registry, profile: "lese.operations", grants: () => program.grants,
    receiptOperations: program.receipt_operations, verify,
  });
  const session = new AgentSession({ host, provider: { async plan({ catalog }) {
    assert.deepEqual(JSON.parse(JSON.stringify(catalog.operations)), fixture.operations);
    return { summary: "Check operation evidence", source: program.source, arguments: fixture.arguments };
  } } });
  try {
    const logs = [];
    const outcome = await session.submit("check", createSessionLog({
      sessionId: "evidence", minLevel: "debug", sink: record => logs.push(record),
    }));
    assert.ok(logs.length > 0);
    assert.doesNotMatch(JSON.stringify(logs), /intent-current|job-current|job-previous|9007199254|context_changed|save_unconfirmed/);
    return outcome;
  } finally { host.close(); }
}

function normalize({ operation, requestId, ...fields }) {
  return { operation, request_id: requestId, ...fields };
}

test("selecting only the submitted job keeps its original request position", async () => {
  const app = application("normal");
  let selected;
  const primary = await run(app, { ...fixture, receipt_operations: ["jobs.submit"] }, evidence => {
    selected = evidence.receipts;
    return selected.length === 1 && selected[0].value === app.opens.at(-1)?.job;
  });
  assert.equal(primary.status, "verified", primary.error);
  assert.deepEqual(selected, [{ operation: "jobs.submit", requestId: 2, value: fixture.current.job }]);
});

for (const { id, mode, expected } of fixture.cases) {
  test(`shared operation evidence — ${id}`, async () => {
    const app = application(mode);
    let receipts = null, lookup_receipts = null;
    const primary = await run(app, fixture, evidence => {
      receipts = evidence.receipts.map(normalize);
      const view = app.opens.at(-1);
      return view.version === receipts[0].value && view.job === receipts[1].value
        && view.result === evidence.report.result.value;
    });
    assert.equal(primary.possiblePartialEffects, primary.status !== "verified");
    assert.equal(app.lookups.length, 0);
    const recovery = await run(app, fixture.recovery, evidence => {
      lookup_receipts = evidence.receipts.map(normalize);
      return evidence.report.result.value === app.lookup(fixture.arguments.key);
    });
    assert.equal(recovery.status, "verified", recovery.error);
    assert.deepEqual(app.lookups, ["missing", fixture.arguments.key]);
    const observed = {
      outcome: primary.error === "application_verification_failed" ? "verification_failed" : primary.status,
      result: primary.report === undefined ? null : JSON.parse(primary.report).result.value,
      receipts, interruption: primary.interruption ? normalize(primary.interruption) : null,
      writes: app.writes.length, jobs: app.jobs.length, opens: app.opens.length,
      selected_job: app.opens.at(-1)?.job ?? null, lookup_receipts,
      lookup_result: JSON.parse(recovery.report).result.value,
    };
    assert.deepEqual(observed, expected);
    console.log("LESE_OPERATION_EVIDENCE " + JSON.stringify({ id, observed }));
  });
}
