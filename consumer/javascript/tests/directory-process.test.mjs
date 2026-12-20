import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createAccountPairing, createHostDirectory } from "../agent/directory/directory.mjs";
import { startApplication } from "../agent/directory/process.mjs";

const fixture = JSON.parse(readFileSync(new URL("../../../fixtures/discovery/v1.json", import.meta.url)));
const { values, participants } = fixture;
const args = { title: values.selection };
const rejected = error => ({ status: "rejected", possiblePartialEffects: false, error });
const cancelled = error => ({ status: "cancelled", possiblePartialEffects: true, error });
const empty = { edits: 0, saves: 0, title: "", saved: "", receipt: "idle" };

function setup(t) {
  const directory = createHostDirectory();
  async function start(host, options) {
    const app = await startApplication(directory, host, options);
    t.after(() => app.close());
    return app;
  }
  return { start, agent: directory.agent };
}

test("three independent processes discover late peers and write a verified selection only after fresh approval",
  { timeout: 30000 }, async t => {
    const { start, agent } = setup(t);
    const catalog = await start("catalog");
    assert.deepEqual(agent.discover({ host: "service" }).entries, []);
    const selection = agent.resolve({ task: "inspect" });
    const read = catalog.grant(selection, "inspect");
    const result = await agent.invoke(selection, "inspect", {}, read.permit);
    assert.equal(result.status, "verified");
    assert.equal(result.effects, 2);
    assert.deepEqual(result.result, { type: "string", value: values.selection });

    const editor = await start("editor");
    const first = agent.resolve({ task: "save_draft" });
    const original = editor.grant(first, "save_draft");
    const service = await start("service");
    assert.equal(new Set([catalog.pid, service.pid, editor.pid]).size, 3);
    for (const { host, objects } of participants) {
      const rows = agent.discover({ host }).entries;
      assert.deepEqual(rows.map(({ reference, tasks }) => ({ object: reference.object, tasks })), objects);
    }
    assert.throws(() => agent.resolve({ task: "inspect" }), /ambiguous/);
    const status = agent.resolve({ host: "service", task: "inspect" });
    assert.deepEqual(await agent.invoke(status, "inspect", {}, read.permit), rejected("permission_denied"));
    const check = service.grant(status, "inspect");
    const ready = await agent.invoke(status, "inspect", {}, check.permit);
    assert.equal(ready.status, "verified");
    assert.equal(ready.result.value, values.status);
    await editor.close();
    assert.equal(agent.discover({ host: "editor" }).entries.length, 0);
    assert.deepEqual(await agent.invoke(first, "save_draft", args, original.permit), rejected("stale_reference"));

    const replacement = await start("editor");
    const next = agent.resolve({ task: "save_draft" });
    assert.notEqual(first.instance, next.instance);
    assert.notEqual(first.visit, next.visit);
    assert.equal(first.object, next.object);
    assert.equal(first.revision, next.revision);
    assert.deepEqual(await agent.invoke(next, "save_draft", args, original.permit), rejected("permission_denied"));
    const approval = replacement.grant(next, "save_draft");
    assert.deepEqual(await agent.invoke(first, "save_draft", args, approval.permit), rejected("stale_reference"));
    assert.deepEqual(await replacement.snapshot(), empty);
    const saved = await agent.invoke(next, "save_draft", { title: result.result.value }, approval.permit);
    assert.equal(saved.status, "verified");
    assert.equal(saved.effects, 10);
    assert.equal(saved.result.value, values.selection);
    assert.deepEqual(await replacement.snapshot(), {
      edits: 1, saves: 1, title: values.selection, saved: values.selection, receipt: "confirmed",
    });
    const verify = replacement.grant(next, "inspect");
    const after = await agent.invoke(next, "inspect", {}, verify.permit);
    assert.equal(after.status, "verified");
    assert.deepEqual(after.result, result.result);
    assert.equal((await agent.invoke(selection, "inspect", {}, read.permit)).status, "verified");
    assert.equal((await agent.invoke(status, "inspect", {}, check.permit)).status, "verified");
  });

