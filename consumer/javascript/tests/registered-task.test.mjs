// Public task construction exercised by a different application and the real VM.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { AgentSession, AgentWorkflowSession, createRegisteredApplication, createRegisteredAgentHost,
  createSemanticProvider, defineRegisteredTask, defineSemanticCatalog, prepareSemanticWorkflow } from "@leselang/bridge";
import { createNodeAgentTransport } from "@leselang/bridge/node";
import { defaultWorker } from "../agent/assistant.mjs";
import { reviewWithReadback } from "../agent/first-review.mjs";

const provider = createSemanticProvider();
const literal = (kind, value) => ({ kind: "literal", value: { kind, value } });
const path = (phase, control, field) => [
  { kind: "field", name: phase }, { kind: "match", field: "identifier", value: control },
  ...(field ? [{ kind: "field", name: field }] : []),
];
const scalar = (phase, control, field, scalar_type) => ({ kind: "scalar", scalar_type, path: path(phase, control, field) });
const equal = (id, left, right) => ({ id, left, relation: { kind: "equal" }, right });
const unchanged = (control) => equal(`${control}_unchanged`, { kind: "path", path: path("objects_before", control) },
  { kind: "path", path: path("objects_after", control) });
const report = (result, predicates) => ({ kind: "javascript_task_run", max_fuel: 10_000,
  require_verified: false, result, predicates });

function catalog(base) {
  return defineSemanticCatalog(base, {
    version: 2,
    operations: ["gui.find", "gui.observe", "gui.click", "gui.set_text"].map((operation) => ({ operation,
      summary: `Application registered operation ${operation}.`,
      effect: ["gui.click", "gui.set_text"].includes(operation) ? "write" : "read",
      completion: ["gui.click", "gui.set_text"].includes(operation) ? "submission" : "value" })),
    tasks: [
      defineRegisteredTask({
        id: "read_review", summary: "Read the review status without changing the board.",
        inputs: [], execution: "no_text", failure: { kind: "string", value: "" },
        steps: [{ kind: "read_control", control: "review", binding: "observed" }],
        result: { kind: "field", binding: "observed", name: "value" },
        verification: report({ kind: "observed", scalar_type: "string", path: path("objects_after", "review", "value") },
          [unchanged("review"), unchanged("note")]),
      }),
      defineRegisteredTask({
        id: "complete_review", summary: "Complete the review once, disable it and preserve the note.",
        inputs: [], execution: "no_text", failure: { kind: "boolean", value: false },
        steps: [{ kind: "click_control", control: "review", binding: "completed" }],
        result: literal("boolean", true),
        verification: report({ kind: "boolean", value: true }, [
          equal("done", scalar("objects_after", "review", "value", "string"), literal("string", "done")),
          equal("disabled", scalar("objects_after", "review", "enabled", "boolean"), literal("boolean", false)),
          { id: "one_completion", left: scalar("objects_before", "review", "clicks", "integer"),
            relation: { kind: "increased_by", amount: 1 }, right: scalar("objects_after", "review", "clicks", "integer") },
          unchanged("note"),
        ]),
      }),
      defineRegisteredTask({
        id: "write_locked_note", summary: "Write the note once and verify it becomes read-only and disabled.",
        inputs: [{ name: "content", scalar_type: "string" }], execution: "text", failure: { kind: "string", value: "" },
        steps: [{ kind: "set_control_text", control: "note", binding: "written", text: { kind: "input", name: "content" } }],
        result: { kind: "field", binding: "written", name: "value" },
        verification: report({ kind: "observed", scalar_type: "string", path: path("objects_after", "note", "value") }, [
          equal("text", scalar("objects_after", "note", "value", "string"), { kind: "input", name: "content" }),
          equal("disabled", scalar("objects_after", "note", "enabled", "boolean"), literal("boolean", false)),
          equal("readonly", scalar("objects_after", "note", "editable", "boolean"), literal("boolean", false)),
          unchanged("review"),
        ]),
      }),
    ],
  });
}

