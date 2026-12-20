import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createHostDirectory } from "../agent/directory/directory.mjs";
import { startApplication } from "../agent/directory/process.mjs";
import { executorTest } from "../agent/delegation/authority-tests.mjs";

const fixture = JSON.parse(await readFile(new URL("../../../fixtures/discovery/delegation-v2.json", import.meta.url)));
const goal = fixture.contract.recovery.proof.goal;
const opts = { timeout: 20000 };

async function setup({ t, executor }, { pause = "", slots = 1, memory = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), "lese-proof-"));
  const path = join(root, "jobs.sqlite");
  const apps = [], rows = [];
  const close = () => Promise.all(apps.map(app => app.close()));
  t.after(async () => { await close(); await rm(root, { recursive: true, force: true }); });
  function owner(intercept) {
    const base = createHostDirectory({ log: { minLevel: "debug", sink: event => rows.push(event) } });
    const directory = !intercept ? base : { ...base, join(manifest, dispatch) {
      return base.join(manifest, async (...args) => intercept(await dispatch(...args)));
    } };
    async function start(host, options) {
      const app = await startApplication(directory, host, { outboundOnly: host !== "jobs", ...options });
      apps.push(app);
      return app;
    }
    return {
      caller: () => start("catalog"),
      reader: (extra = {}) => start("editor", { recoverySubject: fixture.reader_subject, ...extra }),
      jobs: (mode, impl, extra = {}) => start("jobs", { executor: impl,
        jobStore: mode === "memory" ? { mode } : { mode, path }, ...extra }),
    };
  }
  const initial = owner();
  const a = await initial.caller(), d = await initial.reader();
  const b = await initial.jobs(memory ? "memory" : "create", executor, { pause, intentSlots: slots });
  assert.equal(b.executor, executor);
  const entries = d.agent.discover({ instance: b.instance }).entries;
  function propose(proof, caller = a, index = 0) {
    return { ...fixture.contract, caller: caller.instance, authority: entries[index].reference,
      recovery: { ...fixture.contract.recovery, reader: d.instance, proof } };
  }
  return { a, b, d, path, propose, initial, owner, close, rows };
}

function inspect(path, sql) {
  const db = new DatabaseSync(path, { readOnly: true });
  try { return db.prepare(sql).all().map(row => ({ ...row })); }
  finally { db.close(); }
}

executorTest("proof selection is bound before submission and cannot be changed by A or D", opts, async t => {
  const { a, b, d, path, propose } = await setup(t);
  const contract = propose({ basis: "per_request", goal });
  const record = await b.bindForRestart(contract, d.agent);
  assert.deepEqual(record, { profile: "lese.restart", schema_version: 2, origin: contract,
    reader_subject: fixture.reader_subject });
  const write = b.grant(contract.authority, "submit", a.agent);
  for (const changed of [propose({ basis: "goal_state", goal }),
    propose({ basis: "per_request", goal: { ...goal, target: "other" } }),
    propose({ basis: "per_request" }), { ...contract, schema_version: 1,
      recovery: { reader: d.instance, mode: "query_only", task: "recover" } }]) {
    assert.equal((await a.delegate(changed, goal.postcondition, write.permit)).error, "delegation_mismatch");
    await assert.rejects(d.keepRecovery(changed), /delegation_mismatch/);
  }
  assert.deepEqual(await b.snapshot(), { submissions: 0, jobs: 0, reads: 0 });
  await b.close();
  assert.deepEqual(inspect(path, "SELECT contract FROM delegations"), [{ contract: JSON.stringify(record) }]);
});

executorTest("a temporary queue cannot promise a durable v2 proof", opts, async t => {
  const { b, propose } = await setup(t, { memory: true });
  await assert.rejects(b.bindDelegation(propose({ basis: "goal_state", goal })), /recovery_requires_store/);
  assert.deepEqual(await b.snapshot(), { submissions: 0, jobs: 0, reads: 0 });
});

