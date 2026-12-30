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
import { clickEditor, handbackStatus, typeTitle } from "./acceptance.mjs";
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
        await editor("delete document.body.dataset.pause; delete document.body.dataset.boundary");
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

test("editor focus follows a frame that moves during the parent's scroll", { timeout: 45000 }, async () => {
  await withEditor(createHostDirectory(), async view => {
    // Move the frame on scroll, after scrollIntoView but before the next paint.
    await view.read(`{
      document.body.style.minHeight = "2000px";
      const frame = document.querySelector("iframe");
      frame.style.marginTop = "600px";
      window.addEventListener("scroll", () => { frame.style.transform = "translateY(-60px)"; }, { once: true });
    }`);
    await typeTitle(view, "iframe", "滚动后编辑");
    assert.equal(await view.read('document.querySelector("iframe").style.transform'), "translateY(-60px)");
    assert.deepEqual(await view.snapshot(), { ...retained(1), title: "滚动后编辑" });
  });
});

test("explicit handback saves only the edited title after remote takeover", { timeout: 45000 }, async t => {
  const edited = fixture.interruptions.find(row => row.stage === "before-save");
  await pauseWrite(t, edited, async view => {
    const { editor, snapshot, page, agent, drain, source, original, member, plan } = view;
    const mine = "手写的标题 ✓";
    await typeTitle(view, "iframe", mine);
    await page.retired;
    await drain();
    const before = { ...retained(), edits: 2, title: mine };
    assert.deepEqual(await snapshot(), before);
    assert.match(await editor('document.querySelector("#handback-status").textContent'), /仅在本页/);
    assert.equal(await editor('!!document.querySelector("#handback:enabled:not([hidden])")'), true,
      "the same document must offer fresh consent for the remaining work");
    await editor('document.querySelector("#handback").click()');
    await handbackStatus(editor, "ready");
    assert.deepEqual(await snapshot(), before, "an untrusted click cannot grant work");
    await clickEditor(view, "iframe", "#handback");
    await handbackStatus(editor, "verified");
    assert.match(await editor('document.querySelector("#handback-status").textContent'), /已保存并核对/);
    assert.deepEqual(await snapshot(), { ...before, saved: mine, saves: 1, receipt: "confirmed" });
    assert.ok(await editor('document.querySelector("#handback").disabled'));
    assert.equal((await source.snapshot()).reads, 1);
    assert.throws(() => agent.resolve({ host: "editor" }), /not_found/);
    assert.equal((await agent.invoke(plan.references[2], "save_draft", { title },
      original.approvals.get(member.instance).permit)).error, "stale_reference");
  });
});

for (const receipt of ["confirmed", "pending"]) {
  test(`handback after a lost delivery with a ${receipt} receipt never repeats the save`, { timeout: 45000 }, async t => {
    const saved = fixture.interruptions.find(row => row.stage === "after-save");
    await pauseWrite(t, saved, async view => {
      const { editor, snapshot, page, source, drain } = view;
      await typeTitle(view, "iframe", "临时改动");
      await page.retired;
      await typeTitle(view, "iframe", title);
      if (receipt === "pending") await editor('document.querySelector("#acknowledgement").textContent = "pending"');
      const before = { ...retained(3, 1), receipt };
      assert.deepEqual(await snapshot(), before);
      assert.ok(await editor('!!document.querySelector("#handback:enabled:not([hidden])")'));
      await clickEditor(view, "iframe", "#handback");
      await handbackStatus(editor, receipt === "confirmed" ? "verified" : "unconfirmed");
      const message = await editor('document.querySelector("#handback-status").textContent');
      assert.match(message, receipt === "confirmed" ? /无需重复保存/ : /未确认/);
      await drain();
      assert.deepEqual(await snapshot(), before);
      assert.equal((await source.snapshot()).reads, 1);
      assert.ok(await editor('document.querySelector("#handback").disabled'));
    });
  });
}

for (const stage of ["before-save", "before-reply"]) {
  test(`handback interrupted at ${stage} cannot claim the same text after another edit`, { timeout: 45000 }, async t => {
    const edited = fixture.interruptions.find(row => row.stage === "before-save");
    await pauseWrite(t, edited, async view => {
      const { editor, page, snapshot, source, drain } = view;
      const mine = "亲自改过的标题";
      await typeTitle(view, "iframe", mine);
      await page.retired;
      await drain();
      assert.ok(await editor('!!document.querySelector("#handback:enabled:not([hidden])")'));
      await editor(`document.body.dataset.pause = "${stage}"`);
      await clickEditor(view, "iframe", "#handback");
      await boundary(editor, "held");
      const committed = stage === "before-reply";
      const before = { ...retained(2, Number(committed)), title: mine, saved: committed ? mine : "" };
      assert.deepEqual(await snapshot(), before);
      await typeTitle(view, "iframe", "再次修改");
      await typeTitle(view, "iframe", mine);
      if (!committed) await boundary(editor, "cancelled");
      await editor('document.dispatchEvent(new Event("resume"))');
      await boundary(editor, committed ? "returned" : "rejected");
      await handbackStatus(editor, "ready");
      assert.deepEqual(await snapshot(), { ...before, edits: 4 });
      await editor("delete document.body.dataset.pause");
      await clickEditor(view, "iframe", "#handback");
      await handbackStatus(editor, "verified");
      assert.deepEqual(await snapshot(), { ...retained(4, 1), title: mine, saved: mine });
      assert.equal((await source.snapshot()).reads, 1);
    });
  });
}

