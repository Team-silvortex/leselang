import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { checkDraftInterruption } from "./draft-interruption-check.mjs";
import { createSessionLog, prepareSemanticCatalog } from "@leselang/bridge";
import { createWasmTransport } from "@leselang/bridge/wasm";
import { draftSemantics, draftTaskId } from "./catalog.mjs";
import { checkDraftDecisions } from "../agent/draft-decision-checks.mjs";

const wasm = new URL("../../../target/wasm32-unknown-unknown/release/leselang_registered_wasm.wasm", import.meta.url);
const module = await WebAssembly.compile(await readFile(wasm));

async function draft(now) {
  const transport = createWasmTransport(module, { semantics: draftSemantics, now });
  const signal = new AbortController().signal;
  const catalog = prepareSemanticCatalog(await transport.describe(signal));
  const { plan } = catalog.prepare(draftTaskId, { title: "桥接测试" });
  const run = {
    scope: { window: "draft", epoch: "wasm_test", session: "run_1" },
    onRequest: () => assert.fail("unexpected GUI request"),
    task: plan.task, source: plan.source, arguments: plan.arguments, inputMode: plan.inputMode,
  };
  return { transport, signal, run };
}

function reply(request) {
  const { window, epoch, session, request_id } = request;
  return { window, epoch, session, request_id, transport_version: 1, status: "ok", value: [], error: null };
}

test("only a catalog-declared program may reach the Wasm exchange", async () => {
  const { transport, signal, run } = await draft();
  const onRequest = () => assert.fail("invalid plan reached a GUI request");
  await assert.rejects(transport.execute({ ...run, onRequest, source: "fn main() = true" }, signal), /undeclared_plan/);
  const otherMode = run.inputMode === "named_strings" ? undefined : "named_strings";
  await assert.rejects(transport.execute({ ...run, onRequest, inputMode: otherMode }, signal), /undeclared_plan/);
});

test("revoking a suspended Wasm run discards its reply and retires its scope", { timeout: 8000 }, async () => {
  const { transport, signal, run } = await draft();
  const first = Promise.withResolvers();
  const firstRun = transport.execute({ ...run, onRequest: first.resolve }, signal);
  const firstRequest = await first.promise;
  assert.equal(firstRequest.operation, "gui.list");
  const old = reply(firstRequest);
  await assert.rejects(transport.execute(run, signal), /wasm_transport_unavailable/);
  transport.cancel({ ...run.scope, epoch: "other" });
  for (const fields of [{ epoch: "other" }, { request_id: old.request_id + 1 }, { transport_version: 2 }]) {
    assert.throws(() => transport.reply({ ...old, ...fields }), /wasm_foreign_or_stale_reply/);
  }
  assert.throws(() => transport.reply({ ...old, value: "图".repeat(12_000) }), /wasm_reply_size/);
  transport.cancel(run.scope);
  assert.throws(() => transport.reply(old), /wasm_foreign_or_stale_reply/);
  await assert.rejects(firstRun, { name: "AbortError" });
  await assert.rejects(transport.execute(run, signal), /wasm_foreign_or_reused_scope/);

  const second = Promise.withResolvers();
  const scope = { ...run.scope, session: "run_2" };
  const nextRun = transport.execute({ ...run, scope, onRequest: second.resolve }, signal);
  const secondRequest = await second.promise;
  assert.equal(secondRequest.request_id, old.request_id);
  assert.throws(() => transport.reply(old), /wasm_foreign_or_stale_reply/);
  const current = reply(secondRequest);
  transport.reply(current);
  assert.throws(() => transport.reply(current), /wasm_foreign_or_stale_reply/);
  // A valid empty list is accepted; the draft's required control is absent.
  const report = JSON.parse(await nextRun);
  assert.equal(report.status, "failed");
  assert.equal(report.execution_failure.code, "execution_object_unavailable");

  const third = Promise.withResolvers();
  const lifetime = new AbortController();
  const lastRun = transport.execute({ ...run, scope: { ...scope, session: "run_3" },
    onRequest: third.resolve }, lifetime.signal);
  const thirdRequest = await third.promise;
  lifetime.abort();
  await assert.rejects(lastRun, { name: "AbortError" });
  assert.throws(() => transport.reply(reply(thirdRequest)), /wasm_foreign_or_stale_reply/);
  transport.close(scope);
  await assert.rejects(transport.describe(signal), /wasm_transport_closed/);
});

