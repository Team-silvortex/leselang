// One trusted launcher invocation. No IPC connection to any earlier owner.
// Either the test supervisor supplies each login or a fixed fixture is used.
import assert from "node:assert/strict";
import { once } from "node:events";
import { open, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createHostDirectory } from "../directory/directory.mjs";
import { startApplication } from "../directory/process.mjs";
import { readRestart } from "./contract.mjs";
import { pairWithSupervisor, switchDuringRead } from "./account-trial.mjs";

const args = process.argv.slice(2);
const switching = args[0] === "--account-switch";
if (switching) args.shift();
const executor = args[0] === "--rust" ? "rust" : "node";
if (executor === "rust") args.shift();
const [phase, root, mode, basis] = args;
if (args.length > (phase === "submit" ? 4 : 3)) throw new Error("invalid_trial");
const load = async name => JSON.parse(await readFile(new URL(
  "../../../../fixtures/discovery/" + name + ".json", import.meta.url), "utf8"));
const cold = await load("delegation-cold-v1");
const account = switching && await pairWithSupervisor();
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
  const b = await start("jobs", { executor, pause: scenario.pause, intentSlots: scenario.other ? 2 : 1,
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
  if (scenario.other) {
    // X must have a different pairing, object and grant. Its receipt is
    // retained only by this test harness, never by the recovery launcher.
    await b.resume();
    const x = await start("catalog");
    const contract = await b.bindDelegation(declaration(x, second, { basis: "goal_state", goal: scenario.other }));
    const grant = b.grant(second.reference, "submit", x.agent);
    const reply = await x.delegate(contract, scenario.other.postcondition, grant.permit);
    assert.equal(reply.status, "verified");
    const after = await b.snapshot();
    other = { intent: second.reference.object, receipt: reply.receipt, submissions: after.submissions - checkpoint.submissions };
  }
  process.kill(b.pid, "SIGKILL");
  const delivery = await pending;
  await b.exited;
  return { implementation: b.executor, executor: b.instance, reader: d.instance,
    delivery, submissions: checkpoint.submissions, other };
}

async function readNote() {
  // Only accept the bounded, exact encoding emitted by this private writer.
  // Neither filesystem errors nor JSON parser diagnostics should echo the note.
  try {
    const file = await open(note, "r");
    try {
      const stat = await file.stat();
      if (!stat.isFile() || !stat.size || stat.size > 4096) throw new Error();
      const bytes = Buffer.alloc(stat.size + 1);
      const { bytesRead } = await file.read(bytes);
      if (bytesRead !== stat.size) throw new Error();
      const raw = bytes.subarray(0, bytesRead);
      const record = readRestart(JSON.parse(raw.toString("utf8")));
      if (!raw.equals(Buffer.from(JSON.stringify(record)))) throw new Error();
      return record;
    } finally { await file.close(); }
  } catch { throw new Error("invalid_restart_record"); }
}

async function recover() {
  const record = await readNote();
  if ((record.schema_version === 3) !== switching) throw new Error("restart_not_eligible");
  const fixed = record.schema_version === 2 ? await load("delegation-v2") : cold;
  const d = await start("editor", account
    ? { accountPairing: account.pairing, pause: "before-recovery-delivery" }
    : { recoverySubject: fixed.reader_subject });
  const b = await start("jobs", { executor, jobStore: { mode: "recover", path } });
  const ref = d.agent.resolve({ instance: b.instance, object: record.origin.authority.object });
  const switched = account ? await switchDuringRead(account, d, b, ref, record) : null;
  const handle = switched?.handle ?? await b.assignRecovery(record, ref, d.agent);
  const withoutGrant = (await d.recover(handle)).error;
  const read = switched?.read ?? b.grant(ref, "recover", d.agent);
  const submit = (await d.agent.invoke(ref, "submit", { value: "again" }, read.permit)).error;
  const first = await d.recover(handle, read.permit);
  assert.equal(first.status, "verified");
  assert.deepEqual(await d.recover(handle, read.permit), first);
  return { implementation: b.executor, executor: b.instance, reader: d.instance, withoutGrant, submit, query: first.status,
    accountSwitch: switched?.accountSwitch, observation: first.observation, proof: first.proof, snapshot: await b.snapshot() };
}

let outcome;
try {
  if (phase === "submit" && basis !== undefined) {
    const fixture = await load("delegation-v2");
    if (!Object.hasOwn(fixture.cases, mode) || !Object.hasOwn(fixture.cases[mode].conclusions, basis))
      throw new Error("invalid_trial");
    outcome = await submit(fixture.cases[mode], fixture);
  } else if ((phase === "submit" || (phase === "submit-paused" && process.send)) && Object.hasOwn(cold.cases, mode))
    outcome = await submit(cold.cases[mode], await load("delegation-v1"));
  else if (phase === "recover" && mode === undefined) outcome = await recover();
  else throw new Error("invalid_trial");
} finally {
  await Promise.all(apps.map(app => app.close()));
  if (account && process.connected) process.disconnect();
}
await Promise.all(apps.map(app => app.exited));
console.log(JSON.stringify({ ...outcome, pid: process.pid, exited: apps.length }));
