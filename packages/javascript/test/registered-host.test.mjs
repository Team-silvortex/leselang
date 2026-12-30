import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createDynamicRegisteredApplication, createRegisteredAgentHost, createRegisteredApplication, prepareSemanticCatalog } from "../dist/index.js";

const raw = await readFile(new URL("../../../fixtures/host-semantics/tauri-agent-semantics-v1.json", import.meta.url), "utf8");
const plan = prepareSemanticCatalog(raw).prepare("fill_and_save", { text: 'Independent "application" ✓' }).plan;
const signal = () => new AbortController().signal;
const tick = () => new Promise((resolve) => setImmediate(resolve));
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function evidence(text = plan.arguments.text, clicks = 0) {
  const row = (identifier, role, value, count, editable, title) => ({ identifier, role, value,
    clicks: count, editable, title, enabled: true });
  return {
    schema_version: 1, kind: "tauri_task_run", profile: "tauri.typescript",
    result: { type: "boolean", value: true }, effects: 9, fuel_remaining: 9000,
    native_before: [row("save", "button", "old", clicks, false, "Save"),
      row("other", "button", "", 0, false, "Other control"), row("input", "text_field", "old", 0, true, "Text to save")],
    native_after: [row("save", "button", text, clicks + 1, false, "Save"),
      row("other", "button", "", 0, false, "Other control"), row("input", "text_field", text, 0, true, "Text to save")],
  };
}

function fixture(options = {}) {
  const f = { starts: [], replies: [], cancellations: [], closures: [], descriptions: [],
    bridges: [], active: null, visible: evidence().native_before, hooks: {}, writes: 0,
    deferredReplies: [], deferReplies: false, mutation: null, bindingRevision: 0, bindingReads: 0 };
  const row = (id) => f.visible.find((entry) => entry.identifier === id);
  f.application = {
    observe() { f.hooks.observe?.(); return f.visible; },
    attach(bridge) {
      assert.equal(f.active, null);
      f.active = bridge;
      f.bridges.push(bridge);
      for (const id of ["save", "other", "input"]) {
        bridge.register(id, {
          read() { f.hooks.read?.(id); const { identifier: _, ...state } = row(id); return state; },
          async setText(text, context) {
            await (f.mutation?.promise ?? Promise.resolve());
            context.commit(() => { row(id).value = text; f.writes++; });
            f.hooks.afterAction?.(id);
          },
          async click(context) {
            f.hooks.beforeClick?.(id);
            await (f.mutation?.promise ?? Promise.resolve());
            context.commit(() => {
              row(id).clicks++;
              if (id === "save") row(id).value = row("input").value;
              f.writes++;
            });
            f.hooks.afterAction?.(id);
          },
        });
      }
      f.hooks.attach?.(bridge);
    },
    // Deliberately do not close here: the public host owns mutation fencing.
    detach(bridge) {
      if (f.active === bridge) f.active = null;
      f.hooks.detach?.(bridge);
    },
  };
  if (options.bindings) f.application.bindingRevision = () => {
    f.bindingReads++;
    return f.hooks.bindingRevision ? f.hooks.bindingRevision() : f.bindingRevision;
  };
  f.transport = {
    describe(abort) {
      f.descriptions.push(abort);
      return f.hooks.describe?.(abort) ?? Promise.resolve(options.catalog ?? raw);
    },
    execute(run, abort) {
      const pending = deferred();
      f.starts.push({ ...pending, run, signal: abort, serial: 0 });
      return pending.promise;
    },
    reply(reply) {
      f.replies.push(reply);
      f.hooks.reply?.(reply);
      if (f.deferReplies) {
        const pending = deferred(); f.deferredReplies.push(pending); return pending.promise;
      }
    },
    cancel(scope) { f.cancellations.push(scope); return f.hooks.cancel?.(scope); },
    close(endpoint) { f.closures.push(endpoint); return f.hooks.close?.(endpoint); },
  };
  f.host = createRegisteredAgentHost({
    window: "external-main", epoch: "page-1", application: options.application ?? f.application, transport: f.transport,
    observations: options.observations ?? { before: "native_before", after: "native_after" },
    ...(options.executionReports === undefined ? {} : { executionReports: options.executionReports }),
    onSource(source) { f.hooks.source?.(source); },
  });
  f.ready = () => f.host.describe(signal());
  f.request = (start, operation = "gui.list", arguments_ = {}) => ({
    transport_version: 1, ...start.run.scope, request_id: ++start.serial,
    budget_ms: 1000, operation, arguments: arguments_,
  });
  f.call = async (start, operation, arguments_ = {}) => {
    const request = f.request(start, operation, arguments_);
    start.run.onRequest(request);
    for (let turn = 0; turn < 20; turn++) {
      const reply = f.replies.find((item) => item.session === request.session && item.request_id === request.request_id);
      if (reply) return reply;
      await tick();
    }
    assert.fail("the explicit carrier did not receive its correlated reply");
  };
  return f;
}

async function complete(f, report = evidence(), runPlan = plan, abort = signal()) {
  const pending = f.host.execute(runPlan, abort);
  const start = f.starts.at(-1);
  assert.ok(start, "the admitted task reaches the application-owned carrier");
  f.visible = structuredClone(report.native_after ?? report.objects_after);
  const wire = JSON.stringify(report);
  start.resolve(wire);
  assert.equal(await pending, wire);
  return wire;
}

test("repeated catalog discovery observes changed tasks and clears admission after a failed description", async () => {
  const f = fixture();
  try {
    await f.ready();
    await f.ready();
    const updated = raw.replace('"id":"fill_and_save"', '"id":"renamed_task"');
    assert.notEqual(updated, raw);
    f.hooks.describe = () => updated;
    assert.equal(await f.ready(), updated);
    await assert.rejects(f.host.execute(plan, signal()), /undeclared task/);
    f.hooks.describe = () => "{}";
    await assert.rejects(f.ready(), /invalid_semantics/);
    await assert.rejects(f.host.execute(plan, signal()), /registered_catalog_unavailable/);
    assert.equal(f.descriptions.length, 4);
    assert.equal(f.starts.length, 0);
  } finally { f.host.close(); }
});

test("rediscovery retires unverified evidence even for an identical catalog or failed refresh", async () => {
  for (const fails of [false, true]) {
    const f = fixture();
    try {
      const catalog = await f.ready();
      const wire = await complete(f);
      if (fails) {
        f.hooks.describe = () => "{}";
        await assert.rejects(f.ready(), /invalid_semantics/);
      } else assert.equal(await f.ready(), catalog);
      assert.equal(f.host.verifyDetailed(wire, plan, signal()).diagnostic.code, "completion_unavailable");
      assert.equal(f.starts.length, 1);
      assert.equal(f.writes, 0);
    } finally { f.host.close(); }
  }
});

test("public host configuration rejects malformed endpoints, evidence fields and incomplete adapters", () => {
  const valid = () => ({
    window: "external-main", epoch: "fresh-page",
    observations: { before: "native_before", after: "native_after" },
    application: { attach() {}, detach() {}, observe() { return []; } },
    transport: { async describe() { return raw; }, async execute() { return "{}"; }, reply() {}, cancel() {}, close() {} },
  });
  for (const field of ["window", "epoch"]) {
    for (const value of [undefined, null, 42, "", "two words", "path/name", "x".repeat(65), "\ud800"]) {
      const options = valid(); options[field] = value;
      assert.throws(() => createRegisteredAgentHost(options), `${field}: ${String(value)}`);
    }
  }
  for (const observations of [undefined, null, {}, { before: "before" }, { after: "after" },
    { before: "same", after: "same" }, { before: "", after: "after" },
    { before: "nested.before", after: "after" }, { before: "before", after: "after-field" },
    { before: "before", after: "a".repeat(65) }, { before: 42, after: "after" }]) {
    assert.throws(() => createRegisteredAgentHost({ ...valid(), observations }));
  }
  for (const [owner, methods] of [["application", ["attach", "detach", "observe"]],
    ["transport", ["describe", "execute", "reply", "cancel", "close"]]]) {
    for (const method of methods) {
      const options = valid(); delete options[owner][method];
      assert.throws(() => createRegisteredAgentHost(options), `${owner}.${method}`);
    }
    const options = valid(); options[owner] = null;
    assert.throws(() => createRegisteredAgentHost(options), owner);
  }
  for (const bindingRevision of [null, 0, "0", {}, []]) {
    const options = valid(); options.application.bindingRevision = bindingRevision;
    assert.throws(() => createRegisteredAgentHost(options), /invalid_registered_host_options/);
  }
  for (const executionReports of [null, 0, true, "", "v2", {}, []]) {
    assert.throws(() => createRegisteredAgentHost({ ...valid(), executionReports }), /invalid_registered_host_options/);
  }
  assert.throws(() => createRegisteredAgentHost({ ...valid(), onSource: "not a callback" }));
  assert.throws(() => createRegisteredAgentHost(null));
});

