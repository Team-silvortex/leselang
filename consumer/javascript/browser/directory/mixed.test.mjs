// The launcher carries the calls. Chrome automation drives consent and reads
// the actual editor controls independently of both the launcher and the VM.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test, { after } from "node:test";
import { createHostDirectory } from "../../agent/directory/directory.mjs";
import { checkWorkflowTrace } from "../../agent/directory/check-trace.mjs";
import { startApplication } from "../../agent/directory/process.mjs";
import { prepareSave } from "../../agent/directory/transfer.mjs";
import { withBrowserPage } from "../chrome-page.mjs";
import { launchChrome } from "../chrome-test.mjs";
import { approve, holdDelivery } from "./mixed-workflow.mjs";
import { compareOwners } from "./trace-acceptance.mjs";
import { typeTitle } from "./acceptance.mjs";
import * as native from "../native/server.mjs";

const fixture = JSON.parse(readFileSync(new URL("../../../../fixtures/discovery/v1.json", import.meta.url)));
const callLog = JSON.parse(readFileSync(new URL("../../../../fixtures/discovery/call-log-v1.json", import.meta.url)));
const title = fixture.values.selection;
function retained(edits = 0, saves = 0) {
  return { title: edits ? title : "", saved: saves ? title : "", edits, saves, receipt: saves ? "confirmed" : "idle" };
}
let browser, profile;
after(async () => {
  try { await browser?.close(); }
  finally { if (profile) await rm(profile, { recursive: true, force: true, maxRetries: 3 }); }
});

async function application(t, directory, name) {
  const app = await startApplication(directory, name, { executor: name === "catalog" ? "rust" : "node" });
  t.after(() => app.close());
  return app;
}

async function withEditor(directory, exercise, controlled = false) {
  const page = await native.startDirectoryEditor(directory, { controlled });
  try {
    return await withDocument(page.url, async view => {
      const member = await page.joined;
      assert.ok(member, "the document joined the native directory");
      return exercise({ ...view, page, member });
    }, directory);
  } finally { await page.close(); }
}

async function withDocument(url, exercise, directory) {
  if (!browser) {
    profile = await mkdtemp(join(tmpdir(), "leselang-directory-"));
    browser = launchChrome(profile);
  }
  return await withBrowserPage(browser, url, undefined, async controls => {
    const { read, click, waitFor, openFrame } = controls;
    await waitFor('document.querySelector("#pair:enabled")', "editor ready to pair");
    const before = directory?.agent.discover().checkpoint;
    await read('document.querySelector("#pair").click()');
    assert.equal(await read('document.querySelector("#pair").disabled'), false);
    if (directory) assert.deepEqual(directory.agent.changes(before).events, []);
    await click("#pair");
    const editor = await openFrame("iframe");
    await editor(`globalThis.editCount = 0;
      document.querySelector("#draft-title").addEventListener("input", () => ++globalThis.editCount)`);
    const snapshot = () => editor(`({
      edits: globalThis.editCount,
      title: document.querySelector("#draft-title").value,
      saved: document.querySelector("#saved-title").textContent,
      saves: Number(document.querySelector("#save-count").textContent),
      receipt: document.querySelector("#acknowledgement").textContent
    })`);
    return exercise({ ...controls, snapshot, editor });
  }, { observeFrames: true });
}

test("one directory pairs Rust, a late service and a real browser editor with independent grants", { timeout: 45000 }, async t => {
  const directory = createHostDirectory();
  const { agent } = directory;
  const source = await application(t, directory, "catalog");
  await withEditor(directory, async ({ member, snapshot, page, click }) => {
    assert.throws(() => prepareSave(agent, new Map()), /not_found/);
    const service = await application(t, directory, "service");
    for (const { host, objects } of fixture.participants) {
      assert.deepEqual(agent.discover({ host }).entries.map(({ reference, tasks }) =>
        ({ object: reference.object, tasks })), objects);
    }
    const { approvals } = approve(agent, [source, service]);
    assert.throws(() => prepareSave(agent, approvals), /permission_denied/);
    assert.equal((await source.snapshot()).reads, 0);
    assert.deepEqual(await snapshot(), retained());
    const ref = agent.resolve({ host: "editor" });
    approvals.set(ref.instance, member.grant(ref, "save_draft"));
    const plan = prepareSave(agent, approvals);
    const result = await plan.run();
    assert.equal(result.status, "verified", JSON.stringify(result));
    assert.deepEqual(result.steps.map(step => step.effects), [2, 2, 10]);
    assert.deepEqual(result.steps.map(step => step.result.value), [title, fixture.values.status, title]);
    assert.equal((await plan.run()).error, "spent");
    assert.equal((await source.snapshot()).reads, 1);
    assert.deepEqual(await snapshot(), retained(1, 1));
    await click("#leave");
    await page.retired;
    assert.equal(agent.discover({ host: "editor" }).entries.length, 0);
  });
});