for (const { stage, edits, saves } of fixture.interruptions) {
  test("leave at " + stage + " fences the old editor and preserves only committed actions", { timeout: 20000 }, async t => {
    const { start, agent } = setup(t);
    const old = await start("editor", { pause: stage });
    const first = agent.resolve({ host: "editor" });
    const write = old.grant(first, "save_draft");
    const pending = agent.invoke(first, "save_draft", args, write.permit);
    const retained = { edits, saves, title: edits ? values.selection : "",
      saved: saves ? values.selection : "", receipt: saves ? "confirmed" : "idle" };
    assert.deepEqual(await Promise.race([old.paused, pending]), retained, stage);
    old.leave();
    assert.deepEqual(await pending, cancelled("host_left"));
    const newEditor = await start("editor");
    const fresh = agent.resolve({ host: "editor" });
    assert.deepEqual(await agent.invoke(fresh, "save_draft", args, write.permit), rejected("permission_denied"));
    await old.resume();
    assert.deepEqual(await old.snapshot(), retained);
    assert.deepEqual(await newEditor.snapshot(), empty);
    assert.deepEqual(await pending, cancelled("host_left"));
    await old.close();
    assert.equal(agent.resolve({ host: "editor" }).instance, newEditor.instance);
  });
}

test("unexpected exit after a save removes only the lost instance and never repeats its write", { timeout: 20000 }, async t => {
  const { start, agent } = setup(t);
  const first = await start("editor", { pause: "after-save" });
  const ref = agent.resolve({ host: "editor" });
  const permit = first.grant(ref, "save_draft").permit;
  const pending = agent.invoke(ref, "save_draft", args, permit);
  const observation = await Promise.race([first.paused, pending]);
  assert.equal(observation.saves, 1);
  const second = await start("editor");
  assert.throws(() => agent.resolve({ host: "editor" }), /ambiguous/);
  process.kill(first.pid, "SIGKILL");
  assert.deepEqual(await pending, cancelled("host_left"));
  await first.exited;
  assert.equal(agent.resolve({ host: "editor" }).instance, second.instance);
  assert.deepEqual(await second.snapshot(), empty);
});

test("a calling process exits mid-save, the live destination refuses both its late call and a copied permission",
  { timeout: 20000 }, async t => {
    const { start, agent } = setup(t);
    const catalog = await start("catalog");
    const editor = await start("editor", { pause: "before-save" });
    const service = await start("service");
    const probe = agent.resolve({ host: "service" });
    const read = service.grant(probe, "inspect");
    const ref = catalog.agent.resolve({ host: "editor" });
    const grant = editor.grant(ref, "save_draft", catalog.agent);
    const pending = catalog.agent.invoke(ref, "save_draft", args, grant.permit);
    const edited = { ...empty, edits: 1, title: values.selection };
    assert.deepEqual(await Promise.race([editor.paused, pending]), edited);
    process.kill(catalog.pid, "SIGKILL");
    assert.deepEqual(await pending, cancelled("caller_left"));
    await editor.resume();
    const fresh = await start("catalog");
    assert.deepEqual(await fresh.agent.invoke(ref, "save_draft", args, grant.permit), rejected("permission_denied"));
    assert.deepEqual(await editor.snapshot(), edited);
    assert.equal((await agent.invoke(probe, "inspect", {}, read.permit)).status, "verified");
  });

async function routeSetup(t, options) {
  const { prepareSave } = await import("../agent/directory/transfer.mjs");
  const { start, agent } = setup(t);
  const approvals = new Map();
  const hosts = {};
  for (const { host } of participants) {
    const app = hosts[host] = await start(host, host === "editor" ? options : undefined);
    const ref = agent.resolve({ instance: app.instance });
    approvals.set(app.instance, app.grant(ref, host === "editor" ? "save_draft" : "inspect"));
  }
  return { start, approvals, hosts, prepare: () => prepareSave(agent, approvals) };
}

