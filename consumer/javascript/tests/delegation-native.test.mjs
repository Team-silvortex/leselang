import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { channel } from "node:diagnostics_channel";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createHostDirectory } from "../agent/directory/directory.mjs";
import { startApplication } from "../agent/directory/process.mjs";

const load = async name => JSON.parse(await readFile(new URL(
  "../../../fixtures/discovery/" + name + "-v1.json", import.meta.url), "utf8"));
const fixture = await load("delegation");

function launchNative(directory, jobStore) {
  const children = channel("child_process");
  let child;
  const capture = event => { child = event.process; };
  children.subscribe(capture);
  try {
    const started = startApplication(directory, "jobs", { executor: "rust", jobStore });
    return { child, started };
  } finally { children.unsubscribe(capture); }
}

function holdFrameUntilExit(child) {
  const events = [], bytes = [];
  child.stdout.pause();
  child.stdout.on("data", chunk => { events.push("data"); bytes.push(chunk); });
  child.once("exit", () => {
    events.push("exit");
    child.stdout.resume();
  });
  return () => {
    assert.equal(events[0], "exit");
    return JSON.parse(Buffer.concat(bytes).toString()).type;
  };
}

for (const frame of ["error", "ready"]) {
  test("native authority exit before a buffered startup " + frame, { timeout: 10000 }, async t => {
    const root = await mkdtemp(join(tmpdir(), "lese-startup-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const directory = createHostDirectory();
    const path = join(root, "jobs.sqlite");
    const create = { mode: "create", path };
    const originalHost = await startApplication(directory, "jobs", { executor: "rust", jobStore: create });
    await originalHost.close();
    const original = await readFile(path);
    const { child, started } = launchNative(directory, frame === "error" ? create : { mode: "memory" });
    const delivered = holdFrameUntilExit(child);
    // EOF lets a healthy authority send ready and then exit as well.
    child.stdin.end();
    const result = await started.then(async app => { await app.close(); return "joined"; }, error => error.message);
    assert.equal(delivered(), frame);
    assert.deepEqual(directory.agent.discover().entries, []);
    assert.deepEqual(await readFile(path), original);
    assert.equal(result, frame === "error" ? "job_store_exists" : "participant_closed");
  });
}

test("native authority exit retires grants before a buffered snapshot", { timeout: 10000 }, async t => {
  const directory = createHostDirectory();
  const { child, started } = launchNative(directory, { mode: "memory" });
  const app = await started;
  t.after(() => app.close());
  const ref = directory.agent.resolve({ instance: app.instance });
  const grant = app.grant(ref, "submit");
  assert.equal(grant.signal.aborted, false);
  let retiredAtExit;
  child.once("exit", () => { retiredAtExit = grant.signal.aborted; });
  const delivered = holdFrameUntilExit(child);
  const pending = app.snapshot();
  child.stdin.end();
  await assert.rejects(pending, /participant_closed/);
  assert.equal(retiredAtExit, true);
  assert.deepEqual(directory.agent.discover().entries, []);
  await app.exited;
  assert.equal(delivered(), "snapshot");
});

async function setup(t, extra = {}, peers = { outboundOnly: true }) {
  const root = await mkdtemp(join(tmpdir(), "lese-native-"));
  const path = join(root, "jobs.sqlite");
  const apps = [];
  t.after(async () => {
    await Promise.all(apps.map(app => app.close()));
    await rm(root, { recursive: true, force: true });
  });
  const directory = createHostDirectory();
  async function start(host, options) {
    const app = await startApplication(directory, host, options);
    apps.push(app);
    return app;
  }
  const a = await start("catalog", peers), d = await start("editor", peers);
  const b = await start("jobs", { executor: "rust", jobStore: { path, mode: "create" }, ...extra });
  assert.equal(b.executor, "rust");
  const authority = a.agent.resolve({ instance: b.instance });
  const proposal = { ...fixture.contract, authority, caller: a.instance,
    recovery: { ...fixture.contract.recovery, reader: d.instance } };
  return { a, b, d, path, proposal, start };
}

test("the native executor advertises the same tasks and reserves an intent without a job", async t => {
  const { b, d, proposal, path } = await setup(t);
  const { entries } = d.agent.discover({ instance: b.instance });
  assert.deepEqual(entries.map(entry => entry.tasks), [fixture.tasks]);
  const contract = await b.bindDelegation(proposal);
  assert.deepEqual(contract, proposal);
  assert.deepEqual(await b.snapshot(), { submissions: 0, jobs: 0, reads: 0 });
  await b.close();
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const binding = db.prepare("SELECT intent, contract FROM delegations").get();
    assert.equal(binding.intent, contract.authority.object);
    assert.equal(binding.contract, JSON.stringify(contract));
    for (const table of ["jobs", "documents"])
      assert.equal(db.prepare("SELECT count(*) AS n FROM " + table).get().n, 0);
  } finally { db.close(); }
});

test("outbound-only peers submit and read through a fresh pairing without publishing any GUI tasks", async t => {
  const cold = await load("delegation-cold");
  const { a, b, d, proposal, path, start } = await setup(t, {}, { outboundOnly: true });
  assert.deepEqual(a.agent.discover().entries.map(item => item.reference.host), ["jobs"]);
  assert.equal(a.grant, undefined);
  assert.equal(d.readSelection, undefined);
  const opts = { outboundOnly: true, recoverySubject: cold.reader_subject };
  const reader = await start("editor", opts);
  const original = await b.bindForRestart({ ...proposal,
    recovery: { ...proposal.recovery, reader: reader.instance } }, reader.agent);
  const write = b.grant(proposal.authority, "submit", a.agent);
  const submitted = await a.delegate(original.origin, fixture.input, write.permit);
  assert.equal(submitted.status, "verified");
  const old = b.grant(proposal.authority, "recover", reader.agent);
  await Promise.all([a.close(), d.close(), reader.close(), b.close()]);
  assert.equal(old.signal.aborted, true);
  const next = await start("jobs", { executor: "rust", jobStore: { mode: "recover", path } });
  const replacement = await start("editor", opts);
  const ref = replacement.agent.resolve({ instance: next.instance });
  const handle = await next.assignRecovery(original, ref, replacement.agent);
  assert.deepEqual(await replacement.recover(handle, old.permit), cold.denied);
  const read = next.grant(ref, "recover", replacement.agent);
  const result = await replacement.recover(handle, read.permit);
  assert.deepEqual(result.observation, { receipt: submitted.receipt, status: "succeeded", result: fixture.result });
  assert.deepEqual(await next.snapshot(), { submissions: 0, jobs: 1, reads: 2 });
  await replacement.close();
  assert.equal(read.signal.reason, "caller_left");
});

test("outbound-only pairing rejects a job executor or ambiguous mode", async () => {
  const directory = createHostDirectory();
  for (const [role, outboundOnly] of [["jobs", true], ["service", true], ["catalog", "true"]]) {
    await assert.rejects(async () => {
      const app = await startApplication(directory, role, { outboundOnly });
      await app.close();
    }, /invalid_participant_mode/);
  }
  assert.deepEqual(directory.agent.discover().entries, []);
});

test("unsupported executor choices cannot silently run a JavaScript authority", async () => {
  const directory = createHostDirectory();
  for (const [host, executor] of [["jobs", "other"], ["jobs", "rust"], ["editor", "rust"]]) {
    await assert.rejects(async () => {
      const app = await startApplication(directory, host, { executor });
      await app.close();
    }, /invalid_executor/);
    assert.equal(directory.agent.discover().entries.length, 0);
  }
});

test("Rust executes one submit Effect and a second grant cannot replay the write", async t => {
  const { a, b, proposal, path } = await setup(t);
  const contract = await b.bindDelegation(proposal);
  const permit = () => b.grant(proposal.authority, "submit", a.agent).permit;
  const reply = await a.delegate(contract, fixture.input, permit());
  assert.equal(reply.status, "verified");
  assert.equal(reply.effects, 1);
  assert.ok(reply.receipt);
  assert.deepEqual(await a.delegate(contract, "other", permit()), fixture.replay);
  assert.deepEqual(await b.snapshot(), { submissions: 1, jobs: 1, reads: 0 });
  await b.close();
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const row = db.prepare("SELECT intent, receipt, status, result, value FROM jobs JOIN documents USING (intent, receipt)").get();
    assert.deepEqual({ ...row }, { intent: proposal.authority.object, receipt: reply.receipt,
      status: "succeeded", result: fixture.result, value: fixture.input });
  } finally { db.close(); }
});

