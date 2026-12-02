import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { checkRegisteredModule, clickElement } from "./chrome-page.mjs";

async function until(probe, label, timeout = 10_000) {
  const deadline = performance.now() + timeout;
  do {
    const value = await probe();
    if (value) return value;
    await delay(25);
  } while (performance.now() < deadline);
  throw new Error(`Timed out waiting for ${label}`);
}

const observeDraftEvents = `
  globalThis.draftEvents = { input: 0, click: 0 };
  document.addEventListener("input", (event) => {
    if (event.target.id === "draft-title") draftEvents.input++;
  }, true);
  document.addEventListener("click", (event) => {
    if (event.target.id === "save") draftEvents.click++;
  }, true);
`;

// Pause each real popup before its first navigation. A later attachment could
// miss early resource requests or allow one tab to start with networking on.
export async function withOfflineTabs(browser, url, exercise) {
  const { browserContextId } = await browser.command("Target.createBrowserContext");
  const { sessionId: root } = await browser.command("Target.attachToBrowserTarget");
  const pages = new Map();
  const watchers = [];
  const requests = [];
  const files = new Set(["tab-workflow.html", "draft.html", "queue.html"].map((name) => new URL(name, url).href));
  async function attach({ sessionId, targetInfo }) {
    const send = (method, params) => browser.command(method, params, sessionId);
    watchers.push(browser.watch(sessionId, (method, data) => {
      const address = method === "Network.requestWillBeSent" ? data.request.url
        : method === "Network.webSocketCreated" ? data.url : undefined;
      if (address && /^(?:file|https?|wss?):/i.test(address)) {
        const resource = new URL(address);
        resource.hash = "";
        if (!files.has(resource.href)) requests.push(resource.href);
      }
    }));
    await send("Network.enable");
    await send("Network.setCacheDisabled", { cacheDisabled: true });
    await send("Network.emulateNetworkConditions", {
      offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0,
    });
    await send("Page.enable");
    await send("Page.addScriptToEvaluateOnNewDocument", { source: observeDraftEvents, worldName: "lese-tab-evidence" });
    await send("Runtime.runIfWaitingForDebugger");
    async function read(expression, contextId) {
      const reply = await send("Runtime.evaluate", { expression, contextId, returnByValue: true, awaitPromise: true });
      if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
      return reply.result.value;
    }
    return {
      targetId: targetInfo.targetId, openerId: targetInfo.openerId, send, read,
      wait: (expression, label, timeout) => until(() => read(expression), label, timeout),
      async click(selector) {
        await send("Page.bringToFront");
        await clickElement(send, read, selector);
      },
      async events() {
        const { frameTree } = await send("Page.getFrameTree");
        const { executionContextId } = await send("Page.createIsolatedWorld", {
          frameId: frameTree.frame.id, worldName: "lese-tab-evidence",
        });
        return read("draftEvents", executionContextId);
      },
      checkWasm: () => checkRegisteredModule(send),
    };
  }
  watchers.push(browser.watch(root, (method, event) => {
    if (method !== "Target.attachedToTarget") return;
    if (event.targetInfo.browserContextId === browserContextId) {
      const page = attach(event);
      page.catch(() => {}); // Surface attachment failures when awaiting this page.
      pages.set(event.targetInfo.targetId, page);
    } else if (event.waitingForDebugger) {
      void browser.command("Runtime.runIfWaitingForDebugger", {}, event.sessionId).catch(() => {});
    }
  }));
  try {
    await browser.command("Target.setAutoAttach", {
      autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: "page" }, { exclude: true }],
    }, root);
    const { targetId } = await browser.command("Target.createTarget", { url: "about:blank", browserContextId });
    const launcher = await until(() => pages.get(targetId), "the launcher CDP session");
    const navigation = await launcher.send("Page.navigate", { url: url.href });
    assert.ok(!navigation.errorText, navigation.errorText);
    await launcher.wait('!!document.querySelector("#open-queue:enabled")', "the launcher");
    assert.equal(await launcher.read("navigator.onLine"), false);
    async function open(name) {
      const previous = new Set(pages.keys());
      await launcher.click(`#open-${name}`);
      const tab = await until(() => {
        const entry = [...pages].find(([id]) => !previous.has(id));
        return entry?.[1];
      }, `new ${name} target`);
      await tab.wait('!!document.querySelector("#grant-tab:enabled")', `${name} grant prompt`);
      assert.equal(tab.openerId, targetId);
      assert.equal(await tab.read("window.top === window && !!window.opener"), true);
      assert.equal(await tab.read("location.pathname"), new URL(name + ".html", url).pathname);
      assert.equal(await tab.read("navigator.onLine"), false);
      await tab.checkWasm();
      return tab;
    }
    const result = await exercise({ launcher, open, closeTab: (tab) => browser.command("Target.closeTarget", { targetId: tab.targetId }) });
    assert.deepEqual(requests, [], "The offline tabs may only load their three local HTML files");
    return result;
  } finally {
    for (const unwatch of watchers) unwatch();
    try { await browser.command("Target.detachFromTarget", { sessionId: root }); }
    finally { await browser.command("Target.disposeBrowserContext", { browserContextId }); }
  }
}
