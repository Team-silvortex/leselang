// Submit agent commands through the rendered form and read each application's
// actual DOM independently of its Lese reports.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startBrowserConsumer } from "./server.mjs";
import { launchChrome, withAgentPage } from "./chrome-test.mjs";
import { runDraftDecisions } from "./draft-decision-acceptance.mjs";
import { runQueue } from "./queue-acceptance.mjs";
import { runIndependentTabs } from "./tabs-acceptance.mjs";
import { runPageWorkflow } from "./workflow-acceptance.mjs";
import { runDirectory } from "./directory/acceptance.mjs";

async function runScenario(browser, url, { title, expected, acknowledgement }, browserContextId) {
  return withAgentPage(browser, url, browserContextId, async ({ read, submit }) => {
    const domState = `({
      draft: document.querySelector("#draft-title").value,
      saved: document.querySelector("#saved-title").textContent,
      count: document.querySelector("#save-count").textContent,
      acknowledgement: document.querySelector("#acknowledgement").textContent
    })`;
    const before = await read(domState);
    assert.deepEqual(before, { draft: "", saved: "", count: "0", acknowledgement: "idle" });
    const outcome = await submit(`task save_draft:${title}`);
    const observed = { ...outcome, ...await read(domState) };
    assert.equal(observed.status, expected, observed.outcome);
    assert.equal(observed.partial, String(expected === "failed"));
    assert.equal(observed.draft, title);
    assert.equal(observed.saved, title);
    assert.equal(observed.count, "1");
    assert.equal(observed.acknowledgement, acknowledgement);
    if (expected === "failed") assert.equal(observed.reason, "save_acknowledged", observed.outcome);
    for (const operation of ["gui.find", "gui.observe", "gui.set_text", "gui.click"]) {
      assert.ok(observed.source.includes(operation), `Missing generated ${operation}`);
    }
    assert.ok(!observed.source.includes(title), "The title belongs in the program arguments");
    const report = JSON.parse(observed.report);
    assert.equal(report.kind, "javascript_task_run");
    assert.equal(report.profile, "javascript.registered");
    assert.equal(report.effects, 10);
    assert.ok(report.fuel_remaining > 0 && report.fuel_remaining < 10_000);
    assert.deepEqual(report.result, { type: "string", value: title });
    for (const [snapshot, dom] of [[report.objects_before, before], [report.objects_after, observed]]) {
      const control = (id) => snapshot.find((item) => item.identifier === id);
      assert.equal(control("title").value, dom.draft);
      assert.equal(control("save").value, dom.saved);
      assert.equal(control("save").clicks, Number(dom.count));
      assert.equal(control("receipt").value, dom.acknowledgement);
    }
    // Both transports return the canonical Rust report. Keep the raw text for
    // parity too; reparsing a report through JavaScript could round integers.
    return { before, observed, summary: {
      status: observed.status, predicate: observed.reason, saved: observed.saved,
      saves: Number(observed.count), acknowledgement, effects: report.effects, fuel_remaining: report.fuel_remaining,
    } };
  });
}

const cases = {
  success: { title: '草稿 "A" ✓', expected: "verified", acknowledgement: "confirmed" },
  failure: { title: "保留的草稿 B", expected: "failed", acknowledgement: "pending" },
};

function scenarioUrl(base, name) {
  const url = new URL(base);
  if (name === "failure") url.searchParams.set("scenario", "verification-failure");
  return url;
}

const args = process.argv.slice(2);
if (args.length > 1 || (args.length && args[0] !== "--wasm")) {
  throw new Error("Usage: node acceptance.mjs [--wasm]");
}
const profile = await mkdtemp(join(tmpdir(), "leselang-browser-"));
let app, browser;
try {
  app = await startBrowserConsumer();
  browser = launchChrome(profile);
  const version = await browser.command("Browser.getVersion");
  const native = {};
  const output = { browser: version.product };
  for (const [name, scenario] of Object.entries(cases)) {
    native[name] = await runScenario(browser, scenarioUrl(app.url, name), scenario);
    output[name] = native[name].summary;
  }
  if (args[0] === "--wasm") {
    await app.close();
    app = null;
    const { browserContextId } = await browser.command("Target.createBrowserContext");
    const artifact = new URL("../../../target/browser-wasm/draft.html", import.meta.url);
    output.wasm = {};
    try {
      for (const [name, scenario] of Object.entries(cases)) {
        const wasm = await runScenario(browser, scenarioUrl(artifact, name), scenario, browserContextId);
        assert.deepEqual(wasm, native[name], `Offline Wasm diverged from the native ${name} run`);
        output.wasm[name] = wasm.summary;
      }
      output.decisions = await runDraftDecisions(browser, new URL("draft-decision.acceptance.html", artifact), browserContextId);
      const queue = new URL("queue.html", artifact);
      output.queue = {};
      for (const name of ["success", "failure"]) {
        output.queue[name] = await runQueue(browser, scenarioUrl(queue, name), browserContextId, name);
      }
      const workflow = new URL("workflow.html", artifact);
      output.workflow = {};
      for (const name of ["success", "failure"]) {
        output.workflow[name] = await runPageWorkflow(browser, scenarioUrl(workflow, name), browserContextId, name);
      }
      output.directory = await runDirectory(browser, new URL("directory.html", artifact), browserContextId);
    } finally { await browser.command("Target.disposeBrowserContext", { browserContextId }); }
    output.tabs = await runIndependentTabs(browser, new URL("tab-workflow.html", artifact));
    const { runNativeDraft } = await import("./native/acceptance.mjs");
    output.nativeHandoff = await runNativeDraft(browser);
  }
  console.log(JSON.stringify(output, null, 2));
} finally {
  try { await browser?.close(); }
  finally {
    try { await app?.close(); }
    finally { await rm(profile, { recursive: true, force: true, maxRetries: 3 }); }
  }
}
