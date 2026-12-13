import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createPageProxy, servePagePort } from "./page-link.mjs";
import { bindDraft, bindQueue } from "./ticket-handoff.mjs";

const { envelope, cases } = JSON.parse(readFileSync(new URL("../../../../fixtures/handoff/v1.json", import.meta.url)));
const plan = { task: envelope.target_task, arguments: { title: envelope.value } };
const signal = new AbortController().signal;

async function pair(t, run) {
  const { port1, port2 } = new MessageChannel();
  const { target } = envelope;
  let revision = target.revision;
  let writes = 0;
  const host = bindDraft({
    async execute() {
      run?.(() => { revision = "changed"; });
      host.checkCommit();
      writes++;
      return "{}";
    },
    verifyDetailed: () => ({ verified: true }),
    close() {},
  }, { ...target, authorized: () => true }, () => revision);
  globalThis.window = new EventTarget();
  const close = servePagePort(host, port1);
  delete globalThis.window;
  const remote = createPageProxy(port2, () => true);
  assert.ok("reserveHandoff" in remote, "page links need one-shot handoff reservations");
  t.after(() => { close(); remote.close(); });
  return { remote, writes: () => writes, edit: () => { revision = "changed"; } };
}

async function offer(remote) {
  const { port1, port2 } = new MessageChannel();
  const { id, target } = await remote.reserveHandoff(envelope.source.visit, port1, signal);
  assert.deepEqual(target, envelope.target);
  const evidence = { ...envelope, id };
  port2.onmessage = ({ data }) => {
    assert.equal(data, id);
    port2.postMessage(JSON.stringify(evidence));
    port2.close();
  };
  return evidence;
}

test("the independent draft consumes one confirmed handoff, including after a lost receipt", async t => {
  const { remote, writes } = await pair(t);
  for (const { name, change, accepted } of cases) {
    const evidence = await offer(remote);
    const delivery = JSON.stringify({ ...evidence, ...change, source: { ...evidence.source, ...change.source },
      target: { ...evidence.target, ...change.target } });
    const before = writes();
    const run = () => remote.executeHandoff(plan, signal, delivery);
    if (accepted) await run();
    else await assert.rejects(run(), /handoff/, name);
    await assert.rejects(run(), /handoff/, name);
    assert.equal(writes(), before + Number(accepted), name);
  }
});

test("the draft checks its context inside the commit and again at verification", async t => {
  for (const when of ["commit", "receipt"]) {
    const { remote, writes, edit } = await pair(t, when === "commit" ? change => change() : undefined);
    const delivery = JSON.stringify(await offer(remote));
    const run = remote.executeHandoff(plan, signal, delivery);
    if (when === "commit") await assert.rejects(run, /handoff_stale/);
    else {
      const report = await run;
      edit();
      await assert.rejects(remote.verifyDetailed(report, plan, signal), /handoff_stale/);
    }
    assert.equal(writes(), Number(when === "receipt"));
  }
});

test("source releases evidence only once after local verification, while the display and grant are current", async () => {
  assert.equal(typeof bindQueue, "function");
  const { id, source, target, value } = envelope;
  const report = JSON.stringify({ result: { type: "string", value } });
  for (const state of ["ok", "unverified", "revoked", "advanced"]) {
    const grant = { ...source, authorized: () => live };
    let live = true, revision = source.revision;
    const host = bindQueue({
      execute: () => report, verifyDetailed: () => ({ verified: state !== "unverified" }), close() {},
    }, grant, () => ({ value, revision }));
    const { port1, port2 } = new MessageChannel();
    try {
      const plan = { task: envelope.source_task, arguments: {} };
      await host.executeHandoff(plan, signal, { id, target }, [port1]);
      const result = await host.verifyDetailed(report, plan, signal);
      if (state === "unverified") {
        assert.deepEqual(result, { verified: false });
        continue;
      }
      assert.deepEqual(result.handoff, envelope);
      if (state === "revoked") live = false;
      if (state === "advanced") revision = "2";
      const messages = [];
      const closed = new Promise(resolve => port2.addEventListener("close", resolve, { once: true }));
      port2.onmessage = ({ data }) => messages.push(data);
      port2.postMessage(id);
      port2.postMessage(id);
      await closed;
      assert.deepEqual(messages, [state === "ok" ? JSON.stringify(envelope) : null], state);
    } finally { host.close(); port2.close(); }
  }
});

test("a closed evidence channel expires the reservation even before delivery arrives", async t => {
  const host = bindDraft({ close() {} }, { ...envelope.target, authorized: () => true }, () => "0");
  const { port1, port2 } = new MessageChannel();
  const closed = once(port1, "close");
  host.reserveHandoff(envelope.source.visit, port1);
  t.after(() => host.close());
  port2.close();
  await closed;
  const controller = new AbortController();
  const run = host.executeHandoff(plan, controller.signal, JSON.stringify(envelope), []);
  controller.abort();
  await assert.rejects(run, /handoff_spent/);
});

test("an invalid offer releases the transferred endpoint before calling the queue", async () => {
  const host = bindQueue({ execute: () => assert.fail("called"), close() {} }, { authorized: () => true });
  const { port1, port2 } = new MessageChannel();
  const closed = once(port2, "close");
  try {
    await assert.rejects(host.executeHandoff({ task: envelope.source_task }, signal,
      { id: envelope.id, target: envelope.source }, [port1]), /handoff_route/);
    await closed;
  } finally { port1.close(); port2.close(); host.close(); }
});

test("discarding an unclaimed offer blocks late delivery and cannot discard a newer attempt", async t => {
  const { remote, writes } = await pair(t);
  const first = await offer(remote);
  assert.equal(typeof remote.discardHandoff, "function");
  remote.discardHandoff(first.id);
  await assert.rejects(remote.executeHandoff(plan, signal, JSON.stringify(first)), /handoff_spent/);
  const fresh = await offer(remote);
  remote.discardHandoff(first.id);
  await remote.executeHandoff(plan, signal, JSON.stringify(fresh));
  assert.equal(writes(), 1);
});