test("one explicitly prepared route uses only its own grants and verified results", { timeout: 20000 }, async t => {
  const { start, approvals, hosts, prepare } = await routeSetup(t);
  const route = prepare();
  const extra = await start("service");
  assert.throws(prepare, /ambiguous/);
  const result = await route.run();
  assert.equal(result.status, "verified");
  assert.deepEqual(result.steps.map(step => step.effects), [2, 2, 10]);
  assert.equal((await hosts.editor.snapshot()).saved, values.selection);
  assert.equal((await route.run()).error, "spent");
  await extra.close();
  const pending = prepare();
  approvals.get(hosts.service.instance).revoke();
  assert.deepEqual(await pending.run(),
    { status: "cancelled", error: "dependency_retired", possiblePartialEffects: false, steps: [] });
  assert.equal((await hosts.editor.snapshot()).saves, 1);
});

test("a service restart during the editor write invalidates the prepared dependency only", { timeout: 20000 }, async t => {
  const { hosts, start, prepare } = await routeSetup(t, { pause: "before-save" });
  const pending = prepare().run();
  assert.equal((await Promise.race([hosts.editor.paused, pending])).edits, 1);
  await hosts.service.close();
  const result = await pending;
  assert.equal(result.status, "cancelled");
  assert.equal(result.possiblePartialEffects, true);
  assert.deepEqual(result.steps.map(step => step.status), ["verified", "verified", "cancelled"]);
  await start("service");
  assert.throws(prepare, /permission_denied/);
  await hosts.editor.resume();
  assert.deepEqual(await hosts.editor.snapshot(), { ...empty, title: values.selection, edits: 1 });
});

test("explicit instance selection never falls back to a surviving copy", { timeout: 20000 }, async t => {
  const { prepareSave } = await import("../agent/directory/transfer.mjs");
  const { start, agent } = setup(t);
  const approvals = new Map();
  const catalog = await start("catalog");
  const first = await start("editor");
  const second = await start("editor");
  const service = await start("service");
  for (const app of [catalog, service, first, second]) {
    const ref = agent.resolve({ instance: app.instance });
    approvals.set(app.instance, app.grant(ref, ref.host === "editor" ? "save_draft" : "inspect"));
  }
  const chosen = new Map([["editor", second.instance]]);
  const route = prepareSave(agent, approvals, chosen);
  assert.equal((await route.run()).status, "verified");
  assert.deepEqual(await first.snapshot(), empty);
  assert.equal((await second.snapshot()).saves, 1);
  await second.close();
  assert.throws(() => prepareSave(agent, approvals, chosen), /not_found/);
  assert.deepEqual(await first.snapshot(), empty);
});

test("the standalone demo records incremental membership, lost authority and one addressed save",
  { timeout: 30000 }, async () => {
    const { execFile } = await import("node:child_process");
    const { promisify } = await import("node:util");
    const { fileURLToPath } = await import("node:url");
    const demo = fileURLToPath(new URL("../agent/directory-demo.mjs", import.meta.url));
    const { stdout } = await promisify(execFile)(process.execPath, [demo, "--editors", "2"], { timeout: 25000 });
    const report = JSON.parse(stdout);
    assert.equal(report.live, 4);
    assert.deepEqual(report.changes, ["joined:service", "left:editor", "joined:editor"]);
    assert.equal(report.stalePlan, "cancelled");
    assert.equal(report.staleSteps, 0);
    assert.equal(report.oldAddress, "stale_reference");
    assert.equal(report.oldPermission, "permission_denied");
    assert.equal(report.status, "verified");
    assert.deepEqual(report.effects, [2, 2, 10]);
    assert.equal(report.saved, values.selection);
    assert.deepEqual(report.writes, [0, 1]);
  });

test("regrant after revocation cannot reuse the live editor before its old callback drains", { timeout: 20000 }, async t => {
  const { start, agent } = setup(t);
  const app = await start("editor", { pause: "before-save" });
  const ref = agent.resolve({ host: "editor" });
  const write = app.grant(ref, "save_draft");
  const pending = agent.invoke(ref, "save_draft", args, write.permit);
  const edited = { ...empty, title: values.selection, edits: 1 };
  assert.deepEqual(await Promise.race([app.paused, pending]), edited);
  write.revoke();
  assert.deepEqual(await pending, cancelled("permission_revoked"));
  const fresh = app.grant(ref, "inspect");
  await app.workerStopped;
  assert.deepEqual(await app.snapshot(), edited);
  assert.deepEqual(await agent.invoke(ref, "inspect", {}, fresh.permit), rejected("busy"));
  await app.resume();
  assert.deepEqual(await app.snapshot(), edited);
  assert.equal((await agent.invoke(ref, "inspect", {}, fresh.permit)).status, "verified");
  assert.deepEqual(await agent.invoke(ref, "save_draft", args, write.permit), rejected("permission_denied"));
});