test("the public host routes real Promise adapters and verifies captured and fresh observations", async () => {
  const f = fixture(); await f.ready();
  const before = structuredClone(f.visible);
  const pending = f.host.execute(plan, signal());
  const start = f.starts[0];
  assert.equal(start.run.source, plan.source);
  assert.equal(start.run.task, plan.task);
  assert.deepEqual(start.run.arguments, plan.arguments);
  assert.deepEqual({ window: start.run.scope.window, epoch: start.run.scope.epoch },
    { window: "external-main", epoch: "page-1" });
  // This is an explicit protocol fixture, not a JavaScript language evaluator.
  assert.equal((await f.call(start, "gui.list")).status, "ok");
  const input = (await f.call(start, "gui.find", { name: "input" })).value;
  const inputBefore = (await f.call(start, "gui.observe", { target: input })).value;
  assert.equal((await f.call(start, "gui.set_text", { target: input,
    expected_revision: inputBefore.revision, text: plan.arguments.text })).status, "ok");
  assert.equal((await f.call(start, "gui.observe", { target: input })).value.value, plan.arguments.text);
  const save = (await f.call(start, "gui.find", { name: "save" })).value;
  const saveBefore = (await f.call(start, "gui.observe", { target: save })).value;
  assert.equal((await f.call(start, "gui.click", { target: save, expected_revision: saveBefore.revision })).status, "ok");
  assert.equal((await f.call(start, "gui.observe", { target: save })).value.clicks, 1);
  const report = { ...evidence(), native_before: before, native_after: structuredClone(f.visible) };
  start.resolve(JSON.stringify(report));
  const wire = await pending;
  assert.equal(f.writes, 2);
  assert.equal(f.active, null);
  assert.equal(f.replies.length, 9);
  f.visible.reverse();
  assert.equal(await f.host.verify(wire, plan, signal()), true, "observation order is not identity");
  assert.equal(await f.host.verify(wire, plan, signal()), false, "completion evidence is single-use");
  const next = f.host.execute(plan, signal());
  assert.notEqual(f.starts[1].run.scope.session, start.run.scope.session);
  f.starts[1].resolve("{}"); await next;
});

test("the trusted host chooses report fields without depending on Tauri names", async () => {
  const renamed = raw.replaceAll('"native_before"', '"objects_before"').replaceAll('"native_after"', '"objects_after"');
  const f = fixture({ catalog: renamed, observations: { before: "objects_before", after: "objects_after" } });
  await f.ready();
  const { native_before, native_after, ...rest } = evidence();
  const report = { ...rest, objects_before: native_before, objects_after: native_after };
  const wire = await complete(f, report);
  assert.equal(await f.host.verify(wire, plan, signal()), true);
});

test("executeVerified binds the original report to its run before queued work can consume it", async () => {
  const f = fixture();
  await f.ready();
  const report = evidence();
  const wire = JSON.stringify(report, null, 2);
  let competingCheck;
  f.hooks.detach = () => queueMicrotask(() => {
    competingCheck = f.host.verifyDetailed(wire, plan, signal());
    f.visible[0].title = "Edited after completion";
  });
  const submitted = structuredClone(plan);
  const pending = f.host.executeVerified(submitted, signal());
  const start = f.starts[0];
  submitted.arguments.text = "Next submission";
  f.visible = structuredClone(report.native_after);
  start.resolve(wire);
  const result = await pending;
  assert.deepEqual(result, { scope: start.run.scope, report: wire, verification: { verified: true } });
  assert.ok(Object.isFrozen(result));
  assert.ok(Object.isFrozen(result.scope));
  assert.ok(Object.isFrozen(result.verification));
  assert.deepEqual(competingCheck, { verified: false, diagnostic: { code: "completion_unavailable" } });
  assert.equal(f.host.verify(wire, plan, signal()), false);
});

test("executeVerified retains a partial edit and the original failure diagnosis", async () => {
  const f = fixture({ executionReports: "v1" });
  await f.ready();
  const pending = f.host.executeVerified(plan, signal()), start = f.starts[0];
  const { value: target } = await f.call(start, "gui.find", { name: "input" });
  const { value: observed } = await f.call(start, "gui.observe", { target });
  assert.equal((await f.call(start, "gui.set_text", { target, expected_revision: observed.revision,
    text: plan.arguments.text })).status, "ok");
  const wire = JSON.stringify(failedExecution());
  start.resolve(wire);
  assert.deepEqual(await pending, { scope: start.run.scope, report: wire,
    verification: { verified: false, diagnostic: { code: "execution_object_unavailable" } } });
  assert.equal(f.writes, 1);
  assert.equal(f.visible.find(row => row.identifier === "input").value, plan.arguments.text);
  assert.equal(f.visible.find(row => row.identifier === "save").clicks, 0);
});

test("executeVerified checks current observations and the lifetime of its own Bridge", async () => {
  for (const change of ["application edit", "cancel"]) {
    const f = fixture();
    await f.ready();
    const pending = f.host.executeVerified(plan, signal()), start = f.starts[0];
    const report = evidence();
    f.visible = structuredClone(report.native_after);
    if (change === "application edit") f.visible[0].title = "Changed by application";
    else f.active.cancel(start.run.scope.session);
    const wire = JSON.stringify(report);
    start.resolve(wire);
    const result = await pending;
    assert.equal(result.report, wire);
    assert.deepEqual(result.verification, { verified: false, diagnostic: {
      code: change === "application edit" ? "after_observation_mismatch" : "verification_interrupted",
    } });
  }
});

test("executeVerified retains bounded report text for diagnosis and omits inadmissible payloads", async () => {
  const f = fixture();
  await f.ready();
  const limit = 128 * 1024;
  const full = "界".repeat(43_690) + "ab";
  const malformed = "x".repeat(limit - 3) + "\ud800";
  for (const [raw, retained] of [["{incomplete", "{incomplete"], [{ unexpected: "contents" }, null],
    [full, full], [full + "x", null], [malformed, malformed], [malformed + "x", null],
    ["界".repeat(43_691), null], ["x".repeat(limit + 1), null]]) {
    const pending = f.host.executeVerified(plan, signal());
    f.starts.at(-1).resolve(raw);
    const result = await pending;
    assert.equal(result.report, retained);
    assert.deepEqual(result.verification, { verified: false, diagnostic: { code: "invalid_report" } });
  }
  assert.equal(f.writes, 0);
  f.host.close();
});

test("retaining a short report does not allocate an encoded copy before verification", async (t) => {
  const f = fixture();
  await f.ready();
  const report = evidence();
  const wire = JSON.stringify(report);
  const encode = TextEncoder.prototype.encode;
  let copies = 0;
  t.mock.method(TextEncoder.prototype, "encode", function (value) {
    if (value === wire) copies++;
    return encode.call(this, value);
  });
  try {
    assert.equal(await complete(f, report), wire);
    assert.equal(copies, 0);
    assert.deepEqual(f.host.verifyDetailed(wire, plan, signal()), { verified: true });
    assert.equal(f.starts.length, 1);
  } finally { f.host.close(); }
});

test("executeVerified propagates a teardown error without publishing a completion", async () => {
  const f = fixture();
  await f.ready();
  const failure = new Error("detach failed");
  f.hooks.detach = () => { throw failure; };
  const pending = f.host.executeVerified(plan, signal());
  const wire = JSON.stringify(evidence());
  f.starts[0].resolve(wire);
  await assert.rejects(pending, error => error === failure);
  assert.equal(f.host.verify(wire, plan, signal()), false);
});