function fixture(mode = "success", readAtClick, { beforeCommit, isCurrent = () => true } = {}) {
  const review = { role: mode === "wrong_role" ? "text_field" : "button", title: "Review report", value: "pending",
    enabled: mode !== "disabled", editable: false, clicks: 0 };
  const note = { role: "text_field", title: "Locked note", value: "", enabled: true, editable: true, clicks: 0 };
  let invocations = 0, writes = 0, nextReviewRead;
  const application = createRegisteredApplication({
    ...(mode === "missing" ? {} : { review: {
      read() {
        const result = nextReviewRead ?? review;
        nextReviewRead = undefined;
        return result;
      },
      async click(context) {
        invocations++;
        await beforeCommit?.();
        if (mode === "open_review_editor") {
          context.commit(() => {
            writes++;
            review.clicks++;
            review.role = "text_field";
            review.editable = true;
            review.value = "awaiting confirmation";
          });
          await Promise.resolve();
          context.commit(() => { writes++; review.value = "automatically confirmed"; });
          return;
        }
        context.commit(() => {
          if (isCurrent() !== true) throw new Error("stale_intent");
          writes++;
          review.value = mode === "wrong_value" ? "still pending" : "done";
          review.clicks += mode === "wrong_count" ? 0 : 1;
          review.enabled = false;
        });
      },
    } }),
    note: { read: () => note, setText(text, context) {
      context.commit(() => { writes++; note.value = text; note.editable = false; note.enabled = false; });
    } },
  });
  const operations = new Map(), requests = [];
  const carrier = createNodeAgentTransport({ executable: defaultWorker, catalog });
  const transport = {
    describe: (signal) => carrier.describe(signal),
    execute(run, signal) {
      return carrier.execute({ ...run, onRequest(request) {
        requests.push(request.operation);
        operations.set(`${request.session}:${request.request_id}`, request.operation);
        if (request.operation === "gui.click") nextReviewRead = readAtClick?.(review);
        if (mode === "stale" && request.operation === "gui.click") application.changed("review");
        run.onRequest(request);
      } }, signal);
    },
    reply(reply) {
      const operation = operations.get(`${reply.session}:${reply.request_id}`);
      if (mode === "lost_click_reply" && operation === "gui.click" && reply.status === "ok") {
        throw new Error("click reply lost after dispatch");
      }
      // The real registered gateway itself rejects a false acknowledgement.
      // The constructor's source guard remains an additional declared check.
      return carrier.reply(mode === "false_ack" && operation === "gui.click" && reply.status === "ok"
        ? { ...reply, value: false } : reply);
    },
    cancel: (scope) => carrier.cancel(scope),
    close: (endpoint) => carrier.close(endpoint),
  };
  const host = createRegisteredAgentHost({ window: "constructed-board", epoch: randomUUID(), application, transport,
    observations: { before: "objects_before", after: "objects_after" } });
  const session = new AgentSession({ host, provider });
  return { host, session, review, note, requests, counts: () => ({ invocations, writes }),
    close() { session.cancel(); host.close(); } };
}

const parsed = (outcome) => JSON.parse(outcome.report);