test("an editor process discovers its source and reads only with its own still-live grant",
  { timeout: 20000 }, async t => {
    const { start, agent } = setup(t);
    const editor = await start("editor");
    assert.deepEqual(await editor.locateSelection(), rejected("not_found"));
    const source = await start("catalog");
    const ref = agent.resolve({ instance: source.instance });
    assert.deepEqual(await editor.locateSelection(), { status: "located", reference: ref });
    const launcherRead = source.grant(ref, "inspect");
    assert.deepEqual(await editor.readSelection(launcherRead.permit), rejected("permission_denied"));
    const paired = source.grant(ref, "inspect", editor.agent);
    const observed = await editor.readSelection(paired.permit);
    assert.deepEqual(observed, { status: "verified", possiblePartialEffects: false,
      result: { type: "string", value: values.selection }, effects: 2 });
    await editor.close();
    const next = await start("editor");
    assert.deepEqual(await next.readSelection(paired.permit), rejected("not_found"));
    assert.deepEqual(await next.locateSelection(), { status: "located", reference: ref });
    assert.deepEqual(await next.readSelection(paired.permit), rejected("permission_denied"));
    const granted = source.grant(ref, "inspect", next.agent);
    await source.close();
    const replacement = await start("catalog");
    const fresh = agent.resolve({ instance: replacement.instance });
    assert.deepEqual(await next.readSelection(granted.permit), rejected("stale_reference"));
    assert.deepEqual(await next.locateSelection(), { status: "located", reference: fresh });
    assert.deepEqual(await next.readSelection(granted.permit), rejected("permission_denied"));
    const read = replacement.grant(fresh, "inspect", next.agent);
    assert.deepEqual(await next.readSelection(read.permit), observed);
    await start("catalog");
    assert.deepEqual(await next.locateSelection(), rejected("ambiguous"));
    assert.deepEqual(await next.readSelection(read.permit), rejected("not_found"));
    assert.deepEqual(await next.snapshot(), empty);
  });

test("account switching retires the editor's pending lookup, cached selection and delayed preview", { timeout: 20000 }, async t => {
  const { start, agent } = setup(t);
  const account = createAccountPairing();
  const one = { issuer: "local", subject: "one" }, two = { issuer: "local", subject: "two" };
  const source = await start("catalog");
  const editor = await start("editor", { accountPairing: account.pairing });
  const ref = agent.resolve({ instance: source.instance });
  const grant = () => source.grant(ref, "inspect", editor.agent);
  const located = { status: "located", reference: ref };
  const retired = { status: "cancelled", error: "account_changed", possiblePartialEffects: false };
  account.signIn(one);
  const pending = editor.locateSelection();
  account.signIn(two);
  assert.deepEqual(await pending, retired);
  const second = grant();
  assert.deepEqual(await editor.readSelection(second.permit), rejected("not_found"));
  assert.deepEqual(await editor.locateSelection(), located);
  assert.equal((await editor.readSelection(second.permit)).result.value, values.selection);
  const delayed = editor.readSelection(second.permit);
  account.signIn(one);
  account.signIn(two);
  assert.deepEqual(await delayed, retired);
  const fresh = grant();
  assert.deepEqual(await editor.readSelection(fresh.permit), rejected("not_found"));
  assert.deepEqual(await editor.locateSelection(), located);
  assert.deepEqual(await editor.readSelection(second.permit), rejected("permission_denied"));
  assert.equal((await editor.readSelection(fresh.permit)).result.value, values.selection);
  account.signOut();
  assert.deepEqual(await editor.locateSelection(), rejected("account_required"));
  assert.deepEqual(await editor.snapshot(), empty);
});