test("detach failure preserves the original error before and after an application write", async () => {
  for (const method of ["execute", "executeVerified"]) {
    for (const phase of ["attach", "source", "transport"]) {
      const f = fixture();
      await f.ready();
      const first = new Error(phase + " failed");
      let detaches = 0;
      f.hooks.detach = () => { detaches++; throw new Error("detach failed second"); };
      if (phase !== "transport") f.hooks[phase] = () => { throw first; };
      const pending = f.host[method](plan, signal());
      if (phase === "transport") {
        const start = f.starts[0];
        const reply = await f.call(start, "gui.click", { target: { name: "save", generation: 1 }, expected_revision: 0 });
        assert.equal(reply.status, "ok");
        start.reject(first);
      }
      await assert.rejects(pending, error => error === first);
      assert.equal(detaches, 1);
      assert.equal(f.bridges[0].closed, true);
      assert.equal(f.active, null);
      assert.equal(f.host.verifyDetailed("{}", plan, signal()).diagnostic.code, "completion_unavailable");
      await f.ready();
      const writes = phase === "transport" ? 1 : 0;
      assert.equal(f.starts.length, writes);
      assert.equal(f.writes, writes);
      assert.equal(f.visible.find(row => row.identifier === "save").clicks, writes);
      f.host.close();
    }
  }
});

for (const register of [createRegisteredApplication, createDynamicRegisteredApplication]) {
  test(`${register.name} captures one canonical snapshot per independent host read`, async (t) => {
    const report = evidence();
    const wire = JSON.stringify(report);
    let visible = report.native_before, reads = 0, serializations = 0;
    const app = register(Object.fromEntries(visible.map(({ identifier }, index) =>
      [identifier, { read() { reads++; const { identifier: _, ...state } = visible[index]; return state; } }])));
    const f = fixture({ application: app });
    await f.ready();
    const stringify = JSON.stringify;
    t.mock.method(JSON, "stringify", (value, ...options) => {
      if (Array.isArray(value) && value.length === 3 && value[0]?.identifier) serializations++;
      return stringify(value, ...options);
    });
    try {
      const pending = f.host.executeVerified(plan, signal());
      visible = report.native_after;
      f.starts[0].resolve(wire);
      assert.deepEqual((await pending).verification, { verified: true });
      assert.equal(reads, 9, "each control was read before, at attachment and at verification");
      assert.equal(serializations, 4, "two report snapshots and two application snapshots");
      const guard = f.host.captureWorkflowGuard([plan.task]);
      visible = report.native_before;
      assert.equal(guard(), false);
      assert.equal(reads, 15);
      assert.equal(serializations, 6);
    } finally { f.host.close(); }
  });
}

test("a direct snapshot keeps the public reader's limits and detects same-value replacement", () => {
  const row = Object.assign(Object.create(null), { role: "界".repeat(21) + "x", title: "Save",
    value: "", enabled: true, editable: false, clicks: -0 });
  const app = createDynamicRegisteredApplication({ save: { read: () => row } });
  const f = fixture({ application: app });
  const capture = () => f.host.captureWorkflowGuard([plan.task]);
  try {
    const guard = capture();
    assert.equal(app.observe()[0].clicks, 0);
    row.clicks = 0;
    assert.equal(guard(), true);
    app.replace("save", { read: () => row });
    assert.equal(guard(), false);
    row.role += "x";
    assert.throws(capture, /invalid_application_observation/);
    assert.throws(() => app.observe(), /invalid_application_observation/);
    let accesses = 0;
    Object.defineProperty(row, "role", { enumerable: true, get() { accesses++; return "button"; } });
    assert.throws(capture, /invalid_application_evidence/);
    assert.equal(accesses, 0);
    assert.equal(f.starts.length, 0);
  } finally { f.host.close(); }
});

test("a custom readback around registered controls still owns the final observation", async () => {
  const report = evidence();
  let visible = report.native_before, reads = 0;
  const app = createRegisteredApplication(Object.fromEntries(visible.map(({ identifier }, index) =>
    [identifier, { read() { const { identifier: _, ...state } = visible[index]; return state; } }])));
  const f = fixture({ application: { ...app, observe() {
    const rows = app.observe();
    if (++reads === 2) rows[0].value = "unsaved in model";
    return rows;
  } } });
  try {
    await f.ready();
    const pending = f.host.executeVerified(plan, signal());
    visible = report.native_after;
    f.starts[0].resolve(JSON.stringify(report));
    assert.equal((await pending).verification.diagnostic.code, "after_observation_mismatch");
    assert.equal(reads, 2);
    assert.equal(f.starts.length, 1);
  } finally { f.host.close(); }
});

test("successful completion decodes the wire report at most once and reads the application twice", async (t) => {
  const f = fixture();
  await f.ready();
  const marker = "unique\treport-only metadata";
  const markerToken = JSON.stringify(marker);
  const parse = JSON.parse;
  let markerReads = 0, applicationReads = 0;
  // Escaped strings go through JSON.parse. Count a token found only in the report.
  t.mock.method(JSON, "parse", (...args) => {
    if (args[0] === markerToken) markerReads++;
    return parse(...args);
  });
  f.hooks.observe = () => { applicationReads++; };
  try {
    const wire = await complete(f, { ...evidence(), note: marker });
    assert.equal(applicationReads, 1);
    assert.deepEqual(f.host.verifyDetailed(wire, plan, signal()), { verified: true });
    assert.equal(applicationReads, 2);
    assert.ok(markerReads <= 1, `decoded a report-only token ${markerReads} times`);
  } finally { f.host.close(); }
});

for (const field of ["captured", "current"]) {
  test(`registered observation counts require u32 integer tokens in ${field}`, async () => {
    const f = fixture({ observations: { before: "captured", after: "current" } });
    await f.ready();
    for (const [token, count, valid] of [
      ["0", 0, true], ["4294967295", 0xffff_ffff, true],
      ["0.0", 0, false], ["-0", 0, false], ["1e-400", 0, false],
      ["4294967295.0000001", 0xffff_ffff, false], ["4294967296", 0, false],
    ]) {
      const report = evidence();
      report.captured = structuredClone(report.native_before);
      report.current = structuredClone(report.native_after);
      report.captured[0].clicks = report.current[0].clicks = count;
      report.metrics = { clicks: 0.5 }; // Application-defined data outside the configured inventories.
      f.visible = structuredClone(report.captured);
      const run = f.host.execute(plan, signal());
      f.visible = structuredClone(report.current);
      report[field][0].clicks = JSON.rawJSON(token);
      const wire = JSON.stringify(report);
      f.starts.at(-1).resolve(wire);
      assert.equal(await run, wire);
      assert.deepEqual(f.host.verifyDetailed(wire, plan, signal()), valid
        ? { verified: true } : { verified: false, diagnostic: { code: "observation_invalid" } }, token);
    }
  });
}

test("source admission rejects provider changes before attaching controls or executing", async () => {
  const f = fixture(); await f.ready();
  for (const candidate of [
    { ...plan, source: "fn main(text: string) = true" },
    { ...plan, task: "undeclared" },
    { ...plan, arguments: { text: "valid", extra: "not declared" } },
    { summary: plan.summary, source: plan.source, arguments: plan.arguments },
  ]) await assert.rejects(f.host.execute(candidate, signal()));
  assert.equal(f.bridges.length, 0);
  assert.equal(f.starts.length, 0);
});

test("direct execution owns plan data without invoking top-level or argument getters", async () => {
  const f = fixture(); await f.ready();
  let reads = 0;
  for (const field of ["summary", "task", "source", "arguments", "argument_text"]) {
    const candidate = { ...plan, arguments: { ...plan.arguments } };
    const target = field === "argument_text" ? candidate.arguments : candidate;
    const key = field === "argument_text" ? "text" : field;
    const value = target[key];
    Object.defineProperty(target, key, { enumerable: true, get() { reads++; return value; } });
    await assert.rejects(f.host.execute(candidate, signal()), field);
  }
  assert.equal(reads, 0);
  assert.equal(f.starts.length, 0);
  assert.equal(f.bridges.length, 0);
});

