import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { launchChrome } from "../consumer/javascript/browser/chrome-test.mjs";
import { checkRegisteredModule, withBrowserPage } from "../consumer/javascript/browser/chrome-page.mjs";

const live = process.argv.includes("--live");
const root = new URL("../target/lese-site/", import.meta.url);
const languages = [["index.html", "en"], ["zh.html", "zh-CN"]];
const types = { js: "text/javascript", html: "text/html", css: "text/css", wasm: "application/wasm", svg: "image/svg+xml", png: "image/png" };

async function preview() {
  const files = new Set(await readdir(root));
  const server = createServer(async (request, response) => {
    const file = request.url === "/leselang/" ? "index.html" : request.url?.match(/^\/leselang\/([\w.-]+)$/)?.[1];
    if (!files.has(file)) return response.writeHead(404).end();
    response.writeHead(200, { "Content-Type": types[file.split(".").at(-1)] });
    response.end(await readFile(new URL(file, root)));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server;
}

async function exercise({ read, click, send, waitFor }, lang) {
  await waitFor('document.readyState === "complete" && document.querySelector("#playground") !== null', "page");
  assert.equal(await read("document.documentElement.lang"), lang);
  assert.equal(await read('document.querySelector("#lab")?.hidden'), false, "the Wasm playground should be available");
  const resources = 'performance.getEntriesByType("resource").filter(r => r.name.split("?")[0].endsWith(".wasm")).length';
  assert.equal(await read(resources), 0, "reading the site should not load Wasm");
  const desktop = await read("[innerWidth, innerHeight]");
  // Chrome can acknowledge an override before the renderer applies the resize.
  const waitForViewport = (width, height) => waitFor(
    `innerWidth === ${width} && innerHeight === ${height}`, `${lang} viewport ${width}×${height}`,
  );
  for (const width of [1440, 768, 390, 320]) {
    await send("Emulation.setDeviceMetricsOverride", { width, height: 870, deviceScaleFactor: 1, mobile: width < 450 });
    await waitForViewport(width, 870);
    assert.equal(await read("document.documentElement.scrollWidth <= innerWidth"), true, `${lang} overflow at ${width}`);
    assert.equal(await read('document.querySelector("#commands").parentElement.scrollWidth <= document.querySelector("#commands").parentElement.clientWidth'),
      true, `${lang} quick start commands clipped at ${width}`);
  }
  if (lang === "en") {
    await send("Emulation.clearDeviceMetricsOverride");
    await waitForViewport(...desktop);
  }
  for (const [mode, receipt, observed, writes, verified] of [
    ["grant", "ok", "done", "1", "true"],
    ["read", "rejected", "pending", "0", "false"],
    ["lost", "uncertain", "done", "1", "false"],
    ["grant", "ok", "done", "1", "true"],
  ]) {
    await click(`input[value="${mode}"] + span`);
    assert.equal(await read('document.querySelector("input[name=case]:checked").value'), mode);
    assert.equal(await read('document.querySelector("#lab").dataset.state'), "idle");
    assert.equal(await read('document.querySelector("#trace").hidden'), true);
    await click("#run");
    await waitFor('document.querySelector("#lab").dataset.state !== "running"', "review result");
    assert.equal(await read('document.querySelector("#lab").dataset.state'), "complete");
    assert.deepEqual(await read('["receipt","observed","writes","verified"].map(id => document.getElementById(id).textContent)'),
      [receipt, observed, writes, verified]);
    assert.equal(await read('document.querySelector("#status").dataset.value'), observed);
    assert.match(await read('document.querySelector("#action-source").textContent'), /gui\.click/);
    assert.doesNotMatch(await read('document.querySelector("#read-source").textContent'), /gui\.click/);
    assert.equal(await read('document.documentElement.scrollWidth <= innerWidth'), true);
  }
  assert.equal(await read(resources), 1);
  await checkRegisteredModule(send);
  await click("#trace summary");
  assert.equal(await read('document.querySelector("#trace").open'), true);
  assert.equal(await read('document.documentElement.scrollWidth <= innerWidth'), true);
  if (!live) {
    await send("Page.enable");
    await send("Page.addScriptToEvaluateOnNewDocument", { source: "WebAssembly.Suspending = undefined" });
    await send("Page.reload", { ignoreCache: true });
    await waitFor('document.readyState === "complete" && typeof WebAssembly.Suspending === "undefined"', "browser without JSPI");
    assert.equal(await read('document.querySelector("#fallback").hidden'), false);
    assert.equal(await read('document.querySelector("#lab").hidden'), true);
    assert.equal(await read('document.querySelector(".actions .button").textContent.trim()'),
      lang === "en" ? "View example" : "查看示例");
    assert.equal(await read(resources), 0);
  }
}

const server = live ? null : await preview();
const base = live ? "https://team-silvortex.github.io/leselang/" : `http://127.0.0.1:${server.address().port}/leselang/`;
const profile = await mkdtemp(join(tmpdir(), "lese-home-"));
const browser = launchChrome(profile);
try {
  const { browserContextId } = await browser.command("Target.createBrowserContext");
  for (const [name, lang] of languages) {
    const url = new URL(name === "index.html" ? "." : name, base);
    await withBrowserPage(browser, url, browserContextId, page => exercise(page, lang));
    console.log(url.href, lang, "passed layouts, lazy loading, GUI receipts, fresh reads and repeat runs");
  }
} finally {
  await browser.close();
  server?.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 4 });
}