test("handback startup failure leaves the editor usable and reports no save", { timeout: 45000 }, async t => {
  const directory = createHostDirectory();
  await withEditor(directory, async view => {
    const { page, editor, snapshot } = view;
    assert.equal(await editor("document.body.dataset.initialInputExposed"), "false",
      "the title must not accept input before the takeover listener is installed");
    await typeTitle(view, "iframe", "自己保存");
    await page.retired;
    await editor(`document.body.dataset.pause = "startup-failure";
      window.addEventListener("unhandledrejection", () => { document.body.dataset.unhandled = "yes"; })`);
    await clickEditor(view, "iframe", "#handback");
    await handbackStatus(editor, "unconfirmed");
    assert.match(await editor('document.querySelector("#handback-status").textContent'), /未能启动/);
    assert.deepEqual(await snapshot(), { ...retained(1), title: "自己保存" });
    await clickEditor(view, "iframe", "#save");
    assert.deepEqual(await snapshot(), { ...retained(1, 1), title: "自己保存", saved: "自己保存" });
    assert.ok(await editor('document.querySelector("#handback").hidden'));
    assert.match(await editor('document.querySelector("#handback-status").textContent'), /手动保存/);
    assert.equal(await editor("document.body.dataset.unhandled"), undefined);
  }, true);
});

test("handback distinguishes an oversized title from a missing receipt without truncating it", { timeout: 45000 }, async () => {
  await withEditor(createHostDirectory(), async view => {
    const { page, snapshot, editor } = view;
    const limit = "中".repeat(1365) + "a";
    for (const title of [limit + "b", "中".repeat(3000)]) {
      await typeTitle(view, "iframe", title);
      await page.retired;
      const before = await snapshot();
      assert.equal(before.title, title);
      await clickEditor(view, "iframe", "#handback");
      await handbackStatus(editor, "unconfirmed");
      assert.deepEqual(await snapshot(), before);
      assert.equal(before.saves, 0);
      assert.match(await editor('document.querySelector("#handback-status").textContent'), /标题过长.*未提交.*手动保存/);
    }
    await typeTitle(view, "iframe", limit);
    await clickEditor(view, "iframe", "#handback");
    await handbackStatus(editor, "verified");
    assert.deepEqual(await snapshot(), { ...retained(3, 1), title: limit, saved: limit });
  });
});

test("handback saves a shorter title after a manual save over the byte limit", { timeout: 45000 }, async () => {
  await withEditor(createHostDirectory(), async view => {
    const { page, snapshot, editor } = view;
    const previous = "中".repeat(1365) + "ab";
    const current = "修改后的标题";
    await typeTitle(view, "iframe", previous);
    await page.retired;
    await clickEditor(view, "iframe", "#save");
    await typeTitle(view, "iframe", current);
    assert.deepEqual(await snapshot(), { ...retained(2, 1), title: current, saved: previous });
    await clickEditor(view, "iframe", "#handback");
    await handbackStatus(editor, "verified");
    assert.deepEqual(await snapshot(), { ...retained(2, 2), title: current, saved: current });
  });
});

test("handback keeps the full manual save as a precondition even past the byte limit", { timeout: 45000 }, async () => {
  await withEditor(createHostDirectory(), async view => {
    const { page, snapshot, editor } = view;
    const prefix = "中".repeat(1365) + "a";
    const current = "我的修改";
    await typeTitle(view, "iframe", prefix + "1");
    await page.retired;
    await clickEditor(view, "iframe", "#save");
    await typeTitle(view, "iframe", current);
    await editor('document.body.dataset.pause = "before-save"');
    await clickEditor(view, "iframe", "#handback");
    await boundary(editor, "held");
    await editor(`document.querySelector("#saved-title").textContent = ${JSON.stringify(prefix + "2")};
      document.dispatchEvent(new Event("resume"))`);
    await handbackStatus(editor, "unconfirmed");
    assert.deepEqual(await snapshot(), { ...retained(2, 1), title: current, saved: prefix + "2" });
  }, true);
});

test("handback with an outstanding previous save cannot submit a new title", { timeout: 45000 }, async () => {
  await withEditor(createHostDirectory(), async view => {
    const { page, snapshot, editor } = view;
    await typeTitle(view, "iframe", "上一份");
    await page.retired;
    await clickEditor(view, "iframe", "#save");
    await editor('document.querySelector("#acknowledgement").textContent = "pending"');
    await typeTitle(view, "iframe", "新标题");
    await clickEditor(view, "iframe", "#handback");
    await handbackStatus(editor, "unconfirmed");
    assert.match(await editor('document.querySelector("#handback-status").textContent'), /上次保存未确认.*未提交/);
    assert.deepEqual(await snapshot(), { ...retained(2, 1), title: "新标题", saved: "上一份", receipt: "pending" });
  });
});

for (const stage of ["before-save", "before-reply"]) {
  test(`handback rechecks a page change without a user input event at ${stage}`, { timeout: 45000 }, async () => {
    const directory = createHostDirectory();
    await withEditor(directory, async view => {
      const { page, editor, snapshot } = view;
      await typeTitle(view, "iframe", "交还时的标题");
      await page.retired;
      await editor(`document.body.dataset.pause = "${stage}"`);
      await clickEditor(view, "iframe", "#handback");
      await boundary(editor, "held");
      await editor(`document.querySelector("#draft-title").value = "页面后来改的标题";
        document.dispatchEvent(new Event("resume"))`);
      await handbackStatus(editor, "unconfirmed");
      const saved = stage === "before-reply";
      assert.deepEqual(await snapshot(), { ...retained(1, Number(saved)), title: "页面后来改的标题",
        saved: saved ? "交还时的标题" : "" });
    }, true);
  });
}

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