test("reports must match both captured initial state and actual current state", async () => {
  for (const fault of ["invented_initial", "changed_current", "different_report", "different_plan", "unrelated_effect", "object_report", "duplicate_json"]) {
    const f = fixture(); await f.ready();
    const report = evidence();
    const pending = f.host.execute(plan, signal());
    if (fault === "invented_initial") report.native_before.find((row) => row.identifier === "input").value = "invented";
    if (fault === "unrelated_effect") report.native_after.find((row) => row.identifier === "other").clicks++;
    f.visible = structuredClone(report.native_after);
    let wire = JSON.stringify(report);
    if (fault === "duplicate_json") wire = wire.replace('"schema_version":1', '"schema_version":1,"schema_version":1');
    f.starts[0].resolve(fault === "object_report" ? report : wire); await pending;
    if (fault === "changed_current") f.visible[0].value = "manual change after execution";
    if (fault === "different_report") wire += " ";
    const candidate = fault === "different_plan" ? { ...plan, arguments: { text: "another value" } } : plan;
    assert.equal(await f.host.verify(fault === "object_report" ? report : wire, candidate, signal()), false, fault);
  }
});

test("invalid observations are refused without invoking accessors or starting transport", async () => {
  for (const fault of ["getter", "duplicate", "extra", "count", "hole"]) {
    const f = fixture(); await f.ready();
    let getterCalls = 0;
    if (fault === "getter") Object.defineProperty(f.visible[0], "value", { enumerable: true,
      get() { getterCalls++; throw new Error("must never read this accessor"); } });
    if (fault === "duplicate") f.visible.push(structuredClone(f.visible[0]));
    if (fault === "extra") f.visible[0].extra = true;
    if (fault === "count") f.visible[0].clicks = 0x1_0000_0000;
    if (fault === "hole") delete f.visible[0];
    await assert.rejects(f.host.execute(plan, signal()));
    assert.equal(getterCalls, 0);
    assert.equal(f.starts.length, 0);
    assert.equal(f.bridges.length, 0);
  }
});

test("description owns the slot until settlement and a closed description cannot publish a catalog", async () => {
  for (const close of [false, true]) {
    const f = fixture(), description = deferred();
    f.hooks.describe = () => description.promise;
    const pending = f.ready();
    await assert.rejects(f.ready());
    await assert.rejects(f.host.execute(plan, signal()));
    assert.equal(f.descriptions.length, 1);
    if (close) f.host.close();
    description.resolve(raw);
    if (close) {
      await assert.rejects(pending);
      await assert.rejects(f.host.execute(plan, signal()));
      assert.equal(f.starts.length, 0);
    } else {
      await pending;
      const execution = f.host.execute(plan, signal());
      await assert.rejects(f.ready());
      f.starts[0].resolve("{}"); await execution;
    }
  }
});

test("passing an AbortController instead of its signal leaves the registered host usable", async (t) => {
  for (const method of ["describe", "execute", "executeVerified"]) {
    await t.test(method, async () => {
      const f = fixture();
      try {
        await f.ready();
        const controller = new AbortController();
        const args = method === "describe" ? [controller] : [plan, controller];
        await assert.rejects(f.host[method](...args));
        assert.equal(f.descriptions.length, 1);
        assert.equal(f.starts.length, 0);
        assert.equal(f.writes, 0);

        assert.equal(await f.host.describe(controller.signal), raw);
        const wire = await complete(f, evidence(), plan, controller.signal);
        assert.equal(f.host.verify(wire, plan, controller.signal), true);
      } finally { f.host.close(); }
    });
  }
});

test("abort listener failures release the slot and preserve the first error and committed edits", async (t) => {
  for (const method of ["describe", "execute"]) {
    for (const failure of ["subscribe", "unsubscribe", "transport and unsubscribe"]) {
      await t.test(`${method}: ${failure}`, async () => {
        const f = fixture(), controller = new AbortController(), external = controller.signal;
        const subscribeError = new Error("subscription failed");
        const removeError = new Error("unsubscription failed");
        const transportError = new Error("transport failed");
        const subscribe = external.addEventListener.bind(external);
        let removals = 0;
        external.addEventListener = (...args) => {
          subscribe(...args);
          if (failure === "subscribe") throw subscribeError;
        };
        external.removeEventListener = () => { removals++; throw removeError; };
        try {
          await f.ready();
          if (failure === "transport and unsubscribe") f.hooks.describe = () => { throw transportError; };
          const pending = method === "describe" ? f.host.describe(external) : f.host.execute(plan, external);
          const entered = failure !== "subscribe";
          const edited = method === "execute" && entered;
          if (edited) {
            const start = f.starts[0];
            const reply = await f.call(start, "gui.click", { target: { name: "save", generation: 1 }, expected_revision: 0 });
            assert.equal(reply.status, "ok");
            if (failure === "transport and unsubscribe") start.reject(transportError);
            else start.resolve("{}");
          }
          const expected = !entered ? subscribeError : failure === "unsubscribe" ? removeError : transportError;
          await assert.rejects(pending, (error) => error === expected);
          assert.equal(removals, 1);
          assert.equal(f.descriptions.length, method === "describe" && entered ? 2 : 1);
          assert.equal(f.starts.length, edited ? 1 : 0);
          assert.equal(f.writes, edited ? 1 : 0);
          assert.equal(f.visible.find(row => row.identifier === "save").clicks, f.writes);
          assert.equal(f.active, null);
          assert.ok(f.bridges.every(bridge => bridge.closed));
          controller.abort();
          assert.equal(f.cancellations.length, 0, "the external signal cannot cancel a settled run");
          if (method === "describe") {
            await assert.rejects(f.host.execute(plan, signal()), /registered_catalog_unavailable/);
          } else {
            assert.equal(f.host.verifyDetailed("{}", plan, signal()).diagnostic.code, "completion_unavailable");
          }
          f.hooks.describe = undefined;
          assert.equal(await f.ready(), raw);
        } finally { f.host.close(); }
      });
    }
  }
});

test("aborting a pending description forwards cancellation but keeps the slot until it settles", async () => {
  const f = fixture(), description = deferred();
  f.hooks.describe = () => description.promise;
  const controller = new AbortController();
  const pending = f.host.describe(controller.signal);
  assert.equal(f.descriptions.length, 1);
  assert.equal(f.descriptions[0].aborted, false);
  controller.abort();
  assert.equal(f.descriptions[0].aborted, true, "the carrier receives a live cancellation signal");
  await assert.rejects(f.ready());
  await assert.rejects(f.host.execute(plan, signal()));
  assert.equal(f.descriptions.length, 1, "cancellation does not release an unsettled description");
  description.resolve(raw);
  await assert.rejects(pending);
  await assert.rejects(f.host.execute(plan, signal()), "the late catalog was not installed");
  f.hooks.describe = undefined;
  await f.ready();
  const execution = f.host.execute(plan, signal());
  assert.equal(f.starts.length, 1);
  f.starts[0].resolve("{}"); await execution;

  const untouched = fixture(), preaborted = new AbortController();
  preaborted.abort();
  await assert.rejects(untouched.host.describe(preaborted.signal));
  assert.equal(untouched.descriptions.length, 0);
});

test("abort or close inside observation, attach or source callbacks never starts the carrier", async () => {
  for (const callback of ["observe", "attach", "source"]) {
    for (const mode of ["abort", "close"]) {
      const f = fixture(); await f.ready();
      const controller = new AbortController();
      f.hooks[callback] = () => mode === "abort" ? controller.abort() : f.host.close();
      await assert.rejects(f.host.execute(plan, controller.signal), `${callback}: ${mode}`);
      assert.equal(f.starts.length, 0, `${callback}: ${mode}`);
      assert.equal(f.active, null);
      for (const bridge of f.bridges) {
        assert.equal((await bridge.handle({ transport_version: 1, ...bridge.scope, request_id: 1,
          budget_ms: 1000, operation: "gui.list", arguments: {} })).status, "rejected");
      }
    }
  }
});

test("an application that closes its Bridge during attachment never starts the carrier", async () => {
  const f = fixture(); await f.ready();
  f.hooks.attach = (bridge) => bridge.close();
  const run = f.host.execute(plan, signal());
  f.starts[0]?.resolve("{}");
  await assert.rejects(run, /registered_host_cancelled/);
  assert.equal(f.starts.length, 0);
  assert.equal(f.writes, 0);
  assert.equal(f.active, null);
});

