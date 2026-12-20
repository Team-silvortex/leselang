import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createAccountPairing, createHostDirectory } from "../agent/directory/directory.mjs";
import { startApplication } from "../agent/directory/process.mjs";
import { executorTest } from "../agent/delegation/authority-tests.mjs";

const load = async name => JSON.parse(await readFile(new URL(
  "../../../fixtures/discovery/" + name + ".json", import.meta.url)));
const fixture = await load("delegation-account-v1");
const trial = await load("delegation-v2");
const lost = trial.cases.lost_reply;
const options = { timeout: 20000 };

function inspect(path, version = 2) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const rows = sql => db.prepare(sql).all().map(row => ({ ...row }));
    return {
      jobs: rows("SELECT intent,receipt,status,result FROM jobs"),
      documents: rows("SELECT intent,receipt,value FROM documents"),
      active: version === 1 ? undefined : rows("SELECT environment,target,edition,revision FROM active_documents"),
    };
  } finally { db.close(); }
}

async function setup({ t, executor }, { pause, readerPause, slots = 1 } = {}) {
  const root = await mkdtemp(join(tmpdir(), "lese-account-")), path = join(root, "jobs.sqlite");
  // Independent host identities. No application reads an account from the job.
  const primary = { issuer: crypto.randomUUID(), subject: crypto.randomUUID() };
  const other = { issuer: primary.issuer, subject: crypto.randomUUID() };
  const elsewhere = { issuer: crypto.randomUUID(), subject: primary.subject };
  const rows = [], apps = [];
  async function close() { await Promise.all(apps.map(app => app.close())); }
  t.after(async () => { await close(); await rm(root, { recursive: true, force: true }); });
  function owner() {
    const directory = createHostDirectory({ log: { minLevel: "debug", sink: row => rows.push(row) } });
    async function launch(host, opts) {
      const app = await startApplication(directory, host, { outboundOnly: host !== "jobs", ...opts });
      apps.push(app);
      return app;
    }
    return {
      caller: () => launch("catalog"),
      reader: (account, extra = {}) => launch("editor", { accountPairing: account.pairing, ...extra }),
      fixed: subject => launch("editor", { recoverySubject: subject }),
      jobs: (mode, extra = {}) => launch("jobs", { executor, jobStore: { mode, path }, ...extra }),
    };
  }
  const first = owner(), account = createAccountPairing();
  account.signIn(primary);
  const a = await first.caller(), d = await first.reader(account, { pause: readerPause });
  const b = await first.jobs("create", { pause, intentSlots: slots });
  const entries = a.agent.discover({ instance: b.instance }).entries;
  function reserve(index = 0, contract = trial.contract) {
    return b.bindForRestart({ ...contract, caller: a.instance, authority: entries[index].reference,
      recovery: { ...contract.recovery, reader: d.instance } }, d.agent);
  }
  return { path, primary, other, elsewhere, rows, owner, first, close, account, a, b, d, reserve };
}

async function committed(t) {
  const group = await setup(t, { pause: "after-commit" });
  const { a, b, reserve, path } = group;
  const record = await reserve();
  const write = b.grant(record.origin.authority, "submit", a.agent);
  const outcome = a.delegate(record.origin, lost.input, write.permit);
  assert.deepEqual(await Promise.race([b.paused, outcome]), { submissions: 1, jobs: 1, reads: 0 });
  process.kill(b.pid, "SIGKILL");
  assert.deepEqual(await outcome, { status: "cancelled", error: "host_left", possiblePartialEffects: true });
  await group.close();
  const state = inspect(path);
  const intent = record.origin.authority.object, receipt = state.jobs[0].receipt;
  assert.deepEqual(state, {
    jobs: [{ intent, receipt, status: "succeeded", result: lost.result }],
    documents: [{ intent, receipt, value: lost.input }],
    active: [{ target: "manual", environment: "staging", edition: lost.input, revision: 1 }],
  });
  return { ...group, record: structuredClone(record), receipt, bytes: await readFile(path), state };
}

