import assert from "node:assert/strict";
import { getEventListeners, once } from "node:events";
import { test } from "node:test";
import { connectPage, createPageProxy, exposePage, servePagePort } from "./page-link.mjs";

// Browser shell fixture with real MessagePorts. Window routing is explicit so
// a different document can attempt to introduce its own port during pairing.
async function pair(host, introduce, onRetired, options, bindPort) {
  const owner = new EventTarget();
  const child = new EventTarget();
  const frame = Object.assign(new EventTarget(), { contentWindow: child, isConnected: true });
  const key = crypto.randomUUID();
  function ready(source, origin, data, ports) {
    owner.dispatchEvent(Object.assign(new Event("message"), { source, origin, data, ports }));
  }
  child.parent = {
    postMessage(data, target, ports) {
      assert.equal(target, "*");
      introduce?.({ ready, child, data, ports });
      ready(child, "null", data, ports);
    },
  };
  try {
    globalThis.window = owner;
    const pending = connectPage(frame, "test", key, { onRetired, bindPort });
    globalThis.window = child;
    globalThis.document = { readyState: "complete" };
    exposePage(host, "test", key, options);
    return { frame, endpoint: await pending };
  } finally {
    delete globalThis.window;
    delete globalThis.document;
  }
}

test("a native relay receives only the paired document port and retires on reload", async () => {
  const ports = [];
  let closed = 0;
  const { port1, port2 } = new MessageChannel();
  const { frame, endpoint } = await pair({ async describe() { return "editor"; }, close() {} },
    ({ ready, child, data }) => ready(child, "null", { ...data, key: crypto.randomUUID() }, [port2]),
    () => { closed++; }, undefined, (port, live, retire) => {
      ports.push(port);
      return createPageProxy(port, live, retire);
    });
  try {
    assert.equal(ports.length, 1);
    assert.notEqual(ports[0], port2);
    assert.equal(await endpoint.describe(new AbortController().signal), "editor");
    frame.dispatchEvent(new Event("load"));
    assert.equal(closed, 1);
    await assert.rejects(endpoint.describe(new AbortController().signal), /page_link_closed/);
  } finally { endpoint.close(); port1.close(); port2.close(); }
});

test("a native relay that cannot attach rejects pairing and closes the editor", { timeout: 2000 }, async t => {
  const stopped = Promise.withResolvers();
  const unavailable = new Error("relay_unavailable");
  const joining = pair({ close: stopped.resolve }, undefined, undefined, undefined,
    port => { t.after(() => port.close()); throw unavailable; });
  await assert.rejects(joining, error => error === unavailable);
  await stopped.promise;
});

test("a document replacement retires its discovery registration exactly once", async () => {
  let retired = 0;
  const { frame, endpoint } = await pair({ close() {} }, undefined, () => { retired++; });
  frame.dispatchEvent(new Event("load"));
  endpoint.close();
  assert.equal(retired, 1);
});

test("closing a joining application detaches the pending introduction immediately", async () => {
  const owner = new EventTarget();
  const frame = Object.assign(new EventTarget(), { contentWindow: new EventTarget(), isConnected: true });
  const joining = new AbortController();
  globalThis.window = owner;
  try {
    for (let i = 0; i < 2; i++) {
      const ready = connectPage(frame, "test", crypto.randomUUID(), { signal: joining.signal });
      const stopped = assert.rejects(ready, /document_left/);
      joining.abort();
      const pending = getEventListeners(owner, "message").length + getEventListeners(owner, "pagehide").length;
      owner.dispatchEvent(new Event("pagehide"));
      await stopped;
      assert.equal(pending, 0);
    }
  } finally { delete globalThis.window; }
});