test("a Bridge cancelled after the final reply cannot verify its run or cancel the next one", async () => {
  const f = fixture(); await f.ready();
  let previousSession;
  for (const cancelCurrent of [true, false]) {
    const before = structuredClone(f.visible);
    const run = f.host.execute(plan, signal());
    const start = f.starts.at(-1);
    for (const [name, operation] of [["input", "gui.set_text"], ["save", "gui.click"]]) {
      const { value: target } = await f.call(start, "gui.find", { name });
      const { value: state } = await f.call(start, "gui.observe", { target });
      const args = { target, expected_revision: state.revision };
      if (operation === "gui.set_text") args.text = plan.arguments.text;
      assert.equal((await f.call(start, operation, args)).status, "ok");
    }
    f.active.cancel(cancelCurrent ? start.run.scope.session : previousSession);
    const report = JSON.stringify({ ...evidence(), native_before: before, native_after: structuredClone(f.visible) });
    start.resolve(report);
    assert.equal(await run, report);
    assert.deepEqual(f.host.verifyDetailed(report, plan, signal()), cancelCurrent
      ? { verified: false, diagnostic: { code: "verification_interrupted" } } : { verified: true });
    assert.equal(f.writes, cancelCurrent ? 2 : 4);
    assert.equal(f.visible.find(row => row.identifier === "save").clicks, cancelCurrent ? 1 : 2);
    previousSession = start.run.scope.session;
  }
});

test("synchronous callback reentry cannot overlap the captured application operation", async () => {
  for (const callback of ["observe", "attach", "source"]) {
    const f = fixture(); await f.ready();
    let reentered;
    f.hooks[callback] = () => {
      f.hooks[callback] = undefined;
      reentered = assert.rejects(f.host.execute(plan, signal()));
    };
    const pending = f.host.execute(plan, signal());
    await reentered;
    assert.equal(f.starts.length, 1, callback);
    f.starts[0].resolve("{}"); await pending;
  }
});

test("partial attachment failure retires the bridge and never calls the carrier", async () => {
  const f = fixture(); await f.ready();
  f.hooks.attach = () => { throw new Error("partial attachment"); };
  await assert.rejects(f.host.execute(plan, signal()), /partial attachment/);
  assert.equal(f.starts.length, 0);
  assert.equal(f.active, null);
  const bridge = f.bridges[0];
  assert.equal((await bridge.handle({ transport_version: 1, ...bridge.scope, request_id: 1,
    budget_ms: 1000, operation: "gui.list", arguments: {} })).status, "rejected");
  f.hooks.attach = undefined;
  const next = f.host.execute(plan, signal());
  f.starts[0].resolve("{}"); await next;
});

test("asynchronous connection callbacks cannot publish evidence and a fresh submission can recover", async () => {
  for (const method of ["attach", "detach", "observe", "bindingRevision"]) {
    const f = fixture({ bindings: true });
    await f.ready();
    const delayed = deferred();
    const target = method === "bindingRevision" ? f.hooks : f.application;
    const previous = target[method];
    target[method] = function (...args) {
      previous?.apply(this, args);
      return delayed.promise;
    };
    const wire = JSON.stringify(evidence());
    try {
      const execution = f.host.execute(plan, signal());
      if (f.starts.length) {
        f.visible = evidence().native_after;
        f.starts[0].resolve(wire);
      }
      const expected = { attach: /async_registered_application_callback/, detach: /async_registered_application_callback/,
        observe: /invalid_application_evidence/, bindingRevision: /invalid_registered_binding_revision/ };
      await assert.rejects(execution, expected[method]);
      assert.equal(f.starts.length, method === "detach" ? 1 : 0);
      assert.equal(f.active, null);
      assert.ok(f.bridges.every(bridge => bridge.closed));
      assert.equal(f.host.verifyDetailed(wire, plan, signal()).diagnostic.code, "completion_unavailable");

      target[method] = previous;
      f.visible = evidence().native_before;
      const next = f.host.execute(plan, signal());
      const current = f.starts.at(-1);
      delayed.reject(new Error("retired application callback failed"));
      await tick();
      assert.equal(current.signal.aborted, false);
      assert.equal((await f.call(current, "gui.list")).status, "ok");
      f.visible = evidence().native_after;
      current.resolve(wire);
      assert.equal(await next, wire);
      assert.equal(f.host.verify(wire, plan, signal()), true);
    } finally { delayed.resolve(); f.host.close(); }
  }
});

test("cancellation fences pending mutations despite transport errors and stays busy until settlement", async () => {
  for (const mode of ["throw", "reject"]) {
    const f = fixture(); await f.ready();
    f.mutation = deferred();
    f.hooks.cancel = () => {
      if (mode === "throw") throw new Error("cancel transport threw");
      return Promise.reject(new Error("cancel transport rejected"));
    };
    const controller = new AbortController();
    const pending = f.host.execute(plan, controller.signal);
    const start = f.starts[0];
    start.run.onRequest(f.request(start, "gui.click", {
      target: { name: "save", generation: 1 }, expected_revision: 0,
    }));
    await tick();
    controller.abort();
    f.mutation.resolve();
    await tick();
    assert.equal(f.writes, 0);
    assert.equal(f.active, null);
    assert.equal(f.replies[0].status, "uncertain");
    await assert.rejects(f.host.execute(plan, signal()));
    await assert.rejects(f.ready());
    start.resolve(JSON.stringify(evidence()));
    await Promise.allSettled([pending]);
    assert.equal(await f.host.verify(JSON.stringify(evidence()), plan, signal()), false);
    const next = f.host.execute(plan, signal());
    assert.notEqual(f.starts[1].run.scope.session, start.run.scope.session);
    f.starts[1].resolve("{}"); await next;
    assert.equal(f.cancellations.length, 1);
  }
});

test("a late reply failure and requests from the old run cannot retire the next run", async () => {
  const f = fixture(); await f.ready();
  f.deferReplies = true;
  const first = f.host.execute(plan, signal());
  const old = f.starts[0];
  await f.call(old, "gui.list");
  old.resolve("{}"); await first;
  const second = f.host.execute(plan, signal());
  const current = f.starts[1], bridge = f.active;
  f.deferredReplies[0].reject(new Error("late old carrier rejection"));
  await tick();
  assert.equal(f.active, bridge);
  assert.equal(f.cancellations.some((scope) => scope.session === current.run.scope.session), false);
  f.deferReplies = false;
  assert.equal((await f.call(old, "gui.list")).status, "rejected");
  assert.equal((await f.call(current, "gui.list")).status, "ok");
  current.resolve("{}"); await second;
});

test("closing the host is idempotent even when the transport throws or rejects", async () => {
  for (const mode of ["throw", "reject"]) {
    const f = fixture(); await f.ready();
    f.hooks.close = () => {
      if (mode === "throw") throw new Error("close transport threw");
      return Promise.reject(new Error("close transport rejected"));
    };
    f.host.close(); f.host.close();
    await tick();
    assert.deepEqual(f.closures, [{ window: "external-main", epoch: "page-1" }]);
    await assert.rejects(f.ready());
    await assert.rejects(f.host.execute(plan, signal()));
  }
});

test("settled evidence remains bound to its execution signal and callback lifetime", async () => {
  for (const fault of ["late_abort", "verify_close", "verify_abort", "detach_close", "detach_throw"]) {
    const f = fixture(); await f.ready();
    const controller = new AbortController();
    if (fault === "detach_close") f.hooks.detach = () => f.host.close();
    if (fault === "detach_throw") f.hooks.detach = () => { throw new Error("detach failed"); };
    let wire = JSON.stringify(evidence());
    if (fault === "detach_throw") {
      await assert.rejects(complete(f, evidence(), plan, controller.signal), /detach failed/);
    } else {
      wire = await complete(f, evidence(), plan, controller.signal);
    }
    if (fault === "late_abort") controller.abort();
    if (fault === "verify_close") f.hooks.observe = () => f.host.close();
    if (fault === "verify_abort") f.hooks.observe = () => controller.abort();
    assert.equal(await f.host.verify(wire, plan, signal()), false, fault);
    assert.equal(f.active, null);
  }
});