function stopped(outcome) {
  assert.equal(outcome.status, "cancelled");
  assert.equal(outcome.error, "dependency_retired");
  assert.equal(outcome.possiblePartialEffects, true);
  assert.deepEqual(outcome.steps.map(step => step.status), ["verified", "verified", "cancelled"]);
  assert.ok(!Object.hasOwn(outcome.steps[2], "result"));
}

async function boundary(editor, target, pending) {
  const deadline = Date.now() + 5000;
  let state;
  do {
    state = await editor("document.body.dataset.boundary");
    if (state === target) return;
    const completed = pending ? await Promise.race([pending, delay(10)]) : await delay(10);
    if (completed) assert.fail(`Expected ${target}, workflow already ${completed.status}`);
  } while (Date.now() < deadline);
  assert.fail(`Expected ${target}, document reported ${state}`);
}

test("held verification can lose its reply after the caller leaves without losing the edit", { timeout: 45000 }, async t => {
  const records = [];
  const directory = createHostDirectory({ log: { minLevel: "debug", sink: row => records.push(row) } });
  const caller = directory.connect();
  const source = await application(t, directory, "catalog");
  const service = await application(t, directory, "service");
  await withEditor(directory, async ({ member, editor, snapshot, page, click }) => {
    await editor('document.body.dataset.pause = "before-reply"');
    const pending = approve(caller.agent, [source, service, member]).prepare().run();
    await boundary(editor, "held", pending);
    assert.deepEqual(await snapshot(), retained(1, 1));
    caller.leave();
    stopped(await pending);
    await click("#leave");
    await page.retired;
    await new Promise(resolve => setImmediate(resolve));
    const events = records.filter(row => row.host === "editor" && row.call_id);
    assert.deepEqual(events.filter(row => !row.runtime).map(row => row.event), callLog.missing);
    assert.equal(events.filter(row => row.runtime?.event === "effect_accepted").length, 10);
    const calls = checkWorkflowTrace(records, "missing");
    assert.equal(calls[2].caller_instance, caller.instance);
    assert.throws(() => checkWorkflowTrace(records, "revoked"), assert.AssertionError);
    assert.deepEqual(await snapshot(), retained(1, 1));
  }, true);
});

test("grant owner restarts preserve the same edits and outcomes with logging off, on, throwing and overflowing",
  { timeout: 180000 }, async t => {
    const baseline = await compareOwners("off", { withDocument, boundary, stopped, retained, fixture });
    for (const mode of ["debug", "throw", "overflow"]) {
      const evidence = await compareOwners(mode, { withDocument, boundary, stopped, retained, fixture });
      assert.deepEqual(evidence, baseline, mode);
    }
    t.diagnostic(JSON.stringify(baseline.map(({ status, possiblePartialEffects, source, dom }) =>
      ({ status, possiblePartialEffects, reads: source.reads, edits: dom.edits, saves: dom.saves }))));
  });

