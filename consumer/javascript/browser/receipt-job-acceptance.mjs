// Headless integration fixture. DevTools connects the two test pages to the
// same application service. Neither page exposes an HTTP or worker endpoint.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createGuardedSubmitApplication, guardedSubmitSource } from "../agent/guarded-submit.mjs";
import { runGuardedProgram } from "../agent/guarded-submit-worker.mjs";
import { createJobService, openJobWindow } from "../agent/receipt-jobs.mjs";
import { createReceiptView } from "../agent/receipt-view.mjs";
import { withBrowserPage } from "./chrome-page.mjs";
import { launchChrome } from "./chrome-test.mjs";

const { sources, previous, current } = JSON.parse(await readFile(
  new URL("../../../fixtures/application-operations/receipt-jobs.json", import.meta.url), "utf8"));

function pageUrl(editor) {
  const controls = editor
    ? '<label>Value <input id="draft"></label><button id="confirm">Confirm draft</button><button id="submit">Submit</button>'
    : '<button id="readGrant">Allow task observation</button>';
  const html = `<!doctype html><meta charset="utf-8"><title>Receipt tracking fixture</title>
    ${controls}<output id="status"></output><output id="result"></output>
    <script>
      const events = [];
      document.addEventListener("input", e => events.push({id:e.target.id, value:e.target.value, trusted:e.isTrusted}));
      document.addEventListener("click", e => {
        if (e.target.matches("button")) events.push({id:e.target.id, trusted:e.isTrusted});
      });
    </script>`;
  return new URL("data:text/html;charset=utf-8," + encodeURIComponent(html));
}

// Transfer actual browser events to the application handlers at a deterministic
// boundary, so a user edit can land between the VM's observe and click.
async function takeEvent(page, id) {
  const events = await page.read("events.splice(0)");
  assert.equal(events.length, 1);
  assert.equal(events[0].id, id);
  assert.equal(events[0].trusted, true);
  return events[0];
}

async function paintGuard(page, app) {
  const submit = app.observe().find(control => control.identifier === "submit");
  await page.read(`document.querySelector("#submit").disabled = ${!submit.enabled};
    document.querySelector("#status").textContent = ${JSON.stringify(submit.value)}`);
}

async function deliverEditorEvent(page, app, expected) {
  const event = await takeEvent(page, expected);
  switch (event.id) {
    case "draft": app.edit(event.value); break;
    case "confirm": app.confirm(); break;
    case "submit": app.submitManually(); break;
    default: assert.fail("unregistered editor control");
  }
  await paintGuard(page, app);
}

async function vmRead(window, program, args) {
  const outcome = await window.run(program, args);
  assert.equal(outcome.status, "verified", outcome.error);
  return JSON.parse(outcome.report).result.value;
}

