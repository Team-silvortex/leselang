// Kill only our own disposable executor, at a known point in the first Effect.
// D keeps its recovery description. The launcher must approve a new read.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createHostDirectory } from "./directory/directory.mjs";
import { startApplication } from "./directory/process.mjs";

const load = async name => JSON.parse(await readFile(new URL(
  "../../../fixtures/discovery/" + name + "-v1.json", import.meta.url), "utf8"));
const fixture = await load("delegation"), restart = await load("delegation-restart");
const mode = process.argv[2] ?? "success";
if (process.argv.length > 3 || !["success", "failure", "unknown"].includes(mode))
  throw new Error("Usage: node delegation-restart-demo.mjs [success|failure|unknown]");
const scenario = restart.cases[mode];

const directory = createHostDirectory();
const launched = [];
async function start(role, options) {
  const app = await startApplication(directory, fixture.roles[role], options);
  launched.push(app);
  return app;
}

const root = await mkdtemp(join(tmpdir(), "lese-restart-"));
const path = join(root, "jobs.sqlite");
try {
  const a = await start("caller"), d = await start("reader");
  const b = await start("authority", { pause: scenario.pause, jobStore: { path, mode: "create" } });
  const authority = d.agent.resolve({ instance: b.instance });
  const contract = await b.bindDelegation({
    ...fixture.contract, caller: a.instance, authority, recovery: { ...fixture.contract.recovery, reader: d.instance },
  });
  const handle = await d.keepRecovery(contract);
  const write = b.grant(authority, contract.submit_task, a.agent);
  const old = b.grant(authority, contract.recovery.task, d.agent);
  const pending = a.delegate(contract, scenario.input ?? fixture.input, write.permit);
  const checkpoint = await Promise.race([b.paused, pending]);
  assert.equal(checkpoint.submissions, scenario.submissions);
  process.kill(b.pid, "SIGKILL");
  const originalCall = await pending;
  await b.exited;
  await a.close();

  const before = await readFile(path);
  const replacement = await start("authority", { jobStore: { path, mode: "recover" } });
  const ref = d.agent.resolve({ instance: replacement.instance, object: authority.object });
  const oldAddress = (await d.recover(handle, old.permit)).error;
  const rebound = await d.rebindRecovery(handle, ref);
  const oldPermit = (await d.recover(rebound, old.permit)).error;
  const fresh = replacement.grant(ref, contract.recovery.task, d.agent);
  const submitOnRestart = (await d.agent.invoke(ref, contract.submit_task, { value: fixture.input }, fresh.permit)).error;
  const first = await d.recover(rebound, fresh.permit);
  assert.equal(first.status, "verified");
  assert.deepEqual(await d.recover(rebound, fresh.permit), first);

  // Compare both observations to the actual application database.
  const db = new DatabaseSync(path, { readOnly: true });
  let jobs, documents, receipt;
  try {
    jobs = db.prepare("SELECT count(*) AS n FROM jobs").get().n;
    documents = db.prepare("SELECT count(*) AS n FROM documents").get().n;
    receipt = db.prepare("SELECT receipt FROM jobs WHERE intent = ?").get(ref.object)?.receipt;
  } finally { db.close(); }
  const { submissions } = await replacement.snapshot();
  console.log(JSON.stringify({
    originalCall, oldAddress, oldPermit, submitOnRestart, query: first.status,
    job: first.observation.status, result: first.observation.result,
    sameReceipt: receipt ? first.observation.receipt === receipt : null,
    originalSubmissions: checkpoint.submissions, restartedSubmissions: submissions,
    jobs, documents, databaseUnchanged: before.equals(await readFile(path)),
  }, null, 2));
} finally {
  await Promise.all(launched.map(app => app.close()));
  await rm(root, { recursive: true, force: true });
}
