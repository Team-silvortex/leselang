import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { withBrowserPage } from "../chrome-page.mjs";
import { checkVerifiedTrace } from "../../agent/directory/check-trace.mjs";

const { values } = JSON.parse(readFileSync(new URL("../../../../fixtures/discovery/v1.json", import.meta.url)));

export async function runDirectory(browser, url, context) {
  const normal = await runOne(browser, url, context, false);
  const { history, ...traced } = await runOne(browser, new URL("?trace=1", url), context, true);
  assert.deepEqual(traced, normal, "tracing changes the operator's outcome");
  return { ...normal, history };
}

// Both the standalone and the mixed directory exercise the real input path.
export async function clickEditor({ read, send, editor }, selector, control) {
  const frame = "document.querySelector(" + JSON.stringify(selector) + ")";
  await read(`${frame}.scrollIntoView({ block: "center" })`);
  // Scroll listeners can move the frame. Measure both targets after
  // the parent has painted, then send exactly one click.
  await send("Runtime.evaluate", {
    expression: "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))",
    awaitPromise: true,
  });
  const origin = await read(`${frame}.getBoundingClientRect().toJSON()`);
  const input = await editor(`(() => {
    const { x, y, width, height } = document.querySelector(${JSON.stringify(control)}).getBoundingClientRect();
    return { x: x + width / 2, y: y + height / 2 };
  })()`);
  for (const type of ["mousePressed", "mouseReleased"]) {
    await send("Input.dispatchMouseEvent", { type, x: origin.x + input.x, y: origin.y + input.y,
      button: "left", clickCount: 1 });
  }
}

export async function typeTitle(view, selector, text) {
  const { waitFor, send, editor } = view;
  await clickEditor(view, selector, "#draft-title");
  await waitFor("document.activeElement === document.querySelector(" + JSON.stringify(selector) + ")", "editor focus");
  assert.equal(await editor("document.activeElement.id"), "draft-title");
  await editor('document.querySelector("#draft-title").select()');
  await send("Input.insertText", { text: text });
}

export async function handbackStatus(editor, expected) {
  const deadline = Date.now() + 5000;
  let last;
  do {
    last = await editor('document.querySelector("#handback-status")?.dataset.status');
    if (last === expected) return;
    await delay(20);
  } while (Date.now() < deadline);
  assert.fail(`expected ${expected}, got ${last}: ${await editor("document.body.innerText")}`);
}

