import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { openTicketProcess } from "../agent/ticket-process.mts";

const { envelope } = JSON.parse(await readFile(new URL("../../../fixtures/handoff/v1.json", import.meta.url)));
const { instance, visit } = envelope.source;
const { id, target } = envelope;

// A new Consumer may only start a private source after explicit local approval.
test("pairing requires the queue owner's explicit grant before spawn", async t => {
  const spawn = t.mock.method(childProcess, "spawn", () => assert.fail("unauthorized spawn"));
  assert.equal(typeof openTicketProcess, "function", "missing explicitly granted native queue adapter");
  for (const allowQueue of [false, undefined, 1, "true"]) {
    assert.throws(() => openTicketProcess({ allowQueue }), /handoff_denied/);
  }
  assert.equal(spawn.mock.callCount(), 0);
});

test("the Rust queue calls once and confirms the same fixture on a separate request", async t => {
  const queue = openTicketProcess({ allowQueue: true });
  assert.ok(queue, "a granted queue needs a native process");
  t.after(() => queue.close());
  const { catalog } = await queue.request({ op: "pair", instance, visit, target });
  assert.deepEqual(catalog.tasks.map(task => task.id), [envelope.source_task]);
  const call = queue.request({ op: "call_ticket", id, target });
  await assert.rejects(queue.request({ op: "inspect" }), /ticket_process_busy/);
  assert.deepEqual(await call, { ok: true, handoff: envelope, effects: 2 });
  assert.deepEqual(await queue.request({ op: "claim", id }), { ok: true, handoff: envelope });
  assert.deepEqual(await queue.request({ op: "claim", id }), { ok: false, error: "handoff_spent" });
  assert.deepEqual(await queue.request({ op: "inspect" }), { ok: true, calls: 1, ticket: "A001" });
  await queue.close();
  await assert.rejects(queue.request({ op: "inspect" }), /ticket_process_closed/);
});

// Use actual pipes and child exit events, replacing only the executable.
function withChild(t, script) {
  const original = childProcess.spawn;
  let child;
  const spy = t.mock.method(childProcess, "spawn", (_, args, opts) => {
    assert.deepEqual(args, ["--allow-queue"]);
    child = original(process.execPath, ["-e", script], opts);
    return child;
  });
  const queue = openTicketProcess({ allowQueue: true });
  assert.ok(queue, "the launcher must own an approved child process");
  t.after(() => queue.close());
  return { queue, child, spy };
}

test("losing the process before the reply fails the request without restarting", async t => {
  const { queue, child, spy } = withChild(t, "process.stdin.once('data', () => process.exit(0))");
  await assert.rejects(queue.request({ op: "claim", id }), /ticket_process_closed/);
  await assert.rejects(queue.request({ op: "claim", id }), /ticket_process_closed/);
  await queue.close();
  assert.equal(child.exitCode, 0);
  assert.equal(spy.mock.callCount(), 1);
});

test("a missing executable closes its pipe even without an exit event", async t => {
  const queue = openTicketProcess({ allowQueue: true, executable: "missing-ticket-source" });
  assert.ok(queue);
  t.after(() => queue.close());
  await assert.rejects(queue.request({ op: "inspect" }), /ticket_process_closed/);
  await queue.close();
});

for (const [reason, output] of [
  ["oversized", "'a'.repeat(65537)"],
  ["invalid UTF-8", "Buffer.from([123,255,125,10])"],
  ["duplicate key", `'{"ok":false,"ok":true}\\n'`],
  ["extra reply", `'{"ok":true}\\n{"ok":true}\\n'`],
]) test(reason + " output retires the native source", async t => {
  const { queue } = withChild(t, `process.stdin.once("data", () => process.stdout.write(${output}))`);
  await assert.rejects(queue.request({ op: "inspect" }), /ticket_process_frame/);
  await assert.rejects(queue.request({ op: "inspect" }), /ticket_process_closed/);
});

test("closing a blocked source refuses the outstanding call and waits for child exit", async t => {
  const { child, queue } = withChild(t, "process.stdin.resume(); setInterval(() => {}, 1000)");
  const call = assert.rejects(queue.request({ op: "claim", id }), /ticket_process_closed/);
  const closing = queue.close();
  assert.equal(queue.close(), closing);
  await Promise.all([closing, call]);
  assert.ok(child.exitCode !== null || child.signalCode !== null);
});

test("a claim timeout ends the process and never replays the call", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { queue, spy } = withChild(t, "process.stdin.resume()");
  const call = assert.rejects(queue.request({ op: "claim", id }), /ticket_process_timeout/);
  t.mock.timers.tick(20_000);
  await call;
  await assert.rejects(queue.request({ op: "claim", id }), /ticket_process_closed/);
  assert.equal(spy.mock.callCount(), 1);
  t.mock.timers.reset();
});

test("admission uses the Rust byte limit before touching the pipe", async t => {
  const queue = openTicketProcess({ allowQueue: true });
  t.after(() => queue.close());
  await assert.rejects(queue.request({ op: "中".repeat(11_000) }), /ticket_process_frame/);
  assert.equal((await queue.request({ op: "pair", instance, visit, target })).ok, true);
});

test("a split scalar and a 32768-byte reply stay within the live request", async t => {
  const { queue } = withChild(t, `
    process.stdin.once("data", () => {
      const bytes = Buffer.from(JSON.stringify({ ok: true, title: "中" + "x".repeat(32743) }) + "\\n");
      const split = bytes.indexOf("中") + 1;
      process.stdout.write(bytes.subarray(0, split), () => process.stdout.write(bytes.subarray(split)));
    });
  `);
  const reply = await queue.request({ op: "inspect" });
  assert.equal(Buffer.byteLength(JSON.stringify(reply)), 32_768);
  assert.equal(reply.title, "中" + "x".repeat(32743));
});

test("close lets an idle source finish its EOF handler", async t => {
  const { child, queue } = withChild(t, `
    process.stdin.on("data", () => process.stdout.write('{"ok":true}\\n'));
    process.stdin.on("end", () => setImmediate(() => process.exit(0)));
  `);
  await queue.request({ op: "inspect" });
  await queue.close();
  assert.equal(child.exitCode, 0);
});