executorTest("the live edition and request evidence commit atomically to the reserved target", opts, async t => {
  const { a, b, path, propose } = await setup(t, { slots: 2 });
  const declaration = propose({ basis: "goal_state", goal });
  const contract = await b.bindDelegation(declaration);
  const grant = b.grant(contract.authority, "submit", a.agent);
  const reply = await a.delegate(contract, goal.postcondition, grant.permit);
  assert.equal(reply.status, "verified");
  assert.ok(reply.receipt);
  assert.deepEqual(inspect(path, "SELECT environment, target, edition, revision FROM active_documents"),
    [{ environment: goal.environment, target: goal.target, edition: goal.postcondition, revision: 1 }]);
  const second = await b.bindDelegation(propose({ basis: "per_request",
    goal: { ...goal, postcondition: "edition-3" } }, a, 1));
  const other = b.grant(second.authority, "submit", a.agent);
  const db = new DatabaseSync(path);
  try {
    db.exec("CREATE TRIGGER stop_update BEFORE UPDATE ON active_documents BEGIN SELECT RAISE(ABORT, 'hold'); END");
  } finally { db.close(); }
  assert.equal((await a.delegate(second, "edition-3", other.permit)).status, "failed");
  assert.deepEqual(inspect(path, "SELECT intent, receipt FROM jobs"),
    [{ intent: contract.authority.object, receipt: reply.receipt }]);
  assert.deepEqual(inspect(path, "SELECT intent, receipt FROM documents"),
    [{ intent: contract.authority.object, receipt: reply.receipt }]);
  assert.deepEqual(inspect(path, "SELECT edition, revision FROM active_documents"),
    [{ edition: goal.postcondition, revision: 1 }]);
});

executorTest("a changed edition cannot enter the write handler for an existing reservation", opts, async t => {
  const { a, b, path, propose } = await setup(t);
  const contract = await b.bindDelegation(propose({ basis: "goal_state", goal }));
  const write = b.grant(contract.authority, "submit", a.agent);
  assert.deepEqual(await a.delegate(contract, "edition-3", write.permit),
    { status: "rejected", error: "intent_mismatch", possiblePartialEffects: false });
  assert.deepEqual(await b.snapshot(), { submissions: 0, jobs: 0, reads: 0 });
  assert.deepEqual(inspect(path, "SELECT * FROM documents"), []);
});

executorTest("changing the reservation between authorization and commit cannot redirect an edition", opts, async t => {
  const { a, b, path, propose } = await setup(t, { pause: "before-submit" });
  const contract = await b.bindDelegation(propose({ basis: "goal_state", goal }));
  const write = b.grant(contract.authority, "submit", a.agent);
  const pending = a.delegate(contract, goal.postcondition, write.permit);
  assert.deepEqual(await Promise.race([b.paused, pending]), { submissions: 0, jobs: 0, reads: 0 });
  const db = new DatabaseSync(path);
  try {
    const changed = structuredClone(contract);
    changed.recovery.proof.goal.environment = "production";
    db.prepare("UPDATE delegations SET contract=?").run(JSON.stringify(changed));
  } finally { db.close(); }
  await b.resume();
  assert.equal((await pending).status, "failed");
  for (const table of ["jobs", "documents", "active_documents"]) assert.deepEqual(inspect(path, "SELECT * FROM " + table), []);
});

