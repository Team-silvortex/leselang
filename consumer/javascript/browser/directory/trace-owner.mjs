// Isolated acceptance launcher. IPC controls test barriers only. Application
// calls use the regular directory, native pipes and paired browser endpoint.
import assert from "node:assert/strict";
import { on } from "node:events";
import { setImmediate } from "node:timers/promises";
import { createHostDirectory } from "../../agent/directory/directory.mjs";
import { startApplication } from "../../agent/directory/process.mjs";
import { startDirectoryEditor } from "./editor-server.mjs";
import { approve, holdDelivery } from "./mixed-workflow.mjs";

const mode = process.argv[2];
const records = [];
const log = mode === "off" ? undefined : { minLevel: "debug", sink(row) {
  records.push(row);
  if (mode === "throw") throw new Error("observer_failed");
} };
const directory = createHostDirectory({ log });
const commands = on(process, "message", { close: ["disconnect"] });
async function expect(event) {
  const { value } = await commands.next();
  assert.equal(value?.[0].event, event);
  return value[0];
}

async function checkAccess(agent, ref, previous) {
  const save = (target, permit) => agent.invoke(target, "save_draft", { title: "not-authorized" }, permit);
  assert.equal((await save(ref)).error, "permission_denied");
  if (!previous) return;
  const { reference, label } = previous;
  assert.notEqual(ref.instance, reference.instance);
  assert.equal((await save(reference, label)).error, "stale_reference");
  if (label) {
    for (const proof of [label, label.grant_id, label.context_id, label.call_id, label.trace_id]) {
      assert.ok(proof);
      assert.equal((await save(ref, proof)).error, "permission_denied");
    }
  }
}

async function trial(delivery, source, service) {
  const caller = directory.connect();
  const held = delivery === "revoked" ? holdDelivery(directory) : undefined;
  const page = await startDirectoryEditor(held?.directory ?? directory, { controlled: delivery === "missing" });
  let outcome;
  try {
    process.send({ event: "editor", url: page.url.href });
    const { previous } = await expect("paired");
    const member = await page.joined;
    const ref = caller.agent.resolve({ instance: member.instance });
    await checkAccess(caller.agent, ref, previous);
    process.send({ event: "ready" });
    assert.equal((await expect("approve")).delivery, delivery);
    const { prepare, approvals } = approve(caller.agent, [source, service, member]);
    // Matching live authority exists now. A label still cannot exercise it.
    if (previous?.label) await checkAccess(caller.agent, ref, previous);
    const plan = prepare();
    const pending = plan.run();
    if (mode === "overflow") {
      // Fill the current delivery batch during the actual first dispatch.
      for (let i = 0; i < 260; i++) {
        assert.throws(() => caller.agent.approvalSignal(ref, "save_draft", {}), /permission_denied/);
      }
    }
    if (held) {
      const reply = await Promise.race([pending, held.held]);
      assert.equal(reply.status, "verified");
      process.send({ event: "held", effects: reply.effects });
    }
    if (delivery !== "verified") {
      await expect("retire");
      caller.leave();
      process.send({ event: "stopped", outcome: await pending });
      assert.ok(!records.some(row => ["ended_without_reply", "late_reply_discarded"].includes(row.event)));
      if (held) {
        await expect("deliver");
        held.release();
        await held.drained;
      } else await page.retired;
    }
    outcome = await pending;
    if (delivery === "verified") caller.leave();
    for (const { signal } of approvals.values()) assert.equal(signal.reason, "caller_left");
    assert.equal((await plan.run()).error, "spent");
  } finally {
    caller.leave();
    held?.release();
    await page.close();
  }
  await setImmediate();
  const rows = records.splice(0);
  process.send({ event: "settled", outcome, caller: caller.instance, rows, source: await source.snapshot() });
}

let source, service;
try {
  source = await startApplication(directory, "catalog", { executor: "rust" });
  service = await startApplication(directory, "service");
  for await (const [command] of commands) {
    assert.equal(command.event, "open");
    await trial(command.delivery, source, service);
    if (command.delivery === "verified") break;
  }
} finally {
  await Promise.all([source?.close(), service?.close()]);
  await commands.return();
  if (process.connected) process.disconnect();
}