test("pairing accepts only the named opaque document and keeps verification on its port", async () => {
  const raw = '{"n":18446744073709551615}';
  const seen = [];
  const plan = { task: "queued", source: "fn main() = 2", arguments: {} };
  const host = {
    async describe() { return raw; },
    async execute(actual) { assert.deepEqual(actual, plan); return raw; },
    verifyDetailed(report, actual) {
      seen.push({ report, actual });
      return { verified: false, diagnostic: { code: "predicate_failed", predicate: "display_matches" } };
    },
    close() {},
  };
  const channels = [];
  const { endpoint } = await pair(host, ({ ready, child, data }) => {
    for (const [source, origin, message] of [
      [{}, "null", data], [child, "https://other.invalid", data], [child, "null", { ...data, page: "other" }],
      [child, "null", { ...data, key: crypto.randomUUID() }],
    ]) {
      const channel = new MessageChannel();
      channels.push(channel);
      // If incorrectly accepted, the forged endpoint responds immediately.
      channel.port2.onmessage = ({ data: call }) =>
        channel.port2.postMessage({ kind: "result", id: call.id, value: "wrong document" });
      ready(source, origin, message, [channel.port1]);
    }
  });
  try {
    const { signal } = new AbortController();
    assert.equal(await endpoint.describe(signal), raw);
    const report = await endpoint.execute(plan, signal);
    const check = await endpoint.verifyDetailed(report, plan, signal);
    assert.deepEqual(check, { verified: false, diagnostic: { code: "predicate_failed", predicate: "display_matches" } });
    assert.deepEqual(seen, [{ report: raw, actual: plan }]);
  } finally {
    endpoint.close();
    for (const channel of channels) { channel.port1.close(); channel.port2.close(); }
  }
});

test("cancellation waits for the owning host to settle and a frame reload retires that endpoint", async () => {
  const started = Promise.withResolvers();
  const aborted = Promise.withResolvers();
  const release = Promise.withResolvers();
  const retired = Promise.withResolvers();
  const host = {
    describe() { return "{}"; },
    async execute(_plan, signal) {
      signal.addEventListener("abort", aborted.resolve, { once: true });
      started.resolve();
      await release.promise;
      return "{}";
    },
    close: retired.resolve,
  };
  const { endpoint, frame } = await pair(host);
  const controller = new AbortController();
  try {
    const call = endpoint.execute({}, controller.signal);
    await started.promise;
    controller.abort();
    await aborted.promise;
    const { signal } = new AbortController();
    await assert.rejects(endpoint.describe(signal), /page_link_busy/);
    release.resolve();
    await assert.rejects(call);
    assert.equal(await endpoint.describe(signal), "{}");
    frame.dispatchEvent(new Event("load"));
    await retired.promise;
    await assert.rejects(endpoint.describe(signal), /page_link_closed/);
  } finally {
    release.resolve();
    endpoint.close();
  }
});

test("verification on a page port stays bound to the signal of the completed write", async () => {
  let writes = 0, reads = 0;
  let pauseRead;
  const { endpoint } = await pair({
    execute() { return String(++writes); },
    async verifyDetailed(report, _plan, signal) {
      reads++;
      if (pauseRead) await pauseRead(signal);
      return { verified: String(writes) === report };
    },
    close() {},
  });
  const signal = new AbortController().signal;
  const interrupted = { verified: false, diagnostic: { code: "verification_interrupted" } };
  const release = Promise.withResolvers();
  try {
    const first = new AbortController();
    const report = await endpoint.execute({}, first.signal);
    first.abort();
    assert.deepEqual(await endpoint.verifyDetailed(report, {}, signal), interrupted);
    assert.equal(await endpoint.verify(report, {}, signal), false);
    assert.equal(reads, 0);
    assert.equal(writes, 1);

    const second = new AbortController(), reading = Promise.withResolvers();
    const secondReport = await endpoint.execute({}, second.signal);
    pauseRead = (signal) => { reading.resolve(signal); return release.promise; };
    const check = endpoint.verifyDetailed(secondReport, {}, signal);
    const remoteSignal = await reading.promise;
    const stopped = once(remoteSignal, "abort");
    second.abort();
    await stopped;
    await assert.rejects(endpoint.execute({}, signal), /page_link_busy/);
    release.resolve();
    assert.deepEqual(await check, interrupted);
    assert.equal(writes, 2);

    const skipped = new AbortController();
    await endpoint.execute({}, skipped.signal);
    const latest = await endpoint.execute({}, signal);
    skipped.abort();
    assert.equal(await endpoint.verify(latest, {}, signal), true);
    assert.equal(writes, 4);
    assert.equal(reads, 2);
  } finally { release.resolve(); endpoint.close(); }
});