async function reopen(group, { participant, pause, outboundOnly = true, identity = group.primary } = {}) {
  const owner = group.owner(), account = createAccountPairing();
  if (identity) account.signIn(identity);
  const d = await owner.reader(account, { outboundOnly, pause: participant === "reader" ? pause : "" });
  const b = await owner.jobs("recover", { pause: participant === "authority" ? pause : "" });
  const ref = d.agent.resolve({ instance: b.instance, object: group.record.origin.authority.object });
  const assign = (reader = d, record = group.record) => b.assignRecovery(record, ref, reader.agent);
  const grant = (reader = d) => b.grant(ref, "recover", reader.agent);
  return { account, d, b, ref, assign, grant, owner };
}

executorTest("independent account pairing binds both the issuer and subject after restart", options, async t => {
  const group = await committed(t);
  const { record, primary, elsewhere, other, receipt } = group;
  assert.deepEqual(record, { profile: fixture.profile, schema_version: fixture.schema_version,
    origin: record.origin, reader_subject: primary });
  const { d, b, account, assign, grant, owner } = await reopen(group, { identity: null });
  assert.notEqual(d.instance, record.origin.recovery.reader);
  await assert.rejects(assign(), /restart_not_eligible/);
  for (const identity of [elsewhere, other]) {
    account.signIn(identity);
    await assert.rejects(assign(), /restart_not_eligible/);
    await assert.rejects(assign(d, { ...record, reader_subject: identity }), /evidence_mismatch/);
  }
  const fixed = await owner.fixed(primary.subject);
  await assert.rejects(assign(fixed), /restart_not_eligible/);
  await assert.rejects(assign(fixed, { ...record, schema_version: 2, reader_subject: primary.subject }), /evidence_mismatch/);
  assert.deepEqual(await b.snapshot(), { submissions: 0, jobs: 1, reads: 0 });
  const copy = { ...primary };
  account.signIn(copy);
  copy.subject = other.subject;
  const handle = await assign();
  assert.deepEqual(await d.recover(handle), fixture.retired_grant);
  const reply = await d.recover(handle, grant().permit);
  assert.deepEqual(reply.observation, { receipt, status: lost.request, result: lost.result });
  assert.equal(reply.proof.conclusion, "goal_met");
  assert.deepEqual(await b.snapshot(), { submissions: 0, jobs: 1, reads: 3 });
  assert.deepEqual(await readFile(group.path), group.bytes);
});

test("pairing must come from the owner and cannot silently fall back to the fixed subject", async () => {
  const dir = createHostDirectory(), account = createAccountPairing();
  const fixed = { recoverySubject: "fixture-reader" };
  for (const [host, accountPairing, opts] of [
    ["editor", account.pairing, fixed], ["editor", {}, {}], ["editor", fixture.example_principal, {}],
    ["catalog", account.pairing, {}],
  ]) {
    await assert.rejects(async () => {
      const app = await startApplication(dir, host, { accountPairing, outboundOnly: true, ...opts });
      await app.close();
    }, /invalid_account_pairing/);
  }
});