test("a throwing GUI dispatch retires its JSPI exchange; endpoint close settles the next suspension", async () => {
  const { transport, signal, run } = await draft();
  let stale;
  const failed = transport.execute({ ...run, onRequest(request) {
    stale = reply(request);
    throw new Error("dispatch failed");
  } }, signal);
  await assert.rejects(failed, /dispatch failed/);
  assert.throws(() => transport.reply(stale), /wasm_foreign_or_stale_reply/);

  const next = Promise.withResolvers();
  const scope = { ...run.scope, session: "run_2" };
  transport.close({ ...scope, window: "other" });
  const nextRun = transport.execute({ ...run, scope, onRequest: next.resolve }, signal);
  const request = await next.promise;
  transport.close(scope);
  await assert.rejects(nextRun, { name: "AbortError" });
  assert.throws(() => transport.reply(reply(request)), /wasm_foreign_or_stale_reply/);
  await assert.rejects(transport.execute(run, signal), /wasm_transport_unavailable/);
});

for (const closeBeforeSave of [true, false]) {
  const when = closeBeforeSave ? "before" : "after";
  test(`closing the Wasm endpoint ${when} the save commits preserves the actual draft state`, async () => {
    await checkDraftInterruption(createWasmTransport(module, { semantics: draftSemantics }), closeBeforeSave);
  });
}

test("an async GUI dispatch failure settles its own exchange and leaves the transport reusable", async () => {
  const { transport, signal, run } = await draft();
  const failure = new Error("GUI dispatch failed asynchronously");
  let interruptions = 0;
  await assert.rejects(transport.execute({ ...run, async onInterrupted() {
    interruptions++;
    transport.cancel(run.scope);
    throw new Error("observer disconnected");
  }, async onRequest() {
    await Promise.resolve();
    throw failure;
  } }, signal), (error) => error === failure);
  assert.equal(interruptions, 1);

  // A callback can send its explicit reply before its own asynchronous work
  // finishes. A later rejection must not affect the next session.
  const delivery = Promise.withResolvers();
  const completed = await transport.execute({ ...run, scope: { ...run.scope, session: "run_2" }, onRequest(request) {
    transport.reply(reply(request));
    return delivery.promise;
  } }, signal);
  assert.equal(JSON.parse(completed).execution_failure.code, "execution_object_unavailable");

  const started = Promise.withResolvers();
  const next = transport.execute({ ...run, scope: { ...run.scope, session: "run_3" }, onRequest: started.resolve }, signal);
  const request = await started.promise;
  delivery.reject(failure);
  await Promise.resolve();
  transport.reply(reply(request));
  assert.equal(JSON.parse(await next).execution_failure.code, "execution_object_unavailable");
});

test("Wasm never dispatches after the entire run budget elapsed during synchronous work", async () => {
  let first = true;
  const { transport, signal, run } = await draft(() => {
    if (first) { first = false; return 0; }
    return 15_000;
  });
  await assert.rejects(transport.execute({ ...run, onRequest: () => assert.fail("expired GUI dispatch") }, signal),
    { name: "TimeoutError" });
});

test("the bridge gets the remaining run budget and a blocked event loop cannot admit an expired reply", async () => {
  let elapsed = 0;
  let first = true;
  const { transport, signal, run } = await draft(() => {
    if (first) { first = false; return 0; }
    return 12_000 + elapsed;
  });
  const stopped = transport.execute({ ...run, onRequest(request) {
    assert.equal(request.budget_ms, 3000);
    elapsed += request.budget_ms;
    assert.throws(() => transport.reply(reply(request)), /wasm_foreign_or_stale_reply/);
  } }, signal);
  await assert.rejects(stopped, { name: "TimeoutError" });
});

test("Wasm checks the exchange deadline when resuming, even after a timely delivery", async () => {
  let elapsed = 0;
  const { transport, signal, run } = await draft(() => elapsed);
  const stopped = transport.execute({ ...run, onRequest(request) {
    assert.equal(request.budget_ms, 5000);
    transport.reply(reply(request));
    // The reply's Promise cannot resume the VM until this task yields.
    elapsed += request.budget_ms;
  } }, signal);
  await assert.rejects(stopped, { name: "TimeoutError" });
});

test("the offline Wasm instance reports the actual failed find without its arguments", async () => {
  const { transport, signal, run } = await draft();
  const records = [];
  const log = createSessionLog({ sessionId: "offline.lookup", minLevel: "debug", sink: row => records.push(row) });
  const report = await transport.execute({ ...run, log, onRequest(request) { transport.reply(reply(request)); } }, signal);
  assert.equal(JSON.parse(report).status, "failed");
  assert.equal(records[0].event, "session_started");
  assert.equal(records.at(-1).event, "session_failed");
  assert.equal(records.at(-1).operation, "gui.find");
  assert.equal(records.at(-1).stage, "dispatch");
  assert.ok(records.every(r => r.session_id === "offline.lookup"));
  assert.ok(!JSON.stringify(records).includes(run.arguments.title));
});

test("the independent agent chooses the draft action in the offline Wasm VM", async () => {
  await checkDraftDecisions(semantics => createWasmTransport(module, { semantics }));
});