// Drop A's reply at a controlled boundary. X has its own instance, intent
// and grant and runs through the very same VM. No test writes the goal here.
async function interrupt(t, scenario, proof) {
  const group = await setup(t, { pause: scenario.pause, slots: scenario.other ? 2 : 1 });
  const { a, b, d, initial, path, propose } = group;
  const record = await b.bindForRestart(propose(proof), d.agent);
  const request = record.origin;
  const previousRead = b.grant(request.authority, "recover", d.agent);
  const submit = b.grant(request.authority, "submit", a.agent);
  const pending = a.delegate(request, scenario.input, submit.permit);
  const own = Number(scenario.request !== "unknown");
  assert.deepEqual(await Promise.race([b.paused, pending]), { submissions: own, jobs: own, reads: 0 });
  await a.close();
  assert.deepEqual(await pending, { status: "unconfirmed", error: "participant_closed", possiblePartialEffects: true });
  assert.equal(submit.signal.aborted, true);
  let other;
  if (scenario.other) {
    await b.resume();
    const x = await initial.caller();
    assert.notEqual(x.instance, a.instance);
    const second = await b.bindDelegation(propose({ basis: "goal_state", goal: scenario.other }, x, 1));
    const grant = b.grant(second.authority, "submit", x.agent);
    const reply = await x.delegate(second, scenario.other.postcondition, grant.permit);
    assert.equal(reply.status, "verified");
    other = { intent: second.authority.object, receipt: reply.receipt };
    await x.close();
    assert.deepEqual(await b.snapshot(), { submissions: scenario.jobs, jobs: scenario.jobs, reads: 0 });
  }
  process.kill(b.pid, "SIGKILL");
  await b.exited;
  await group.close();
  assert.equal(previousRead.signal.aborted, true);
  const intent = request.authority.object;
  const jobs = inspect(path, "SELECT intent,receipt,status,result FROM jobs");
  const documents = inspect(path, "SELECT intent,receipt,value FROM documents");
  const active = proof.goal ? inspect(path, "SELECT environment,target,edition,revision FROM active_documents")
    : inspect(path, "SELECT name FROM sqlite_master WHERE name='active_documents'");
  assert.equal(jobs.length, scenario.jobs);
  assert.equal(documents.length, scenario.documents);
  const receipt = jobs.find(row => row.intent === intent)?.receipt ?? null;
  assert.equal(Boolean(receipt), own === 1);
  if (other) {
    assert.notEqual(receipt, other.receipt);
    assert.ok(documents.some(row => row.intent === other.intent && row.receipt === other.receipt
      && row.value === scenario.other.postcondition));
  }
  if (own) assert.deepEqual(jobs.find(row => row.intent === intent),
    { intent, receipt, status: scenario.request, result: scenario.result });
  if (scenario.request === "succeeded")
    assert.ok(documents.some(row => row.intent === intent && row.receipt === receipt && row.value === scenario.input));
  if (proof.goal) {
    const last = scenario.other ?? (scenario.request === "succeeded" ? proof.goal : undefined);
    assert.deepEqual(active, last ? [{ target: last.target, environment: last.environment,
      edition: last.postcondition, revision: scenario.documents }] : []);
  } else assert.deepEqual(active, []);
  return { ...group, record: structuredClone(record), receipt, other, previousRead, bytes: await readFile(path) };
}

async function reconnect(group, executor, extra = {}, readerOptions, intercept) {
  const next = group.owner(intercept);
  const b = await next.jobs("recover", executor, extra);
  const d = await next.reader(readerOptions);
  const ref = d.agent.resolve({ instance: b.instance, object: group.record.origin.authority.object });
  const handle = await b.assignRecovery(group.record, ref, d.agent);
  const read = b.grant(ref, "recover", d.agent);
  return { b, d, ref, read, handle, query: () => d.recover(handle, read.permit) };
}