executorTest("a new account cannot reuse the live route even with a newly requested grant", options, async t => {
  const group = await committed(t);
  const { b, d, ref, account, assign, grant } = await reopen(group);
  const handle = await assign(), old = grant();
  account.signIn(group.other);
  assert.equal(old.signal.reason, "account_changed");
  assert.deepEqual(await d.agent.invoke(ref, "recover", {}, old.permit), fixture.retired_grant);
  await assert.rejects(assign(), /restart_not_eligible/);
  // Exercise the low-level directory route too. A fresh approval alone must
  // never give a replacement account access to the former account's intent.
  const attempt = async () => {
    try { return await d.agent.invoke(ref, "recover", {}, grant().permit); }
    catch (error) { return error.message; }
  };
  assert.equal(await attempt(), fixture.unpaired);
  assert.deepEqual(await d.recover(handle, old.permit), fixture.retired_handle);
  assert.equal(await d.forgetRecovery(handle), false);
  const bound = { ...group.record.origin, authority: ref,
    recovery: { ...group.record.origin.recovery, reader: d.instance } };
  await assert.rejects(d.keepRecovery(bound), /restart_not_eligible/);
  account.signIn(group.primary);
  assert.equal(await attempt(), fixture.unpaired);
  const freshHandle = await assign();
  assert.notEqual(freshHandle, handle);
  assert.deepEqual(await d.recover(freshHandle, old.permit), fixture.retired_grant);
  const fresh = grant();
  assert.deepEqual(await d.recover(handle, fresh.permit), fixture.retired_handle);
  const current = await d.recover(freshHandle, fresh.permit);
  assert.equal(current.observation.receipt, group.receipt);
  assert.deepEqual(await b.snapshot(), { submissions: 0, jobs: 1, reads: 3 });
  assert.deepEqual(await readFile(group.path), group.bytes);
});

function transition(account, group, action) {
  if (action === "logout") return account.signOut();
  if (action === "issuer") return account.signIn(group.elsewhere);
  if (action !== "replace") account.signIn(group.other);
  if (action === "return" || action === "replace") account.signIn(group.primary);
}

for (const [name, scenario] of Object.entries(fixture.cases)) {
  executorTest("pending account read / " + name, options, async t => {
    const group = await committed(t);
    const { account, d, b, ref, assign, grant } = await reopen(group, scenario);
    const originalPid = d.pid;
    const handle = await assign(), read = grant();
    const pending = d.recover(handle, read.permit);
    const heldByReader = scenario.participant === "reader";
    const held = heldByReader ? d : b;
    const counters = { submissions: 0, jobs: 1, reads: scenario.reads };
    assert.deepEqual(await Promise.race([held.paused, pending]), heldByReader
      ? { status: "verified", hasObservation: true } : counters);
    transition(account, group, scenario.transition);
    assert.equal(read.signal.reason, fixture.delivery.error);
    // A later, independent control is a deterministic fence. D's old caller
    // must already be settled while the held process still owns its slot.
    const barrier = d.forgetRecovery(handle);
    assert.deepEqual(await Promise.race([pending, barrier.then(() => "still waiting")]), fixture.delivery);
    assert.equal(await barrier, false);
    assert.deepEqual(await d.agent.invoke(ref, "recover", {}, read.permit), fixture.retired_grant);
    assert.throws(() => grant(), /restart_not_eligible/);
    if (!["return", "replace"].includes(scenario.transition)) {
      await assert.rejects(assign(), /restart_not_eligible/);
      account.signIn(group.primary);
    }
    assert.throws(() => grant(), /restart_not_eligible/);
    const second = await assign(), fresh = grant();
    assert.notEqual(handle, second);
    assert.deepEqual(await d.recover(handle, fresh.permit), fixture.retired_handle);
    assert.deepEqual(await d.recover(second, read.permit), fixture.retired_grant);
    if (!heldByReader) assert.equal((await d.recover(second, fresh.permit)).error, "busy");
    assert.deepEqual(await b.snapshot(), counters);
    await held.resume();
    assert.deepEqual(await pending, fixture.delivery);
    assert.equal(d.pid, originalPid);
    assert.equal(fresh.signal.aborted, false);
    const current = await d.recover(second, fresh.permit);
    assert.deepEqual(current.observation, { receipt: group.receipt, status: lost.request, result: lost.result });
    assert.equal(current.proof.conclusion, "goal_met");
    assert.equal((await d.agent.invoke(ref, "submit", { value: "again" }, fresh.permit)).error, "unknown_task");
    assert.deepEqual(await b.snapshot(), { ...counters, reads: scenario.reads + 3 });
    assert.deepEqual(inspect(group.path), group.state);
    assert.deepEqual(await readFile(group.path), group.bytes);
    const log = JSON.stringify(group.rows);
    for (const value of [group.primary.issuer, group.primary.subject, group.other.subject, group.elsewhere.issuer,
      handle, second, group.receipt, lost.input, lost.result, group.path, ref.object])
      assert.ok(!log.includes(value), "account or business data exposed in the log");
  });
}