async function runOne(browser, url, context, tracing) {
  return withBrowserPage(browser, url, context, async ({ read, click, waitFor, openFrame, send }) => {
    const card = name => '[data-host="' + name + '"]';
    const field = selector => "document.querySelector(" + JSON.stringify(selector) + ")";
    const consent = name => click(card(name) + " .approve");
    const ready = name => waitFor(field(card(name)) + '?.dataset.state === "ready"', name + " enrollment");
    const outcome = field("#outcome") + ".dataset.status";
    let peak = 0, stalePlans = 0;
    async function count(n) {
      await waitFor(field("#count") + '?.textContent === "' + n + '"', n + " live participants");
      peak = Math.max(peak, n);
      return n;
    }
    const instance = name => read(field(card(name)) + ".dataset.instance");
    const report = () => read("JSON.parse(" + field("#report") + ".textContent)");
    async function checkStopped(label, error = "dependency_retired") {
      await click("#run");
      await waitFor(outcome + ' !== "executing"', label);
      assert.equal(await read(outcome), "cancelled", label);
      assert.deepEqual(await report(), { status: "cancelled", error, possiblePartialEffects: false, steps: [] }, label);
      stalePlans++;
    }
    const editorState = inspect => inspect(`({
      title: document.querySelector("#draft-title").value,
      saved: document.querySelector("#saved-title").textContent,
      saves: Number(document.querySelector("#save-count").textContent),
      receipt: document.querySelector("#acknowledgement").textContent
    })`);
    const empty = { title: "", saved: "", saves: 0, receipt: "idle" };
    await send("Emulation.setDeviceMetricsOverride", { width: 1240, height: 900, deviceScaleFactor: 1, mobile: false });
    await count(2);
    await ready("catalog");
    await ready("editor");
    assert.equal(await read(field("#trace") + "?.hidden"), !tracing);
    if (!tracing) assert.equal(await read(field("#trace-link") + ".search"), "?trace=1");
    const original = await instance("editor");
    const catalog = await openFrame(card("catalog") + " iframe");
    assert.equal(await catalog('document.querySelector("#selection").textContent'), values.selection);
    await click("#prepare");
    assert.equal((await report()).error, "not_found");
    await click("#join-service");
    await ready("service");
    const joined = await count(3);
    const service = await openFrame(card("service") + " iframe");
    assert.equal(await service('document.querySelector("#status").textContent'), values.status);
    // Only genuine button activation by the operator grants a task.
    await read(field(card("editor") + " .approve") + ".click()");
    await consent("catalog");
    await consent("service");
    await click("#prepare");
    assert.equal((await report()).error, "permission_denied");
    await consent("editor");
    await click("#prepare");
    assert.equal(await read(outcome), "prepared");
    const oldVisit = (await report())[2];
    await consent("editor");
    await consent("editor");
    await checkStopped("regrant cannot revive a prepared plan");
    assert.deepEqual(await editorState(await openFrame(card("editor") + " iframe")), empty);
    await click("#prepare");
    const renewed = (await report())[2];
    assert.equal(renewed.instance, oldVisit.instance);
    assert.notEqual(renewed.visit, oldVisit.visit);
    await click(card("editor") + " .restart");
    await ready("editor");
    const current = await instance("editor");
    assert.notEqual(current, original);
    const editor = await openFrame(card("editor") + " iframe");
    await checkStopped("the replacement editor requires new consent");
    await click("#prepare");
    assert.equal((await report()).error, "permission_denied");
    assert.deepEqual(await editorState(editor), empty);
    await consent("editor");
    await click("#prepare");
    await click("#join-service");
    await count(4);
    await click("#run");
    await waitFor(outcome + ' === "verified"', "pinned hosts finish despite a later join");
    const { steps } = await report();
    assert.deepEqual(steps.map(step => step.effects), [2, 2, 10]);
    assert.deepEqual(steps.map(step => step.reference.host), ["catalog", "service", "editor"]);
    assert.equal(steps[2].reference.instance, current);
    const saved = { title: values.selection, saved: values.selection, saves: 1, receipt: "confirmed" };
    assert.deepEqual(await editorState(editor), saved);
    await click("#prepare");
    assert.equal((await report()).error, "ambiguous");
    assert.equal(await read('document.querySelectorAll(\'[data-host="service"] .pick:not([hidden])\').length'), 2);
    await click(card("service") + " .pick");
    await click("#prepare");
    assert.equal(await read(outcome), "prepared");
    assert.equal((await report())[1].instance, await instance("service"));
    // A newly available peer does not affect a pinned flow. An explicit
    // change of selection retires it, even if the user selects it again.
    await click(card("service") + ":last-child .pick");
    await click(card("service") + " .pick");
    await checkStopped("selection changed", "caller_cancelled");
    assert.deepEqual(await editorState(editor), saved);
    await click("#prepare");
    await click(card("service") + ":last-child .leave");
    await count(3);
    assert.equal(await read(outcome), "prepared");
    await read(`{ const frame = ${field(card("service") + " iframe")}; frame.srcdoc = frame.srcdoc; }`);
    await count(2);
    await checkStopped("a reloaded service cannot complete a prior plan");
    assert.deepEqual(await editorState(editor), saved);
    await click(card("service") + " .restart");
    await ready("service");
    await consent("service");
    await click(card("service") + " .pick");
    await click("#prepare");
    assert.equal(await read(outcome), "prepared");
    await typeTitle({ read, waitFor, send, editor }, card("editor") + " iframe", "保留手写草稿");
    assert.equal((await editorState(editor)).title, "保留手写草稿");
    await count(2);
    await checkStopped("a manual edit retires the remote binding");
    assert.deepEqual(await editorState(editor), { ...saved, title: "保留手写草稿" });
    await clickEditor({ read, send, editor }, card("editor") + " iframe", "#handback");
    await handbackStatus(editor, "verified");
    const handedBack = await editorState(editor);
    assert.deepEqual(handedBack, { title: "保留手写草稿", saved: "保留手写草稿", saves: 2, receipt: "confirmed" });
    assert.equal(await read(field(card("editor")) + ".dataset.state"), "retired");
    assert.equal(await read(outcome), "cancelled");
    const summary = { joined, peak, stalePlans, effects: steps.map(step => step.effects), saved, handedBack };
    if (!tracing) {
      assert.equal(await read(field("#trace-records") + ".textContent"), "");
      return summary;
    }
    await click("#trace details summary");
    await waitFor(field("#trace-records") + ".textContent.length > 0", "trace details rendered");
    const records = () => read("JSON.parse(" + field("#trace-records") + ".textContent)");
    const rows = await records();
    const calls = checkVerifiedTrace(rows);
    assert.deepEqual(calls.map(call => call.callee_instance), steps.map(step => step.reference.instance));
    assert.ok(rows.some(row => row.event === "grant_retired" && row.callee_instance === original));
    const retired = rows.filter(row => row.event === "workflow_finished" && row.status === "cancelled");
    assert.equal(retired.length, stalePlans);
    for (const row of retired) {
      assert.ok(!rows.some(other => other.trace_id === row.trace_id && other.event === "call_dispatched"));
    }
    assert.doesNotMatch(JSON.stringify(rows), /保留手写草稿|document-7|confirmed|title|permit|arguments|challenge/);
    const runtime = rows.filter(row => row.event === "runtime").length;
    const refusals = rows.filter(row => row.event === "approval_denied");
    assert.deepEqual(refusals.map(row => row.callee_instance), [original, current]);
    assert.equal(await read("document.querySelectorAll('#trace-list [data-refusal]').length"), 2);
    assert.equal(await read("document.querySelectorAll('#trace-list [data-call]').length"), 3);
    await click("#trace-clear");
    assert.deepEqual(await records(), []);
    assert.deepEqual(await editorState(editor), handedBack);
    return { ...summary, history: { runtime, cancelled: retired.length, calls: calls.length, denied: refusals.length } };
  }, { observeFrames: true });
}