async function pauseWrite(t, row, exercise) {
  const records = [];
  const directory = createHostDirectory({ log: { sink: event => records.push(event) } });
  const { agent } = directory;
  const source = await application(t, directory, "catalog");
  const service = await application(t, directory, "service");
  const delivery = row.stage === "after-save" ? holdDelivery(directory) : undefined;
  await withEditor(delivery?.directory ?? directory, async view => {
    const { member, editor, snapshot } = view;
    if (!delivery) await editor(`document.body.dataset.pause = "${row.stage}"`);
    const original = approve(agent, [source, service, member]);
    const plan = original.prepare();
    const pending = plan.run();
    if (delivery) {
      const reply = await Promise.race([delivery.held, pending]);
      assert.equal(reply.status, "verified");
      assert.equal(reply.effects, 10);
    } else await boundary(editor, "held", pending);
    const expected = retained(row.edits, row.saves);
    assert.deepEqual(await snapshot(), expected);
    assert.deepEqual(await source.snapshot(), { selected: "A", revision: "0", title, reads: 1 });

    async function drain() {
      stopped(await pending);
      if (delivery) {
        delivery.release();
        await delivery.drained;
        const events = records.filter(event => event.callee_instance === member.instance).map(event => event.event);
        assert.equal(events.filter(event => event === "late_reply_discarded").length, 1);
        assert.ok(!events.includes("call_verified"));
      } else {
        await boundary(editor, "cancelled");
        await editor('document.dispatchEvent(new Event("resume"))');
        await boundary(editor, "rejected");
      }
      assert.equal((await plan.run()).error, "spent");
    }
    try {
      await exercise({ ...view, source, service, directory, agent, original, plan, drain, expected });
    } finally { delivery?.release(); }
  }, !delivery);
}

async function checkReplacement(agent, previous, old, replacement) {
  const current = agent.resolve({ host: previous.host });
  const grant = old.approvals.get(previous.instance);
  assert.equal(current.instance, replacement.instance);
  assert.notEqual(current.instance, previous.instance);
  assert.notEqual(current.visit, previous.visit);
  assert.equal(grant.signal.aborted, true);
  const [task, args] = previous.host === "editor" ? ["save_draft", { title }] : ["inspect", {}];
  assert.equal((await agent.invoke(previous, task, args, grant.permit)).error, "stale_reference");
  assert.equal((await agent.invoke(current, task, args, grant.permit)).error, "permission_denied");
  assert.throws(old.prepare, /not_found/);
  assert.throws(() => prepareSave(agent, old.approvals), /permission_denied/);
}

for (const row of fixture.interruptions) {
  test(`A to B to A at ${row.stage} cancels even with identical bytes`, { timeout: 45000 }, async t => {
    await pauseWrite(t, row, async ({ source, drain, snapshot, expected }) => {
      for (const selected of fixture.selection_history.slice(1)) await source.select(selected);
      await drain();
      assert.deepEqual(await snapshot(), expected);
      assert.deepEqual(await source.snapshot(), { selected: "A", revision: "2", title, reads: 1 });
    });
  });

  test(`editor restart at ${row.stage} never redirects a write or inherits a grant`, { timeout: 45000 }, async t => {
    await pauseWrite(t, row, async ({ source, service, directory, agent, original, plan, drain,
      page, click, snapshot, expected }) => {
      await click("#leave");
      await page.retired;
      assert.throws(() => agent.resolve({ host: "editor" }), /not_found/);
      await withEditor(directory, async next => {
        await checkReplacement(agent, plan.references[2], original, next.member);
        await drain();
        assert.deepEqual(await snapshot(), expected);
        assert.deepEqual(await next.snapshot(), retained());
        assert.equal((await source.snapshot()).reads, 1);
        const fresh = approve(agent, [source, service, next.member]).prepare();
        const result = await fresh.run();
        assert.equal(result.status, "verified");
        assert.deepEqual(result.steps.map(step => step.effects), [2, 2, 10]);
        assert.equal((await fresh.run()).error, "spent");
        assert.deepEqual(await next.snapshot(), retained(1, 1));
        assert.deepEqual(await snapshot(), expected);
        assert.equal((await source.snapshot()).reads, 2);
      });
    });
  });

  test(`Rust process exit and restart at ${row.stage} cannot revive the old workflow`, { timeout: 45000 }, async t => {
    await pauseWrite(t, row, async ({ source, directory, agent, original, plan, drain, snapshot, expected }) => {
      process.kill(source.pid, "SIGKILL");
      await source.exited;
      assert.throws(() => agent.resolve({ host: "catalog" }), /not_found/);
      const replacement = await application(t, directory, "catalog");
      await checkReplacement(agent, plan.references[0], original, replacement);
      await drain();
      assert.deepEqual(await snapshot(), expected);
      assert.deepEqual(await replacement.snapshot(), { selected: "A", revision: "0", title, reads: 0 });
    });
  });
}

