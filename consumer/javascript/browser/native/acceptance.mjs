import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { openTicketProcess } from "../../agent/ticket-process.mts";
import { checkRegisteredModule, withBrowserPage } from "../chrome-page.mjs";
import { holdSave } from "../tabs-acceptance.mjs";
import { startNativeDraft } from "./server.mjs";

const { envelope, interruptions } = JSON.parse(readFileSync(new URL("../../../../fixtures/handoff/v1.json", import.meta.url)));
const status = 'document.querySelector("#outcome").dataset.status';
const state = `({
  input: document.querySelector("#draft-title").value,
  saved: document.querySelector("#saved-title").textContent,
  saves: Number(document.querySelector("#save-count").textContent),
  receipt: document.querySelector("#acknowledgement").textContent,
  ...globalThis.draftEvents
})`;

// Observe real input and click events independently of the application report.
async function observe({ send, read }) {
  const { frameTree } = await send("Page.getFrameTree");
  const { executionContextId } = await send("Page.createIsolatedWorld", {
    frameId: frameTree.frame.id, worldName: "native-draft-evidence",
  });
  const inspect = expression => read(expression, undefined, executionContextId);
  await inspect(`globalThis.draftEvents = { inputs: 0, clicks: 0 };
    document.addEventListener("input", e => { if (e.target.id === "draft-title") draftEvents.inputs++; }, true);
    document.addEventListener("click", e => { if (e.target.id === "save") draftEvents.clicks++; }, true);`);
  return () => inspect(state);
}