test("the JavaScript reader discards an already buffered receipt inside its own process", options, async t => {
  const peer = fork(new URL("../agent/directory/child.mjs", import.meta.url),
    ["editor", "before-recovery-delivery", "1", "--outbound-only"],
    { execArgv: [], stdio: ["ignore", "ignore", "ignore", "ipc"] });
  const closed = once(peer, "close");
  t.after(async () => { if (peer.connected) peer.send({ type: "close" }); await closed; });
  const receive = () => Promise.race([once(peer, "message").then(([message]) => message),
    closed.then(() => { throw new Error("reader exited before delivery"); })]);
  assert.deepEqual(await receive(), { type: "ready", outbound: "editor" });
  peer.send({ type: "keep", id: 1, request: { contract: trial.contract } });
  const { handle } = (await receive()).outcome;
  peer.send({ type: "recover", id: 2, request: handle });
  assert.equal((await receive()).type, "peer");
  peer.send({ type: "recover", id: 4, request: handle });
  assert.equal((await receive()).type, "peer");
  peer.send({ type: "peerResult", id: 2, outcome: { status: "verified", possiblePartialEffects: false,
    observation: { receipt: "old-receipt", status: "succeeded", result: lost.result }, proof: { intent: "old-intent" } } });
  assert.deepEqual(await receive(), { type: "paused", state: { status: "verified", hasObservation: true } });
  peer.send({ type: "accountChanged" });
  peer.send({ type: "recall", id: 3, request: handle });
  assert.deepEqual(await receive(), { type: "result", id: 3, outcome: {} });
  peer.send({ type: "resume" });
  assert.deepEqual(await receive(), { type: "result", id: 2, outcome: fixture.delivery });
  peer.send({ type: "peerResult", id: 4, outcome: { status: "verified", observation: { result: "late" } } });
  assert.deepEqual(await receive(), { type: "result", id: 4, outcome: fixture.delivery });
});

test("the Node executor checks the paired identity separately from the restart record", options, async t => {
  const { openJobStore } = await import("../agent/delegation/store.mjs");
  const { openJobAuthority } = await import("../agent/delegation/jobs.mjs");
  const group = await committed({ t, executor: "node" });
  const { record, path, primary, other, elsewhere } = group;
  const b = openJobAuthority(() => {}, 1, openJobStore(path, "recover"));
  t.after(() => b.close());
  const reference = { ...record.origin.authority, instance: "next", visit: "fresh" };
  const restore = subject => b.restore({ reference, record, reader: "new-reader", subject });
  for (const subject of [undefined, null, primary.subject, other, elsewhere, { ...primary, session: "old" }]) {
    assert.deepEqual(restore(subject), { status: "rejected", error: "evidence_mismatch", possiblePartialEffects: false });
  }
  assert.deepEqual(restore(primary), { status: "bound" });
  assert.deepEqual(b.snapshot(), { submissions: 0, jobs: 1, reads: 0 });
  assert.deepEqual(await readFile(path), group.bytes);
});

executorTest("a delayed keep acknowledgement cannot publish a handle into a different login", options, async t => {
  const { account, b, d, primary, other, reserve, path } = await setup(t);
  const record = await reserve();
  const pending = d.keepRecovery(record.origin);
  account.signIn(other);
  account.signIn(primary);
  await assert.rejects(pending, /restart_not_eligible/);
  assert.throws(() => b.grant(record.origin.authority, "recover", d.agent), /restart_not_eligible/);
  await assert.rejects(d.keepRecovery(record.origin), /restart_not_eligible/);
  assert.deepEqual(await b.snapshot(), { submissions: 0, jobs: 0, reads: 0 });
  await b.close();
  assert.deepEqual(inspect(path), { jobs: [], documents: [], active: [] });
});

