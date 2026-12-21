// One trusted launcher invocation. No IPC connection to any earlier owner.
// The application may use local sessions, a test supervisor or a fixed subject.
import assert from "node:assert/strict";
import { once } from "node:events";
import { open, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createHostDirectory } from "../directory/directory.mjs";
import { startApplication } from "../directory/process.mjs";
import { readRestart } from "./contract.mjs";
import { pairWithSupervisor, switchDuringRead, switchProfiles } from "./account-trial.mjs";

const args = process.argv.slice(2);
const switching = args[0] === "--account-switch";
const hosted = args[0] === "--host-sessions";
if (switching || hosted) args.shift();
const executor = args[0] === "--rust" ? "rust" : "node";
if (executor === "rust") args.shift();
const [phase, root, mode, basis] = args;
if (args.length > (phase === "submit" ? 4 : 3)) throw new Error("invalid_trial");
const load = async name => JSON.parse(await readFile(new URL(
  "../../../../fixtures/discovery/" + name + ".json", import.meta.url), "utf8"));
const cold = await load("delegation-cold-v1");
const proofFixture = phase === "submit" && basis !== undefined && await load("delegation-v2");
if (proofFixture && (!Object.hasOwn(proofFixture.cases, mode) ||
    !Object.hasOwn(proofFixture.cases[mode].conclusions, basis))) throw new Error("invalid_trial");
const hostTrial = hosted && (await load("delegation-account-v1")).host_sessions;
if (hosted && phase !== "recover" && !(proofFixture && (proofFixture.cases[mode].other || mode === hostTrial.single_write.case)))
  throw new Error("invalid_trial");
async function pairWithHost() {
  const { openLocalSessions, readProfiles } = await import("./local-sessions.mjs");
  return openLocalSessions(root, phase === "recover"
    ? await readPrivate(join(root, "profiles.json"), readProfiles, "identity_source_unavailable") : undefined);
}
const account = hosted ? await pairWithHost() : switching && await pairWithSupervisor();
const directory = createHostDirectory();
const apps = [];
const path = join(root, "jobs.sqlite"), note = join(root, "intent.json");
async function start(host, opts) {
  // Only B offers inbound tasks. A and D stay separate paired JS processes.
  const app = await startApplication(directory, host, { ...opts, outboundOnly: host !== "jobs" });
  apps.push(app);
  return app;
}

async function submit(scenario, fixture) {
  const a = await start("catalog");
  const d = await start("editor", account ? { accountPairing: account.pairing } :
    { recoverySubject: fixture.reader_subject ?? cold.reader_subject });
  const b = await start("jobs", { executor, pause: scenario.pause, intentSlots: hosted || scenario.other ? 2 : 1,
    jobStore: { mode: "create", path } });
  const [own, second] = a.agent.discover({ instance: b.instance }).entries;
  function declaration(caller, entry, proof) {
    const recovery = { ...fixture.contract.recovery, reader: d.instance };
    if (proof) recovery.proof = proof;
    return { ...fixture.contract, caller: caller.instance, authority: entry.reference, recovery };
  }
  const proof = basis && { ...fixture.contract.recovery.proof, basis };
  const record = await b.bindForRestart(declaration(a, own, proof), d.agent);
  // Keep this small record in the owner's private storage before granting a write.
  await writeFile(note, JSON.stringify(record), { flag: "wx", mode: 0o600, flush: true });
  const write = b.grant(own.reference, "submit", a.agent);
  const pending = a.delegate(record.origin, scenario.input, write.permit);
  const checkpoint = await Promise.race([b.paused, pending]);
  assert.equal(checkpoint.submissions, scenario.jobs - Number(!!scenario.other));
  if (phase === "submit-paused") {
    // Test barrier. Only counters leave the launcher before it is killed.
    const disconnected = once(process, "disconnect");
    process.send(checkpoint);
    await disconnected;
  }
  if (proof) await a.close();
  let other;
  if (hosted || scenario.other) {
    // X must have a different pairing, object and grant. Its receipt is
    // retained only by this test harness, never by the recovery launcher.
    await b.resume();
    const x = await start("catalog");
    const otherRequest = declaration(x, second, {
      basis: hosted ? "per_request" : "goal_state", goal: scenario.other ?? proof.goal,
    });
    let contract;
    if (hosted) {
      account.login("other");
      const reservation = await b.bindForRestart(otherRequest, d.agent);
      await writeFile(join(root, "other-intent.json"), JSON.stringify(reservation),
        { flag: "wx", mode: 0o600, flush: true });
      contract = reservation.origin;
    } else contract = await b.bindDelegation(otherRequest);
    // With a single lost reply, the second account has an independent
    // reservation for the same goal but never receives a write grant.
    let receipt = null;
    if (scenario.other) {
      const grant = b.grant(second.reference, "submit", x.agent);
      const reply = await x.delegate(contract, scenario.other.postcondition, grant.permit);
      assert.equal(reply.status, "verified");
      receipt = reply.receipt;
    }
    const after = await b.snapshot();
    other = { intent: second.reference.object, receipt, submissions: after.submissions - checkpoint.submissions };
  }
  process.kill(b.pid, "SIGKILL");
  const delivery = await pending;
  await b.exited;
  return { implementation: b.executor, executor: b.instance, reader: d.instance,
    delivery, submissions: checkpoint.submissions, other };
}