test("leaving the launcher while an embedded page loads retires the pending connection", async () => {
  const owner = new EventTarget(), child = new EventTarget();
  const frame = Object.assign(new EventTarget(), { contentWindow: child, isConnected: true });
  const key = crypto.randomUUID(), channel = new MessageChannel();
  globalThis.window = owner;
  try {
    const connection = connectPage(frame, "draft", key);
    owner.dispatchEvent(new Event("pagehide"));
    owner.dispatchEvent(Object.assign(new Event("message"), { source: child, origin: "null",
      data: { protocol: "lese-workflow-page-v1", page: "draft", key }, ports: [channel.port1] }));
    await assert.rejects(connection, /document_left/);
  } finally {
    channel.port1.close(); channel.port2.close();
    delete globalThis.window;
  }
});

test("either side of a pending RPC retires on peer port close without a final message", async () => {
  for (const leaving of ["host", "launcher"]) {
    const { port1, port2 } = new MessageChannel();
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    let hostClosed = 0, proxyClosed = 0, writes = 0;
    globalThis.window = new EventTarget();
    const closeHost = servePagePort({
      async execute(_plan, signal) {
        entered.resolve(signal);
        await release.promise;
        signal.throwIfAborted();
        writes++;
        return "{}";
      },
      close() { hostClosed++; },
    }, port1);
    const endpoint = createPageProxy(port2, () => true, () => { proxyClosed++; });
    const result = endpoint.execute({}, new AbortController().signal).catch(error => error.message);
    try {
      const signal = await entered.promise;
      const peerClose = once(leaving === "host" ? port2 : port1, "close");
      (leaving === "host" ? port1 : port2).close();
      await peerClose;
      if (leaving === "launcher") {
        assert.equal(signal.aborted, true);
        assert.equal(hostClosed, 1);
        release.resolve();
        await new Promise(setImmediate);
        assert.equal(writes, 0);
      } else {
        assert.equal(proxyClosed, 1);
        assert.equal(await result, "page_link_closed");
      }
    } finally {
      closeHost();
      endpoint.close();
      release.resolve();
      delete globalThis.window;
    }
  }
});

test("a cancellation observed before a delayed call keeps it out of the application", async () => {
  const { port1, port2 } = new MessageChannel();
  let writes = 0;
  globalThis.window = new EventTarget();
  const close = servePagePort({ execute() { writes++; return "{}"; }, close() {} }, port1);
  delete globalThis.window;
  try {
    const result = once(port2, "message");
    port2.postMessage({ kind: "cancel", id: 1 });
    port2.postMessage({ kind: "call", method: "execute", id: 1,
      deadline: performance.timeOrigin + performance.now() + 10_000, plan: "{}" });
    const [reply] = await result;
    assert.equal(writes, 0);
    assert.equal(reply.kind, "error");
    const next = once(port2, "message");
    port2.postMessage({ kind: "call", method: "execute", id: 2,
      deadline: performance.timeOrigin + performance.now() + 10_000, plan: "{}" });
    assert.equal((await next)[0].kind, "result");
    assert.equal(writes, 1);
  } finally { close(); port2.close(); }
});

test("a page execution can report bounded runtime metadata without changing the result or enabling later calls", async () => {
  const { createSessionLog } = await import("@leselang/bridge");
  const rows = [];
  const log = createSessionLog({ sessionId: "local", minLevel: "debug", sink: row => rows.push(row) });
  const observed = [];
  const { endpoint } = await pair({
    async execute(_, _signal, session) {
      observed.push(session?.sessionId);
      session?.acceptRuntimeLine(JSON.stringify({ kind: "lese_log", schema_version: 1,
        session_id: "local", event: "session_started", level: "info", arguments: "should stay private" }));
      return "report";
    },
    close() {},
  }, undefined, undefined, { runtimeLogs: true });
  try {
    const signal = new AbortController().signal;
    assert.equal(await endpoint.execute({}, signal, log), "report");
    assert.equal(await endpoint.execute({}, signal), "report");
    assert.deepEqual(observed, ["local", undefined]);
    assert.deepEqual(rows, [{ kind: "lese_log", schema_version: 1, session_id: "local", event: "session_started", level: "info" }]);
  } finally { endpoint.close(); }
});

test("a subscriber alone cannot turn on runtime collection in a page that did not opt in", async () => {
  const { createSessionLog } = await import("@leselang/bridge");
  const log = createSessionLog({ sessionId: "caller", minLevel: "debug", sink: () => {} });
  const { endpoint } = await pair({
    execute(_, _signal, session) { return session ? "logged" : "unlogged"; },
    close() {},
  });
  try {
    assert.equal(await endpoint.execute({}, new AbortController().signal, log), "unlogged");
  } finally { endpoint.close(); }
});