test("teardown cannot consume success evidence before the execution has settled", async () => {
  const f = fixture(); await f.ready();
  let duringDetach;
  const wire = JSON.stringify(evidence());
  f.hooks.detach = () => { duringDetach = f.host.verify(wire, plan, signal()); };
  await complete(f);
  assert.equal(await duringDetach, false);
  assert.equal(await f.host.verify(wire, plan, signal()), true);
});

test("detailed completion identifies semantic and independent observation failures once", async () => {
  const variants = [
    ["identity", "report_identity_mismatch", 1],
    ["budget", "report_budget_mismatch", 1],
    ["predicate", "predicate_failed", 1],
    ["before", "before_observation_mismatch", 2],
    ["after", "after_observation_mismatch", 2],
    ["observation", "observation_invalid", 2],
    ["report", "report_mismatch", 1],
    ["plan", "plan_mismatch", 1],
    ["json", "invalid_report", 1],
    ["object", "invalid_report", 1],
  ];
  for (const [variant, code, expectedReads] of variants) {
    const f = fixture(); await f.ready();
    let reads = 0;
    f.hooks.observe = () => { reads++; };
    const report = evidence();
    const pending = f.host.execute(plan, signal());
    if (variant === "identity") report.profile = "another.application";
    if (variant === "budget") report.effects++;
    if (variant === "predicate") report.native_after.find((row) => row.identifier === "other").clicks++;
    if (variant === "before") report.native_before.find((row) => row.identifier === "input").value = "invented";
    f.visible = structuredClone(report.native_after);
    let wire = JSON.stringify(report);
    if (variant === "json") wire = wire.replace('"schema_version":1', '"schema_version":1,"schema_version":1');
    if (variant === "object") wire = report;
    f.starts[0].resolve(wire);
    await pending;
    if (variant === "after") f.visible[0].value = "manual change";
    if (variant === "observation") f.hooks.observe = () => { reads++; throw new Error("private application data"); };
    if (variant === "report") wire += " ";
    const proposed = variant === "plan" ? { ...plan, arguments: { text: "other input" } } : plan;
    const result = await f.host.verifyDetailed(wire, proposed, signal());
    assert.equal(result.verified, false, variant);
    assert.equal(result.diagnostic.code, code, variant);
    assert.ok(Object.isFrozen(result) && Object.isFrozen(result.diagnostic));
    if (variant === "predicate") assert.equal(result.diagnostic.predicate, "other_unchanged");
    assert.equal(reads, expectedReads, variant);
    assert.deepEqual(await f.host.verifyDetailed(wire, proposed, signal()),
      { verified: false, diagnostic: { code: "completion_unavailable" } });
    assert.equal(reads, expectedReads, "repeated verification performs no application read");
    assert.equal(f.host.verify(wire, proposed, signal()), false);
  }
});

test("detailed verification shares Boolean consumption and preserves callback lifetime fences", async () => {
  for (const mode of ["detailed_first", "boolean_first", "close", "abort", "reentrant", "detach_reentry"]) {
    const f = fixture(); await f.ready();
    const controller = new AbortController();
    let nested;
    if (mode === "detach_reentry") {
      f.hooks.detach = () => { nested = f.host.verifyDetailed(JSON.stringify(evidence()), plan, signal()); };
    }
    const wire = await complete(f, evidence(), plan, controller.signal);
    if (mode === "close") f.hooks.observe = () => f.host.close();
    if (mode === "abort") f.hooks.observe = () => controller.abort();
    if (mode === "reentrant") f.hooks.observe = () => { nested = f.host.verifyDetailed(wire, plan, signal()); };
    if (mode === "boolean_first") assert.equal(f.host.verify(wire, plan, signal()), true);
    const result = await f.host.verifyDetailed(wire, plan, signal());
    if (mode === "close" || mode === "abort") {
      assert.deepEqual(result, { verified: false, diagnostic: { code: "verification_interrupted" } });
    } else if (mode === "boolean_first") {
      assert.deepEqual(result, { verified: false, diagnostic: { code: "completion_unavailable" } });
    } else assert.deepEqual(result, { verified: true });
    if (mode === "reentrant" || mode === "detach_reentry") {
      assert.deepEqual(nested, { verified: false, diagnostic: { code: "completion_unavailable" } });
    }
    assert.equal(f.host.verify(wire, plan, signal()), false);
    assert.equal(f.active, null);
  }
});