test("a real reload consumes the invitation and cannot deliver success into the next document", { timeout: 45000 }, async t => {
  const saved = fixture.interruptions.find(row => row.stage === "after-save");
  await pauseWrite(t, saved, async ({ send, waitFor, page, agent, directory, original, plan, drain, source }) => {
    await send("Page.reload", { ignoreCache: true });
    await page.retired;
    await waitFor('document.body?.innerText.includes("This invitation was consumed")', "spent invitation");
    assert.throws(() => agent.resolve({ host: "editor" }), /not_found/);
    await withEditor(directory, async next => {
      await checkReplacement(agent, plan.references[2], original, next.member);
      await drain();
      assert.deepEqual(await next.snapshot(), retained());
      assert.equal((await source.snapshot()).reads, 1);
    });
  });
});

test("the old editor's verified receipt cannot complete an in-flight save in its replacement", { timeout: 45000 }, async t => {
  const saved = fixture.interruptions.find(row => row.stage === "after-save");
  await pauseWrite(t, saved, async ({ source, service, agent, page, click, snapshot, directory, drain }) => {
    await click("#leave");
    await page.retired;
    await withEditor(directory, async next => {
      await next.editor('document.body.dataset.pause = "before-save"');
      const fresh = approve(agent, [source, service, next.member]).prepare();
      let delivered = false;
      const pending = fresh.run().finally(() => { delivered = true; });
      await boundary(next.editor, "held", pending);
      await drain();
      assert.deepEqual(await snapshot(), retained(1, 1));
      assert.deepEqual(await next.snapshot(), retained(1, 0));
      assert.equal(delivered, false);
      await next.editor('document.dispatchEvent(new Event("resume"))');
      const result = await pending;
      assert.equal(result.status, "verified");
      assert.equal(result.steps[2].reference.instance, next.member.instance);
      assert.deepEqual(await next.snapshot(), retained(1, 1));
      assert.deepEqual(await snapshot(), retained(1, 1));
      assert.equal((await source.snapshot()).reads, 2);
    }, true);
  });
});

test("trusted input in the browser retires the held save without overwriting the user's draft", { timeout: 45000 }, async t => {
  const edited = fixture.interruptions.find(row => row.stage === "before-save");
  await pauseWrite(t, edited, async view => {
    const { page, agent, snapshot, drain, source } = view;
    await typeTitle(view, "iframe", "用户草稿");
    assert.equal((await snapshot()).title, "用户草稿");
    await page.retired;
    assert.throws(() => agent.resolve({ host: "editor" }), /not_found/);
    await drain();
    assert.deepEqual(await snapshot(), { ...retained(), title: "用户草稿", edits: 2 });
    assert.equal((await source.snapshot()).reads, 1);
  });
});

test("a same-name arrival and unrelated revision change leave a pinned workflow live", { timeout: 45000 }, async t => {
  const directory = createHostDirectory(), { agent } = directory;
  const source = await application(t, directory, "catalog");
  const service = await application(t, directory, "service");
  await withEditor(directory, async ({ member, editor, snapshot }) => {
    const original = approve(agent, [source, service, member]);
    await editor('document.body.dataset.pause = "before-save"');
    const pending = original.prepare().run();
    await boundary(editor, "held", pending);
    const other = await application(t, directory, "catalog");
    assert.throws(() => prepareSave(agent, original.approvals), /ambiguous/);
    await other.select("B");
    assert.equal(original.approvals.get(source.instance).signal.aborted, false);
    assert.deepEqual(await snapshot(), retained(1, 0));
    await editor('document.dispatchEvent(new Event("resume"))');
    assert.equal((await pending).status, "verified");
    assert.deepEqual(await snapshot(), retained(1, 1));
    assert.deepEqual(await source.snapshot(), { selected: "A", revision: "0", title, reads: 1 });
    assert.deepEqual(await other.snapshot(), { selected: "B", revision: "1", title, reads: 0 });
  }, true);
});
