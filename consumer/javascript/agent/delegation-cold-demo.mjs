// Test harness. Wait for the entire writer launcher to exit before starting
// a separate reader launcher. The optional account source lives outside both.
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual, promisify } from "node:util";
import { demoAccountSource } from "./delegation/account-trial.mjs";

const args = process.argv.slice(2);
const accounts = args[0] === "--account-switch" && demoAccountSource();
if (accounts) args.shift();
const [mode = accounts ? "lost_reply" : "committed", writer = accounts ? "rust" : "node",
  recovery = writer, basis = accounts ? "per_request" : undefined] = args;
const name = basis === undefined ? "delegation-cold-v1" : "delegation-v2";
const fixture = JSON.parse(await readFile(new URL(
  "../../../fixtures/discovery/" + name + ".json", import.meta.url), "utf8"));
const trial = fixture.cases[mode];
if (args.length > 4 || !Object.hasOwn(fixture.cases, mode) ||
    (basis !== undefined && !Object.hasOwn(trial.conclusions, basis)) ||
    ![writer, recovery].every(name => ["node", "rust"].includes(name)))
  throw new Error("Usage: node delegation-cold-demo.mjs [--account-switch] [case] [node|rust] [node|rust] [goal_state|per_request]");
const launcher = fileURLToPath(new URL("./delegation/restart-launcher.mjs", import.meta.url));
const root = await mkdtemp(join(tmpdir(), "lese-cold-"));
const path = join(root, "jobs.sqlite"), note = join(root, "intent.json");
async function launch(implementation, phase, ...args) {
  const flags = implementation === "rust" ? ["--rust"] : [];
  if (accounts) return accounts(launcher, phase, [...flags, phase, root, ...args]);
  const result = await promisify(execFile)(process.execPath, [launcher, ...flags, phase, root, ...args], { timeout: 15000 });
  return JSON.parse(result.stdout);
}

try {
  const first = await launch(writer, "submit", mode, ...(basis ? [basis] : []));
  const before = await readFile(path), address = await readFile(note);
  const next = await launch(recovery, "recover");
  const intent = JSON.parse(address).origin.authority.object;
  const db = new DatabaseSync(path, { readOnly: true });
  let jobs, documents, active;
  try {
    jobs = db.prepare("SELECT intent, receipt, status, result FROM jobs").all().map(row => ({ ...row }));
    documents = db.prepare("SELECT intent, receipt, value FROM documents").all().map(row => ({ ...row }));
    if (basis) active = db.prepare("SELECT environment, target, edition, revision FROM active_documents")
      .all().map(row => ({ ...row }));
  } finally { db.close(); }
  const { status, result, receipt } = next.observation;
  const expectedJobs = status === "unknown" ? [] : [{ intent, receipt, status, result }];
  const expectedDocuments = status === "succeeded" ? [{ intent, receipt, value: trial.input }] : [];
  const original = jobs.find(job => job.intent === intent);
  let goalAgrees = true;
  if (basis) {
    if (trial.other) {
      const { intent, receipt } = first.other;
      const value = trial.other.postcondition;
      expectedJobs.push({ intent, receipt, status: "succeeded", result: "validated-" + value });
      expectedDocuments.push({ intent, receipt, value });
    }
    const goal = fixture.contract.recovery.proof.goal;
    const last = trial.other ?? (status === "succeeded" ? goal : null);
    const expected = last ? [{ environment: last.environment, target: last.target,
      edition: last.postcondition, revision: documents.length }] : [];
    const row = active.find(row => row.environment === goal.environment && row.target === goal.target);
    const state = !row ? "unknown" : row.edition === goal.postcondition ? "met" : "not_met";
    goalAgrees = isDeepStrictEqual(active, expected) && next.proof.intent === intent && next.proof.basis === basis &&
      isDeepStrictEqual(next.proof.goal, { ...goal, state, revision: row ? String(row.revision) : null }) &&
      next.proof.conclusion === trial.conclusions[basis];
  }
  const sameRows = (rows, expected) => rows.length === expected.length &&
    expected.every(value => rows.some(row => isDeepStrictEqual(row, value)));
  console.log(JSON.stringify({
    writer: first.implementation, recovery: next.implementation,
    priorProcessesExited: first.exited === (trial.other ? 4 : 3), freshLauncher: first.pid !== next.pid,
    freshExecutor: first.executor !== next.executor, freshReader: first.reader !== next.reader,
    delivery: first.delivery, withoutGrant: next.withoutGrant, submit: next.submit, query: next.query,
    accountSwitch: next.accountSwitch,
    status, result, sameReceipt: original ? original.receipt === receipt : null, reads: next.snapshot.reads,
    ...(basis && { basis: next.proof.basis, conclusion: next.proof.conclusion, goalState: next.proof.goal.state,
      otherSubmissions: first.other?.submissions ?? 0 }),
    originalSubmissions: first.submissions, recoverySubmissions: next.snapshot.submissions,
    jobs: jobs.length, documents: documents.length,
    evidenceUnchanged: before.equals(await readFile(path)) && address.equals(await readFile(note)),
    evidenceAgrees: goalAgrees && sameRows(jobs, expectedJobs) && sameRows(documents, expectedDocuments),
  }, null, 2));
} finally {
  await rm(root, { recursive: true, force: true });
}
