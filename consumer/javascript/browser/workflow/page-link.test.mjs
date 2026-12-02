import assert from "node:assert/strict";
import { test } from "node:test";
import { connectPage, exposePage } from "./page-link.mjs";

// Browser shell fixture with real MessagePorts. Window routing is explicit so
// a different document can attempt to introduce its own port during pairing.
async function pair(host, introduce) {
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
    const pending = connectPage(frame, "test", key);
    globalThis.window = child;
    globalThis.document = { readyState: "complete" };
    exposePage(host, "test", key);
    return { frame, endpoint: await pending };
  } finally {
    delete globalThis.window;
    delete globalThis.document;
  }
}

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