async function exercise(page, queue, expected, gate) {
  const { read, click, waitFor, send } = page;
  const { scenario, boundary, calls, saves } = expected;
  await waitFor(`!!document.querySelector("#run-workflow:enabled") && ${status} === "ready"`, "native queue consent");
  if (!boundary) await checkRegisteredModule(send);
  const editor = await observe(page);
  const empty = { input: "", saved: "", saves: 0, receipt: "idle", inputs: 0, clicks: 0 };
  const saved = { input: envelope.value, saved: envelope.value, saves: 1, receipt: "confirmed", inputs: 1, clicks: 1 };
  await read('document.querySelector("#run-workflow").click()');
  assert.equal(await read(status), "ready", "synthetic clicks cannot authorize a workflow");
  assert.deepEqual(await editor(), empty);

  if (scenario === "dirty") {
    await click("#draft-title");
    await send("Input.insertText", { text: "manual" });
    await click("#run-workflow");
    await waitFor(`${status} === "cancelled"`, "dirty editor");
    const report = await read('JSON.parse(document.querySelector("#report").textContent)');
    assert.equal(report.possiblePartialEffects, false);
    const retained = await editor();
    assert.deepEqual(retained, { ...empty, input: "manual", inputs: 1 });
    return { scenario, status: report.status, calls: 0, saves: retained.saves };
  }
  if (boundary === "request" || boundary === "reply") await read(`(${holdSave})("${boundary}")`);
  await click("#run-workflow");
  if (boundary === "source") {
    // Hold the reply after the real Rust write, while the relay still has an
    // outstanding call. Cancellation must retire the ticket even in this gap.
    const ticket = await Promise.race([gate.written.promise, delay(5000, null, { ref: false })]);
    assert.equal(ticket?.value, envelope.value);
    await click("#revoke");
    await waitFor(`${status} === "cancelled"`, "cancellation during the source call");
    gate.release.resolve();
    const cleanup = await Promise.race([gate.discarded.promise, delay(5000, null, { ref: false })]);
    assert.equal(cleanup?.id, ticket.id, "the delayed source reply left an unclaimed ticket");
  } else if (boundary) {
    await waitFor("globalThis.testDelivery.held", scenario);
    assert.equal(await read("testDelivery.ticket"), envelope.value);
    const before = await queue.request({ op: "inspect" });
    assert.deepEqual(before, { ok: true, calls: 1, ticket: envelope.value });
    assert.deepEqual(await editor(), boundary === "reply" ? saved : empty);
    if (scenario === "reload") {
      await send("Page.reload", { ignoreCache: true });
      await waitFor('document.body?.textContent.includes("This invitation was consumed.")', scenario);
      assert.equal(await read('document.querySelector("#draft-title")'), null);
      return { scenario, status: "retired", calls: before.calls, saves: 0 };
    } else if (scenario === "source-exit") {
      await queue.close();
    } else if (scenario === "edit-and-undo") {
      await click("#draft-title");
      await send("Input.insertText", { text: "manual" });
      assert.equal((await editor()).input, "manual");
      await read('document.querySelector("#draft-title").select()');
      for (const type of ["rawKeyDown", "keyUp"]) {
        await send("Input.dispatchKeyEvent", { type, key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
      }
      empty.inputs = 2;
      assert.deepEqual(await editor(), empty);
    } else if (scenario === "new-ticket" || scenario === "source-revoked") {
      assert.deepEqual(await queue.request({ op: scenario === "new-ticket" ? "advance" : "revoke" }), { ok: true });
    } else if (scenario === "revoke-after-save") {
      await click("#revoke");
    }
    await read(`testDelivery.release(${JSON.stringify(scenario)})`);
  }
  await waitFor(`["verified","failed","cancelled"].includes(${status}) && document.querySelector("#report").textContent !== ""`, scenario);
  const report = await read('JSON.parse(document.querySelector("#report").textContent)');
  assert.equal(report.status, expected.status, JSON.stringify(report));
  assert.equal(await read(status), expected.status);
  if (scenario === "source-exit") {
    assert.equal(report.possiblePartialEffects, true);
    assert.deepEqual(await editor(), empty);
    return { scenario, status: report.status, callsBeforeExit: 1, saves: 0 };
  }
  const source = await queue.request({ op: "inspect" });
  assert.deepEqual(source, { ok: true, calls, ticket: `A${String(calls).padStart(3, "0")}` }, scenario);
  const retained = await editor();
  assert.deepEqual(retained, saves ? saved : empty, scenario);
  if (boundary) assert.equal(report.possiblePartialEffects, true);
  else {
    assert.deepEqual(report.effects, [2, 10]);
    const { handoff } = report;
    assert.equal(handoff.value, retained.saved);
    assert.deepEqual([handoff.source.host, handoff.source.object, handoff.source.revision,
      handoff.target.host, handoff.target.object], ["queue", "display", "1", "draft", "title"]);
  }
  return { scenario, status: report.status, calls: source.calls, saves: retained.saves,
    ...(boundary ? {} : { ticket: retained.saved, effects: report.effects }) };
}

export async function runNativeDraft(browser) {
  const results = [];
  const { browserContextId } = await browser.command("Target.createBrowserContext");
  try {
    for (const row of [
      { scenario: "success", status: "verified", calls: 1, saves: 1 }, ...interruptions,
      { scenario: "dirty" },
      { scenario: "source-exit", boundary: "request", status: "failed" },
      { scenario: "reload", boundary: "request" },
      { scenario: "revoke-during-call", boundary: "source", status: "cancelled", calls: 1, saves: 0 },
    ]) {
      const queue = openTicketProcess({ allowQueue: true });
      const commands = [];
      const gate = { written: Promise.withResolvers(), release: Promise.withResolvers(), discarded: Promise.withResolvers() };
      let id, app;
      try {
        app = await startNativeDraft({
          async request(command) {
            commands.push(command.op);
            const reply = await queue.request(command);
            if (command.op === "call_ticket") {
              id = reply.handoff.id;
              if (row.boundary === "source") {
                gate.written.resolve(reply.handoff);
                await gate.release.promise;
              }
            }
            if (command.op === "discard") gate.discarded.resolve({ id: command.id, reply });
            return reply;
          },
          close: () => queue.close(),
        });
        const run = page => exercise(page, queue, row, gate);
        results.push(await withBrowserPage(browser, app.url, browserContextId, run));
        if (row.scenario === "dirty") {
          assert.deepEqual(commands, [], "a dirty editor must stop before pairing");
        } else if (["missing", "reload", "revoke-during-call"].includes(row.scenario)) {
          const cleanup = await Promise.race([gate.discarded.promise, delay(5000, null, { ref: false })]);
          assert.deepEqual(cleanup, { id, reply: { ok: true } }, row.scenario + " must retire the unclaimed ticket");
          assert.deepEqual(commands, ["pair", "call_ticket", "discard"]);
          assert.deepEqual(await queue.request({ op: "claim", id }), { ok: false, error: "handoff_spent" });
          assert.deepEqual(await queue.request({ op: "inspect" }), { ok: true, calls: 1, ticket: envelope.value });
        } else {
          const cleanup = row.scenario === "source-exit" ? ["discard"] : [];
          assert.deepEqual(commands, ["pair", "call_ticket", "claim", ...cleanup], row.scenario);
        }
      } finally {
        gate.release.resolve();
        if (app) await app.close();
        else await queue.close();
      }
    }
    return results;
  } finally { await browser.command("Target.disposeBrowserContext", { browserContextId }); }
}