test("review outcome separates the click receipt, observed target and readback evidence", async t => {
  const scenarios = [
    { name: "already done", initial: "done", receipt: "not_requested", value: "done", writes: 0 },
    { name: "completed by this click", receipt: "verified", value: "done", writes: 1 },
    { name: "operator reopened before readback", reopen: true, receipt: "verified", value: "reopened", writes: 1 },
    { name: "lost click reply", mode: "lost_click_reply", receipt: "unconfirmed", value: "done", writes: 1 },
    { name: "operator changed state during readback", drift: true, receipt: "verified", value: null, writes: 1 },
  ];
  for (const scenario of scenarios) await t.test(scenario.name, async t => {
    const app = fixture(scenario.mode);
    if (scenario.initial) {
      app.review.value = scenario.initial;
      app.review.enabled = false;
    }
    const readOnly = createRegisteredApplication({
      review: { read: () => app.review }, note: { read: () => app.note },
    });
    const reader = createNodeAgentTransport({ executable: defaultWorker, catalog });
    const observedRequests = [];
    let reads = 0;
    const readHost = createRegisteredAgentHost({ window: "review-readback", epoch: randomUUID(), application: readOnly,
      observations: { before: "objects_before", after: "objects_after" },
      transport: { ...reader, async execute(run, signal) {
        reads++;
        const report = await reader.execute({ ...run, onRequest(request) {
          observedRequests.push(request.operation);
          return run.onRequest(request);
        } }, signal);
        if (reads === 2 && scenario.drift) {
          app.review.value = "operator edit";
          readOnly.changed("review");
        }
        return report;
      } },
    });
    try {
      const actionHost = { ...app.host, async executeVerified(...args) {
        const run = await app.host.executeVerified(...args);
        if (scenario.reopen) {
          app.review.value = "reopened";
          app.review.enabled = true;
          readOnly.changed("review");
        }
        return run;
      } };
      const result = await reviewWithReadback(actionHost, readHost, new AbortController().signal);
      assert.equal(result.receipt, scenario.receipt);
      assert.equal(result.observed, scenario.value);
      assert.equal(result.atTarget, scenario.value === null ? null : scenario.value === "done");
      assert.deepEqual(result.readback, scenario.drift
        ? { verified: false, diagnostic: { code: "after_observation_mismatch" } } : { verified: true });
      assert.deepEqual(app.counts(), { invocations: scenario.writes, writes: scenario.writes });
      assert.equal(app.requests.filter(operation => operation === "gui.click").length, scenario.writes);
      assert.equal(reads, scenario.writes + 1);
      assert.ok(observedRequests.includes("gui.observe"));
      assert.ok(observedRequests.every(operation => ["gui.list", "gui.find", "gui.observe"].includes(operation)));
      assert.equal(app.review.value, scenario.drift ? "operator edit" : scenario.value);
      t.diagnostic(JSON.stringify({ ...app.counts(), ...result }));
    } finally { readHost.close(); app.close(); }
  });
});

test("a late review check cannot click after leaving and returning to the same item", async t => {
  for (const scenario of [
    { at: "read catalog", reads: 0, clicks: 0, writes: 0, receipt: "not_requested" },
    { at: "initial check", reads: 1, clicks: 0, writes: 0, receipt: "not_requested" },
    { at: "action catalog", reads: 1, clicks: 0, writes: 0, receipt: "not_requested" },
    { at: "before commit", reads: 1, clicks: 1, writes: 0, receipt: "unconfirmed" },
    { at: "click reply", reads: 1, clicks: 1, writes: 1, receipt: "verified" },
    { at: "final readback", reads: 2, clicks: 1, writes: 1, receipt: "verified" },
  ]) await t.test(scenario.at, t => leaveAndReturn(t, scenario));
});

async function leaveAndReturn(t, scenario) {
  let generation = 0, current;
  function visit(page, objectId) {
    current = Object.freeze({ page, objectId, generation: ++generation });
  }
  visit("inbox", "item-7");
  const intent = current;
  const isCurrent = () => current.page === intent.page && current.objectId === intent.objectId
    && current.generation === intent.generation;
  const paused = Promise.withResolvers(), resume = Promise.withResolvers();
  async function hold(stage, result) {
    if (stage === scenario.at) {
      paused.resolve({ stage, result });
      await resume.promise;
    }
    return result;
  }
  const app = fixture("success", undefined, { isCurrent, beforeCommit: () => hold("before commit") });
  const reader = createRegisteredAgentHost({
    window: "inbox", epoch: randomUUID(),
    application: createRegisteredApplication({ review: { read: () => app.review }, note: { read: () => app.note } }),
    transport: createNodeAgentTransport({ executable: defaultWorker, catalog }),
    observations: { before: "objects_before", after: "objects_after" },
  });
  t.after(() => { reader.close(); app.close(); });
  let reads = 0;
  const readHost = {
    async describe(signal) { return hold("read catalog", await reader.describe(signal)); },
    async executeVerified(...args) {
      return hold(++reads === 1 ? "initial check" : "final readback", await reader.executeVerified(...args));
    },
  };
  const actionHost = {
    async describe(signal) { return hold("action catalog", await app.host.describe(signal)); },
    async executeVerified(...args) { return hold("click reply", await app.host.executeVerified(...args)); },
  };
  const pending = reviewWithReadback(actionHost, readHost, new AbortController().signal, isCurrent);
  const { stage, result: check } = await Promise.race([paused.promise, pending]);
  assert.equal(stage, scenario.at);
  if (scenario.at === "initial check") {
    assert.equal(check.verification.verified, true);
    assert.equal(JSON.parse(check.report).result.value, "pending");
  }
  visit("tools", null);
  visit(intent.page, intent.objectId);
  resume.resolve();
  const result = await pending;
  assert.deepEqual(app.counts(), { invocations: scenario.clicks, writes: scenario.writes });
  assert.equal(app.requests.filter(op => op === "gui.click").length, scenario.clicks);
  assert.equal(app.review.value, scenario.writes ? "done" : "pending");
  assert.equal(reads, scenario.reads);
  assert.deepEqual(result, { reason: "stale_intent", receipt: scenario.receipt,
    readback: null, observed: null, atTarget: null });
}