for (const [name, scenario] of Object.entries(fixture.cases)) {
  for (const [basis, conclusion] of Object.entries(scenario.conclusions)) {
    async function verify(t, recovery) {
      const group = await interrupt(t, scenario, { basis, goal });
      const { path, receipt, other, previousRead, bytes } = group;
      const { b, d, ref, handle, query, read } = await reconnect(group, recovery);
      assert.equal(b.executor, recovery);
      assert.equal((await d.recover(handle, previousRead.permit)).error, "permission_denied");
      assert.equal((await d.agent.invoke(ref, "submit", { value: scenario.input }, read.permit)).error, "unknown_task");
      const first = await query();
      assert.deepEqual(first, { status: "verified", possiblePartialEffects: false, effects: scenario.reads,
        observation: { status: scenario.request, receipt, result: scenario.result },
        proof: { intent: ref.object, basis, conclusion, goal: { ...goal, state: scenario.goal,
          revision: scenario.goal === "unknown" ? null : String(scenario.documents) } } });
      assert.deepEqual(await query(), first);
      if (other) assert.ok(!JSON.stringify(first).includes(other.receipt));
      assert.deepEqual(await b.snapshot(), { submissions: 0, jobs: scenario.jobs, reads: scenario.reads * 2 });
      assert.deepEqual(await readFile(path), bytes);
      const calls = group.rows.filter(row => row.event === "call_verified" && row.callee_instance === b.instance);
      assert.equal(calls.length, 2);
      for (const call of calls) {
        assert.equal(call.task, "recover");
        assert.equal(group.rows.filter(row => row.call_id === call.call_id &&
          row.runtime?.event === "session_completed").length, scenario.reads);
      }
      const log = JSON.stringify(group.rows);
      for (const value of [receipt, other?.receipt, ref.object, handle, fixture.reader_subject, path,
        goal.target, goal.environment, goal.postcondition, scenario.result, basis, conclusion])
        if (value) assert.ok(!log.includes(value), "the call log exposed business data");
    }
    executorTest("reconcile " + name + " by " + basis, opts, t => verify(t, t.executor));
    executorTest("cross-reopen " + name + " by " + basis, opts,
      t => verify(t, t.executor === "rust" ? "node" : "rust"));
  }
}

executorTest("per-request recovery without a goal makes no state claim or additional Effect", opts, async t => {
  const group = await interrupt(t, fixture.cases.lost_reply, { basis: "per_request" });
  const { query, ref, b } = await reconnect(group, t.executor);
  const reply = await query();
  assert.deepEqual(reply.proof, { intent: ref.object, basis: "per_request", conclusion: "request_succeeded", goal: null });
  assert.equal(reply.observation.receipt, group.receipt);
  assert.deepEqual(await b.snapshot(), { submissions: 0, jobs: 1, reads: 2 });
  assert.deepEqual(await readFile(group.path), group.bytes);
});

test("the JavaScript reader withholds mismatched proofs even inside a verified Rust reply", opts, async t => {
  const group = await interrupt({ t, executor: "rust" }, fixture.cases.other_completed, { basis: "per_request", goal });
  let change;
  const { query, b } = await reconnect(group, "rust", {}, {}, outcome => {
    if (change) change(outcome);
    return outcome;
  });
  const baseline = await query();
  assert.equal(baseline.proof.conclusion, "unresolved");
  assert.equal(baseline.proof.goal.state, "met");
  const edits = [
    out => { delete out.proof; },
    out => { out.proof.conclusion = "request_succeeded"; },
    out => { out.proof.basis = "goal_state"; out.proof.conclusion = "goal_met"; },
    out => { out.proof.intent = group.other.intent; },
    out => { out.proof.goal.environment = "production"; },
    out => { out.proof.goal.target = "appendix"; },
    out => { out.proof.goal.postcondition = "edition-3"; },
    out => { out.proof.goal.state = "met"; out.proof.goal.revision = null; },
    out => { out.proof.goal.state = "unknown"; },
    out => { out.proof.goal = null; },
    out => { out.observation.receipt = group.other.receipt; },
    out => { out.observation.status = "succeeded"; out.proof.conclusion = "request_succeeded"; },
    out => { out.observation.result = "previous-success"; },
    out => { out.proof.replay = true; },
    out => { out.effects = 1; },
  ];
  for (change of edits) {
    assert.deepEqual(await query(), { status: "rejected", error: "evidence_mismatch", possiblePartialEffects: false });
  }
  change = undefined;
  assert.deepEqual(await query(), baseline);
  assert.deepEqual(await b.snapshot(), { submissions: 0, jobs: 1, reads: (edits.length + 2) * 2 });
  assert.deepEqual(await readFile(group.path), group.bytes);
});

