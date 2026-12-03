import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { setImmediate as nextTurn, setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { prepareSemanticCatalog } from "@leselang/bridge";
import { loadPageWasm } from "../agent-form.mjs";
import { queueSemantics } from "../queue/catalog.mjs";
import { mountTabGrant, openTabGrant, takeTabInvitation } from "./tab-grant.mjs";

const scope = { page: "draft", task: "save_draft", label: "Save" };
const signal = new AbortController().signal;
const raw = '{"n":18446744073709551615}';
const message = (source, data, ports = []) =>
  Object.assign(new Event("message"), { source, origin: "null", data, ports });

async function until(check, wait = () => delay(5)) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await wait();
  }
  assert.fail("test channel did not settle");
}

function shell(t, host, interceptHello) {
  const opener = Object.assign(new EventTarget(), { location: new URL("file:///apps/tabs.html"), closed: false });
  const tab = Object.assign(new EventTarget(), { closed: false, opener });
  let childKey, issuerKey;
  opener.open = (href, target) => {
    assert.equal(target, "_blank");
    tab.location = new URL(href);
    [childKey, issuerKey] = tab.location.hash.slice("#lese-grant=".length).split(".");
    return tab;
  };
  opener.postMessage = (data, target, ports) => {
    assert.equal(target, "*");
    assert.equal(data.childKey, childKey);
    assert.equal(JSON.stringify(data).includes(issuerKey), false, "a replacement opener must not learn the issuer proof");
    if (interceptHello?.({ opener, tab, data, ports }) === false) return;
    opener.dispatchEvent(message(tab, data, ports));
  };
  tab.postMessage = (data, target) => {
    assert.equal(target, "*");
    assert.ok([childKey, issuerKey].every((key) => !JSON.stringify(data).includes(key)));
    tab.dispatchEvent(message(opener, data));
  };
  tab.top = tab;
  tab.history = { replaceState(_state, _unused, href) { tab.location = new URL(href); } };
  const elements = new Map();
  function element(id) {
    const node = { id, dataset: {}, append() {}, before() {},
      addEventListener(type, listener) { this[type] = listener; } };
    elements.set(id, node);
    return node;
  }
  element("outcome"); element("agent-form");
  globalThis.window = opener;
  const retired = Promise.withResolvers();
  const grant = openTabGrant({ url: "draft.html", ...scope, onRetired: retired.resolve });
  // The real UI attaches its rejection handler before showing the child page.
  grant.ready.catch(() => {});
  globalThis.window = tab;
  globalThis.document = {
    createElement: () => element(Symbol()),
    getElementById: (id) => elements.get(id),
  };
  const key = takeTabInvitation();
  assert.equal(tab.location.hash, "");
  assert.throws(takeTabInvitation, /invalid_tab_invitation/);
  mountTabGrant(host, scope, key);
  t.after(() => {
    tab.dispatchEvent(new Event("pagehide"));
    grant.close();
    delete globalThis.window;
    delete globalThis.document;
  });
  const button = (id) => [...elements.values()].find((e) => e.id === id);
  return { tab, grant, button, outcome: elements.get("outcome"), retired: retired.promise };
}

test("only an explicit document grant opens RPC and revocation retires the already paired tab", async (t) => {
  let calls = 0, closed = 0;
  const host = { describe() { calls++; return raw; }, close() { closed++; } };
  const { grant, button, outcome, retired } = shell(t, host);
  await until(() => !button("grant-tab").disabled);
  button("grant-tab").click({ isTrusted: false });
  assert.equal(outcome.dataset.status, "invited");
  assert.equal(calls, 0);
  button("grant-tab").click({ isTrusted: true });
  const endpoint = await grant.ready;
  assert.equal(await endpoint.describe(signal), raw);
  button("revoke-tab").click({ isTrusted: true });
  assert.equal(await retired, "revoked");
  assert.equal(closed, 1);
  await assert.rejects(endpoint.describe(signal), /page_link_closed/);
  assert.equal(calls, 1);
});

test("a new document at the same window cannot claim an invitation by guessing the child proof", async (t) => {
  const decoy = new MessageChannel();
  const seen = [];
  decoy.port1.onmessage = ({ data }) => seen.push(data);
  t.after(() => { decoy.port1.close(); decoy.port2.close(); });
  const { button, grant } = shell(t, { describe() { return raw; }, close() {} }, ({ opener, tab, data }) => {
    opener.dispatchEvent(message(tab, { ...data, childKey: crypto.randomUUID() }, [decoy.port2]));
  });
  await until(() => !button("grant-tab").disabled);
  button("grant-tab").click({ isTrusted: true });
  assert.equal(await (await grant.ready).describe(signal), raw);
  assert.deepEqual(seen, []);
});

