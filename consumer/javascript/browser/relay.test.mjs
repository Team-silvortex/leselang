import assert from "node:assert/strict";
import { request } from "node:http";
import test from "node:test";
import { checkDraftInterruption } from "./draft-interruption-check.mjs";
import { setTimeout as delay } from "node:timers/promises";
import { prepareSemanticCatalog } from "@leselang/bridge";
import { startBrowserConsumer } from "./server.mjs";
import { createBrowserTransport } from "./transport.mjs";

async function post(url, path, body, options = {}) {
  return fetch(new URL(path, url), {
    method: "POST",
    headers: { origin: new URL(url).origin, "content-type": "application/json", ...options.headers },
    body: JSON.stringify(body),
    signal: options.signal,
  });
}

async function plan(url) {
  const catalog = await fetch(new URL("/api/catalog", url));
  assert.equal(catalog.status, 200);
  const { plan } = prepareSemanticCatalog(await catalog.text())
    .prepare("save_draft", { title: "Relay check" });
  return {
    scope: { window: "draft", epoch: "relay_test", session: "run_1" },
    source: plan.source, arguments: plan.arguments,
    ...(plan.inputMode && { inputMode: plan.inputMode }),
  };
}

async function firstRequest(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  try {
    while (!text.includes("\n")) {
      const { value, done } = await reader.read();
      assert.ok(!done, "stream closed before first request");
      text += decoder.decode(value, { stream: true });
    }
    const frame = JSON.parse(text.slice(0, text.indexOf("\n")));
    assert.equal(frame.kind, "request");
    return frame.request;
  } finally {
    reader.releaseLock();
  }
}

test("the loopback relay admits only its own page and the declared draft program", async (t) => {
  const server = await startBrowserConsumer();
  t.after(() => server.close());
  const start = await plan(server.url);
  const response = await post(server.url, "/api/run", start, { headers: { origin: "https://example.invalid" } });
  assert.equal(response.status, 403);
  await response.text();
  const invalid = await post(server.url, "/api/run", { ...start, source: "fn main() = 42" });
  assert.equal(invalid.status, 400);
  await invalid.text();
  const hostStatus = await new Promise((resolve, reject) => {
    request(new URL("/api/catalog", server.url), { headers: { host: "example.invalid" } }, (res) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode));
    }).on("error", reject).end();
  });
  assert.ok(hostStatus >= 400 && hostStatus < 500, `unexpected Host status ${hostStatus}`);
});

test("overlap, foreign replies and a late reply cannot take over a pending browser run", { timeout: 12_000 }, async (t) => {
  const server = await startBrowserConsumer();
  t.after(() => server.close());
  const start = await plan(server.url);
  const first = new AbortController();
  const second = new AbortController();
  try {
    const run = await post(server.url, "/api/run", start, { signal: first.signal });
    assert.equal(run.status, 200);
    const token = run.headers.get("x-lese-run");
    assert.ok(token);
    const request = await firstRequest(run);
    assert.equal(request.operation, "gui.list");
    const reply = { ...start.scope, transport_version: 1, request_id: request.request_id,
      status: "ok", value: [], error: null };
    const busy = await post(server.url, "/api/run", start);
    assert.equal(busy.status, 409);
    await busy.text();
    for (const [id, body] of [
      ["another-run", reply],
      [token, { ...reply, epoch: "different_epoch" }],
      [token, { ...reply, request_id: reply.request_id + 1 }],
    ]) {
      const refused = await post(server.url, "/api/reply", body, { headers: { "x-lese-run": id } });
      assert.equal(refused.status, 409);
      await refused.text();
    }
    const ok = await post(server.url, "/api/reply", reply, { headers: { "x-lese-run": token } });
    assert.equal(ok.status, 204);
    first.abort();

    // Only retry a busy refusal while the first child closes. A successful
    // start owns a fresh run even when the page supplies the same scope.
    let next;
    for (let attempt = 0; attempt < 100; attempt++) {
      next = await post(server.url, "/api/run", start, { signal: second.signal });
      if (next.status !== 409) break;
      await next.text();
      await delay(20);
    }
    assert.equal(next.status, 200);
    const nextToken = next.headers.get("x-lese-run");
    assert.ok(nextToken && nextToken !== token);
    const nextRequest = await firstRequest(next);
    assert.equal(nextRequest.request_id, reply.request_id);
    const stale = await post(server.url, "/api/reply", reply, { headers: { "x-lese-run": token } });
    assert.equal(stale.status, 409);
    await stale.text();
    const current = await post(server.url, "/api/reply", reply, { headers: { "x-lese-run": nextToken } });
    assert.equal(current.status, 204);
    second.abort();
  } finally {
    first.abort();
    second.abort();
  }
});

for (const closeBeforeSave of [true, false]) {
  test(`closing the native relay ${closeBeforeSave ? "before" : "after"} the save commits preserves the draft`,
    { timeout: 12_000 }, async (t) => {
      const server = await startBrowserConsumer();
      t.after(() => server.close());
      const fetchPage = globalThis.fetch;
      // Node needs the document URL and Origin a browser supplies to fetch.
      t.mock.method(globalThis, "fetch", (path, options) => fetchPage(new URL(path, server.url), {
        ...options, headers: { ...options.headers, origin: new URL(server.url).origin },
      }));
      await checkDraftInterruption(createBrowserTransport(), closeBeforeSave);
    });
}

test("cancelling a stalled response body wakes the relay reader with the caller's reason", { timeout: 2000 }, async (t) => {
  const entered = Promise.withResolvers(), discarded = Promise.withResolvers();
  // Deliver one frame and leave the underlying stream open until its reader cancels.
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"kind":"request","request":{}}\n'));
    },
    cancel(reason) { discarded.resolve(reason); },
  });
  t.mock.method(globalThis, "fetch", async () => new Response(body, { headers: { "x-lese-run": "fixture" } }));
  const controller = new AbortController(), transport = createBrowserTransport();
  const scope = { window: "draft", epoch: "reader", session: "run_1" };
  let notifications = 0;
  const run = transport.execute({ scope, source: "fn main() = true", arguments: {}, onRequest: entered.resolve,
    onInterrupted() { notifications++; transport.cancel(scope); },
  }, controller.signal);
  await entered.promise;
  const reason = new DOMException("Document left", "AbortError");
  controller.abort(reason);
  assert.equal(notifications, 1);
  await assert.rejects(run, error => error === reason);
  assert.equal(await discarded.promise, reason);
  assert.equal(notifications, 1);
});