executorTest("proof scope and basis cannot be substituted on restart with a newly paired reader", opts, async t => {
  const group = await interrupt(t, fixture.cases.other_completed, { basis: "per_request", goal });
  const next = group.owner(), b = await next.jobs("recover", t.executor), d = await next.reader();
  const ref = d.agent.resolve({ instance: b.instance, object: group.record.origin.authority.object });
  for (const proof of [{ basis: "goal_state", goal }, { basis: "per_request" },
    { basis: "per_request", goal: { ...goal, environment: "elsewhere" } }]) {
    const different = structuredClone(group.record);
    different.origin.recovery.proof = proof;
    await assert.rejects(b.assignRecovery(different, ref, d.agent), /evidence_mismatch/);
  }
  assert.deepEqual(await b.snapshot(), { submissions: 0, jobs: 1, reads: 0 });
  assert.deepEqual(await readFile(group.path), group.bytes);
});

executorTest("a later edition with identical contents cannot confirm an earlier goal snapshot", opts, async t => {
  const group = await interrupt(t, fixture.cases.other_completed, { basis: "goal_state", goal });
  const { b, query } = await reconnect(group, t.executor, { pause: "after-observe" });
  const pending = query();
  assert.deepEqual(await Promise.race([b.paused, pending]), { submissions: 0, jobs: 1, reads: 2 });
  const db = new DatabaseSync(group.path);
  try {
    db.exec("UPDATE active_documents SET edition='edition-3', revision=2; UPDATE active_documents SET edition='edition-2', revision=3");
  } finally { db.close(); }
  const changed = await readFile(group.path);
  await b.resume();
  assert.deepEqual(await pending, { status: "rejected", error: "evidence_mismatch", possiblePartialEffects: false });
  const fresh = await query();
  assert.equal(fresh.proof.goal.revision, "3");
  assert.equal(fresh.proof.conclusion, "goal_met");
  assert.equal(fresh.observation.status, "unknown");
  assert.deepEqual(await readFile(group.path), changed);
});

executorTest("revocation after the goal read stops before receipt observation", opts, async t => {
  const group = await interrupt(t, fixture.cases.lost_reply, { basis: "goal_state", goal });
  const { b, d, read, ref, handle, query } = await reconnect(group, t.executor, { pause: "after-goal" });
  const pending = query();
  const checkpoint = { submissions: 0, jobs: 1, reads: 2 };
  assert.deepEqual(await Promise.race([b.paused, pending]), checkpoint);
  read.revoke();
  assert.deepEqual(await pending, { status: "cancelled", error: "permission_revoked", possiblePartialEffects: true });
  await b.resume();
  assert.deepEqual(await b.snapshot(), checkpoint);
  assert.equal((await query()).error, "permission_denied");
  const fresh = b.grant(ref, "recover", d.agent);
  const result = await d.recover(handle, fresh.permit);
  assert.equal(result.proof.conclusion, "goal_met");
  assert.equal(result.observation.receipt, group.receipt);
  assert.deepEqual(await b.snapshot(), { submissions: 0, jobs: 1, reads: 5 });
  assert.deepEqual(await readFile(group.path), group.bytes);
});

executorTest("revocation on final delivery withholds even a met goal from the old query", opts, async t => {
  const group = await interrupt(t, fixture.cases.other_completed, { basis: "goal_state", goal });
  const { b, d, read, ref, handle, query } = await reconnect(group, t.executor, {}, { pause: "before-recovery-delivery" });
  const pending = query();
  assert.deepEqual(await Promise.race([d.paused, pending]), { status: "verified", hasObservation: true });
  read.revoke();
  const fresh = b.grant(ref, "recover", d.agent);
  await d.resume();
  assert.deepEqual(await pending, { status: "cancelled", error: "permission_revoked", possiblePartialEffects: false });
  assert.equal((await query()).error, "permission_denied");
  const result = await d.recover(handle, fresh.permit);
  assert.equal(result.proof.conclusion, "goal_met");
  assert.equal(result.observation.status, "unknown");
  assert.deepEqual(await b.snapshot(), { submissions: 0, jobs: 1, reads: 4 });
  assert.deepEqual(await readFile(group.path), group.bytes);
});