executorTest("an in-flight assignment is retired even when the same subject returns", options, async t => {
  const group = await committed(t);
  const { account, b, d, assign, grant } = await reopen(group);
  const pending = assign();
  account.signIn(group.other);
  account.signIn(group.primary);
  await assert.rejects(pending, /restart_not_eligible/);
  assert.throws(grant, /restart_not_eligible/);
  assert.deepEqual(await b.snapshot(), { submissions: 0, jobs: 1, reads: 0 });
  const current = await assign();
  assert.equal((await d.recover(current, grant().permit)).observation.receipt, group.receipt);
  assert.deepEqual(await b.snapshot(), { submissions: 0, jobs: 1, reads: 3 });
  assert.deepEqual(await readFile(group.path), group.bytes);
});

executorTest("a registered D can read its second account's own job while the first delivery drains", options, async t => {
  const group = await setup(t, { slots: 2 });
  const { a, primary, other, path } = group;
  const records = [], receipts = [];
  for (const index of [0, 1]) {
    if (index) group.account.signIn(other);
    const record = await group.reserve(index);
    const write = group.b.grant(record.origin.authority, "submit", a.agent);
    const submitted = await a.delegate(record.origin, lost.input, write.permit);
    assert.equal(submitted.status, "verified");
    records.push(record);
    receipts.push(submitted.receipt);
  }
  assert.notEqual(receipts[0], receipts[1]);
  assert.deepEqual(await group.b.snapshot(), { submissions: 2, jobs: 2, reads: 0 });
  await group.close();
  const bytes = await readFile(path), state = inspect(path);
  assert.equal(state.documents.length, 2);
  assert.equal(state.active[0].revision, 2);
  const { d, b, account, assign, grant, ref } = await reopen({ ...group, record: records[0] },
    { ...fixture.cases.switch_before_delivery, outboundOnly: false });
  const second = d.agent.resolve({ instance: b.instance, object: records[1].origin.authority.object });
  const assignSecond = () => b.assignRecovery(records[1], second, d.agent);
  await assert.rejects(assignSecond(), /restart_not_eligible/);
  const firstHandle = await assign(), firstGrant = grant();
  const original = d.recover(firstHandle, firstGrant.permit);
  assert.deepEqual(await Promise.race([d.paused, original]), { status: "verified", hasObservation: true });
  account.signIn(other);
  assert.deepEqual(await original, fixture.delivery);
  await assert.rejects(assign(), /restart_not_eligible/);
  const handle = await assignSecond(), read = b.grant(second, "recover", d.agent);
  assert.deepEqual(await d.recover(firstHandle, read.permit), fixture.retired_handle);
  assert.deepEqual(await d.agent.invoke(ref, "recover", {}, read.permit), fixture.retired_grant);
  assert.equal((await d.recover(handle, read.permit)).observation.receipt, receipts[1]);
  await d.resume();
  assert.deepEqual(await original, fixture.delivery);
  assert.equal((await d.recover(handle, read.permit)).observation.receipt, receipts[1]);
  account.signIn(primary);
  assert.equal(read.signal.reason, "account_changed");
  assert.throws(grant, /restart_not_eligible/);
  const fresh = await assign();
  assert.deepEqual(await d.recover(fresh, firstGrant.permit), fixture.retired_grant);
  assert.equal((await d.recover(fresh, grant().permit)).observation.receipt, receipts[0]);
  assert.deepEqual(await b.snapshot(), { submissions: 0, jobs: 2, reads: 12 });
  assert.deepEqual(inspect(path), state);
  assert.deepEqual(await readFile(path), bytes);
});