async function check(browser) {
  const jobs = createJobService();
  const old = jobs.submit(previous.key, previous.value);
  jobs.start(old);
  jobs.succeed(old, previous.result);

  let submissions = 0;
  const app = createGuardedSubmitApplication({ onSubmit(value) {
    assert.equal(value, current.value);
    submissions++;
    jobs.submit(current.key, value);
    throw new Error("lost submission acknowledgement");
  } });
  const editor = pageUrl(true);
  await withBrowserPage(browser, editor, undefined, async page => {
    await page.waitFor('document.querySelector("#draft") && typeof events !== "undefined"', "the edit form");
    await page.read(`document.querySelector("#draft").value = ${JSON.stringify(app.snapshot().confirmed)}`);
    await paintGuard(page, app);
    let clickError;
    const interrupted = await runGuardedProgram(app, guardedSubmitSource, {
      async beforeRequest(request) {
        if (request.operation !== "gui.click") return;
        await page.read('document.querySelector("#draft").focus(); document.querySelector("#draft").select()');
        await page.send("Input.insertText", { text: current.value });
        await deliverEditorEvent(page, app, "draft");
      },
      beforeReply(request, reply) { if (request.operation === "gui.click") clickError = reply.error; },
    });
    assert.equal(interrupted.status, "failed");
    assert.equal(clickError, "stale_revision");
    assert.equal(submissions, 0);
    assert.equal(await page.read('document.querySelector("#draft").value'), current.value);
    assert.equal(app.snapshot().draft, current.value);
    assert.equal(await page.read('document.querySelector("#submit").disabled'), true);
    assert.equal(await page.read('document.querySelector("#status").textContent'), "draft_conflict");
    await page.click("#submit");
    assert.equal(await page.read("events.length"), 0);

    await page.click("#confirm");
    await deliverEditorEvent(page, app, "confirm");
    assert.equal(await page.read('document.querySelector("#submit").disabled'), false);
    const lost = await runGuardedProgram(app, guardedSubmitSource);
    assert.equal(lost.status, "failed");
    assert.equal(lost.possible_partial_effects, true);
    assert.equal(submissions, 1);
    await paintGuard(page, app);
    assert.equal(await page.read('document.querySelector("#status").textContent'), "busy");
  });

  // Chrome may acknowledge closeTarget before the target disappears. Observe
  // its removal before advancing the application-owned task without a client.
  const closeDeadline = AbortSignal.timeout(10_000);
  while ((await browser.command("Target.getTargets")).targetInfos.some(target => target.url === editor.href)) {
    await delay(25, undefined, { signal: closeDeadline });
  }
  app.invalidateContext();
  assert.throws(() => app.submitManually(), /stale_context/);
  const issued = jobs.lookup(current.key);
  assert.ok(issued && issued !== old);
  jobs.start(issued);
  jobs.fail(issued);

  await withBrowserPage(browser, pageUrl(false), undefined, async page => {
    await page.waitFor('document.querySelector("#readGrant") && typeof events !== "undefined"', "the reopened view");
    const grants = [], reader = openJobWindow(jobs, { grants: () => grants });
    let painted = Promise.resolve();
    const view = createReceiptView(snapshot => {
      painted = painted.then(() => page.read(`document.querySelector("#status").textContent = ${JSON.stringify(snapshot?.status ?? "")};
        document.querySelector("#result").textContent = ${JSON.stringify(snapshot?.result ?? "")}`));
    });
    const refresh = () => view.refresh(async receipt =>
      JSON.parse(await vmRead(reader, sources.observe, { receipt })));
    try {
      assert.equal((await reader.run(sources.lookup, { key: current.key })).status, "failed");
      await page.click("#readGrant");
      await takeEvent(page, "readGrant");
      grants.push("jobs.read");
      // Show the prior successful task first, so detecting stale display has a positive control.
      view.select(old);
      await refresh();
      await painted;
      assert.equal(await page.read('document.querySelector("#result").textContent'), previous.result);
      const receipt = await vmRead(reader, sources.lookup, { key: current.key });
      assert.equal(receipt, issued);
      view.select(receipt);
      await painted;
      assert.equal(await page.read('document.querySelector("#result").textContent'), "");
      await refresh();
      await painted;
      assert.equal(await page.read('document.querySelector("#status").textContent'), "failed");
      assert.equal(await page.read('document.querySelector("#result").textContent'), "");
      assert.equal((await reader.run(sources.submit, current)).status, "failed");
    } finally { reader.close(); view.close(); await painted; }
  });
  assert.equal(submissions, 1);
  assert.equal(jobs.size, 2);
  return { preservedDraft: current.value, submissions, reopenedStatus: "failed", displayedResult: "" };
}

const profile = await mkdtemp(join(tmpdir(), "lese-receipt-chrome-"));
let browser;
try {
  browser = launchChrome(profile);
  const { product } = await browser.command("Browser.getVersion");
  console.log(JSON.stringify({ browser: product, ...await check(browser) }));
} finally {
  try { await browser?.close(); }
  finally { await rm(profile, { recursive: true, force: true }); }
}