test("a replacement opener with the right window identity but no private issuer proof cannot receive consent", async (t) => {
  let calls = 0;
  const { button, outcome } = shell(t, { describe() { calls++; }, close() {} }, ({ opener, tab, data, ports }) => {
    const { protocol, page, task, epoch } = data;
    tab.dispatchEvent(message(opener, { protocol, page, task, epoch, kind: "issuer" }));
    ports[0].postMessage({ kind: "proof", epoch, issuerKey: crypto.randomUUID() });
    t.after(() => ports[0].close());
    return false;
  });
  await until(() => outcome.dataset.status === "retired");
  assert.equal(button("grant-tab").disabled, true);
  button("grant-tab").click({ isTrusted: true });
  assert.equal(outcome.dataset.status, "retired");
  assert.equal(calls, 0);
});

test("a denied tab never yields a host, and its invitation cannot be consumed twice", async (t) => {
  const { grant, button, retired } = shell(t, { close() {} });
  await until(() => !button("grant-tab").disabled);
  button("deny-tab").click({ isTrusted: true });
  await assert.rejects(grant.ready, /denied/);
  assert.equal(await retired, "denied");
});

test("an unpaired invitation expires if initialization stops before hello", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let closed = 0;
  const { grant, retired, outcome, button } = shell(t, { close() { closed++; } }, ({ ports }) => {
    t.after(() => ports[0].close());
    return false;
  });
  t.mock.timers.tick(20_001);
  await assert.rejects(grant.ready, /timeout/);
  assert.equal(await retired, "timeout");
  assert.equal(outcome.dataset.status, "retired");
  assert.equal(button("grant-tab").disabled, true);
  assert.equal(closed, 1);
});

test("a paired invitation lets the user grant later than the handshake timeout", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { grant, button, outcome } = shell(t, { describe: () => raw, close() {} });
  await until(() => !button("grant-tab").disabled, nextTurn);
  t.mock.timers.tick(60_000);
  assert.equal(outcome.dataset.status, "invited");
  button("grant-tab").click({ isTrusted: true });
  assert.equal(await (await grant.ready).describe(signal), raw);
});

test("a partially paired tab reports a handshake timeout to its launcher", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { grant, retired, button } = shell(t, { close() {} }, ({ tab }) => {
    tab.postMessage = () => {}; // The issuer confirmation has not reached this window.
  });
  t.mock.timers.tick(20_001);
  await assert.rejects(grant.ready, /timeout/);
  assert.equal(await retired, "timeout");
  assert.equal(button("grant-tab").disabled, true);
});

test("closing the tab retires an idle grant even if pagehide never arrives", async (t) => {
  const { tab, button, grant, retired } = shell(t, { close() {} });
  await until(() => !button("grant-tab").disabled);
  button("grant-tab").click({ isTrusted: true });
  const host = await grant.ready;
  tab.closed = true;
  assert.equal(await retired, "closed");
  await assert.rejects(host.describe(signal), /page_link_closed/);
});

test("leaving an authorized document aborts its active host call and fences the late report", async (t) => {
  const start = Promise.withResolvers(), finish = Promise.withResolvers();
  let aborted = false;
  const host = { async execute(_plan, signal) {
    start.resolve();
    signal.addEventListener("abort", () => { aborted = true; }, { once: true });
    return finish.promise;
  }, close() {} };
  const { tab, grant, button, retired } = shell(t, host);
  await until(() => !button("grant-tab").disabled);
  button("grant-tab").click({ isTrusted: true });
  const endpoint = await grant.ready;
  const call = endpoint.execute({}, signal);
  await start.promise;
  tab.dispatchEvent(new Event("pagehide"));
  assert.equal(aborted, true);
  await assert.rejects(call, /document_left/);
  assert.equal(await retired, "document_left");
  finish.resolve(raw);
  await assert.rejects(endpoint.describe(signal), /page_link_closed/);
});

test("a task-scoped Wasm catalog refuses another valid queue program before dispatch", async (t) => {
  const bytes = await readFile(new URL("../../../../target/wasm32-unknown-unknown/release/leselang_registered_wasm.wasm", import.meta.url));
  globalThis.document = { getElementById() { return { textContent: bytes.toString("base64") }; } };
  t.after(() => { delete globalThis.document; });
  const full = await loadPageWasm(queueSemantics);
  const all = prepareSemanticCatalog(await full.describe(signal));
  const { plan } = all.prepare("advance_queue", {});
  const scoped = await loadPageWasm(queueSemantics, "call_ticket");
  const actual = prepareSemanticCatalog(await scoped.describe(signal));
  assert.deepEqual(actual.tasks.map((task) => task.id), ["call_ticket"]);
  const run = { ...plan, scope: { window: "queue", epoch: "example", session: "run_1" },
    onRequest() { assert.fail("ungranted operation was dispatched"); } };
  await assert.rejects(scoped.execute(run, signal), /undeclared task/);
  await assert.rejects(scoped.execute({ ...run, task: "call_ticket" }, signal), /undeclared_plan/);
});
