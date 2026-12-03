import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createRegisteredAgentHost, prepareSemanticCatalog } from "../dist/index.js";
import { createNodeAgentTransport, createNodeOperationHost } from "../dist/node/index.js";
import { createOperationRegistry } from "../dist/operations/index.js";

const peer = fileURLToPath(new URL("./fixtures/worker-held-pipes.mjs", import.meta.url));
async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), "lese-held-pipes-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return { directory, options: { executable: process.execPath, args: [peer, directory], timeoutMs: 5000 } };
}

async function confirmWorkerExit(directory, workerPid) {
  assert.ok(Number.isSafeInteger(workerPid) && workerPid > 0);
  await writeFile(join(directory, "exit"), "");
  for (;;) {
    try { process.kill(workerPid, 0); }
    catch (error) { if (error.code === "ESRCH") return; throw error; }
    await pause(5);
  }
}

test("an exited worker loses pending commit authority while inherited pipes are still open", { timeout: 4000 }, async (t) => {
  const { directory, options } = await fixture(t);
  const pid = Promise.withResolvers(), entered = Promise.withResolvers(), resume = Promise.withResolvers();
  let writes = 0;
  const host = createNodeOperationHost({ ...options,
    onStderr(value) { pid.resolve(Number(value.trim())); },
    registry: createOperationRegistry([{ name: "test.touch", parameters: {}, result: "integer", capability: "test.write",
      async handle(_, context) { entered.resolve(context); await resume.promise; return 1n; } }]),
    grants: () => ["test.write"], verify: () => true });
  const signal = new AbortController().signal;
  const failed = assert.rejects(host.execute({ summary: "interrupt", source: "exit", arguments: {} }, signal), /node_worker_/);
  try {
    const [context, workerPid] = await Promise.all([entered.promise, pid.promise]);
    await confirmWorkerExit(directory, workerPid);
    assert.throws(() => context.commit(() => ++writes), /operation_scope_closed/);
    assert.equal(writes, 0);
    await failed;
  } finally { resume.resolve(); host.close(); }
});

test("a registered application's suspended click loses its commit authority when its worker exits", { timeout: 4000 }, async (t) => {
  const { directory, options } = await fixture(t);
  const raw = await readFile(new URL("../../../fixtures/host-semantics/tauri-agent-semantics-v1.json", import.meta.url), "utf8");
  const pid = Promise.withResolvers(), entered = Promise.withResolvers(), resume = Promise.withResolvers();
  const transport = createNodeAgentTransport({ ...options, catalog: () => raw, onStderr(value) { pid.resolve(Number(value.trim())); } });
  const state = { role: "button", title: "Save", value: "", enabled: true, editable: false, clicks: 0 };
  const host = createRegisteredAgentHost({ window: "app", epoch: "ready", transport,
    observations: { before: "native_before", after: "native_after" },
    application: {
      attach(bridge) { bridge.register("save", { read: () => state,
        async click(context) { entered.resolve(context); await resume.promise; } }); },
      detach() {}, observe() { return [{ identifier: "save", ...state }]; },
    },
  });
  const signal = new AbortController().signal;
  await host.describe(signal);
  const plan = prepareSemanticCatalog(raw).prepare("fill_and_save", { text: "proposal" }).plan;
  const failed = assert.rejects(host.execute(plan, signal), /node_worker_/);
  try {
    const [context, workerPid] = await Promise.all([entered.promise, pid.promise]);
    await confirmWorkerExit(directory, workerPid);
    assert.throws(() => context.commit(() => state.clicks++));
    assert.equal(state.clicks, 0);
    await failed;
  } finally { resume.resolve(); host.close(); }
});

test("cancel settles before inherited pipes close and a stale GUI reply cannot satisfy the next worker", { timeout: 4000 }, async (t) => {
  const { options } = await fixture(t);
  const carrier = createNodeAgentTransport({ ...options, catalog: raw => raw });
  const scope = { window: "app", epoch: "ready", session: "first" };
  t.after(() => carrier.close(scope));
  const run = (session, source, entered) => ({ scope: { ...scope, session }, source,
    arguments: {}, onRequest(request) { entered.resolve(request); } });
  const reply = request => ({ transport_version: 1, window: request.window, epoch: request.epoch,
    session: request.session, request_id: request.request_id, status: "ok", value: [], error: null });
  const controller = new AbortController(), first = Promise.withResolvers();
  const failed = assert.rejects(carrier.execute(run("first", "cancel", first), controller.signal), /node_worker_cancelled/);
  const oldRequest = await first.promise;
  controller.abort();
  await failed;
  const second = Promise.withResolvers();
  const fresh = carrier.execute(run("second", "fresh", second), new AbortController().signal);
  const current = await second.promise;
  await assert.rejects(carrier.reply(reply(oldRequest)), /node_worker_foreign_reply/);
  await carrier.reply(reply(current));
  assert.equal(await fresh, "fresh");
});