test("optional binding revisions are captured once and must be nonnegative safe integers", async () => {
  for (const invalid of [undefined, null, false, "0", -1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    const f = fixture({ bindings: true }); await f.ready();
    f.hooks.bindingRevision = () => invalid;
    await assert.rejects(f.host.execute(plan, signal()), /invalid_registered_binding_revision/);
    assert.equal(f.starts.length, 0);
    assert.equal(f.bridges.length, 0);
  }
  const f = fixture({ bindings: true }); await f.ready();
  f.application.bindingRevision = () => { throw new Error("replacement method must not run"); };
  const wire = await complete(f);
  assert.deepEqual(f.host.verifyDetailed(wire, plan, signal()), { verified: true });
  assert.ok(f.bindingReads > 0, "the originally captured method is used");
});

test("binding changes in initial observations, attachment or source callbacks never start transport", async () => {
  for (const callback of ["observe", "attach", "source"]) {
    const f = fixture({ bindings: true }); await f.ready();
    f.hooks[callback] = () => { f.bindingRevision++; };
    await assert.rejects(f.host.execute(plan, signal()), /application_bindings_changed/);
    assert.equal(f.starts.length, 0, callback);
    assert.equal(f.writes, 0, callback);
    assert.equal(f.active, null, callback);
    assert.ok(f.bridges.every((bridge) => bridge.closed));
  }
});

for (const phase of ["before_request", "after_request", "before_commit", "commit_read", "after_action"]) {
  test(`binding changes fence a custom host at ${phase} and suppress stale success`, async () => {
    const f = fixture({ bindings: true }); await f.ready();
    const entered = deferred();
    let calls = 0;
    f.hooks.beforeClick = () => { calls++; entered.resolve(); };
    f.mutation = deferred();
    f.hooks.cancel = (scope) => f.starts.find((start) => start.run.scope.session === scope.session)
      ?.reject(new Error("transport cancelled"));
    const execution = f.host.execute(plan, signal());
    const failed = assert.rejects(execution, /application_bindings_changed/);
    const start = f.starts[0];
    if (phase === "before_request") f.bindingRevision++;
    if (phase === "after_action") f.hooks.afterAction = () => { f.bindingRevision++; };
    start.run.onRequest(f.request(start, "gui.click", { target: { name: "save", generation: 1 }, expected_revision: 0 }));
    if (phase === "after_request") f.bindingRevision++;
    if (phase === "before_commit" || phase === "commit_read") {
      await entered.promise;
      if (phase === "before_commit") f.bindingRevision++;
      else f.hooks.read = () => { f.bindingRevision++; };
    }
    f.mutation.resolve();
    await failed; await tick();
    assert.equal(calls, phase === "before_request" || phase === "after_request" ? 0 : 1);
    assert.equal(f.writes, phase === "after_action" ? 1 : 0);
    assert.equal(f.visible.find(row => row.identifier === "save").clicks, f.writes);
    assert.equal(f.cancellations.length, 1);
    assert.equal(f.bridges[0].closed, true);
    assert.equal(f.active, null);
    assert.equal(f.replies.filter((reply) => reply.status === "ok").length, 0, "no stale success reaches the carrier");
    assert.equal(f.host.verifyDetailed("{}", plan, signal()).diagnostic.code, "completion_unavailable");
  });
}

test("same-value remounts, ABA and teardown changes invalidate exactly one completed report", async () => {
  for (const phase of ["after_return", "aba", "detach", "verify_observe", "verify_observe_throw", "invalid_revision"]) {
    const f = fixture({ bindings: true }); await f.ready();
    if (phase === "detach") f.hooks.detach = () => { f.bindingRevision++; };
    const wire = await complete(f);
    let reads = 0;
    f.hooks.observe = () => {
      reads++;
      if (phase.startsWith("verify_observe")) f.bindingRevision++;
      if (phase === "verify_observe_throw") throw new Error("reader was replaced");
    };
    if (phase === "after_return") f.bindingRevision++;
    if (phase === "aba") f.bindingRevision += 2;
    if (phase === "invalid_revision") f.hooks.bindingRevision = () => NaN;
    assert.deepEqual(f.host.verifyDetailed(wire, plan, signal()),
      { verified: false, diagnostic: { code: "application_bindings_changed" } }, phase);
    assert.equal(reads, phase.startsWith("verify_observe") ? 1 : 0);
    assert.deepEqual(f.host.verifyDetailed(wire, plan, signal()),
      { verified: false, diagnostic: { code: "completion_unavailable" } }, phase);
  }
});

test("binding diagnostics remain correlated and cancellation still has precedence", async () => {
  for (const phase of ["plan", "report", "abort", "close_in_revision"]) {
    const f = fixture({ bindings: true }); await f.ready();
    const controller = new AbortController();
    const wire = await complete(f, evidence(), plan, controller.signal);
    f.bindingRevision++;
    if (phase === "abort") controller.abort();
    if (phase === "close_in_revision") f.hooks.bindingRevision = () => { f.host.close(); return f.bindingRevision; };
    const result = f.host.verifyDetailed(phase === "report" ? wire + " " : wire,
      phase === "plan" ? { ...plan, arguments: { text: "changed" } } : plan, signal());
    assert.equal(result.diagnostic.code, phase === "plan" ? "plan_mismatch"
      : phase === "report" ? "report_mismatch" : "verification_interrupted", phase);
  }
});

test("late requests from a retired binding attempt cannot inspect or retire a replacement session", async () => {
  const f = fixture({ bindings: true }); await f.ready();
  f.hooks.cancel = (scope) => f.starts.find((start) => start.run.scope.session === scope.session)
    ?.reject(new Error("transport cancelled"));
  const execution = f.host.execute(plan, signal());
  const failed = assert.rejects(execution, /application_bindings_changed/);
  const old = f.starts[0];
  f.bindingRevision++;
  old.run.onRequest(f.request(old));
  await failed; await tick();
  await f.ready();
  const replacement = f.host.execute(plan, signal());
  const start = f.starts[1];
  const reads = f.bindingReads;
  old.run.onRequest(f.request(old, "gui.click", { target: { name: "save", generation: 1 }, expected_revision: 0 }));
  await tick();
  assert.equal(f.bindingReads, reads, "old delivery does not call current application revision hooks");
  assert.equal(f.cancellations.length, 1);
  assert.equal(f.bridges[1].closed, false);
  assert.equal((await f.call(start, "gui.list")).status, "ok");
  f.visible = evidence().native_after;
  const wire = JSON.stringify(evidence()); start.resolve(wire);
  assert.equal(await replacement, wire);
  assert.deepEqual(f.host.verifyDetailed(wire, plan, signal()), { verified: true });
});

function failedExecution(code = "execution_object_unavailable") {
  return { schema_version: 1, profile: "tauri.typescript", kind: "tauri_task_run",
    status: code === "execution_cancelled" ? "cancelled" : "failed",
    error: "private host error", possible_partial_effects: true, execution_failure: { code } };
}

test("registered hosts expose only an explicitly selected immutable report policy captured once", async () => {
  const legacy = fixture();
  assert.equal(Object.hasOwn(legacy.host, "executionReports"), false);
  const f = fixture();
  let reads = 0, selected = "v1";
  f.host = createRegisteredAgentHost({ window: "configured", epoch: "fresh",
    application: f.application, transport: f.transport,
    observations: { before: "native_before", after: "native_after" },
    get executionReports() { reads++; return selected; },
  });
  assert.equal(reads, 1);
  selected = undefined;
  assert.equal(f.host.executionReports, "v1");
  assert.throws(() => { f.host.executionReports = undefined; }, TypeError);
  assert.throws(() => { delete f.host.executionReports; }, TypeError);
  await f.ready();
  const pending = f.host.execute(plan, signal()), wire = JSON.stringify(failedExecution());
  f.starts[0].resolve(wire);
  assert.equal(await pending, wire);
  assert.deepEqual(f.host.verifyDetailed(wire, plan, signal()),
    { verified: false, diagnostic: { code: "execution_object_unavailable" } });
  assert.equal(reads, 1, "description, execution and verification use the captured policy");
});

test("explicit execution failures preserve exact completion evidence and prior application mutations", async () => {
  const f = fixture({ executionReports: "v1" }); await f.ready();
  const pending = f.host.execute(plan, signal()), start = f.starts[0];
  const input = (await f.call(start, "gui.find", { name: "input" })).value;
  const observed = (await f.call(start, "gui.observe", { target: input })).value;
  assert.equal((await f.call(start, "gui.set_text", { target: input, expected_revision: observed.revision,
    text: plan.arguments.text })).status, "ok");
  const wire = JSON.stringify(failedExecution());
  start.resolve(wire);
  assert.equal(await pending, wire, "transport evidence is preserved byte-for-byte");
  let observedAgain = 0;
  f.hooks.observe = () => { observedAgain++; };
  assert.deepEqual(f.host.verifyDetailed(wire, plan, signal()),
    { verified: false, diagnostic: { code: "execution_object_unavailable" } });
  assert.equal(observedAgain, 0, "a terminal failed report does not seek missing success snapshots");
  assert.equal(f.writes, 1);
  assert.equal(f.visible.find((row) => row.identifier === "input").value, plan.arguments.text);
  assert.equal(f.visible.find((row) => row.identifier === "save").clicks, 0);
  assert.deepEqual(f.host.verifyDetailed(wire, plan, signal()),
    { verified: false, diagnostic: { code: "completion_unavailable" } });
  assert.equal(f.cancellations.length, 0, "diagnosis does not retry or manufacture cancellation");
});

test("a refused GUI request fences later writes only in its own run", async () => {
  const f = fixture(); await f.ready();
  const first = f.host.execute(plan, signal()), old = f.starts[0];
  const { value: target } = await f.call(old, "gui.find", { name: "save" });
  const { value: observed } = await f.call(old, "gui.observe", { target });
  assert.equal((await f.call(old, "gui.find", { name: "removed" })).status, "rejected");
  assert.equal((await f.call(old, "gui.click", { target, expected_revision: observed.revision })).status, "rejected");
  assert.equal(f.writes, 0);
  old.resolve(JSON.stringify(failedExecution())); await first;
  const second = f.host.execute(plan, signal()), fresh = f.starts[1];
  assert.equal((await f.call(fresh, "gui.find", { name: "save" })).status, "ok");
  fresh.resolve("{}"); await second;
  f.host.close();
});

test("overlapping GUI requests stay outside application callbacks until the first reply is offered", async () => {
  const f = fixture(); await f.ready();
  let reads = 0, clicks = 0;
  f.hooks.attach = (bridge) => bridge.register("extra", {
    read() {
      reads++;
      return { role: "button", title: "Extra", value: "", enabled: true, editable: false, clicks };
    },
    click(context) { context.commit(() => { clicks++; }); },
  });
  const execution = f.host.execute(plan, signal()), start = f.starts[0];
  const target = (await f.call(start, "gui.find", { name: "extra" })).value;
  const { revision } = (await f.call(start, "gui.observe", { target })).value;
  const before = reads;
  start.run.onRequest(f.request(start, "gui.find", { name: "removed" }));
  // The lookup has settled inside Bridge. Its result has not reached transport.reply yet.
  await Promise.resolve();
  assert.equal(f.replies.length, 2);
  start.run.onRequest(f.request(start, "gui.click", { target, expected_revision: revision }));
  await tick();
  assert.equal(reads, before, "the overlapping click must not even sample the bound control");
  assert.equal(clicks, 0);
  assert.deepEqual(f.replies.slice(2).map(reply => reply.status), ["rejected", "rejected"]);
  start.resolve(JSON.stringify(failedExecution())); await execution;
  f.host.close();
});

test("the carrier can issue the next GUI request while receiving a successful reply", async () => {
  const f = fixture(); await f.ready();
  const execution = f.host.execute(plan, signal()), start = f.starts[0];
  f.hooks.reply = (reply) => {
    if (reply.request_id === 1) start.run.onRequest(f.request(start, "gui.find", { name: "save" }));
  };
  start.run.onRequest(f.request(start, "gui.list"));
  await tick();
  assert.deepEqual(f.replies.map(reply => reply.status), ["ok", "ok"]);
  start.resolve("{}"); await execution;
  f.host.close();
});

async function failedDelivery(mode) {
  const f = fixture(); await f.ready();
  const save = f.visible.find(row => row.identifier === "save");
  let calls = 0;
  f.hooks.attach = bridge => bridge.replace("save", {
    read() { const { identifier, ...state } = save; return state; },
    click(context) {
      calls++;
      context.commit(() => { save.clicks++; f.writes++; });
    },
  });
  const execution = f.host.execute(plan, signal()), start = f.starts[0];
  const input = (await f.call(start, "gui.find", { name: "input" })).value;
  const observed = (await f.call(start, "gui.observe", { target: input })).value;
  assert.equal((await f.call(start, "gui.set_text", { target: input, expected_revision: observed.revision,
    text: plan.arguments.text })).status, "ok");
  const target = (await f.call(start, "gui.find", { name: "save" })).value;
  const click = reply => start.run.onRequest(f.request(start, "gui.click", {
    target, expected_revision: reply.value.revision,
  }));
  if (mode === "throw") {
    f.hooks.reply = reply => {
      f.hooks.reply = undefined;
      click(reply);
      throw new Error("delivery failed");
    };
    await f.call(start, "gui.observe", { target });
  } else {
    f.deferReplies = true;
    const reply = await f.call(start, "gui.observe", { target });
    f.deferReplies = false;
    if (mode === "late") {
      click(reply);
      await tick();
      assert.equal(save.clicks, 1, "a pending delivery does not block the next action");
    }
    f.deferredReplies[0].reject(new Error("delivery failed"));
    if (mode === "reject") click(reply);
  }
  await tick();
  assert.equal(f.active, null);
  assert.deepEqual(f.cancellations, [start.run.scope]);
  await assert.rejects(f.host.execute(plan, signal()), /registered_host_busy/);
  start.resolve("{}"); await execution;
  assert.equal(f.host.verifyDetailed("{}", plan, signal()).diagnostic.code, "completion_unavailable");
  assert.equal(f.visible.find(row => row.identifier === "input").value, plan.arguments.text);
  assert.deepEqual({ calls, clicks: save.clicks, writes: f.writes, reply: f.replies.at(-1).status }, mode === "late"
    ? { calls: 1, clicks: 1, writes: 2, reply: "ok" }
    : { calls: 0, clicks: 0, writes: 1, reply: "rejected" });
  f.host.close();
}

test("a throwing reply stops a reentrant click before its handler runs and preserves the prior edit",
  () => failedDelivery("throw"));
test("a rejected delivery stops a click queued behind its rejection and preserves the prior edit",
  () => failedDelivery("reject"));
test("a late delivery failure preserves a click already committed while delivery was pending",
  () => failedDelivery("late"));

for (const receipt of ["rejected", "uncertain", "handler pending", "delivery pending", "typed failure"]) {
  test(`registered verification preserves the GUI receipt when ${receipt}`, async () => {
    const f = fixture({ executionReports: "v1" }); await f.ready();
    const execution = f.host.execute(plan, signal()), start = f.starts[0];
    const target = async (name) => {
      const { value } = await f.call(start, "gui.find", { name });
      const observation = await f.call(start, "gui.observe", { target: value });
      return { target: value, expected_revision: observation.value.revision };
    };
    const input = await target("input"), save = await target("save");
    assert.equal((await f.call(start, "gui.set_text", { ...input, text: plan.arguments.text })).status, "ok");
    if (receipt === "uncertain") f.hooks.afterAction = () => { throw new Error("unconfirmed click"); };
    if (receipt === "delivery pending") f.deferReplies = true;
    assert.equal((await f.call(start, "gui.click", save)).status, receipt === "uncertain" ? "uncertain" : "ok");
    if (receipt === "rejected" || receipt === "typed failure") {
      assert.equal((await f.call(start, "gui.find", { name: "removed" })).status, "rejected");
    }
    if (receipt === "handler pending") {
      f.mutation = deferred();
      const other = await target("other");
      start.run.onRequest(f.request(start, "gui.click", other));
      await tick();
    }

    const wire = JSON.stringify(receipt === "typed failure" ? failedExecution() : evidence());
    start.resolve(wire); assert.equal(await execution, wire);
    f.mutation?.resolve();
    f.deferredReplies[0]?.resolve();
    await tick();
    assert.deepEqual(f.host.verifyDetailed(wire, plan, signal()), { verified: false,
      diagnostic: { code: receipt === "typed failure" ? "execution_object_unavailable" : "execution_failed" } });
    assert.deepEqual(f.visible, evidence().native_after);
    assert.equal(f.writes, 2);
    f.host.close();
  });
}

test("failure reasons remain subordinate to exact completion identity, binding lifetime and cancellation", async () => {
  for (const mode of ["plan", "report", "bindings", "abort", "closed", "foreign_identity"]) {
    const f = fixture({ executionReports: "v1", bindings: true }); await f.ready();
    const controller = new AbortController();
    const pending = f.host.execute(plan, controller.signal);
    const failure = failedExecution();
    if (mode === "foreign_identity") failure.profile = "other.app";
    const wire = JSON.stringify(failure); f.starts[0].resolve(wire); await pending;
    if (mode === "bindings") f.bindingRevision++;
    if (mode === "abort") controller.abort();
    if (mode === "closed") f.host.close();
    const result = f.host.verifyDetailed(mode === "report" ? wire + " " : wire,
      mode === "plan" ? { ...plan, arguments: { text: "different" } } : plan, signal());
    assert.deepEqual(result, { verified: false, diagnostic: { code: {
      plan: "plan_mismatch", report: "report_mismatch", bindings: "application_bindings_changed",
      abort: "verification_interrupted", closed: "verification_interrupted", foreign_identity: "report_identity_mismatch",
    }[mode] } }, mode);
  }
});

test("unconfigured registered hosts preserve legacy status fields and minimal failure diagnostics", async () => {
  const legacy = fixture(); await legacy.ready();
  const successWithMetadata = { ...evidence(), status: "application-defined",
    execution_failure: { code: "business-state", extra: true } };
  const success = await complete(legacy, successWithMetadata);
  assert.equal(legacy.host.verify(success, plan, signal()), true);
  const pending = legacy.host.execute(plan, signal()), failure = JSON.stringify(failedExecution());
  legacy.starts.at(-1).resolve(failure); await pending;
  assert.deepEqual(legacy.host.verifyDetailed(failure, plan, signal()),
    { verified: false, diagnostic: { code: "report_budget_mismatch" } });
});

test("a workflow guard pins the endpoint, public observations and structural generation", () => {
  for (const change of ["state", "generation", "close", "invalid evidence", "reenter"]) {
    const f = fixture({ bindings: true });
    const guard = f.host.captureWorkflowGuard(["read", "check", "save"]);
    f.visible.reverse();
    assert.equal(guard(), true, "control enumeration order has no semantic meaning");
    if (change === "state") f.visible[0].value = "manually edited";
    if (change === "generation") f.bindingRevision++;
    if (change === "close") f.host.close();
    if (change === "invalid evidence") f.hooks.observe = () => { throw new Error("old document"); };
    if (change === "reenter") f.hooks.observe = () => { assert.equal(guard(), false); };
    assert.equal(guard(), false, change);
    f.hooks.observe = undefined;
    assert.equal(guard(), false, "a refused observation stays invalid");
    assert.deepEqual(f.starts, []);
    assert.equal(f.writes, 0);
  }
});

test("a changing generation during guard capture cannot pin a mixed snapshot", () => {
  const f = fixture({ bindings: true });
  f.hooks.observe = () => { f.bindingRevision++; };
  assert.throws(() => f.host.captureWorkflowGuard(["read", "check", "save"]), /workflow_observation_stale/);
  f.hooks.observe = undefined;
  assert.equal(f.host.captureWorkflowGuard(["read", "check", "save"])(), true);
});