async function readPrivate(filePath, decode = readRestart, failure = "invalid_restart_record") {
  // Only accept the bounded, exact encoding emitted by this private writer.
  // Neither filesystem errors nor JSON parser diagnostics should echo the note.
  try {
    const file = await open(filePath, "r");
    try {
      const stat = await file.stat();
      if (!stat.isFile() || !stat.size || stat.size > 4096) throw new Error();
      const bytes = Buffer.alloc(stat.size + 1);
      const { bytesRead } = await file.read(bytes);
      if (bytesRead !== stat.size) throw new Error();
      const raw = bytes.subarray(0, bytesRead);
      const record = decode(JSON.parse(raw.toString("utf8")));
      if (!raw.equals(Buffer.from(JSON.stringify(record)))) throw new Error();
      return record;
    } finally { await file.close(); }
  } catch { throw new Error(failure); }
}

async function recover() {
  const record = await readPrivate(note);
  if ((record.schema_version === 3) !== Boolean(account)) throw new Error("restart_not_eligible");
  const fixed = record.schema_version === 2 ? await load("delegation-v2") : cold;
  const d = await start("editor", account
    ? { accountPairing: account.pairing, pause: "before-recovery-delivery" }
    : { recoverySubject: fixed.reader_subject });
  const b = await start("jobs", { executor, jobStore: { mode: "recover", path } });
  const ref = d.agent.resolve({ instance: b.instance, object: record.origin.authority.object });
  const switched = hosted ? await switchProfiles(account, d, b, ref, record,
    await readPrivate(join(root, "other-intent.json")),
    hostTrial.late_orders[mode ?? 0])
    : switching ? await switchDuringRead(account, d, b, ref, record) : null;
  const handle = switched?.handle ?? await b.assignRecovery(record, ref, d.agent);
  const withoutGrant = (await d.recover(handle)).error;
  const read = switched?.read ?? b.grant(ref, "recover", d.agent);
  const submit = (await d.agent.invoke(ref, "submit", { value: "again" }, read.permit)).error;
  const first = await d.recover(handle, read.permit);
  assert.equal(first.status, "verified");
  assert.deepEqual(await d.recover(handle, read.permit), first);
  return { implementation: b.executor, executor: b.instance, reader: d.instance, withoutGrant, submit, query: first.status,
    sessions: switched?.sessions, accountSwitch: switched?.accountSwitch,
    observation: first.observation, proof: first.proof, snapshot: await b.snapshot() };
}

let outcome;
try {
  if (proofFixture) outcome = await submit(proofFixture.cases[mode], proofFixture);
  else if ((phase === "submit" || (phase === "submit-paused" && process.send)) && Object.hasOwn(cold.cases, mode))
    outcome = await submit(cold.cases[mode], await load("delegation-v1"));
  else if (phase === "recover" && (mode === undefined || (hosted && /^[0-5]$/.test(mode)))) outcome = await recover();
  else throw new Error("invalid_trial");
} finally {
  account?.close?.();
  await Promise.all(apps.map(app => app.close()));
  if (account && process.connected) process.disconnect();
}
await Promise.all(apps.map(app => app.exited));
console.log(JSON.stringify({ ...outcome, pid: process.pid, exited: apps.length }));