executorTest("a changed reservation cannot replace an already assigned proof on the same route", opts, async t => {
  const group = await interrupt(t, fixture.cases.other_completed, { basis: "per_request", goal });
  const { b, d, ref, query } = await reconnect(group, t.executor);
  const changed = structuredClone(group.record);
  changed.origin.recovery.proof.basis = "goal_state";
  const db = new DatabaseSync(group.path);
  try {
    db.prepare("UPDATE delegations SET contract=? WHERE intent=?").run(JSON.stringify(changed), ref.object);
  } finally { db.close(); }
  const bytes = await readFile(group.path);
  await assert.rejects(b.assignRecovery(changed, ref, d.agent), /delegation_bound/);
  assert.deepEqual(await query(), { status: "rejected", error: "evidence_mismatch", possiblePartialEffects: false });
  assert.deepEqual(await b.snapshot(), { submissions: 0, jobs: 1, reads: 1 });
  assert.deepEqual(await readFile(group.path), bytes);
});

executorTest("an unavailable source of goal evidence cannot establish a read route", opts, async t => {
  const group = await interrupt(t, fixture.cases.lost_reply, { basis: "goal_state", goal });
  const db = new DatabaseSync(group.path);
  try { db.exec("DROP TABLE active_documents"); } finally { db.close(); }
  const bytes = await readFile(group.path);
  const next = group.owner(), b = await next.jobs("recover", t.executor), d = await next.reader();
  const ref = d.agent.resolve({ instance: b.instance, object: group.record.origin.authority.object });
  await assert.rejects(b.assignRecovery(group.record, ref, d.agent), /evidence_mismatch/);
  assert.deepEqual(await b.snapshot(), { submissions: 0, jobs: 1, reads: 0 });
  assert.deepEqual(await readFile(group.path), bytes);
});

for (const basis of ["goal_state", "per_request"]) {
  executorTest("a met goal cannot repair contradictory request evidence for " + basis, opts, async t => {
    const group = await interrupt(t, fixture.cases.lost_reply, { basis, goal });
    const db = new DatabaseSync(group.path);
    try { db.exec("DELETE FROM documents"); } finally { db.close(); }
    const bytes = await readFile(group.path);
    const { query, b } = await reconnect(group, t.executor);
    assert.deepEqual(await query(), { status: "rejected", error: "evidence_mismatch", possiblePartialEffects: false });
    assert.deepEqual(await b.snapshot(), { submissions: 0, jobs: 1, reads: 1 });
    assert.deepEqual(await readFile(group.path), bytes);
  });
}

executorTest("a verified result for the replacement edition cannot stand in for the original document", opts, async t => {
  const scenario = fixture.cases.superseded;
  const group = await interrupt(t, scenario, { basis: "per_request", goal });
  let substitute = false;
  const { b, query } = await reconnect(group, t.executor, {}, {}, outcome => {
    if (substitute) outcome.observation.result = "validated-" + scenario.other.postcondition;
    return outcome;
  });
  const original = await query();
  assert.equal(original.proof.conclusion, "request_succeeded");
  assert.equal(original.proof.goal.state, "not_met");
  assert.equal(original.observation.result, scenario.result);
  substitute = true;
  assert.deepEqual(await query(), { status: "rejected", error: "evidence_mismatch", possiblePartialEffects: false });
  assert.deepEqual(await b.snapshot(), { submissions: 0, jobs: 2, reads: 6 });
  assert.deepEqual(await readFile(group.path), group.bytes);
});
