import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

// Chrome may put an opaque sandboxed srcdoc frame in a separate renderer.
// Pause new iframe targets until their network and runtime observation is active.
export async function withBrowserPage(browser, url, browserContextId, exercise, { observeFrames = false } = {}) {
  const offline = url.protocol === "file:";
  const { targetId } = await browser.command("Target.createTarget", { url: "about:blank", browserContextId });
  const watchers = [];
  const childSessions = new Map();
  const pageContexts = new Map();
  const resourceRequests = [];
  let observerError;
  try {
    const { sessionId } = await browser.command("Target.attachToTarget", { targetId, flatten: true });
    const command = (session, method, params) => browser.command(method, params, session);
    const send = (method, params) => command(sessionId, method, params);

    async function observe(session) {
      watchers.push(browser.watch(session, (method, params) => {
        if (method === "Target.attachedToTarget" && params.targetInfo.type === "iframe") {
          childSessions.set(params.targetInfo.targetId, params.sessionId);
          observe(params.sessionId)
            .then(() => command(params.sessionId, "Runtime.runIfWaitingForDebugger"))
            .catch((error) => { observerError = error; });
        }
        if (method === "Runtime.executionContextCreated" && params.context.auxData?.isDefault) {
          pageContexts.set(params.context.auxData.frameId, { session, id: params.context.id });
        }
        const address = method === "Network.requestWillBeSent" ? params.request.url
          : method === "Network.webSocketCreated" ? params.url : undefined;
        if (address && (/^(?:http|ws)s?:/i.test(address) || (address.startsWith("file:") && address !== url.href))) {
          resourceRequests.push(address);
        }
      }));
      await command(session, "Network.enable");
      await command(session, "Runtime.enable");
      await command(session, "Network.setCacheDisabled", { cacheDisabled: true });
      if (offline || session !== sessionId) await command(session, "Network.emulateNetworkConditions", {
        offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0,
      });
      if (observeFrames) await command(session, "Target.setAutoAttach", {
        autoAttach: true, waitForDebuggerOnStart: true, flatten: true,
        filter: [{ type: "iframe" }, { exclude: true }],
      });
    }
    if (offline || observeFrames) await observe(sessionId);
    const navigation = await send("Page.navigate", { url: url.href });
    assert.ok(!navigation.errorText, navigation.errorText);

    async function read(expression, session = sessionId, contextId) {
      if (observerError) throw observerError;
      const result = await command(session, "Runtime.evaluate", { expression, contextId, returnByValue: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
      return result.result.value;
    }
    async function waitFor(expression, label) {
      const deadline = Date.now() + 20_000;
      while (Date.now() < deadline) {
        if (await read(expression)) return;
        await delay(50);
      }
      throw new Error(`Timed out waiting for ${label}: ${await read("document.body?.innerText?.slice(0, 1200)")}`);
    }
    const click = (selector) => clickElement(send, read, selector);
    async function checkFrameModule(frameId) {
      const context = pageContexts.get(frameId);
      assert.ok(context, `Missing application realm for frame ${frameId}`);
      await checkRegisteredModule((method, params) => command(context.session, method, params), context.id);
    }
    // Obtain the document for this exact iframe element. Application JS
    // cannot read the opaque document from its parent. The test's DevTools
    // world reads the child's visible fields independently of the host RPC.
    async function openFrame(selector) {
      const { root } = await send("DOM.getDocument", { depth: 0 });
      const { nodeId } = await send("DOM.querySelector", { nodeId: root.nodeId, selector });
      const { node } = await send("DOM.describeNode", { nodeId, depth: 0 });
      assert.ok(node.frameId, `Missing live document for ${selector}`);
      const session = childSessions.get(node.frameId) ?? sessionId;
      const { executionContextId } = await command(session, "Page.createIsolatedWorld", {
        frameId: node.frameId, worldName: "lese-acceptance",
      });
      const readFrame = (expression) => read(expression, session, executionContextId);
      assert.equal(await readFrame("origin"), "null", `${selector} must be an opaque sandbox`);
      if (offline || session !== sessionId) {
        assert.equal(await readFrame("navigator.onLine"), false, `${selector} must run offline`);
      }
      if (!offline) assert.match(await readFrame('document.querySelector("meta[http-equiv]").content'), /connect-src 'none'/);
      await checkFrameModule(node.frameId);
      return readFrame;
    }
    const result = await exercise({ read, waitFor, send, click, openFrame });
    if (offline) {
      assert.equal(await read("navigator.onLine"), false, "The file must open offline");
      if (!observeFrames) {
        const { frameTree } = await send("Page.getFrameTree");
        await checkFrameModule(frameTree.frame.id);
      }
      assert.deepEqual(resourceRequests, [], "The offline file requested a network resource or sibling file");
    } else if (observeFrames) {
      assert.deepEqual(resourceRequests.filter(address => new URL(address).origin !== url.origin), [],
        "The paired application contacted another origin");
    }
    return result;
  } finally {
    for (const unwatch of watchers) unwatch();
    await browser.command("Target.closeTarget", { targetId });
  }
}

export async function clickElement(send, read, selector) {
  const point = await read(`(() => {
    const button = document.querySelector(${JSON.stringify(selector)});
    button.scrollIntoView({block: "center"});
    const rect = button.getBoundingClientRect();
    return {x: rect.x + rect.width / 2, y: rect.y + rect.height / 2};
  })()`);
  for (const type of ["mousePressed", "mouseReleased"]) {
    await send("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 });
  }
}

export async function checkRegisteredModule(send, contextId) {
  const objectGroup = "lese-wasm-inspection";
  // V8 may reuse compiled code between the two identical modules. Inspect
  // retained WebAssembly.Module objects with this document's own prototype
  // instead of counting Debugger.scriptParsed events across renderers.
  try {
    const { result } = await send("Runtime.evaluate", {
      expression: "WebAssembly.Module.prototype", contextId, objectGroup,
    });
    const { objects } = await send("Runtime.queryObjects", {
      prototypeObjectId: result.objectId, objectGroup,
    });
    const { result: found } = await send("Runtime.callFunctionOn", {
      objectId: objects.objectId, returnByValue: true, functionDeclaration: `function () {
        return this.some((module) => {
          const exports = WebAssembly.Module.exports(module);
          const imports = WebAssembly.Module.imports(module);
          return ["lese_run", "lese_describe"].every((name) =>
            exports.some((entry) => entry.kind === "function" && entry.name === name))
            && ["exchange", "is_live"].every((name) => imports.some((entry) =>
              entry.kind === "function" && entry.module === "lese" && entry.name === name));
        });
      }`,
    });
    assert.equal(found.value, true, "The document must own the compiled registered Wasm module");
  } finally {
    await send("Runtime.releaseObjectGroup", { objectGroup });
  }
}