test("review admission requires a synchronous confirmation of the current intent", async () => {
  const unused = { describe() { assert.fail("unexpected discovery"); } };
  const result = await reviewWithReadback(unused, unused, new AbortController().signal, async () => false);
  assert.equal(result.reason, "stale_intent");
  assert.equal(result.receipt, "not_requested");
});

test("a pending intent check cannot authorize a synchronous review commit", async t => {
  const app = fixture("success", undefined, { isCurrent: async () => false });
  t.after(() => app.close());
  const result = await app.session.submit("task complete_review");
  assert.deepEqual(app.counts(), { invocations: 1, writes: 0 });
  assert.equal(app.review.value, "pending");
  assert.equal(result.status, "failed");
});

test("constructed board tasks discover, complete, self-disable and verify through ordinary Rust sessions", async () => {
  const app = fixture();
  const workflow = new AgentWorkflowSession({ host: app.host, provider: { async plan({ catalog }) {
    return prepareSemanticWorkflow(catalog, [
      { task: "read_review", arguments: {} },
      { task: "complete_review", arguments: {}, requires: { fromStep: 0, format: "string", equals: "pending" } },
      { task: "read_review", arguments: {} },
    ]);
  } } });
  try {
    const outcome = await workflow.submit("read, complete and verify review");
    assert.equal(outcome.status, "verified", outcome.error);
    assert.deepEqual(outcome.steps.map((step) => parsed(step).effects), [2, 4, 2]);
    assert.deepEqual(outcome.steps.map((step) => parsed(step).result.value), ["pending", true, "done"]);
    assert.equal(outcome.requirements[0].satisfied, true);
    assert.deepEqual(app.counts(), { invocations: 1, writes: 1 });
    assert.equal(app.review.enabled, false);
    assert.equal(app.note.value, "");
    const repeated = await app.session.submit("task complete_review");
    assert.equal(repeated.status, "failed", "the same shared provider cannot repeat a disabled completion");
    assert.deepEqual(app.counts(), { invocations: 1, writes: 1 });
  } finally { workflow.cancel(); app.close(); }
});

for (const mode of ["missing", "wrong_role", "disabled", "stale"]) {
  test(`constructed click refuses ${mode} controls before the real application mutates`, async () => {
    const app = fixture(mode);
    try {
      const outcome = await app.session.submit("task complete_review");
      assert.equal(outcome.status, "failed");
      assert.deepEqual(app.counts(), { invocations: 0, writes: 0 });
      assert.equal(app.review.value, "pending");
      assert.equal(app.note.value, "");
      if (mode === "stale") assert.ok(app.requests.includes("gui.click"), "the stale revision reaches the actual Bridge fence");
      else assert.ok(!app.requests.includes("gui.click"), "discovery or source guards stop before dispatching a click");
    } finally { app.close(); }
  });
}