executorTest("losing the independent account source during delivery cannot publish the old result", options, async t => {
  const group = await committed(t);
  const root = dirname(group.path), note = join(root, "intent.json");
  const text = JSON.stringify(group.record);
  await writeFile(note, text, { flag: "wx", mode: 0o600 });
  const args = t.executor === "rust" ? ["--rust"] : [];
  const launcher = fork(new URL("../agent/delegation/restart-launcher.mjs", import.meta.url),
    ["--account-switch", ...args, "recover", root],
    { execArgv: [], stdio: ["ignore", "pipe", "pipe", "ipc"], timeout: 10000 });
  let stdout = "", stderr = "", requests = 0;
  launcher.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk; });
  launcher.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
  launcher.on("message", message => {
    assert.equal(message, "next-login");
    if (++requests === 3) launcher.disconnect();
    else launcher.send(requests === 1 ? group.other : group.primary);
  });
  // Disconnecting IPC here can suppress ChildProcess's combined close
  // event. Wait for the exit status and both complete streams explicitly.
  const [exit] = await Promise.all([once(launcher, "exit"), once(launcher.stdout, "end"), once(launcher.stderr, "end")]);
  assert.deepEqual(exit, [1, null]);
  assert.equal(requests, 3);
  assert.equal(stdout, "");
  assert.match(stderr, /identity_source_closed/);
  for (const marker of [group.receipt, lost.result, group.primary.subject, group.primary.issuer])
    assert.ok(!stderr.includes(marker));
  assert.equal(await readFile(note, "utf8"), text);
  assert.deepEqual(await readFile(group.path), group.bytes);
  const { d, b, assign, grant } = await reopen(group);
  const current = await d.recover(await assign(), grant().permit);
  assert.equal(current.observation.receipt, group.receipt);
  assert.deepEqual(await b.snapshot(), { submissions: 0, jobs: 1, reads: 3 });
  assert.deepEqual(await readFile(group.path), group.bytes);
});

executorTest("a live v1 reader switching accounts cannot collect the receipt or revoke A's grant", options, async t => {
  const v1 = await load("delegation-v1");
  const group = await setup(t, { readerPause: fixture.cases.switch_before_delivery.pause });
  const { a, b, d, account, other, reserve, path } = group;
  const record = await reserve(0, v1.contract);
  assert.equal(record.schema_version, 3);
  assert.equal(record.origin.schema_version, 1);
  const ref = record.origin.authority, handle = await d.keepRecovery(record.origin);
  const write = b.grant(ref, "submit", a.agent);
  const submitted = await a.delegate(record.origin, v1.input, write.permit);
  assert.equal(submitted.status, "verified");
  const read = b.grant(ref, "recover", d.agent);
  const pending = d.recover(handle, read.permit);
  assert.deepEqual(await Promise.race([d.paused, pending]), { status: "verified", hasObservation: true });
  account.signIn(other);
  assert.deepEqual(await pending, fixture.delivery);
  assert.equal(write.signal.aborted, false);
  assert.equal(read.signal.reason, "account_changed");
  assert.throws(() => b.grant(ref, "recover", d.agent), /restart_not_eligible/);
  await d.resume();
  assert.deepEqual(await b.snapshot(), { submissions: 1, jobs: 1, reads: 2 });
  await group.close();
  const bytes = await readFile(path);
  assert.deepEqual(inspect(path, 1).documents, [{ intent: ref.object, receipt: submitted.receipt, value: v1.input }]);
  const next = await reopen({ ...group, record });
  const current = await next.d.recover(await next.assign(), next.grant().permit);
  assert.deepEqual(current.observation, { receipt: submitted.receipt, status: "succeeded", result: v1.result });
  assert.equal(current.proof, undefined);
  assert.deepEqual(await next.b.snapshot(), { submissions: 0, jobs: 1, reads: 2 });
  assert.deepEqual(await readFile(path), bytes);
});