for (const [pause, writes] of [["before-submit", 0], ["after-commit", 1]]) {
  test("revoking A's grant at " + pause + " leaves exactly " + writes + " native writes", async t => {
    const { a, b, proposal, path } = await setup(t, { pause });
    const contract = await b.bindDelegation(proposal);
    const write = b.grant(proposal.authority, "submit", a.agent);
    const pending = a.delegate(contract, fixture.input, write.permit);
    const state = { submissions: writes, jobs: writes, reads: 0 };
    assert.deepEqual(await Promise.race([b.paused, pending]), state);
    write.revoke();
    assert.deepEqual(await pending, { status: "cancelled", error: "permission_revoked", possiblePartialEffects: true });
    await b.resume();
    assert.deepEqual(await b.snapshot(), state);
    await b.close();
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const rows = db.prepare("SELECT value FROM documents").all();
      assert.deepEqual(rows.map(r => r.value), writes ? [fixture.input] : []);
      assert.equal(db.prepare("SELECT count(*) AS n FROM jobs").get().n, writes);
    } finally { db.close(); }
  });
}

for (const [label, invalid] of [
  ["the Rust dispatch boundary needs a current reply from the live pairing owner", ""],
  ["a stale approval retires the Rust pipe before any later command",
    JSON.stringify({ type: "approval", id: 1, operation: "jobs.submit", allowed: true })],
  ["an unrelated operation retires the Rust pipe before any later command",
    JSON.stringify({ type: "approval", id: 2, operation: "jobs.observe", allowed: true })],
  ["an oversized approval retires the Rust pipe before its tail can become a command", " ".repeat(32769)],
]) test(label, { timeout: 15000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "lese-approval-"));
  const path = join(root, "jobs.sqlite");
  const suffix = process.platform === "win32" ? ".exe" : "";
  const binary = fileURLToPath(new URL("../../../target/lean/leselang-job-authority" + suffix, import.meta.url));
  const child = spawn(binary, ["jobs", "", "1", "create", path]);
  const closed = once(child, "close");
  t.after(async () => {
    child.stdin.end();
    await closed;
    await rm(root, { recursive: true, force: true });
  });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const get = async () => JSON.parse((await lines.next()).value);
  const send = object => child.stdin.write(JSON.stringify(object) + "\n");
  const ready = await get();
  const authority = { ...fixture.contract.authority, object: ready.manifest.objects[0].object };
  send({ type: "bind", id: 1, request: { ...fixture.contract, authority } });
  assert.equal((await get()).outcome.status, "bound");
  send({ type: "call", id: 2, caller: fixture.contract.caller, request: {
    reference: authority, task: "submit", arguments: { value: fixture.input },
  } });
  assert.deepEqual(await get(), { type: "authorize", id: 2, operation: "jobs.submit" });
  const query = JSON.stringify({ type: "snapshot", id: 3 }) + "\n";
  child.stdin.end(invalid ? invalid + (invalid.trim() ? "\n" : "") + query : "");
  await closed;
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    assert.equal(db.prepare("SELECT count(*) AS n FROM jobs").get().n, 0);
    assert.equal(db.prepare("SELECT count(*) AS n FROM documents").get().n, 0);
    if (invalid) assert.equal((await lines.next()).done, true, "a malformed approval must close the pipe");
  } finally { db.close(); }
});