for (const cachedFields of [false, true]) {
  test(`a Promise from a control reader stops the worker click ${cachedFields ? "with" : "without"} cached fields`, async () => {
    const late = Promise.withResolvers();
    const app = fixture("success", (review) => cachedFields ? Object.assign(late.promise, review) : late.promise);
    try {
      const written = await app.session.submit("task write_locked_note:Keep this note");
      assert.equal(written.status, "verified", written.error);
      const outcome = await app.session.submit("task complete_review");
      assert.equal(outcome.status, "failed");
      assert.equal(app.requests.at(-1), "gui.click");
      assert.deepEqual(app.counts(), { invocations: 0, writes: 1 });

      late.reject(new Error("old review observation failed"));
      await new Promise((resolve) => setImmediate(resolve));
      const current = await app.session.submit("task read_review");
      assert.equal(current.status, "verified", current.error);
      assert.equal(parsed(current).result.value, "pending");
      assert.equal(app.note.value, "Keep this note");
      assert.deepEqual(app.counts(), { invocations: 0, writes: 1 });
    } finally { app.close(); }
  });
}

for (const mode of ["wrong_value", "wrong_count"]) {
  test(`constructed click does not infer business success from acknowledgement: ${mode}`, async () => {
    const app = fixture(mode);
    try {
      const outcome = await app.session.submit("task complete_review");
      assert.equal(outcome.status, "failed");
      assert.equal(outcome.error, "application_verification_failed");
      assert.equal(outcome.possiblePartialEffects, true);
      assert.equal(parsed(outcome).result.value, true, "the compiled program completed normally");
      assert.equal(parsed(outcome).effects, 4);
      assert.deepEqual(app.counts(), { invocations: 1, writes: 1 }, "the failing report never retries or rolls back the action");
      const read = await app.session.submit("task read_review");
      assert.equal(read.status, "verified", read.error);
      assert.equal(parsed(read).result.value, app.review.value);
    } finally { app.close(); }
  });
}

test("a worker click that opens an editor cannot commit again under its old role", async () => {
  const app = fixture("open_review_editor");
  try {
    const outcome = await app.session.submit("task complete_review");
    assert.deepEqual(app.counts(), { invocations: 1, writes: 1 });
    assert.equal(app.review.value, "awaiting confirmation");
    assert.equal(outcome.status, "failed");
    assert.equal(outcome.possiblePartialEffects, true);
    assert.equal(outcome.report, undefined);
    assert.equal(app.requests.at(-1), "gui.click");

    const read = await app.session.submit("task read_review");
    assert.equal(read.status, "verified", read.error);
    const report = parsed(read);
    assert.equal(report.result.value, "awaiting confirmation");
    const editor = report.objects_after.find((control) => control.identifier === "review");
    assert.equal(editor.role, "text_field");
    assert.equal(editor.clicks, 1);
    assert.deepEqual(app.counts(), { invocations: 1, writes: 1 });
  } finally { app.close(); }
});

test("a false acknowledgement from the real gateway cannot hide the already completed action", async () => {
  const app = fixture("false_ack");
  try {
    const outcome = await app.session.submit("task complete_review");
    assert.equal(outcome.status, "failed");
    assert.equal(outcome.possiblePartialEffects, true);
    assert.equal(outcome.report, undefined, "the Rust gateway refuses the false acknowledgement before producing a terminal report");
    assert.deepEqual(app.counts(), { invocations: 1, writes: 1 });
    assert.equal(app.review.value, "done");
    assert.equal(app.requests.at(-1), "gui.click", "no post-action observation is dispatched after the rejected acknowledgement");
  } finally { app.close(); }
});

test("constructed text submission permits its own verified readonly and disabled transition", async () => {
  const app = fixture();
  try {
    const text = 'One-time "note" ✓';
    const outcome = await app.session.submit(`task write_locked_note:${text}`);
    assert.equal(outcome.status, "verified", outcome.error);
    assert.equal(parsed(outcome).effects, 4);
    assert.deepEqual(parsed(outcome).result, { type: "string", value: text });
    assert.equal(app.note.value, text);
    assert.equal(app.note.enabled, false);
    assert.equal(app.note.editable, false);
    assert.equal(app.review.value, "pending");
    assert.deepEqual(app.counts(), { invocations: 0, writes: 1 });
  } finally { app.close(); }
});
